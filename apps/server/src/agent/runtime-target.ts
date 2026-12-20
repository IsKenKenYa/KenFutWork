import {
  type AgentExecutionTarget,
  type AgentRuntimeTargetDescriptor,
  type CanvasStorageDriver,
  type CloudAgentProtocol,
  type RuntimeCapabilitiesResponse,
  type RuntimeDeploymentMode,
  runtimeCapabilitiesResponseSchema,
} from "@kenfutwork/shared";
import { z } from "zod";

const DEFAULT_CLOUD_AGENT_PROTOCOL: CloudAgentProtocol = "kenfut-agent-v1";
const DEFAULT_CLOUD_AGENT_TIMEOUT_MS = 30_000;
const MAX_ERROR_BODY_LENGTH = 500;

const cloudAgentRunResponseSchema = z.object({
  runId: z.string().min(1),
  status: z.enum(["accepted", "completed", "failed"]),
  outputText: z.string().optional(),
  error: z.string().optional(),
});

export interface CloudAgentRunRequest {
  prompt: string;
  sessionId?: string;
  projectId?: string;
  canvasId?: string;
  model?: string;
  metadata?: Record<string, unknown>;
  signal?: AbortSignal;
}

export type CloudAgentRunResponse = z.infer<typeof cloudAgentRunResponseSchema>;

export interface AgentExecutionTargetProvider {
  readonly target: AgentExecutionTarget;
  readonly label: string;
  isAvailable(): boolean;
  describe(): AgentRuntimeTargetDescriptor;
  dispatchRemoteRun?(
    input: CloudAgentRunRequest,
  ): Promise<CloudAgentRunResponse>;
}

export interface CloudAgentTargetProviderOptions {
  endpointUrl?: string;
  apiKey?: string;
  protocol?: CloudAgentProtocol;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface AgentRuntimeRegistryOptions {
  deploymentMode?: RuntimeDeploymentMode;
  storageDriver?: CanvasStorageDriver;
  local?: AgentExecutionTargetProvider;
  cloud?: AgentExecutionTargetProvider;
}

export interface AgentRuntimeRegistry {
  resolveTarget(preferred?: AgentExecutionTarget): AgentExecutionTarget;
  getProvider(target: AgentExecutionTarget): AgentExecutionTargetProvider;
  listTargets(): AgentRuntimeTargetDescriptor[];
  getRuntimeCapabilities(): RuntimeCapabilitiesResponse;
}

function validateEndpointUrl(rawUrl: string | undefined): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`云端 Agent endpointUrl 不是合法 URL：${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `云端 Agent endpointUrl 仅支持 http 或 https 协议，当前为：${parsed.protocol}`,
    );
  }
  return parsed.toString();
}

/** 创建本地 Agent 执行目标（默认始终可用，零额外运行时开销）。 */
export function createLocalAgentTargetProvider(): AgentExecutionTargetProvider {
  return {
    target: "local",
    label: "本地 Agent",
    isAvailable: () => true,
    describe: () => ({
      target: "local",
      label: "本地 Agent",
      available: true,
    }),
  };
}

/** 创建云端 Agent 执行目标（未配置时 Fail-Loud，不静默伪装成功）。 */
export function createCloudAgentTargetProvider(
  options: CloudAgentTargetProviderOptions = {},
): AgentExecutionTargetProvider {
  const endpointUrl = validateEndpointUrl(options.endpointUrl);
  const apiKey = options.apiKey?.trim() || undefined;
  const protocol = options.protocol ?? DEFAULT_CLOUD_AGENT_PROTOCOL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLOUD_AGENT_TIMEOUT_MS;

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`云端 Agent timeoutMs 必须是正数，当前为：${timeoutMs}`);
  }

  return {
    target: "cloud",
    label: "云端 Agent",
    isAvailable: () => Boolean(endpointUrl),
    describe: () => ({
      target: "cloud",
      label: "云端 Agent",
      available: Boolean(endpointUrl),
      protocol,
      endpointConfigured: Boolean(endpointUrl),
    }),
    async dispatchRemoteRun(
      input: CloudAgentRunRequest,
    ): Promise<CloudAgentRunResponse> {
      if (!endpointUrl) {
        throw new Error("云端 Agent 尚未配置 endpointUrl，无法派发远程执行");
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`云端 Agent 请求超时（${timeoutMs}ms）`));
      }, timeoutMs);

      const handleExternalAbort = () => {
        controller.abort(
          input.signal?.reason ?? new Error("云端 Agent 请求已取消"),
        );
      };

      if (input.signal) {
        if (input.signal.aborted) {
          handleExternalAbort();
        } else {
          input.signal.addEventListener("abort", handleExternalAbort, {
            once: true,
          });
        }
      }

      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const body = {
        protocol,
        prompt: input.prompt,
        ...(input.sessionId !== undefined
          ? { sessionId: input.sessionId }
          : {}),
        ...(input.projectId !== undefined
          ? { projectId: input.projectId }
          : {}),
        ...(input.canvasId !== undefined ? { canvasId: input.canvasId } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      };

      try {
        const response = await fetchImpl(endpointUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const detail = (await response.text().catch(() => ""))
            .trim()
            .slice(0, MAX_ERROR_BODY_LENGTH);
          throw new Error(
            detail
              ? `云端 Agent 请求失败（HTTP ${response.status}）：${detail}`
              : `云端 Agent 请求失败（HTTP ${response.status}）`,
          );
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new Error("云端 Agent 响应不是合法 JSON");
        }

        const parsed = cloudAgentRunResponseSchema.safeParse(payload);
        if (!parsed.success) {
          throw new Error("云端 Agent 响应结构不符合约定");
        }
        return parsed.data;
      } catch (error) {
        if (timedOut) {
          throw new Error(`云端 Agent 请求超时（${timeoutMs}ms）`, {
            cause: error,
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
        if (input.signal) {
          input.signal.removeEventListener("abort", handleExternalAbort);
        }
      }
    },
  };
}

/** 创建双运行 Agent 执行目标注册表（默认本地优先）。 */
export function createAgentRuntimeRegistry(
  options: AgentRuntimeRegistryOptions = {},
): AgentRuntimeRegistry {
  const deploymentMode: RuntimeDeploymentMode =
    options.deploymentMode ?? "local";
  const storageDriver: CanvasStorageDriver =
    options.storageDriver ?? "local-folder";
  const local = options.local ?? createLocalAgentTargetProvider();
  const cloud = options.cloud ?? createCloudAgentTargetProvider();
  const providers: readonly AgentExecutionTargetProvider[] = [local, cloud];
  const providerMap = new Map<
    AgentExecutionTarget,
    AgentExecutionTargetProvider
  >([
    ["local", local],
    ["cloud", cloud],
  ]);

  const getProvider = (
    target: AgentExecutionTarget,
  ): AgentExecutionTargetProvider => {
    const provider = providerMap.get(target);
    if (!provider) {
      throw new Error(`未注册的 Agent 执行目标：${target}`);
    }
    return provider;
  };

  const resolveTarget = (
    preferred?: AgentExecutionTarget,
  ): AgentExecutionTarget => {
    const target: AgentExecutionTarget = preferred ?? "local";
    const provider = getProvider(target);
    if (!provider.isAvailable()) {
      if (target === "cloud") {
        throw new Error("云端 Agent 尚未配置，无法使用云端执行目标");
      }
      throw new Error(`Agent 执行目标不可用：${target}`);
    }
    return target;
  };

  const listTargets = (): AgentRuntimeTargetDescriptor[] =>
    providers.map((provider) => provider.describe());

  const getRuntimeCapabilities = (): RuntimeCapabilitiesResponse => {
    const targets = listTargets();
    const supportedAgentTargets = targets
      .filter((item) => item.available)
      .map((item) => item.target);
    const defaultAgentTarget: AgentExecutionTarget =
      deploymentMode === "cloud" && cloud.isAvailable() ? "cloud" : "local";
    const cloudDescriptor = cloud.describe();

    return runtimeCapabilitiesResponseSchema.parse({
      deploymentMode,
      defaultAgentTarget,
      supportedAgentTargets,
      targets,
      storageDriver,
      cloudAgentConfigured: Boolean(
        cloudDescriptor.endpointConfigured ?? cloudDescriptor.available,
      ),
    });
  };

  return {
    resolveTarget,
    getProvider,
    listTargets,
    getRuntimeCapabilities,
  };
}
