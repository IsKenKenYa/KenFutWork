import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";

/**
 * MausBot 本地 HTTP 适配（M3 主输入框切换 agent 的宿主侧接入）。
 *
 * 只通过 MausBot 自己的本机 HTTP API 读取 Bot 列表、发送消息与读取会话；
 * 令牌来自 MausBot 插件存储（`openmausbotToken`），只在请求头中使用，不进入
 * 日志、错误文本、事件与模型输入。MausBot 未启动 / 未安装插件时给出可读错误，
 * 不阻断宿主启动。
 */

export const MAUSBOT_PLUGIN_NAME = "kenfutwork-mausbot";
export const MAUSBOT_TOKEN_STORAGE_KEY = "openmausbotToken";
export const MAUSBOT_DEFAULT_ORIGIN = "http://127.0.0.1:8799";
const MAUSBOT_PROBE_ORIGINS = [
  MAUSBOT_DEFAULT_ORIGIN,
  "http://127.0.0.1:18799",
  "http://127.0.0.1:28799",
] as const;
/** 本地集成 HTTP 超时（非 Agent 治理项；只限制单次控制请求，不限制 Bot 轮次时长）。 */
const MAUSBOT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_ERROR_BODY_CHARS = 300;

export interface MausbotBot {
  id: string;
  name: string;
  title: string;
  description: string;
  threadId: string | null;
  busy: boolean;
  activity: string | null;
}

export interface MausbotMessage {
  key: string;
  id: string | null;
  role: string;
  kind: string;
  text: string;
  at: string | null;
}

export interface MausbotSession {
  listBots(signal?: AbortSignal): Promise<MausbotBot[]>;
  getThreadMessages(
    threadId: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<MausbotMessage[]>;
  getThreadJobState(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<string | null>;
  sendBotMessage(input: {
    botId: string;
    text: string;
    threadId: string;
    sendId: string;
    signal?: AbortSignal;
  }): Promise<void>;
  interruptBot(input: {
    botId: string;
    threadId: string;
    signal?: AbortSignal;
  }): Promise<void>;
}

export interface MausbotClient {
  /** 当前实例可选的 MausBot Bot 列表；插件未安装/停用时返回空数组。 */
  listAgents(instanceId: string, signal?: AbortSignal): Promise<MausbotBot[]>;
  connect(instanceId: string, signal?: AbortSignal): Promise<MausbotSession>;
}

export interface MausbotClientOptions {
  plugins: PluginRegistryService;
  fetchImpl?: typeof fetch;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function mapBot(value: unknown): MausbotBot | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  if (!record || !id) return null;
  const name = asString(record.name) ?? id;
  return {
    id,
    name,
    title: asString(record.title) ?? "",
    description: asString(record.description) ?? "",
    threadId: asString(record.threadId),
    busy: record.busy === true,
    activity: asString(record.activity),
  };
}

function mapMessage(value: unknown, index: number): MausbotMessage | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const role = asString(record.role) ?? "";
  const kind = asString(record.kind) ?? "";
  const text = typeof record.text === "string" ? record.text : "";
  const at = asString(record.at);
  const key =
    id ?? `#${index}:${at ?? ""}:${role}:${kind}:${text.slice(0, 64)}`;
  return { key, id, role, kind, text, at };
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

export function createMausbotClient(
  options: MausbotClientOptions,
): MausbotClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { plugins } = options;

  async function pluginEntry() {
    const entries = await plugins.list();
    return (
      entries.find(
        (entry) =>
          entry.name === MAUSBOT_PLUGIN_NAME &&
          entry.installed &&
          entry.enabled,
      ) ?? null
    );
  }

  async function readToken(pluginId: string, instanceId: string) {
    const raw = await plugins.readPluginStorageValue({
      pluginId,
      instanceId,
      key: MAUSBOT_TOKEN_STORAGE_KEY,
    });
    const trimmed = raw?.trim() ?? "";
    return trimmed === "" ? null : trimmed;
  }

  async function requestJson(
    baseUrl: string,
    path: string,
    input: {
      method?: string;
      body?: unknown;
      token?: string | null;
      signal?: AbortSignal | undefined;
    } = {},
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(MAUSBOT_REQUEST_TIMEOUT_MS);
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout;
    const headers: Record<string, string> = {};
    if (input.body !== undefined) headers["content-type"] = "application/json";
    if (input.token) headers.authorization = `Bearer ${input.token}`;
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: input.method ?? "GET",
        headers,
        ...(input.body !== undefined
          ? { body: JSON.stringify(input.body) }
          : {}),
        signal,
      });
    } catch (error) {
      if (input.signal?.aborted) throw error;
      if (isAbortError(error)) {
        throw new Error(`MausBot 请求超时（${baseUrl}）。`);
      }
      throw new Error(
        `无法连接本机 MausBot（${baseUrl}）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const text = await response.text().catch(() => "");
    let payload: unknown = null;
    if (text.trim()) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          input.token
            ? "MausBot 拒绝了请求，请在侧边栏「MausBot 团队」面板检查令牌。"
            : "MausBot 需要配对令牌，请在侧边栏「MausBot 团队」面板填写令牌。",
        );
      }
      const detail = text.trim().slice(0, MAX_ERROR_BODY_CHARS);
      throw new Error(
        `MausBot 请求失败（HTTP ${response.status}${detail ? `：${detail}` : ""}）。`,
      );
    }
    return payload;
  }

  async function healthApp(baseUrl: string, token: string | null) {
    try {
      const payload = await requestJson(baseUrl, "/api/health", { token });
      const record = asRecord(payload);
      return record?.app === "openmausbot";
    } catch {
      return false;
    }
  }

  async function resolveBaseUrl(token: string | null): Promise<string> {
    // 带令牌时不跨端口探测，避免把凭据发给其它本机进程；默认端口 8799 由 MausBot serve 使用。
    if (token) {
      if (await healthApp(MAUSBOT_DEFAULT_ORIGIN, token))
        return MAUSBOT_DEFAULT_ORIGIN;
      throw new Error(
        `无法连接本机 MausBot（${MAUSBOT_DEFAULT_ORIGIN}）。请确认已运行 openmausbot serve。`,
      );
    }
    for (const origin of MAUSBOT_PROBE_ORIGINS) {
      if (await healthApp(origin, null)) return origin;
    }
    throw new Error(
      "未发现本机 MausBot 服务（已尝试 8799 / 18799 / 28799）。请先启动 MausBot。",
    );
  }

  async function openSession(
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<{ baseUrl: string; token: string | null }> {
    const entry = await pluginEntry();
    if (!entry) throw new Error("MausBot 插件未安装或未启用。");
    const token = await readToken(entry.id, instanceId);
    const baseUrl = await resolveBaseUrl(token);
    if (signal?.aborted) throw new Error("MausBot 请求已取消。");
    return { baseUrl, token };
  }

  async function listBotsFrom(
    baseUrl: string,
    token: string | null,
    signal?: AbortSignal,
  ): Promise<MausbotBot[]> {
    const payload = await requestJson(baseUrl, "/api/bots?messages=0", {
      token,
      signal,
    });
    const bots = asRecord(payload)?.bots;
    if (!Array.isArray(bots)) return [];
    return bots
      .map((bot) => mapBot(bot))
      .filter((bot): bot is MausbotBot => bot !== null);
  }

  async function connect(
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<MausbotSession> {
    const { baseUrl, token } = await openSession(instanceId, signal);
    return {
      listBots: (requestSignal) =>
        listBotsFrom(baseUrl, token, requestSignal ?? signal),
      async getThreadMessages(threadId, limit, requestSignal) {
        const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
        const payload = await requestJson(
          baseUrl,
          `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${bounded}`,
          { token, signal: requestSignal ?? signal },
        );
        const messages = asRecord(payload)?.messages;
        if (!Array.isArray(messages)) return [];
        return messages
          .map((message, index) => mapMessage(message, index))
          .filter((message): message is MausbotMessage => message !== null);
      },
      async getThreadJobState(threadId, requestSignal) {
        try {
          const payload = await requestJson(
            baseUrl,
            `/api/threads/${encodeURIComponent(threadId)}/job?scope=turn`,
            { token, signal: requestSignal ?? signal },
          );
          return asString(asRecord(payload)?.state);
        } catch {
          return null;
        }
      },
      async sendBotMessage(input) {
        await requestJson(
          baseUrl,
          `/api/bots/${encodeURIComponent(input.botId)}/messages`,
          {
            method: "POST",
            token,
            signal: input.signal ?? signal,
            body: {
              text: input.text,
              threadId: input.threadId,
              sendId: input.sendId,
            },
          },
        );
      },
      async interruptBot(input) {
        await requestJson(
          baseUrl,
          `/api/bots/${encodeURIComponent(input.botId)}/interrupt`,
          {
            method: "POST",
            token,
            signal: input.signal ?? signal,
            body: { threadId: input.threadId },
          },
        );
      },
    };
  }

  return {
    async listAgents(instanceId, signal) {
      const entry = await pluginEntry();
      if (!entry) return [];
      const token = await readToken(entry.id, instanceId);
      const baseUrl = await resolveBaseUrl(token);
      return listBotsFrom(baseUrl, token, signal);
    },
    connect,
  };
}
