import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import type { ServiceMap } from "../../kernel/types.js";
import { createCheckpointsPlugin } from "./plugin.js";

vi.mock("../../http/checkpoints.js", () => ({
  registerCheckpointsRoutes: vi.fn(async () => {}),
}));

it("检查点与共享Task宿主可装配，不在初始化时取得恢复宿主", async () => {
  let runtimeCheckpoints: ServiceMap["checkpoints"] | undefined;
  const kernel = composePlugins(
    loadServerEnv({}, {}),
    [
      createCheckpointsPlugin(),
      {
        name: "runtime-fixture",
        inject: [],
        apply(ctx) {
          ctx.register("agentRuns", () => {
            runtimeCheckpoints = ctx.get("checkpoints");
            return {} as ServiceMap["agentRuns"];
          });
          ctx.register("codeUi", () => {
            ctx.get("agentRuns");
            return {} as ServiceMap["codeUi"];
          });
        },
      },
    ],
    {
      app: {} as never,
      overrides: {
        persistence: {} as ServiceMap["persistence"],
        localAccess: {} as ServiceMap["localAccess"],
        settings: {} as ServiceMap["settings"],
        processSandbox: {} as ServiceMap["processSandbox"],
        executionScopes: {
          onRevoke: () => () => {},
        } as unknown as ServiceMap["executionScopes"],
      },
    },
  );
  expect(runtimeCheckpoints).toBe(kernel.get("checkpoints"));
  await kernel.dispose();
});

it("检查点 git 子进程将 killGraceMs 收敛到 100ms 上限，避免长轮询拖慢每轮快照", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kfw-cp-plugin-"));
  const workDir = join(dir, "work");
  const checkpointRoot = join(dir, "checkpoints");
  await mkdir(workDir, { recursive: true });
  const observedGraceMs: number[] = [];
  let configuredGraceMs = 2_000;
  const spawnCheckpoint = vi.fn(
    async (request: { limits: { killGraceMs: number } }) => {
      observedGraceMs.push(request.limits.killGraceMs);
      return {
        writeStdin: async () => {},
        endStdin: async () => {},
        waitForExit: async () => ({
          exitCode: 128,
          rangeEmpty: true,
          reason: "stop-after-first-probe",
        }),
        readOutput: async () => ({ data: "", nextOffset: 0, done: true }),
        snapshot: () => ({ discardedBytes: 0 }),
      };
    },
  );
  const kernel = composePlugins(
    loadServerEnv({}, { checkpointRoot }),
    [createCheckpointsPlugin()],
    {
      app: {} as never,
      overrides: {
        persistence: {
          forInstance: () => ({
            query: async () => [],
            queryOne: async () => null,
          }),
        } as unknown as ServiceMap["persistence"],
        localAccess: {} as ServiceMap["localAccess"],
        settings: {
          getInstanceSettings: async () => ({
            executeTimeoutMs: 30_000,
            processMaxOutputBytes: 65_536,
            processPreviewMaxChars: 4_096,
            processYieldMs: 50,
            processKillGraceMs: configuredGraceMs,
          }),
        } as unknown as ServiceMap["settings"],
        processSandbox: {
          spawnCheckpoint,
        } as unknown as ServiceMap["processSandbox"],
        executionScopes: {
          onRevoke: () => () => {},
        } as unknown as ServiceMap["executionScopes"],
      },
    },
  );

  try {
    const scope = {
      agentId: "main",
      preset: "code" as const,
      describe: () => ({
        instanceId: "inst-1",
        projectId: "proj-1",
        taskId: "task-1",
        generation: 1,
        rootDirectory: workDir,
        additionalDirectories: [],
        sandboxMode: "workspace-write" as const,
      }),
      resolvePath: async (p: string) => (p === "." ? workDir : p),
      derive: () => scope,
    };
    await expect(
      kernel.get("checkpoints").captureTurnBoundary({
        scope: scope as never,
        actor: { instanceId: "inst-1", accessClientId: "client-1" },
        runId: "run-1",
        phase: "pre",
      }),
    ).rejects.toThrow("stop-after-first-probe");
    expect(observedGraceMs.length).toBeGreaterThan(0);
    expect(observedGraceMs.every((value) => value === 100)).toBe(true);

    // 配置值低于 100ms 时保持原值不放大
    configuredGraceMs = 50;
    observedGraceMs.length = 0;
    await expect(
      kernel.get("checkpoints").captureTurnBoundary({
        scope: scope as never,
        actor: { instanceId: "inst-1", accessClientId: "client-1" },
        runId: "run-2",
        phase: "pre",
      }),
    ).rejects.toThrow("stop-after-first-probe");
    expect(observedGraceMs.length).toBeGreaterThan(0);
    expect(observedGraceMs.every((value) => value === 50)).toBe(true);
  } finally {
    await kernel.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
