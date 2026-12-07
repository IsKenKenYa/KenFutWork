import { z } from "zod";

/**
 * 可插拔 Harness 的跨端描述。服务端实际注册的驱动持有执行实现；
 * HTTP 只暴露列表所需的只读摘要，不返回 provider 对象或凭据。
 */
export const harnessCapabilitiesSchema = z
  .object({
    context: z.enum(["host", "native"]),
    compaction: z.boolean(),
    branch: z.boolean(),
    subagents: z.boolean(),
    nativeTools: z.boolean(),
  })
  .strict();

export const registeredHarnessProviderSummarySchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    displayName: z.string().trim().min(1).max(100),
    capabilities: harnessCapabilitiesSchema,
  })
  .strict();

export const harnessProviderListResponseSchema = z
  .object({
    providers: z.array(registeredHarnessProviderSummarySchema),
  })
  .strict();

export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;
export type RegisteredHarnessProviderSummary = z.infer<
  typeof registeredHarnessProviderSummarySchema
>;
export type HarnessProviderListResponse = z.infer<
  typeof harnessProviderListResponseSchema
>;
