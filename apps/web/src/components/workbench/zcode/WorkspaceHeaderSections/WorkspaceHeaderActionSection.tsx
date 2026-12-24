import { ControlHintTooltip } from "@zui/ControlHintTooltip.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import { DesktopWindowControls } from "@zui/DesktopWindowControls.js";
import { SessionBranchTreePopover } from "@zui/host/SessionBranchTreePopover.js";
import { SessionQueryControls } from "@zui/host/SessionQueryControls.js";
import { notifySessionBranchSwitched } from "@zui/host/sessionBranchTree.js";
import { WorkspaceEditorButtonGroup } from "@zui/WorkspaceEditorButtonGroup.js";
import type { WorkspaceHeaderActionSectionProps } from "@zui/WorkspaceHeaderSections/shared.js";
import { WorkspaceSidePaneToggleButton } from "@zui/WorkspaceSidePaneToggleButton.js";
import { WorkspaceTerminalToggleButton } from "@zui/WorkspaceTerminalToggleButton.js";
import { PanelLeftClose } from "lucide-react";

export type { WorkspaceHeaderActionSectionProps } from "@zui/WorkspaceHeaderSections/shared.js";

export function WorkspaceHeaderActionSection({
  variant = "task",
  activeTaskId,
  readOnlyReason,
  workspaceAbsPath,
  workspaceIdentity,
  remoteTarget,
  gitSummary,
  onRefreshGit,
  isTerminalOpen,
  isSidePaneOpen,
  onToggleTerminal,
  onToggleSidePane,
  toggleSidePaneShortcutLabel,
  onCollapseConversationPane,
  onSelectedEditorChange,
  simplifyForNarrowRemote = false,
  showWindowControls = false,
  useWindowsCaptionSpacing = false,
}: WorkspaceHeaderActionSectionProps) {
  const activeGitBranchName = gitSummary?.isRepository
    ? gitSummary.branchName
    : null;

  return (
    <div
      className={cn(
        "flex shrink-0 items-center [app-region:no-drag]",
        // Windows header 内容区有 p-2，普通工具栏按钮 hover 只覆盖 32px 高度。
        // 标题栏按钮需要抵消这层垂直内边距，和原生窗控/右侧菜单保持同一个 48px hover 面。
        useWindowsCaptionSpacing ? "-my-2 h-12 gap-0" : "gap-1",
      )}
    >
      {variant === "task" ? (
        <WorkspaceEditorButtonGroup
          disabledReason={readOnlyReason}
          workspaceAbsPath={workspaceAbsPath}
          workspaceIdentity={workspaceIdentity}
          remoteTarget={remoteTarget}
          onSelectedEditorChange={onSelectedEditorChange}
        />
      ) : null}
      {variant === "task" && activeTaskId && !simplifyForNarrowRemote ? (
        <>
          <SessionBranchTreePopover
            threadId={activeTaskId}
            gitBranchName={activeGitBranchName}
            align="end"
            {...(useWindowsCaptionSpacing ? { className: "mr-1" } : {})}
            onBranchSwitched={() => {
              notifySessionBranchSwitched(activeTaskId);
              onRefreshGit?.();
            }}
          />
          <SessionQueryControls
            sessionId={activeTaskId}
            useWindowsCaptionSpacing={useWindowsCaptionSpacing}
          />
        </>
      ) : null}
      {!simplifyForNarrowRemote ? (
        /* 远程控制移动端头部空间过窄，终端入口在这里会和核心操作争抢宽度。*/
        <WorkspaceTerminalToggleButton
          isTerminalOpen={isTerminalOpen}
          onToggleTerminal={onToggleTerminal}
          disabledReason={readOnlyReason}
          useWindowsCaptionSpacing={useWindowsCaptionSpacing}
        />
      ) : null}
      {/* 远程控制移动端只保留图标，避免 diff 数字把按钮撑宽导致标题拥挤。 */}
      {isSidePaneOpen && onCollapseConversationPane ? (
        <ControlHintTooltip title="收起对话（纯画布）" side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-testid="collapse-agent-pane"
            aria-label="收起对话，进入纯画布模式"
            className="text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]"
            onClick={onCollapseConversationPane}
          >
            <PanelLeftClose className="size-4" />
          </Button>
        </ControlHintTooltip>
      ) : null}
      {!isSidePaneOpen ? (
        <WorkspaceSidePaneToggleButton
          isSidePaneOpen={isSidePaneOpen}
          onToggleSidePane={onToggleSidePane}
          shortcutLabel={toggleSidePaneShortcutLabel}
          useWindowsCaptionSpacing={useWindowsCaptionSpacing}
        />
      ) : null}
      {showWindowControls && !isSidePaneOpen ? <DesktopWindowControls /> : null}
    </div>
  );
}
