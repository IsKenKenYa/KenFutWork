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
  onBranchSwitched?: (tree: SessionBranchTree) => void;
  className?: string;
}

/**
 * 会话分支树弹窗（KenFutWork 宿主件）：
 * 展示分叉层级、消息计数、活跃徽标，支持行内重命名与一键切换活跃分支。
 */
export function SessionBranchTreePopover({
  threadId,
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

  const rows = useMemo(() => buildBranchTreeRows(tree), [tree]);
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

  const triggerText = activeRow ? activeRow.displayName : "分支树";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="session-branch-tree-trigger"
          aria-label="会话分支树"
          className={cn(
            "h-6 gap-1.5 rounded-md border-border/70 bg-background px-2 text-ui-xs font-normal text-foreground-subtle shadow-none hover:bg-hover hover:text-foreground",
            className,
          )}
        >
          <GitBranchIcon className="size-3.5 text-foreground-subtle" />
          <span className="max-w-28 truncate">{triggerText}</span>
          {rows.length > 1 ? (
            <span className="rounded bg-surface px-1 font-mono text-foreground-subtle tabular-nums">
              {rows.length}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        className="w-80 bg-menu p-2 text-foreground"
      >
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-ui-xs font-medium text-foreground-subtle">
            会话分支树
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="刷新分支"
            disabled={loading}
            onClick={() => void loadTree()}
            className="size-6"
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
            className="mb-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1 text-ui-xs text-destructive"
          >
            {errorMessage}
          </div>
        ) : null}

        {rows.length === 0 ? (
          <div className="px-2 py-3 text-center text-ui-xs text-foreground-subtle">
            {loading ? "读取中…" : "暂无分支"}
          </div>
        ) : (
          <ul
            aria-label="分支列表"
            className="max-h-72 space-y-1 overflow-y-auto pr-0.5"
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
                    "rounded-md border px-2 py-1.5 text-ui-xs transition-colors",
                    branch.active
                      ? "border-primary/40 bg-selected/60"
                      : "border-transparent hover:bg-menu-hover",
                  )}
                  style={{ marginLeft: `${indentPx}px` }}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1">
                      <Input
                        aria-label={`编辑分支名称 ${displayName}`}
                        value={draftLabel}
                        placeholder="分支名称"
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
                        className="h-7 flex-1 text-ui-xs"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="保存分支名称"
                        disabled={isBusy}
                        onClick={() => void commitRename(branch.branchId)}
                        className="size-6"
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
                        className="size-6"
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {depth > 0 ? (
                          <CornerDownRightIcon className="size-3.5 shrink-0 text-foreground-subtlest" />
                        ) : (
                          <GitBranchIcon className="size-3.5 shrink-0 text-foreground-subtle" />
                        )}
                        <span className="truncate font-medium text-foreground">
                          {displayName}
                        </span>
                        {branch.forkEventSeq !== null ? (
                          <span className="shrink-0 font-mono text-foreground-subtlest">
                            #{branch.forkEventSeq}
                          </span>
                        ) : null}
                        <span className="shrink-0 text-foreground-subtle tabular-nums">
                          {branch.messageCount} 条消息
                        </span>
                        {branch.active ? (
                          <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            当前
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`重命名分支 ${displayName}`}
                          disabled={Boolean(busyBranchId)}
                          onClick={() => {
                            setEditingBranchId(branch.branchId);
                            setDraftLabel(branch.label ?? "");
                          }}
                          className="size-6"
                        >
                          <PencilIcon className="size-3" />
                        </Button>
                        {!branch.active ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`切换分支 ${displayName}`}
                            disabled={Boolean(busyBranchId)}
                            onClick={() => void handleActivate(branch.branchId)}
                            className="h-6 px-2 text-[11px]"
                          >
                            {isBusy ? "切换中…" : "切换"}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
