import type { ScheduleKind, ScheduleRunStatus } from "@kenfutwork/shared";
import type {
  InstanceSqlClient,
  PersistenceService,
} from "../persistence/types.js";
import type {
  ScheduledTaskRecord,
  ScheduledTaskRepository,
  ScheduleWriteInput,
} from "./types.js";

const COLUMNS = `id, instance_id, project_id, name, prompt, schedule_kind,
  interval_ms, daily_time, cron_expr, timezone, enabled, next_run_at,
  last_run_at, last_status, last_error, created_at, updated_at`;

type ScheduleRow = {
  id: string;
  instance_id: string;
  project_id: string;
  name: string;
  prompt: string;
  schedule_kind: string;
  interval_ms: number | string | null;
  daily_time: string | null;
  cron_expr: string | null;
  timezone: string;
  enabled: boolean;
  next_run_at: string | Date | null;
  last_run_at: string | Date | null;
  last_status: string | null;
  last_error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

function toIso(value: string | Date): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toIsoOrNull(value: string | Date | null): string | null {
  return value === null ? null : toIso(value);
}

function readKind(value: string): ScheduleKind {
  if (value === "interval" || value === "daily" || value === "cron")
    return value;
  throw new Error(`定时任务类型不在允许集合内：${value}`);
}

function readStatus(value: string | null): ScheduleRunStatus | null {
  if (value === null) return null;
  if (value === "running" || value === "succeeded" || value === "failed")
    return value;
  throw new Error(`定时任务执行状态不在允许集合内：${value}`);
}

function mapRow(row: ScheduleRow): ScheduledTaskRecord {
  return {
    id: row.id,
    instanceId: row.instance_id,
    projectId: row.project_id,
    name: row.name,
    prompt: row.prompt,
    scheduleKind: readKind(row.schedule_kind),
    intervalMs: row.interval_ms === null ? null : Number(row.interval_ms),
    dailyTime: row.daily_time,
    cronExpr: row.cron_expr,
    timezone: row.timezone,
    enabled: row.enabled,
    nextRunAt: toIsoOrNull(row.next_run_at),
    lastRunAt: toIsoOrNull(row.last_run_at),
    lastStatus: readStatus(row.last_status),
    lastError: row.last_error,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * 定时任务的 Postgres Provider。
 *
 * 调度认领用一次条件更新完成「核对到期时刻 + 推进下一时刻」：
 * 两个进程同时读到同一个 `next_run_at` 时，只有第一个 `update` 能命中。
 */
export function createScheduleRepository(
  persistence: PersistenceService,
): ScheduledTaskRepository {
  const scoped = (instanceId: string): InstanceSqlClient =>
    persistence.forInstance(instanceId);

  return {
    async insert(instanceId, input: ScheduleWriteInput) {
      const row = await scoped(instanceId).queryOne<ScheduleRow>(
        `insert into public.scheduled_tasks
           (instance_id, project_id, name, prompt, schedule_kind,
            interval_ms, daily_time, cron_expr, timezone, enabled, next_run_at)
         values (:instance, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)
         returning ${COLUMNS}`,
        [
          input.projectId,
          input.name,
          input.prompt,
          input.scheduleKind,
          input.intervalMs,
          input.dailyTime,
          input.cronExpr,
          input.timezone,
          input.enabled,
          input.nextRunAt,
        ],
      );
      if (!row) throw new Error("定时任务创建未返回记录。");
      return mapRow(row);
    },

    async find(instanceId, id) {
      const row = await scoped(instanceId).queryOne<ScheduleRow>(
        `select ${COLUMNS}
           from public.scheduled_tasks
          where instance_id = :instance and id = $1`,
        [id],
      );
      return row ? mapRow(row) : null;
    },

    async list(instanceId, filters = {}) {
      const rows = await scoped(instanceId).query<ScheduleRow>(
        `select ${COLUMNS}
           from public.scheduled_tasks
          where instance_id = :instance
            and ($1::boolean is null or enabled = $1::boolean)
          order by created_at asc, id asc`,
        [filters.enabled ?? null],
      );
      return rows.map(mapRow);
    },

    async update(instanceId, id, resolveWrite) {
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        const current = await scoped.queryOne<ScheduleRow>(
          `select ${COLUMNS}
             from public.scheduled_tasks
            where instance_id = :instance and id = $1
            for update`,
          [id],
        );
        if (!current) return null;
        const locked = mapRow(current);
        const input = resolveWrite(locked);
        if (!input) return locked;
        const row = await scoped.queryOne<ScheduleRow>(
          `update public.scheduled_tasks
              set project_id = $2,
                  name = $3,
                  prompt = $4,
                  schedule_kind = $5,
                  interval_ms = $6,
                  daily_time = $7,
                  cron_expr = $8,
                  timezone = $9,
                  enabled = $10,
                  next_run_at = $11::timestamptz,
                  updated_at = now()
            where instance_id = :instance and id = $1
            returning ${COLUMNS}`,
          [
            id,
            input.projectId,
            input.name,
            input.prompt,
            input.scheduleKind,
            input.intervalMs,
            input.dailyTime,
            input.cronExpr,
            input.timezone,
            input.enabled,
            input.nextRunAt,
          ],
        );
        return row ? mapRow(row) : null;
      });
    },

    async delete(instanceId, id) {
      return scoped(instanceId).execute(
        `delete from public.scheduled_tasks
          where instance_id = :instance and id = $1`,
        [id],
      );
    },

    async claimDue(instanceId, id, expectedNextRunAt, nextRunAt) {
      const row = await scoped(instanceId).queryOne<ScheduleRow>(
        `update public.scheduled_tasks
            set next_run_at = $3::timestamptz,
                last_run_at = now(),
                last_status = 'running',
                last_error = null,
                updated_at = now()
          where instance_id = :instance
            and id = $1
            and enabled
            and next_run_at = $2::timestamptz
          returning ${COLUMNS}`,
        [id, expectedNextRunAt, nextRunAt],
      );
      return row ? mapRow(row) : null;
    },

    async recordRun(instanceId, id, input) {
      const row = await scoped(instanceId).queryOne<ScheduleRow>(
        `update public.scheduled_tasks
            set last_run_at = $2::timestamptz,
                last_status = $3,
                last_error = $4,
                updated_at = now()
          where instance_id = :instance and id = $1
          returning ${COLUMNS}`,
        [id, input.runAt, input.status, input.error],
      );
      return row ? mapRow(row) : null;
    },
  };
}
