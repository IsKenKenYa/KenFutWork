import type {
  GroupChatSummary,
  GroupMember,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import { Checkbox, Dialog, DialogContent, DialogTitle } from "@kenfutwork/ui";
import {
  createGroupChat,
  inferAgentIconKind,
} from "@zui/lib/agentDirectory.js";
import { AgentIcon } from "@zui/lib/agentIcons.js";
import { X } from "lucide-react";
import { useState } from "react";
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
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
    >
      <DialogContent
        size="sm"
        showCloseButton={false}
        aria-label="新建群聊"
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (submitting) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (submitting) event.preventDefault();
        }}
        className="max-w-md gap-0 p-5 sm:max-w-md"
      >
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="text-sm font-semibold text-foreground">
              新建群聊
            </DialogTitle>
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              群聊名称
            </span>
            <input
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="群聊名称"
              className="h-9 w-full rounded-lg border border-border bg-input px-3 text-xs text-foreground outline-none transition-colors focus:border-ring"
            />
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">
                选择成员
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {selectedRefs.length}
              </span>
            </div>
            <div className="max-h-60 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border bg-muted/20">
              {selectable.map((agent) => {
                const ref = agent.agentRef ?? agent.id;
                const checked = selectedRefs.includes(ref);
                return (
                  <div
                    key={ref}
                    className="flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-muted/60"
                  >
                    <label
                      htmlFor={`group-chat-member-${ref}`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-xs text-foreground"
                    >
                      <Checkbox
                        id={`group-chat-member-${ref}`}
                        checked={checked}
                        onCheckedChange={() => toggleMember(ref)}
                      />
                      <AgentIcon
                        iconKind={agent.iconKind ?? inferAgentIconKind(ref)}
                        size="sm"
                        decorative
                      />
                      <span className="truncate font-medium">
                        {agent.displayName}
                      </span>
                    </label>
                    {checked ? (
                      <button
                        type="button"
                        onClick={() => setAdminRef(ref)}
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                          adminRef === ref
                            ? "bg-foreground text-background"
                            : "border border-border bg-background text-muted-foreground hover:text-foreground"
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
            <div
              role="alert"
              className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-lg border border-border px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-8 rounded-lg bg-foreground px-4 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? "创建中…" : "创建群聊"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
