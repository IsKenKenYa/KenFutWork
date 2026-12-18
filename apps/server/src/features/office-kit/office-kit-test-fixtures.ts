import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import type { StoredExecutionScope } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";

/**
 * office-kit 测试共用的真实执行作用域：在临时目录里建一个可写的 Task 工作目录，
 * 另建一个位于授权范围之外的目录，用来验证越界路径被拒绝。
 */
export async function createRealScopeFixture(
  sandboxMode: "workspace-write" | "read-only" = "workspace-write",
) {
  const baseDir = await mkdtemp(join(tmpdir(), "kfw-office-kit-"));
  const workDir = join(baseDir, "workspace");
  const outsideDir = join(baseDir, "outside");
  await mkdir(workDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  const root = await realpath(workDir);
  const outside = await realpath(outsideDir);

  const stored: StoredExecutionScope = {
    preset: "code",
    state: "ready",
    branchGeneration: 1,
    scope: {
      instanceId: "00000000-0000-4000-8000-000000000001",
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      generation: 1,
      rootDirectory: root,
      additionalDirectories: [],
      sandboxMode,
    },
  };
  const scopes = createExecutionScopes({
    repository: { load: async () => structuredClone(stored) },
    localInstance: createRuntimeTestInstance(stored.scope.instanceId),
  });
  const scopeHandle = await scopes.openTask(
    { instanceId: stored.scope.instanceId, accessClientId: null },
    stored.scope.taskId,
  );
  return {
    baseDir,
    root,
    outside,
    scopeHandle,
    cleanup: () => rm(baseDir, { recursive: true, force: true }),
  };
}
