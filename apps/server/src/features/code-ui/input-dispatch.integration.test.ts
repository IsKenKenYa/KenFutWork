import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  canvasCreateResponseSchema,
  zcodeUiProtocol as protocol,
  runTimelineResponseSchema,
  taskRunsResponseSchema,
} from "@kenfutwork/shared";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";
import { heldModel } from "./model-stream.fixture.js";
import { createCodeUiRepository } from "./repository.js";

type Fixture = Awaited<ReturnType<typeof createCodeUiHttpFixture>>;
type Host = Awaited<ReturnType<typeof createCodeSessionFixture>>;

async function insertBarrier(fixture: Fixture, taskId: string) {
  const controller = new Client({
    connectionString: fixture.database.connectionString,
  });
  // 仅用于本案独占PG的握手身份，48位正数属于Postgres bigint键域，不是业务限额。
  const lockKey = BigInt(`0x${randomBytes(6).toString("hex")}`).toString();
  let unlock!: () => void;
  const unlockSignal = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  let commit: Promise<unknown> | undefined;
  let installed = false;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    unlock();
    await commit;
  };
  try {
    await controller.connect();
    const controllerPid = (
      await controller.query<{ pid: number }>("select pg_backend_pid() as pid")
    ).rows[0]?.pid;
    if (!controllerPid) throw new Error("测试握手连接未取得真实backend pid");
    await controller.query("begin");
    await controller.query("select pg_advisory_xact_lock($1::bigint)", [
      lockKey,
    ]);
    commit = unlockSignal.then(() => controller.query("commit"));
    // taskId来自真实宿主生成的UUID；函数只拦该Task的真实createAcceptedRun INSERT。
    await fixture.database.persistence.execute(
      `create function public.wait_test_input_dispatch() returns trigger language plpgsql as $$ begin if new.session_id = '${taskId}'::uuid then perform pg_advisory_xact_lock(${lockKey}::bigint); end if; return new; end $$`,
    );
    await fixture.database.persistence.execute(
      "create trigger wait_test_input_dispatch before insert on public.agent_runs for each row execute function public.wait_test_input_dispatch()",
    );
    installed = true;
    return {
      release,
      waitBlocked: async () => {
        // 仅测试同步期限：观察数据库等待事实，绝不以固定延时猜INSERT时序。
        await vi.waitFor(
          async () => {
            const pending = await fixture.database.persistence.queryOne<{
              pid: number;
            }>(
              `select pid from pg_stat_activity
              where datname=current_database() and pid<>pg_backend_pid()
                and state='active' and wait_event_type='Lock' and wait_event='advisory'
                and $1=any(pg_blocking_pids(pid))
                and strpos(lower(query), 'insert into public.agent_runs') > 0`,
              [controllerPid],
            );
            expect(pending?.pid).toEqual(expect.any(Number));
          },
          { timeout: 30_000 },
        );
      },
      close: async () => {
        try {
          await release();
        } finally {
          try {
            if (installed) {
              await fixture.database.persistence.execute(
                "drop trigger wait_test_input_dispatch on public.agent_runs",
              );
              await fixture.database.persistence.execute(
                "drop function public.wait_test_input_dispatch()",
              );
              installed = false;
            }
          } finally {
            await controller.end();
          }
        }
      },
    };
  } catch (error) {
    await release().catch(() => {});
    await controller.end();
    throw error;
  }
}

async function snapshot(host: Host) {
  return protocol.conversationSnapshotSchema.parse(await host.snapshot());
}

async function prepareSend(
  fixture: Fixture,
  task: Host,
  payload: protocol.CommandPayloadMap["sendText"],
) {
  const envelope = {
    commandId: randomUUID(),
    clientId: task.clientId,
    sessionId: task.sessionId,
    type: "sendText",
    payload,
    taskControl: (await snapshot(task)).taskControl,
    issuedAt: Date.now(),
  };
  // 等待本机 HTTP 使用的同一个发布函数，确认 Git 等收尾操作已经完成。
  return () =>
    fixture.app.kernel
      .get("codeUi")
      .transportRpc(
        fixture.actor,
        task.stream.ready.hello.connectionId,
        "sendConversationCommandV4",
        [
          {
            workspacePath: task.workspacePath,
            projectId: task.projectId,
            envelope,
          },
        ],
      );
}

async function readFailedStartHistory(
  fixture: Fixture,
  task: Host,
  message: string,
) {
  const historyPath = `/api/agent/tasks/${task.sessionId}/runs?projectId=${task.projectId}`;
  const history = await fixture.client.request(historyPath);
  expect(history.status).toBe(200);
  const attempts = taskRunsResponseSchema.parse(history.body);
  expect(attempts.runs).toHaveLength(1);
  const attempt = attempts.runs[0];
  if (!attempt) throw new Error("失败的尝试未出现在运行记录中");
  expect(attempt).toMatchObject({
    status: "failed",
    errorCode: "run_not_started",
    errorMessage: message,
    model: null,
    usage: null,
  });
  const timelinePath = `/api/agent/tasks/${task.sessionId}/runs/${attempt.runId}/timeline?projectId=${task.projectId}`;
  const detail = await fixture.client.request(timelinePath);
  expect(detail.status).toBe(200);
  const timeline = runTimelineResponseSchema.parse(detail.body);
  expect(timeline.run).toMatchObject(attempt);
  expect(timeline.entries).toEqual([
    expect.objectContaining({
      title: "未开始运行",
      status: "error",
      detail: message,
    }),
  ]);
  const exported = await fetch(
    `${fixture.baseUrl}${timelinePath.replace("/timeline?", "/timeline/export?")}`,
    {
      headers: {
        origin: fixture.origin,
        cookie: fixture.cookie,
        connection: "close",
      },
    },
  );
  expect(exported.status).toBe(200);
  const markdown = await exported.text();
  expect(markdown).toContain("状态：未开始");
  expect(markdown).toContain(message);
  expect(markdown).not.toContain("- 开始：");
  expect(markdown).not.toContain("PRIVATE_RUN_RECORD_FAILURE");
  return { historyPath, timelinePath, attempts, attempt };
}

async function verifyFailedStartOwnership(
  fixture: Fixture,
  task: Host,
  runId: string,
) {
  const sibling = await task.stream.rpc("sendConversationCommandV4", [
    {
      workspacePath: task.workspacePath,
      projectId: task.projectId,
      envelope: {
        commandId: randomUUID(),
        clientId: task.clientId,
        sessionId: null,
        type: "createSession",
        payload: { workspaceId: task.projectId },
        issuedAt: Date.now(),
      },
    },
  ]);
  expect(sibling.status).toBe(200);
  const siblingId = sibling.body.result.result.sessionId as string;
  const path = `/api/agent/tasks/${task.sessionId}/runs/${runId}/timeline`;
  expect(
    (
      await fixture.client.request(
        `${path.replace(task.sessionId, siblingId)}?projectId=${task.projectId}`,
      )
    ).status,
  ).toBe(404);
  const projectId = randomUUID();
  const sql = fixture.database.persistence.forInstance(
    fixture.actor.instanceId,
  );
  await sql.execute(
    "insert into public.projects(id,instance_id,name,slug,kind,work_dir,enabled_modes) values($1,:instance,'失败历史归属',$2,'code',$3,array['code'])",
    [projectId, `start-failure-${projectId}`, task.workspacePath],
  );
  const moved = await task.client.request("/api/code-ui/rpc", {
    service: "project",
    method: "moveTask",
    args: [
      {
        task: { taskId: task.sessionId, workspacePath: task.workspacePath },
        sourceProjectId: task.projectId,
        projectId,
        observedRevision: (await snapshot(task)).revision,
        addMissingRoot: false,
      },
    ],
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  expect(
    (await fixture.client.request(`${path}?projectId=${projectId}`)).status,
  ).toBe(200);
  expect(
    (await fixture.client.request(`${path}?projectId=${task.projectId}`))
      .status,
  ).toBe(404);
  const list = await fixture.client.request(
    `/api/agent/tasks/${task.sessionId}/runs?projectId=${projectId}`,
  );
  expect(
    taskRunsResponseSchema.parse(list.body).runs.map((run) => run.runId),
  ).toContain(runId);
  await sql.execute(
    "update public.projects set archived_at=now() where id=$1 and instance_id=:instance",
    [projectId],
  );
  expect(
    (await fixture.client.request(`${path}?projectId=${projectId}`)).status,
  ).toBe(409);
  const archived = await fixture.client.request(
    `/api/agent/tasks/${task.sessionId}/runs?projectId=${projectId}`,
  );
  expect(taskRunsResponseSchema.parse(archived.body).runs).toEqual([]);
  await sql.execute(
    "update public.projects set archived_at=null where id=$1 and instance_id=:instance",
    [projectId],
  );
  const deleted = await task.client.request("/api/code-ui/rpc", {
    service: "zcode-task",
    method: "deleteTask",
    args: [
      {
        taskId: task.sessionId,
        projectId,
        workspacePath: task.workspacePath,
        workspaceIdentity: JSON.stringify([projectId, task.workspacePath]),
      },
    ],
  });
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
  expect(
    (await fixture.client.request(`${path}?projectId=${projectId}`)).status,
  ).toBe(404);
  expect(
    await sql.query(
      "select seq from public.code_ui_events where root_session_id=$1 and instance_id=:instance",
      [task.sessionId],
    ),
  ).toEqual([]);
}

async function dispatchInvalidatedInput(
  fixture: Fixture,
  host: Host,
  model: Awaited<ReturnType<typeof heldModel>>,
) {
  const barrier = await insertBarrier(fixture, host.sessionId);
  try {
    const commandId = randomUUID();
    const accepted = await host.command(
      "sendText",
      {
        text: "OLD_ACCEPTED_INPUT_MUST_NOT_DISPATCH",
      },
      commandId,
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.result.status).toBe("accepted");
    await barrier.waitBlocked();
    const before = await snapshot(host);
    const repository = createCodeUiRepository(fixture.database.persistence);
    const originalScope = await repository.find(
      fixture.actor.instanceId,
      host.sessionId,
    );
    if (!originalScope) throw new Error("已accepted输入的原Task Scope未持久化");
    expect(before.control.phase).toBe("running");
    expect(
      before.control.activeWorks.filter((work) => work.kind === "primaryTurn"),
    ).toHaveLength(1);
    expect(model.requests).toEqual([]);
    const changed = await host.command(
      "switchCollaborationMode",
      { mode: "plan" },
      randomUUID(),
      {
        baseRevision: before.revision,
        baseLogEpoch: before.logEpoch,
      },
    );
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.result.status).toBe("accepted");
    expect((await snapshot(host)).config).toMatchObject({
      mode: before.config.mode,
      planEnabled: true,
    });
    const planningScope = await repository.find(
      fixture.actor.instanceId,
      host.sessionId,
    );
    expect(planningScope?.scope_generation).toBe(
      originalScope.scope_generation,
    );
    await fixture.app.kernel
      .get("executionScopes")
      .updateTask(fixture.actor, host.sessionId, { sandboxMode: "read-only" });
    const advancedScope = await repository.find(
      fixture.actor.instanceId,
      host.sessionId,
    );
    if (!advancedScope) throw new Error("mode切换后Task Scope丢失");
    expect(Number(advancedScope.scope_generation)).toBeGreaterThan(
      Number(originalScope.scope_generation),
    );
    await barrier.release();
    await vi.waitFor(
      async () => {
        const canceled = await snapshot(host);
        expect(canceled.control.phase).toBe("completedInterrupted");
        expect(canceled.control.canStop).toBe(false);
        expect(canceled.control.activeWorks).toEqual([]);
      },
      { timeout: 30_000 },
    );
    expect(model.requests).toEqual([]);
    const task = await repository.find(
      fixture.actor.instanceId,
      host.sessionId,
    );
    if (!task?.state) throw new Error("真实Task canonical输入状态未持久化");
    expect(task.active_run_id).toBe(null);
    expect(
      task.state.inputs?.filter((input) => input.status === "active") ?? [],
    ).toEqual([]);
    expect(
      task.state.inputs?.find(
        (input) => input.intent.sourceCommandId === commandId,
      ),
    ).toMatchObject({
      status: "settled",
      intent: { dispatch: { state: "drained" } },
    });
  } finally {
    await barrier.close();
  }
}

/** 真实公开HTTP/SSE+临时PG；外部事务握手不mock Harness/metadata/Scope consumer。 */
describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "Code已accepted输入派发失效 integration",
  () => {
    it("运行记录无法保存时原会话显示本机存储提示且不调用模型", async () => {
      const fixture = await createCodeUiHttpFixture();
      const model = await heldModel();
      let host: Host | undefined;
      try {
        const task = await createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
        });
        host = task;
        await fixture.database.persistence.execute(
          `create function public.reject_test_run_record() returns trigger language plpgsql as $$ begin if new.session_id = '${task.sessionId}'::uuid then raise exception 'PRIVATE_RUN_RECORD_FAILURE'; end if; return new; end $$`,
        );
        await fixture.database.persistence.execute(
          "create trigger reject_test_run_record before insert on public.agent_runs for each row execute function public.reject_test_run_record()",
        );
        const commandId = randomUUID();
        const first = await task.command(
          "sendText",
          { text: "暂时无法开始" },
          commandId,
        );
        expect(first.body.result.status).toBe("accepted");
        await vi.waitFor(
          async () =>
            expect((await snapshot(task)).control.phase).toBe("error"),
          { timeout: 15_000 },
        );
        const failed = await snapshot(task);
        expect(failed.control.lastError?.message).toBe(
          "无法保存运行记录，请检查本机存储后重试。",
        );
        expect(failed.control.canStop).toBe(false);
        expect(model.requests).toHaveLength(0);
        const event = await fixture.database.persistence.queryOne<{
          payload: unknown;
        }>(
          "select payload from public.code_ui_events where root_session_id = $1 and payload->>'type' = 'run.failed'",
          [task.sessionId],
        );
        expect(event?.payload).toMatchObject({
          error: { message: failed.control.lastError?.message },
        });
        const { historyPath, attempts, attempt } = await readFailedStartHistory(
          fixture,
          task,
          "无法保存运行记录，请检查本机存储后重试。",
        );
        await fixture.database.persistence.execute(
          "drop trigger reject_test_run_record on public.agent_runs",
        );
        const replay = await task.command(
          "sendText",
          { text: "暂时无法开始" },
          commandId,
        );
        expect(replay.body.result.status).toBe("duplicate");
        expect(model.requests).toHaveLength(0);
        expect(
          taskRunsResponseSchema.parse(
            (await fixture.client.request(historyPath)).body,
          ).runs,
        ).toEqual(attempts.runs);
        expect(
          (await task.command("sendText", { text: "修复存储后的新一轮" })).body
            .result.status,
        ).toBe("accepted");
        await model.firstRequest;
        model.finish(0);
        await vi.waitFor(async () =>
          expect((await snapshot(task)).control.phase).toBe("completedSuccess"),
        );
        const recovered = taskRunsResponseSchema.parse(
          (await fixture.client.request(historyPath)).body,
        );
        expect(recovered.runs).toHaveLength(2);
        expect(
          recovered.runs.filter((run) => run.runId === attempt.runId),
        ).toEqual([attempt]);
        expect(recovered.runs[0]?.status).toBe("completed");
        await verifyFailedStartOwnership(fixture, task, attempt.runId);
      } finally {
        await host?.dispose();
        await model.close();
        await fixture.close();
      }
    }, 120_000);

    it("删除上轮选区后手动压缩仍能排队并沿用 Design 和原权限", async () => {
      const fixture = await createCodeUiHttpFixture();
      let host: Host | undefined;
      try {
        const task = await createCodeSessionFixture(fixture.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "edit", planEnabled: true },
        });
        host = task;
        const { actor, app } = fixture;
        await app.kernel.get("projects").updateProject(actor, task.projectId, {
          enabled_modes: ["code", "design"],
        });
        const canvases = app.kernel.get("canvas");
        const canvas = await canvases.createCanvas(actor, task.projectId, {
          name: "选区压缩",
        });
        const node = {
          id: "selected",
          type: "text",
          position: { x: 0, y: 0 },
          data: { label: "选中内容" },
        };
        const saved = await canvases.saveCanvasContent(
          actor,
          canvas.id,
          { ...canvas.content, nodes: [node] },
          canvas.revision,
        );
        const payload = {
          text: "查看选区",
          workContext: {
            preset: "design" as const,
            canvasId: canvas.id,
            selectedCanvasElements: [{ id: node.id }],
          },
        };
        // 保持在输入已接纳、尚未派发的阶段，验证排队时的上下文，无需请求外部模型。
        const send = await prepareSend(fixture, task, payload);
        const sent = await send();
        expect(protocol.commandAckSchema.parse(sent?.result)).toMatchObject({
          status: "accepted",
          result: { delivery: "startNow" },
        });
        await canvases.saveCanvasContent(
          actor,
          canvas.id,
          canvas.content,
          saved.revision,
        );
        const stale = await prepareSend(fixture, task, payload);
        await expect(stale()).rejects.toThrow("画布选区已改变");
        const compact = await task.command("compact", {});
        expect(compact.body.result).toMatchObject({
          status: "accepted",
          result: { delivery: "queue" },
        });
        const repository = createCodeUiRepository(fixture.database.persistence);
        const root = await repository.find(actor.instanceId, task.sessionId);
        const queued = root?.state?.inputs?.find(
          (input) => input.intent.kind === "compact",
        );
        expect(queued?.intent.workContext).toEqual({ preset: "design" });
        expect(queued?.intent).toMatchObject({
          mode: "edit",
          planEnabled: true,
        });
        await task.command("stop", {});
      } finally {
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it("运行已登记后删除画布会结算为未开始并保留未提交改动", async () => {
      const fixture = await createCodeUiHttpFixture();
      const model = await heldModel();
      let host: Host | undefined;
      let barrier: Awaited<ReturnType<typeof insertBarrier>> | undefined;
      let publishing: Promise<void> | undefined;
      try {
        const task = await createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
        });
        host = task;
        const settings = await fixture.client.request(
          "/api/instance/settings",
          { codeAutoCommitEnabled: true },
          "PATCH",
        );
        expect(settings.status, JSON.stringify(settings.body)).toBe(200);
        const git = async (...args: string[]) =>
          (
            await promisify(execFile)("git", args, { cwd: task.workspacePath })
          ).stdout.trim();
        await git("commit", "--allow-empty", "-m", "测试起点");
        const initialHead = await git("rev-parse", "HEAD");
        const fileName = "pending-note.txt";
        await writeFile(join(task.workspacePath, fileName), "用户自己的改动\n");
        expect(await git("status", "--porcelain", "--", fileName)).toBe(
          `?? ${fileName}`,
        );
        const sql = fixture.database.persistence.forInstance(
          fixture.actor.instanceId,
        );
        await sql.execute(
          "update public.projects set enabled_modes=array['code','design'] where instance_id=:instance and id=$1",
          [task.projectId],
        );
        const created = await fixture.client.request(
          `/api/projects/${task.projectId}/canvases`,
          { name: "等待运行的画布" },
        );
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const { canvas } = canvasCreateResponseSchema.parse(created.body);
        barrier = await insertBarrier(fixture, task.sessionId);
        const send = await prepareSend(fixture, task, {
          text: "检查当前画布",
          workContext: { preset: "design", canvasId: canvas.id },
        });
        const sent = await send();
        expect(protocol.commandAckSchema.parse(sent?.result).status).toBe(
          "accepted",
        );
        if (!sent?.publish) throw new Error("发送未提供运行发布函数");
        publishing = sent.publish();
        await barrier.waitBlocked();
        const deleted = await fixture.client.request(
          `/api/canvases/${canvas.id}`,
          { expectedRevision: canvas.revision },
          "DELETE",
        );
        expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
        await barrier.release();
        await publishing;
        const failed = await snapshot(task);
        expect(failed.control.phase).toBe("error");
        const message = "画布已删除或不属于当前项目，请重新选择。";
        expect(failed.control.lastError?.message).toBe(message);
        const persisted = await fixture.database.persistence.queryOne(
          "select status, error_code, error_message, completed_at from public.agent_runs where session_id=$1",
          [task.sessionId],
        );
        expect(persisted).toMatchObject({
          status: "failed",
          error_code: "run_not_started",
          error_message: message,
          completed_at: expect.anything(),
        });
        const { attempt, historyPath } = await readFailedStartHistory(
          fixture,
          task,
          message,
        );
        expect(
          await sql.query(
            "select phase from public.agent_turn_boundaries where instance_id=:instance and run_id=$1",
            [attempt.runId],
          ),
        ).toEqual([]);
        expect(
          protocol.commandAckSchema.parse((await send())?.result).status,
        ).toBe("duplicate");
        expect(model.requests).toHaveLength(0);
        expect(
          taskRunsResponseSchema.parse(
            (await fixture.client.request(historyPath)).body,
          ).runs,
        ).toEqual([attempt]);
        expect(await git("rev-parse", "HEAD")).toBe(initialHead);
        expect(await git("status", "--porcelain", "--", fileName)).toBe(
          `?? ${fileName}`,
        );

        const sendNext = await prepareSend(fixture, task, {
          text: "继续工作",
          workContext: { preset: "code" },
        });
        const next = await sendNext();
        expect(protocol.commandAckSchema.parse(next?.result).status).toBe(
          "accepted",
        );
        if (!next?.publish) throw new Error("后续请求未提供运行发布函数");
        publishing = next.publish();
        await Promise.race([
          model.firstRequest,
          publishing.then(() => {
            throw new Error("后续运行未请求模型便已结束");
          }),
        ]);
        model.finish(0);
        await publishing;
        expect((await snapshot(task)).control.phase).toBe("completedSuccess");
        expect(await git("log", "-1", "--format=%P")).toBe(initialHead);
        expect(await git("show", `HEAD:${fileName}`)).toBe("用户自己的改动");
      } finally {
        await barrier?.close();
        await model.close();
        await publishing?.catch(() => {});
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it("派发记录写入等待时规划设置不改变授权，收窄工作区权限后旧输入失效", async () => {
      const fixture = await createCodeUiHttpFixture();
      const model = await heldModel();
      let host: Host | undefined;
      try {
        host = await createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
        });
        await dispatchInvalidatedInput(fixture, host, model);
        const next = await host.command("sendText", {
          text: "NEW_INPUT_AFTER_INVALIDATED_DISPATCH",
        });
        expect(next.body.result.status).toBe("accepted");
        const current = host;
        await vi.waitFor(
          async () => {
            expect(model.requests).toHaveLength(1);
            const running = await snapshot(current);
            expect(running.control.phase).toBe("running");
            expect(
              running.rows.window.filter((row) => row.kind === "assistantText"),
            ).toContainEqual(expect.objectContaining({ text: "正在运行 1" }));
          },
          { timeout: 30_000 },
        );
        expect(JSON.stringify(model.requests[0]?.body.messages)).toContain(
          "NEW_INPUT_AFTER_INVALIDATED_DISPATCH",
        );
        const running = await snapshot(host);
        const active = running.control.activeWorks.find(
          (work) => work.kind === "primaryTurn",
        )?.foregroundExecutionId;
        if (!active) throw new Error("同Task新输入未获得真实前台身份");
        expect(
          (
            await host.command("stop", {
              expectedForegroundExecutionId: active,
            })
          ).body.result.status,
        ).toBe("accepted");
      } finally {
        try {
          if (host) {
            try {
              const current = await snapshot(host);
              if (current.control.canStop) await host.command("stop", {});
            } finally {
              await host.dispose();
            }
          }
        } finally {
          try {
            await model.close();
          } finally {
            await fixture.close();
          }
        }
      }
    }, 120_000);
  },
);
