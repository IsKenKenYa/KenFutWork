import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createScheduleRepository } from "./repository.js";

/** 显式开启且使用独占临时集群；不读取或写入现有 DATABASE_URL。 */
describe.skipIf(process.env.KENFUTWORK_PERSISTENCE_TEST_PG !== "1")(
  "schedules 仓储真实 Postgres 集成测试",
  () => {
    it("并发 claimDue 条件锁仅允许单实例胜出，recordRun 与删除后迟到写入边界成立", async () => {
      const database = await createTaskWorkDatabase();
      try {
        const persistence = database.persistence;
        const instanceId =
          await createLocalInstanceRepository(persistence).ensure();
        const projectId = randomUUID();
        await persistence.forInstance(instanceId).execute(
          `INSERT INTO public.projects (id, instance_id, slug, name, kind, work_dir, enabled_modes)
           VALUES ($1, :instance, 'sched-proj', 'sched-proj', 'code', '/tmp/sched-proj', ARRAY['code']::text[])`,
          [projectId],
        );
        const repo = createScheduleRepository(persistence);
        const dueAt = "2026-12-02T11:00:00.000Z";
        const nextAt = "2026-12-02T12:00:00.000Z";
        const created = await repo.insert(instanceId, {
          projectId,
          name: "每小时整理",
          prompt: "整理任务列表",
          scheduleKind: "interval",
          intervalMs: 3_600_000,
          dailyTime: null,
          cronExpr: null,
          timezone: "Asia/Shanghai",
          enabled: true,
          nextRunAt: dueAt,
        });

        // 多实例并发认领同一到期窗口：仅 1 个调用成功，其余返回 null
        const [claimA, claimB, claimC] = await Promise.all([
          repo.claimDue(instanceId, created.id, dueAt, nextAt),
          repo.claimDue(instanceId, created.id, dueAt, nextAt),
          repo.claimDue(instanceId, created.id, dueAt, nextAt),
        ]);
        const winners = [claimA, claimB, claimC].filter(Boolean);
        expect(winners).toHaveLength(1);
        expect(winners[0]?.nextRunAt).toBe(nextAt);

        // 幂等重放：相同 expectedNextRunAt 再次认领返回 null
        expect(
          await repo.claimDue(instanceId, created.id, dueAt, nextAt),
        ).toBeNull();

        // 记录运行状态
        const recorded = await repo.recordRun(instanceId, created.id, {
          runAt: dueAt,
          status: "succeeded",
          error: null,
        });
        expect(recorded?.lastStatus).toBe("succeeded");

        // 删除后迟到写入不得复活记录
        expect(await repo.delete(instanceId, created.id)).toBe(1);
        expect(
          await repo.recordRun(instanceId, created.id, {
            runAt: nextAt,
            status: "failed",
            error: "late write",
          }),
        ).toBeNull();
        expect(await repo.find(instanceId, created.id)).toBeNull();
      } finally {
        await database.close();
      }
    });
  },
);
