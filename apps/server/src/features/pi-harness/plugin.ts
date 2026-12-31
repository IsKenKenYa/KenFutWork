import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type CliDriverPreference,
  type HarnessAuthMode,
} from "@kenfutwork/shared";
import type { AcpHostProvider } from "../../agent/harness/acp-client.js";
import { findLocalCli } from "../../agent/harness/cli-detection.js";
import {
  createPiRpcHarnessProvider,
  PI_RPC_HARNESS_ID,
} from "../../agent/harness/pi-rpc.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import type { PluginDefinition } from "../../kernel/types.js";
import { ClientFacingRunError } from "../../utils/error-sanitizer.js";
import { localAgentHostProvider } from "../local-agents/plugin.js";

const PI_NATIVE_API_KEY_ENVS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
] as const;

export function isPiSignedIn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (PI_NATIVE_API_KEY_ENVS.some((key) => Boolean(env[key]?.trim()))) {
    return true;
  }
  const home = env.USERPROFILE || env.HOME || homedir();
  const piDir = env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent");
  return (
    existsSync(join(piDir, "auth.json")) ||
    existsSync(join(piDir, "models.json"))
  );
}

/**
 * 第二个可选 Harness：Pi RPC。
 *
 * 与其他本机 CLI 驱动保持统一配置形态：支持「自带配置」与「KenFutWork 模型」
 * 双模式切换、自定义程序路径与独立模型目录注入，工具调用回到宿主端口。
 */
export function createPiRpcHarnessPlugin(options?: {
  command?: string;
  env?: NodeJS.ProcessEnv;
}): PluginDefinition {
  return {
    name: "pi-rpc-harness",
    inject: ["capabilities"],
    apply(ctx) {
      const capabilities = {
        context: "host" as const,
        compaction: false,
        branch: true,
        subagents: false,
        nativeTools: false,
      };
      const tryGet =
        typeof ctx.tryGet === "function"
          ? ctx.tryGet.bind(ctx)
          : () => undefined;

      const resolveRuntimeAuth = async (
        instanceId: string | undefined,
      ): Promise<{
        preference?: CliDriverPreference;
        authMode: HarnessAuthMode;
        hostProvider?: AcpHostProvider;
        cacheTtlMs: number;
      }> => {
        const settingsService = tryGet("settings");
        const modelProvidersService = tryGet("modelProviders");
        if (!instanceId || !settingsService) {
          return {
            authMode: "native",
            cacheTtlMs: AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs,
          };
        }
        const settings = await settingsService
          .getInstanceSettings({ instanceId, accessClientId: null }, instanceId)
          .catch(() => null);
        const preference = settings?.cliDriverPreferences?.[PI_RPC_HARNESS_ID];
        const authMode: HarnessAuthMode = preference?.authMode ?? "native";
        let hostProvider: AcpHostProvider | undefined;
        if (
          authMode === "host-provider" &&
          preference?.providerInstanceId &&
          modelProvidersService
        ) {
          const credentials = await modelProvidersService
            .resolveCredentials(
              { instanceId, accessClientId: null },
              preference.providerInstanceId,
              preference.model?.trim(),
            )
            .catch(() => null);
          if (credentials) {
            hostProvider = localAgentHostProvider(
              PI_RPC_HARNESS_ID,
              credentials,
              preference.model?.trim(),
            );
          }
        }
        return {
          ...(preference ? { preference } : {}),
          authMode,
          ...(hostProvider ? { hostProvider } : {}),
          cacheTtlMs:
            settings?.cliDriverProbeCacheTtlMs ??
            AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs,
        };
      };

      const provider = createPiRpcHarnessProvider(
        {
          ...(options?.command ? { command: options.command } : {}),
          ...(options?.env ? { env: options.env } : {}),
        },
        async (context) => {
          const auth = await resolveRuntimeAuth(context.instanceId);
          if (auth.authMode === "host-provider" && !auth.hostProvider) {
            throw new ClientFacingRunError(
              "请在智能体设置中为 Pi 选择可用的对话模型或自带配置。",
            );
          }
          return {
            authMode: auth.authMode,
            ...(auth.preference?.cliPath
              ? { explicitCliPath: auth.preference.cliPath }
              : {}),
            ...(auth.preference?.model ? { model: auth.preference.model } : {}),
            ...(auth.hostProvider ? { hostProvider: auth.hostProvider } : {}),
            ...(options?.env ? { env: options.env } : {}),
          };
        },
      );

      const registered: RegisteredHarnessProvider = {
        id: PI_RPC_HARNESS_ID,
        displayName: "Pi",
        iconKind: "pi",
        authModes: ["native", "host-provider"],
        capabilities: provider.capabilities ?? capabilities,
        provider,
        async listAgents({ instanceId }) {
          const auth = await resolveRuntimeAuth(instanceId);
          const explicitPath =
            auth.preference?.cliPath ??
            (options?.command?.includes("/") || options?.command?.includes("\\")
              ? options.command
              : undefined);
          const detected = await findLocalCli({
            names: [options?.command?.trim() || "pi"],
            ...(explicitPath ? { explicitPath } : {}),
            probeVersion: true,
            cacheTtlMs: auth.cacheTtlMs,
            env: options?.env ?? process.env,
          });
          const signedIn =
            auth.authMode === "host-provider"
              ? Boolean(auth.hostProvider)
              : isPiSignedIn(options?.env ?? process.env);
          const available = Boolean(detected) && signedIn;
          return [
            {
              id: PI_RPC_HARNESS_ID,
              agentRef: PI_RPC_HARNESS_ID,
              providerId: PI_RPC_HARNESS_ID,
              displayName: "Pi",
              iconKind: "pi",
              capabilities: provider.capabilities ?? capabilities,
              authMode: auth.authMode,
              authModes: ["native", "host-provider"],
              available,
              signedIn,
              supportsDirectInvocation: available,
              ...(!detected
                ? { unavailableReason: "未安装 Pi CLI" }
                : !signedIn
                  ? {
                      unavailableReason:
                        auth.authMode === "host-provider"
                          ? "请在智能体设置中选择可用的 KenFutWork 模型。"
                          : "请先完成 Pi 模型配置，或改用 KenFutWork 模型。",
                    }
                  : {}),
              ...(detected?.version ? { version: detected.version } : {}),
              ...(detected?.binaryPath
                ? { binaryPath: detected.binaryPath }
                : {}),
            },
          ];
        },
      };
      return ctx
        .get("capabilities")
        .register<RegisteredHarnessProvider>(
          AGENT_HARNESS_PROVIDER_CAPABILITY,
          { id: registered.id, value: registered },
        );
    },
  };
}
