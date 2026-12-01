import { z } from "zod";
import { runIdSchema } from "./contracts.js";

/** Computer Use 运行期控制状态：空闲 / 执行中 / 已暂停等待人工接管。 */
export const computerUseControlStateSchema = z.enum([
  "idle",
  "active",
  "paused",
]);
export type ComputerUseControlState = z.infer<
  typeof computerUseControlStateSchema
>;

export const computerUseControlStatusQuerySchema = z.object({
  taskId: z.uuid().optional(),
  runId: runIdSchema.optional(),
});
export type ComputerUseControlStatusQuery = z.infer<
  typeof computerUseControlStatusQuerySchema
>;

export const computerUseControlStatusResponseSchema = z.object({
  status: computerUseControlStateSchema,
  runId: z.string().nullable(),
  taskId: z.string().nullable(),
  pausedReason: z.string().nullable(),
  pausedAt: z.string().nullable(),
  inFlightAction: z.boolean(),
  updatedAt: z.string(),
});
export type ComputerUseControlStatusResponse = z.infer<
  typeof computerUseControlStatusResponseSchema
>;

export const computerUseControlPauseRequestSchema = z.object({
  runId: runIdSchema.optional(),
  taskId: z.uuid().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type ComputerUseControlPauseRequest = z.infer<
  typeof computerUseControlPauseRequestSchema
>;

export const computerUseControlResumeRequestSchema = z.object({
  runId: runIdSchema.optional(),
  taskId: z.uuid().optional(),
});
export type ComputerUseControlResumeRequest = z.infer<
  typeof computerUseControlResumeRequestSchema
>;

export const computerUseControlCancelRequestSchema = z.object({
  runId: runIdSchema.optional(),
  taskId: z.uuid().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type ComputerUseControlCancelRequest = z.infer<
  typeof computerUseControlCancelRequestSchema
>;

export const computerUseControlCancelResponseSchema = z.object({
  cancelled: z.boolean(),
  state: computerUseControlStatusResponseSchema,
});
export type ComputerUseControlCancelResponse = z.infer<
  typeof computerUseControlCancelResponseSchema
>;
