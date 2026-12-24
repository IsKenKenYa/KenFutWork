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

/**
 * 第二个可选 Harness：Pi RPC。
 *
 * 只注册驱动描述；未选择时不会启动外部进程。选择后由 runtime 解析，
 * 工具调用仍回到宿主的 `AgentProviderTools.execute`。
 */
export function createPiRpcHarnessPlugin(options?: {
  command?: string;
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
      const provider = createPiRpcHarnessProvider(
        options?.command ? { command: options.command } : {},
      );
      const registered: RegisteredHarnessProvider = {
        id: PI_RPC_HARNESS_ID,
        displayName: "Pi",
        iconKind: "pi",
        authModes: ["native"],
        capabilities: provider.capabilities ?? capabilities,
        provider,
        async listAgents() {
          const detected = await findLocalCli({
            names: [options?.command?.trim() || "pi"],
            probeVersion: true,
          });
          const available = Boolean(detected);
          return [
            {
              id: PI_RPC_HARNESS_ID,
              agentRef: PI_RPC_HARNESS_ID,
              providerId: PI_RPC_HARNESS_ID,
              displayName: "Pi",
              iconKind: "pi",
              capabilities: provider.capabilities ?? capabilities,
              authMode: "native",
              authModes: ["native"],
              available,
              signedIn: available,
              supportsDirectInvocation: available,
              ...(!available ? { unavailableReason: "未安装 Pi CLI" } : {}),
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
