import { randomUUID } from "node:crypto";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import {
  createRuntimeTestInstance,
  RUNTIME_TEST_ACTOR,
  RUNTIME_TEST_INSTANCE_ID,
} from "../../agent/runtime-test-fixtures.js";
import type { LocalActor } from "../local-instance/types.js";
import type { ScopeRepository } from "./scope-repository.js";
import {
  createExecutionScopes,
  type ExecutionScopeHandle,
} from "./scope-service.js";

/**
 * 内存执行作用域：真实的 `createExecutionScopes` + 内存仓储。
 *
 * 单元测试不依赖 Postgres，但打开的仍是真实 `ExecutionScopeHandle`
 * （路径核对、代际判定、只读收窄都由生产代码执行）；只把「仓储读哪条 Task」
 * 换成内存表，和 `runtime-test-fixtures.ts` 的实例服务替身同一口径。
 */
export interface MemoryExecutionScope {
  actor: LocalActor;
  scope: ExecutionScopeHandle;
  /** 真实作用域服务：测试可直接用 `openTask` 复现打开失败的口径。 */
  scopes: ReturnType<typeof createExecutionScopes>;
}

export async function createMemoryExecutionScope(options: {
  rootDirectory: string;
  taskId?: string;
  projectId?: string;
  branchGeneration?: number;
}): Promise<MemoryExecutionScope> {
  const taskId = options.taskId ?? randomUUID();
  const projectId = options.projectId ?? randomUUID();
  const branchGeneration = options.branchGeneration ?? 1;
  const identity: CodeExecutionScope = {
    instanceId: RUNTIME_TEST_INSTANCE_ID,
    projectId,
    taskId,
    generation: 1,
    rootDirectory: options.rootDirectory,
    additionalDirectories: [],
    sandboxMode: "workspace-write",
  };
  const repository: ScopeRepository = {
    async load(instanceId, requestedTaskId) {
      if (instanceId !== identity.instanceId || requestedTaskId !== taskId)
        return null;
      return {
        preset: "code",
        scope: structuredClone(identity),
        state: "ready",
        branchGeneration,
      };
    },
  };
  const scopes = createExecutionScopes({
    repository,
    localInstance: createRuntimeTestInstance(),
  });
  const actor: LocalActor = RUNTIME_TEST_ACTOR;
  const scope = await scopes.openTask(actor, taskId);
  return { actor, scope, scopes };
}
