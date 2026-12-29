import { TID_V4_TASK_OPEN_IN_SPLIT } from "@zcode/shared";
import {
  Archive,
  Columns2,
  Copy,
  FileText,
  FolderOpen,
  Hash,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  ScrollText,
} from "lucide-react";

interface TaskActionMenuItemProps {
  children: React.ReactNode;
  "data-testid"?: string;
  disabled?: boolean;
  onSelect?: () => void;
  title?: string | undefined;
}

interface TaskActionMenuSeparatorProps {
  key?: string;
}

const MENU_ICON_CLASS = "size-3.5 shrink-0 text-foreground-subtle";

export function TaskActionMenuContent({
  intl,
  isPinned,
  fileManagerLabel,
  taskSessionFile,
  activeSessionId,
  taskNativeSessionLogFile,
  disableTaskActions = false,
  disableTaskTargetActions = false,
  disablePinTaskAction = false,
  disabledReason,
  hideMobileUnsupportedActions = false,
  Item,
  Separator,
  onTogglePinTask,
  onStartRenameTask,
  onArchiveTask,
  onMarkTaskAsUnread,
  onOpenInSplitPane,
  openInSplitPaneDisabled = false,
  onOpenTaskFeedback: _onOpenTaskFeedback,
  onOpenTaskPathInFileManager,
  onCopyWorkspacePath,
  onCopyTaskPath,
  onCopyTaskLogPath,
  onCopySessionId,
  onViewModelTrajectory: _onViewModelTrajectory,
}: {
  intl: {
    formatMessage: (
      desc: { id: string },
      values?: Record<string, string>,
    ) => string;
  };
  isPinned: boolean;
  fileManagerLabel: string;
  taskSessionFile: {
    loading: boolean;
    path: string | null;
    exists: boolean;
  };
  activeSessionId?: string | null | undefined;
  taskNativeSessionLogFile: {
    loading: boolean;
    path: string | null;
    exists: boolean;
  };
  disableTaskActions?: boolean;
  disableTaskTargetActions?: boolean;
  disablePinTaskAction?: boolean;
  disabledReason?: string | undefined;
  hideMobileUnsupportedActions?: boolean;
  Item: React.ComponentType<TaskActionMenuItemProps>;
  Separator: React.ComponentType<TaskActionMenuSeparatorProps>;
  onTogglePinTask: () => void;
  onStartRenameTask: () => void;
  onArchiveTask: () => void;
  onMarkTaskAsUnread: () => void;
  onOpenInSplitPane?: (() => void) | undefined;
  openInSplitPaneDisabled?: boolean;
  onOpenTaskFeedback: () => void;
  onOpenTaskPathInFileManager: () => void;
  onCopyWorkspacePath: () => void;
  onCopyTaskPath: () => void;
  onCopyTaskLogPath: () => void;
  onCopySessionId?: (() => void) | undefined;
  onViewModelTrajectory?: (() => void) | undefined;
}) {
  const taskTargetActionsDisabled =
    disableTaskActions || disableTaskTargetActions;

  return (
    <>
      <Item
        disabled={taskTargetActionsDisabled || disablePinTaskAction}
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={() => {
          onTogglePinTask();
        }}
      >
        {isPinned ? (
          <PinOff className={MENU_ICON_CLASS} aria-hidden="true" />
        ) : (
          <Pin className={MENU_ICON_CLASS} aria-hidden="true" />
        )}
        <span>
          {intl.formatMessage({
            id: isPinned ? "taskList.unpin" : "taskList.pin",
          })}
        </span>
      </Item>
      <Item
        disabled={taskTargetActionsDisabled}
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={() => {
          onStartRenameTask();
        }}
      >
        <Pencil className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "taskList.rename" })}</span>
      </Item>
      <Item
        disabled={taskTargetActionsDisabled}
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={() => {
          onArchiveTask();
        }}
      >
        <Archive className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "taskList.archive" })}</span>
      </Item>
      <Item
        disabled={taskTargetActionsDisabled}
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={() => {
          onMarkTaskAsUnread();
        }}
      >
        <MailOpen className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "taskList.markAsUnread" })}</span>
      </Item>
      {onOpenInSplitPane ? (
        <Item
          data-testid={TID_V4_TASK_OPEN_IN_SPLIT}
          disabled={openInSplitPaneDisabled}
          onSelect={onOpenInSplitPane}
        >
          <Columns2 className={MENU_ICON_CLASS} aria-hidden="true" />
          <span>{intl.formatMessage({ id: "taskList.openInSplitPane" })}</span>
        </Item>
      ) : null}
      <Separator />
      {!hideMobileUnsupportedActions ? (
        <Item
          disabled={taskTargetActionsDisabled || taskSessionFile.loading}
          title={taskTargetActionsDisabled ? disabledReason : undefined}
          onSelect={() => {
            onOpenTaskPathInFileManager();
          }}
        >
          <FolderOpen className={MENU_ICON_CLASS} aria-hidden="true" />
          <span>{fileManagerLabel}</span>
        </Item>
      ) : null}
      <Item
        disabled={disableTaskActions}
        title={disableTaskActions ? disabledReason : undefined}
        onSelect={onCopyWorkspacePath}
      >
        <Copy className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "appHeader.copyPath" })}</span>
      </Item>
      <Item
        disabled={
          taskTargetActionsDisabled ||
          taskSessionFile.loading ||
          !taskSessionFile.path
        }
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={onCopyTaskPath}
      >
        <FileText className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "appHeader.copyTaskPath" })}</span>
      </Item>
      <Item
        disabled={
          taskTargetActionsDisabled ||
          taskNativeSessionLogFile.loading ||
          !taskNativeSessionLogFile.path
        }
        title={taskTargetActionsDisabled ? disabledReason : undefined}
        onSelect={onCopyTaskLogPath}
      >
        <ScrollText className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{intl.formatMessage({ id: "appHeader.copyLogPath" })}</span>
      </Item>
      {activeSessionId && onCopySessionId ? (
        <Item
          disabled={taskTargetActionsDisabled}
          title={taskTargetActionsDisabled ? disabledReason : undefined}
          onSelect={onCopySessionId}
        >
          <Hash className={MENU_ICON_CLASS} aria-hidden="true" />
          <span>{intl.formatMessage({ id: "appHeader.copySessionId" })}</span>
        </Item>
      ) : null}
    </>
  );
}
