import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getCapabilities } from "./probe.js";
import { runMediaCommand } from "./runner.js";
import { createMediaProcessService } from "./service.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("media-process conditional real ffmpeg smoke test", async () => {
  const caps = await getCapabilities();

  it.skipIf(!caps.available)(
    "extracts frames, detects scenes, trims/concats clips, and extracts audio using real ffmpeg",
    async () => {
      const workspace = await makeTempDir("kfw-mp-real-");
      const service = createMediaProcessService();
      const inputVideo = join(workspace, "synthetic.mp4");

      await runMediaCommand({
        binaryPath: caps.ffmpegPath ?? "ffmpeg",
        args: [
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=duration=2:size=160x120:rate=10",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440:duration=2",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          inputVideo,
        ],
      });

      const firstFrame = await service.extractFrame(
        { kind: "root", rootDir: workspace },
        {
          inputPath: "synthetic.mp4",
          outputPath: "frames/first.png",
          mode: "first",
        },
      );
      expect(firstFrame.sizeBytes).toBeGreaterThan(0);

      const lastFrame = await service.extractFrame(
        { kind: "root", rootDir: workspace },
        {
          inputPath: "synthetic.mp4",
          outputPath: "frames/last.png",
          mode: "last",
        },
      );
      expect(lastFrame.sizeBytes).toBeGreaterThan(0);

      const scenes = await service.detectScenes(
        { kind: "root", rootDir: workspace },
        { inputPath: "synthetic.mp4", outputDir: "scenes", threshold: 0.3 },
      );
      expect(scenes.shots.length).toBeGreaterThanOrEqual(1);
      expect(scenes.shots[0]?.imagePath).toContain("scene_0001.png");

      const clipped = await service.trimAndConcatClips(
        { kind: "root", rootDir: workspace },
        {
          clips: [
            {
              inputPath: "synthetic.mp4",
              startSeconds: 0,
              durationSeconds: 0.5,
            },
            {
              inputPath: "synthetic.mp4",
              startSeconds: 1,
              durationSeconds: 0.5,
            },
          ],
          outputPath: "merged.mp4",
          reencode: true,
        },
      );
      expect(clipped.sizeBytes).toBeGreaterThan(0);

      const audio = await service.extractAudioTrack(
        { kind: "root", rootDir: workspace },
        { inputPath: "synthetic.mp4", outputPath: "audio.wav", format: "wav" },
      );
      expect(audio.sizeBytes).toBeGreaterThan(0);
    },
  );
});
