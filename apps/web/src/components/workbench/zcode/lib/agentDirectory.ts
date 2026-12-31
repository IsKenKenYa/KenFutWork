import type {
  CliDriverPreference,
  GroupChatCreateRequest,
  GroupChatSummary,
  GroupChatUpdateRequest,
  GroupMember,
  HarnessIconKind,
  ProviderChatApi,
  ProviderInstanceModel,
  ProviderInstanceResponse,
  RegisteredHarnessProviderSummary,
} from "@kenfutwork/shared";
import {
  groupChatListResponseSchema,
  groupChatSummarySchema,
  harnessProviderListResponseSchema,
  localAgentChatApis,
  providerInstanceListResponseSchema,
} from "@kenfutwork/shared";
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
  options?: { refresh?: boolean },
): Promise<RegisteredHarnessProviderSummary[]> {
  const path = options?.refresh
    ? "/api/instance/harness-providers?refresh=1"
    : "/api/instance/harness-providers";
  const response = await fetchImpl(apiUrl(path), {
    credentials: "include",
  });
  if (!response.ok) return [];
  const data = (await response.json()) as unknown;
  const parsed = harnessProviderListResponseSchema.safeParse(data);
  return parsed.success ? parsed.data.providers : [];
}

/** 判定一个「待登录」智能体是否已安装且支持直接切换为 KenFutWork 内置模型。 */
export function canSwitchNeedsLoginToHostProvider(
  agent: RegisteredHarnessProviderSummary,
): boolean {
  return (
    agent.available === false &&
    Boolean(agent.binaryPath?.trim()) &&
    Boolean(agent.authModes?.includes("host-provider"))
  );
}

/** 判定智能体是否可在单聊或群聊选择器中被选中（可用，或已安装且可切为 KenFutWork 模型）。 */
export function isSelectableWorkbenchAgent(
  agent: RegisteredHarnessProviderSummary,
): boolean {
  return agent.available !== false || canSwitchNeedsLoginToHostProvider(agent);
}

function resolveModelChatApi(
  instance: ProviderInstanceResponse,
  model: ProviderInstanceModel,
): ProviderChatApi | null {
  if (model.chatApi) {
    const switchesProtocol =
      (model.chatApi === "anthropic" && instance.protocol !== "anthropic") ||
      ((model.chatApi === "completions" || model.chatApi === "responses") &&
        instance.protocol !== "openai-compatible");
    if (switchesProtocol && !instance.compat?.endpoints?.[model.chatApi]) {
      return null;
    }
    return model.chatApi;
  }
  if (instance.protocol === "anthropic") return "anthropic";
  if (instance.protocol === "openai-compatible") {
    return instance.compat?.chatApi === "responses"
      ? "responses"
      : "completions";
  }
  return null;
}

function pickCompatibleHostModel(
  driverKey: string,
  instances: readonly ProviderInstanceResponse[],
  defaultModelRef?: string,
): { providerInstanceId: string; model: string; label: string } | null {
  const candidates: Array<{
    providerInstanceId: string;
    model: string;
    label: string;
    hasCredential: boolean;
  }> = [];
  for (const instance of instances) {
    if (instance.enabled === false) continue;
    const hasHeaders = instance.headerKeys.length > 0;
    const allowed = localAgentChatApis(driverKey, hasHeaders);
    if (allowed.length === 0) continue;
    for (const model of instance.models) {
      if (model.capability !== "chat" || model.enabled === false) continue;
      const api = resolveModelChatApi(instance, model);
      if (!api || !allowed.includes(api)) continue;
      candidates.push({
        providerInstanceId: instance.id,
        model: model.id,
        label: `${instance.name || instance.id} / ${model.name || model.id}`,
        hasCredential: instance.hasCredential,
      });
    }
  }
  if (candidates.length === 0) return null;
  const trimmedDefault = defaultModelRef?.trim() ?? "";
  if (trimmedDefault) {
    const colon = trimmedDefault.indexOf(":");
    const defInst = colon > 0 ? trimmedDefault.slice(0, colon) : "";
    const defModel = colon > 0 ? trimmedDefault.slice(colon + 1) : "";
    const exact = candidates.find(
      (item) =>
        item.hasCredential &&
        item.providerInstanceId === defInst &&
        item.model === defModel,
    );
    if (exact) return exact;
  }
  return candidates.find((item) => item.hasCredential) ?? candidates[0] ?? null;
}

/**
 * 将支持宿主模型注入的「待登录」智能体一键切换为 KenFutWork 模型，
 * 优先绑定当前默认对话模型，其次选用首个兼容且已配密钥的供应商模型。
 */
export async function enableHostProviderForAgent(
  agent: RegisteredHarnessProviderSummary,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; modelLabel: string } | { ok: false; message: string }> {
  const driverKey =
    agent.providerId?.trim() ||
    (agent.agentRef ?? agent.id).split(":")[0] ||
    "";
  if (!driverKey || !agent.authModes?.includes("host-provider")) {
    return {
      ok: false,
      message: `${agent.displayName} 暂不支持切换为 KenFutWork 模型，请先完成自带配置登录。`,
    };
  }
  const [settingsRes, instancesRes] = await Promise.all([
    fetchImpl(apiUrl("/api/instance/settings"), { credentials: "include" }),
    fetchImpl(apiUrl("/api/provider-instances"), { credentials: "include" }),
  ]);
  if (!settingsRes.ok || !instancesRes.ok) {
    return { ok: false, message: "读取模型设置失败，请稍后重试。" };
  }
  const settingsBody = (await settingsRes.json().catch(() => null)) as {
    settings?: {
      defaultModel?: string;
      cliDriverPreferences?: Record<string, CliDriverPreference>;
    };
  } | null;
  const instancesParsed = providerInstanceListResponseSchema.safeParse(
    await instancesRes.json().catch(() => null),
  );
  const instances = instancesParsed.success
    ? instancesParsed.data.instances
    : [];
  const chosen = pickCompatibleHostModel(
    driverKey,
    instances,
    settingsBody?.settings?.defaultModel,
  );
  if (!chosen) {
    return {
      ok: false,
      message: `未找到与 ${agent.displayName} 兼容的 KenFutWork 对话模型，请先在「设置 → 模型设置」中配置供应商。`,
    };
  }
  const existingPrefs = settingsBody?.settings?.cliDriverPreferences ?? {};
  const prevPref = existingPrefs[driverKey];
  const nextPref: CliDriverPreference = {
    ...(prevPref?.cliPath ? { cliPath: prevPref.cliPath } : {}),
    ...(prevPref?.args ? { args: prevPref.args } : {}),
    authMode: "host-provider",
    providerInstanceId: chosen.providerInstanceId,
    model: chosen.model,
  };
  const patchRes = await fetchImpl(apiUrl("/api/instance/settings"), {
    method: "PATCH",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      cliDriverPreferences: {
        ...existingPrefs,
        [driverKey]: nextPref,
      },
    }),
  });
  if (!patchRes.ok) {
    const errBody = (await patchRes.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return {
      ok: false,
      message:
        errBody?.error?.message ??
        `切换 ${agent.displayName} 为 KenFutWork 模型失败。`,
    };
  }
  return { ok: true, modelLabel: chosen.label };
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
    antigravity: "Google Antigravity",
    pi: "Pi",
    grok: "Grok",
    gemini: "Gemini CLI",
    qwen: "Qwen",
    kimi: "Kimi Code",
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
