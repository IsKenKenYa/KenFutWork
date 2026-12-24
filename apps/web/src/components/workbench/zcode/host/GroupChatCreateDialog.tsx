import type {
  GroupChatSummary,
  GroupMember,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import { useState } from "react";
import { AgentIcon } from "@/components/workbench/agent-icons";
import { createGroupChat, inferAgentIconKind } from "@/lib/agent-directory";
import { notifyGroupChatsChanged } from "./localAgentsPluginState";

export function GroupChatCreateDialog({
  open,
  agents,
  projectId,
  onClose,
  onCreated,
}: {
  open: boolean;
  agents: readonly RegisteredHarnessProviderSummary[];
  projectId?: string;
  onClose: () => void;
  onCreated: (group: GroupChatSummary) => void;
}) {
  const [title, setTitle] = useState("");
  const [selectedRefs, setSelectedRefs] = useState<string[]>([]);
  const [adminRef, setAdminRef] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const selectable = agents.filter((agent) => agent.available !== false);

  const toggleMember = (ref: string) => {
    setSelectedRefs((prev) => {
      const next = prev.includes(ref)
        ? prev.filter((item) => item !== ref)
        : [...prev, ref];
      if (!next.includes(adminRef)) {
        setAdminRef(next[0] ?? "");
      }
      return next;
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError("请输入群聊名称");
      return;
    }
    if (selectedRefs.length < 2) {
      setError("至少选择两位成员");
      return;
    }
    const resolvedAdmin = selectedRefs.includes(adminRef)
      ? adminRef
      : (selectedRefs[0] ?? "");
    const members: GroupMember[] = selectedRefs.map((ref) => {
      const info = selectable.find(
        (item) => (item.agentRef ?? item.id) === ref,
      );
      return {
        agentRef: ref,
        displayName: info?.displayName ?? ref,
        iconKind: info?.iconKind ?? inferAgentIconKind(ref),
        role: ref === resolvedAdmin ? "admin" : "member",
      };
    });
    setSubmitting(true);
    const result = await createGroupChat({
      ...(projectId ? { projectId } : {}),
      title: title.trim(),
      members,
      adminAgentRef: resolvedAdmin,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setTitle("");
    setSelectedRefs([]);
    setAdminRef("");
    notifyGroupChatsChanged();
    onCreated(result.group);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-label="新建群聊"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="w-full max-w-md space-y-4 rounded-lg border border-border bg-background p-4 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">新建群聊</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            关闭
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-foreground">群聊名称</span>
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="群聊名称"
            className="h-8 w-full rounded border border-border bg-input px-2 text-xs text-foreground"
          />
        </label>

        <div className="space-y-2">
          <span className="text-xs font-medium text-foreground">选择成员</span>
          <div className="max-h-52 space-y-1 overflow-y-auto rounded border border-border p-2">
            {selectable.map((agent) => {
              const ref = agent.agentRef ?? agent.id;
              const checked = selectedRefs.includes(ref);
              return (
                <div
                  key={ref}
                  className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-muted"
                >
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleMember(ref)}
                    />
                    <AgentIcon
                      iconKind={agent.iconKind ?? inferAgentIconKind(ref)}
                      size="xs"
                    />
                    <span className="truncate">{agent.displayName}</span>
                  </label>
                  {checked ? (
                    <button
                      type="button"
                      onClick={() => setAdminRef(ref)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        adminRef === ref
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {adminRef === ref ? "管理员" : "设为管理员"}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        {error ? (
          <div role="alert" className="text-xs text-destructive">
            {error}
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded border border-border px-3 text-xs text-foreground"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="h-8 rounded bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50"
          >
            {submitting ? "创建中…" : "创建群聊"}
          </button>
        </div>
      </form>
    </div>
  );
}
