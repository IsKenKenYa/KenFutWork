import { randomUUID } from "node:crypto";
import type {
  ExecutionScopeHandle,
  ExecutionScopes,
} from "../execution/scope-service.js";
import type { LocalActor } from "../local-instance/types.js";

export const CANVAS_RPC_GRANT_CAPABILITY = "canvas-rpc-grant";
export const CANVAS_RPC_GRANT_HEADER = "x-kenfut-rpc-grant";

const DEFAULT_RPC_GRANT_TTL_MS = 60_000;

export class CanvasRpcGrantError extends Error {
  constructor(
    readonly code:
      | "rpc_grant_invalid"
      | "rpc_grant_forbidden"
      | "rpc_grant_expired"
      | "rpc_grant_run_aborted"
      | "rpc_grant_stale",
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "CanvasRpcGrantError";
  }
}

export interface CanvasRpcGrant {
  readonly grantId: string;
  readonly instanceId: string;
  readonly actor: LocalActor;
  readonly taskId: string;
  readonly runId?: string | undefined;
  readonly scopeHandle: ExecutionScopeHandle;
  readonly expectedScopeGeneration: number;
  readonly expectedBranchGeneration: number;
  readonly expiresAt: number;
  readonly isRunAborted: () => boolean;
}

export interface IssueCanvasRpcGrantInput {
  actor: LocalActor;
  instanceId: string;
  scopeHandle: ExecutionScopeHandle;
  runId?: string | undefined;
  signal?: AbortSignal | undefined;
  ttlMs?: number | undefined;
}

export interface CanvasRpcGrantRegistry {
  issue(input: IssueCanvasRpcGrantInput): {
    grant: CanvasRpcGrant;
    revoke: () => void;
  };
  verify(grantId: string, instanceId: string): Promise<CanvasRpcGrant>;
}

/**
 * 节点工具 WS RPC 短生命期授权表（内存态）：
 * 绑定发起 Run 的冻结 Task 作用域与授权代际，供后续 HTTP 回流请求
 * （`/api/agent/generate-*`、`/api/media-process/*`）核验 Run 与代际有效性。
 */
export function createCanvasRpcGrantRegistry(
  options: {
    ttlMs?: number | undefined;
    executionScopes?:
      | Pick<ExecutionScopes, "openTask">
      | (() => Pick<ExecutionScopes, "openTask"> | undefined)
      | undefined;
    isRunActive?: ((runId: string) => boolean) | undefined;
  } = {},
): CanvasRpcGrantRegistry {
  const grants = new Map<string, CanvasRpcGrant>();
  const defaultTtlMs = options.ttlMs ?? DEFAULT_RPC_GRANT_TTL_MS;
  const resolveExecutionScopes = () =>
    typeof options.executionScopes === "function"
      ? options.executionScopes()
      : options.executionScopes;

  return {
    issue(input) {
      const checkAborted = () =>
        Boolean(
          input.signal?.aborted ||
            (input.runId &&
              options.isRunActive &&
              !options.isRunActive(input.runId)),
        );
      if (checkAborted()) {
        throw new CanvasRpcGrantError(
          "rpc_grant_run_aborted",
          "原运行已停止，拒绝签发节点工具执行授权。",
          409,
        );
      }

      const scope = input.scopeHandle.describe();
      const grantId = randomUUID();
      const grant: CanvasRpcGrant = {
        grantId,
        instanceId: input.instanceId,
        actor: input.actor,
        taskId: scope.taskId,
        ...(input.runId ? { runId: input.runId } : {}),
        scopeHandle: input.scopeHandle,
        expectedScopeGeneration: scope.generation,
        expectedBranchGeneration: input.scopeHandle.branchGeneration,
        expiresAt: Date.now() + (input.ttlMs ?? defaultTtlMs),
        isRunAborted: checkAborted,
      };
      grants.set(grantId, grant);
      return {
        grant,
        revoke: () => {
          grants.delete(grantId);
        },
      };
    },

    async verify(grantId, instanceId) {
      const grant = grants.get(grantId);
      if (!grant) {
        throw new CanvasRpcGrantError(
          "rpc_grant_invalid",
          "节点工具执行授权不存在或已失效，请重新触发。",
          403,
        );
      }
      if (grant.instanceId !== instanceId) {
        throw new CanvasRpcGrantError(
          "rpc_grant_forbidden",
          "节点工具执行授权与当前实例不匹配。",
          403,
        );
      }
      if (Date.now() > grant.expiresAt) {
        grants.delete(grantId);
        throw new CanvasRpcGrantError(
          "rpc_grant_expired",
          "节点工具执行授权已过期，请重新触发。",
          403,
        );
      }
      if (grant.isRunAborted()) {
        throw new CanvasRpcGrantError(
          "rpc_grant_run_aborted",
          "原运行已停止，拒绝继续受理节点工具请求。",
          409,
        );
      }

      const executionScopes = resolveExecutionScopes();
      if (executionScopes) {
        const currentHandle = await executionScopes.openTask(
          grant.actor,
          grant.taskId,
        );
        const currentScope = currentHandle.describe();
        if (
          currentScope.generation !== grant.expectedScopeGeneration ||
          currentHandle.branchGeneration !== grant.expectedBranchGeneration ||
          currentHandle.preset !== grant.scopeHandle.preset
        ) {
          throw new CanvasRpcGrantError(
            "rpc_grant_stale",
            "原运行绑定的 Task 授权代际已变更，请重新发起任务。",
            409,
          );
        }
      } else {
        await grant.scopeHandle.resolvePath(".", "read");
      }

      return grant;
    },
  };
}
