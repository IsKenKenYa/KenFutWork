import {
  type AgentTeamClaimResult,
  type AgentTeamCreateResult,
  type AgentTeamDependencyBlocker,
  AgentTeamError,
  type AgentTeamMessageInput,
  type AgentTeamRepository,
  type AgentTeamScope,
  type AgentTeamService,
  type AgentTeamTask,
  type AgentTeamTaskCreateInput,
  type AgentTeamTaskPatch,
  type AgentTeamTaskStatus,
  type AgentTeamTaskView,
  type AgentTeamUpdateResult,
  type AgentTeamWriteConflict,
} from "./types.js";

/** 输入护栏：只约束单条协作记录的大小，不是运行时治理数值。 */
const MAX_TITLE_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 4000;
const MAX_RESULT_CHARS = 4000;
const MAX_WRITE_PATHS = 50;
const MAX_WRITE_PATH_CHARS = 400;
const MAX_MESSAGE_BODY_CHARS = 8000;
const MAX_MESSAGE_KIND_CHARS = 32;
const DEFAULT_MESSAGE_LIMIT = 50;
const MAX_MESSAGE_LIMIT = 200;

const ACTIVE_TASK_STATUSES = new Set<AgentTeamTaskStatus>([
  "pending",
  "in_progress",
  "blocked",
]);

function requireText(value: string, field: string, maxChars: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new AgentTeamError("invalid_input", `${field}不能为空。`);
  if (trimmed.length > maxChars)
    throw new AgentTeamError(
      "invalid_input",
      `${field}超过 ${maxChars} 个字符。`,
    );
  return trimmed;
}

function optionalText(
  value: string | null | undefined,
  field: string,
  maxChars: number,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  if (trimmed.length > maxChars)
    throw new AgentTeamError(
      "invalid_input",
      `${field}超过 ${maxChars} 个字符。`,
    );
  return trimmed;
}

/** 写入路径只做展示与重叠比较：统一分隔符、去掉相对前缀与尾部斜杠。 */
function normalizeWritePath(raw: string): string {
  const trimmed = raw.trim().replaceAll("\\", "/");
  if (!trimmed) throw new AgentTeamError("invalid_input", "写入路径不能为空。");
  if (trimmed.length > MAX_WRITE_PATH_CHARS)
    throw new AgentTeamError(
      "invalid_input",
      `写入路径超过 ${MAX_WRITE_PATH_CHARS} 个字符。`,
    );
  const normalized = trimmed.replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (!normalized)
    throw new AgentTeamError("invalid_input", "写入路径不能为空。");
  return normalized;
}

function normalizeWritePaths(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return [];
  if (paths.length > MAX_WRITE_PATHS)
    throw new AgentTeamError(
      "invalid_input",
      `写入路径最多 ${MAX_WRITE_PATHS} 条。`,
    );
  return [...new Set(paths.map(normalizeWritePath))];
}

/**
 * 路径重叠：完全相同，或一方是另一方的上级目录（`src` 与 `src/a.ts`）。
 * 同目录下的不同文件不算重叠（这是并行写入的常态）。
 */
function pathsOverlap(left: string, right: string): boolean {
  if (left === right) return true;
  return right.startsWith(`${left}/`) || left.startsWith(`${right}/`);
}

function detectWriteConflicts(
  task: AgentTeamTask,
  others: readonly AgentTeamTask[],
): AgentTeamWriteConflict[] {
  const conflicts: AgentTeamWriteConflict[] = [];
  for (const other of others) {
    if (other.id === task.id) continue;
    if (!ACTIVE_TASK_STATUSES.has(other.status)) continue;
    const pairs: { mine: string; theirs: string }[] = [];
    for (const mine of task.writePaths)
      for (const theirs of other.writePaths)
        if (pathsOverlap(mine, theirs)) pairs.push({ mine, theirs });
    if (pairs.length === 0) continue;
    conflicts.push({
      taskId: other.id,
      title: other.title,
      ownerAgentId: other.ownerAgentId,
      status: other.status,
      paths: pairs,
    });
  }
  return conflicts;
}

function dependencyBlockers(
  task: AgentTeamTask,
  tasks: readonly AgentTeamTask[],
): AgentTeamDependencyBlocker[] {
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  return task.dependsOn.flatMap((dependencyId) => {
    const dependency = byId.get(dependencyId);
    if (!dependency) return [];
    if (dependency.status === "completed") return [];
    return [
      {
        id: dependency.id,
        title: dependency.title,
        status: dependency.status,
      },
    ];
  });
}

function readStatus(value: unknown): AgentTeamTaskStatus {
  if (typeof value !== "string")
    throw new AgentTeamError("invalid_input", "任务状态必须是字符串。");
  const statuses: readonly string[] = [
    "pending",
    "in_progress",
    "completed",
    "failed",
    "blocked",
  ];
  if (!statuses.includes(value))
    throw new AgentTeamError("invalid_input", `未知任务状态：${value}`);
  return value as AgentTeamTaskStatus;
}

function requireOwnerWrite(task: AgentTeamTask, agentId: string): void {
  if (agentId === "main") return;
  if (task.ownerAgentId === agentId) return;
  if (task.ownerAgentId === null)
    throw new AgentTeamError(
      "forbidden",
      "任务尚未认领，请先使用 team_task_claim。",
    );
  throw new AgentTeamError(
    "forbidden",
    "只有任务认领者或主代理可以更新该任务。",
  );
}

export function createAgentTeamService(options: {
  repository: AgentTeamRepository;
}): AgentTeamService {
  const { repository } = options;

  async function validateDependencies(
    scope: AgentTeamScope,
    dependsOn: readonly string[],
  ): Promise<string[]> {
    if (dependsOn.length === 0) return [];
    const unique = [...new Set(dependsOn.map((id) => id.trim()))];
    if (unique.some((id) => !id))
      throw new AgentTeamError("invalid_input", "依赖任务 id 不能为空。");
    const tasks = await repository.listTasks(scope);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const missing = unique.filter((id) => !byId.has(id));
    if (missing.length > 0)
      throw new AgentTeamError(
        "invalid_input",
        `依赖任务不存在：${missing.join("、")}`,
      );
    return unique;
  }

  return {
    async createTask(scope, input: AgentTeamTaskCreateInput) {
      const title = requireText(input.title, "任务标题", MAX_TITLE_CHARS);
      const description =
        input.description === undefined
          ? ""
          : requireText(input.description, "任务说明", MAX_DESCRIPTION_CHARS);
      const dependsOn = await validateDependencies(
        scope,
        input.dependsOn ?? [],
      );
      const writePaths = normalizeWritePaths(input.writePaths);
      const task = await repository.insertTask(scope, {
        title,
        description,
        dependsOn,
        writePaths,
      });
      const others = await repository.listTasks(scope);
      return {
        task,
        writeConflicts: detectWriteConflicts(task, others),
      } satisfies AgentTeamCreateResult;
    },

    async claimTask(scope, taskId, agentId) {
      const agent = requireText(agentId, "代理标识", 120);
      const task = await repository.findTask(scope, taskId);
      if (!task) throw new AgentTeamError("task_not_found", "团队任务不存在。");
      if (task.ownerAgentId === agent && task.status === "in_progress")
        return {
          task,
          blockedBy: [],
          contended: false,
          writeConflicts: detectWriteConflicts(
            task,
            await repository.listTasks(scope),
          ),
        } satisfies AgentTeamClaimResult;
      if (task.status === "completed" || task.status === "failed")
        throw new AgentTeamError(
          "task_not_claimable",
          "任务已经结束，不能再次认领。",
        );
      if (task.ownerAgentId !== null)
        throw new AgentTeamError(
          "task_not_claimable",
          "任务已由其他代理认领。",
        );

      const tasks = await repository.listTasks(scope);
      const blockedBy = dependencyBlockers(task, tasks);
      if (blockedBy.length > 0)
        return {
          task: null,
          blockedBy,
          contended: false,
          writeConflicts: [],
        };

      const claimed = await repository.claimTask(scope, taskId, agent);
      if (!claimed) {
        const current = await repository.findTask(scope, taskId);
        if (current?.ownerAgentId === agent && current.status === "in_progress")
          return {
            task: current,
            blockedBy: [],
            contended: false,
            writeConflicts: detectWriteConflicts(current, tasks),
          };
        return {
          task: null,
          blockedBy: [],
          contended: true,
          writeConflicts: [],
        };
      }
      return {
        task: claimed,
        blockedBy: [],
        contended: false,
        writeConflicts: detectWriteConflicts(claimed, tasks),
      } satisfies AgentTeamClaimResult;
    },

    async updateTask(scope, taskId, agentId, patch: AgentTeamTaskPatch) {
      const agent = requireText(agentId, "代理标识", 120);
      const task = await repository.findTask(scope, taskId);
      if (!task) throw new AgentTeamError("task_not_found", "团队任务不存在。");
      requireOwnerWrite(task, agent);
      const status =
        patch.status === undefined ? undefined : readStatus(patch.status);
      if (status === "in_progress")
        throw new AgentTeamError(
          "invalid_input",
          "认领任务请使用 team_task_claim。",
        );
      const description = optionalText(
        patch.description,
        "任务说明",
        MAX_DESCRIPTION_CHARS,
      );
      if (description === null)
        throw new AgentTeamError("invalid_input", "任务说明不能为 null。");
      const resultSummary = optionalText(
        patch.resultSummary,
        "结果摘要",
        MAX_RESULT_CHARS,
      );
      const writePaths =
        patch.writePaths === undefined
          ? undefined
          : normalizeWritePaths(patch.writePaths);
      const updated = await repository.updateTask(
        scope,
        taskId,
        {
          ...(status === undefined ? {} : { status }),
          ...(description === undefined ? {} : { description }),
          ...(resultSummary === undefined ? {} : { resultSummary }),
          ...(writePaths === undefined ? {} : { writePaths }),
        },
        agent === "main" ? undefined : { ownerAgentId: agent },
      );
      if (!updated) {
        const current = await repository.findTask(scope, taskId);
        if (!current)
          throw new AgentTeamError("task_not_found", "团队任务不存在。");
        throw new AgentTeamError(
          "forbidden",
          "任务已重新分配，只有当前认领者或主代理可以更新该任务。",
        );
      }
      const others = await repository.listTasks(scope);
      return {
        task: updated,
        writeConflicts: detectWriteConflicts(updated, others),
      } satisfies AgentTeamUpdateResult;
    },

    async listTasks(scope, agentId) {
      const agent = requireText(agentId, "代理标识", 120);
      const tasks = await repository.listTasks(scope);
      return tasks.map((task) => {
        const blockedBy = dependencyBlockers(task, tasks);
        return {
          task,
          ready:
            blockedBy.length === 0 && ACTIVE_TASK_STATUSES.has(task.status),
          blockedBy,
          ownedByMe: task.ownerAgentId === agent,
        } satisfies AgentTeamTaskView;
      });
    },

    async sendMessage(scope, input: AgentTeamMessageInput) {
      const fromAgentId = requireText(input.fromAgentId, "发送代理", 120);
      const toAgentId =
        input.toAgentId === undefined || input.toAgentId === null
          ? null
          : requireText(input.toAgentId, "接收代理", 120);
      const kind =
        input.kind === undefined
          ? "note"
          : requireText(input.kind, "消息类型", MAX_MESSAGE_KIND_CHARS);
      const body = requireText(input.body, "消息正文", MAX_MESSAGE_BODY_CHARS);
      return repository.insertMessage(scope, {
        fromAgentId,
        toAgentId,
        kind,
        body,
      });
    },

    async readMessages(scope, agentId, limit = DEFAULT_MESSAGE_LIMIT) {
      const agent = requireText(agentId, "代理标识", 120);
      const bounded = Math.min(
        MAX_MESSAGE_LIMIT,
        Math.max(1, Math.floor(limit)),
      );
      return repository.listInbox(scope, agent, bounded);
    },
  };
}
