import type {
  GroupChatSummary,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import { ControlHintTooltip } from "@zui/ControlHintTooltip.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@zui/components/ui/collapsible.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@zui/components/ui/context-menu.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { toast } from "@zui/components/ui/toast.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  deleteGroupChat,
  fetchAgentConversations,
  fetchAvailableAgents,
  updateGroupChat,
} from "@zui/lib/agentDirectory.js";
import { formatTaskRelativeTime } from "@zui/lib/taskListItemPresentation.js";
import { TaskRenameDialog } from "@zui/TaskRenameDialog.js";
import { useV4SplitPaneEntry } from "@zui/v4/splitPaneEntryContext.js";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Columns2,
  Ellipsis,
  Hash,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GroupChatCreateDialog } from "./GroupChatCreateDialog";
import {
  notifyGroupChatsChanged,
  subscribeAgentsChanged,
  subscribeGroupChatsChanged,
  useLocalAgentsPluginEnabled,
} from "./localAgentsPluginState";

const EXPANDED_STORAGE_KEY = "kfw-sidebar-group-chats-expanded";
const MENU_ICON_CLASS = "size-3.5 shrink-0 text-foreground-subtle";

function readInitialExpanded(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(EXPANDED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function sortGroupChats(list: readonly GroupChatSummary[]): GroupChatSummary[] {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

interface GroupChatMenuItemProps {
  children: React.ReactNode;
  disabled?: boolean;
  className?: string;
  onSelect?: () => void;
}

function GroupChatActionMenuItems({
  group,
  canOpenInSplit,
  Item,
  Separator,
  onTogglePin,
  onStartRename,
  onArchive,
  onToggleUnread,
  onOpenInSplit,
  onCopySessionId,
  onDelete,
}: {
  group: GroupChatSummary;
  canOpenInSplit: boolean;
  Item: React.ComponentType<GroupChatMenuItemProps>;
  Separator: React.ComponentType<{ key?: string }>;
  onTogglePin: () => void;
  onStartRename: () => void;
  onArchive: () => void;
  onToggleUnread: () => void;
  onOpenInSplit?: () => void;
  onCopySessionId: () => void;
  onDelete: () => void;
}) {
  const isPinned = Boolean(group.pinned);
  const isUnread = Boolean(group.unread);
  return (
    <>
      <Item onSelect={onTogglePin}>
        {isPinned ? (
          <PinOff className={MENU_ICON_CLASS} aria-hidden="true" />
        ) : (
          <Pin className={MENU_ICON_CLASS} aria-hidden="true" />
        )}
        <span>{isPinned ? "取消置顶" : "置顶群聊"}</span>
      </Item>
      <Item onSelect={onStartRename}>
        <Pencil className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>重命名群聊</span>
      </Item>
      <Item onSelect={onArchive}>
        <Archive className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>归档群聊</span>
      </Item>
      <Item onSelect={onToggleUnread}>
        <MailOpen className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{isUnread ? "标记为已读" : "标记为未读"}</span>
      </Item>
      {onOpenInSplit ? (
        <Item disabled={!canOpenInSplit} onSelect={onOpenInSplit}>
          <Columns2 className={MENU_ICON_CLASS} aria-hidden="true" />
          <span>在分屏打开</span>
        </Item>
      ) : null}
      <Separator />
      <Item onSelect={onCopySessionId}>
        <Hash className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>复制会话 ID</span>
      </Item>
      <Item
        className="text-destructive focus:text-destructive"
        onSelect={onDelete}
      >
        <Trash2 className="size-3.5 shrink-0" aria-hidden="true" />
        <span>删除群聊</span>
      </Item>
    </>
  );
}

/**
 * 侧栏「群聊」可折叠分区：与「项目」「任务」保持同一套标题层级、间距、悬浮置顶与完整组织菜单。
 * 受 `kenfutwork-local-agents` 插件安装/启用态门控，未启用时不渲染空壳。
 */
export function GroupChatListSection({
  projectId,
  activeConversationId,
  onOpenConversation,
  resolveWorkspaceScope,
}: {
  projectId?: string;
  activeConversationId?: string | null;
  onOpenConversation?: (conversation: GroupChatSummary) => void;
  resolveWorkspaceScope?: (conversation: GroupChatSummary) => {
    workspacePath: string;
    workspaceIdentity?: string;
  };
}) {
  const { intl } = useZCodeIntl();
  const splitPaneEntry = useV4SplitPaneEntry();
  const pluginEnabled = useLocalAgentsPluginEnabled();
  const [open, setOpen] = useState<boolean>(readInitialExpanded);
  const [agents, setAgents] = useState<RegisteredHarnessProviderSummary[]>([]);
  const [groups, setGroups] = useState<GroupChatSummary[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [renamingGroup, setRenamingGroup] = useState<GroupChatSummary | null>(
    null,
  );
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const reload = useCallback(async () => {
    const convList = await fetchAgentConversations();
    setGroups(
      sortGroupChats(
        convList.filter((entry) => entry.conversationKind === "group"),
      ),
    );
    if (!pluginEnabled) {
      setAgents([]);
      return;
    }
    setAgents(await fetchAvailableAgents());
  }, [pluginEnabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const unsubGroups = subscribeGroupChatsChanged(() => {
      void reload();
    });
    const unsubAgents = subscribeAgentsChanged(() => {
      void reload();
    });
    return () => {
      unsubGroups();
      unsubAgents();
    };
  }, [reload]);

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, String(next));
    } catch {
      /* 存储受限时忽略 */
    }
  }, []);

  const handleTogglePin = useCallback(
    async (group: GroupChatSummary, event?: React.MouseEvent) => {
      event?.stopPropagation();
      const nextPinned = !group.pinned;
      setGroups((prev) =>
        sortGroupChats(
          prev.map((item) =>
            item.id === group.id ? { ...item, pinned: nextPinned } : item,
          ),
        ),
      );
      const result = await updateGroupChat(group.id, { pinned: nextPinned });
      if (result.ok) {
        setGroups((prev) =>
          sortGroupChats(
            prev.map((item) => (item.id === group.id ? result.group : item)),
          ),
        );
        notifyGroupChatsChanged();
      } else {
        setGroups((prev) =>
          sortGroupChats(
            prev.map((item) => (item.id === group.id ? group : item)),
          ),
        );
        toast(result.message);
      }
    },
    [],
  );

  const handleArchive = useCallback(async (group: GroupChatSummary) => {
    setGroups((prev) => prev.filter((item) => item.id !== group.id));
    const result = await updateGroupChat(group.id, { archived: true });
    if (result.ok) {
      notifyGroupChatsChanged();
      toast("已归档群聊");
    } else {
      setGroups((prev) => sortGroupChats([group, ...prev]));
      toast(result.message);
    }
  }, []);

  const handleToggleUnread = useCallback(async (group: GroupChatSummary) => {
    const nextUnread = !group.unread;
    setGroups((prev) =>
      prev.map((item) =>
        item.id === group.id ? { ...item, unread: nextUnread } : item,
      ),
    );
    const result = await updateGroupChat(group.id, { unread: nextUnread });
    if (result.ok) {
      setGroups((prev) =>
        prev.map((item) => (item.id === group.id ? result.group : item)),
      );
      notifyGroupChatsChanged();
    } else {
      setGroups((prev) =>
        prev.map((item) => (item.id === group.id ? group : item)),
      );
      toast(result.message);
    }
  }, []);

  const handleConfirmRename = useCallback(async () => {
    const target = renamingGroup;
    const trimmed = renameDraft.trim();
    if (!target || !trimmed) {
      setRenamingGroup(null);
      return;
    }
    setRenamingGroup(null);
    const result = await updateGroupChat(target.id, { title: trimmed });
    if (result.ok) {
      setGroups((prev) =>
        sortGroupChats(
          prev.map((item) => (item.id === target.id ? result.group : item)),
        ),
      );
      notifyGroupChatsChanged();
    } else {
      toast(result.message);
    }
  }, [renameDraft, renamingGroup]);

  const handleCopySessionId = useCallback(async (conversationId: string) => {
    try {
      await navigator.clipboard.writeText(conversationId);
      toast("已复制会话 ID");
    } catch {
      toast("复制会话 ID 失败");
    }
  }, []);

  const handleDelete = useCallback(async (conversationId: string) => {
    const result = await deleteGroupChat(conversationId);
    if (result.ok) {
      setGroups((prev) => prev.filter((item) => item.id !== conversationId));
      notifyGroupChatsChanged();
    } else {
      toast(result.message);
    }
  }, []);

  const handleOpenRow = useCallback(
    (group: GroupChatSummary) => {
      if (group.unread) {
        setGroups((prev) =>
          prev.map((item) =>
            item.id === group.id ? { ...item, unread: false } : item,
          ),
        );
        void updateGroupChat(group.id, { unread: false });
      }
      onOpenConversation?.(group);
    },
    [onOpenConversation],
  );

  const sortedGroups = useMemo(() => sortGroupChats(groups), [groups]);

  if (!pluginEnabled && groups.length === 0) return null;

  const availableCount = agents.filter(
    (entry) => entry.available !== false,
  ).length;

  return (
    <section
      data-testid="sidebar-group-chats-section"
      aria-label="群聊"
      className="group/purpose-section relative"
    >
      <Collapsible open={open} onOpenChange={handleOpenChange}>
        <div className="flex h-7 min-w-0 items-center">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex h-7 min-w-0 flex-1 items-center gap-1 px-2.5 text-left text-ui-base font-medium text-foreground-subtlest outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <span className="min-w-0 truncate">群聊</span>
              {open ? (
                <ChevronDown
                  aria-hidden="true"
                  data-purpose-section-chevron="expanded"
                  className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100"
                />
              ) : (
                <ChevronRight
                  aria-hidden="true"
                  data-purpose-section-chevron="collapsed"
                  className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100"
                />
              )}
            </button>
          </CollapsibleTrigger>
          {pluginEnabled ? (
            <div className="flex shrink-0 items-center pr-1.5 opacity-65 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100">
              <ControlHintTooltip
                title={
                  availableCount < 2 ? "至少需要两个可用智能体" : "新建群聊"
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-foreground-subtle hover:text-foreground"
                  aria-label="新建群聊"
                  disabled={availableCount < 2}
                  onClick={() => setDialogOpen(true)}
                >
                  <Plus className="size-3.5" />
                </Button>
              </ControlHintTooltip>
            </div>
          ) : null}
        </div>
        <CollapsibleContent>
          {sortedGroups.length === 0 ? (
            <div className="px-3 py-2 text-ui-base text-foreground-subtle">
              暂无群聊
            </div>
          ) : (
            <ul className="space-y-0.5 pb-2">
              {sortedGroups.map((group) => {
                const adminMember = group.groupMembers.find(
                  (member) => member.agentRef === group.groupAdminAgentRef,
                );
                const isActive = activeConversationId === group.id;
                const isPinned = Boolean(group.pinned);
                const isUnread = Boolean(group.unread);
                const parsedTime = Date.parse(group.updatedAt);
                const timeLabel = Number.isFinite(parsedTime)
                  ? formatTaskRelativeTime(parsedTime, intl)
                  : "";
                const rowTooltip = adminMember
                  ? `${group.title} · 管理员：${adminMember.displayName} · ${group.groupMembers.length} 位成员`
                  : `${group.title} · ${group.groupMembers.length} 位成员`;
                const scope = resolveWorkspaceScope?.(group);
                const splitTarget = scope
                  ? {
                      workspacePath: scope.workspacePath,
                      ...(scope.workspaceIdentity
                        ? { workspaceIdentity: scope.workspaceIdentity }
                        : {}),
                      sessionId: group.id,
                      title: group.title,
                    }
                  : null;
                const canOpenInSplit = Boolean(
                  splitPaneEntry.enabled &&
                    splitTarget &&
                    splitPaneEntry.canOpenSession(splitTarget),
                );
                const handleOpenInSplit =
                  splitPaneEntry.enabled && splitTarget
                    ? () => splitPaneEntry.openSession(splitTarget)
                    : undefined;

                return (
                  <ContextMenu key={group.id}>
                    <ContextMenuTrigger asChild>
                      <li
                        data-conversation-kind="group"
                        data-pinned={isPinned ? "true" : "false"}
                        className={cn(
                          "group/task-item flex cursor-pointer items-center gap-1.5 rounded-lg pl-2.5 pr-1 py-1 transition-[background-color,border-color,box-shadow]",
                          isActive ? "bg-selected" : "hover:bg-surface-hover",
                        )}
                      >
                        <button
                          type="button"
                          title={rowTooltip}
                          onClick={() => handleOpenRow(group)}
                          className="flex h-6 min-w-0 flex-1 items-center gap-2 text-left outline-none"
                        >
                          <span className="relative flex size-4 shrink-0 items-center justify-center text-foreground-subtle">
                            {isPinned ? (
                              <Pin
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            ) : (
                              <Users
                                className="size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            {isUnread ? (
                              <span
                                className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary"
                                title="未读"
                                aria-hidden="true"
                              />
                            ) : null}
                          </span>
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-ui-base text-foreground",
                              isUnread && "font-semibold",
                            )}
                          >
                            {group.title}
                          </span>
                          <span className="mr-1 flex shrink-0 items-center gap-1 text-ui-base text-foreground-subtle tabular-nums group-hover/task-item:hidden group-has-[[data-state=open]]/task-item:hidden">
                            <span>{group.groupMembers.length}人</span>
                            {timeLabel ? (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="text-foreground-subtlest"
                                >
                                  ·
                                </span>
                                <span>{timeLabel}</span>
                              </>
                            ) : null}
                          </span>
                        </button>
                        <div className="hidden shrink-0 items-center gap-0.5 group-hover/task-item:inline-flex group-has-[[data-state=open]]/task-item:inline-flex">
                          <button
                            type="button"
                            aria-label={isPinned ? "取消置顶群聊" : "置顶群聊"}
                            title={isPinned ? "取消置顶" : "置顶群聊"}
                            onClick={(event) =>
                              void handleTogglePin(group, event)
                            }
                            className="inline-flex size-6 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
                          >
                            {isPinned ? (
                              <PinOff className="size-3.5" />
                            ) : (
                              <Pin className="size-3.5" />
                            )}
                          </button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                aria-label="更多群聊操作"
                                title="更多操作"
                                onClick={(event) => event.stopPropagation()}
                                className="inline-flex size-6 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
                              >
                                <Ellipsis className="size-3.5" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <GroupChatActionMenuItems
                                group={group}
                                canOpenInSplit={canOpenInSplit}
                                Item={DropdownMenuItem}
                                Separator={DropdownMenuSeparator}
                                onTogglePin={() => void handleTogglePin(group)}
                                onStartRename={() => {
                                  setRenamingGroup(group);
                                  setRenameDraft(group.title);
                                }}
                                onArchive={() => void handleArchive(group)}
                                onToggleUnread={() =>
                                  void handleToggleUnread(group)
                                }
                                {...(handleOpenInSplit
                                  ? { onOpenInSplit: handleOpenInSplit }
                                  : {})}
                                onCopySessionId={() =>
                                  void handleCopySessionId(group.id)
                                }
                                onDelete={() => void handleDelete(group.id)}
                              />
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </li>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-44">
                      <GroupChatActionMenuItems
                        group={group}
                        canOpenInSplit={canOpenInSplit}
                        Item={ContextMenuItem}
                        Separator={ContextMenuSeparator}
                        onTogglePin={() => void handleTogglePin(group)}
                        onStartRename={() => {
                          setRenamingGroup(group);
                          setRenameDraft(group.title);
                        }}
                        onArchive={() => void handleArchive(group)}
                        onToggleUnread={() => void handleToggleUnread(group)}
                        {...(handleOpenInSplit
                          ? { onOpenInSplit: handleOpenInSplit }
                          : {})}
                        onCopySessionId={() =>
                          void handleCopySessionId(group.id)
                        }
                        onDelete={() => void handleDelete(group.id)}
                      />
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </ul>
          )}
        </CollapsibleContent>
      </Collapsible>
      <GroupChatCreateDialog
        open={dialogOpen}
        agents={agents}
        {...(projectId ? { projectId } : {})}
        onClose={() => setDialogOpen(false)}
        onCreated={(group) => {
          setGroups((prev) => sortGroupChats([group, ...prev]));
          onOpenConversation?.(group);
        }}
      />
      <TaskRenameDialog
        open={renamingGroup !== null}
        value={renameDraft}
        inputRef={renameInputRef}
        intl={intl}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRenamingGroup(null);
        }}
        onChange={setRenameDraft}
        onCancel={() => setRenamingGroup(null)}
        onConfirm={() => void handleConfirmRename()}
      />
    </section>
  );
}
