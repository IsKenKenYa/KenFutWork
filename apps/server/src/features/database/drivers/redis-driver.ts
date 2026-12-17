import type {
  DatabaseConnectionTestResponse,
  DatabaseRedisKeyDetailResponse,
  DatabaseRedisKeyEntry,
  DatabaseRedisKeyGetQuery,
  DatabaseRedisKeyMutateRequest,
  DatabaseRedisKeyMutateResponse,
  DatabaseRedisScanRequest,
  DatabaseRedisScanResponse,
  DatabaseSchemaOverviewQuery,
  DatabaseSchemaOverviewResponse,
  DatabaseTableDetailQuery,
  DatabaseTableDetailResponse,
} from "@kenfutwork/shared";
import {
  createIdleResourceCache,
  DEFAULT_IDLE_RESOURCE_MS,
  hashResourceKey,
} from "../pool-cache.js";
import {
  type DatabaseDriver,
  type DatabaseDriverConnectTarget,
  type DatabaseDriverExecuteResult,
  DatabaseServiceError,
} from "../types.js";
import { sanitizeDatabaseErrorMessage } from "./common.js";

/**
 * Redis 驱动适配器（`ioredis` 动态懒加载，MIT）：
 * - 支持单机、TLS、Redis 6+ ACL 用户名密码、逻辑库切换；
 * - 键空间浏览恒走 `SCAN` 游标分批拉取，严禁调用 `KEYS *` 阻塞线上实例；
 * - 支持 string / hash / list / set / zset / stream 6 种结构的可视化读取与编辑。
 */

const redisClientCache = createIdleResourceCache<import("ioredis").Redis>({
  idleMs: DEFAULT_IDLE_RESOURCE_MS,
  onDispose: (client) => {
    client.disconnect();
  },
});

export async function disposeRedisClients(): Promise<void> {
  await redisClientCache.disposeAll();
}

async function withRedisClient<T>(
  target: DatabaseDriverConnectTarget,
  timeoutMs: number,
  dbOverride: number | undefined,
  fn: (redis: import("ioredis").Redis) => Promise<T>,
): Promise<T> {
  const cfg = target.connection;
  const db = dbOverride ?? cfg.options.redisDb ?? 0;
  const tls = cfg.ssl.enabled
    ? {
        rejectUnauthorized: cfg.ssl.rejectUnauthorized,
        ...(cfg.ssl.ca ? { ca: cfg.ssl.ca } : {}),
        ...(cfg.ssl.cert ? { cert: cfg.ssl.cert } : {}),
        ...(cfg.ssl.key ? { key: cfg.ssl.key } : {}),
      }
    : undefined;

  const key = hashResourceKey({
    host: target.effectiveHost,
    port: target.effectivePort,
    db,
    username: cfg.username ?? "",
    password: cfg.password ?? "",
    ssl: cfg.ssl,
  });

  const lease = await redisClientCache.acquire(key, async (invalidate) => {
    const ioredisMod = await import("ioredis");
    const RedisCtor =
      (
        ioredisMod as unknown as {
          Redis?: typeof import("ioredis").Redis;
          default?: typeof import("ioredis").Redis;
        }
      ).Redis ??
      (ioredisMod as unknown as { default?: typeof import("ioredis").Redis })
        .default;
    if (!RedisCtor) {
      throw new DatabaseServiceError(
        "service_unavailable",
        "无法加载 ioredis 驱动。",
      );
    }
    const client = new RedisCtor({
      host: target.effectiveHost,
      port: target.effectivePort,
      db,
      ...(cfg.username ? { username: cfg.username } : {}),
      ...(cfg.password ? { password: cfg.password } : {}),
      connectTimeout: timeoutMs,
      commandTimeout: timeoutMs,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      enableReadyCheck: false,
      ...(tls ? { tls } : {}),
    });
    client.on("error", () => invalidate());
    client.on("end", () => invalidate());
    await client.connect();
    return client;
  });

  try {
    return await fn(lease.value);
  } catch (error) {
    lease.invalidate();
    throw error;
  } finally {
    lease.release();
  }
}

export function createRedisDriver(): DatabaseDriver {
  return {
    engine: "redis",

    async testConnection(
      target,
      timeoutMs,
    ): Promise<DatabaseConnectionTestResponse> {
      const started = Date.now();
      try {
        const info = await withRedisClient(
          target,
          timeoutMs,
          undefined,
          async (redis) => {
            await redis.ping();
            const serverInfo = await redis.info("server");
            const verMatch = /^redis_version:([^\r\n]+)/mu.exec(serverInfo);
            const modeMatch = /^redis_mode:([^\r\n]+)/mu.exec(serverInfo);
            return {
              serverVersion: verMatch?.[1]?.trim() ?? null,
              detectedMode: modeMatch?.[1]?.trim() ?? "standalone",
            };
          },
        );
        return {
          ok: true,
          latencyMs: Date.now() - started,
          serverVersion: info.serverVersion
            ? `Redis ${info.serverVersion}`
            : "Redis",
          detectedMode: info.detectedMode,
          caseSensitive: true,
          charset: "UTF-8",
          driverUsed: "ioredis",
          message: `Redis 连接成功（模式：${info.detectedMode}）`,
          guidance: null,
        };
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          serverVersion: null,
          detectedMode: null,
          caseSensitive: null,
          charset: null,
          driverUsed: "ioredis",
          message: sanitizeDatabaseErrorMessage(error),
          guidance: null,
        };
      }
    },

    async inspectSchema(
      target,
      query: DatabaseSchemaOverviewQuery,
      timeoutMs,
    ): Promise<DatabaseSchemaOverviewResponse> {
      const db = query.database
        ? Number.parseInt(query.database.replace(/^db/iu, ""), 10) || 0
        : (target.connection.options.redisDb ?? 0);
      return withRedisClient(target, timeoutMs, db, async (redis) => {
        const keyspace = await redis.info("keyspace");
        const dbList: string[] = [];
        for (let i = 0; i < 16; i++) {
          dbList.push(`db${i}`);
        }
        const pattern = query.search?.trim() ? `*${query.search.trim()}*` : "*";
        const [, keys] = await redis.scan("0", "MATCH", pattern, "COUNT", 100);
        const tables = await Promise.all(
          keys.slice(0, 100).map(async (key) => {
            const type = await redis.type(key);
            const ttl = await redis.ttl(key);
            return {
              schema: `db${db}`,
              name: key,
              kind: "table" as const,
              estimatedRows: null,
              comment: `type=${type} ttl=${ttl}`,
            };
          }),
        );
        const keyspaceLines = keyspace
          .split(/\r?\n/u)
          .filter((l) => /^db\d+:/.test(l));
        for (const line of keyspaceLines) {
          const name = line.split(":")[0];
          if (name && !dbList.includes(name)) dbList.push(name);
        }
        return {
          engine: "redis",
          currentDatabase: `db${db}`,
          currentSchema: `db${db}`,
          databases: dbList,
          schemas: dbList,
          tables,
        };
      });
    },

    async inspectTableDetail(
      _target,
      query: DatabaseTableDetailQuery,
    ): Promise<DatabaseTableDetailResponse> {
      return {
        schema: query.schema ?? "db0",
        table: query.table,
        columns: [
          {
            name: "key",
            dataType: "string",
            nullable: false,
            defaultValue: null,
            isPrimaryKey: true,
            comment: "Redis 键名",
          },
          {
            name: "value",
            dataType: "any",
            nullable: true,
            defaultValue: null,
            isPrimaryKey: false,
            comment: "Redis 键值",
          },
        ],
        indexes: [],
        foreignKeys: [],
        ddl: null,
      };
    },

    async readTableData() {
      throw new DatabaseServiceError(
        "invalid_input",
        "Redis 连接请使用键空间扫描（/redis/scan）与键详情接口浏览数据。",
      );
    },

    async executeStatement(
      target,
      input,
    ): Promise<DatabaseDriverExecuteResult> {
      const command = input.redisCommand?.trim();
      if (!command) {
        throw new DatabaseServiceError("invalid_input", "Redis 命令不能为空。");
      }
      const args = input.redisArgs ?? [];
      const db = input.database
        ? Number.parseInt(input.database.replace(/^db/iu, ""), 10)
        : undefined;

      if (input.dryRun) {
        return {
          columns: [{ name: "preview", dataType: "string" }],
          rows: [
            {
              preview:
                `[Dry-Run] Redis 不支持自动回滚单条写命令，预览命令：${command.toUpperCase()} ${args.join(" ")}`.trim(),
            },
          ],
          affectedRows: 0,
          truncated: false,
          truncatedReason: null,
          dryRunRolledBack: true,
        };
      }

      return withRedisClient(
        target,
        input.timeoutMs,
        Number.isFinite(db) ? db : undefined,
        async (redis) => {
          const raw = await redis.call(command, ...args);
          if (Array.isArray(raw)) {
            const limited = raw.slice(0, input.maxRows);
            return {
              columns: [
                { name: "index", dataType: "number" },
                { name: "value", dataType: "string" },
              ],
              rows: limited.map((item, idx) => ({
                index: idx,
                value:
                  typeof item === "string" || typeof item === "number"
                    ? item
                    : JSON.stringify(item),
              })),
              affectedRows: null,
              truncated: raw.length > input.maxRows,
              truncatedReason:
                raw.length > input.maxRows
                  ? `返回数组共 ${raw.length} 项，已截断前 ${input.maxRows} 项`
                  : null,
              dryRunRolledBack: false,
              rawValue: raw,
            };
          }
          return {
            columns: [{ name: "result", dataType: typeof raw }],
            rows: [
              {
                result:
                  raw === null || raw === undefined
                    ? null
                    : typeof raw === "object"
                      ? JSON.stringify(raw)
                      : raw,
              },
            ],
            affectedRows: typeof raw === "number" ? raw : null,
            truncated: false,
            truncatedReason: null,
            dryRunRolledBack: false,
            rawValue: raw,
          };
        },
      );
    },

    async redisScan(
      target,
      request: DatabaseRedisScanRequest,
      timeoutMs,
    ): Promise<DatabaseRedisScanResponse> {
      const db = request.db ?? target.connection.options.redisDb ?? 0;
      return withRedisClient(target, timeoutMs, db, async (redis) => {
        const dbSize = await redis.dbsize();
        const collected: string[] = [];
        let cursor = request.cursor || "0";
        let rounds = 0;
        // 最多循环 5 轮 SCAN 凑齐一批键，避免 sparse pattern 返回空页
        while (collected.length < request.count && rounds < 5) {
          const [nextCursor, batch] = await redis.scan(
            cursor,
            "MATCH",
            request.pattern || "*",
            "COUNT",
            request.count,
          );
          collected.push(...batch);
          cursor = nextCursor;
          rounds++;
          if (cursor === "0") break;
        }
        const uniqueKeys = [...new Set(collected)].slice(0, request.count);
        const pipeline = redis.pipeline();
        for (const k of uniqueKeys) {
          pipeline.type(k);
          pipeline.ttl(k);
        }
        const pipeRes = (await pipeline.exec()) ?? [];
        const entries: DatabaseRedisKeyEntry[] = uniqueKeys.map((key, idx) => ({
          key,
          type: String(pipeRes[idx * 2]?.[1] ?? "unknown"),
          ttl: Number(pipeRes[idx * 2 + 1]?.[1] ?? -1),
        }));
        return {
          db,
          dbSize,
          cursor,
          done: cursor === "0",
          keys: entries,
        };
      });
    },

    async redisGetKey(
      target,
      query: DatabaseRedisKeyGetQuery,
      timeoutMs,
    ): Promise<DatabaseRedisKeyDetailResponse> {
      const db = query.db ?? target.connection.options.redisDb ?? 0;
      return withRedisClient(target, timeoutMs, db, async (redis) => {
        const type = await redis.type(query.key);
        const ttl = await redis.ttl(query.key);
        let size: number | null = null;
        let value: unknown = null;
        let truncated = false;

        switch (type) {
          case "string": {
            const raw = await redis.get(query.key);
            size = raw ? Buffer.byteLength(raw, "utf8") : 0;
            value = raw;
            break;
          }
          case "hash": {
            size = await redis.hlen(query.key);
            const [, pairs] = await redis.hscan(
              query.key,
              "0",
              "COUNT",
              query.maxItems,
            );
            const entries: Array<{ field: string; value: string }> = [];
            for (let i = 0; i < pairs.length; i += 2) {
              entries.push({
                field: pairs[i] ?? "",
                value: pairs[i + 1] ?? "",
              });
            }
            truncated = size > entries.length;
            value = entries;
            break;
          }
          case "list": {
            size = await redis.llen(query.key);
            const items = await redis.lrange(query.key, 0, query.maxItems - 1);
            truncated = size > items.length;
            value = items;
            break;
          }
          case "set": {
            size = await redis.scard(query.key);
            const [, members] = await redis.sscan(
              query.key,
              "0",
              "COUNT",
              query.maxItems,
            );
            truncated = size > members.length;
            value = members;
            break;
          }
          case "zset": {
            size = await redis.zcard(query.key);
            const pairs = await redis.zrange(
              query.key,
              0,
              query.maxItems - 1,
              "WITHSCORES",
            );
            const members: Array<{ member: string; score: string }> = [];
            for (let i = 0; i < pairs.length; i += 2) {
              members.push({
                member: pairs[i] ?? "",
                score: pairs[i + 1] ?? "0",
              });
            }
            truncated = size > members.length;
            value = members;
            break;
          }
          case "stream": {
            size = await redis.xlen(query.key);
            const entries = await redis.xrange(
              query.key,
              "-",
              "+",
              "COUNT",
              query.maxItems,
            );
            truncated = size > entries.length;
            value = entries.map(([id, fields]) => ({ id, fields }));
            break;
          }
          default:
            value = null;
        }

        return {
          db,
          key: query.key,
          type,
          ttl,
          size,
          value,
          truncated,
        };
      });
    },

    async redisMutateKey(
      target,
      request: DatabaseRedisKeyMutateRequest,
      timeoutMs,
    ): Promise<DatabaseRedisKeyMutateResponse> {
      const db = request.db ?? target.connection.options.redisDb ?? 0;
      return withRedisClient(target, timeoutMs, db, async (redis) => {
        if (request.action === "delete") {
          const removed = await redis.del(request.key);
          return {
            ok: removed > 0,
            key: request.key,
            message: removed > 0 ? "已删除键" : "键不存在",
          };
        }
        if (request.action === "ttl") {
          const ttl = request.ttlSeconds ?? -1;
          if (ttl < 0) {
            await redis.persist(request.key);
            return { ok: true, key: request.key, message: "已设置为永不过期" };
          }
          await redis.expire(request.key, ttl);
          return {
            ok: true,
            key: request.key,
            message: `已更新 TTL 为 ${ttl} 秒`,
          };
        }
        if (request.action === "rename") {
          if (!request.newKey?.trim()) {
            throw new DatabaseServiceError("invalid_input", "新键名不能为空。");
          }
          await redis.rename(request.key, request.newKey.trim());
          return {
            ok: true,
            key: request.newKey.trim(),
            message: "已重命名键",
          };
        }

        const kind = request.type ?? "string";
        if (kind === "string") {
          const strVal =
            typeof request.value === "string"
              ? request.value
              : JSON.stringify(request.value ?? "");
          await redis.set(request.key, strVal);
        } else if (kind === "hash") {
          const entries = Array.isArray(request.value)
            ? (request.value as Array<{ field: string; value: string }>)
            : Object.entries(
                (request.value ?? {}) as Record<string, unknown>,
              ).map(([field, v]) => ({ field, value: String(v ?? "") }));
          await redis.del(request.key);
          if (entries.length > 0) {
            const flat: string[] = [];
            for (const entry of entries) flat.push(entry.field, entry.value);
            await redis.hset(request.key, ...flat);
          }
        } else if (kind === "list") {
          const items = Array.isArray(request.value)
            ? request.value.map((v) => String(v ?? ""))
            : [];
          await redis.del(request.key);
          if (items.length > 0) await redis.rpush(request.key, ...items);
        } else if (kind === "set") {
          const items = Array.isArray(request.value)
            ? request.value.map((v) => String(v ?? ""))
            : [];
          await redis.del(request.key);
          if (items.length > 0) await redis.sadd(request.key, ...items);
        } else if (kind === "zset") {
          const members = Array.isArray(request.value)
            ? (request.value as Array<{
                member: string;
                score: string | number;
              }>)
            : [];
          await redis.del(request.key);
          if (members.length > 0) {
            const args: Array<string | number> = [];
            for (const m of members)
              args.push(Number(m.score), String(m.member));
            await redis.zadd(request.key, ...args);
          }
        }
        if (request.ttlSeconds !== undefined) {
          if (request.ttlSeconds < 0) await redis.persist(request.key);
          else await redis.expire(request.key, request.ttlSeconds);
        }
        return { ok: true, key: request.key, message: "键值已保存" };
      });
    },
  };
}
