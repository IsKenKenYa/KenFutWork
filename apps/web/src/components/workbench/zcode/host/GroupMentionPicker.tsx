import type { GroupMember } from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import { filterMentionCandidates } from "@zui/lib/agentDirectory.js";
import { AgentIcon } from "@zui/lib/agentIcons.js";

/** 群聊输入框 `@成员名` 候选选择器与已选标签。 */
export function GroupMentionPicker({
  members,
  query,
  selectedRefs,
  onPick,
  onRemove,
}: {
  members: readonly GroupMember[];
  query: string | null;
  selectedRefs: readonly string[];
  onPick: (member: GroupMember) => void;
  onRemove: (agentRef: string) => void;
}) {
  const candidates =
    query === null ? [] : filterMentionCandidates(members, query);

  return (
    <div className="space-y-1">
      {selectedRefs.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {selectedRefs.map((ref) => {
            const member = members.find((item) => item.agentRef === ref);
            return (
              <span
                key={ref}
                className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground"
              >
                {member ? (
                  <AgentIcon iconKind={member.iconKind} size="xs" />
                ) : null}
                <span>@{member?.displayName ?? ref}</span>
                <Button
                  bare
                  type="button"
                  aria-label="移除成员"
                  onClick={() => onRemove(ref)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  ×
                </Button>
              </span>
            );
          })}
        </div>
      ) : null}
      {query !== null && candidates.length > 0 ? (
        <div
          role="listbox"
          aria-label="群聊成员候选"
          className="max-h-40 overflow-y-auto rounded border border-border bg-popover p-1 shadow"
        >
          {candidates.map((member) => (
            <button
              key={member.agentRef}
              type="button"
              role="option"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(member)}
              className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs text-foreground hover:bg-muted"
            >
              <AgentIcon iconKind={member.iconKind} size="xs" />
              <span className="truncate">{member.displayName}</span>
              {member.role === "admin" ? (
                <span className="ml-auto text-[10px] text-muted-foreground">
                  管理员
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
