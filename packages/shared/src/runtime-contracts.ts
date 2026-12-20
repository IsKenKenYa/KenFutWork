import { z } from "zod";
import { canvasStorageDriverSchema } from "./canvas-contracts.js";

/** 运行时部署形态：本地优先或云端托管分支。 */
export const runtimeDeploymentModeSchema = z.enum(["local", "cloud"]);
export type RuntimeDeploymentMode = z.infer<typeof runtimeDeploymentModeSchema>;

/** Agent 执行目标：本地执行或远程云端执行。 */
export const agentExecutionTargetSchema = z.enum(["local", "cloud"]);
export type AgentExecutionTarget = z.infer<typeof agentExecutionTargetSchema>;

/** 云端 Agent 远程派发协议。 */
export const cloudAgentProtocolSchema = z.enum([
  "kenfut-agent-v1",
  "openai-responses",
  "mcp-http",
]);
export type CloudAgentProtocol = z.infer<typeof cloudAgentProtocolSchema>;

/** 单个 Agent 执行目标的描述信息。 */
export const agentRuntimeTargetDescriptorSchema = z.object({
  target: agentExecutionTargetSchema,
  label: z.string().min(1),
  available: z.boolean(),
  protocol: cloudAgentProtocolSchema.optional(),
  endpointConfigured: z.boolean().optional(),
});
export type AgentRuntimeTargetDescriptor = z.infer<
  typeof agentRuntimeTargetDescriptorSchema
>;

/** 运行时执行与存储能力响应契约。 */
export const runtimeCapabilitiesResponseSchema = z.object({
  deploymentMode: runtimeDeploymentModeSchema,
  defaultAgentTarget: agentExecutionTargetSchema,
  supportedAgentTargets: z.array(agentExecutionTargetSchema).min(1),
  targets: z.array(agentRuntimeTargetDescriptorSchema).min(1),
  storageDriver: canvasStorageDriverSchema,
  cloudAgentConfigured: z.boolean(),
});
export type RuntimeCapabilitiesResponse = z.infer<
  typeof runtimeCapabilitiesResponseSchema
>;
