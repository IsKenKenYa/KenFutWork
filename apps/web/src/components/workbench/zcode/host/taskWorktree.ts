import { surfaceJson } from "./surfaceApi.js";

export interface TaskWorktreeItem {
  path: string;
  head: string;
  branch: string | null;
}

export interface TaskWorktreeChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface TaskWorktreeChanges {
  baseBranch: string;
  branch: string;
  files: TaskWorktreeChangedFile[];
  additions: number;
  deletions: number;
  dirty: boolean;
  truncated: boolean;
}

export type TaskWorktreeMergeResult =
  | {
      status: "merged";
      strategy: "fast_forward" | "three_way";
      head: string;
    }
  | {
      status: "up_to_date";
      strategy: null;
      head: string;
    }
  | {
      status: "blocked";
      strategy: null;
      reason:
        | "dirty_worktree"
        | "dirty_target"
        | "not_on_target_branch"
        | "merge_in_progress"
        | "conflict";
      conflictFiles: string[];
      head: string | null;
      message: string;
    };

export interface WorktreeMergeFeedback {
  status: "merged" | "up_to_date" | "blocked";
  title: string;
  reasonLabel: string | null;
  message: string;
  conflictFiles: string[];
}

const BLOCKED_REASON_LABELS: Record<
  Extract<TaskWorktreeMergeResult, { status: "blocked" }>["reason"],
  string
> = {
  dirty_worktree: "工作树有未提交改动",
  dirty_target: "目标分支有未提交改动",
  not_on_target_branch: "主目录未检出目标分支",
  merge_in_progress: "存在未完成的合并",
  conflict: "存在文件冲突",
};

export function formatWorktreeMergeFeedback(
  merge: TaskWorktreeMergeResult,
): WorktreeMergeFeedback {
  if (merge.status === "merged") {
    return {
      status: "merged",
      title: merge.strategy === "fast_forward" ? "已快进合回" : "已三方合回",
      reasonLabel: null,
      message: `合回提交 ${merge.head.slice(0, 8)}`,
      conflictFiles: [],
    };
  }
  if (merge.status === "up_to_date") {
    return {
      status: "up_to_date",
      title: "目标分支已是最新",
      reasonLabel: null,
      message: `当前提交 ${merge.head.slice(0, 8)}`,
      conflictFiles: [],
    };
  }
  return {
    status: "blocked",
    title: "合回被阻止",
    reasonLabel: BLOCKED_REASON_LABELS[merge.reason],
    message: merge.message,
    conflictFiles: merge.conflictFiles,
  };
}

export function summarizeWorktreeChanges(changes: TaskWorktreeChanges): {
  fileCount: number;
  additions: number;
  deletions: number;
  dirty: boolean;
  truncated: boolean;
} {
  return {
    fileCount: changes.files.length,
    additions: changes.additions,
    deletions: changes.deletions,
    dirty: changes.dirty,
    truncated: changes.truncated,
  };
}

export async function listTaskWorktrees(
  taskId: string,
): Promise<TaskWorktreeItem[]> {
  const payload = await surfaceJson<{ worktrees: TaskWorktreeItem[] }>(
    `/api/code/git/worktrees?taskId=${encodeURIComponent(taskId)}`,
  );
  return payload.worktrees;
}

export async function createTaskWorktree(input: {
  taskId: string;
  path: string;
  branch: string;
  baseBranch: string;
}): Promise<TaskWorktreeItem> {
  const payload = await surfaceJson<{ worktree: TaskWorktreeItem }>(
    "/api/code/git/worktrees/task",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return payload.worktree;
}

export async function fetchTaskWorktreeChanges(input: {
  taskId: string;
  path: string;
  baseBranch: string;
}): Promise<TaskWorktreeChanges> {
  const params = new URLSearchParams({
    taskId: input.taskId,
    path: input.path,
    baseBranch: input.baseBranch,
  });
  const payload = await surfaceJson<{ changes: TaskWorktreeChanges }>(
    `/api/code/git/worktrees/task/changes?${params.toString()}`,
  );
  return payload.changes;
}

export async function mergeTaskWorktree(input: {
  taskId: string;
  path: string;
  targetBranch: string;
}): Promise<TaskWorktreeMergeResult> {
  const payload = await surfaceJson<{ merge: TaskWorktreeMergeResult }>(
    "/api/code/git/worktrees/task/merge",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  return payload.merge;
}

export async function removeTaskWorktree(input: {
  taskId: string;
  path: string;
  force?: boolean;
}): Promise<{ removed: true }> {
  return surfaceJson<{ removed: true }>("/api/code/git/worktrees/task/remove", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      taskId: input.taskId,
      path: input.path,
      force: input.force ?? false,
    }),
  });
}
