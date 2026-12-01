import { randomUUID } from "node:crypto";
import type {
  ScheduledTaskRecord,
  ScheduledTaskRepository,
  ScheduleWriteInput,
} from "./types.js";

/**
 * 定时任务的内存 Provider：接口与 Postgres Provider 一致，供单元测试使用。
 * 认领在同一同步区段核对到期时刻并推进下一时刻，保留条件更新的并发语义。
 */
export function createInMemoryScheduleRepository(
  options: { now?: () => Date } = {},
): ScheduledTaskRepository {
  const rows = new Map<string, ScheduledTaskRecord>();
  const now = options.now ?? (() => new Date());

  const key = (instanceId: string, id: string) => `${instanceId}/${id}`;
  const clone = (row: ScheduledTaskRecord): ScheduledTaskRecord => ({
    ...row,
  });

  return {
    async insert(instanceId, input: ScheduleWriteInput) {
      const stamp = now().toISOString();
      const row: ScheduledTaskRecord = {
        id: randomUUID(),
        instanceId,
        projectId: input.projectId,
        name: input.name,
        prompt: input.prompt,
        scheduleKind: input.scheduleKind,
        intervalMs: input.intervalMs,
        dailyTime: input.dailyTime,
        cronExpr: input.cronExpr,
        timezone: input.timezone,
        enabled: input.enabled,
        nextRunAt: input.nextRunAt,
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      rows.set(key(instanceId, row.id), row);
      return clone(row);
    },

    async find(instanceId, id) {
      const row = rows.get(key(instanceId, id));
      return row ? clone(row) : null;
    },

    async list(instanceId, filters = {}) {
      const matches: ScheduledTaskRecord[] = [];
      for (const row of rows.values()) {
        if (row.instanceId !== instanceId) continue;
        if (filters.enabled !== undefined && row.enabled !== filters.enabled)
          continue;
        matches.push(row);
      }
      return matches
        .sort((left, right) =>
          left.createdAt === right.createdAt
            ? left.id.localeCompare(right.id)
            : left.createdAt.localeCompare(right.createdAt),
        )
        .map(clone);
    },

    async update(instanceId, id, resolveWrite) {
      const existing = rows.get(key(instanceId, id));
      if (!existing) return null;
      const input = resolveWrite(clone(existing));
      if (!input) return clone(existing);
      const row: ScheduledTaskRecord = {
        ...existing,
        projectId: input.projectId,
        name: input.name,
        prompt: input.prompt,
        scheduleKind: input.scheduleKind,
        intervalMs: input.intervalMs,
        dailyTime: input.dailyTime,
        cronExpr: input.cronExpr,
        timezone: input.timezone,
        enabled: input.enabled,
        nextRunAt: input.nextRunAt,
        updatedAt: now().toISOString(),
      };
      rows.set(key(instanceId, id), row);
      return clone(row);
    },

    async delete(instanceId, id) {
      return rows.delete(key(instanceId, id)) ? 1 : 0;
    },

    async claimDue(instanceId, id, expectedNextRunAt, nextRunAt) {
      const existing = rows.get(key(instanceId, id));
      if (!existing) return null;
      if (!existing.enabled) return null;
      if (existing.nextRunAt !== expectedNextRunAt) return null;
      const row: ScheduledTaskRecord = {
        ...existing,
        nextRunAt,
        lastRunAt: now().toISOString(),
        lastStatus: "running",
        lastError: null,
        updatedAt: now().toISOString(),
      };
      rows.set(key(instanceId, id), row);
      return clone(row);
    },

    async recordRun(instanceId, id, input) {
      const existing = rows.get(key(instanceId, id));
      if (!existing) return null;
      const row: ScheduledTaskRecord = {
        ...existing,
        lastRunAt: input.runAt,
        lastStatus: input.status,
        lastError: input.error,
        updatedAt: now().toISOString(),
      };
      rows.set(key(instanceId, id), row);
      return clone(row);
    },
  };
}
