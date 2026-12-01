import type { ScheduleKind } from "@kenfutwork/shared";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import {
  type ProjectService,
  ProjectServiceError,
} from "../projects/project-service.js";
import type { ProjectDetailRow } from "../projects/repository.js";
import {
  assertScheduleRule,
  defaultTimezone,
  nextOccurrence,
} from "./recurrence.js";
import {
  type ScheduleCreateInput,
  type ScheduledTaskRecord,
  type ScheduledTaskRepository,
  ScheduleError,
  type ScheduleRule,
  type ScheduleService,
  type ScheduleUpdateInput,
} from "./types.js";

const MAX_NAME_CHARS = 120;
const MAX_PROMPT_CHARS = 20000;

function requireText(value: string, field: string, maxChars: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ScheduleError("invalid_input", `${field}不能为空。`);
  if (trimmed.length > maxChars)
    throw new ScheduleError(
      "invalid_input",
      `${field}超过 ${maxChars} 个字符。`,
    );
  return trimmed;
}

function ruleOf(record: ScheduledTaskRecord): ScheduleRule {
  return {
    scheduleKind: record.scheduleKind,
    intervalMs: record.intervalMs,
    dailyTime: record.dailyTime,
    cronExpr: record.cronExpr,
    timezone: record.timezone,
  };
}

/**
 * 合并更新时间规则。
 *
 * 切换 `scheduleKind` 时自动清空另外两种时间配置，避免旧值残留造成
 * 「固定间隔却带着 dailyTime」这类自相矛盾的记录；未切换时按字段覆盖。
 */
function mergeRule(
  current: ScheduleRule,
  input: ScheduleUpdateInput,
): ScheduleRule {
  if (input.scheduleKind && input.scheduleKind !== current.scheduleKind) {
    const kind: ScheduleKind = input.scheduleKind;
    return {
      scheduleKind: kind,
      intervalMs: kind === "interval" ? (input.intervalMs ?? null) : null,
      dailyTime: kind === "daily" ? (input.dailyTime ?? null) : null,
      cronExpr: kind === "cron" ? (input.cronExpr ?? null) : null,
      timezone: input.timezone ?? current.timezone,
    };
  }
  return {
    scheduleKind: input.scheduleKind ?? current.scheduleKind,
    intervalMs:
      input.intervalMs === undefined ? current.intervalMs : input.intervalMs,
    dailyTime:
      input.dailyTime === undefined ? current.dailyTime : input.dailyTime,
    cronExpr: input.cronExpr === undefined ? current.cronExpr : input.cronExpr,
    timezone: input.timezone ?? current.timezone,
  };
}

function ruleChanged(before: ScheduleRule, after: ScheduleRule): boolean {
  return (
    before.scheduleKind !== after.scheduleKind ||
    before.intervalMs !== after.intervalMs ||
    before.dailyTime !== after.dailyTime ||
    before.cronExpr !== after.cronExpr ||
    before.timezone !== after.timezone
  );
}

export function createScheduleService(options: {
  repository: ScheduledTaskRepository;
  localInstance: Pick<LocalInstanceService, "resolve">;
  projects: Pick<ProjectService, "getProject">;
  now?: () => Date;
}): ScheduleService {
  const { repository } = options;
  const now = options.now ?? (() => new Date());

  async function resolveInstanceId(actor: LocalActor): Promise<string> {
    const context = await options.localInstance.resolve(actor);
    return context.instanceId;
  }

  async function validateProject(
    actor: LocalActor,
    projectId: string,
  ): Promise<void> {
    let project: ProjectDetailRow;
    try {
      project = await options.projects.getProject(actor, projectId);
    } catch (error) {
      if (error instanceof ProjectServiceError && error.statusCode === 404)
        throw new ScheduleError(
          "project_not_supported",
          "项目不存在或不属于当前实例。",
        );
      throw error;
    }
    if (project.kind !== "code" && !project.enabled_modes.includes("code"))
      throw new ScheduleError(
        "project_not_supported",
        "定时任务需要在启用了 Code 工作方式的项目中创建。",
      );
  }

  async function findRecord(
    instanceId: string,
    id: string,
  ): Promise<ScheduledTaskRecord> {
    const record = await repository.find(instanceId, id);
    if (!record)
      throw new ScheduleError("schedule_not_found", "定时任务不存在。");
    return record;
  }

  return {
    async create(actor, input: ScheduleCreateInput) {
      const instanceId = await resolveInstanceId(actor);
      await validateProject(actor, input.projectId);
      const rule = assertScheduleRule({
        scheduleKind: input.scheduleKind,
        intervalMs: input.intervalMs ?? null,
        dailyTime: input.dailyTime ?? null,
        cronExpr: input.cronExpr ?? null,
        timezone: input.timezone ?? defaultTimezone(),
      });
      const name = requireText(input.name, "任务名称", MAX_NAME_CHARS);
      const prompt = requireText(input.prompt, "任务提示词", MAX_PROMPT_CHARS);
      const enabled = input.enabled ?? true;
      const nextRunAt = enabled
        ? nextOccurrence(rule, now()).toISOString()
        : null;
      return repository.insert(instanceId, {
        projectId: input.projectId,
        name,
        prompt,
        ...rule,
        enabled,
        nextRunAt,
      });
    },

    async list(actor, filters = {}) {
      const instanceId = await resolveInstanceId(actor);
      return repository.list(instanceId, filters);
    },

    async get(actor, id) {
      return findRecord(await resolveInstanceId(actor), id);
    },

    async update(actor, id, input: ScheduleUpdateInput) {
      const instanceId = await resolveInstanceId(actor);
      if (input.projectId) await validateProject(actor, input.projectId);
      const updated = await repository.update(instanceId, id, (current) => {
        const before = ruleOf(current);
        const after = assertScheduleRule(mergeRule(before, input));
        const name =
          input.name === undefined
            ? current.name
            : requireText(input.name, "任务名称", MAX_NAME_CHARS);
        const prompt =
          input.prompt === undefined
            ? current.prompt
            : requireText(input.prompt, "任务提示词", MAX_PROMPT_CHARS);
        const enabled = input.enabled ?? current.enabled;
        const nextRunAt = enabled
          ? !current.enabled ||
            current.nextRunAt === null ||
            ruleChanged(before, after)
            ? nextOccurrence(after, now()).toISOString()
            : current.nextRunAt
          : null;
        return {
          projectId: input.projectId ?? current.projectId,
          name,
          prompt,
          ...after,
          enabled,
          nextRunAt,
        };
      });
      if (!updated)
        throw new ScheduleError("schedule_not_found", "定时任务不存在。");
      return updated;
    },

    async remove(actor, id) {
      const instanceId = await resolveInstanceId(actor);
      await findRecord(instanceId, id);
      const deleted = await repository.delete(instanceId, id);
      if (deleted === 0)
        throw new ScheduleError("schedule_not_found", "定时任务不存在。");
    },

    async setEnabled(actor, id, enabled) {
      const instanceId = await resolveInstanceId(actor);
      const updated = await repository.update(instanceId, id, (current) => {
        if (current.enabled === enabled) return null;
        const rule = assertScheduleRule(ruleOf(current));
        const nextRunAt = enabled
          ? nextOccurrence(rule, now()).toISOString()
          : null;
        return {
          projectId: current.projectId,
          name: current.name,
          prompt: current.prompt,
          ...rule,
          enabled,
          nextRunAt,
        };
      });
      if (!updated)
        throw new ScheduleError("schedule_not_found", "定时任务不存在。");
      return updated;
    },
  };
}
