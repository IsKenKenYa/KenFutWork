import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import {
  createSessionQueryRepository,
  createSessionQueryService,
} from "./service.js";

/** 显式开启且使用独占临时集群；不读取或写入现有 DATABASE_URL。 */
describe.skipIf(process.env.KENFUTWORK_PERSISTENCE_TEST_PG !== "1")(
  "session-query 仓储真实 Postgres 集成测试",
  () => {
    it("跨会话全文搜索、Markdown/JSON 导出与删除会话隔离在真实库成立", async () => {
      const database = await createTaskWorkDatabase();
      try {
        const persistence = database.persistence;
        const instanceId =
          await createLocalInstanceRepository(persistence).ensure();
        const projectId = randomUUID();
        const sessionId = randomUUID();
        const scoped = persistence.forInstance(instanceId);
        await scoped.execute(
          `INSERT INTO public.projects (id, instance_id, slug, name, kind, work_dir, enabled_modes)
           VALUES ($1, :instance, 'query-proj', 'query-proj', 'code', '/tmp/query-proj', ARRAY['code']::text[])`,
          [projectId],
        );
        const chatSessionId = randomUUID();
        const threadId = `thread-${sessionId}`;
        await scoped.execute(
          `INSERT INTO public.chat_sessions (id, instance_id, project_id, thread_id, title, mode)
           VALUES ($1, :instance, $2, $3, '量子检索验证会话', 'code')`,
          [chatSessionId, projectId, threadId],
        );
        await scoped.execute(
          `INSERT INTO public.code_ui_sessions (id, instance_id, project_id, root_session_id, chat_session_id, root_directory, execution_state)
           VALUES ($1, :instance, $2, $1, $3, '/tmp/query-proj', 'ready')`,
          [sessionId, projectId, chatSessionId],
        );
        const event1 = randomUUID();
        const event2 = randomUUID();
        await scoped.execute(
          `INSERT INTO public.agent_session_events (id, instance_id, thread_id, seq, parent_event_id, event_type, payload)
           VALUES
             ($1, :instance, $3, 1, NULL, 'user_message', '{"role":"user","content":"请检查量子检索引擎状态"}'::jsonb),
             ($2, :instance, $3, 2, $1, 'assistant_message', '{"role":"assistant","content":[{"type":"text","text":"量子检索引擎一切正常"}]}'::jsonb)`,
          [event1, event2, threadId],
        );

        const repo = createSessionQueryRepository(persistence);
        const service = createSessionQueryService({ repository: repo });

        const search = await service.search(instanceId, "量子检索", 10);
        expect(search.matches.length).toBeGreaterThanOrEqual(1);
        expect(search.matches.some((m) => m.sessionId === chatSessionId)).toBe(
          true,
        );

        const mdExport = await service.exportSession(
          instanceId,
          sessionId,
          "markdown",
        );
        expect(mdExport.format).toBe("markdown");
        if (mdExport.format === "markdown") {
          expect(mdExport.markdown).toContain("量子检索验证会话");
        }

        const jsonExport = await service.exportSession(
          instanceId,
          sessionId,
          "json",
        );
        expect(jsonExport.format).toBe("json");
        if (jsonExport.format === "json") {
          expect(jsonExport.data.entries.length).toBeGreaterThanOrEqual(2);
        }

        // 会话软删除后，搜索与导出均不再暴露
        await scoped.execute(
          `UPDATE public.code_ui_sessions SET deleted_at = now() WHERE instance_id = :instance AND id = $1`,
          [sessionId],
        );
        const afterDelete = await service.search(instanceId, "量子检索", 10);
        expect(afterDelete.matches).toHaveLength(0);
        await expect(
          service.exportSession(instanceId, sessionId, "markdown"),
        ).rejects.toThrow();
      } finally {
        await database.close();
      }
    });
  },
);
