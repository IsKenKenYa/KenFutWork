import type {
  SessionExportEntry,
  SessionExportFormat,
  SessionExportJsonResponse,
  SessionSearchResponse,
} from "@kenfutwork/shared";

/** 会话检索与导出领域错误：映射到清晰的 HTTP 状态码。 */
export type SessionQueryErrorCode = "invalid_input" | "not_found";

export class SessionQueryError extends Error {
  readonly code: SessionQueryErrorCode;
  readonly statusCode: number;

  constructor(code: SessionQueryErrorCode, message: string) {
    super(message);
    this.name = "SessionQueryError";
    this.code = code;
    this.statusCode = code === "invalid_input" ? 400 : 404;
  }
}

export interface SessionTitleMatchRow {
  sessionId: string;
  threadId: string;
  title: string;
  projectId: string | null;
  mode: string | null;
  createdAt: string;
}

export interface SessionEventSearchRow {
  eventId: string;
  threadId: string;
  seq: number;
  eventType: string;
  payload: unknown;
  createdAt: string;
  sessionId: string;
  title: string;
  projectId: string | null;
  mode: string | null;
}

export interface SessionOwnerRecord {
  sessionId: string;
  threadId: string;
  title: string;
  projectId: string | null;
  mode: string | null;
}

export interface SessionEventExportRow {
  id: string;
  seq: number;
  eventType: string;
  payload: unknown;
  createdAt: string;
}

export interface SessionQueryRepository {
  searchTitles(
    instanceId: string,
    pattern: string,
    limit: number,
  ): Promise<SessionTitleMatchRow[]>;
  searchEvents(
    instanceId: string,
    pattern: string,
    limit: number,
  ): Promise<SessionEventSearchRow[]>;
  findOwnedSession(
    instanceId: string,
    sessionId: string,
  ): Promise<SessionOwnerRecord | null>;
  loadSessionEvents(
    instanceId: string,
    threadId: string,
    limit?: number,
  ): Promise<SessionEventExportRow[]>;
}

export type SessionExportResult =
  | {
      format: "json";
      data: SessionExportJsonResponse;
    }
  | {
      format: "markdown";
      filename: string;
      markdown: string;
    };

export interface SessionQueryService {
  search(
    instanceId: string,
    query: string,
    limit: number,
  ): Promise<SessionSearchResponse>;
  exportSession(
    instanceId: string,
    sessionId: string,
    format: SessionExportFormat,
  ): Promise<SessionExportResult>;
}

export type { SessionExportEntry };
