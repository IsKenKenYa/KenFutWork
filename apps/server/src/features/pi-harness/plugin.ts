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
      const provider = createPiRpcHarnessProvider(
        options?.command ? { command: options.command } : {},
      );
      const registered: RegisteredHarnessProvider = {
        id: PI_RPC_HARNESS_ID,
        displayName: "Pi RPC",
        capabilities: provider.capabilities ?? {
          context: "host",
          compaction: false,
          branch: true,
          subagents: false,
          nativeTools: false,
        },
        provider,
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
