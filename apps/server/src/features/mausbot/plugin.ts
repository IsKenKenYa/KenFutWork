import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import type { PluginDefinition } from "../../kernel/types.js";
import type { PluginRegistryService } from "../plugins/plugin-registry-service.js";
import { createMausbotClient } from "./client.js";
import {
  createMausbotHarnessProvider,
  MAUSBOT_HARNESS_CAPABILITIES,
  MAUSBOT_HARNESS_ID,
} from "./provider.js";

/**
 * MausBot 智能体宿主适配插件（M3 主输入框切换 agent 的宿主侧能力）。
 *
 * 注册一个可切换多个 Bot 的 Harness 提供方：`listAgents` 从 MausBot 的本机
 * 接口读取当前 Bot 列表给设置页 / composer 选择器；`open` 将消息经 MausBot API
 * 发给目标 Bot，并把回复作为正文事件写回当前会话。Task 作用域、权限与审批仍由
 * 宿主 runtime 统一持有，插件停用/未安装时不暴露任何 Bot。
 */
export function createMausbotPlugin(): PluginDefinition {
  return {
    name: "mausbot-agent",
    inject: ["capabilities", "plugins"],
    apply(ctx) {
      const plugins: PluginRegistryService = ctx.get("plugins");
      const client = createMausbotClient({ plugins });
      const provider = createMausbotHarnessProvider({ client });
      const registered: RegisteredHarnessProvider = {
        id: MAUSBOT_HARNESS_ID,
        displayName: "MausBot",
        capabilities: provider.capabilities ?? MAUSBOT_HARNESS_CAPABILITIES,
        provider,
        async listAgents({ instanceId }) {
          const bots = await client.listAgents(instanceId);
          return bots.map((bot) => ({
            id: bot.id,
            displayName: bot.title ? `${bot.name} · ${bot.title}` : bot.name,
            ...(bot.description ? { description: bot.description } : {}),
          }));
        },
      };
      ctx.effect(() =>
        ctx.get("capabilities").register(AGENT_HARNESS_PROVIDER_CAPABILITY, {
          id: registered.id,
          value: registered,
        }),
      );
    },
  };
}
