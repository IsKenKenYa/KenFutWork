import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerSessionQueryRoutes } from "../../http/session-query.js";
import type { LocalAccessVerifier } from "../local-access/types.js";
import type {
  InstanceSqlClient,
  PersistenceService,
  SqlRow,
} from "../persistence/types.js";
import {
  buildSnippetWithHighlights,
  createSessionQueryRepository,
  createSessionQueryService,
  escapeLikePattern,
  redactSecrets,
} from "./service.js";
import type { SessionQueryRepository } from "./types.js";

function createFakePersistence(options: {
  titleRows?: SqlRow[];
  eventRows?: SqlRow[];
  sessionRow?: SqlRow | null;
  exportRows?: SqlRow[];
}) {
  const capturedCalls: Array<{
    instanceId: string;
    sql: string;
    params: readonly unknown[] | undefined;
  }> = [];

  const forInstance = (instanceId: string): InstanceSqlClient => ({
    instanceId,
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      if (!sql.includes(":instance")) {
        throw new Error("missing :instance placeholder");
      }
      capturedCalls.push({ instanceId, sql, params });
      if (
        sql.includes("FROM public.chat_sessions s") &&
        sql.includes("ILIKE")
      ) {
        return (options.titleRows ?? []) as T[];
      }
      if (
        sql.includes("FROM public.agent_session_events e") &&
        sql.includes("ILIKE")
      ) {
        return (options.eventRows ?? []) as T[];
      }
      if (sql.includes("FROM public.agent_session_events")) {
        return (options.exportRows ?? []) as T[];
      }
      return [] as T[];
    },
    async queryOne<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | null> {
      if (!sql.includes(":instance")) {
        throw new Error("missing :instance placeholder");
      }
      capturedCalls.push({ instanceId, sql, params });
      if (sql.includes("FROM public.chat_sessions s")) {
        return (options.sessionRow ?? null) as T | null;
      }
      return null;
    },
    async execute(): Promise<number> {
      return 0;
    },
  });

  const persistence = {
    forInstance,
  } as unknown as PersistenceService;

  return { persistence, capturedCalls };
}

function createFakeVerifier(instanceId: string | null): LocalAccessVerifier {
  return {
    authenticate: async () =>
      instanceId
        ? {
            instanceId,
            accessClientId: "client-1",
            kind: "desktop",
          }
        : null,
  } as unknown as LocalAccessVerifier;
}

describe("session-query 服务与纯函数", () => {
  it("转义 LIKE 通配符并隐藏凭据", () => {
    expect(escapeLikePattern("100%_test\\a")).toBe("%100\\%\\_test\\\\a%");
    const redacted = redactSecrets(
      "Authorization: Bearer abcdefgh123456 sk-secret123456 https://alice:pass123@example.com/api",
    );
    expect(redacted).not.toContain("abcdefgh123456");
    expect(redacted).not.toContain("sk-secret123456");
    expect(redacted).not.toContain("alice:pass123");
    expect(redacted).toContain("[已隐藏]");
  });

  it("构造居中摘要并计算精确高亮区间", () => {
    const result = buildSnippetWithHighlights(
      "这是一段前缀内容，包含关键词 AlphaSearch，以及后方的 AlphaSearch 测试片段。",
      "alphasearch",
    );
    expect(result).not.toBeNull();
    if (!result) throw new Error("expected snippet result");
    expect(result.highlights).toHaveLength(2);
    for (const span of result.highlights) {
      expect(result.snippet.slice(span.start, span.end).toLowerCase()).toBe(
        "alphasearch",
      );
    }
  });

  it("仓储查询全部绑定 instanceId 且拒绝跨实例", async () => {
    const { persistence, capturedCalls } = createFakePersistence({
      titleRows: [
        {
          session_id: "sess-1",
          thread_id: "thread-1",
          title: "部署排查清单",
          project_id: "proj-1",
          mode: "code",
          created_at: new Date("2026-12-01T10:00:00.000Z"),
        },
      ],
      eventRows: [
        {
          event_id: "evt-1",
          thread_id: "thread-1",
          seq: 3,
          event_type: "assistant_message",
          payload: {
            role: "assistant",
            content: [
              {
                type: "text",
                text: "请检查排查日志与 Bearer supersecret12345",
              },
              {
                type: "image",
                mimeType: "image/png",
                data: "A".repeat(400),
              },
            ],
          },
          created_at: new Date("2026-12-01T10:05:00.000Z"),
          session_id: "sess-1",
          title: "部署排查清单",
          project_id: "proj-1",
          mode: "code",
        },
      ],
    });

    const service = createSessionQueryService({
      repository: createSessionQueryRepository(persistence),
    });

    const res = await service.search("inst-A", "排查", 10);
    expect(res.query).toBe("排查");
    expect(res.matches).toHaveLength(2);
    expect(res.matches[0]?.matchedField).toBe("message");
    expect(res.matches[0]?.snippet).not.toContain("supersecret12345");
    expect(res.matches[0]?.snippet).toContain("[已隐藏]");
    expect(res.matches[1]?.matchedField).toBe("title");
    expect(capturedCalls.every((c) => c.instanceId === "inst-A")).toBe(true);
    expect(capturedCalls.every((c) => c.sql.includes(":instance"))).toBe(true);
  });

  it("搜索过滤仅命中二进制或已隐藏凭据的伪匹配", async () => {
    const base64Payload = "Q".repeat(300);
    const repo: SessionQueryRepository = {
      async searchTitles() {
        return [];
      },
      async searchEvents() {
        return [
          {
            eventId: "evt-bin",
            threadId: "t-1",
            seq: 1,
            eventType: "assistant_message",
            payload: {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "tc-1",
                  name: "upload",
                  arguments: {
                    blob: base64Payload,
                    api_key: "secretneedle999",
                  },
                },
              ],
            },
            createdAt: "2026-12-01T10:00:00.000Z",
            sessionId: "sess-1",
            title: "t",
            projectId: null,
            mode: "code",
          },
        ];
      },
      async findOwnedSession() {
        return null;
      },
      async loadSessionEvents() {
        return [];
      },
    };
    const service = createSessionQueryService({ repository: repo });
    const bySecret = await service.search("inst-A", "secretneedle999", 10);
    expect(bySecret.matches).toEqual([]);
    const byBinary = await service.search("inst-A", "QQQQQQ", 10);
    expect(byBinary.matches).toEqual([]);
  });

  it("导出会话支持 Markdown 与 JSON 并剔除凭据和大二进制", async () => {
    const { persistence } = createFakePersistence({
      sessionRow: {
        session_id: "sess-1",
        thread_id: "thread-1",
        title: "需求梳理",
        project_id: "proj-1",
        mode: "code",
      },
      exportRows: [
        {
          id: "e1",
          seq: 1,
          event_type: "user_message",
          payload: {
            role: "user",
            content: "请帮我读取配置 api_key=my_secret_value_123",
          },
          created_at: new Date("2026-12-01T08:00:00.000Z"),
        },
        {
          id: "e2",
          seq: 2,
          event_type: "assistant_message",
          payload: {
            role: "assistant",
            content: [
              { type: "text", text: "正在调用工具查看文件。" },
              {
                type: "toolCall",
                id: "call-1",
                name: "read_file",
                arguments: {
                  path: "src/index.ts",
                  token: "secret-token",
                  rawImage: `data:image/png;base64,${"A".repeat(300)}`,
                },
              },
              { type: "image", mimeType: "image/png", data: "B".repeat(300) },
            ],
          },
          created_at: new Date("2026-12-01T08:01:00.000Z"),
        },
        {
          id: "e3",
          seq: 3,
          event_type: "tool_result",
          payload: {
            role: "toolResult",
            toolCallId: "call-1",
            name: "read_file",
            isError: false,
            content: {
              version: 1,
              sha256: "deadbeef",
              encoding: "utf8",
            },
          },
          created_at: new Date("2026-12-01T08:02:00.000Z"),
        },
      ],
    });

    const service = createSessionQueryService({
      repository: createSessionQueryRepository(persistence),
      now: () => new Date("2026-12-01T09:00:00.000Z"),
    });

    const jsonResult = await service.exportSession("inst-A", "sess-1", "json");
    expect(jsonResult.format).toBe("json");
    if (jsonResult.format !== "json") throw new Error("unexpected format");
    expect(jsonResult.data.entries).toHaveLength(3);
    expect(jsonResult.data.entries[0]?.text).not.toContain(
      "my_secret_value_123",
    );
    expect(jsonResult.data.entries[0]?.text).toContain("[已隐藏]");
    expect(jsonResult.data.entries[1]?.toolCalls?.[0]?.summary).not.toContain(
      "secret-token",
    );
    expect(jsonResult.data.entries[1]?.toolCalls?.[0]?.summary).toContain(
      "[二进制数据已省略]",
    );
    expect(jsonResult.data.entries[1]?.text).toContain("[图片: image/png]");
    expect(jsonResult.data.entries[2]?.text).toBe("[外置长文本已省略]");

    const mdResult = await service.exportSession(
      "inst-A",
      "sess-1",
      "markdown",
    );
    expect(mdResult.format).toBe("markdown");
    if (mdResult.format !== "markdown") throw new Error("unexpected format");
    expect(mdResult.markdown).toContain("# 会话记录 · 需求梳理");
    expect(mdResult.markdown).toContain("### #1 [用户]");
    expect(mdResult.markdown).toContain("### #2 [助手]");
    expect(mdResult.markdown).toContain("### #3 [工具结果 · read_file]");
    expect(mdResult.markdown).not.toContain("my_secret_value_123");
  });
});

describe("session-query HTTP 路由", () => {
  it("未认证返回 401，空查询返回 400，正常搜索返回 200", async () => {
    const { persistence } = createFakePersistence({
      titleRows: [
        {
          session_id: "sess-1",
          thread_id: "thread-1",
          title: "路由搜索验证",
          project_id: null,
          mode: "code",
          created_at: "2026-12-01T10:00:00.000Z",
        },
      ],
    });
    const service = createSessionQueryService({
      repository: createSessionQueryRepository(persistence),
    });

    const unauthApp = Fastify();
    await registerSessionQueryRoutes(unauthApp, {
      localAccess: createFakeVerifier(null),
      sessionQuery: service,
    });
    const unauth = await unauthApp.inject({
      method: "GET",
      url: "/api/agent/sessions/search?q=路由",
    });
    expect(unauth.statusCode).toBe(401);

    const app = Fastify();
    await registerSessionQueryRoutes(app, {
      localAccess: createFakeVerifier("inst-1"),
      sessionQuery: service,
    });

    const emptyQuery = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/search?q=%20%20",
    });
    expect(emptyQuery.statusCode).toBe(400);

    const missingQuery = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/search",
    });
    expect(missingQuery.statusCode).toBe(400);

    const ok = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/search?q=路由&limit=5",
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body.query).toBe("路由");
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0].sessionId).toBe("sess-1");
  });

  it("导出不存在或跨实例会话返回 404，正常返回 Markdown/JSON", async () => {
    const missingPersistence = createFakePersistence({ sessionRow: null });
    const missingApp = Fastify();
    await registerSessionQueryRoutes(missingApp, {
      localAccess: createFakeVerifier("inst-other"),
      sessionQuery: createSessionQueryService({
        repository: createSessionQueryRepository(
          missingPersistence.persistence,
        ),
      }),
    });
    const notFound = await missingApp.inject({
      method: "GET",
      url: "/api/agent/sessions/sess-1/export?format=json",
    });
    expect(notFound.statusCode).toBe(404);

    const validPersistence = createFakePersistence({
      sessionRow: {
        session_id: "sess-1",
        thread_id: "thread-1",
        title: "导出测试",
        project_id: "proj-1",
        mode: "code",
      },
      exportRows: [
        {
          id: "e1",
          seq: 1,
          event_type: "user_message",
          payload: { role: "user", content: "你好" },
          created_at: "2026-12-01T08:00:00.000Z",
        },
      ],
    });
    const app = Fastify();
    await registerSessionQueryRoutes(app, {
      localAccess: createFakeVerifier("inst-1"),
      sessionQuery: createSessionQueryService({
        repository: createSessionQueryRepository(validPersistence.persistence),
      }),
    });

    const badFormat = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/sess-1/export?format=xml",
    });
    expect(badFormat.statusCode).toBe(400);

    const mdRes = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/sess-1/export?format=markdown",
    });
    expect(mdRes.statusCode).toBe(200);
    expect(mdRes.headers["content-type"]).toContain("text/markdown");
    expect(mdRes.body).toContain("# 会话记录 · 导出测试");

    const jsonRes = await app.inject({
      method: "GET",
      url: "/api/agent/sessions/sess-1/export?format=json",
    });
    expect(jsonRes.statusCode).toBe(200);
    expect(jsonRes.json().entries).toHaveLength(1);
  });

  it("脱敏带引号 JSON 键与会话标题，且外置长内容引用片段输出可读占位", async () => {
    const { persistence } = createFakePersistence({
      titleRows: [
        {
          session_id: "sess-secret",
          thread_id: "thread-secret",
          title:
            '配置排查 {"password":"pw-secret-999","token":"tok-secret-888"}',
          project_id: null,
          mode: "code",
          created_at: "2026-12-01T10:00:00.000Z",
        },
      ],
      sessionRow: {
        session_id: "sess-secret",
        thread_id: "thread-secret",
        title: '配置排查 {"api_key":"ak-secret-777","token":"tok-secret-888"}',
        project_id: null,
        mode: "code",
      },
      exportRows: [
        {
          id: "e1",
          seq: 1,
          event_type: "assistant_message",
          payload: {
            role: "assistant",
            content: [
              {
                type: "text",
                text: 'JSON: {"password": "pw-value-1", "api_key": "ak-value-2", "token": "tk-value-3"}',
              },
              {
                type: "text",
                text: { version: 1, sha256: "abc123", encoding: "utf8" },
              },
              {
                type: "thinking",
                text: { version: 1, sha256: "def456", encoding: "utf8" },
              },
              {
                type: "toolCall",
                id: "tc-1",
                name: "big_tool",
                arguments: { version: 1, sha256: "ghi789", encoding: "utf8" },
              },
            ],
          },
          created_at: "2026-12-01T08:00:00.000Z",
        },
      ],
    });

    const service = createSessionQueryService({
      repository: createSessionQueryRepository(persistence),
    });

    const leakedTitleSearch = await service.search(
      "inst-A",
      "pw-secret-999",
      10,
    );
    expect(leakedTitleSearch.matches).toEqual([]);

    const safeTitleSearch = await service.search("inst-A", "配置排查", 10);
    expect(safeTitleSearch.matches).toHaveLength(1);
    expect(safeTitleSearch.matches[0]?.title).not.toContain("pw-secret-999");
    expect(safeTitleSearch.matches[0]?.title).not.toContain("tok-secret-888");
    expect(safeTitleSearch.matches[0]?.snippet).not.toContain("pw-secret-999");

    const exported = await service.exportSession(
      "inst-A",
      "sess-secret",
      "json",
    );
    if (exported.format !== "json") throw new Error("unexpected format");
    expect(exported.data.title).not.toContain("ak-secret-777");
    expect(exported.data.title).not.toContain("tok-secret-888");
    const entry = exported.data.entries[0];
    expect(entry?.text).not.toContain("pw-value-1");
    expect(entry?.text).not.toContain("ak-value-2");
    expect(entry?.text).not.toContain("tk-value-3");
    expect(entry?.text).toContain('"[已隐藏]"');
    expect(entry?.text).toContain("[已省略外置长内容]");
    expect(entry?.toolCalls?.[0]?.summary).toBe("[已省略外置长内容]");
  });

  it("导出超过条目或字节上限时安全截断并附省略提示", async () => {
    const overCountRows: SqlRow[] = Array.from({ length: 2005 }, (_, i) => ({
      id: `evt-${i + 1}`,
      seq: i + 1,
      event_type: "user_message",
      payload: { role: "user", content: `消息 ${i + 1}` },
      created_at: "2026-12-01T08:00:00.000Z",
    }));

    const { persistence: countPersistence } = createFakePersistence({
      sessionRow: {
        session_id: "sess-many",
        thread_id: "thread-many",
        title: "超多消息",
        project_id: null,
        mode: "code",
      },
      exportRows: overCountRows,
    });
    const countService = createSessionQueryService({
      repository: createSessionQueryRepository(countPersistence),
    });
    const countExport = await countService.exportSession(
      "inst-A",
      "sess-many",
      "json",
    );
    if (countExport.format !== "json") throw new Error("unexpected format");
    expect(countExport.data.entries).toHaveLength(2000);
    expect(countExport.data.entries.at(-1)?.role).toBe("system");
    expect(countExport.data.entries.at(-1)?.text).toContain("超出单次导出上限");

    const largeChunk = "字".repeat(450_000);
    const overByteRows: SqlRow[] = Array.from({ length: 5 }, (_, i) => ({
      id: `big-${i + 1}`,
      seq: i + 1,
      event_type: "assistant_message",
      payload: { role: "assistant", content: largeChunk },
      created_at: "2026-12-01T08:00:00.000Z",
    }));
    const { persistence: bytePersistence } = createFakePersistence({
      sessionRow: {
        session_id: "sess-big",
        thread_id: "thread-big",
        title: "超大消息",
        project_id: null,
        mode: "code",
      },
      exportRows: overByteRows,
    });
    const byteService = createSessionQueryService({
      repository: createSessionQueryRepository(bytePersistence),
    });
    const byteExport = await byteService.exportSession(
      "inst-A",
      "sess-big",
      "markdown",
    );
    if (byteExport.format !== "markdown") throw new Error("unexpected format");
    expect(byteExport.markdown).toContain("超出单次导出上限");
    expect(Buffer.byteLength(byteExport.markdown, "utf8")).toBeLessThanOrEqual(
      4 * 1024 * 1024 + 4096,
    );
  });

  it("导出分叉会话时沿 agent_session_branches 祖先链拼接分叉点前历史", async () => {
    const branches = new Map<
      string,
      { source_thread_id: string | null; fork_event_seq: number | null }
    >([
      ["thread-root", { source_thread_id: null, fork_event_seq: null }],
      ["thread-mid", { source_thread_id: "thread-root", fork_event_seq: 2 }],
      ["thread-leaf", { source_thread_id: "thread-mid", fork_event_seq: 1 }],
    ]);
    const eventsByThread = new Map<string, SqlRow[]>([
      [
        "thread-root",
        [
          {
            id: "r1",
            seq: 1,
            event_type: "user_message",
            payload: { role: "user", content: "根问题 1" },
            created_at: "2026-12-01T08:00:00.000Z",
          },
          {
            id: "r2",
            seq: 2,
            event_type: "assistant_message",
            payload: { role: "assistant", content: "根回答 2" },
            created_at: "2026-12-01T08:01:00.000Z",
          },
          {
            id: "r3",
            seq: 3,
            event_type: "user_message",
            payload: { role: "user", content: "分叉后父分支新增，不应出现" },
            created_at: "2026-12-01T08:05:00.000Z",
          },
        ],
      ],
      [
        "thread-mid",
        [
          {
            id: "m1",
            seq: 1,
            event_type: "user_message",
            payload: { role: "user", content: "中间分支 1" },
            created_at: "2026-12-01T08:02:00.000Z",
          },
          {
            id: "m2",
            seq: 2,
            event_type: "assistant_message",
            payload: {
              role: "assistant",
              content: "中间分支分叉后新增，不应出现",
            },
            created_at: "2026-12-01T08:06:00.000Z",
          },
        ],
      ],
      [
        "thread-leaf",
        [
          {
            id: "l1",
            seq: 1,
            event_type: "assistant_message",
            payload: { role: "assistant", content: "叶分支回答 1" },
            created_at: "2026-12-01T08:03:00.000Z",
          },
        ],
      ],
    ]);

    let capturedBranchSql = "";
    const persistence = {
      forInstance: (instanceId: string): InstanceSqlClient => ({
        instanceId,
        async query<T extends SqlRow = SqlRow>(
          sql: string,
          params?: readonly unknown[],
        ): Promise<T[]> {
          if (sql.includes("FROM public.agent_session_events e")) {
            capturedBranchSql = sql;
            const startThread = String(params?.[0] ?? "");
            const limit = Number(params?.[1] ?? 2001);
            // 按 SQL 同款 branch_chain 逻辑从目标分支上溯祖先链并截断到 fork_event_seq。
            const chain: Array<{
              threadId: string;
              maxSeq: number | null;
              depth: number;
            }> = [];
            let currentId: string | null = startThread;
            let maxSeq: number | null = null;
            let depth = 0;
            while (currentId && depth < 64) {
              chain.push({ threadId: currentId, maxSeq, depth });
              const branch = branches.get(currentId);
              if (!branch?.source_thread_id) break;
              maxSeq = branch.fork_event_seq ?? 0;
              currentId = branch.source_thread_id;
              depth += 1;
            }
            chain.sort((a, b) => b.depth - a.depth);
            const collected: SqlRow[] = [];
            for (const node of chain) {
              const rows = (eventsByThread.get(node.threadId) ?? []).filter(
                (row) => node.maxSeq === null || Number(row.seq) <= node.maxSeq,
              );
              collected.push(...rows);
            }
            return collected.slice(0, limit) as T[];
          }
          return [] as T[];
        },
        async queryOne<T extends SqlRow = SqlRow>(): Promise<T | null> {
          return {
            session_id: "sess-leaf",
            thread_id: "thread-leaf",
            title: "分叉会话",
            project_id: null,
            mode: "code",
          } as unknown as T;
        },
        async execute(): Promise<number> {
          return 0;
        },
      }),
    } as unknown as PersistenceService;

    const service = createSessionQueryService({
      repository: createSessionQueryRepository(persistence),
    });
    const exported = await service.exportSession("inst-A", "sess-leaf", "json");
    if (exported.format !== "json") throw new Error("unexpected format");

    expect(capturedBranchSql).toContain("public.agent_session_branches");
    expect(capturedBranchSql).toContain("source_thread_id");
    expect(capturedBranchSql).toContain("fork_event_seq");
    expect(capturedBranchSql).toContain("ORDER BY bc.depth DESC, e.seq ASC");
    expect(exported.data.entries.map((entry) => entry.text)).toEqual([
      "根问题 1",
      "根回答 2",
      "中间分支 1",
      "叶分支回答 1",
    ]);
  });
});
