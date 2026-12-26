import { randomUUID } from "node:crypto";
import type {
  GroupChatCreateRequest,
  GroupChatSummary,
  GroupChatUpdateRequest,
  GroupMember,
} from "@kenfutwork/shared";
import { groupMemberSchema } from "@kenfutwork/shared";
import { DEFAULT_SANDBOX_ROOT } from "../../agent/sandbox-dir.js";
import {
  type CodeUiConversationState,
  createCodeUiConversation,
} from "../code-ui/conversation.js";
import type { LocalActor } from "../local-instance/types.js";
import type { PersistenceService, SqlRow } from "../persistence/types.js";
import { resolveProjectWorkDirectory } from "../projects/work-dir.js";

/**
 * 多 Agent 群聊与单对话归属元数据服务。
 *
 * 所有状态均以 `code_ui_sessions` 为唯一权威表（按 `instance_id` 隔离），
 * 复用 `agent_team_tasks` 与 `agent_team_messages` 作为群聊任务板与消息板。
 * 群聊删除严格遵守既有墓碑规则：清空 `state`、`agent_ref`、`group_admin_agent_ref` 与 `group_members`。
 */

export class GroupChatError extends Error {
  readonly exposeToClient = true;
  constructor(
    readonly code:
      | "not_found"
      | "invalid_input"
      | "conversation_not_empty"
      | "member_not_allowed"
      | "idempotency_conflict",
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
    this.name = "GroupChatError";
  }
}

interface SessionRow extends SqlRow {
  id: string;
  project_id: string;
  title?: string | null;
  state:
    | (Partial<CodeUiConversationState> & {
        title?: string;
      })
    | null;
  conversation_kind: "single" | "group";
  agent_ref: string | null;
  group_admin_agent_ref: string | null;
  group_members: unknown;
  pinned?: boolean | null;
  archived?: boolean | null;
  unread_at?: number | string | null;
  updated_at: string | Date;
}

/** 构造符合 Code UI v4 契约的群聊初始根快照，避免打开群聊时触发“Code 根快照缺失”。 */
export function buildInitialGroupChatState(input: {
  sessionId: string;
  workspacePath: string;
  projectId: string;
  title: string;
}): CodeUiConversationState {
  const host = createCodeUiConversation({
    sessionId: input.sessionId,
    workspacePath: input.workspacePath,
    config: {
      provider: "zcode",
      model: "",
      thought: "",
      followupMode: "queue",
      mode: "build",
      planEnabled: false,
    },
    taskControl: {
      projectId: input.projectId,
      branchGeneration: 1,
    },
  });
  const exported = host.exportState();
  const rootSnapshot = exported.snapshots.find(
    (item) => item.sessionId === input.sessionId,
  );
  if (rootSnapshot) {
    rootSnapshot.meta.title = input.title;
    rootSnapshot.meta.titleSource = "custom";
  }
  return exported;
}

function parseMembers(raw: unknown): GroupMember[] {
  if (!Array.isArray(raw)) return [];
  const out: GroupMember[] = [];
  for (const item of raw) {
    const parsed = groupMemberSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function toSummary(row: SessionRow): GroupChatSummary {
  const snapshotTitle = row.state?.snapshots
    ?.find((item) => item.sessionId === row.id)
    ?.meta?.title?.trim();
  const titleFromState =
    row.state && typeof row.state.title === "string" && row.state.title.trim()
      ? row.state.title.trim()
      : undefined;
  return {
    id: row.id,
    projectId: row.project_id,
    title:
      row.title?.trim() ||
      snapshotTitle ||
      titleFromState ||
      (row.conversation_kind === "group" ? "新建群聊" : "新对话"),
    conversationKind: row.conversation_kind,
    agentRef: row.agent_ref,
    groupAdminAgentRef: row.group_admin_agent_ref,
    groupMembers: parseMembers(row.group_members),
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    unread: row.unread_at !== null && row.unread_at !== undefined,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

/** 校验并归一化群聊 `@成员` 列表：必须全部属于当前群聊已选成员。 */
export function resolveMentionedTargets(input: {
  members: readonly GroupMember[];
  adminAgentRef: string;
  mentions?: readonly string[];
}): string[] {
  if (!input.mentions?.length) {
    return [input.adminAgentRef];
  }
  const memberSet = new Set(input.members.map((member) => member.agentRef));
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const ref of input.mentions) {
    const trimmed = ref.trim();
    if (!trimmed) continue;
    if (!memberSet.has(trimmed)) {
      throw new GroupChatError(
        "member_not_allowed",
        `成员 ${trimmed} 不属于当前群聊。`,
        400,
      );
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      unique.push(trimmed);
    }
  }
  return unique.length > 0 ? unique : [input.adminAgentRef];
}

/** 从文本中解析 `@<名称或agentRef>`，仅匹配当前群聊已知成员。 */
export function extractMemberMentionsFromText(
  text: string,
  members: readonly GroupMember[],
): string[] {
  if (!text.includes("@")) return [];
  const names = members
    .flatMap(({ agentRef, displayName }) => [
      { name: agentRef, agentRef },
      { name: displayName, agentRef },
    ])
    .sort((a, b) => b.name.length - a.name.length);
  const hits = new Set<string>();
  // 中文和标点后可直接提及成员，排除邮箱，较长的完整名称优先。
  for (const match of text.matchAll(/(?<![a-zA-Z0-9._%+-])@/gu)) {
    const start = match.index + 1;
    const member = names.find(
      ({ name }) =>
        text.startsWith(name, start) &&
        /^(?:$|[\s，。！？、；：,!?;:]|\p{Ps}|\p{Pe}|\.(?!\w))/u.test(
          text.slice(start + name.length),
        ),
    );
    if (member) hits.add(member.agentRef);
  }
  return members
    .map((member) => member.agentRef)
    .filter((ref) => hits.has(ref));
}

export interface GroupChatDispatchOutcome {
  id: string;
  sendId: string;
  targets: string[];
  replayed: boolean;
}

export interface GroupChatService {
  listConversations(actor: LocalActor): Promise<GroupChatSummary[]>;
  getConversation(
    actor: LocalActor,
    conversationId: string,
  ): Promise<GroupChatSummary | null>;
  createGroupChat(
    actor: LocalActor,
    input: GroupChatCreateRequest,
  ): Promise<GroupChatSummary>;
  setSingleConversationAgent(
    actor: LocalActor,
    conversationId: string,
    agentRef: string,
  ): Promise<GroupChatSummary>;
  recordAndResolveGroupMessage(
    actor: LocalActor,
    conversationId: string,
    input: {
      content: string;
      mentions?: readonly string[] | undefined;
      sendId?: string | undefined;
    },
  ): Promise<GroupChatDispatchOutcome>;
  deleteGroupChat(actor: LocalActor, conversationId: string): Promise<boolean>;
  updateGroupChat(
    actor: LocalActor,
    conversationId: string,
    patch: GroupChatUpdateRequest,
  ): Promise<GroupChatSummary | null>;
}

interface DispatchReceiptRow extends SqlRow {
  message_id: string;
  send_id: string;
  fingerprint: string;
  targets: unknown;
}

function parseTargetRefs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

export function createGroupChatService(deps: {
  persistence: PersistenceService;
  sandboxRoot?: string | undefined;
}): GroupChatService {
  const { persistence } = deps;

  return {
    async listConversations(actor) {
      const rows = await persistence
        .forInstance(actor.instanceId)
        .query<SessionRow>(
          `select id, project_id, state, conversation_kind, agent_ref, group_admin_agent_ref, group_members, pinned, archived, unread_at, updated_at
             from public.code_ui_sessions
            where instance_id = :instance
              and parent_session_id is null
              and deleted_at is null
              and archived = false
            order by pinned desc, updated_at desc`,
        );
      return rows.map(toSummary);
    },

    async getConversation(actor, conversationId) {
      const row = await persistence
        .forInstance(actor.instanceId)
        .queryOne<SessionRow>(
          `select id, project_id, state, conversation_kind, agent_ref, group_admin_agent_ref, group_members, pinned, archived, unread_at, updated_at
             from public.code_ui_sessions
            where instance_id = :instance
              and id = $1
              and deleted_at is null`,
          [conversationId],
        );
      return row ? toSummary(row) : null;
    },

    async createGroupChat(actor, input) {
      const uniqueMembers = new Map<string, GroupMember>();
      for (const member of input.members) {
        uniqueMembers.set(member.agentRef, {
          ...member,
          role: member.agentRef === input.adminAgentRef ? "admin" : "member",
        });
      }
      if (uniqueMembers.size < 2) {
        throw new GroupChatError(
          "invalid_input",
          "群聊至少需要 2 位不同的 Agent 成员。",
          400,
        );
      }
      if (!uniqueMembers.has(input.adminAgentRef)) {
        throw new GroupChatError(
          "invalid_input",
          "群聊管理员必须是已选成员之一。",
          400,
        );
      }
      const members = [...uniqueMembers.values()];
      const projectRow = input.projectId
        ? await persistence
            .forInstance(actor.instanceId)
            .queryOne<{ id: string; work_dir: string | null }>(
              `select id, work_dir from public.projects where instance_id = :instance and id = $1`,
              [input.projectId],
            )
        : await persistence
            .forInstance(actor.instanceId)
            .queryOne<{ id: string; work_dir: string | null }>(
              `select id, work_dir from public.projects where instance_id = :instance order by created_at asc limit 1`,
            );
      if (!projectRow) {
        throw new GroupChatError(
          "invalid_input",
          "未找到可用的项目归属，请先创建或选择项目。",
          400,
        );
      }
      const id = randomUUID();
      const rootDir =
        input.rootDirectory ??
        (await resolveProjectWorkDirectory({
          instanceId: actor.instanceId,
          projectId: projectRow.id,
          sandboxRoot: deps.sandboxRoot ?? DEFAULT_SANDBOX_ROOT,
          workDir: projectRow.work_dir,
        }));
      const state = buildInitialGroupChatState({
        sessionId: id,
        workspacePath: rootDir,
        projectId: projectRow.id,
        title: input.title,
      });
      const scoped = persistence.forInstance(actor.instanceId);
      await scoped.execute(
        `insert into public.chat_sessions (id, instance_id, project_id, mode, created_by_client_id, thread_id, title)
         values ($1::uuid, :instance, $2::uuid, 'code', $3::uuid, $4::text, $5::text)`,
        [id, projectRow.id, actor.accessClientId, id, input.title],
      );
      await scoped.execute(
        `insert into public.code_ui_sessions (
           id, instance_id, project_id, chat_session_id, root_session_id,
           state, conversation_kind, agent_ref, group_admin_agent_ref, group_members,
           root_directory, additional_directories, sandbox_mode, scope_generation, execution_state
         ) values (
           $1, :instance, $2, $1, $1,
           $3::jsonb, 'group', $4, $4, $5::jsonb,
           $6, '[]'::jsonb, 'workspace-write', 1, 'ready'
         )`,
        [
          id,
          projectRow.id,
          JSON.stringify(state),
          input.adminAgentRef,
          JSON.stringify(members),
          rootDir,
        ],
      );
      return {
        id,
        projectId: projectRow.id,
        title: input.title,
        conversationKind: "group",
        agentRef: input.adminAgentRef,
        groupAdminAgentRef: input.adminAgentRef,
        groupMembers: members,
        updatedAt: new Date().toISOString(),
      };
    },

    async setSingleConversationAgent(actor, conversationId, agentRef) {
      const existing = await this.getConversation(actor, conversationId);
      if (!existing) {
        throw new GroupChatError("not_found", "未找到对应会话。", 404);
      }
      if (existing.conversationKind !== "single") {
        throw new GroupChatError(
          "invalid_input",
          "群聊请通过成员管理调整 Agent，不能按普通会话直接覆盖。",
          400,
        );
      }
      const eventCount = await persistence
        .forInstance(actor.instanceId)
        .queryOne<{ count: string | number }>(
          `select count(*) as count from public.code_ui_events where instance_id = :instance and root_session_id = $1`,
          [conversationId],
        );
      if (
        Number(eventCount?.count ?? 0) > 0 &&
        existing.agentRef !== agentRef
      ) {
        throw new GroupChatError(
          "conversation_not_empty",
          "该对话已有历史消息，请新建对话或创建分支后再更换 Agent。",
          409,
        );
      }
      await persistence.forInstance(actor.instanceId).execute(
        `update public.code_ui_sessions
            set agent_ref = $2, updated_at = now()
          where instance_id = :instance and id = $1 and deleted_at is null`,
        [conversationId, agentRef],
      );
      return {
        ...existing,
        agentRef,
        updatedAt: new Date().toISOString(),
      };
    },

    async recordAndResolveGroupMessage(actor, conversationId, input) {
      const group = await this.getConversation(actor, conversationId);
      if (group?.conversationKind !== "group") {
        throw new GroupChatError("not_found", "未找到对应群聊。", 404);
      }
      const adminRef = group.groupAdminAgentRef;
      if (!adminRef) {
        throw new GroupChatError("invalid_input", "群聊缺少管理员标识。", 400);
      }
      const explicitMentions = input.mentions?.length
        ? input.mentions
        : extractMemberMentionsFromText(input.content, group.groupMembers);
      const targets = resolveMentionedTargets({
        members: group.groupMembers,
        adminAgentRef: adminRef,
        ...(explicitMentions.length > 0 ? { mentions: explicitMentions } : {}),
      });
      const sendId = input.sendId?.trim() || `grp_${randomUUID()}`;
      const fingerprint = JSON.stringify({
        content: input.content,
        targets,
      });
      const candidateMessageId = randomUUID();
      const scoped = persistence.forInstance(actor.instanceId);
      const inserted = await scoped.queryOne<DispatchReceiptRow>(
        `insert into public.group_chat_dispatch_receipts (
           instance_id, conversation_id, send_id, fingerprint, message_id, targets
         ) values (:instance, $1, $2, $3, $4, $5::jsonb)
         on conflict (instance_id, conversation_id, send_id) do nothing
         returning message_id, send_id, fingerprint, targets`,
        [
          conversationId,
          sendId,
          fingerprint,
          candidateMessageId,
          JSON.stringify(targets),
        ],
      );
      if (!inserted) {
        const prior = await scoped.queryOne<DispatchReceiptRow>(
          `select message_id, send_id, fingerprint, targets
             from public.group_chat_dispatch_receipts
            where instance_id = :instance
              and conversation_id = $1
              and send_id = $2`,
          [conversationId, sendId],
        );
        if (!prior) {
          throw new GroupChatError(
            "idempotency_conflict",
            "无法确认幂等发送记录，请稍后重试。",
            409,
          );
        }
        if (prior.fingerprint !== fingerprint) {
          throw new GroupChatError(
            "idempotency_conflict",
            "同一 sendId 已绑定不同消息内容或目标成员。",
            409,
          );
        }
        return {
          id: prior.message_id,
          sendId: prior.send_id,
          targets: parseTargetRefs(prior.targets),
          replayed: true,
        };
      }
      await scoped.execute(
        `update public.code_ui_sessions set updated_at = now()
          where instance_id = :instance and id = $1 and deleted_at is null`,
        [conversationId],
      );
      return {
        id: inserted.message_id,
        sendId: inserted.send_id,
        targets: parseTargetRefs(inserted.targets),
        replayed: false,
      };
    },

    async deleteGroupChat(actor, conversationId) {
      const existing = await this.getConversation(actor, conversationId);
      if (!existing) return false;
      const scoped = persistence.forInstance(actor.instanceId);
      await scoped.execute(
        `update public.code_ui_sessions
            set deleted_at = now(),
                state = null,
                agent_ref = null,
                group_admin_agent_ref = null,
                group_members = '[]'::jsonb,
                parent_tool_call_id = null,
                updated_at = now()
          where instance_id = :instance
            and (id = $1 or root_session_id = $1)
            and deleted_at is null`,
        [conversationId],
      );
      await scoped.execute(
        `delete from public.group_chat_dispatch_receipts where instance_id = :instance and conversation_id = $1`,
        [conversationId],
      );
      await scoped.execute(
        `delete from public.agent_team_tasks where instance_id = :instance and root_task_id = $1`,
        [conversationId],
      );
      await scoped.execute(
        `delete from public.agent_team_messages where instance_id = :instance and root_task_id = $1`,
        [conversationId],
      );
      return true;
    },

    async updateGroupChat(actor, conversationId, patch) {
      const scoped = persistence.forInstance(actor.instanceId);
      const existing = await scoped.queryOne<SessionRow>(
        `select id, project_id, state, conversation_kind, agent_ref, group_admin_agent_ref, group_members, pinned, archived, unread_at, updated_at
           from public.code_ui_sessions
          where instance_id = :instance
            and id = $1
            and deleted_at is null`,
        [conversationId],
      );
      if (!existing) return null;

      const sets: string[] = [];
      const params: unknown[] = [conversationId];
      const pushParam = (value: unknown) => {
        params.push(value);
        return `$${params.length}`;
      };

      if (patch.title !== undefined) {
        const nextTitle = patch.title.trim();
        const nextState = existing.state
          ? structuredClone(existing.state)
          : ({} as Partial<CodeUiConversationState> & { title?: string });
        nextState.title = nextTitle;
        const rootSnapshot = nextState.snapshots?.find(
          (item) => item.sessionId === conversationId,
        );
        if (rootSnapshot) {
          rootSnapshot.meta.title = nextTitle;
          rootSnapshot.meta.titleSource = "custom";
        }
        sets.push(`state = ${pushParam(JSON.stringify(nextState))}::jsonb`);
      }

      if (patch.pinned !== undefined) {
        const p = pushParam(patch.pinned);
        sets.push(`pinned = ${p}`);
        if (Boolean(existing.pinned) !== patch.pinned) {
          sets.push(`pin_revision = pin_revision + 1`);
        }
      }

      if (patch.archived !== undefined) {
        sets.push(`archived = ${pushParam(patch.archived)}`);
      }

      if (patch.unread !== undefined) {
        if (patch.unread) {
          const nowMs = Date.now();
          const p = pushParam(nowMs);
          sets.push(`unread_at = ${p}`);
          sets.push(`last_unread_at = greatest(last_unread_at, ${p})`);
        } else {
          sets.push(`unread_at = null`);
        }
      }

      if (sets.length === 0) return toSummary(existing);

      const updated = await scoped.queryOne<SessionRow>(
        `update public.code_ui_sessions
            set ${sets.join(", ")}
          where instance_id = :instance
            and id = $1
            and deleted_at is null
          returning id, project_id, state, conversation_kind, agent_ref, group_admin_agent_ref, group_members, pinned, archived, unread_at, updated_at`,
        params,
      );
      return updated ? toSummary(updated) : null;
    },
  };
}
