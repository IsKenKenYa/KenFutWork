import { randomUUID } from "node:crypto";
import {
  type AcpRpcRequest,
  type AcpRpcResponse,
  type AcpSessionUpdate,
  type AcpStopReason,
  acpInitializeParamsSchema,
  acpRpcRequestSchema,
  acpSessionCancelParamsSchema,
  acpSessionNewParamsSchema,
  acpSessionNewResultSchema,
  acpSessionPromptParamsSchema,
  acpSessionPromptResultSchema,
} from "@kenfutwork/shared";
import type { LocalActor } from "../local-instance/types.js";
import {
  ACP_ERROR_CODES,
  ACP_METHODS,
  initializeResult,
  jsonRpcError,
  jsonRpcResult,
  negotiateProtocolVersion,
  toRpcError,
} from "./protocol.js";
import {
  type AcpAgentHost,
  AcpError,
  type AcpService,
  type AcpSessionRecord,
} from "./types.js";

/**
 * ACP JSON-RPC 服务：协议分派、会话登记与单轮在途保护。
 *
 * 会话登记是内存态：进程重启即失效，外部客户端需要重新 `session/new`。
 * 每次请求都按当前接入身份核对会话属主实例，跨实例的会话 id 一律按「不存在」处理，
 * 不给资源枚举留信号。
 */

/**
 * ACP 会话表的活跃上限：会话记录只存在内存里，外部客户端不关闭会话时只增不减。
 * 达到上限后淘汰最久未活动的空闲会话并关闭其绑定；在途提示不淘汰，避免掐断正在回传的回复。
 * 这是进程内存保护值，不是用户可调的执行限额，故不放进治理表。
 */
const MAX_ACTIVE_SESSIONS = 64;

export interface CreateAcpServiceOptions {
  host: AcpAgentHost;
  /** `initialize` 回报的代理身份（与实例版本同源）。 */
  agentName: string;
  agentVersion: string;
  /** 会话 id 工厂；测试可固定。 */
  sessionIdFactory?: () => string;
}

/** 在途提示：客户端取消或宿主关闭时中止本轮。 */
type InflightPrompt = { controller: AbortController };

export function createAcpService(options: CreateAcpServiceOptions): AcpService {
  const sessions = new Map<string, AcpSessionRecord>();
  const inflight = new Map<string, InflightPrompt>();
  const sessionIdFactory =
    options.sessionIdFactory ?? (() => `acp_${randomUUID()}`);

  const requireSession = (actor: LocalActor, sessionId: string) => {
    const record = sessions.get(sessionId);
    if (!record || record.instanceId !== actor.instanceId)
      throw new AcpError(
        ACP_ERROR_CODES.application,
        `ACP 会话不存在或已结束：${sessionId}。请重新建立会话。`,
      );
    return record;
  };

  /** 访问过就把记录移到表尾：淘汰始终从表头（最旧空闲）开始。 */
  const touchSession = (sessionId: string, record: AcpSessionRecord) => {
    sessions.delete(sessionId);
    sessions.set(sessionId, record);
  };

  /**
   * 超出上限时淘汰最久未活动的空闲会话并关闭其绑定。
   * 新建的会话本身不参与本轮淘汰；其余会话都在途时暂时超出上限，等下一次新建再淘汰。
   */
  const enforceSessionCap = async (keepSessionId: string) => {
    if (sessions.size <= MAX_ACTIVE_SESSIONS) return;
    for (const [id, record] of sessions) {
      if (id === keepSessionId || inflight.has(id)) continue;
      sessions.delete(id);
      await record.binding.close();
      if (sessions.size <= MAX_ACTIVE_SESSIONS) return;
    }
  };

  /** 把提示内容块拼成纯文本；本批只支持文本块，其他类型如实拒绝。 */
  const promptText = (blocks: ReadonlyArray<Record<string, unknown>>) => {
    if (blocks.length === 0)
      throw new AcpError(ACP_ERROR_CODES.invalidParams, "提示内容不能为空。");
    const parts: string[] = [];
    for (const block of blocks) {
      if (block.type !== "text" || typeof block.text !== "string")
        throw new AcpError(
          ACP_ERROR_CODES.invalidParams,
          "本机 ACP 只接受文本内容块，请把图片或附件改为文字描述后重发。",
        );
      if (!block.text.trim())
        throw new AcpError(
          ACP_ERROR_CODES.invalidParams,
          "文本内容块不能为空白。",
        );
      parts.push(block.text);
    }
    return parts.join("\n");
  };

  const dispatch = async (
    actor: LocalActor,
    request: AcpRpcRequest,
  ): Promise<unknown> => {
    switch (request.method) {
      case ACP_METHODS.initialize: {
        const parsed = acpInitializeParamsSchema.safeParse(request.params);
        if (!parsed.success)
          throw new AcpError(
            ACP_ERROR_CODES.invalidParams,
            "initialize 参数不合法：需要 protocolVersion。",
          );
        negotiateProtocolVersion(parsed.data.protocolVersion);
        return initializeResult({
          agentName: options.agentName,
          agentVersion: options.agentVersion,
        });
      }
      case ACP_METHODS.sessionNew: {
        const parsed = acpSessionNewParamsSchema.safeParse(request.params);
        if (!parsed.success)
          throw new AcpError(
            ACP_ERROR_CODES.invalidParams,
            "session/new 参数不合法：需要 taskId，可选 cwd 与 model。",
          );
        const binding = await options.host.open(actor, {
          taskId: parsed.data.taskId,
          ...(parsed.data.cwd ? { cwd: parsed.data.cwd } : {}),
          ...(parsed.data.model ? { model: parsed.data.model } : {}),
        });
        const sessionId = sessionIdFactory();
        sessions.set(sessionId, { binding, instanceId: actor.instanceId });
        await enforceSessionCap(sessionId);
        return acpSessionNewResultSchema.parse({ sessionId });
      }
      case ACP_METHODS.sessionPrompt: {
        const parsed = acpSessionPromptParamsSchema.safeParse(request.params);
        if (!parsed.success)
          throw new AcpError(
            ACP_ERROR_CODES.invalidParams,
            "session/prompt 参数不合法：需要 sessionId 与 prompt 内容块数组。",
          );
        const record = requireSession(actor, parsed.data.sessionId);
        if (inflight.has(parsed.data.sessionId))
          throw new AcpError(
            ACP_ERROR_CODES.promptInFlight,
            "该会话上一轮仍在运行；等它结束或先发送 session/cancel。",
          );
        touchSession(parsed.data.sessionId, record);
        const text = promptText(parsed.data.prompt);
        const controller = new AbortController();
        inflight.set(parsed.data.sessionId, { controller });
        const updates: AcpSessionUpdate[] = [];
        try {
          const stopReason: AcpStopReason = await options.host.prompt({
            actor,
            session: record.binding,
            text,
            signal: controller.signal,
            onUpdate: async (update) => {
              updates.push(update);
            },
          });
          return acpSessionPromptResultSchema.parse({ stopReason, updates });
        } finally {
          inflight.delete(parsed.data.sessionId);
        }
      }
      case ACP_METHODS.sessionCancel: {
        const parsed = acpSessionCancelParamsSchema.safeParse(request.params);
        if (!parsed.success)
          throw new AcpError(
            ACP_ERROR_CODES.invalidParams,
            "session/cancel 参数不合法：需要 sessionId。",
          );
        const record = requireSession(actor, parsed.data.sessionId);
        const pending = inflight.get(parsed.data.sessionId);
        if (!pending) return { canceled: false };
        pending.controller.abort();
        await options.host.cancel(actor, record.binding);
        return { canceled: true };
      }
      default:
        throw new AcpError(
          ACP_ERROR_CODES.methodNotFound,
          `未实现的 ACP 方法：${request.method}。`,
        );
    }
  };

  return {
    async handle(actor, body): Promise<AcpRpcResponse | undefined> {
      const parsed = acpRpcRequestSchema.safeParse(body);
      if (!parsed.success) {
        // 信封本身不合法：JSON-RPC 规范要求 id 为 null 的 -32600 响应。
        return jsonRpcError(null, {
          code: ACP_ERROR_CODES.invalidRequest,
          message:
            '请求不是合法的 JSON-RPC 2.0 信封：需要 jsonrpc="2.0" 与非空 method。',
        });
      }
      const request = parsed.data;
      const id = request.id;
      if (id === undefined) {
        // 通知不返回响应；错误只在协议层保持静默（规范要求）。
        await dispatch(actor, request).catch((error: unknown) => {
          if (error instanceof AcpError) return undefined;
          throw error;
        });
        return;
      }
      try {
        return jsonRpcResult(id, await dispatch(actor, request));
      } catch (error) {
        return jsonRpcError(id, toRpcError(error));
      }
    },
    async close() {
      for (const pending of inflight.values()) pending.controller.abort();
      inflight.clear();
      for (const record of sessions.values()) await record.binding.close();
      sessions.clear();
    },
  };
}
