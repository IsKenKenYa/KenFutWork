import type {
  DatabaseAuditListResponse,
  DatabaseConnectionCreateRequest,
  DatabaseConnectionSummary,
  DatabaseConnectionTestRequest,
  DatabaseConnectionTestResponse,
  DatabaseConnectionUpdateRequest,
  DatabaseDriverInstallRequest,
  DatabaseDriverOpenDirRequest,
  DatabaseDriverOpenDirResponse,
  DatabaseDriverPickJarResponse,
  DatabaseDriverStatusResponse,
  DatabaseEngine,
  DatabaseObjectDefinitionKind,
  DatabaseObjectDefinitionResponse,
  DatabaseObjectKind,
  DatabaseObjectsResponse,
  DatabasePolicyUpdateRequest,
  DatabaseQueryExecuteRequest,
  DatabaseQueryExecuteResponse,
  DatabaseRedisKeyDetailResponse,
  DatabaseRedisKeyMutateRequest,
  DatabaseRedisKeyMutateResponse,
  DatabaseRedisScanRequest,
  DatabaseRedisScanResponse,
  DatabaseSavedQuery,
  DatabaseSavedQueryCreateRequest,
  DatabaseSchemaOverviewResponse,
  DatabaseStagedMutationRequest,
  DatabaseStagedMutationResponse,
  DatabaseStatusResponse,
  DatabaseTableDataRequest,
  DatabaseTableDetailResponse,
} from "@kenfutwork/shared";
import { getServerBaseUrl } from "@/lib/env";

function apiUrl(path: string): string {
  const base = getServerBaseUrl();
  return `${base}${path}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const errMsg =
      (parsed as { error?: { message?: string }; message?: string } | null)
        ?.error?.message ??
      (parsed as { message?: string } | null)?.message ??
      `请求失败（HTTP ${response.status}）`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

export const databaseApi = {
  getStatus(): Promise<DatabaseStatusResponse> {
    return requestJson("/api/database/status");
  },

  listConnections(): Promise<{ connections: DatabaseConnectionSummary[] }> {
    return requestJson("/api/database/connections");
  },

  createConnection(
    body: DatabaseConnectionCreateRequest,
  ): Promise<{ connection: DatabaseConnectionSummary }> {
    return requestJson("/api/database/connections", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  updateConnection(
    id: string,
    body: DatabaseConnectionUpdateRequest,
  ): Promise<{ connection: DatabaseConnectionSummary }> {
    return requestJson(`/api/database/connections/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  deleteConnection(id: string): Promise<{ deleted: boolean; id: string }> {
    return requestJson(`/api/database/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  updatePolicy(
    id: string,
    body: DatabasePolicyUpdateRequest,
  ): Promise<{ connection: DatabaseConnectionSummary }> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/policy`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
    );
  },

  testConnection(
    body: DatabaseConnectionTestRequest,
  ): Promise<DatabaseConnectionTestResponse> {
    return requestJson("/api/database/connections/test", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  inspectSchema(
    id: string,
    params?: { database?: string; schema?: string; search?: string },
  ): Promise<DatabaseSchemaOverviewResponse> {
    const sp = new URLSearchParams();
    if (params?.database) sp.set("database", params.database);
    if (params?.schema) sp.set("schema", params.schema);
    if (params?.search) sp.set("search", params.search);
    const qs = sp.toString();
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/schema${qs ? `?${qs}` : ""}`,
    );
  },

  inspectTableDetail(
    id: string,
    params: { schema?: string; table: string },
  ): Promise<DatabaseTableDetailResponse> {
    const sp = new URLSearchParams({ table: params.table });
    if (params.schema) sp.set("schema", params.schema);
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/table-detail?${sp.toString()}`,
    );
  },

  listObjects(
    id: string,
    params: { schema?: string; kind: DatabaseObjectKind },
  ): Promise<DatabaseObjectsResponse> {
    const sp = new URLSearchParams({ kind: params.kind });
    if (params.schema) sp.set("schema", params.schema);
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/objects?${sp.toString()}`,
    );
  },

  getObjectDefinition(
    id: string,
    params: {
      schema?: string;
      kind: DatabaseObjectDefinitionKind;
      name: string;
      tableName?: string;
    },
  ): Promise<DatabaseObjectDefinitionResponse> {
    const sp = new URLSearchParams({
      kind: params.kind,
      name: params.name,
    });
    if (params.schema) sp.set("schema", params.schema);
    if (params.tableName) sp.set("tableName", params.tableName);
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/object-definition?${sp.toString()}`,
    );
  },

  readTableData(
    id: string,
    body: DatabaseTableDataRequest,
  ): Promise<DatabaseQueryExecuteResponse> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/table-data`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  executeQuery(
    id: string,
    body: DatabaseQueryExecuteRequest,
    signal?: AbortSignal,
  ): Promise<DatabaseQueryExecuteResponse> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/query`,
      {
        method: "POST",
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      },
    );
  },

  applyStagedMutations(
    id: string,
    body: DatabaseStagedMutationRequest,
  ): Promise<DatabaseStagedMutationResponse> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/staged-mutations`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  redisScan(
    id: string,
    body: DatabaseRedisScanRequest,
  ): Promise<DatabaseRedisScanResponse> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/redis/scan`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  redisGetKey(
    id: string,
    params: { db?: number; key: string; maxItems?: number },
  ): Promise<DatabaseRedisKeyDetailResponse> {
    const sp = new URLSearchParams({ key: params.key });
    if (params.db !== undefined) sp.set("db", String(params.db));
    if (params.maxItems !== undefined) {
      sp.set("maxItems", String(params.maxItems));
    }
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/redis/key?${sp.toString()}`,
    );
  },

  redisMutateKey(
    id: string,
    body: DatabaseRedisKeyMutateRequest,
  ): Promise<DatabaseRedisKeyMutateResponse> {
    return requestJson(
      `/api/database/connections/${encodeURIComponent(id)}/redis/key`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  listAuditLogs(params?: {
    connectionId?: string;
    actorKind?: "human" | "agent";
    status?: "succeeded" | "failed" | "blocked" | "dry_run";
    limit?: number;
  }): Promise<DatabaseAuditListResponse> {
    const sp = new URLSearchParams();
    if (params?.connectionId) sp.set("connectionId", params.connectionId);
    if (params?.actorKind) sp.set("actorKind", params.actorKind);
    if (params?.status) sp.set("status", params.status);
    if (params?.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return requestJson(`/api/database/audit${qs ? `?${qs}` : ""}`);
  },

  listSavedQueries(
    connectionId?: string,
  ): Promise<{ queries: DatabaseSavedQuery[] }> {
    const qs = connectionId
      ? `?connectionId=${encodeURIComponent(connectionId)}`
      : "";
    return requestJson(`/api/database/saved-queries${qs}`);
  },

  createSavedQuery(
    body: DatabaseSavedQueryCreateRequest,
  ): Promise<DatabaseSavedQuery> {
    return requestJson("/api/database/saved-queries", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  deleteSavedQuery(id: string): Promise<{ deleted: boolean; id: string }> {
    return requestJson(
      `/api/database/saved-queries/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  getDrivers(): Promise<DatabaseDriverStatusResponse> {
    return requestJson("/api/database/drivers");
  },

  installDriver(
    body: DatabaseDriverInstallRequest,
  ): Promise<DatabaseDriverStatusResponse> {
    return requestJson("/api/database/drivers/install", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  uninstallDriver(
    id: "dameng" | "kingbase-external",
  ): Promise<DatabaseDriverStatusResponse> {
    return requestJson("/api/database/drivers/uninstall", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  },

  removeJdbcJar(path: string): Promise<DatabaseDriverStatusResponse> {
    return requestJson("/api/database/drivers/jdbc-jars/remove", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },

  openDriverDirectory(
    id: DatabaseDriverOpenDirRequest["id"] = "root",
  ): Promise<DatabaseDriverOpenDirResponse> {
    return requestJson("/api/database/drivers/open-dir", {
      method: "POST",
      body: JSON.stringify({ id }),
    });
  },

  pickDirectory(): Promise<DatabaseDriverPickJarResponse> {
    return requestJson("/api/system/pick-directory", {
      method: "POST",
      body: "{}",
    });
  },

  pickDriverJarFile(): Promise<DatabaseDriverPickJarResponse> {
    return requestJson("/api/database/drivers/pick-jar", {
      method: "POST",
      body: "{}",
    });
  },
};

export interface ParsedConnectionUri {
  engine: DatabaseEngine;
  host: string;
  port: number;
  database: string;
  username: string;
  password?: string;
  sslEnabled?: boolean;
  oracleServiceName?: string;
  redisDb?: number;
}

/**
 * 解析常见数据库连接字符串（postgres://、mysql://、redis://、rediss://、
 * jdbc:dm://、jdbc:kingbase8://、oracle:// 或 host:1521/service），用于表单一键填表。
 */
export function parseConnectionUri(raw: string): ParsedConnectionUri | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const normalized = trimmed.replace(/^jdbc:/iu, "");
  let engine: DatabaseEngine | null = null;
  let defaultPort = 5432;
  let sslEnabled = false;

  if (/^(?:postgres|postgresql):\/\//iu.test(normalized)) {
    engine = "postgresql";
    defaultPort = 5432;
  } else if (/^(?:mysql|mariadb):\/\//iu.test(normalized)) {
    engine = "mysql";
    defaultPort = 3306;
  } else if (/^rediss?:\/\//iu.test(normalized)) {
    engine = "redis";
    defaultPort = 6379;
    sslEnabled = /^rediss:\/\//iu.test(normalized);
  } else if (/^dm:\/\//iu.test(normalized)) {
    engine = "dameng";
    defaultPort = 5236;
  } else if (/^kingbase8?:\/\//iu.test(normalized)) {
    engine = "kingbase";
    defaultPort = 54321;
  } else if (/^oracle(?::thin)?:@?\/?\/?/iu.test(normalized)) {
    engine = "oracle";
    defaultPort = 1521;
  }

  if (!engine) return null;

  try {
    const urlFriendly = normalized.replace(
      /^[A-Za-z0-9_+.-]+:\/\//u,
      "http://",
    );
    const parsed = new URL(urlFriendly);
    const host = parsed.hostname || "127.0.0.1";
    const port = parsed.port ? Number(parsed.port) || defaultPort : defaultPort;
    const username = decodeURIComponent(parsed.username || "");
    const password = parsed.password
      ? decodeURIComponent(parsed.password)
      : undefined;
    const dbSegment = parsed.pathname.replace(/^\/+/u, "");
    const sslParam =
      parsed.searchParams.get("sslmode") ?? parsed.searchParams.get("ssl");
    if (
      sslParam &&
      !["disable", "false", "0"].includes(sslParam.toLowerCase())
    ) {
      sslEnabled = true;
    }

    if (engine === "redis") {
      const dbNum = Number.parseInt(dbSegment, 10);
      return {
        engine,
        host,
        port,
        database: "",
        username,
        ...(password !== undefined ? { password } : {}),
        sslEnabled,
        redisDb: Number.isFinite(dbNum) && dbNum >= 0 ? dbNum : 0,
      };
    }

    return {
      engine,
      host,
      port,
      database: dbSegment,
      username,
      ...(password !== undefined ? { password } : {}),
      sslEnabled,
      ...(engine === "oracle" && dbSegment
        ? { oracleServiceName: dbSegment }
        : {}),
    };
  } catch {
    return null;
  }
}
