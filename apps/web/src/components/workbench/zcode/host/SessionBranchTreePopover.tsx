import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@zui/components/ui/popover.js";
import { toast } from "@zui/components/ui/toast.js";
import {
  CheckIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  GitBranchIcon,
  LoaderIcon,
  PencilIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  activateSessionBranch,
  buildBranchTreeRows,
  fetchSessionBranchTree,
  renameSessionBranch,
  type SessionBranchTree,
} from "./sessionBranchTree";

function readableError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "操作失败";
}

interface SessionBranchTreePopoverProps {
  threadId: string;
  /** 当前工作区 Git 分支名；用于同步默认根分支展示名（无仓库或游离态回退为 main）。 */
  gitBranchName?: string | null;
  align?: "start" | "center" | "end";
  onBranchSwitched?: (tree: SessionBranchTree) => void;
  className?: string;
}

/**
 * 对话分支切换弹窗（KenFutWork 宿主件）：
 * 默认根分支与当前工作区 Git 分支名（默认 main）保持同步，支持分叉层级展示、行内重命名与一键切换。
 */
export function SessionBranchTreePopover({
  threadId,
  gitBranchName,
  align = "end",
  onBranchSwitched,
  className,
}: SessionBranchTreePopoverProps) {
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<SessionBranchTree | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyBranchId, setBusyBranchId] = useState<string | null>(null);
  const [editingBranchId, setEditingBranchId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const loadSeqRef = useRef(0);

  const syncedGitBranch = gitBranchName?.trim() || null;

  const loadTree = useCallback(async () => {
    if (!threadId.trim()) return;
    const seq = ++requestSeqRef.current;
    const loadSeq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMessage(null);
    try {
      const next = await fetchSessionBranchTree(threadId);
      if (seq !== requestSeqRef.current) return;
      setTree(next);
    } catch (error) {
      if (seq !== requestSeqRef.current) return;
      setErrorMessage(readableError(error));
    } finally {
      if (loadSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [threadId]);

  useEffect(() => {
    requestSeqRef.current += 1;
    loadSeqRef.current += 1;
    setLoading(false);
    setTree(null);
    setEditingBranchId(null);
    setDraftLabel("");
    setErrorMessage(null);
    void loadTree();
  }, [loadTree]);

  useEffect(() => {
    if (open) void loadTree();
  }, [loadTree, open]);

  const rows = useMemo(
    () => buildBranchTreeRows(tree, syncedGitBranch),
    [syncedGitBranch, tree],
  );
  const activeRow = useMemo(
    () => rows.find((row) => row.branch.active) ?? rows[0] ?? null,
    [rows],
  );

  const commitRename = useCallback(
    async (branchId: string) => {
      if (busyBranchId) return;
      const seq = ++requestSeqRef.current;
      setBusyBranchId(branchId);
      setErrorMessage(null);
      try {
        const updated = await renameSessionBranch(
          threadId,
          branchId,
          draftLabel.trim(),
        );
        if (seq !== requestSeqRef.current) return;
        setTree((current) =>
          current
            ? {
                ...current,
                branches: current.branches.map((item) =>
                  item.branchId === branchId ? updated : item,
                ),
              }
            : current,
        );
        setEditingBranchId(null);
        setDraftLabel("");
      } catch (error) {
        if (seq !== requestSeqRef.current) return;
        const message = readableError(error);
        setErrorMessage(message);
        toast(message);
      } finally {
        setBusyBranchId(null);
      }
    },
    [busyBranchId, draftLabel, threadId],
  );

  const handleActivate = useCallback(
    async (branchId: string) => {
      if (busyBranchId) return;
      const seq = ++requestSeqRef.current;
      setBusyBranchId(branchId);
      setErrorMessage(null);
      try {
        const nextTree = await activateSessionBranch(threadId, branchId);
        if (seq !== requestSeqRef.current) return;
        setTree(nextTree);
        onBranchSwitched?.(nextTree);
      } catch (error) {
        if (seq !== requestSeqRef.current) return;
        const message = readableError(error);
        setErrorMessage(message);
        toast(message);
      } finally {
        setBusyBranchId(null);
      }
    },
    [busyBranchId, onBranchSwitched, threadId],
  );

  if (!threadId.trim() || (rows.length === 0 && !loading && !open)) {
    return null;
  }

  const triggerText = activeRow
    ? activeRow.displayName
    : (syncedGitBranch ?? "main");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="session-branch-tree-trigger"
          aria-label="对话分支"
          title={
            syncedGitBranch
              ? `对话分支 · 同步 Git 分支 ${syncedGitBranch}`
              : "对话分支"
          }
          className={cn(
            "h-7 gap-1.5 rounded-lg border border-border/60 bg-background/80 px-2 text-ui-sm font-normal text-foreground shadow-none hover:border-border hover:bg-hover [app-region:no-drag]",
            open && "border-border bg-selected/70",
            className,
          )}
        >
          <GitBranchIcon
            className="size-3.5 shrink-0 text-foreground-subtle"
            aria-hidden="true"
          />
          <span className="max-w-28 truncate font-mono text-xs font-medium text-foreground">
            {triggerText}
          </span>
          {rows.length > 1 ? (
            <span className="rounded-full bg-surface px-1.5 py-0.5 font-mono text-[10px] leading-none text-foreground-subtle tabular-nums">
              {rows.length}
            </span>
          ) : null}
          <ChevronDownIcon
            className="size-3 shrink-0 text-foreground-subtlest"
            aria-hidden="true"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side="bottom"
        sideOffset={6}
        className="w-72 overflow-hidden rounded-xl border border-border/80 bg-popover p-0 text-popover-foreground shadow-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-xs font-medium text-foreground">
              对话分支
            </span>
            {syncedGitBranch ? (
              <span
                className="max-w-32 truncate rounded-md bg-surface px-1.5 py-0.5 font-mono text-[10px] text-foreground-subtle"
                title={`已与当前 Git 分支 ${syncedGitBranch} 同步`}
              >
                Git · {syncedGitBranch}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="刷新分支"
            title="刷新分支"
            disabled={loading}
            onClick={() => void loadTree()}
            className="size-6 rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
          >
            {loading ? (
              <LoaderIcon className="size-3.5 animate-spin" />
            ) : (
              <RefreshCwIcon className="size-3.5" />
            )}
          </Button>
        </div>

        {errorMessage ? (
          <div
            role="alert"
            className="mx-2 mt-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
          >
            {errorMessage}
          </div>
        ) : null}

        {rows.length === 0 ? (
          <div className="px-3 py-5 text-center text-xs text-foreground-subtle">
            {loading ? "读取中…" : "暂无分支"}
          </div>
        ) : (
          <ul
            aria-label="分支列表"
            className="max-h-72 space-y-0.5 overflow-y-auto p-1.5"
          >
            {rows.map(({ branch, depth, displayName }) => {
              const isEditing = editingBranchId === branch.branchId;
              const isBusy = busyBranchId === branch.branchId;
              const indentPx = Math.min(depth, 5) * 14;

              return (
                <li
                  key={branch.branchId}
                  data-branch-id={branch.branchId}
                  data-branch-active={branch.active ? "true" : "false"}
                  className={cn(
                    "group rounded-lg px-2 py-1.5 transition-colors",
                    branch.active
                      ? "bg-selected/75 text-foreground"
                      : "hover:bg-hover/70",
                  )}
                  style={{ marginLeft: `${indentPx}px` }}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1">
                      <Input
                        aria-label={`编辑分支名称 ${displayName}`}
                        value={draftLabel}
                        placeholder={syncedGitBranch ?? "main"}
                        maxLength={80}
                        onChange={(event) => setDraftLabel(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void commitRename(branch.branchId);
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            setEditingBranchId(null);
                            setDraftLabel("");
                          }
                        }}
                        className="h-7 flex-1 rounded-md border-border/80 bg-background font-mono text-xs"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="保存分支名称"
                        disabled={isBusy}
                        onClick={() => void commitRename(branch.branchId)}
                        className="size-6 rounded-md text-foreground hover:bg-hover"
                      >
                        <CheckIcon className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="取消重命名"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingBranchId(null);
                          setDraftLabel("");
                        }}
                        className="size-6 rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-foreground-subtle">
                          {depth > 0 ? (
                            <CornerDownRightIcon className="size-3.5 text-foreground-subtlest" />
                          ) : (
                            <GitBranchIcon
                              className={cn(
                                "size-3.5",
                                branch.active
                                  ? "text-foreground"
                                  : "text-foreground-subtle",
                              )}
                            />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-mono text-xs font-medium text-foreground">
                              {displayName}
                            </span>
                            {branch.forkEventSeq !== null ? (
                              <span className="shrink-0 rounded bg-surface px-1 py-0.5 font-mono text-[10px] leading-none text-foreground-subtlest">
                                #{branch.forkEventSeq}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-tight text-foreground-subtle tabular-nums">
                            {branch.messageCount} 条消息
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`重命名分支 ${displayName}`}
                          title="重命名分支"
                          disabled={Boolean(busyBranchId)}
                          onClick={() => {
                            setEditingBranchId(branch.branchId);
                            setDraftLabel(branch.label ?? "");
                          }}
                          className="size-6 rounded-md text-foreground-subtlest opacity-70 transition-opacity hover:bg-hover hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <PencilIcon className="size-3" />
                        </Button>
                        {branch.active ? (
                          <span
                            className="inline-flex size-6 items-center justify-center text-foreground"
                            title="当前分支"
                          >
                            <CheckIcon
                              className="size-3.5"
                              aria-hidden="true"
                            />
                            <span className="sr-only">当前分支</span>
                          </span>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`切换分支 ${displayName}`}
                            disabled={Boolean(busyBranchId)}
                            onClick={() => void handleActivate(branch.branchId)}
                            className="h-6 rounded-md border-border/70 bg-background px-2 text-[11px] font-medium text-foreground shadow-none hover:bg-hover"
                          >
                            {isBusy ? "切换中…" : "切换"}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {rows.length === 1 && !errorMessage ? (
          <div className="border-t border-border/50 bg-surface/40 px-3 py-1.5 text-[11px] text-foreground-subtlest">
            编辑或重发历史消息时将自动分叉新分支
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
