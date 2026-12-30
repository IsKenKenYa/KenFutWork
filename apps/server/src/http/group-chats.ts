import {
  groupChatCreateRequestSchema,
  groupChatListResponseSchema,
  groupChatMessageRequestSchema,
  groupChatSummarySchema,
  groupChatUpdateRequestSchema,
} from "@kenfutwork/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { LocalAccessService } from "../features/local-access/types.js";
import {
  GroupChatError,
  type GroupChatService,
} from "../features/local-agents/group-chat-service.js";

const updateAgentBodySchema = z
  .object({
    agentRef: z.string().trim().min(1).max(160),
  })
  .strict();

export const LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE =
  "智能体团队插件未安装或已停用，仅保留历史记录，无法继续对话。";

export function registerGroupChatRoutes(
  app: FastifyInstance,
  deps: {
    localAccess: Pick<LocalAccessService, "authenticate">;
    service: GroupChatService;
    /** 可选门控：返回 false 时保留只读历史与删除/停止，拒绝建群、改绑与继续发消息。 */
    ensureEnabled?: () => boolean | Promise<boolean>;
    stopConversation?: (conversationId: string) => void | Promise<void>;
    dispatchTargets?: (input: {
      actor: import("../features/local-instance/types.js").LocalActor;
      conversationId: string;
      messageId: string;
      targets: readonly string[];
      content: string;
    }) => Promise<string[]>;
  },
) {
  const rejectIfDisabled = async (
    reply: import("fastify").FastifyReply,
  ): Promise<boolean> => {
    if (!deps.ensureEnabled) return false;
    const enabled = await deps.ensureEnabled();
    if (enabled) return false;
    void reply.code(409).send({
      error: {
        code: "plugin_disabled",
        message: LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE,
      },
    });
    return true;
  };
  app.get("/api/conversations/agents", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const conversations = await deps.service.listConversations(actor);
    return groupChatListResponseSchema.parse({ conversations });
  });

  app.post("/api/group-chats", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    if (await rejectIfDisabled(reply)) return;
    const parsed = groupChatCreateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: parsed.error.issues[0]?.message ?? "群聊创建参数不合法。",
        },
      });
    }
    try {
      const created = await deps.service.createGroupChat(actor, parsed.data);
      return reply.code(201).send(groupChatSummarySchema.parse(created));
    } catch (error) {
      if (error instanceof GroupChatError) {
        return reply.code(error.statusCode).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.patch("/api/conversations/:id/agent", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    if (await rejectIfDisabled(reply)) return;
    const { id } = request.params as { id: string };
    const parsed = updateAgentBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: "invalid_request", message: "请提供有效的 agentRef。" },
      });
    }
    try {
      const updated = await deps.service.setSingleConversationAgent(
        actor,
        id,
        parsed.data.agentRef,
      );
      return groupChatSummarySchema.parse(updated);
    } catch (error) {
      if (error instanceof GroupChatError) {
        return reply.code(error.statusCode).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.post("/api/group-chats/:id/messages", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    if (await rejectIfDisabled(reply)) return;
    const { id } = request.params as { id: string };
    const parsed = groupChatMessageRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: "invalid_request", message: "群聊消息参数不合法。" },
      });
    }
    try {
      const outcome = await deps.service.recordAndResolveGroupMessage(
        actor,
        id,
        parsed.data,
      );
      let runIds: string[] = [];
      if (!outcome.replayed && deps.dispatchTargets) {
        runIds = await deps.dispatchTargets({
          actor,
          conversationId: id,
          messageId: outcome.id,
          targets: outcome.targets,
          content: parsed.data.content,
        });
      }
      return reply.code(200).send({ ...outcome, runIds });
    } catch (error) {
      if (error instanceof GroupChatError) {
        return reply.code(error.statusCode).send({
          error: { code: error.code, message: error.message },
        });
      }
      throw error;
    }
  });

  app.post("/api/group-chats/:id/stop", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const { id } = request.params as { id: string };
    const existing = await deps.service.getConversation(actor, id);
    if (!existing) {
      return reply.code(404).send({
        error: { code: "not_found", message: "未找到对应群聊。" },
      });
    }
    await deps.stopConversation?.(id);
    return { stopped: true, id };
  });

  app.patch("/api/group-chats/:id", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const { id } = request.params as { id: string };
    const parsed = groupChatUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: parsed.error.issues[0]?.message ?? "群聊更新参数不合法。",
        },
      });
    }
    const updated = await deps.service.updateGroupChat(actor, id, parsed.data);
    if (!updated) {
      return reply.code(404).send({
        error: { code: "not_found", message: "未找到对应群聊。" },
      });
    }
    return reply.code(200).send(groupChatSummarySchema.parse(updated));
  });

  app.delete("/api/group-chats/:id", async (request, reply) => {
    const actor = await deps.localAccess.authenticate(request);
    if (!actor) {
      return reply.code(401).send({
        error: { code: "unauthenticated", message: "请重新建立本机连接。" },
      });
    }
    const { id } = request.params as { id: string };
    await deps.stopConversation?.(id);
    const deleted = await deps.service.deleteGroupChat(actor, id);
    if (!deleted) {
      return reply.code(404).send({
        error: { code: "not_found", message: "未找到对应群聊。" },
      });
    }
    return { deleted: true, id };
  });
}
