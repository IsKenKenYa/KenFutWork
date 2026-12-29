// 项目侧栏只读取普通任务。置顶和归档视图由各自的列表控制器读取。
import type { IZCodeTaskService } from "@zcode/services";
import type { ZCodeTaskMeta } from "@zcode/shared";
import { buildTaskEntityKey } from "@zui/lib/taskQueryCache.js";

interface TaskListMembershipScope {
  workspacePath: string;
  workspaceIdentity?: string;
}

type TaskListMembershipService = Pick<IZCodeTaskService, "listTasks">;

export interface TaskListMembershipRefreshHoldState {
  armed: boolean;
  enteredCallCount: number;
  released: boolean;
}

interface ActiveTaskListMembershipRefreshHold {
  released: Promise<void>;
  release: () => void;
}

let activeTaskListMembershipRefreshHold: ActiveTaskListMembershipRefreshHold | null = null;
let taskListMembershipRefreshHoldState: TaskListMembershipRefreshHoldState = {
  armed: false,
  enteredCallCount: 0,
  released: true,
};

/**
 * E2E-only：暂停已经读取完成、但尚未返回给 renderer join 的 membership 快照。
 * TSL18 必须确定性制造“旧 running 快照在 Stop 终态之后返回”的窗口；
 * 真实 SQLite 太快，不能用 sleep 碰运气。入口只由受保护的 window.__testActions 暴露。
 */
export function armTaskListMembershipRefreshHoldForE2E(): void {
  if (activeTaskListMembershipRefreshHold) {
    throw new Error("task list membership refresh hold 已经启动");
  }
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  activeTaskListMembershipRefreshHold = { released, release };
  taskListMembershipRefreshHoldState = {
    armed: true,
    enteredCallCount: 0,
    released: false,
  };
  clearTaskListMembershipCache();
}

export function releaseTaskListMembershipRefreshHoldForE2E(): void {
  const hold = activeTaskListMembershipRefreshHold;
  if (!hold) {
    return;
  }
  activeTaskListMembershipRefreshHold = null;
  taskListMembershipRefreshHoldState = {
    ...taskListMembershipRefreshHoldState,
    armed: false,
    released: true,
  };
  hold.release();
}

export function getTaskListMembershipRefreshHoldStateForE2E(): TaskListMembershipRefreshHoldState {
  return { ...taskListMembershipRefreshHoldState };
}

async function holdTaskListMembershipRefreshResultForE2E(): Promise<void> {
  const hold = activeTaskListMembershipRefreshHold;
  if (!hold) {
    return;
  }
  taskListMembershipRefreshHoldState = {
    ...taskListMembershipRefreshHoldState,
    enteredCallCount: taskListMembershipRefreshHoldState.enteredCallCount + 1,
  };
  await hold.released;
}

async function fetchWorkspaceTaskRows(
  service: TaskListMembershipService,
  scopes: TaskListMembershipScope[],
): Promise<ZCodeTaskMeta[]> {
  const lists = await Promise.all(scopes.map((scope) => service.listTasks(scope)));
  await holdTaskListMembershipRefreshResultForE2E();
  const itemByEntityKey = new Map<string, ZCodeTaskMeta>();
  for (const task of lists.flat()) {
    itemByEntityKey.set(buildTaskEntityKey(task), task);
  }
  return [...itemByEntityKey.values()];
}

// 内容更新复用已有列表，任务归属或服务连接变动后重新读取。
const membershipPromiseByCacheKey = new Map<string, Promise<ZCodeTaskMeta[]>>();
const MEMBERSHIP_CACHE_MAX_KEYS = 8;
// service 实例身份进 key：不同 endpoint service（含测试 mock、重连后的新 proxy）不得共享缓存。
const membershipServiceIds = new WeakMap<TaskListMembershipService, number>();
let nextMembershipServiceId = 1;

function membershipServiceIdOf(service: TaskListMembershipService): number {
  let id = membershipServiceIds.get(service);
  if (id === undefined) {
    id = nextMembershipServiceId++;
    membershipServiceIds.set(service, id);
  }
  return id;
}

export function fetchWorkspaceTaskRowsCached(params: {
  cacheKey: string;
  service: TaskListMembershipService;
  scopes: TaskListMembershipScope[];
}): Promise<ZCodeTaskMeta[]> {
  const fullCacheKey = `${params.cacheKey}::svc=${membershipServiceIdOf(params.service)}`;
  const cached = membershipPromiseByCacheKey.get(fullCacheKey);
  if (cached) {
    return cached;
  }
  const promise = fetchWorkspaceTaskRows(params.service, params.scopes);
  membershipPromiseByCacheKey.set(fullCacheKey, promise);
  promise.catch(() => {
    if (membershipPromiseByCacheKey.get(fullCacheKey) === promise) {
      membershipPromiseByCacheKey.delete(fullCacheKey);
    }
  });
  while (membershipPromiseByCacheKey.size > MEMBERSHIP_CACHE_MAX_KEYS) {
    const oldestKey = membershipPromiseByCacheKey.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    membershipPromiseByCacheKey.delete(oldestKey);
  }
  return promise;
}

/** 测试/异常恢复用：清空 membership 缓存。 */
function clearTaskListMembershipCache(): void {
  membershipPromiseByCacheKey.clear();
}
