import { describe, expect, it } from "vitest";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import {
  createPersistenceFromRunner,
  type PostgresQueryRunner,
} from "../persistence/providers/postgres.js";
import type { QueueClient } from "../queue/types.js";
import type { JobStatusEvent } from "./job-events.js";
import { createJobService } from "./job-service.js";
import type { BackgroundJobRecord } from "./repository.js";
import { createJobRepository } from "./repository.js";

const ACTOR: LocalActor = {
  instanceId: "00000000-0000-4000-8000-000000000001",
  accessClientId: "client-1",
};
const JOB_ID = "11111111-1111-4111-8111-111111111111";

type Row = BackgroundJobRecord;

function baseRow(): BackgroundJobRecord {
  return {
    id: JOB_ID,
    instance_id: ACTOR.instanceId,
    file_target: null,
    project_id: null,
    canvas_id: null,
    session_id: null,
    thread_id: null,
    queue_name: "image_generation_jobs",
    job_type: "image_generation",
    status: "queued",
    payload: {
      prompt: "secret prompt text",
      provider_instance_id: "provider-secret-id",
      provider_config: { apiKey: "sk-live-secret" },
      request_id: "req-1",
    } as Record<string, unknown>,
    result: null,
    error_code: null,
    error_message: null,
    attempt_count: 0,
    max_attempts: 3,
    provider_job_id: null,
    created_by_client_id: "client-1",
    created_at: "2026-12-02T10:00:00.000Z",
    updated_at: "2026-12-02T10:00:00.000Z",
    started_at: null,
    completed_at: null,
    failed_at: null,
    canceled_at: null,
  };
}

function setup(options: { onEvent?: (event: JobStatusEvent) => void } = {}) {
  let row = baseRow();
  const stamp = (next: Partial<Row>) => {
    row = { ...row, ...next, updated_at: new Date().toISOString() };
  };
  const respond = (text: string, values?: readonly unknown[]) => {
    const sql = text.replace(/\s+/g, " ").trim();
    if (
      sql.startsWith("select") &&
      sql.includes("from public.background_jobs where id = $1")
    )
      return { rowCount: 1, rows: [{ ...row }] };
    if (sql.includes("set status = 'canceled'")) {
      stamp({ status: "canceled", canceled_at: new Date().toISOString() });
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (sql.includes("set lease_token=$2")) {
      stamp({ status: "running", started_at: new Date().toISOString() });
      return { rowCount: 1, rows: [{ ...row }] };
    }
    if (sql.includes("set status = 'running'")) {
      stamp({ status: "running", started_at: new Date().toISOString() });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes("set status = 'succeeded'")) {
      stamp({ status: "succeeded", completed_at: new Date().toISOString() });
      return { rowCount: 1, rows: [{ id: JOB_ID }] };
    }
    if (sql.includes("set status = (case when")) {
      const retry = (values ?? [])[3] !== null;
      stamp({
        status: retry ? "queued" : "failed",
        error_code: String((values ?? [])[1] ?? ""),
        error_message: String((values ?? [])[2] ?? ""),
        failed_at: retry ? null : new Date().toISOString(),
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes("set status = 'dead_letter'")) {
      stamp({
        status: "dead_letter",
        error_code: String((values ?? [])[1] ?? ""),
        error_message: String((values ?? [])[2] ?? ""),
      });
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes("jsonb_build_object('_generation_execution'")) {
      stamp({
        payload: {
          ...row.payload,
          _generation_execution: JSON.parse(String((values ?? [])[1])),
        },
      });
      return { rowCount: 1, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  };
  const runner: PostgresQueryRunner = {
    async query(text, values) {
      return respond(text, values);
    },
    async acquire() {
      return {
        query: async (text, values) => respond(text, values),
        release: () => {},
      };
    },
    async acquireSession() {
      throw new Error("本夹具不提供真实会话连接。");
    },
    async end() {},
  };

  const events: JobStatusEvent[] = [];
  const service = createJobService({
    queue: { send: async () => {} } as unknown as QueueClient,
    repository: createJobRepository(createPersistenceFromRunner(runner)),
    localInstance: {
      resolve: async () => ({ instanceId: ACTOR.instanceId }),
    } as unknown as LocalInstanceService,
    onStatusChanged: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  return { service, events };
}

function serialized(events: JobStatusEvent[]): string {
  return JSON.stringify(events);
}

describe("媒体任务状态推送", () => {
  it("认领进入运行、阶段推进与完成实时触发，且不携带任务参数或凭据", async () => {
    const adopted = setup();
    expect(
      await adopted.service.claimJob(JOB_ID, "lease-1", 120),
    ).toMatchObject({
      status: "running",
    });
    await adopted.service.saveExecution(JOB_ID, { phase: "polling" });
    await adopted.service.markSucceeded(JOB_ID, { url: "asset://out.png" });

    expect(
      adopted.events.map((event) => [event.status, event.progress]),
    ).toEqual([
      ["running", undefined],
      ["running", 50],
      ["succeeded", 100],
    ]);
    expect(adopted.events[0]).toMatchObject({
      jobId: JOB_ID,
      instanceId: ACTOR.instanceId,
      requestId: "req-1",
      jobType: "image_generation",
    });
    const payload = serialized(adopted.events);
    expect(payload).not.toContain("secret prompt text");
    expect(payload).not.toContain("provider-secret-id");
    expect(payload).not.toContain("sk-live-secret");
  });

  it("失败只推送归一后的可读提示，原始供应商报文不出现在事件里", async () => {
    const adopted = setup();
    await adopted.service.markRunning(JOB_ID);
    await adopted.service.markFailed(
      JOB_ID,
      "provider_auth_failed",
      "401 unauthorized token sk-live-secret",
    );
    expect(adopted.events.at(-1)).toMatchObject({
      status: "failed",
      error: "供应商拒绝访问，请在供应商设置中检查密钥和权限。",
    });
    expect(serialized(adopted.events)).not.toContain("sk-live-secret");
  });

  it("取消任务推送 canceled，且保持其他订阅事件可读", async () => {
    const adopted = setup();
    await adopted.service.cancelJob(ACTOR, JOB_ID);
    expect(adopted.events.at(-1)).toMatchObject({
      status: "canceled",
      jobId: JOB_ID,
    });
    expect(serialized(adopted.events)).not.toContain("secret prompt text");
  });

  it("观察者抛错不阻断任务状态迁移", async () => {
    const adopted = setup({
      onEvent: () => {
        throw new Error("subscriber broken");
      },
    });
    await expect(adopted.service.markRunning(JOB_ID)).resolves.toBeUndefined();
  });
});
