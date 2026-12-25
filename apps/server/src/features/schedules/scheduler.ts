import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import { nextOccurrence } from "./recurrence.js";
import {
  type ScheduledTaskRecord,
  type ScheduledTaskRepository,
  ScheduleError,
  type ScheduleExecutionResult,
  type ScheduleRunner,
  type ScheduleService,
  toScheduledTask,
} from "./types.js";

/**
 * 到期扫描的唤醒间隔：30 秒。
 *
 * 这是一次性局部常量，不进治理表：它只决定「多久检查一次已写入的 next_run_at」，
 * 不限制任何工作预算；到期事实由库里的 next_run_at 判定，认领用条件更新，
 * 因此扫描慢一些不会漏触发，也不会重复触发。
 */
const SCHEDULER_TICK_MS = 30_000;

export interface ScheduleScheduler {
  /** 加载本实例已启用的任务并开始周期扫描；重复调用无副作用。 */
  start(): Promise<void>;
  /** 停止定时器并等待当前一轮扫描收尾。 */
  close(): Promise<void>;
  /** 用户手动立即触发一次；不改变既有 next_run_at。 */
  runNow(actor: LocalActor, id: string): Promise<ScheduleExecutionResult>;
}

export function createScheduleScheduler(options: {
  service: ScheduleService;
  repository: ScheduledTaskRepository;
  runner: ScheduleRunner;
  localInstance: Pick<LocalInstanceService, "serviceActor">;
  now?: () => Date;
  tickMs?: number;
  onError?: (error: unknown) => void;
}): ScheduleScheduler {
  const now = options.now ?? (() => new Date());
  const tickMs = options.tickMs ?? SCHEDULER_TICK_MS;
  const report =
    options.onError ??
    ((error: unknown) => {
      console.error("[schedules] 调度扫描失败：", error);
    });

  let instanceId: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let started = false;
  let stopped = false;
  let ticking = false;
  let pending: Promise<void> = Promise.resolve();

  function failureMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * 派发过程失败不在触发当下阻塞扫描，但必须回写执行状态：
   * 先记录输入已被接纳的成功状态，一旦 publish 拒绝就把同一次触发的最近状态改为 failed。
   */
  function watchDispatch(
    targetInstanceId: string,
    taskId: string,
    runAt: string,
    dispatch: Promise<void> | undefined,
  ): void {
    if (!dispatch) return;
    void dispatch.catch(async (error: unknown) => {
      await options.repository
        .recordRun(targetInstanceId, taskId, {
          runAt,
          status: "failed",
          error: failureMessage(error),
        })
        .catch(report);
    });
  }

  async function fire(
    task: ScheduledTaskRecord,
    scheduledFor: string,
  ): Promise<{ runId: string; sessionId: string } | null> {
    if (!instanceId)
      throw new ScheduleError("trigger_failed", "调度器尚未启动。");
    const next = nextOccurrence(
      {
        scheduleKind: task.scheduleKind,
        intervalMs: task.intervalMs,
        dailyTime: task.dailyTime,
        cronExpr: task.cronExpr,
        timezone: task.timezone,
      },
      now(),
    );
    const claimed = await options.repository.claimDue(
      instanceId,
      task.id,
      scheduledFor,
      next.toISOString(),
    );
    if (!claimed) return null;
    const triggerKey = `${task.id}:${scheduledFor}`;
    try {
      const result = await options.runner.run({
        schedule: claimed,
        triggerKey,
        scheduledFor,
      });
      const runAt = now().toISOString();
      await options.repository.recordRun(instanceId, task.id, {
        runAt,
        status: "succeeded",
        error: null,
      });
      watchDispatch(instanceId, task.id, runAt, result.dispatch);
      return { runId: result.runId, sessionId: result.sessionId };
    } catch (error) {
      await options.repository
        .recordRun(instanceId, task.id, {
          runAt: now().toISOString(),
          status: "failed",
          error: failureMessage(error),
        })
        .catch(report);
      throw error;
    }
  }

  async function tick(): Promise<void> {
    if (!started || stopped || ticking || !instanceId) return;
    ticking = true;
    try {
      const tasks = await options.repository.list(instanceId, {
        enabled: true,
      });
      const current = now().getTime();
      for (const task of tasks) {
        if (stopped) break;
        if (!task.nextRunAt) continue;
        const due = new Date(task.nextRunAt);
        if (Number.isNaN(due.getTime()) || due.getTime() > current) continue;
        // 只补最近一次到期；重启期间错过的多次触发不连续补跑。
        await fire(task, task.nextRunAt).catch(report);
      }
    } catch (error) {
      report(error);
    } finally {
      ticking = false;
    }
  }

  function scheduleNextTick(): void {
    timer = setInterval(() => {
      // 上一轮扫描尚未收尾时保留它的 Promise，close 才能等真实工作在途完成。
      if (ticking) return;
      pending = tick();
    }, tickMs);
    timer.unref?.();
  }

  return {
    async start() {
      if (started || stopped) return;
      started = true;
      const boot = (async () => {
        const actor = await options.localInstance.serviceActor();
        if (stopped) return;
        instanceId = actor.instanceId;
        await tick();
        if (stopped) return;
        scheduleNextTick();
      })();
      pending = boot;
      await boot;
    },

    async close() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      await pending.catch(() => {});
    },

    async runNow(actor, id) {
      const task = await options.service.get(actor, id);
      if (!instanceId) {
        const serviceActor = await options.localInstance.serviceActor();
        instanceId = serviceActor.instanceId;
      }
      const runAt = now();
      const marked = await options.repository.recordRun(instanceId, task.id, {
        runAt: runAt.toISOString(),
        status: "running",
        error: null,
      });
      if (!marked)
        throw new ScheduleError("schedule_not_found", "定时任务不存在。");
      try {
        const result = await options.runner.run({
          schedule: task,
          triggerKey: `${task.id}:manual:${runAt.toISOString()}`,
          scheduledFor: runAt.toISOString(),
        });
        const recordedAt = now().toISOString();
        const recorded = await options.repository.recordRun(
          instanceId,
          task.id,
          {
            runAt: recordedAt,
            status: "succeeded",
            error: null,
          },
        );
        watchDispatch(instanceId, task.id, recordedAt, result.dispatch);
        return {
          schedule: toScheduledTask(recorded ?? task),
          runId: result.runId,
          sessionId: result.sessionId,
        };
      } catch (error) {
        await options.repository
          .recordRun(instanceId, task.id, {
            runAt: now().toISOString(),
            status: "failed",
            error: failureMessage(error),
          })
          .catch(report);
        throw new ScheduleError("trigger_failed", failureMessage(error));
      }
    },
  };
}
