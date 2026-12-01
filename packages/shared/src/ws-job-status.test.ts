import { describe, expect, it } from "vitest";
import { wsJobStatusSchema, wsServerMessageSchema } from "./ws-protocol.js";

describe("媒体任务 WS 状态契约", () => {
  it("接受完成任务消息并剥离未声明字段", () => {
    const parsed = wsJobStatusSchema.parse({
      type: "job.status",
      jobId: "11111111-1111-4111-8111-111111111111",
      requestId: "req-1",
      jobType: "video_generation",
      status: "succeeded",
      progress: 100,
      updatedAt: "2026-12-02T10:00:00.000Z",
      // 未在 schema 声明的执行参数与凭据必须被剥离，不能随推送下发。
      payload: { prompt: "secret" },
      apiKey: "sk-secret",
    });
    expect(parsed).not.toHaveProperty("payload");
    expect(parsed).not.toHaveProperty("apiKey");
    expect(parsed).toMatchObject({
      type: "job.status",
      status: "succeeded",
      progress: 100,
    });
  });

  it("服务端消息联合接受 job.status", () => {
    const parsed = wsServerMessageSchema.parse({
      type: "job.status",
      jobId: "11111111-1111-4111-8111-111111111111",
      jobType: "image_generation",
      status: "failed",
      error: "供应商请求过多，请稍后重试。",
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    expect(parsed.type).toBe("job.status");
  });

  it("拒绝非法进度与缺少时间戳", () => {
    expect(
      wsJobStatusSchema.safeParse({
        type: "job.status",
        jobId: "11111111-1111-4111-8111-111111111111",
        jobType: "image_generation",
        status: "running",
        progress: 101,
        updatedAt: "2026-12-02T10:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      wsJobStatusSchema.safeParse({
        type: "job.status",
        jobId: "11111111-1111-4111-8111-111111111111",
        jobType: "image_generation",
        status: "running",
      }).success,
    ).toBe(false);
  });
});
