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
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  deleteGroupChat,
  fetchAgentConversations,
  fetchAvailableAgents,
} from "@zui/lib/agentDirectory.js";
import { formatTaskRelativeTime } from "@zui/lib/taskListItemPresentation.js";
import { ChevronDown, ChevronRight, Plus, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { GroupChatCreateDialog } from "./GroupChatCreateDialog";
import {
  notifyGroupChatsChanged,
  subscribeAgentsChanged,
  subscribeGroupChatsChanged,
  useLocalAgentsPluginEnabled,
} from "./localAgentsPluginState";

const EXPANDED_STORAGE_KEY = "kfw-sidebar-group-chats-expanded";

function readInitialExpanded(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(EXPANDED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

/**
 * 侧栏「群聊」可折叠分区：与「项目」「任务」使用同一套标题层级、间距、空态与行样式。
 * 受 `kenfutwork-local-agents` 插件安装/启用态门控，未启用时不渲染空壳。
 */
export function GroupChatListSection({
  projectId,
  activeConversationId,
  onOpenConversation,
}: {
  projectId?: string;
  activeConversationId?: string | null;
  onOpenConversation?: (conversation: GroupChatSummary) => void;
}) {
  const { intl } = useZCodeIntl();
  const pluginEnabled = useLocalAgentsPluginEnabled();
  const [open, setOpen] = useState<boolean>(readInitialExpanded);
  const [agents, setAgents] = useState<RegisteredHarnessProviderSummary[]>([]);
  const [groups, setGroups] = useState<GroupChatSummary[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

  const reload = useCallback(async () => {
    const convList = await fetchAgentConversations();
    setGroups(convList.filter((entry) => entry.conversationKind === "group"));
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

  const handleDelete = useCallback(
    async (event: React.MouseEvent, conversationId: string) => {
      event.stopPropagation();
      const result = await deleteGroupChat(conversationId);
      if (result.ok) {
        setGroups((prev) => prev.filter((item) => item.id !== conversationId));
        notifyGroupChatsChanged();
      }
    },
    [],
  );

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
          {groups.length === 0 ? (
            <div className="px-3 py-2 text-ui-base text-foreground-subtle">
              暂无群聊
            </div>
          ) : (
            <ul className="space-y-0.5 pb-2">
              {groups.map((group) => {
                const adminMember = group.groupMembers.find(
                  (member) => member.agentRef === group.groupAdminAgentRef,
                );
                const isActive = activeConversationId === group.id;
                const parsedTime = Date.parse(group.updatedAt);
                const timeLabel = Number.isFinite(parsedTime)
                  ? formatTaskRelativeTime(parsedTime, intl)
                  : "";
                const rowTooltip = adminMember
                  ? `${group.title} · 管理员：${adminMember.displayName} · ${group.groupMembers.length} 位成员`
                  : `${group.title} · ${group.groupMembers.length} 位成员`;
                return (
                  <li
                    key={group.id}
                    data-conversation-kind="group"
                    className={cn(
                      "group/task-item flex cursor-pointer items-center gap-2 rounded-lg pl-2.5 pr-1 py-1 transition-[background-color,border-color,box-shadow]",
                      isActive ? "bg-selected" : "hover:bg-surface-hover",
                    )}
                  >
                    <button
                      type="button"
                      title={rowTooltip}
                      onClick={() => onOpenConversation?.(group)}
                      className="flex h-6 min-w-0 flex-1 items-center gap-2 text-left outline-none"
                    >
                      <span className="relative flex size-4 shrink-0 items-center justify-center text-foreground-subtle">
                        <Users
                          className="size-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ui-base text-foreground">
                        {group.title}
                      </span>
                      <span className="mr-1 flex shrink-0 items-center gap-1 text-ui-base text-foreground-subtle tabular-nums group-hover/task-item:hidden">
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
                    <button
                      type="button"
                      aria-label="删除群聊"
                      title="删除群聊"
                      onClick={(event) => void handleDelete(event, group.id)}
                      className="hidden size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-destructive group-hover/task-item:inline-flex"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </li>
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
          setGroups((prev) => [group, ...prev]);
          onOpenConversation?.(group);
        }}
      />
    </section>
  );
}
