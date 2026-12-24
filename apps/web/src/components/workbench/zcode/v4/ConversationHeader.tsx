import {
  TID_V4_PANE_WORKSPACE_BADGE,
  TID_V4_SESSION_TITLE,
  TID_V4_SPLIT_CLOSE,
} from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { runUserAction } from "@zui/lib/userActionTelemetry.js";
import { XIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

/** 跨 workspace pane 的归属徽标（未来跨 workspace session 的多路径徽标在此扩展）。 */
export interface PaneWorkspaceBadge {
  /** 展示名（workspacePath basename）。 */
  label: string;
  /** 完整路径（tooltip）。 */
  workspacePath: string;
  /** 远程 workspace（SSH/WSL/Docker）标识。 */
  remote: boolean;
}

interface ConversationHeaderProps {
  /** meta.title；仅作为测试/可观测投影，不渲染占位 header。 */
  title: string;
  /** 向右拆分新 draft 窗格（叶子数达上限时宿主不下发）。 */
  onSplitRight?: () => void;
  /** 向下拆分新 draft 窗格。 */
  onSplitDown?: () => void;
  /** 关闭本窗格（仅非 primary pane 下发；关 pane ≠ 停 session）。 */
  onClosePane?: () => void;
  /** 跨 workspace pane 的归属徽标（pane workspace ≠ shell 当前 workspace 时下发）。 */
  workspaceBadge?: PaneWorkspaceBadge;
  /** 会话顶部工具区扩展操作（如会话分支树）。 */
  branchControl?: ReactNode;
}

/**
 * pane 顶部轻工具栏：占据独立行高而非悬浮遮挡正文/代码块，
 * 左侧承接分支树与跨工作区徽标，右侧承接搜索/导出或关闭分屏入口。
 * 保留 title data 节点，供 E2E 读取投影。
 */
function ConversationHeaderImpl({
  title,
  onClosePane,
  workspaceBadge,
  branchControl,
}: ConversationHeaderProps) {
  const { intl } = useZCodeIntl();
  const hasActions =
    Boolean(workspaceBadge) || Boolean(onClosePane) || Boolean(branchControl);

  return (
    <>
      <span
        data-testid={TID_V4_SESSION_TITLE}
        data-title={title}
        className="sr-only"
      />
      {hasActions ? (
        <div
          data-v4-pane-actions="toolbar"
          className="relative z-20 flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-background/90 px-3"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {workspaceBadge ? (
              <span
                data-testid={TID_V4_PANE_WORKSPACE_BADGE}
                data-remote={workspaceBadge.remote ? "true" : "false"}
                title={workspaceBadge.workspacePath}
                className="flex h-6 max-w-[10rem] shrink items-center gap-1 rounded-md border border-border/70 bg-surface px-2 font-mono text-ui-xs text-foreground-subtle"
              >
                <span className="truncate">{workspaceBadge.label}</span>
                {workspaceBadge.remote ? (
                  <span className="shrink-0">
                    {intl.formatMessage({ id: "v4Pane.remote" })}
                  </span>
                ) : null}
              </span>
            ) : null}
            {branchControl}
          </div>
          {onClosePane ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-testid={TID_V4_SPLIT_CLOSE}
              onClick={() =>
                runUserAction({
                  input: {
                    featureId: "task.layout",
                    action: "close_pane",
                    trigger: "button",
                  },
                  operation: onClosePane,
                  completed: { resultSource: "local_commit" },
                  failureStage: "pane_close",
                })
              }
              title={intl.formatMessage({ id: "v4Pane.closePaneTitle" })}
              aria-label={intl.formatMessage({ id: "v4Pane.closePane" })}
              className="shrink-0 text-foreground-subtle hover:bg-hover hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export const ConversationHeader = memo(ConversationHeaderImpl);
