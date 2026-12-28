/**
 * 统一登记吸收自 OpenMausBot Apache-2.0（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * 排除 enterprise/ 与 @cursor/sdk 依赖）的全部本机 CLI Agent 驱动。
 */
import type {
  CliDriverPreference,
  HarnessAuthMode,
  HarnessIconKind,
} from "@kenfutwork/shared";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { ClientFacingRunError } from "../../../utils/error-sanitizer.js";
import type {
  HarnessAgentDescriptor,
  RegisteredHarnessProvider,
} from "../../provider-contract.js";
import {
  type AcpHostProvider,
  createAcpHarnessProvider,
  probeAcpDriverStatus,
} from "../acp-client.js";
import { findLocalCli } from "../cli-detection.js";
import { OPENMAUSBOT_ACP_SPECS } from "./acp-specs.js";
import {
  createClaudeCodeHarnessProvider,
  isClaudeCodeSignedIn,
} from "./claude-code.js";
import { createCodexHarnessProvider, isCodexSignedIn } from "./codex.js";
import { createMuseCodeHarnessProvider } from "./muse-code.js";

export interface LocalAgentRegistryDeps {
  readPreference?: (
    instanceId: string,
    driverId: string,
  ) => Promise<CliDriverPreference | undefined>;
  readHostProvider?: (
    instanceId: string,
    providerInstanceId: string,
    driverId: string,
    model?: string,
  ) => Promise<AcpHostProvider | undefined>;
  readCacheTtlMs?: (instanceId: string) => Promise<number>;
}

async function resolveRuntimeAuth(
  deps: LocalAgentRegistryDeps,
  instanceId: string | undefined,
  driverId: string,
): Promise<{
  preference?: CliDriverPreference;
  authMode: HarnessAuthMode;
  hostProvider?: AcpHostProvider;
}> {
  if (!instanceId || !deps.readPreference) {
    return { authMode: "native" };
  }
  const preference = await deps.readPreference(instanceId, driverId);
  const authMode: HarnessAuthMode = preference?.authMode ?? "native";
  let hostProvider: AcpHostProvider | undefined;
  if (
    authMode === "host-provider" &&
    preference?.providerInstanceId &&
    deps.readHostProvider
  ) {
    hostProvider = await deps.readHostProvider(
      instanceId,
      preference.providerInstanceId,
      driverId,
      preference.model?.trim(),
    );
  }
  return {
    ...(preference ? { preference } : {}),
    authMode,
    ...(hostProvider ? { hostProvider } : {}),
  };
}

async function resolveLaunchAuth(
  deps: LocalAgentRegistryDeps,
  instanceId: string | undefined,
  driverId: string,
) {
  const auth = await resolveRuntimeAuth(deps, instanceId, driverId);
  if (auth.authMode === "host-provider" && !auth.hostProvider)
    throw new ClientFacingRunError(
      "请在智能体设置中选择可用的对话模型或自带配置。",
    );
  return auth;
}

function buildDescriptor(input: {
  id: string;
  displayName: string;
  iconKind: HarnessIconKind;
  authMode: HarnessAuthMode;
  authModes: readonly HarnessAuthMode[];
  available: boolean;
  unavailableReason?: string;
  version?: string;
  binaryPath?: string;
  signedIn?: boolean;
}): HarnessAgentDescriptor {
  return {
    id: input.id,
    agentRef: `${input.id}:default`,
    displayName: input.displayName,
    providerId: input.id,
    iconKind: input.iconKind,
    capabilities: {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    authMode: input.authMode,
    authModes: input.authModes,
    available: input.available,
    ...(input.unavailableReason
      ? { unavailableReason: input.unavailableReason }
      : {}),
    ...(input.version ? { version: input.version } : {}),
    ...(input.binaryPath ? { binaryPath: input.binaryPath } : {}),
    ...(input.signedIn === undefined ? {} : { signedIn: input.signedIn }),
    supportsDirectInvocation: input.available,
  };
}

export function createOpenMausBotLocalDrivers(
  deps: LocalAgentRegistryDeps = {},
): RegisteredHarnessProvider[] {
  const registered: RegisteredHarnessProvider[] = [];

  // 1) 19 个通用 ACP CLI 驱动（含 DeepSeek Harness、OpenCode、Command Code、Antigravity、Qoder 等）
  for (const spec of OPENMAUSBOT_ACP_SPECS) {
    const provider = createAcpHarnessProvider(spec, async (context) => {
      const auth = await resolveLaunchAuth(deps, context.instanceId, spec.id);
      return {
        authMode: auth.authMode,
        ...(auth.preference?.cliPath
          ? { explicitCliPath: auth.preference.cliPath }
          : {}),
        ...(auth.preference?.args ? { customArgs: auth.preference.args } : {}),
        ...(auth.preference?.model ? { model: auth.preference.model } : {}),
        ...(auth.hostProvider ? { hostProvider: auth.hostProvider } : {}),
      };
    });
    registered.push({
      id: spec.id,
      displayName: spec.displayName,
      iconKind: spec.iconKind,
      authModes: spec.authModes,
      capabilities: provider.capabilities ?? {
        context: "host",
        compaction: false,
        branch: true,
        subagents: false,
        nativeTools: true,
      },
      provider,
      async listAgents({ instanceId }) {
        const auth = await resolveRuntimeAuth(deps, instanceId, spec.id);
        const cacheTtlMs =
          (await deps.readCacheTtlMs?.(instanceId)) ??
          AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs;
        const status = await probeAcpDriverStatus(spec, {
          authMode: auth.authMode,
          hasHostProvider: Boolean(auth.hostProvider),
          cacheTtlMs,
          ...(auth.preference?.cliPath
            ? { explicitCliPath: auth.preference.cliPath }
            : {}),
        });
        return [
          buildDescriptor({
            id: spec.id,
            displayName: spec.displayName,
            iconKind: spec.iconKind,
            authMode: auth.authMode,
            authModes: spec.authModes,
            available: status.available,
            signedIn: status.signedIn,
            ...(status.unavailableReason
              ? { unavailableReason: status.unavailableReason }
              : {}),
            ...(status.detected?.version
              ? { version: status.detected.version }
              : {}),
            ...(status.detected?.binaryPath
              ? { binaryPath: status.detected.binaryPath }
              : {}),
          }),
        ];
      },
    });
  }

  // 2) Claude Code 专用流式协议驱动
  const claudeProvider = createClaudeCodeHarnessProvider(async (context) => {
    const auth = await resolveLaunchAuth(
      deps,
      context.instanceId,
      "claude-code",
    );
    return {
      authMode: auth.authMode,
      ...(auth.preference?.cliPath
        ? { explicitCliPath: auth.preference.cliPath }
        : {}),
      ...(auth.preference?.model ? { model: auth.preference.model } : {}),
      ...(auth.hostProvider ? { hostProvider: auth.hostProvider } : {}),
    };
  });
  registered.push({
    id: "claude-code",
    displayName: "Claude Code",
    iconKind: "claude-code",
    authModes: ["native", "host-provider"],
    capabilities: claudeProvider.capabilities ?? {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    provider: claudeProvider,
    async listAgents({ instanceId }) {
      const auth = await resolveRuntimeAuth(deps, instanceId, "claude-code");
      const cacheTtlMs =
        (await deps.readCacheTtlMs?.(instanceId)) ??
        AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs;
      const detected = await findLocalCli({
        names: ["claude"],
        probeVersion: true,
        cacheTtlMs,
        ...(auth.preference?.cliPath
          ? { explicitPath: auth.preference.cliPath }
          : {}),
      });
      const signedIn =
        auth.authMode === "host-provider"
          ? Boolean(auth.hostProvider)
          : isClaudeCodeSignedIn();
      return [
        buildDescriptor({
          id: "claude-code",
          displayName: "Claude Code",
          iconKind: "claude-code",
          authMode: auth.authMode,
          authModes: ["native", "host-provider"],
          available: Boolean(detected) && signedIn,
          signedIn,
          ...(!detected
            ? { unavailableReason: "未安装 Claude Code" }
            : !signedIn
              ? {
                  unavailableReason:
                    auth.authMode === "host-provider"
                      ? "已切换为 KenFutWork 模型，请先选择一个供应商。"
                      : "请先运行 claude login，或改用 KenFutWork 模型。",
                }
              : {}),
          ...(detected?.version ? { version: detected.version } : {}),
          ...(detected?.binaryPath ? { binaryPath: detected.binaryPath } : {}),
        }),
      ];
    },
  });

  // 3) Codex 专用 app-server 驱动
  const codexProvider = createCodexHarnessProvider(async (context) => {
    const auth = await resolveLaunchAuth(deps, context.instanceId, "codex");
    return {
      authMode: auth.authMode,
      ...(auth.preference?.cliPath
        ? { explicitCliPath: auth.preference.cliPath }
        : {}),
      ...(auth.preference?.model ? { model: auth.preference.model } : {}),
      ...(auth.hostProvider ? { hostProvider: auth.hostProvider } : {}),
    };
  });
  registered.push({
    id: "codex",
    displayName: "Codex",
    iconKind: "codex",
    authModes: ["native", "host-provider"],
    capabilities: codexProvider.capabilities ?? {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    provider: codexProvider,
    async listAgents({ instanceId }) {
      const auth = await resolveRuntimeAuth(deps, instanceId, "codex");
      const cacheTtlMs =
        (await deps.readCacheTtlMs?.(instanceId)) ??
        AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs;
      const detected = await findLocalCli({
        names: ["codex"],
        probeVersion: true,
        cacheTtlMs,
        ...(auth.preference?.cliPath
          ? { explicitPath: auth.preference.cliPath }
          : {}),
      });
      const signedIn =
        auth.authMode === "host-provider"
          ? Boolean(auth.hostProvider)
          : isCodexSignedIn();
      return [
        buildDescriptor({
          id: "codex",
          displayName: "Codex",
          iconKind: "codex",
          authMode: auth.authMode,
          authModes: ["native", "host-provider"],
          available: Boolean(detected) && signedIn,
          signedIn,
          ...(!detected
            ? { unavailableReason: "未安装 Codex" }
            : !signedIn
              ? {
                  unavailableReason:
                    auth.authMode === "host-provider"
                      ? "已切换为 KenFutWork 模型，请先选择一个供应商。"
                      : "请先运行 codex login，或改用 KenFutWork 模型。",
                }
              : {}),
          ...(detected?.version ? { version: detected.version } : {}),
          ...(detected?.binaryPath ? { binaryPath: detected.binaryPath } : {}),
        }),
      ];
    },
  });

  // 4) Muse Code 驱动描述
  const museProvider = createMuseCodeHarnessProvider();
  registered.push({
    id: "muse-code",
    displayName: "Muse Code",
    iconKind: "muse-code",
    authModes: ["native", "host-provider"],
    capabilities: museProvider.capabilities ?? {
      context: "host",
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    provider: museProvider,
    async listAgents({ instanceId }) {
      const auth = await resolveRuntimeAuth(deps, instanceId, "muse-code");
      const cacheTtlMs =
        (await deps.readCacheTtlMs?.(instanceId)) ??
        AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs;
      const detected = await findLocalCli({
        names: ["muse"],
        probeVersion: true,
        cacheTtlMs,
        ...(auth.preference?.cliPath
          ? { explicitPath: auth.preference.cliPath }
          : {}),
      });
      return [
        buildDescriptor({
          id: "muse-code",
          displayName: "Muse Code",
          iconKind: "muse-code",
          authMode: auth.authMode,
          authModes: ["native", "host-provider"],
          available: false,
          signedIn: false,
          unavailableReason: detected
            ? "需要安装扩展依赖 @muse-code/sdk 后可用。"
            : "未安装 Muse Code",
          ...(detected?.version ? { version: detected.version } : {}),
          ...(detected?.binaryPath ? { binaryPath: detected.binaryPath } : {}),
        }),
      ];
    },
  });

  return registered;
}
