import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import { toast } from "@zui/components/ui/toast.js";
import { useZCodeSessionStore } from "@zui/store/zcodeSessionStore.js";
import {
  FileDiffIcon,
  FolderTreeIcon,
  GitMergeIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  createTaskWorktree,
  fetchTaskWorktreeChanges,
  formatWorktreeMergeFeedback,
  listTaskWorktrees,
  mergeTaskWorktree,
  removeTaskWorktree,
  summarizeWorktreeChanges,
  type TaskWorktreeChanges,
  type TaskWorktreeItem,
  type WorktreeMergeFeedback,
} from "./taskWorktree.js";

function readableError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "操作失败";
}

function normalizeWorktreePath(value: string): string {
  const normalized = value.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  return normalized || "/";
}

function isCurrentWorkspacePath(
  entryPath: string,
  workspacePath: string,
): boolean {
  if (!entryPath.trim() || !workspacePath.trim()) return false;
  return (
    normalizeWorktreePath(entryPath) === normalizeWorktreePath(workspacePath)
  );
}

export function WorktreeMenu({
  workspacePath,
  workspaceIdentity,
  currentBranchName,
  taskIdOverride,
  onDone,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  currentBranchName?: string | null;
  taskIdOverride?: string | null;
  /** 新建、合回或清理成功后的刷新回调。 */
  onDone: () => void;
}) {
  const defaultBaseBranch = currentBranchName?.trim() || "main";
  const [open, setOpen] = useState(false);
  const [worktrees, setWorktrees] = useState<TaskWorktreeItem[] | null>(null);
  const [path, setPath] = useState("");
  const [branch, setBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState(defaultBaseBranch);
  const [busy, setBusy] = useState(false);
  const [selectedChangesPath, setSelectedChangesPath] = useState<string | null>(
    null,
  );
  const [changes, setChanges] = useState<TaskWorktreeChanges | null>(null);
  const [mergeFeedbackByPath, setMergeFeedbackByPath] = useState<
    Record<string, WorktreeMergeFeedback>
  >({});
  const [forceRemovePath, setForceRemovePath] = useState<string | null>(null);

  useEffect(() => {
    setBaseBranch(defaultBaseBranch);
  }, [defaultBaseBranch]);

  // Task id 在打开时读取，测试可通过 taskIdOverride 显式注入。
  const taskId =
    taskIdOverride ??
    (open
      ? useZCodeSessionStore
          .getState()
          .getWorkspaceState(workspacePath, workspaceIdentity).activeTaskId
      : null);

  const reload = useCallback(async () => {
    if (!taskId) return;
    try {
      setWorktrees(await listTaskWorktrees(taskId));
    } catch {
      setWorktrees([]);
    }
  }, [taskId]);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  const create = async () => {
    if (!path.trim() || !branch.trim() || !baseBranch.trim() || busy) return;
    if (!taskId) {
      toast("请先选择会话任务");
      return;
    }
    setBusy(true);
    try {
      await createTaskWorktree({
        taskId,
        path: path.trim(),
        branch: branch.trim(),
        baseBranch: baseBranch.trim(),
      });
      setPath("");
      setBranch("");
      await reload();
      onDone();
    } catch (error) {
      toast(readableError(error));
    } finally {
      setBusy(false);
    }
  };

  const inspectChanges = async (target: TaskWorktreeItem) => {
    if (!taskId || busy) return;
    setBusy(true);
    try {
      const next = await fetchTaskWorktreeChanges({
        taskId,
        path: target.path,
        baseBranch: baseBranch.trim() || defaultBaseBranch,
      });
      setSelectedChangesPath(target.path);
      setChanges(next);
    } catch (error) {
      toast(readableError(error));
    } finally {
      setBusy(false);
    }
  };

  const merge = async (target: TaskWorktreeItem) => {
    if (!taskId || busy) return;
    setBusy(true);
    try {
      const result = await mergeTaskWorktree({
        taskId,
        path: target.path,
        targetBranch: baseBranch.trim() || defaultBaseBranch,
      });
      const feedback = formatWorktreeMergeFeedback(result);
      setMergeFeedbackByPath((current) => ({
        ...current,
        [target.path]: feedback,
      }));
      if (feedback.status !== "blocked") {
        await reload();
        onDone();
      }
    } catch (error) {
      toast(readableError(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (target: TaskWorktreeItem, force = false) => {
    if (busy || !taskId || isCurrentWorkspacePath(target.path, workspacePath))
      return;
    setBusy(true);
    try {
      await removeTaskWorktree({ taskId, path: target.path, force });
      setForceRemovePath(null);
      if (selectedChangesPath === target.path) {
        setSelectedChangesPath(null);
        setChanges(null);
      }
      setMergeFeedbackByPath((current) => {
        const next = { ...current };
        delete next[target.path];
        return next;
      });
      await reload();
      onDone();
    } catch (error) {
      const message = readableError(error);
      if (!force) setForceRemovePath(target.path);
      toast(message);
    } finally {
      setBusy(false);
    }
  };

  const changesSummary = changes ? summarizeWorktreeChanges(changes) : null;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        className="w-full justify-start px-2 text-foreground hover:bg-menu-hover hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        <FolderTreeIcon className="size-4 text-foreground-subtle" />
        工作树
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>工作树</DialogTitle>
            <DialogDescription />
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-ui-sm text-foreground-subtle">
                基准分支
              </span>
              <Input
                aria-label="基准分支"
                placeholder="main"
                value={baseBranch}
                onChange={(event) => setBaseBranch(event.target.value)}
                className="h-8 w-44"
              />
            </div>

            <ul className="max-h-64 space-y-2 overflow-auto">
              {(worktrees ?? []).map((entry) => {
                const mergeFeedback = mergeFeedbackByPath[entry.path];
                const showingChanges =
                  selectedChangesPath === entry.path &&
                  changes &&
                  changesSummary;
                const isCurrentWorkspace = isCurrentWorkspacePath(
                  entry.path,
                  workspacePath,
                );

                return (
                  <li
                    key={entry.path}
                    data-worktree-path={entry.path}
                    className="space-y-2 rounded-md border border-border px-2.5 py-2 text-ui-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">
                          {entry.branch ?? "（detached）"}
                        </span>
                        <span className="ml-2 text-foreground-subtle">
                          {entry.path}
                        </span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`查看改动 ${entry.branch ?? entry.path}`}
                          disabled={busy}
                          onClick={() => void inspectChanges(entry)}
                          className="h-7 gap-1 px-2 text-ui-xs"
                        >
                          <FileDiffIcon className="size-3.5" />
                          差异
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`合回工作树 ${entry.branch ?? entry.path}`}
                          disabled={busy}
                          onClick={() => void merge(entry)}
                          className="h-7 gap-1 px-2 text-ui-xs"
                        >
                          <GitMergeIcon className="size-3.5" />
                          合回
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`清理工作树 ${entry.branch ?? entry.path}`}
                          disabled={busy || isCurrentWorkspace}
                          onClick={() => void remove(entry, false)}
                        >
                          <TrashIcon className="size-4" />
                        </Button>
                      </div>
                    </div>

                    {forceRemovePath === entry.path && !isCurrentWorkspace ? (
                      <div className="flex items-center justify-between gap-2 rounded bg-destructive/10 px-2 py-1 text-ui-xs text-destructive">
                        <span>存在未提交改动</span>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={busy || isCurrentWorkspace}
                          onClick={() => void remove(entry, true)}
                          className="h-6 px-2 text-[11px]"
                        >
                          强制清理
                        </Button>
                      </div>
                    ) : null}

                    {mergeFeedback ? (
                      <div
                        role={
                          mergeFeedback.status === "blocked"
                            ? "alert"
                            : "status"
                        }
                        className={
                          mergeFeedback.status === "blocked"
                            ? "space-y-1 rounded border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-ui-xs text-destructive"
                            : "rounded border border-border bg-surface px-2 py-1.5 text-ui-xs text-foreground"
                        }
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">
                          <span>{mergeFeedback.title}</span>
                          {mergeFeedback.reasonLabel ? (
                            <span>{mergeFeedback.reasonLabel}</span>
                          ) : null}
                        </div>
                        <div>{mergeFeedback.message}</div>
                        {mergeFeedback.conflictFiles.length > 0 ? (
                          <ul
                            aria-label="冲突文件列表"
                            className="space-y-0.5 font-mono"
                          >
                            {mergeFeedback.conflictFiles.map((file) => (
                              <li key={file} className="truncate">
                                {file}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ) : null}

                    {showingChanges ? (
                      <div
                        data-testid="worktree-changes-summary"
                        className="space-y-1.5 rounded border border-border bg-surface px-2 py-1.5 text-ui-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            {changesSummary.fileCount} 个文件
                          </span>
                          <div className="flex items-center gap-2 font-mono tabular-nums">
                            <span className="text-diff-added">
                              +{changesSummary.additions}
                            </span>
                            <span className="text-diff-removed">
                              -{changesSummary.deletions}
                            </span>
                            {changesSummary.dirty ? (
                              <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive">
                                未提交改动
                              </span>
                            ) : null}
                          </div>
                        </div>
                        {changes.files.length > 0 ? (
                          <ul className="max-h-32 space-y-0.5 overflow-auto font-mono">
                            {changes.files.map((file) => (
                              <li
                                key={file.path}
                                className="flex items-center justify-between gap-2"
                              >
                                <span className="min-w-0 flex-1 truncate text-foreground-subtle">
                                  {file.status} {file.path}
                                </span>
                                <span className="shrink-0 tabular-nums">
                                  <span className="text-diff-added">
                                    +{file.additions}
                                  </span>{" "}
                                  <span className="text-diff-removed">
                                    -{file.deletions}
                                  </span>
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-foreground-subtle">
                            暂无文件改动
                          </div>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
              {worktrees !== null && worktrees.length === 0 ? (
                <li className="rounded-md border px-2.5 py-1.5 text-ui-sm text-foreground-subtle">
                  暂无工作树
                </li>
              ) : null}
            </ul>

            <div className="flex items-center gap-2">
              <Input
                aria-label="工作树目录"
                placeholder="wt-feature"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                className="h-8"
              />
              <Input
                aria-label="工作树分支"
                placeholder="feature-1"
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                className="h-8"
              />
              <Button
                type="button"
                size="sm"
                disabled={
                  busy || !path.trim() || !branch.trim() || !baseBranch.trim()
                }
                onClick={() => void create()}
              >
                <PlusIcon className="size-4" />
                新建
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
