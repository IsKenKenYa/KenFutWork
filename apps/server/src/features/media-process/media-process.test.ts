import { EventEmitter } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import {
  CANVAS_RPC_GRANT_HEADER,
  createCanvasRpcGrantRegistry,
} from "../canvas/rpc-grant.js";
import type { StoredExecutionScope } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import type { LocalAccessRequest } from "../local-access/types.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { MEDIA_PROCESS_CONFIG, MediaProcessError } from "./config.js";
import { createMediaProcessPlugin, mediaProcessToolSchema } from "./plugin.js";
import { getCapabilities, requireFfmpeg, requireFfprobe } from "./probe.js";
import {
  registerMediaProcessRoutes,
  withRequestAbortSignal,
} from "./routes.js";
import { resolveBoundedPath, runMediaCommand } from "./runner.js";
import {
  buildConcatAudioArgs,
  buildConcatDemuxerArgs,
  buildDetectScenesArgs,
  buildExtractAudioArgs,
  buildExtractFrameArgs,
  buildImageClipArgs,
  buildMuxAudioArgs,
  buildTrimAudioArgs,
  buildTrimClipArgs,
  createMediaProcessService,
  parseSceneShowinfoOutput,
  resolveAspectRatioDimensions,
} from "./service.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function createExecutableScript(
  dir: string,
  name: string,
  body: string,
): Promise<string> {
  const filePath = join(dir, name);
  await writeFile(filePath, `#!${process.execPath}\n${body}\n`, "utf8");
  await chmod(filePath, 0o755);
  return filePath;
}

async function createTestScope(rootDirectory: string) {
  const instanceId = "00000000-0000-4000-8000-000000000001";
  const localInstance = createRuntimeTestInstance(instanceId);
  const actor = { instanceId, accessClientId: null };
  const stored: StoredExecutionScope = {
    preset: "code",
    branchGeneration: 1,
    scope: {
      instanceId,
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      rootDirectory,
      additionalDirectories: [],
      sandboxMode: "workspace-write",
      generation: 1,
    },
    state: "ready",
  };
  const scopes = createExecutionScopes({
    localInstance,
    repository: {
      load: async () => structuredClone(stored),
    },
  });
  return {
    instanceId,
    actor,
    localInstance,
    scopes,
    scopeHandle: await scopes.openTask(actor, stored.scope.taskId),
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("media-process probe", () => {
  it("reports missing binaries with actionable Chinese error and fails fast", async () => {
    const emptyBinDir = await makeTempDir("kfw-mp-empty-");
    const env = { PATH: emptyBinDir } as NodeJS.ProcessEnv;

    const caps = await getCapabilities({ env, platform: "linux" });
    expect(caps).toEqual({
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
      reason: expect.stringContaining("未检测到系统 FFmpeg"),
    });
    expect(caps.reason).toContain("KENFUTWORK_FFMPEG_PATH");

    await expect(requireFfmpeg({ env, platform: "linux" })).rejects.toThrow(
      MediaProcessError,
    );
    await expect(
      requireFfprobe({ env, platform: "linux" }),
    ).rejects.toMatchObject({
      code: "ffprobe_unavailable",
      statusCode: 503,
    });
  });

  it("resolves executables from KENFUTWORK_FFMPEG_PATH and KENFUTWORK_FFPROBE_PATH overrides", async () => {
    const binDir = await makeTempDir("kfw-mp-bin-");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );

    const caps = await getCapabilities({
      env: {
        PATH: "",
        [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
        [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
      },
    });
    expect(caps).toEqual({
      available: true,
      ffmpegPath: fakeFfmpeg,
      ffprobePath: fakeFfprobe,
      reason: null,
    });
  });

  it("fails explicitly when env override points to non-existent binary", async () => {
    const dir = await makeTempDir("kfw-mp-bad-override-");
    const missing = join(dir, "missing-ffmpeg");
    const caps = await getCapabilities({
      env: {
        PATH: "",
        [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: missing,
      },
    });
    expect(caps.available).toBe(false);
    expect(caps.ffmpegPath).toBeNull();
    expect(caps.reason).toContain(MEDIA_PROCESS_CONFIG.envFfmpegPathKey);
  });

  it("discovers binaries on PATH when env overrides are absent", async () => {
    const binDir = await makeTempDir("kfw-mp-path-");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );

    const caps = await getCapabilities({
      env: { PATH: binDir },
      platform: "darwin",
    });
    expect(caps.available).toBe(true);
    expect(caps.ffmpegPath).toBe(fakeFfmpeg);
    expect(caps.ffprobePath).toBe(fakeFfprobe);
  });
});

describe("media-process path boundary & runner", () => {
  it("rejects path traversal, out-of-root absolute paths, NUL bytes, and escaping symlinks", async () => {
    const baseDir = await makeTempDir("kfw-mp-root-");
    const workspace = join(baseDir, "workspace");
    const outside = join(baseDir, "outside");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });

    const insideVideo = join(workspace, "clip.mp4");
    const outsideSecret = join(outside, "secret.mp4");
    await writeFile(insideVideo, "inside");
    await writeFile(outsideSecret, "outside");

    await symlink(outsideSecret, join(workspace, "escape-file.mp4"));
    await symlink(outside, join(workspace, "escape-dir"));
    await symlink(
      join(outside, "nonexistent.mp4"),
      join(workspace, "dangling.mp4"),
    );

    expect(await resolveBoundedPath(workspace, "clip.mp4", "read")).toBe(
      insideVideo,
    );
    expect(
      await resolveBoundedPath(workspace, "out/frames/frame.png", "write"),
    ).toBe(join(workspace, "out", "frames", "frame.png"));

    await expect(
      resolveBoundedPath(workspace, "../outside/secret.mp4", "read"),
    ).rejects.toMatchObject({ code: "path_outside_root", statusCode: 403 });

    await expect(
      resolveBoundedPath(workspace, outsideSecret, "read"),
    ).rejects.toMatchObject({ code: "path_outside_root", statusCode: 403 });

    await expect(
      resolveBoundedPath(workspace, "escape-file.mp4", "read"),
    ).rejects.toMatchObject({ code: "path_outside_root", statusCode: 403 });

    await expect(
      resolveBoundedPath(workspace, "escape-dir/output.png", "write"),
    ).rejects.toMatchObject({ code: "path_outside_root", statusCode: 403 });

    await expect(
      resolveBoundedPath(workspace, "dangling.mp4", "write"),
    ).rejects.toMatchObject({ code: "invalid_path", statusCode: 400 });

    await expect(
      resolveBoundedPath(workspace, "bad\0name.mp4", "read"),
    ).rejects.toMatchObject({ code: "invalid_path", statusCode: 400 });

    await expect(
      resolveBoundedPath(workspace, "   ", "read"),
    ).rejects.toMatchObject({ code: "invalid_path", statusCode: 400 });
  });

  it("passes arguments without shell interpolation and supports timeout & abort", async () => {
    const dir = await makeTempDir("kfw-mp-runner-");
    const marker = join(dir, "pwned");
    const injectedArg = `foo; touch ${marker}`;

    const echoResult = await runMediaCommand({
      binaryPath: process.execPath,
      args: [
        "-e",
        "process.stdout.write(JSON.stringify(process.argv.slice(1)));",
        injectedArg,
      ],
    });
    expect(JSON.parse(echoResult.stdout)).toEqual([injectedArg]);
    await expect(stat(marker)).rejects.toThrow();

    await expect(
      runMediaCommand({
        binaryPath: process.execPath,
        args: ["-e", "setTimeout(() => {}, 5000);"],
        timeoutMs: 80,
      }),
    ).rejects.toMatchObject({
      code: "execution_timeout",
      statusCode: 504,
    });

    const controller = new AbortController();
    const pending = runMediaCommand({
      binaryPath: process.execPath,
      args: ["-e", "setTimeout(() => {}, 5000);"],
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: "execution_aborted",
      statusCode: 499,
    });
  });
});

describe("media-process argument builders and scene parser", () => {
  it("builds extractFrame arguments for first, timestamp, and last modes", () => {
    expect(
      buildExtractFrameArgs({
        inputPath: "/w/in.mp4",
        outputPath: "/w/out.png",
        mode: "first",
      }),
    ).toEqual([
      "-y",
      "-i",
      "/w/in.mp4",
      "-frames:v",
      "1",
      "-f",
      "image2",
      "/w/out.png",
    ]);

    expect(
      buildExtractFrameArgs({
        inputPath: "/w/in.mp4",
        outputPath: "/w/out.png",
        mode: "timestamp",
        timestampSeconds: 12.5,
      }),
    ).toEqual([
      "-y",
      "-ss",
      "12.5",
      "-i",
      "/w/in.mp4",
      "-frames:v",
      "1",
      "-f",
      "image2",
      "/w/out.png",
    ]);

    expect(
      buildExtractFrameArgs({
        inputPath: "/w/in.mp4",
        outputPath: "/w/out.png",
        mode: "last",
        durationSeconds: 10,
      }),
    ).toEqual([
      "-y",
      "-ss",
      "9.9",
      "-i",
      "/w/in.mp4",
      "-frames:v",
      "1",
      "-f",
      "image2",
      "/w/out.png",
    ]);

    expect(
      buildExtractFrameArgs({
        inputPath: "/w/in.mp4",
        outputPath: "/w/out.png",
        mode: "last",
        durationSeconds: null,
      }),
    ).toEqual([
      "-y",
      "-sseof",
      `-${MEDIA_PROCESS_CONFIG.lastFrameSeekOffsetSeconds}`,
      "-i",
      "/w/in.mp4",
      "-frames:v",
      "1",
      "-f",
      "image2",
      "/w/out.png",
    ]);
  });

  it("builds detectScenes arguments and parses showinfo stderr into shot list", () => {
    const args = buildDetectScenesArgs({
      inputPath: "/w/in.mp4",
      outputPattern: "/w/scenes/scene_%04d.png",
      threshold: 0.35,
      maxScenes: 50,
    });
    expect(args).toEqual([
      "-y",
      "-i",
      "/w/in.mp4",
      "-vf",
      "select='eq(n,0)+gt(scene,0.35)',showinfo",
      "-fps_mode",
      "vfr",
      "-frames:v",
      "50",
      "/w/scenes/scene_%04d.png",
    ]);

    const stderr = [
      "[Parsed_showinfo_1 @ 0x600001] n:   0 pts:      0 pts_time:0       pos:48 fmt:yuv420p",
      "[Parsed_showinfo_1 @ 0x600001] n:  45 pts:  45000 pts_time:1.5     pos:91200 fmt:yuv420p",
      "[Parsed_showinfo_1 @ 0x600001] n: 120 pts: 120000 pts_time:4       pos:240000 fmt:yuv420p",
    ].join("\n");

    const shots = parseSceneShowinfoOutput(
      stderr,
      [
        "/w/scenes/scene_0001.png",
        "/w/scenes/scene_0002.png",
        "/w/scenes/scene_0003.png",
      ],
      6.2,
    );

    expect(shots).toEqual([
      {
        index: 1,
        frameNumber: 0,
        timestampSeconds: 0,
        startSeconds: 0,
        endSeconds: 1.5,
        imagePath: "/w/scenes/scene_0001.png",
      },
      {
        index: 2,
        frameNumber: 45,
        timestampSeconds: 1.5,
        startSeconds: 1.5,
        endSeconds: 4,
        imagePath: "/w/scenes/scene_0002.png",
      },
      {
        index: 3,
        frameNumber: 120,
        timestampSeconds: 4,
        startSeconds: 4,
        endSeconds: 6.2,
        imagePath: "/w/scenes/scene_0003.png",
      },
    ]);
  });

  it("builds trim, concat, and audio extraction arguments", () => {
    expect(
      buildTrimClipArgs({
        inputPath: "/w/a.mp4",
        outputPath: "/tmp/seg.mp4",
        startSeconds: 2,
        endSeconds: 5.5,
        reencode: false,
      }),
    ).toEqual([
      "-y",
      "-ss",
      "2",
      "-i",
      "/w/a.mp4",
      "-t",
      "3.5",
      "-c",
      "copy",
      "/tmp/seg.mp4",
    ]);

    expect(
      buildConcatDemuxerArgs({
        listFilePath: "/tmp/concat.txt",
        outputPath: "/w/merged.mp4",
        reencode: true,
      }),
    ).toEqual([
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "/tmp/concat.txt",
      "-c:v",
      MEDIA_PROCESS_CONFIG.defaultClipVideoCodec,
      "-pix_fmt",
      MEDIA_PROCESS_CONFIG.defaultClipPixelFormat,
      "-c:a",
      MEDIA_PROCESS_CONFIG.defaultClipAudioCodec,
      "/w/merged.mp4",
    ]);

    expect(
      buildExtractAudioArgs({
        inputPath: "/w/in.mp4",
        outputPath: "/w/out.mp3",
        format: "mp3",
      }),
    ).toEqual([
      "-y",
      "-i",
      "/w/in.mp4",
      "-vn",
      "-c:a",
      "libmp3lame",
      "/w/out.mp3",
    ]);

    expect(resolveAspectRatioDimensions("16:9")).toEqual({
      width: 1280,
      height: 720,
    });
    expect(resolveAspectRatioDimensions("9:16")).toEqual({
      width: 720,
      height: 1280,
    });
    expect(resolveAspectRatioDimensions("1:1")).toEqual({
      width: 1080,
      height: 1080,
    });

    expect(
      buildImageClipArgs({
        inputPath: "/w/still.png",
        outputPath: "/tmp/img_seg.mp4",
        durationSeconds: 3.5,
        width: 720,
        height: 1280,
      }),
    ).toEqual([
      "-y",
      "-loop",
      "1",
      "-t",
      "3.5",
      "-i",
      "/w/still.png",
      "-f",
      "lavfi",
      "-t",
      "3.5",
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-vf",
      "scale=trunc(iw*sar/2)*2:ih,setsar=1,scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p",
      "-r",
      "25",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "/tmp/img_seg.mp4",
    ]);

    const gifArgs = buildImageClipArgs({
      inputPath: "/w/anim.gif",
      outputPath: "/tmp/gif_seg.mp4",
      durationSeconds: 4,
      width: 1280,
      height: 720,
    });
    expect(gifArgs).not.toContain("-loop");
    expect(gifArgs).toContain(
      "anullsrc=channel_layout=stereo:sample_rate=48000",
    );
    expect(gifArgs).toContain(
      "trim=end_frame=1,tpad=stop_mode=clone:stop_duration=4,scale=trunc(iw*sar/2)*2:ih,setsar=1,scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p",
    );
    expect(gifArgs).toContain("-t");
    expect(gifArgs).toContain("4");
    expect(gifArgs).toContain("-ar");
    expect(gifArgs).toContain("48000");
    expect(gifArgs).toContain("-ac");
    expect(gifArgs).toContain("2");

    expect(
      buildTrimAudioArgs({
        inputPath: "/w/bgm.mp3",
        outputPath: "/tmp/audio_0000.m4a",
        startSeconds: 1,
        endSeconds: 4.5,
      }),
    ).toEqual([
      "-y",
      "-ss",
      "1",
      "-i",
      "/w/bgm.mp3",
      "-t",
      "3.5",
      "-vn",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "/tmp/audio_0000.m4a",
    ]);

    expect(
      buildConcatAudioArgs({
        listFilePath: "/tmp/audio_concat.txt",
        outputPath: "/tmp/audio_track.m4a",
      }),
    ).toEqual([
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "/tmp/audio_concat.txt",
      "-c:a",
      "copy",
      "/tmp/audio_track.m4a",
    ]);

    expect(
      buildMuxAudioArgs({
        videoPath: "/tmp/video_track.mp4",
        audioPath: "/tmp/audio_track.m4a",
        outputPath: "/tmp/final.mp4",
      }),
    ).toEqual([
      "-y",
      "-i",
      "/tmp/video_track.mp4",
      "-i",
      "/tmp/audio_track.m4a",
      "-filter_complex",
      "[1:a]apad[a_pad]",
      "-map",
      "0:v:0",
      "-map",
      "[a_pad]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "/tmp/final.mp4",
    ]);

    expect(
      buildMuxAudioArgs({
        videoPath: "/tmp/video_track.mp4",
        audioPath: "/tmp/audio_track.m4a",
        outputPath: "/tmp/final_mix.mp4",
        mixVideoAudio: true,
      }),
    ).toEqual([
      "-y",
      "-i",
      "/tmp/video_track.mp4",
      "-i",
      "/tmp/audio_track.m4a",
      "-filter_complex",
      "[0:a]apad[v_pad];[1:a]apad[a_pad];[v_pad][a_pad]amix=inputs=2:duration=first:dropout_transition=0[a_mix]",
      "-map",
      "0:v:0",
      "-map",
      "[a_mix]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-shortest",
      "/tmp/final_mix.mp4",
    ]);

    const silentVideoArgs = buildTrimClipArgs({
      inputPath: "/w/silent.mp4",
      outputPath: "/tmp/silent_norm.mp4",
      reencode: true,
      scaleSize: { width: 1280, height: 720 },
      fps: 25,
      audioMode: "silence",
    });
    expect(silentVideoArgs).toContain(
      "anullsrc=channel_layout=stereo:sample_rate=48000",
    );
    expect(silentVideoArgs).toContain("1:a:0");
    expect(silentVideoArgs).toContain("-shortest");
    expect(silentVideoArgs).not.toContain("-an");
  });
});

describe("media-process service, HTTP routes, and plugin", () => {
  it("fails fast when ffmpeg is missing and succeeds with executable binary shim", async () => {
    const workspace = await makeTempDir("kfw-mp-svc-");
    const binDir = await makeTempDir("kfw-mp-shim-");
    const videoPath = join(workspace, "demo.mp4");
    await writeFile(videoPath, "dummy-video");

    const missingService = createMediaProcessService({
      probeOptions: { env: { PATH: binDir } },
    });
    await expect(
      missingService.extractFrame(
        { kind: "root", rootDir: workspace },
        { inputPath: "demo.mp4", outputPath: "frame.png", mode: "first" },
      ),
    ).rejects.toMatchObject({
      code: "ffmpeg_unavailable",
      statusCode: 503,
    });

    const shimFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const outArg = args[args.length - 1];
if (outArg.includes("%04d")) {
  const dir = path.dirname(outArg);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "scene_0001.png"), Buffer.from("png1"));
  fs.writeFileSync(path.join(dir, "scene_0002.png"), Buffer.from("png2"));
  process.stderr.write("[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0\\n");
  process.stderr.write("[Parsed_showinfo_1 @ 0x1] n:  30 pts:  30000 pts_time:1.2\\n");
} else {
  fs.mkdirSync(path.dirname(outArg), { recursive: true });
  fs.writeFileSync(outArg, Buffer.from("output-bytes"));
}
`,
    );
    const shimFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      `process.stdout.write("2.5\\n");`,
    );

    const shimService = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: shimFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: shimFfprobe,
        },
      },
    });

    const frame = await shimService.extractFrame(
      { kind: "root", rootDir: workspace },
      { inputPath: "demo.mp4", outputPath: "out/first.png", mode: "first" },
    );
    expect(frame.sizeBytes).toBe(Buffer.byteLength("output-bytes"));
    expect(await readFile(frame.outputPath, "utf8")).toBe("output-bytes");

    await expect(
      shimService.extractFrame(
        { kind: "root", rootDir: workspace },
        { inputPath: "demo.mp4", outputPath: "out/first.png", mode: "first" },
      ),
    ).rejects.toMatchObject({ code: "file_conflict", statusCode: 409 });

    const scenes = await shimService.detectScenes(
      { kind: "root", rootDir: workspace },
      { inputPath: "demo.mp4", outputDir: "scenes", threshold: 0.3 },
    );
    expect(scenes.totalDurationSeconds).toBe(2.5);
    expect(scenes.shots).toHaveLength(2);
    expect(scenes.shots[0]?.endSeconds).toBe(1.2);
    expect(scenes.shots[1]?.endSeconds).toBe(2.5);

    const clipped = await shimService.trimAndConcatClips(
      { kind: "root", rootDir: workspace },
      {
        clips: [
          { inputPath: "demo.mp4", startSeconds: 0, durationSeconds: 1 },
          { inputPath: "demo.mp4", startSeconds: 1, endSeconds: 2 },
        ],
        outputPath: "out/merged.mp4",
      },
    );
    expect(clipped.clipCount).toBe(2);
    expect(clipped.sizeBytes).toBe(Buffer.byteLength("output-bytes"));

    const audio = await shimService.extractAudioTrack(
      { kind: "root", rootDir: workspace },
      { inputPath: "demo.mp4", outputPath: "out/audio.mp3" },
    );
    expect(audio.format).toBe("mp3");
    expect(audio.sizeBytes).toBe(Buffer.byteLength("output-bytes"));
  });

  it("enforces auth, path traversal, and missing-binary errors on HTTP routes and tool registry", async () => {
    const workspace = await makeTempDir("kfw-mp-http-");
    const emptyBin = await makeTempDir("kfw-mp-http-bin-");
    await writeFile(join(workspace, "video.mp4"), "video");

    const { instanceId, actor, localInstance, scopes, scopeHandle } =
      await createTestScope(workspace);

    const projectRecord = {
      id: "00000000-0000-4000-8000-000000000002",
      kind: "design" as const,
      enabled_modes: ["design" as const],
      name: "Media Project",
      slug: "media-project",
      description: null,
      instance_id: instanceId,
      brand_kit_id: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      work_dir: workspace,
      additional_directories: [],
    };

    const appMissing = Fastify();
    await registerMediaProcessRoutes(appMissing, {
      localAccess: {
        authenticate: async (req: LocalAccessRequest) =>
          req.headers.authorization === "Bearer valid" ? actor : null,
      },
      localInstance,
      executionScopes: scopes,
      projects: {
        getProject: async () => projectRecord,
      },
      mediaProcess: createMediaProcessService({
        probeOptions: { env: { PATH: emptyBin } },
      }),
    });

    const unauth = await appMissing.inject({
      method: "GET",
      url: "/api/media-process/capabilities",
    });
    expect(unauth.statusCode).toBe(401);

    const capsRes = await appMissing.inject({
      method: "GET",
      url: "/api/media-process/capabilities",
      headers: { authorization: "Bearer valid" },
    });
    expect(capsRes.statusCode).toBe(200);
    expect(capsRes.json().available).toBe(false);

    const missingScopeRes = await appMissing.inject({
      method: "POST",
      url: "/api/media-process/extract-frame",
      headers: { authorization: "Bearer valid" },
      payload: {
        inputPath: "video.mp4",
        outputPath: "frame.png",
        mode: "first",
      },
    });
    expect(missingScopeRes.statusCode).toBe(400);
    expect(missingScopeRes.json().error.code).toBe("invalid_input");

    const missingBinRes = await appMissing.inject({
      method: "POST",
      url: "/api/media-process/extract-frame",
      headers: { authorization: "Bearer valid" },
      payload: {
        projectId: projectRecord.id,
        inputPath: "video.mp4",
        outputPath: "frame.png",
        mode: "first",
      },
    });
    expect(missingBinRes.statusCode).toBe(503);
    expect(missingBinRes.json().error.code).toBe("ffmpeg_unavailable");
    await appMissing.close();

    // Test HTTP routes with an executable FFmpeg shim to cover 403 path traversal & 200 endpoints.
    const shimDir = await makeTempDir("kfw-mp-http-shim-");
    const shimFfmpeg = await createExecutableScript(
      shimDir,
      "ffmpeg",
      `
const fs = require("node:fs");
const path = require("node:path");
const outArg = process.argv[process.argv.length - 1];
if (outArg.includes("%04d")) {
  const dir = path.dirname(outArg);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "scene_0001.png"), Buffer.from("png1"));
  process.stderr.write("[Parsed_showinfo_1 @ 0x1] n:   0 pts:      0 pts_time:0\\n");
} else {
  fs.mkdirSync(path.dirname(outArg), { recursive: true });
  fs.writeFileSync(outArg, Buffer.from("ok"));
}
`,
    );
    const shimFfprobe = await createExecutableScript(
      shimDir,
      "ffprobe",
      `process.stdout.write("1.0\\n");`,
    );

    const appShim = Fastify();
    await registerMediaProcessRoutes(appShim, {
      localAccess: {
        authenticate: async (req: LocalAccessRequest) =>
          req.headers.authorization === "Bearer valid" ? actor : null,
      },
      localInstance,
      executionScopes: scopes,
      projects: {
        getProject: async () => projectRecord,
      },
      mediaProcess: createMediaProcessService({
        probeOptions: {
          env: {
            PATH: "",
            [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: shimFfmpeg,
            [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: shimFfprobe,
          },
        },
      }),
    });

    const traversalRes = await appShim.inject({
      method: "POST",
      url: "/api/media-process/extract-frame",
      headers: { authorization: "Bearer valid" },
      payload: {
        taskId: "00000000-0000-4000-8000-000000000003",
        inputPath: "../outside.mp4",
        outputPath: "frame.png",
        mode: "first",
      },
    });
    expect(traversalRes.statusCode).toBe(403);
    expect(traversalRes.json().error.code).toBe("path_outside_root");

    const okFrameRes = await appShim.inject({
      method: "POST",
      url: "/api/media-process/extract-frame",
      headers: { authorization: "Bearer valid" },
      payload: {
        projectId: projectRecord.id,
        inputPath: "video.mp4",
        outputPath: "http-out/frame.png",
        mode: "first",
      },
    });
    expect(okFrameRes.statusCode).toBe(200);
    expect(okFrameRes.json().sizeBytes).toBe(2);

    const okSceneRes = await appShim.inject({
      method: "POST",
      url: "/api/media-process/scene-detect",
      headers: { authorization: "Bearer valid" },
      payload: {
        projectId: projectRecord.id,
        inputPath: "video.mp4",
        outputDir: "http-scenes",
      },
    });
    expect(okSceneRes.statusCode).toBe(200);
    expect(okSceneRes.json().shots).toHaveLength(1);

    const okClipRes = await appShim.inject({
      method: "POST",
      url: "/api/media-process/clip",
      headers: { authorization: "Bearer valid" },
      payload: {
        projectId: projectRecord.id,
        clips: [
          { inputPath: "video.mp4", startSeconds: 0, durationSeconds: 0.5 },
        ],
        outputPath: "http-out/clip.mp4",
      },
    });
    expect(okClipRes.statusCode).toBe(200);
    expect(okClipRes.json().clipCount).toBe(1);

    const okAudioRes = await appShim.inject({
      method: "POST",
      url: "/api/media-process/extract-audio",
      headers: { authorization: "Bearer valid" },
      payload: {
        projectId: projectRecord.id,
        inputPath: "video.mp4",
        outputPath: "http-out/audio.wav",
      },
    });
    expect(okAudioRes.statusCode).toBe(200);
    expect(okAudioRes.json().format).toBe("wav");

    await appShim.close();

    const kernel = composePlugins({} as ServerEnv, [
      createMediaProcessPlugin({
        withRoutes: false,
        serviceOptions: { probeOptions: { env: { PATH: emptyBin } } },
      }),
    ]);

    const tools = kernel.get("tools");
    const tool = tools.require("media_process");
    expect(tool.name).toBe("media_process");
    expect(
      mediaProcessToolSchema.safeParse({ action: "capabilities" }).success,
    ).toBe(true);

    const toolCaps = await tool.execute(
      { action: "capabilities" },
      { scopeHandle },
    );
    expect((toolCaps as { available: boolean }).available).toBe(false);

    await expect(
      tool.execute(
        {
          action: "extract_frame",
          input_path: "../outside.mp4",
          output_path: "out.png",
          mode: "first",
        },
        { scopeHandle },
      ),
    ).rejects.toThrow(MediaProcessError);

    // Without per-call approval context, guarded execution through ToolRegistryImpl denies access.
    await expect(
      tools.execute(
        "media_process",
        { action: "capabilities" },
        { scopeHandle },
      ),
    ).rejects.toThrow("缺少可信逐调用审批上下文");

    await kernel.dispose();
  });

  it("aborts signal when HTTP client closes early and uses mp4 segments when reencoding webm clips", async () => {
    const reqRaw = new EventEmitter();
    const replyRaw = Object.assign(new EventEmitter(), {
      writableFinished: false,
    });
    let observedSignal: AbortSignal | null = null;
    await withRequestAbortSignal(
      { raw: reqRaw } as unknown as FastifyRequest,
      { raw: replyRaw } as unknown as FastifyReply,
      async (signal) => {
        observedSignal = signal;
        expect(signal.aborted).toBe(false);
        replyRaw.emit("close");
        expect(signal.aborted).toBe(true);
      },
    );
    expect(observedSignal).not.toBeNull();
    expect(reqRaw.listenerCount("aborted")).toBe(0);
    expect(replyRaw.listenerCount("close")).toBe(0);

    const workspace = await makeTempDir("kfw-mp-webm-");
    const binDir = await makeTempDir("kfw-mp-webm-bin-");
    await writeFile(join(workspace, "a.webm"), "webm-a");
    await writeFile(join(workspace, "b.webm"), "webm-b");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );
    const recordedTargets: string[] = [];
    const service = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
        },
      },
      runner: async ({ binaryPath, args }) => {
        if (binaryPath === fakeFfprobe) {
          return { stdout: "audio\n", stderr: "" };
        }
        const out = args[args.length - 1];
        if (out) {
          recordedTargets.push(out);
          await writeFile(out, Buffer.from("mp4-bytes"));
        }
        return { stdout: "", stderr: "" };
      },
    });

    const result = await service.trimAndConcatClips(
      { kind: "root", rootDir: workspace },
      {
        clips: [
          { inputPath: "a.webm", startSeconds: 0, durationSeconds: 1 },
          { inputPath: "b.webm", startSeconds: 0, durationSeconds: 1 },
        ],
        outputPath: "merged.mp4",
        reencode: true,
      },
    );
    expect(result.reencoded).toBe(true);
    expect(recordedTargets[0]).toMatch(/seg_0000\.mp4$/u);
    expect(recordedTargets[1]).toMatch(/seg_0001\.mp4$/u);
  });

  it("supports timed image segments, mixed video normalization, and A1 audioSegments with path whitelist checks", async () => {
    const baseDir = await makeTempDir("kfw-mp-mix-");
    const workspace = join(baseDir, "workspace");
    await mkdir(workspace, { recursive: true });
    await writeFile(join(baseDir, "outside.mp3"), "secret-audio");
    const binDir = await makeTempDir("kfw-mp-mix-bin-");
    await writeFile(join(workspace, "still.png"), "png-bytes");
    await writeFile(join(workspace, "shot.mp4"), "mp4-bytes");
    await writeFile(join(workspace, "bgm.mp3"), "mp3-bytes");
    await writeFile(join(workspace, "sfx.mp3"), "sfx-bytes");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );

    const calls: Array<readonly string[]> = [];
    const service = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
        },
      },
      runner: async ({ binaryPath, args }) => {
        if (binaryPath === fakeFfprobe) {
          return { stdout: "audio\n", stderr: "" };
        }
        calls.push(args);
        const out = args[args.length - 1];
        if (out) await writeFile(out, Buffer.from("rendered-bytes"));
        return { stdout: "", stderr: "" };
      },
    });

    // 音频段越界路径必须被拒绝
    await expect(
      service.trimAndConcatClips(
        { kind: "root", rootDir: workspace },
        {
          clips: [{ inputPath: "shot.mp4", startSeconds: 0, endSeconds: 2 }],
          audioSegments: [{ inputPath: "../outside.mp3" }],
          outputPath: "blocked.mp4",
        },
      ),
    ).rejects.toMatchObject({ code: "path_outside_root", statusCode: 403 });
    expect(calls).toHaveLength(0);

    // 图片定时段 + 视频混排 + 多段 A1 音轨混音
    const mixed = await service.trimAndConcatClips(
      { kind: "root", rootDir: workspace },
      {
        clips: [
          { inputPath: "still.png", kind: "image", durationSec: 3 },
          { inputPath: "shot.mp4", startSeconds: 1, endSeconds: 4 },
        ],
        audioSegments: [
          { inputPath: "bgm.mp3", startSeconds: 0, endSeconds: 4 },
          { inputPath: "sfx.mp3", startSeconds: 0, endSeconds: 2 },
        ],
        aspectRatio: "9:16",
        outputPath: "mixed.mp4",
      },
    );
    expect(mixed.clipCount).toBe(2);
    expect(mixed.reencoded).toBe(true);

    const imageCall = calls.find((args) => args.includes("-loop"));
    expect(imageCall).toBeTruthy();
    expect(imageCall).toContain("-loop");
    expect(imageCall).toContain("1");
    expect(imageCall).toContain("-t");
    expect(imageCall).toContain("3");
    expect(imageCall?.join(" ")).toContain(
      "scale=trunc(iw*sar/2)*2:ih,setsar=1,scale=720:1280",
    );
    expect(imageCall).toContain(
      "anullsrc=channel_layout=stereo:sample_rate=48000",
    );
    expect(imageCall).not.toContain("-an");

    const normalizedVideoCall = calls.find(
      (args) =>
        args.some((arg) => arg.endsWith("shot.mp4")) && args.includes("-vf"),
    );
    expect(normalizedVideoCall?.join(" ")).toContain(
      "scale=trunc(iw*sar/2)*2:ih,setsar=1,scale=720:1280",
    );
    expect(normalizedVideoCall).not.toContain("-an");
    expect(normalizedVideoCall).toContain("aac");
    expect(normalizedVideoCall).toContain("48000");
    expect(normalizedVideoCall).toContain("2");

    const audioTrimCalls = calls.filter((args) => args.includes("-vn"));
    expect(audioTrimCalls).toHaveLength(2);
    for (const audioCall of audioTrimCalls) {
      expect(audioCall).toContain("-ar");
      expect(audioCall).toContain("48000");
      expect(audioCall).toContain("-ac");
      expect(audioCall).toContain("2");
    }

    const muxCall = calls[calls.length - 1];
    expect(muxCall).toContain("-filter_complex");
    expect(muxCall?.join(" ")).toContain(
      "[0:a]apad[v_pad];[1:a]apad[a_pad];[v_pad][a_pad]amix=inputs=2:duration=first:dropout_transition=0[a_mix]",
    );
    expect(muxCall).toContain("-map");
    expect(muxCall).toContain("0:v:0");
    expect(muxCall).toContain("[a_mix]");
    expect(muxCall).toContain("-shortest");
  });

  it("keeps fast stream-copy path for pure video clips without audioSegments", async () => {
    const workspace = await makeTempDir("kfw-mp-fast-");
    const binDir = await makeTempDir("kfw-mp-fast-bin-");
    await writeFile(join(workspace, "v1.mp4"), "v1");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );

    const calls: Array<readonly string[]> = [];
    const service = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
        },
      },
      runner: async ({ args }) => {
        calls.push(args);
        const out = args[args.length - 1];
        if (out) await writeFile(out, Buffer.from("copied"));
        return { stdout: "", stderr: "" };
      },
    });

    const result = await service.trimAndConcatClips(
      { kind: "root", rootDir: workspace },
      {
        clips: [{ inputPath: "v1.mp4", startSeconds: 0, endSeconds: 2 }],
        outputPath: "fast.mp4",
      },
    );
    expect(result.reencoded).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("-c");
    expect(calls[0]).toContain("copy");
  });

  it("遵循 DEC-18 治理覆盖：路由读取 SettingsService 的 maxFrames/maxClips/timeoutMs 并实际限流", async () => {
    const workspace = await makeTempDir("kfw-mp-gov-ws-");
    const binDir = await makeTempDir("kfw-mp-gov-bin-");
    const dataDir = await makeTempDir("kfw-mp-gov-data-");
    await writeFile(join(workspace, "in.mp4"), "fake-mp4");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );

    const observedTimeouts: Array<number | undefined> = [];
    const service = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
        },
      },
      runner: async ({ args, timeoutMs }) => {
        observedTimeouts.push(timeoutMs);
        const out = args[args.length - 1];
        if (out && !out.includes("%")) {
          await writeFile(out, Buffer.from("out-bytes"));
        }
        return { stdout: "", stderr: "" };
      },
    });

    const localInstance = await createRuntimeTestInstance(dataDir);
    const context = await localInstance.getContext();
    const actor = await localInstance.serviceActor();
    const app = Fastify({ logger: false });
    await registerMediaProcessRoutes(app, {
      localAccess: {
        authenticate: async (_req: LocalAccessRequest) => actor,
      },
      localInstance,
      projects: {
        getProject: async () => ({
          id: "proj-gov",
          instance_id: context.instanceId,
          name: "Gov",
          work_dir: workspace,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      } as never,
      settings: {
        getInstanceSettings: async () =>
          ({
            mediaProcessTimeoutMs: 7_500,
            mediaProcessMaxFrames: 3,
            mediaProcessMaxClips: 2,
          }) as never,
      },
      mediaProcess: service,
    });

    try {
      const deniedScenes = await app.inject({
        method: "POST",
        url: "/api/media-process/scene-detect",
        payload: {
          projectId: "proj-gov",
          inputPath: "in.mp4",
          outputDir: "scenes",
          maxScenes: 4,
        },
      });
      expect(deniedScenes.statusCode).toBe(400);
      expect(deniedScenes.json().error.message).toContain("1 到 3");

      const deniedClips = await app.inject({
        method: "POST",
        url: "/api/media-process/clip",
        payload: {
          projectId: "proj-gov",
          clips: [
            { inputPath: "in.mp4", durationSeconds: 1 },
            { inputPath: "in.mp4", durationSeconds: 1 },
            { inputPath: "in.mp4", durationSeconds: 1 },
          ],
          outputPath: "merged.mp4",
        },
      });
      expect(deniedClips.statusCode).toBe(400);
      expect(deniedClips.json().error.message).toContain("最多拼接 2");

      const okFrame = await app.inject({
        method: "POST",
        url: "/api/media-process/extract-frame",
        payload: {
          projectId: "proj-gov",
          inputPath: "in.mp4",
          outputPath: "frame.png",
          mode: "first",
        },
      });
      expect(okFrame.statusCode).toBe(200);
      expect(observedTimeouts).toContain(7_500);
    } finally {
      await app.close();
    }
  });

  it("携带 X-KenFut-Rpc-Grant 时使用冻结作用域，Run 中止或代际变更后拒绝媒体处理", async () => {
    const workspace = await makeTempDir("kfw-mp-grant-ws-");
    const binDir = await makeTempDir("kfw-mp-grant-bin-");
    const dataDir = await makeTempDir("kfw-mp-grant-data-");
    await writeFile(join(workspace, "in.mp4"), "fake-mp4");
    const fakeFfmpeg = await createExecutableScript(
      binDir,
      "ffmpeg",
      "process.exit(0);",
    );
    const fakeFfprobe = await createExecutableScript(
      binDir,
      "ffprobe",
      "process.exit(0);",
    );
    const service = createMediaProcessService({
      probeOptions: {
        env: {
          PATH: "",
          [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
          [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
        },
      },
      runner: async ({ args }) => {
        const out = args[args.length - 1];
        if (out) await writeFile(out, Buffer.from("frame-bytes"));
        return { stdout: "", stderr: "" };
      },
    });

    const instanceId = "00000000-0000-4000-8000-000000000001";
    const localInstance = createLocalInstanceService({
      repository: { ensure: async () => instanceId },
      dataDir,
    });
    const actor = await localInstance.serviceActor();
    const taskId = "00000000-0000-4000-8000-000000000009";
    let generation = 1;
    const scopes = createExecutionScopes({
      localInstance,
      repository: {
        load: async () => ({
          preset: "design",
          branchGeneration: 1,
          state: "ready",
          scope: {
            instanceId,
            projectId: "00000000-0000-4000-8000-000000000002",
            taskId,
            generation,
            rootDirectory: workspace,
            additionalDirectories: [],
            sandboxMode: "workspace-write",
          },
        }),
      },
    });
    let runActive = true;
    const rpcGrantRegistry = createCanvasRpcGrantRegistry({
      executionScopes: scopes,
      isRunActive: () => runActive,
    });
    const scopeHandle = await scopes.openTask(actor, taskId);
    const issued = rpcGrantRegistry.issue({
      actor,
      instanceId,
      scopeHandle,
      runId: "run-mp-1",
    });

    const app = Fastify({ logger: false });
    await registerMediaProcessRoutes(app, {
      localAccess: {
        authenticate: async () => actor,
      },
      localInstance,
      projects: {
        getProject: async () => {
          throw new Error("should not call getProject");
        },
      } as never,
      rpcGrantRegistry,
      mediaProcess: service,
    });

    try {
      const ok = await app.inject({
        method: "POST",
        url: "/api/media-process/extract-frame",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          taskId,
          inputPath: "in.mp4",
          outputPath: "out.png",
          mode: "first",
        },
      });
      expect(ok.statusCode).toBe(200);

      generation = 2;
      const stale = await app.inject({
        method: "POST",
        url: "/api/media-process/extract-frame",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          taskId,
          inputPath: "in.mp4",
          outputPath: "out2.png",
          mode: "first",
        },
      });
      expect(stale.statusCode).toBe(409);

      generation = 1;
      runActive = false;
      const aborted = await app.inject({
        method: "POST",
        url: "/api/media-process/extract-frame",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          taskId,
          inputPath: "in.mp4",
          outputPath: "out3.png",
          mode: "first",
        },
      });
      expect(aborted.statusCode).toBe(409);

      // 执行中撤销授权或中止 Run 信号，立即中止写入且不写出目标文件
      runActive = true;
      let revokeDuringRun: (() => void) | undefined;
      const abortableService = createMediaProcessService({
        probeOptions: {
          env: {
            PATH: "",
            [MEDIA_PROCESS_CONFIG.envFfmpegPathKey]: fakeFfmpeg,
            [MEDIA_PROCESS_CONFIG.envFfprobePathKey]: fakeFfprobe,
          },
        },
        runner: async ({ args, signal: runSignal }) => {
          const out = args[args.length - 1];
          if (out) await writeFile(out, Buffer.from("should-not-commit"));
          revokeDuringRun?.();
          expect(runSignal?.aborted).toBe(true);
          return { stdout: "", stderr: "" };
        },
      });
      const parentAbort = new AbortController();
      const midFlightIssued = rpcGrantRegistry.issue({
        actor,
        instanceId,
        scopeHandle,
        runId: "run-mp-2",
        signal: parentAbort.signal,
      });
      revokeDuringRun = () => midFlightIssued.revoke();

      const appMid = Fastify({ logger: false });
      await registerMediaProcessRoutes(appMid, {
        localAccess: { authenticate: async () => actor },
        localInstance,
        projects: {
          getProject: async () => {
            throw new Error("unused");
          },
        } as never,
        rpcGrantRegistry,
        mediaProcess: abortableService,
      });
      try {
        const midAborted = await appMid.inject({
          method: "POST",
          url: "/api/media-process/extract-frame",
          headers: { [CANVAS_RPC_GRANT_HEADER]: midFlightIssued.grant.grantId },
          payload: {
            taskId,
            inputPath: "in.mp4",
            outputPath: "aborted-out.png",
            mode: "first",
          },
        });
        expect(midAborted.statusCode).toBe(499);
        await expect(
          stat(join(workspace, "aborted-out.png")),
        ).rejects.toThrow();

        // 父 Run signal 中止同样阻断写盘
        const parentAbortIssued = rpcGrantRegistry.issue({
          actor,
          instanceId,
          scopeHandle,
          runId: "run-mp-3",
          signal: parentAbort.signal,
        });
        revokeDuringRun = () => parentAbort.abort();
        const runStopped = await appMid.inject({
          method: "POST",
          url: "/api/media-process/extract-frame",
          headers: {
            [CANVAS_RPC_GRANT_HEADER]: parentAbortIssued.grant.grantId,
          },
          payload: {
            taskId,
            inputPath: "in.mp4",
            outputPath: "run-stopped-out.png",
            mode: "first",
          },
        });
        expect(runStopped.statusCode).toBe(499);
        await expect(
          stat(join(workspace, "run-stopped-out.png")),
        ).rejects.toThrow();
        parentAbortIssued.revoke();
      } finally {
        await appMid.close();
      }
    } finally {
      issued.revoke();
      await app.close();
    }
  });
});
