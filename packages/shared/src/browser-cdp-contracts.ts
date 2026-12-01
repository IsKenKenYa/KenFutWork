import { z } from "zod";

/**
 * 浏览器 CDP 附着与目标探测契约（`GET /api/browser/cdp/targets`、`POST /api/browser/cdp/attach`）。
 */

/** 非空字符串（去首尾空白后至少 1 个字符，拒绝非字符串类型）。 */
const nonEmptyTrimmedStringSchema = z.string().trim().min(1);

export const browserCdpTargetsQuerySchema = z.object({
  endpoint: nonEmptyTrimmedStringSchema.optional(),
  port: z.coerce.number().int().min(1).max(65_535).optional(),
});

export const browserCdpDebugTargetSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  title: z.string(),
  url: z.string(),
  webSocketDebuggerUrl: z.string().optional(),
});

export const browserCdpTargetsResponseSchema = z.object({
  endpoint: z.string().min(1),
  port: z.number().int().min(1).max(65_535),
  browser: z.string(),
  targets: z.array(browserCdpDebugTargetSchema),
});

export const browserCdpAttachRequestSchema = z.object({
  endpoint: nonEmptyTrimmedStringSchema.optional(),
  port: z.number().int().min(1).max(65_535).optional(),
  targetId: nonEmptyTrimmedStringSchema.optional(),
  urlMatch: nonEmptyTrimmedStringSchema.optional(),
});

export const browserCdpStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("disconnected") }),
  z.object({ status: z.literal("connecting") }),
  z.object({
    status: z.literal("connected"),
    browser: z.string(),
    port: z.number().int().min(1).max(65_535),
    tabs: z.number().int().min(0),
    currentUrl: z.string(),
    owned: z.boolean(),
    headless: z.boolean(),
  }),
  z.object({
    status: z.literal("error"),
    message: z.string(),
  }),
]);

export const browserCdpAttachResponseSchema = z.object({
  cdp: browserCdpStatusSchema,
});

export type BrowserCdpTargetsQuery = z.infer<
  typeof browserCdpTargetsQuerySchema
>;
export type BrowserCdpDebugTarget = z.infer<typeof browserCdpDebugTargetSchema>;
export type BrowserCdpTargetsResponse = z.infer<
  typeof browserCdpTargetsResponseSchema
>;
export type BrowserCdpAttachRequest = z.infer<
  typeof browserCdpAttachRequestSchema
>;
export type BrowserCdpStatus = z.infer<typeof browserCdpStatusSchema>;
export type BrowserCdpAttachResponse = z.infer<
  typeof browserCdpAttachResponseSchema
>;
