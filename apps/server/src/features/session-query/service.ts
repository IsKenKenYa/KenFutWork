import type {
  SessionExportEntry,
  SessionExportFormat,
  SessionExportJsonResponse,
  SessionExportToolCallSummary,
  SessionSearchHighlight,
  SessionSearchMatch,
  SessionSearchResponse,
} from "@kenfutwork/shared";
import type { PersistenceService } from "../persistence/types.js";
import {
  type SessionEventExportRow,
  type SessionEventSearchRow,
  SessionQueryError,
  type SessionQueryRepository,
  type SessionQueryService,
  type SessionTitleMatchRow,
} from "./types.js";

const SNIPPET_RADIUS = 64;
const MAX_TOOL_SUMMARY_CHARS = 240;
// 单次会话导出响应的有界上限（防超大历史会话序列化 OOM 的接口安全兜底，非治理运行期配额）。
const MAX_EXPORT_ENTRIES = 2000;
const MAX_EXPORT_BYTES = 4 * 1024 * 1024;
const MAX_EXPORT_FETCH_EVENTS = MAX_EXPORT_ENTRIES + 1;
const EXPORT_TRUNCATION_NOTICE =
  "[已省略其余历史消息：超出单次导出上限（最多 2000 条记录或 4 MiB）]";

type RawTitleRow = {
  session_id: string;
  thread_id: string;
  title: string | null;
  project_id: string | null;
  mode: string | null;
  created_at: string | Date;
};

type RawEventSearchRow = {
  event_id: string;
  thread_id: string;
  seq: string | number;
  event_type: string;
  payload: unknown;
  created_at: string | Date;
  session_id: string;
  title: string | null;
  project_id: string | null;
  mode: string | null;
};

type RawOwnerRow = {
  session_id: string;
  thread_id: string;
  title: string | null;
  project_id: string | null;
  mode: string | null;
};

type RawExportEventRow = {
  id: string;
  seq: string | number;
  event_type: string;
  payload: unknown;
  created_at: string | Date;
};

function toIsoTimestamp(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** 转义 LIKE/ILIKE 通配符，防止用户关键字里的 % 或 _ 触发全表通配。 */
export function escapeLikePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, "\\$&")}%`;
}

/** 隐藏常见密钥、令牌与带密码 URL，避免搜索摘要或导出记录泄漏凭据。 */
export function redactSecrets(value: string): string {
  return value
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[已隐藏]")
    .replace(
      /(["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|passwd|authorization|credential|token)\b["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)/gi,
      (_full, prefix: string, rawVal: string) => {
        if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
          return `${prefix}"[已隐藏]"`;
        }
        if (rawVal.startsWith("'") && rawVal.endsWith("'")) {
          return `${prefix}'[已隐藏]'`;
        }
        return `${prefix}[已隐藏]`;
      },
    )
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[已隐藏]")
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, "//[已隐藏]@");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isContentRef(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.sha256 === "string" &&
    typeof value.encoding === "string"
  );
}

function isLikelyBase64Blob(value: string): boolean {
  if (/^data:[^;]+;base64,/i.test(value)) return true;
  return value.length >= 256 && /^[A-Za-z0-9+/=]+$/.test(value);
}

function sanitizeArgumentValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[已省略]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (isLikelyBase64Blob(value)) return "[二进制数据已省略]";
    const cleaned = redactSecrets(value);
    return cleaned.length > 160 ? `${cleaned.slice(0, 160)}…` : cleaned;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (isContentRef(value)) return "[外置内容已省略]";
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 8)
      .map((item) => sanitizeArgumentValue(item, depth + 1));
    if (value.length > 8) items.push(`…(+${value.length - 8})`);
    return items;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 12)) {
      if (
        /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|token|credential)$/i.test(
          key,
        )
      ) {
        out[key] = "[已隐藏]";
      } else {
        out[key] = sanitizeArgumentValue(item, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function summarizeToolArguments(args: unknown): string {
  if (isContentRef(args)) return "[已省略外置长内容]";
  if (!isRecord(args) || Object.keys(args).length === 0) return "{}";
  const serialized = JSON.stringify(sanitizeArgumentValue(args));
  if (serialized.length <= MAX_TOOL_SUMMARY_CHARS) return serialized;
  return `${serialized.slice(0, MAX_TOOL_SUMMARY_CHARS)}…`;
}

function extractReadableContentParts(content: unknown): {
  texts: string[];
  toolCalls: SessionExportToolCallSummary[];
} {
  const texts: string[] = [];
  const toolCalls: SessionExportToolCallSummary[] = [];

  if (typeof content === "string") {
    texts.push(redactSecrets(content));
    return { texts, toolCalls };
  }
  if (isContentRef(content)) {
    texts.push("[外置长文本已省略]");
    return { texts, toolCalls };
  }
  if (!Array.isArray(content)) {
    return { texts, toolCalls };
  }

  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part.type === "text") {
      if (typeof part.text === "string") {
        texts.push(redactSecrets(part.text));
      } else if (isContentRef(part.text)) {
        texts.push("[已省略外置长内容]");
      }
      continue;
    }
    if (part.type === "thinking" && !part.redacted) {
      if (typeof part.text === "string") {
        texts.push(redactSecrets(part.text));
      } else if (isContentRef(part.text)) {
        texts.push("[已省略外置长内容]");
      }
      continue;
    }
    if (part.type === "image") {
      const mime =
        typeof part.mimeType === "string" ? part.mimeType : "image/*";
      texts.push(`[图片: ${mime}]`);
      continue;
    }
    if (part.type === "document") {
      const mime =
        typeof part.mimeType === "string" ? part.mimeType : "document";
      texts.push(`[文档: ${mime}]`);
      continue;
    }
    if (part.type === "toolCall" && typeof part.name === "string") {
      toolCalls.push({
        ...(typeof part.id === "string" ? { id: part.id } : {}),
        name: part.name,
        summary: summarizeToolArguments(part.arguments),
      });
    }
  }
  return { texts, toolCalls };
}

function projectEventForSearch(
  eventType: string,
  payload: unknown,
): { matchedField: "message" | "tool_result"; searchableText: string } {
  if (!isRecord(payload)) {
    return {
      matchedField: eventType === "tool_result" ? "tool_result" : "message",
      searchableText: "",
    };
  }
  const { texts, toolCalls } = extractReadableContentParts(payload.content);
  if (eventType === "tool_result") {
    const toolName =
      typeof payload.name === "string" ? `${payload.name}: ` : "";
    return {
      matchedField: "tool_result",
      searchableText: `${toolName}${texts.join("\n")}`.trim(),
    };
  }
  const toolSummary = toolCalls
    .map((call) => `${call.name} ${call.summary}`)
    .join("\n");
  return {
    matchedField: "message",
    searchableText: [texts.join("\n"), toolSummary].filter(Boolean).join("\n"),
  };
}

function projectEventForExport(
  row: SessionEventExportRow,
): SessionExportEntry[] {
  const createdAt = row.createdAt;
  if (row.eventType === "compaction" && isRecord(row.payload)) {
    const messages = Array.isArray(row.payload.messages)
      ? row.payload.messages
      : [];
    return messages.flatMap((message) => {
      if (!isRecord(message) || typeof message.role !== "string") return [];
      const role =
        message.role === "user"
          ? "user"
          : message.role === "assistant"
            ? "assistant"
            : message.role === "toolResult"
              ? "tool"
              : "system";
      const { texts, toolCalls } = extractReadableContentParts(message.content);
      return [
        {
          seq: row.seq,
          eventType: row.eventType,
          role,
          text: texts.join("\n").trim(),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(typeof message.name === "string"
            ? { toolName: message.name }
            : {}),
          ...(typeof message.isError === "boolean"
            ? { isError: message.isError }
            : {}),
          createdAt,
        },
      ];
    });
  }

  if (!isRecord(row.payload)) return [];
  const { texts, toolCalls } = extractReadableContentParts(row.payload.content);
  const role: SessionExportEntry["role"] =
    row.eventType === "user_message"
      ? "user"
      : row.eventType === "assistant_message"
        ? "assistant"
        : row.eventType === "tool_result"
          ? "tool"
          : "system";

  return [
    {
      seq: row.seq,
      eventType: row.eventType,
      role,
      text: texts.join("\n").trim(),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(typeof row.payload.name === "string"
        ? { toolName: row.payload.name }
        : {}),
      ...(typeof row.payload.isError === "boolean"
        ? { isError: row.payload.isError }
        : {}),
      createdAt,
    },
  ];
}

/** 按首个命中位置截取紧凑摘要，并计算精确高亮区间。 */
export function buildSnippetWithHighlights(
  sourceText: string,
  query: string,
): { snippet: string; highlights: SessionSearchHighlight[] } | null {
  const normalized = sourceText.replace(/\s+/g, " ").trim();
  const needle = query.trim();
  if (!normalized || !needle) return null;

  const lowerText = normalized.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const firstMatch = lowerText.indexOf(lowerNeedle);
  if (firstMatch < 0) return null;

  const rawStart = Math.max(0, firstMatch - SNIPPET_RADIUS);
  const rawEnd = Math.min(
    normalized.length,
    firstMatch + needle.length + SNIPPET_RADIUS,
  );
  const prefix = rawStart > 0 ? "…" : "";
  const suffix = rawEnd < normalized.length ? "…" : "";
  const snippet = `${prefix}${normalized.slice(rawStart, rawEnd)}${suffix}`;

  const highlights: SessionSearchHighlight[] = [];
  const lowerSnippet = snippet.toLowerCase();
  let cursor = 0;
  while (cursor < lowerSnippet.length) {
    const found = lowerSnippet.indexOf(lowerNeedle, cursor);
    if (found < 0) break;
    highlights.push({ start: found, end: found + lowerNeedle.length });
    cursor = found + lowerNeedle.length;
  }

  return { snippet, highlights };
}

const ROLE_LABELS: Record<SessionExportEntry["role"], string> = {
  user: "用户",
  assistant: "助手",
  tool: "工具结果",
  system: "系统",
};

/** 将结构化导出对象渲染为 Markdown 文本。 */
export function renderSessionMarkdown(
  exported: SessionExportJsonResponse,
): string {
  const headingTitle = exported.title.trim() || exported.sessionId;
  const lines: string[] = [
    `# 会话记录 · ${headingTitle}`,
    "",
    `- 会话 ID：${exported.sessionId}`,
    `- 线程 ID：${exported.threadId}`,
    `- 模式：${exported.mode ?? "未记录"}`,
    `- 导出时间：${exported.exportedAt}`,
    `- 消息条目：${exported.entries.length}`,
    "",
    "## 对话内容",
    "",
  ];

  if (exported.entries.length === 0) {
    lines.push("当前会话还没有可导出的对话消息。");
  } else {
    for (const entry of exported.entries) {
      const roleLabel = ROLE_LABELS[entry.role];
      const headerSuffix = entry.toolName
        ? ` · ${entry.toolName}${entry.isError ? "（失败）" : ""}`
        : "";
      lines.push(
        `### #${entry.seq} [${roleLabel}${headerSuffix}] (${entry.createdAt})`,
        "",
      );
      if (entry.text) {
        lines.push(entry.text, "");
      }
      if (entry.toolCalls && entry.toolCalls.length > 0) {
        lines.push("调用工具：", "");
        for (const call of entry.toolCalls) {
          lines.push(`- \`${call.name}\` 参数摘要：\`${call.summary}\``);
        }
        lines.push("");
      }
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function sessionExportFilename(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `session-${safe || "unknown"}-export.md`;
}

/** 只读数据库访问层：全部 SQL 强制经过 `persistence.forInstance(instanceId)`。 */
export function createSessionQueryRepository(
  persistence: PersistenceService,
): SessionQueryRepository {
  return {
    async searchTitles(instanceId, pattern, limit) {
      const rows = await persistence.forInstance(instanceId).query<RawTitleRow>(
        `SELECT s.id AS session_id,
                  COALESCE(s.thread_id, s.id::text) AS thread_id,
                  s.title, s.project_id, s.mode, s.updated_at AS created_at
             FROM public.chat_sessions s
             LEFT JOIN public.code_ui_sessions t
               ON t.instance_id = s.instance_id AND t.chat_session_id = s.id
            WHERE s.instance_id = :instance
              AND (t.id IS NULL OR t.deleted_at IS NULL)
              AND s.title ILIKE $1 ESCAPE '\\'
            ORDER BY s.updated_at DESC
            LIMIT $2`,
        [pattern, limit],
      );
      return rows.map((row) => ({
        sessionId: row.session_id,
        threadId: row.thread_id,
        title: row.title ?? "",
        projectId: row.project_id,
        mode: row.mode,
        createdAt: toIsoTimestamp(row.created_at),
      }));
    },

    async searchEvents(instanceId, pattern, limit) {
      const rows = await persistence
        .forInstance(instanceId)
        .query<RawEventSearchRow>(
          `SELECT e.id AS event_id, e.thread_id, e.seq, e.event_type, e.payload, e.created_at,
                  s.id AS session_id, s.title, s.project_id, s.mode
             FROM public.agent_session_events e
             JOIN public.chat_sessions s
               ON s.instance_id = e.instance_id AND s.thread_id = e.thread_id
             LEFT JOIN public.code_ui_sessions t
               ON t.instance_id = e.instance_id AND t.chat_session_id = s.id
            WHERE e.instance_id = :instance
              AND (t.id IS NULL OR t.deleted_at IS NULL)
              AND e.event_type IN ('user_message', 'assistant_message', 'tool_result', 'system_note')
              AND e.payload::text ILIKE $1 ESCAPE '\\'
            ORDER BY e.created_at DESC, e.seq DESC
            LIMIT $2`,
          [pattern, limit],
        );
      return rows.map((row) => ({
        eventId: row.event_id,
        threadId: row.thread_id,
        seq: Number(row.seq),
        eventType: row.event_type,
        payload: row.payload,
        createdAt: toIsoTimestamp(row.created_at),
        sessionId: row.session_id,
        title: row.title ?? "",
        projectId: row.project_id,
        mode: row.mode,
      }));
    },

    async findOwnedSession(instanceId, sessionId) {
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<RawOwnerRow>(
          `SELECT s.id AS session_id, s.thread_id, s.title, s.project_id, s.mode
             FROM public.chat_sessions s
             LEFT JOIN public.code_ui_sessions t
               ON t.instance_id = s.instance_id AND t.chat_session_id = s.id
            WHERE s.instance_id = :instance
              AND (t.id IS NULL OR t.deleted_at IS NULL)
              AND s.thread_id IS NOT NULL
              AND (s.id::text = $1 OR s.thread_id = $1 OR t.id::text = $1)
            LIMIT 1`,
          [sessionId],
        );
      if (!row) return null;
      return {
        sessionId: row.session_id,
        threadId: row.thread_id,
        title: row.title ?? "",
        projectId: row.project_id,
        mode: row.mode,
      };
    },

    async loadSessionEvents(instanceId, threadId, limit) {
      const rowLimit = Math.min(
        Math.max(1, limit ?? MAX_EXPORT_FETCH_EVENTS),
        MAX_EXPORT_FETCH_EVENTS,
      );
      // 沿 agent_session_branches 的 source_thread_id / fork_event_seq 上溯祖先分支，拼接分叉点之前的历史事件。
      const rows = await persistence
        .forInstance(instanceId)
        .query<RawExportEventRow>(
          `WITH RECURSIVE branch_chain(thread_id, source_thread_id, max_seq, depth) AS (
             SELECT $1::text AS thread_id,
                    b.source_thread_id,
                    NULL::bigint AS max_seq,
                    0 AS depth
               FROM (SELECT 1) AS seed
               LEFT JOIN public.agent_session_branches b
                 ON b.instance_id = :instance AND b.thread_id = $1
             UNION ALL
             SELECT bc.source_thread_id AS thread_id,
                    parent.source_thread_id,
                    COALESCE(child.fork_event_seq, 0::bigint) AS max_seq,
                    bc.depth + 1 AS depth
               FROM branch_chain bc
               JOIN public.agent_session_branches child
                 ON child.instance_id = :instance AND child.thread_id = bc.thread_id
               LEFT JOIN public.agent_session_branches parent
                 ON parent.instance_id = :instance AND parent.thread_id = bc.source_thread_id
              WHERE bc.source_thread_id IS NOT NULL
                AND bc.depth < 64
           )
           SELECT e.id, e.seq, e.event_type, e.payload, e.created_at
             FROM public.agent_session_events e
             JOIN branch_chain bc
               ON e.instance_id = :instance
              AND e.thread_id = bc.thread_id
              AND (bc.max_seq IS NULL OR e.seq <= bc.max_seq)
            WHERE e.event_type IN ('user_message', 'assistant_message', 'tool_result', 'system_note', 'compaction')
            ORDER BY bc.depth DESC, e.seq ASC
            LIMIT $2`,
          [threadId, rowLimit],
        );
      return rows.map((row) => ({
        id: row.id,
        seq: Number(row.seq),
        eventType: row.event_type,
        payload: row.payload,
        createdAt: toIsoTimestamp(row.created_at),
      }));
    },
  };
}

function buildTitleMatch(
  row: SessionTitleMatchRow,
  query: string,
): SessionSearchMatch | null {
  const redactedTitle = redactSecrets(row.title);
  const snippetResult = buildSnippetWithHighlights(redactedTitle, query);
  if (!snippetResult) return null;
  return {
    sessionId: row.sessionId,
    threadId: row.threadId,
    title: redactedTitle,
    projectId: row.projectId,
    mode: row.mode,
    eventId: null,
    seq: null,
    eventType: null,
    matchedField: "title",
    snippet: snippetResult.snippet,
    highlights: snippetResult.highlights,
    createdAt: row.createdAt,
  };
}

function buildEventMatch(
  row: SessionEventSearchRow,
  query: string,
): SessionSearchMatch | null {
  const projected = projectEventForSearch(row.eventType, row.payload);
  const snippetResult = buildSnippetWithHighlights(
    projected.searchableText,
    query,
  );
  if (!snippetResult) return null;
  return {
    sessionId: row.sessionId,
    threadId: row.threadId,
    title: redactSecrets(row.title),
    projectId: row.projectId,
    mode: row.mode,
    eventId: row.eventId,
    seq: row.seq,
    eventType: row.eventType,
    matchedField: projected.matchedField,
    snippet: snippetResult.snippet,
    highlights: snippetResult.highlights,
    createdAt: row.createdAt,
  };
}

function buildBoundedExportEntries(
  events: SessionEventExportRow[],
  exportedAt: string,
): SessionExportEntry[] {
  let totalBytes = 0;
  let truncated = false;
  const entries: SessionExportEntry[] = [];

  outer: for (const event of events) {
    const projectedList = projectEventForExport(event);
    for (const entry of projectedList) {
      if (entries.length >= MAX_EXPORT_ENTRIES) {
        truncated = true;
        break outer;
      }
      const entryBytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
      if (entries.length > 0 && totalBytes + entryBytes > MAX_EXPORT_BYTES) {
        truncated = true;
        break outer;
      }
      if (entryBytes > MAX_EXPORT_BYTES) {
        // 单条超长消息按 UTF-8 字符预算截断，避免单个事件撑爆导出响应。
        const maxChars = Math.floor(MAX_EXPORT_BYTES / 4);
        const clampedEntry: SessionExportEntry = {
          ...entry,
          text: `${entry.text.slice(0, maxChars)}\n…[内容过长已省略]`,
        };
        entries.push(clampedEntry);
        totalBytes += Buffer.byteLength(JSON.stringify(clampedEntry), "utf8");
        truncated = true;
        break outer;
      }
      entries.push(entry);
      totalBytes += entryBytes;
    }
  }

  if (!truncated && events.length > MAX_EXPORT_ENTRIES) {
    truncated = true;
  }

  if (truncated) {
    const noticeEntry: SessionExportEntry = {
      seq: entries.at(-1)?.seq ?? 0,
      eventType: "system_note",
      role: "system",
      text: EXPORT_TRUNCATION_NOTICE,
      createdAt: exportedAt,
    };
    if (entries.length >= MAX_EXPORT_ENTRIES) {
      entries[entries.length - 1] = noticeEntry;
    } else {
      entries.push(noticeEntry);
    }
  }

  return entries;
}

/** 跨会话全文搜索与会话导出服务。 */
export function createSessionQueryService(deps: {
  repository: SessionQueryRepository;
  now?: () => Date;
}): SessionQueryService {
  const now = deps.now ?? (() => new Date());

  return {
    async search(instanceId, rawQuery, limit): Promise<SessionSearchResponse> {
      const query = rawQuery.trim();
      if (!query) {
        throw new SessionQueryError("invalid_input", "搜索关键字不能为空。");
      }
      const boundedLimit = Math.min(Math.max(1, limit), 50);
      const pattern = escapeLikePattern(query);
      const candidateLimit = Math.min(boundedLimit * 3, 150);

      const [titleRows, eventRows] = await Promise.all([
        deps.repository.searchTitles(instanceId, pattern, boundedLimit),
        deps.repository.searchEvents(instanceId, pattern, candidateLimit),
      ]);

      const matches: SessionSearchMatch[] = [];
      for (const row of titleRows) {
        const match = buildTitleMatch(row, query);
        if (match) matches.push(match);
      }
      for (const row of eventRows) {
        const match = buildEventMatch(row, query);
        if (match) matches.push(match);
      }

      matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return {
        query,
        matches: matches.slice(0, boundedLimit),
      };
    },

    async exportSession(instanceId, sessionId, format: SessionExportFormat) {
      const normalizedId = sessionId.trim();
      if (!normalizedId) {
        throw new SessionQueryError("invalid_input", "会话 ID 不能为空。");
      }
      const session = await deps.repository.findOwnedSession(
        instanceId,
        normalizedId,
      );
      if (!session) {
        throw new SessionQueryError("not_found", "会话不存在或无权访问。");
      }

      const events = await deps.repository.loadSessionEvents(
        instanceId,
        session.threadId,
        MAX_EXPORT_FETCH_EVENTS,
      );
      const exportedAt = now().toISOString();
      const entries = buildBoundedExportEntries(events, exportedAt);
      const data: SessionExportJsonResponse = {
        sessionId: session.sessionId,
        threadId: session.threadId,
        title: redactSecrets(session.title),
        projectId: session.projectId,
        mode: session.mode,
        exportedAt,
        entries,
      };

      if (format === "json") {
        return { format: "json" as const, data };
      }
      return {
        format: "markdown" as const,
        filename: sessionExportFilename(session.sessionId),
        markdown: renderSessionMarkdown(data),
      };
    },
  };
}
