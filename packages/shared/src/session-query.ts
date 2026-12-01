import { z } from "zod";

/** 跨会话全文搜索的查询参数校验。 */
export const sessionSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SessionSearchQuery = z.infer<typeof sessionSearchQuerySchema>;

/** 片段中的关键字高亮区间（左闭右开字符下标）。 */
export const sessionSearchHighlightSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
export type SessionSearchHighlight = z.infer<
  typeof sessionSearchHighlightSchema
>;

/** 跨会话搜索单条命中项。 */
export const sessionSearchMatchSchema = z.object({
  sessionId: z.string().min(1),
  threadId: z.string().min(1),
  title: z.string(),
  projectId: z.string().nullable(),
  mode: z.string().nullable(),
  eventId: z.string().nullable(),
  seq: z.number().int().nullable(),
  eventType: z.string().nullable(),
  matchedField: z.enum(["title", "message", "tool_result"]),
  snippet: z.string(),
  highlights: z.array(sessionSearchHighlightSchema),
  createdAt: z.string(),
});
export type SessionSearchMatch = z.infer<typeof sessionSearchMatchSchema>;

/** 跨会话全文搜索响应结构。 */
export const sessionSearchResponseSchema = z.object({
  query: z.string(),
  matches: z.array(sessionSearchMatchSchema),
});
export type SessionSearchResponse = z.infer<typeof sessionSearchResponseSchema>;

/** 会话导出格式参数。 */
export const sessionExportFormatSchema = z
  .enum(["markdown", "json"])
  .default("markdown");
export type SessionExportFormat = z.infer<typeof sessionExportFormatSchema>;

export const sessionExportQuerySchema = z.object({
  format: sessionExportFormatSchema,
});
export type SessionExportQuery = z.infer<typeof sessionExportQuerySchema>;

/** 导出对话里的工具调用摘要（不含原始大二进制或敏感凭据）。 */
export const sessionExportToolCallSummarySchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  summary: z.string(),
});
export type SessionExportToolCallSummary = z.infer<
  typeof sessionExportToolCallSummarySchema
>;

/** 导出对话记录单条条目。 */
export const sessionExportEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  eventType: z.string(),
  role: z.enum(["user", "assistant", "tool", "system"]),
  text: z.string(),
  toolCalls: z.array(sessionExportToolCallSummarySchema).optional(),
  toolName: z.string().optional(),
  isError: z.boolean().optional(),
  createdAt: z.string(),
});
export type SessionExportEntry = z.infer<typeof sessionExportEntrySchema>;

/** 会话 JSON 导出响应结构。 */
export const sessionExportJsonResponseSchema = z.object({
  sessionId: z.string().min(1),
  threadId: z.string().min(1),
  title: z.string(),
  projectId: z.string().nullable(),
  mode: z.string().nullable(),
  exportedAt: z.string(),
  entries: z.array(sessionExportEntrySchema),
});
export type SessionExportJsonResponse = z.infer<
  typeof sessionExportJsonResponseSchema
>;
