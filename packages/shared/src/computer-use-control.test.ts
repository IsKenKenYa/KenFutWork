import { describe, expect, it } from "vitest";
import {
  computerUseControlCancelRequestSchema,
  computerUseControlCancelResponseSchema,
  computerUseControlPauseRequestSchema,
  computerUseControlResumeRequestSchema,
  computerUseControlStatusQuerySchema,
  computerUseControlStatusResponseSchema,
} from "./computer-use-control.js";

describe("computer-use-control schemas", () => {
  it("接受合法的 status / pause / resume / cancel 报文", () => {
    const taskId = "00000000-0000-4000-8000-000000000010";
    expect(
      computerUseControlStatusQuerySchema.parse({ taskId, runId: "run-1" }),
    ).toEqual({ taskId, runId: "run-1" });

    const state = computerUseControlStatusResponseSchema.parse({
      status: "paused",
      runId: "run-1",
      taskId,
      pausedReason: "用户接管输入密码",
      pausedAt: "2026-10-12T10:00:00.000Z",
      inFlightAction: false,
      updatedAt: "2026-10-12T10:00:00.000Z",
    });
    expect(state.status).toBe("paused");

    expect(
      computerUseControlPauseRequestSchema.parse({
        taskId,
        reason: "用户手动接管",
      }),
    ).toEqual({ taskId, reason: "用户手动接管" });

    expect(
      computerUseControlResumeRequestSchema.parse({ runId: "run-1" }),
    ).toEqual({ runId: "run-1" });

    expect(
      computerUseControlCancelResponseSchema.parse({
        cancelled: true,
        state,
      }),
    ).toMatchObject({ cancelled: true });

    expect(
      computerUseControlCancelRequestSchema.parse({
        taskId,
        reason: "用户取消任务",
      }),
    ).toEqual({ taskId, reason: "用户取消任务" });
  });

  it("拒绝非法 taskId、空白 reason 或未知控制状态", () => {
    expect(() =>
      computerUseControlStatusQuerySchema.parse({ taskId: "not-a-uuid" }),
    ).toThrow();
    expect(() =>
      computerUseControlPauseRequestSchema.parse({ reason: "   " }),
    ).toThrow();
    expect(() =>
      computerUseControlStatusResponseSchema.parse({
        status: "unknown",
        runId: null,
        taskId: null,
        pausedReason: null,
        pausedAt: null,
        inFlightAction: false,
        updatedAt: "2026-10-12T10:00:00.000Z",
      }),
    ).toThrow();
  });
});
