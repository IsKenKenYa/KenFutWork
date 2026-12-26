import type {
  GroupChatCreateRequest,
  GroupChatSummary,
  GroupChatUpdateRequest,
  GroupMember,
  HarnessIconKind,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import {
  extractMemberMentionsFromText,
  groupChatListResponseSchema,
  groupChatSummarySchema,
  harnessProviderListResponseSchema,
} from "@kenfutwork/shared";
import type { ConversationSnapshot } from "@zcode/shared/zcode-protocol-v4";
import { getSurfaceApiBase } from "@zui/host/surfaceApi.js";

function resolveApiBase(): string {
  if (typeof getSurfaceApiBase === "function") {
    try {
      const surfaceBase = getSurfaceApiBase();
      if (surfaceBase) return surfaceBase.replace(/\/$/u, "");
    } catch {
      /* 测试环境未挂载 window 时回退 */
    }
  }
  const configured =
    typeof process !== "undefined"
      ? process.env?.NEXT_PUBLIC_SERVER_BASE_URL
      : undefined;
  if (configured !== undefined) return configured.trim().replace(/\/$/u, "");
  return "";
}

function apiUrl(path: string): string {
  const base = resolveApiBase();
  return base ? `${base}${path}` : path;
}

/** 读取已注册的 Harness 驱动与本机可用 Agent 清单。 */
export async function fetchAvailableAgents(
  fetchImpl: typeof fetch = fetch,
): Promise<RegisteredHarnessProviderSummary[]> {
  const response = await fetchImpl(apiUrl("/api/instance/harness-providers"), {
    credentials: "include",
  });
  if (!response.ok) return [];
  const data = (await response.json()) as unknown;
  const parsed = harnessProviderListResponseSchema.safeParse(data);
  return parsed.success ? parsed.data.providers : [];
}

/** 读取普通单 Agent 对话与多 Agent 群聊（按更新时间倒序）。 */
export async function fetchAgentConversations(
  fetchImpl: typeof fetch = fetch,
): Promise<GroupChatSummary[]> {
  const response = await fetchImpl(apiUrl("/api/conversations/agents"), {
    credentials: "include",
  });
  if (!response.ok) return [];
  const data = (await response.json()) as unknown;
  const parsed = groupChatListResponseSchema.safeParse(data);
  return parsed.success ? parsed.data.conversations : [];
}

/** 在空白单人对话上绑定或更新 agentRef；非空对话后端返回 409。 */
export async function updateConversationAgent(
  conversationId: string,
  agentRef: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { ok: true; conversation: GroupChatSummary }
  | { ok: false; status: number; message: string }
> {
  const response = await fetchImpl(
    apiUrl(`/api/conversations/${encodeURIComponent(conversationId)}/agent`),
    {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentRef }),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return {
      ok: false,
      status: response.status,
      message: body?.error?.message ?? "更新对话智能体失败",
    };
  }
  const parsed = groupChatSummarySchema.safeParse(await response.json());
  if (!parsed.success) {
    return { ok: false, status: 500, message: "响应格式无效" };
  }
  return { ok: true, conversation: parsed.data };
}

/** 创建多 Agent 群聊。 */
export async function createGroupChat(
  input: GroupChatCreateRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<
  { ok: true; group: GroupChatSummary } | { ok: false; message: string }
> {
  const response = await fetchImpl(apiUrl("/api/group-chats"), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { ok: false, message: body?.error?.message ?? "创建群聊失败" };
  }
  const parsed = groupChatSummarySchema.safeParse(await response.json());
  if (!parsed.success) {
    return { ok: false, message: "响应格式无效" };
  }
  return { ok: true, group: parsed.data };
}

/** 更新群聊置顶、重命名、归档或未读状态。 */
export async function updateGroupChat(
  conversationId: string,
  patch: GroupChatUpdateRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<
  { ok: true; group: GroupChatSummary } | { ok: false; message: string }
> {
  const response = await fetchImpl(
    apiUrl(`/api/group-chats/${encodeURIComponent(conversationId)}`),
    {
      method: "PATCH",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { ok: false, message: body?.error?.message ?? "更新群聊失败" };
  }
  const parsed = groupChatSummarySchema.safeParse(await response.json());
  if (!parsed.success) {
    return { ok: false, message: "响应格式无效" };
  }
  return { ok: true, group: parsed.data };
}

/** 删除多 Agent 群聊（服务端按墓碑规则清理状态、团队表与幂等回执）。 */
export async function deleteGroupChat(
  conversationId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const response = await fetchImpl(
    apiUrl(`/api/group-chats/${encodeURIComponent(conversationId)}`),
    {
      method: "DELETE",
      credentials: "include",
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { ok: false, message: body?.error?.message ?? "删除群聊失败" };
  }
  return { ok: true };
}

/** 发送群聊消息并按显式 `@成员` 或默认管理员触发分派。 */
export async function sendGroupChatMessage(
  conversationId: string,
  input: {
    content: string;
    mentions?: readonly string[];
    sendId?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<
  | {
      ok: true;
      id: string;
      sendId: string;
      targets: string[];
      replayed: boolean;
      runIds: string[];
    }
  | { ok: false; status: number; message: string }
> {
  const response = await fetchImpl(
    apiUrl(`/api/group-chats/${encodeURIComponent(conversationId)}/messages`),
    {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return {
      ok: false,
      status: response.status,
      message: body?.error?.message ?? "发送群聊消息失败",
    };
  }
  const data = (await response.json()) as {
    id: string;
    sendId: string;
    targets: string[];
    replayed: boolean;
    runIds?: string[];
  };
  return {
    ok: true,
    id: data.id,
    sendId: data.sendId,
    targets: data.targets,
    replayed: data.replayed,
    runIds: Array.isArray(data.runIds) ? data.runIds : [],
  };
}

export function resolveComposerTarget(
  sessionId: string | null | undefined,
  snapshot: Pick<ConversationSnapshot, "sessionId" | "meta"> | null,
  modelReady: boolean,
) {
  if (sessionId) {
    if (snapshot?.sessionId !== sessionId) return null;
    if (snapshot.meta.groupMembers) return "group";
  }
  return modelReady ? "single" : null;
}

/** 仅从输入框正文识别成员，引用的会话片段和网页内容不参与派发。 */
export function resolveGroupMentions(
  text: string,
  members: readonly GroupMember[],
  selected: readonly string[] = [],
) {
  return [
    ...new Set([...selected, ...extractMemberMentionsFromText(text, members)]),
  ];
}

/** 选中的成员只保存在标签里，手写的其他提及继续随正文发送。 */
export function pickGroupMention(
  text: string,
  selected: readonly string[],
  agentRef: string,
) {
  return {
    text: text.replace(/(?<!\S)@[^\s@]*$/u, ""),
    mentions: [...new Set([...selected, agentRef])],
  };
}

/** 按 `@` 后缀筛选群聊成员候选。 */
export function filterMentionCandidates(
  members: readonly GroupMember[],
  query: string,
): GroupMember[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...members];
  return members.filter(
    (member) =>
      member.displayName.toLowerCase().includes(needle) ||
      member.agentRef.toLowerCase().includes(needle),
  );
}

/** 标准图标分类对应的中文短标签。 */
export function resolveAgentIconLabel(iconKind: HarnessIconKind): string {
  const labels: Record<HarnessIconKind, string> = {
    "first-party": "内置",
    "claude-code": "Claude",
    codex: "Codex",
    opencode: "OpenCode",
    deepseek: "DeepSeek",
    "command-code": "CommandCode",
    antigravity: "反重力",
    pi: "Pi",
    grok: "Grok",
    gemini: "Gemini",
    qwen: "Qwen",
    kimi: "Kimi",
    kiro: "Kiro",
    qoder: "Qoder",
    cline: "Cline",
    copilot: "Copilot",
    devin: "Devin",
    droid: "Droid",
    hermes: "Hermes",
    "minimax-code": "MiniMax",
    "mistral-vibe": "Mistral",
    "muse-code": "Muse",
    omp: "OMP",
    acp: "通用",
    generic: "Agent",
  };
  return labels[iconKind] ?? "Agent";
}

/** 根据 agentRef 推断图标分类。 */
export function inferAgentIconKind(
  agentRef: string | null | undefined,
): HarnessIconKind {
  if (!agentRef || agentRef === "first-party") return "first-party";
  const prefix = agentRef.split(":")[0] ?? "";
  const valid: ReadonlySet<string> = new Set<HarnessIconKind>([
    "first-party",
    "claude-code",
    "codex",
    "opencode",
    "deepseek",
    "command-code",
    "antigravity",
    "pi",
    "grok",
    "gemini",
    "qwen",
    "kimi",
    "kiro",
    "qoder",
    "cline",
    "copilot",
    "devin",
    "droid",
    "hermes",
    "minimax-code",
    "mistral-vibe",
    "muse-code",
    "omp",
    "acp",
    "generic",
  ]);
  if (valid.has(prefix)) return prefix as HarnessIconKind;
  if (prefix === "pi-rpc") return "pi";
  if (prefix === "custom-acp") return "acp";
  return "generic";
}
