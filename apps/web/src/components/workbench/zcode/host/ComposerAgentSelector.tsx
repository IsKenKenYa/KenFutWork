import type { RegisteredHarnessProviderSummary } from "@kenfutwork/shared";
import { useEffect, useState } from "react";
import { AgentIcon } from "@/components/workbench/agent-icons";
import {
  fetchAvailableAgents,
  inferAgentIconKind,
  updateConversationAgent,
} from "@/lib/agent-directory";
import {
  notifyGroupChatsChanged,
  useLocalAgentsPluginEnabled,
} from "./localAgentsPluginState";

export interface ComposerAgentSelectorProps {
  conversationId?: string | null;
  hasMessages?: boolean;
  selectedAgentRef?: string;
  onSelectAgentRef?: (agentRef: string) => void;
  onRequestNewChatWithAgent?: (agentRef: string) => void;
  onRequestBranchWithAgent?: (agentRef: string) => void;
}

/**
 * 会话级 Agent 选择器（挂载在主输入框工具条）。
 * 仅在存在多个可用 Agent 或当前绑定了外部 Agent 时显示；
 * 已有消息的对话禁止静默切换，改由用户选择新建对话或创建分支。
 */
export function ComposerAgentSelector({
  conversationId,
  hasMessages = false,
  selectedAgentRef = "first-party",
  onSelectAgentRef,
  onRequestNewChatWithAgent,
  onRequestBranchWithAgent,
}: ComposerAgentSelectorProps) {
  const pluginEnabled = useLocalAgentsPluginEnabled();
  const [agents, setAgents] = useState<RegisteredHarnessProviderSummary[]>([]);
  const [blockedTarget, setBlockedTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pluginEnabled) {
      setAgents([]);
      return;
    }
    let cancelled = false;
    void fetchAvailableAgents().then((list) => {
      if (!cancelled) setAgents(list);
    });
    return () => {
      cancelled = true;
    };
  }, [pluginEnabled]);

  const availableAgents = agents.filter(
    (entry) => entry.available !== false || entry.id === selectedAgentRef,
  );
  const hasExternalBinding =
    selectedAgentRef !== "first-party" && selectedAgentRef.length > 0;
  const showControl =
    hasExternalBinding || (pluginEnabled && availableAgents.length > 1);

  if (!showControl) return null;

  const activeAgent =
    agents.find(
      (entry) =>
        entry.agentRef === selectedAgentRef || entry.id === selectedAgentRef,
    ) ?? null;
  const activeIconKind =
    activeAgent?.iconKind ?? inferAgentIconKind(selectedAgentRef);

  const handleChange = async (nextRef: string) => {
    setError(null);
    if (nextRef === selectedAgentRef) return;
    if (hasMessages) {
      setBlockedTarget(nextRef);
      return;
    }
    if (conversationId) {
      const result = await updateConversationAgent(conversationId, nextRef);
      if (!result.ok) {
        if (result.status === 409) {
          setBlockedTarget(nextRef);
          return;
        }
        setError(result.message);
        return;
      }
    }
    notifyGroupChatsChanged();
    onSelectAgentRef?.(nextRef);
  };

  return (
    <div className="inline-flex items-center gap-1.5">
      <AgentIcon iconKind={activeIconKind} size="xs" />
      <select
        aria-label="选择对话智能体"
        value={selectedAgentRef}
        onChange={(event) => void handleChange(event.target.value)}
        className="h-6 max-w-36 rounded border border-border bg-input px-1.5 text-xs text-foreground"
      >
        {availableAgents.map((agent) => {
          const ref = agent.agentRef ?? agent.id;
          return (
            <option key={ref} value={ref}>
              {agent.displayName}
              {agent.available === false ? "（不可用）" : ""}
            </option>
          );
        })}
      </select>
      {blockedTarget ? (
        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">
          <span>已有消息</span>
          <button
            type="button"
            className="underline"
            onClick={() => {
              const target = blockedTarget;
              setBlockedTarget(null);
              onRequestNewChatWithAgent?.(target);
            }}
          >
            新建对话
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => {
              const target = blockedTarget;
              setBlockedTarget(null);
              onRequestBranchWithAgent?.(target);
            }}
          >
            创建分支
          </button>
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-[11px] text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}
