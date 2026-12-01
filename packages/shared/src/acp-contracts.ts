/**
 * Agent Client Protocol（ACP）本机 JSON-RPC 契约。
 *
 * 外部编辑器（Zed、JetBrains 等支持 ACP 的客户端）经 `POST /api/acp/rpc` 与本机实例
 * 往返 JSON-RPC 2.0 信封：`initialize` 协商能力、`session/new` 绑定真实 Task、
 * `session/prompt` 运行一轮、`session/cancel` 取消本轮。
 *
 * HTTP 是请求-响应传输，没有推送通道：本轮产生的 `session/update` 通知收集在
 * `session/prompt` 结果里一并回传（`updates` 字段），客户端按标准更新形状消费。
 * 唯一属主是本文件；服务端 `features/acp/protocol.ts` 只组合信封与错误码，不复制结构。
 */

import { z } from "zod";

/** JSON-RPC 2.0 请求标识：字符串或整数；通知（notification）不带 id。 */
export const acpRpcIdSchema = z.union([z.string().min(1), z.number().int()]);
export type AcpRpcId = z.infer<typeof acpRpcIdSchema>;

/** 文本内容块：外部客户端发送的提示与代理回传的更新共用同一形状。 */
export const acpTextContentBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

/** 工具类别：只用于客户端图标与分组，不参与执行判定。 */
export const acpToolKindSchema = z.enum([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "other",
]);
export type AcpToolKind = z.infer<typeof acpToolKindSchema>;

/** 工具生命周期状态。 */
export const acpToolStatusSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "failed",
]);

/**
 * 会话更新（`session/update` 通知的 `update` 字段）。
 * 第一批承载代理正文、思考段与工具生命周期；未支持的更新类型不发明空壳。
 */
export const acpSessionUpdateSchema = z.discriminatedUnion("sessionUpdate", [
  z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    /** 一轮内的消息归并标识；缺省表示客户端按顺序拼接。 */
    messageId: z.string().min(1).optional(),
    content: acpTextContentBlockSchema,
  }),
  z.object({
    sessionUpdate: z.literal("agent_thought_chunk"),
    messageId: z.string().min(1).optional(),
    content: acpTextContentBlockSchema,
  }),
  z.object({
    sessionUpdate: z.literal("tool_call"),
    toolCallId: z.string().min(1),
    title: z.string(),
    kind: acpToolKindSchema,
    status: acpToolStatusSchema,
    rawInput: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    sessionUpdate: z.literal("tool_call_update"),
    toolCallId: z.string().min(1),
    status: acpToolStatusSchema,
    content: z
      .array(
        z.object({
          type: z.literal("content"),
          content: acpTextContentBlockSchema,
        }),
      )
      .optional(),
    rawOutput: z.unknown().optional(),
  }),
]);

export type AcpSessionUpdate = z.infer<typeof acpSessionUpdateSchema>;

/** JSON-RPC 2.0 请求信封；`id` 缺省即通知。 */
export const acpRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: acpRpcIdSchema.optional(),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

export type AcpRpcRequest = z.infer<typeof acpRpcRequestSchema>;

/** JSON-RPC 2.0 错误对象。 */
export const acpRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string().min(1),
  data: z.unknown().optional(),
});

export type AcpRpcError = z.infer<typeof acpRpcErrorSchema>;

/** JSON-RPC 2.0 响应信封：成功带 `result`，失败带 `error`，二者互斥。 */
export const acpRpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: acpRpcIdSchema.nullable(),
  result: z.unknown().optional(),
  error: acpRpcErrorSchema.optional(),
});

export type AcpRpcResponse = z.infer<typeof acpRpcResponseSchema>;

/** `initialize` 入参：客户端协议版本与能力声明。 */
export const acpInitializeParamsSchema = z.object({
  protocolVersion: z.number().int().positive(),
  clientCapabilities: z.record(z.string(), z.unknown()).optional(),
  clientInfo: z
    .object({
      name: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
});

export type AcpInitializeParams = z.infer<typeof acpInitializeParamsSchema>;

/** `initialize` 结果：协商后的协议版本与本代理声明的能力。 */
export const acpInitializeResultSchema = z.object({
  protocolVersion: z.number().int().positive(),
  agentCapabilities: z.object({
    /** 本机不提供 `session/load` 历史回放；外部客户端按新会话工作。 */
    loadSession: z.boolean(),
    promptCapabilities: z.object({
      image: z.boolean(),
      audio: z.boolean(),
      embeddedContext: z.boolean(),
    }),
  }),
  agentInfo: z.object({ name: z.string().min(1), version: z.string().min(1) }),
  /** 本机实例用一次性接入凭据，不提供 ACP 内的登录方法。 */
  authMethods: z.array(z.unknown()),
});

export type AcpInitializeResult = z.infer<typeof acpInitializeResultSchema>;

/** `session/new` 入参。 */
export const acpSessionNewParamsSchema = z.object({
  /** 外部客户端的工作目录；提供时必须等于 Task 主目录，服务端只作核对，不据此签发授权。 */
  cwd: z.string().min(1).optional(),
  /** KenFutWork Task id：执行作用域的唯一来源。 */
  taskId: z.string().min(1),
  /** 供应商与模型完整标识（`<实例>:<模型>`）；缺省沿用会话默认。 */
  model: z.string().min(1).max(200).optional(),
  /** 外部客户端声明的 MCP 服务；本批只回显不接管，保留字段以便后续接入。 */
  mcpServers: z.array(z.unknown()).optional(),
});

export type AcpSessionNewParams = z.infer<typeof acpSessionNewParamsSchema>;

/** `session/new` 结果。 */
export const acpSessionNewResultSchema = z.object({
  sessionId: z.string().min(1),
});

/** `session/prompt` 入参：一组内容块，本批只接受文本块。 */
export const acpSessionPromptParamsSchema = z.object({
  sessionId: z.string().min(1),
  prompt: z.array(z.looseObject({ type: z.string().min(1) })),
});

export type AcpSessionPromptParams = z.infer<
  typeof acpSessionPromptParamsSchema
>;

/** 停止原因：与 ACP 标准取值一致。 */
export const acpStopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "refusal",
  "cancelled",
]);

export type AcpStopReason = z.infer<typeof acpStopReasonSchema>;

/** `session/prompt` 结果：停止原因与本轮收集到的会话更新。 */
export const acpSessionPromptResultSchema = z.object({
  stopReason: acpStopReasonSchema,
  /** HTTP 传输没有推送通道，本轮 `session/update` 在此回传；顺序与产生顺序一致。 */
  updates: z.array(acpSessionUpdateSchema),
});

export type AcpSessionPromptResult = z.infer<
  typeof acpSessionPromptResultSchema
>;

/** `session/cancel` 入参。 */
export const acpSessionCancelParamsSchema = z.object({
  sessionId: z.string().min(1),
});

/** `session/update` 通知体（stdio 传输或后续 SSE 通道使用）。 */
export const acpSessionUpdateNotificationSchema = z.object({
  sessionId: z.string().min(1),
  update: acpSessionUpdateSchema,
});

export type AcpSessionUpdateNotification = z.infer<
  typeof acpSessionUpdateNotificationSchema
>;
