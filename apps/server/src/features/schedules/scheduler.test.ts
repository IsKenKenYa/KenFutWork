import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { ProjectService } from "../projects/project-service.js";
import { createInMemoryScheduleRepository } from "./memory-repository.js";
import { createScheduleScheduler } from "./scheduler.js";
import { createScheduleService } from "./service.js";
import type {
  ScheduledTaskRepository,
  ScheduleRunner,
  ScheduleWriteInput,
} from "./types.js";

const ACTOR: LocalActor = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  accessClientId: null,
};
const PROJECT_ID = "00000000-0000-4000-8000-000000000010";

function setup(
  options: { now: Date; tickMs?: number; dispatch?: () => Promise<void> } = {
    now: new Date(),
  },
) {
  let current = options.now;
  const now = () => current;
  const repository = createInMemoryScheduleRepository({ now });
  const localInstance = {
    serviceActor: async () => ACTOR,
    resolve: async () => ({ instanceId: ACTOR.instanceId }),
  } as unknown as Pick<LocalInstanceService, "serviceActor" | "resolve">;
  const service = createScheduleService({
    repository,
    localInstance,
    now,
    projects: {
      getProject: async () =>
        ({ kind: "code", enabled_modes: ["code"] }) as never,
    } as Pick<ProjectService, "getProject">,
  });
  const calls: Array<{ triggerKey: string; scheduledFor: string }> = [];
  let failure: Error | undefined;
  const runner: ScheduleRunner = {
    async run(input) {
      if (failure) throw failure;
      calls.push({
        triggerKey: input.triggerKey,
        scheduledFor: input.scheduledFor,
      });
      return {
        runId: `run-${calls.length}`,
        sessionId: `session-${calls.length}`,
        ...(options.dispatch ? { dispatch: options.dispatch() } : {}),
      };
    },
  };
  const scheduler = createScheduleScheduler({
    service,
    repository,
    runner,
    localInstance,
    now,
    tickMs: options.tickMs ?? 30_000,
    onError: () => {},
  });
  return {
    repository,
    service,
    scheduler,
    calls,
    setNow: (date: Date) => {
      current = date;
    },
    failWith: (error: Error | undefined) => {
      failure = error;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("定时任务调度器", () => {
  it("启动补跑最近一次到期，推进下一次并且不重复触发", async () => {
    vi.useFakeTimers();
    const adopted = setup({ now: new Date("2026-12-02T10:00:00.000Z") });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "每小时",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      timezone: "UTC",
    });
    // 直接写回一个过去的到期时刻，模拟停机期间错过触发。
    await adopted.repository.update(ACTOR.instanceId, created.id, () => ({
      projectId: created.projectId,
      name: created.name,
      prompt: created.prompt,
      scheduleKind: created.scheduleKind,
      intervalMs: created.intervalMs,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-02T09:30:00.000Z",
    }));

    await adopted.scheduler.start();
    expect(adopted.calls).toHaveLength(1);
    expect(adopted.calls[0]?.scheduledFor).toBe("2026-12-02T09:30:00.000Z");
    expect(adopted.calls[0]?.triggerKey).toBe(
      `${created.id}:2026-12-02T09:30:00.000Z`,
    );
    const stored = await adopted.repository.find(ACTOR.instanceId, created.id);
    expect(stored?.nextRunAt).toBe("2026-12-02T11:00:00.000Z");
    expect(stored?.lastStatus).toBe("succeeded");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(adopted.calls).toHaveLength(1);

    adopted.setNow(new Date("2026-12-02T11:00:00.000Z"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(adopted.calls).toHaveLength(2);
    await adopted.scheduler.close();
  });

  it("关闭后不再扫描", async () => {
    vi.useFakeTimers();
    const adopted = setup({ now: new Date("2026-12-02T10:00:00.000Z") });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "每分钟",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await adopted.scheduler.start();
    await adopted.scheduler.close();
    adopted.setNow(new Date("2026-12-02T10:01:00.000Z"));
    await vi.advanceTimersByTimeAsync(120_000);
    const stored = await adopted.repository.find(ACTOR.instanceId, created.id);
    expect(adopted.calls).toHaveLength(0);
    expect(stored?.lastStatus).toBeNull();
  });

  it("暂停的任务不触发", async () => {
    vi.useFakeTimers();
    const adopted = setup({ now: new Date("2026-12-02T10:00:00.000Z") });
    await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "暂停",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
      enabled: false,
    });
    await adopted.scheduler.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(adopted.calls).toHaveLength(0);
    await adopted.scheduler.close();
  });

  it("触发失败记录错误状态并推进下一次", async () => {
    vi.useFakeTimers();
    const adopted = setup({ now: new Date("2026-12-02T10:00:00.000Z") });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "会失败",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await adopted.repository.update(ACTOR.instanceId, created.id, () => ({
      projectId: created.projectId,
      name: created.name,
      prompt: created.prompt,
      scheduleKind: created.scheduleKind,
      intervalMs: created.intervalMs,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-02T09:59:00.000Z",
    }));
    adopted.failWith(new Error("模型不可用"));
    await adopted.scheduler.start();
    const stored = await adopted.repository.find(ACTOR.instanceId, created.id);
    expect(stored?.lastStatus).toBe("failed");
    expect(stored?.lastError).toBe("模型不可用");
    expect(stored?.nextRunAt).toBe("2026-12-02T10:01:00.000Z");
    await adopted.scheduler.close();
  });

  it("立即触发不改变既有下一次触发时刻", async () => {
    const adopted = setup({ now: new Date("2026-12-02T10:00:00.000Z") });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "手动运行",
      prompt: "提示词",
      scheduleKind: "daily",
      dailyTime: "09:30",
      timezone: "UTC",
    });
    expect(created.nextRunAt).toBe("2026-12-03T09:30:00.000Z");
    const result = await adopted.scheduler.runNow(ACTOR, created.id);
    expect(result.runId).toBe("run-1");
    expect(result.schedule).toMatchObject({
      lastStatus: "succeeded",
      nextRunAt: "2026-12-03T09:30:00.000Z",
    });
  });

  it("两个调度器同时看到同一个到期时刻，只有一个认领成功", async () => {
    const now = new Date("2026-12-02T10:00:00.000Z");
    const adopted = setup({ now });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "并发认领",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await adopted.repository.update(ACTOR.instanceId, created.id, () => ({
      projectId: created.projectId,
      name: created.name,
      prompt: created.prompt,
      scheduleKind: created.scheduleKind,
      intervalMs: created.intervalMs,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-02T09:59:00.000Z",
    }));
    const second = createScheduleScheduler({
      service: adopted.service,
      repository: adopted.repository,
      runner: {
        async run(input) {
          adopted.calls.push({
            triggerKey: input.triggerKey,
            scheduledFor: input.scheduledFor,
          });
          return { runId: "run-second", sessionId: "session-second" };
        },
      },
      localInstance: {
        serviceActor: async () => ACTOR,
        resolve: async () => ({ instanceId: ACTOR.instanceId }),
      } as unknown as Pick<LocalInstanceService, "serviceActor" | "resolve">,
      now: () => now,
      tickMs: 30_000,
      onError: () => {},
    });
    await Promise.all([adopted.scheduler.start(), second.start()]);
    expect(adopted.calls).toHaveLength(1);
    await adopted.scheduler.close();
    await second.close();
  });

  it("派发过程不在触发时阻塞，失败后回写 failed 而不停在 succeeded", async () => {
    let rejectDispatch: (error: Error) => void = () => {};
    const dispatch = new Promise<void>((_resolve, reject) => {
      rejectDispatch = reject;
    });
    const adopted = setup({
      now: new Date("2026-12-02T10:00:00.000Z"),
      dispatch: () => dispatch,
    });
    const created = await adopted.service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "派发待确认",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await adopted.repository.update(ACTOR.instanceId, created.id, () => ({
      projectId: created.projectId,
      name: created.name,
      prompt: created.prompt,
      scheduleKind: created.scheduleKind,
      intervalMs: created.intervalMs,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-02T09:59:00.000Z",
    }));

    await adopted.scheduler.start();
    expect(adopted.calls).toHaveLength(1);
    expect(
      (await adopted.repository.find(ACTOR.instanceId, created.id))?.lastStatus,
    ).toBe("succeeded");

    rejectDispatch(new Error("派发失败：无法刷新任务投影"));
    await vi.waitFor(async () => {
      const stored = await adopted.repository.find(
        ACTOR.instanceId,
        created.id,
      );
      expect(stored?.lastStatus).toBe("failed");
    });
    expect(
      (await adopted.repository.find(ACTOR.instanceId, created.id))?.lastError,
    ).toBe("派发失败：无法刷新任务投影");
    await adopted.scheduler.close();
  });

  it("立即触发前发现任务已删除：抛 not_found，不启动运行", async () => {
    const now = new Date("2026-12-02T10:00:00.000Z");
    const base = createInMemoryScheduleRepository({ now: () => now });
    const created = await base.insert(ACTOR.instanceId, {
      projectId: PROJECT_ID,
      name: "手动运行",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
      dailyTime: null,
      cronExpr: null,
      timezone: "UTC",
      enabled: true,
      nextRunAt: "2026-12-02T11:00:00.000Z",
    } satisfies ScheduleWriteInput);
    // 模拟：任务读到后、记录 running 前被另一请求删除。
    const raced: ScheduledTaskRepository = {
      ...base,
      async find(instanceId, id) {
        const row = await base.find(instanceId, id);
        if (row && id === created.id) await base.delete(instanceId, id);
        return row;
      },
    };
    const localInstance = {
      serviceActor: async () => ACTOR,
      resolve: async () => ({ instanceId: ACTOR.instanceId }),
    } as unknown as Pick<LocalInstanceService, "serviceActor" | "resolve">;
    const service = createScheduleService({
      repository: raced,
      localInstance,
      now: () => now,
      projects: {
        getProject: async () =>
          ({ kind: "code", enabled_modes: ["code"] }) as never,
      } as Pick<ProjectService, "getProject">,
    });
    const calls: string[] = [];
    const scheduler = createScheduleScheduler({
      service,
      repository: raced,
      runner: {
        async run() {
          calls.push(created.id);
          return { runId: "run-1", sessionId: "session-1" };
        },
      } satisfies ScheduleRunner,
      localInstance,
      now: () => now,
      onError: () => {},
    });

    await expect(scheduler.runNow(ACTOR, created.id)).rejects.toMatchObject({
      code: "schedule_not_found",
    });
    expect(calls).toHaveLength(0);
  });
});
