// 项目侧栏由 listTasks 决定可见行，会话摘要只更新已有行的实时信息。
import type { ZCodeTaskMeta } from "@zcode/shared";
import { buildTaskEntityKey } from "@zui/lib/taskQueryCache.js";
import { compareZCodeTaskListItems } from "@zui/lib/taskListOrdering.js";
import { attachTaskListRowActivity, getTaskListRowActivity } from "@zui/v4/taskListRowActivity.js";

type TaskListSortBy = "created" | "updated";

interface BuildTaskListParams {
  taskIndexItems: ZCodeTaskMeta[];
  sessions: ZCodeTaskMeta[];
  search?: string;
  sortBy: TaskListSortBy;
  /** 折叠上限；undefined = 全量（expanded）。 */
  limit?: number;
}

interface BuildTaskListResult {
  items: ZCodeTaskMeta[];
  total: number;
}

function mergeTaskIndexRowWithSession(
  taskIndexTask: ZCodeTaskMeta,
  sessionTask: ZCodeTaskMeta,
): ZCodeTaskMeta {
  const activity = getTaskListRowActivity(sessionTask);
  const sessionTitle = sessionTask.title.trim();
  const sessionTitleWins =
    sessionTitle.length > 0 &&
    (sessionTask.titleOverridden === true || taskIndexTask.titleOverridden !== true);
  const titleOverridden =
    sessionTask.titleOverridden === true || taskIndexTask.titleOverridden === true
      ? true
      : undefined;
  const merged: ZCodeTaskMeta = {
    ...taskIndexTask,
    title: sessionTitleWins ? sessionTask.title : taskIndexTask.title,
    titleOverridden,
    // session activity 是创建/活动时间与终态的实时权威；task row 只在 summary 缺失时兜底。
    createdAt: sessionTask.createdAt || taskIndexTask.createdAt,
    updatedAt: (activity?.lastActivityAt ?? sessionTask.updatedAt) || taskIndexTask.updatedAt,
    // 旧摘要没有实时活动信息时，保留任务记录里的失败状态。
    status:
      !activity && taskIndexTask.status === "error" && sessionTask.status === "completed"
        ? "error"
        : sessionTask.status ?? taskIndexTask.status,
    forkedFromTaskId: sessionTask.forkedFromTaskId ?? taskIndexTask.forkedFromTaskId,
    // pending interaction 属于当前 session 投影；summary 已到达但字段为空时必须清掉旧持久值。
    pendingInteraction: sessionTask.pendingInteraction,
  };
  return activity ? attachTaskListRowActivity(merged, activity) : merged;
}

/**
 * 以 tasks-index 行为左表做字段级 join。summary 缺失时保留原 task 引用；session-only 冷摘要
 * 不会进入持久列表，新建短窗口由既有 optimistic/live overlay 负责。
 */
export function mergeTaskIndexRowsWithSessions(params: {
  taskIndexItems: ZCodeTaskMeta[];
  sessions: ZCodeTaskMeta[];
}): ZCodeTaskMeta[] {
  const sessionByEntityKey = new Map(
    params.sessions.map((session) => [buildTaskEntityKey(session), session]),
  );
  return params.taskIndexItems.map((task) => {
    const session = sessionByEntityKey.get(buildTaskEntityKey(task));
    return session ? mergeTaskIndexRowWithSession(task, session) : task;
  });
}

/** 客户端过滤/排序/分页，产出与旧 listTaskList 同形的 { items, total }。 */
export function buildTaskListResult(params: BuildTaskListParams): BuildTaskListResult {
  const query = params.search?.trim().toLocaleLowerCase() ?? "";
  const rows = mergeTaskIndexRowsWithSessions({
    taskIndexItems: params.taskIndexItems,
    sessions: params.sessions,
  });
  const filtered = query ? rows.filter((task) => task.title.toLocaleLowerCase().includes(query)) : rows;
  filtered.sort((a, b) => compareZCodeTaskListItems(a, b, params.sortBy));
  const total = filtered.length;
  const items = params.limit === undefined ? filtered : filtered.slice(0, params.limit);
  return { items, total };
}
