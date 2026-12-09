import { z } from "zod";
import { codeUiWorkspaceSchema } from "./code-ui-contracts.js";
import { instanceSettingsSchema } from "./contracts.js";
import { flowHostStatusResponseSchema } from "./flow-host.js";
import { instanceResponseSchema } from "./instance-contracts.js";
import { openDesignHostStatusResponseSchema } from "./open-design-host.js";
import { pluginMarketEntrySchema } from "./plugin-contracts.js";
import { voiceSettingsSchema } from "./voice-contracts.js";
import { workHostStatusResponseSchema } from "./work-host.js";

/**
 * 工作台首屏聚合启动响应（`GET /api/workbench/bootstrap`）。
 *
 * 将工作台冷启动期间并发发出的只读元数据探针合并为单次并行往返：
 * 实例上下文、实例设置、插件清单、语音设置、Flow/Work/OpenDesign 宿主状态与工作区目录。
 * 任一子域在当前 profile 未装配或暂不可用时返回 `null`，不拖垮其余就绪字段。
 */
export const workbenchBootstrapResponseSchema = z.object({
  instance: instanceResponseSchema.nullable(),
  settings: instanceSettingsSchema.nullable(),
  plugins: z.array(pluginMarketEntrySchema).nullable(),
  voiceSettings: voiceSettingsSchema.nullable(),
  flowStatus: flowHostStatusResponseSchema.nullable(),
  workStatus: workHostStatusResponseSchema.nullable(),
  openDesignStatus: openDesignHostStatusResponseSchema.nullable(),
  workspaces: z.array(codeUiWorkspaceSchema).nullable(),
});

export type WorkbenchBootstrapResponse = z.infer<
  typeof workbenchBootstrapResponseSchema
>;
