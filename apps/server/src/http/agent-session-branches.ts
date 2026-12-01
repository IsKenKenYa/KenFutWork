import {
  agentSessionBranchRenameRequestSchema,
  agentSessionBranchRenameResponseSchema,
  agentSessionBranchTreeResponseSchema,
  applicationErrorResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AgentSessionBranchService } from "../agent/engine/branch-service.js";
import { BranchLookupError } from "../agent/engine/event-store.js";
import type { ThreadService } from "../features/chat/thread-service.js";
import type { LocalAccessVerifier } from "../features/local-access/types.js";
import type { LocalActor } from "../features/local-instance/types.js";
import { isZodError } from "./zod-error.js";

/**
 * 若调用方传入会话 ID（`chat_sessions.id`），通过 `threadService` 解析到绑定的真实 `threadId`；
 * 已是分支/线程 ID 时直接透传。
 */
async function resolveBranchThreadId(
  actor: LocalActor,
  threadOrSessionId: string,
  threadService?: ThreadService,
): Promise<string> {
  if (!threadService) return threadOrSessionId;
  const resolved = await threadService
    .resolveOwnedSessionThread(actor, threadOrSessionId)
    .catch(() => null);
  return resolved?.threadId ?? threadOrSessionId;
}

/**
 * 会话分支树路由：读取完整分支拓扑、重命名分支、切换活跃分支。
 *
 * 归属校验：本机实例鉴权给出 instanceId，事件存储的所有查询都带实例过滤；
 * 分支不属于该实例或该会话树时一律 404（不区分「不存在」与「不属于你」）。
 */
export async function registerAgentSessionBranchRoutes(
  app: FastifyInstance,
  options: {
    localAccess: LocalAccessVerifier;
    branches: AgentSessionBranchService;
    threadService?: ThreadService;
  },
) {
  app.get<{ Params: { threadId: string } }>(
    "/api/agent/threads/:threadId/branches",
    async (request, reply) => {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      try {
        const targetThreadId = await resolveBranchThreadId(
          actor,
          request.params.threadId,
          options.threadService,
        );
        const tree = await options.branches.listBranchTree(
          actor.instanceId,
          targetThreadId,
        );
        return reply
          .code(200)
          .send(agentSessionBranchTreeResponseSchema.parse(tree));
      } catch (error) {
        return sendBranchError(error, reply);
      }
    },
  );

  app.patch<{ Params: { threadId: string; branchId: string } }>(
    "/api/agent/threads/:threadId/branches/:branchId",
    async (request, reply) => {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      try {
        const payload = agentSessionBranchRenameRequestSchema.parse(
          request.body ?? {},
        );
        const label = payload.label.trim();
        const targetThreadId = await resolveBranchThreadId(
          actor,
          request.params.threadId,
          options.threadService,
        );
        const branch = await options.branches.renameBranch(
          actor.instanceId,
          targetThreadId,
          request.params.branchId,
          label.length > 0 ? label : null,
        );
        return reply
          .code(200)
          .send(agentSessionBranchRenameResponseSchema.parse({ branch }));
      } catch (error) {
        return sendBranchError(error, reply);
      }
    },
  );

  app.post<{ Params: { threadId: string; branchId: string } }>(
    "/api/agent/threads/:threadId/branches/:branchId/activate",
    async (request, reply) => {
      const actor = await options.localAccess.authenticate(request);
      if (!actor) return sendUnauthorized(reply);
      try {
        const targetThreadId = await resolveBranchThreadId(
          actor,
          request.params.threadId,
          options.threadService,
        );
        const tree = await options.branches.switchActiveBranch(
          actor.instanceId,
          targetThreadId,
          request.params.branchId,
        );
        return reply
          .code(200)
          .send(agentSessionBranchTreeResponseSchema.parse(tree));
      } catch (error) {
        return sendBranchError(error, reply);
      }
    },
  );
}

function sendUnauthorized(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: {
        code: "unauthorized",
        message: "本机连接凭据缺失或无效。",
      },
    }),
  );
}

function sendBranchError(error: unknown, reply: FastifyReply) {
  if (error instanceof BranchLookupError) {
    return reply.code(404).send(
      applicationErrorResponseSchema.parse({
        error: { code: "agent_branch_not_found", message: error.message },
      }),
    );
  }
  if (isZodError(error)) {
    return reply.code(400).send(
      applicationErrorResponseSchema.parse({
        error: { code: "invalid_input", message: "分支标签不合法。" },
      }),
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return reply.code(500).send(
    applicationErrorResponseSchema.parse({
      error: { code: "application_error", message },
    }),
  );
}
