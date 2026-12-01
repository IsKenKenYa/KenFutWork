import { describe, expect, it } from "vitest";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { ProjectService } from "../projects/project-service.js";
import type { ProjectDetailRow } from "../projects/repository.js";
import { createInMemoryScheduleRepository } from "./memory-repository.js";
import { createScheduleService } from "./service.js";
import { ScheduleError } from "./types.js";

const ACTOR: LocalActor = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  accessClientId: "client-1",
};
const PROJECT_ID = "00000000-0000-4000-8000-000000000010";
const NOW = new Date("2026-12-02T10:00:00.000Z");

const localInstance = {
  resolve: async () => ({ instanceId: ACTOR.instanceId }),
} as unknown as Pick<LocalInstanceService, "resolve">;

function projects(options: { codeEnabled?: boolean } = {}) {
  return {
    getProject: async () =>
      ({
        id: PROJECT_ID,
        kind: options.codeEnabled === false ? "design" : "code",
        enabled_modes: options.codeEnabled === false ? ["design"] : ["code"],
      }) as ProjectDetailRow,
  } as Pick<ProjectService, "getProject">;
}

function setup(options: { codeEnabled?: boolean } = {}) {
  const repository = createInMemoryScheduleRepository({ now: () => NOW });
  const service = createScheduleService({
    repository,
    localInstance,
    projects: projects(options),
    now: () => NOW,
  });
  return { repository, service };
}

describe("定时任务服务", () => {
  it("创建固定间隔：计算下一次触发并保存", async () => {
    const { service } = setup();
    const record = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "每小时整理",
      prompt: "整理当前任务列表",
      scheduleKind: "interval",
      intervalMs: 60 * 60 * 1000,
      timezone: "UTC",
    });
    expect(record).toMatchObject({
      instanceId: ACTOR.instanceId,
      projectId: PROJECT_ID,
      enabled: true,
      nextRunAt: "2026-12-02T11:00:00.000Z",
      lastStatus: null,
    });
  });

  it("每日与 cron 使用对应字段并拒绝混合配置", async () => {
    const { service } = setup();
    const daily = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "每日巡检",
      prompt: "检查构建结果",
      scheduleKind: "daily",
      dailyTime: "09:30",
      timezone: "UTC",
    });
    expect(daily.nextRunAt).toBe("2026-12-03T09:30:00.000Z");

    const cron = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "工作日早报",
      prompt: "汇总昨日进展",
      scheduleKind: "cron",
      cronExpr: "0 9 * * 1-5",
      timezone: "UTC",
    });
    expect(cron.nextRunAt).toBe("2026-12-03T09:00:00.000Z");

    await expect(
      service.create(ACTOR, {
        projectId: PROJECT_ID,
        name: "混合配置",
        prompt: "无效",
        scheduleKind: "interval",
        intervalMs: 60_000,
        dailyTime: "09:30",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    await expect(
      service.create(ACTOR, {
        projectId: PROJECT_ID,
        name: "坏 cron",
        prompt: "无效",
        scheduleKind: "cron",
        cronExpr: "0 9 * *",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("暂停任务不计算下一次，恢复时按当前时刻重新计算", async () => {
    const { service } = setup();
    const paused = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "先停着",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      enabled: false,
    });
    expect(paused.nextRunAt).toBeNull();

    const resumed = await service.setEnabled(ACTOR, paused.id, true);
    expect(resumed.nextRunAt).toBe("2026-12-02T11:00:00.000Z");
    const pausedAgain = await service.setEnabled(ACTOR, paused.id, false);
    expect(pausedAgain.nextRunAt).toBeNull();
    expect(pausedAgain.enabled).toBe(false);
  });

  it("只改名称保留原下一次触发；切换时间类型清理旧字段", async () => {
    const { service } = setup();
    const record = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "原始名称",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      timezone: "UTC",
    });
    const renamed = await service.update(ACTOR, record.id, {
      name: "新名称",
    });
    expect(renamed.name).toBe("新名称");
    expect(renamed.nextRunAt).toBe("2026-12-02T11:00:00.000Z");

    const switched = await service.update(ACTOR, record.id, {
      scheduleKind: "daily",
      dailyTime: "09:30",
    });
    expect(switched).toMatchObject({
      scheduleKind: "daily",
      intervalMs: null,
      dailyTime: "09:30",
      nextRunAt: "2026-12-03T09:30:00.000Z",
    });

    const turnedOff = await service.update(ACTOR, record.id, {
      enabled: false,
    });
    expect(turnedOff.nextRunAt).toBeNull();
  });

  it("并发改名与停用只合并各自字段，不互相覆写", async () => {
    const { service } = setup();
    const record = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "原始名称",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 3_600_000,
      timezone: "UTC",
    });
    await Promise.all([
      service.update(ACTOR, record.id, { name: "新名称" }),
      service.setEnabled(ACTOR, record.id, false),
    ]);
    const stored = await service.get(ACTOR, record.id);
    expect(stored.name).toBe("新名称");
    expect(stored.enabled).toBe(false);
    expect(stored.nextRunAt).toBeNull();
  });

  it("项目没有启用 Code 工作方式时拒绝创建", async () => {
    const { service } = setup({ codeEnabled: false });
    await expect(
      service.create(ACTOR, {
        projectId: PROJECT_ID,
        name: "设计项目",
        prompt: "提示词",
        scheduleKind: "interval",
        intervalMs: 60_000,
      }),
    ).rejects.toMatchObject({ code: "project_not_supported" });
  });

  it("列表按启停筛选，删除不存在或重复删除返回未找到", async () => {
    const { service } = setup();
    const enabled = await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "启用",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
    });
    await service.create(ACTOR, {
      projectId: PROJECT_ID,
      name: "停用",
      prompt: "提示词",
      scheduleKind: "interval",
      intervalMs: 60_000,
      enabled: false,
    });
    expect(
      (await service.list(ACTOR, { enabled: true })).map((row) => row.id),
    ).toEqual([enabled.id]);
    await service.remove(ACTOR, enabled.id);
    await expect(service.remove(ACTOR, enabled.id)).rejects.toBeInstanceOf(
      ScheduleError,
    );
    await expect(service.get(ACTOR, enabled.id)).rejects.toMatchObject({
      code: "schedule_not_found",
    });
  });
});
