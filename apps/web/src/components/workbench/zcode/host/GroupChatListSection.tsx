import type {
  GroupChatSummary,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import { MessageSquarePlus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AgentIcon, GroupChatBadge } from "@/components/workbench/agent-icons";
import {
  fetchAgentConversations,
  fetchAvailableAgents,
  inferAgentIconKind,
} from "@/lib/agent-directory";
import { GroupChatCreateDialog } from "./GroupChatCreateDialog";

/**
 * 侧栏普通对话与多 Agent 群聊混排入口。
 * 与既有「Task 折叠分组」（文件夹容器）相互独立。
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
  const [agents, setAgents] = useState<RegisteredHarnessProviderSummary[]>([]);
  const [conversations, setConversations] = useState<GroupChatSummary[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);

  const reload = useCallback(async () => {
    const [agentList, convList] = await Promise.all([
      fetchAvailableAgents(),
      fetchAgentConversations(),
    ]);
    setAgents(agentList);
    setConversations(convList);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const hasMultiAgentEntries = conversations.some(
    (entry) =>
      entry.conversationKind === "group" ||
      (entry.agentRef !== null && entry.agentRef !== "first-party"),
  );
  const availableCount = agents.filter(
    (entry) => entry.available !== false,
  ).length;

  return (
    <div className="space-y-1 px-2 py-1">
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          多智能体群聊
        </span>
        {availableCount > 1 ? (
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
          >
            <MessageSquarePlus className="size-3" />
            <span>新建群聊</span>
          </button>
        ) : null}
      </div>
      {hasMultiAgentEntries ? (
        <div className="space-y-0.5">
          {conversations.map((conversation) => {
            const isGroup = conversation.conversationKind === "group";
            const iconKind = inferAgentIconKind(
              isGroup ? conversation.groupAdminAgentRef : conversation.agentRef,
            );
            const isActive = activeConversationId === conversation.id;
            return (
              <button
                key={conversation.id}
                type="button"
                data-conversation-kind={conversation.conversationKind}
                onClick={() => onOpenConversation?.(conversation)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs ${
                  isActive
                    ? "bg-accent text-accent-foreground"
                    : "text-foreground hover:bg-muted"
                }`}
              >
                {isGroup ? (
                  <GroupChatBadge
                    adminIconKind={iconKind}
                    memberCount={conversation.groupMembers.length}
                  />
                ) : (
                  <AgentIcon iconKind={iconKind} size="sm" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {conversation.title}
                </span>
                {isGroup ? (
                  <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">
                    群聊
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
      <GroupChatCreateDialog
        open={dialogOpen}
        agents={agents}
        {...(projectId ? { projectId } : {})}
        onClose={() => setDialogOpen(false)}
        onCreated={(group) => {
          setConversations((prev) => [group, ...prev]);
          onOpenConversation?.(group);
        }}
      />
    </div>
  );
}
