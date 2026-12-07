import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCodeUiRepository } from "../code-ui/repository.js";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createAgentTeamRepository } from "./repository.js";

/** 显式开启且使用独占临时集群；不读取或写入现有 DATABASE_URL。 */
describe.skipIf(process.env.KENFUTWORK_PERSISTENCE_TEST_PG !== "1")(
  "agent-teams 仓储真实 Postgres 集成测试",
  () => {
    it("并发认领条件锁只允许单代理胜出，且根任务软删除后级联清理阻断迟到写入", async () => {
      const database = await createTaskWorkDatabase();
      try {
        const persistence = database.persistence;
        const instanceId =
          await createLocalInstanceRepository(persistence).ensure();
        const projectId = randomUUID();
        const rootTaskId = randomUUID();
        const scoped = persistence.forInstance(instanceId);
        await scoped.execute(
          `INSERT INTO public.projects (id, instance_id, slug, name, kind, work_dir, enabled_modes)
           VALUES ($1, :instance, 'team-proj', 'team-proj', 'code', '/tmp/team-proj', ARRAY['code']::text[])`,
          [projectId],
        );
        await scoped.execute(
          `INSERT INTO public.code_ui_sessions (id, instance_id, project_id, root_session_id, root_directory, execution_state)
           VALUES ($1, :instance, $2, $1, '/tmp/team-proj', 'ready')`,
          [rootTaskId, projectId],
        );

        const repo = createAgentTeamRepository(persistence);
        const scope = { instanceId, rootTaskId };
        const task = await repo.insertTask(scope, {
          title: "实现接口",
          description: "并发认领测试",
          writePaths: ["src/a.ts"],
        });

        // 并发认领条件锁：3 个代理同时抢同一待认领任务，仅 1 个成功
        const [a, b, c] = await Promise.all([
          repo.claimTask(scope, task.id, "agent-a"),
          repo.claimTask(scope, task.id, "agent-b"),
          repo.claimTask(scope, task.id, "agent-c"),
        ]);
        const winners = [a, b, c].filter(Boolean);
        expect(winners).toHaveLength(1);
        expect(winners[0]?.status).toBe("in_progress");

        // 消息板发送与收件箱读取
        await repo.insertMessage(scope, {
          fromAgentId: "agent-a",
          toAgentId: "agent-b",
          body: "请复核",
        });
        const inbox = await repo.listInbox(scope, "agent-b", 10);
        expect(inbox).toHaveLength(1);
        expect(inbox[0]?.body).toBe("请复核");

        // 走真实根任务软删除路径（同步级联清理 agent_team_tasks / agent_team_messages），迟到更新不得复活记录
        const codeUiRepo = createCodeUiRepository(persistence);
        await codeUiRepo.delete(instanceId, rootTaskId);
        expect(await repo.listTasks(scope)).toHaveLength(0);
        expect(await repo.listInbox(scope, "agent-b", 10)).toHaveLength(0);
        expect(
          await repo.updateTask(scope, task.id, { status: "completed" }),
        ).toBeNull();
      } finally {
        await database.close();
      }
    });
  },
);
