import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  codeTaskScopeResponseSchema,
  zcodeUiProtocol as protocol,
} from "@kenfutwork/shared";
import { describe, expect, it, vi } from "vitest";
import { runFileOperation } from "../code-tools/file-operations.js";
import { createCodeUiHttpFixture } from "./code-ui-http.fixture.js";
import { waitPhase } from "./history-fork.fixture.js";
import { createCodeSessionFixture } from "./host-session.fixture.js";
import { heldModel } from "./model-stream.fixture.js";

type Host = Awaited<ReturnType<typeof createCodeSessionFixture>>;
type Model = Awaited<ReturnType<typeof heldModel>>;
type HttpFixture = Awaited<ReturnType<typeof createCodeUiHttpFixture>>;
type ModelTools = NonNullable<
  NonNullable<Parameters<typeof heldModel>[0]>["toolsByRequest"]
>;
const FILE_SENTINEL = "PERMISSION_SUBMISSION_REAL_FILE_532d";

async function snapshot(host: Host) {
  return protocol.conversationSnapshotSchema.parse(await host.snapshot());
}

async function switchPermission(host: Host, mode: "build" | "yolo") {
  const current = await snapshot(host);
  const changed = await host.command(
    "switchCollaborationMode",
    { mode },
    undefined,
    {
      baseRevision: current.revision,
      baseLogEpoch: current.logEpoch,
    },
  );
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  expect(changed.body.result.status).toBe("accepted");
}

async function scope(host: Host) {
  const result = await host.client.request(
    `/api/code-ui/tasks/${host.sessionId}/scope`,
  );
  expect(result.status).toBe(200);
  return codeTaskScopeResponseSchema.parse(result.body).scope;
}

async function toolResult(host: Host, name: "Read" | "Write") {
  return vi.waitFor(
    async () => {
      const row = (await snapshot(host)).rows.window.find(
        (entry) => entry.kind === "toolCall" && entry.toolName === name,
      );
      if (
        row?.kind !== "toolCall" ||
        !["success", "error"].includes(row.status)
      )
        throw new Error("真实文件工具尚未返回终态");
      return row;
    },
    { timeout: 30_000 },
  );
}

async function fileContent(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return null;
    throw error;
  }
}

async function withTask(
  initialMode: "build" | "yolo",
  tool: "Read" | "Write" | undefined,
  run: (input: {
    host: Host;
    model: Model;
    outside: string;
    fixture: HttpFixture;
    toolsByRequest: ModelTools;
  }) => Promise<void>,
  onRequest?: (index: number) => Promise<void>,
) {
  const fixture = await createCodeUiHttpFixture();
  const outside = join(fixture.directory, "permission-outside.txt");
  if (tool === "Read") await writeFile(outside, FILE_SENTINEL);
  const toolsByRequest: ModelTools = {};
  const model = await heldModel({
    toolsByRequest,
    ...(onRequest ? { onRequest } : {}),
    ...(tool
      ? {
          initialTool: {
            id: `permission-${tool.toLowerCase()}`,
            name: tool,
            arguments:
              tool === "Write"
                ? { file_path: outside, content: FILE_SENTINEL }
                : { file_path: outside },
          },
        }
      : {}),
  });
  let host: Host | undefined;
  try {
    host = await createCodeSessionFixture(model.baseUrl, {
      client: fixture.client,
      initialConfig: { mode: initialMode, planEnabled: false },
    });
    await run({ host, model, outside, fixture, toolsByRequest });
  } finally {
    if (host) {
      if ((await snapshot(host)).control.canStop)
        await host.command("stop", {});
      await host.dispose();
    }
    await model.close();
    await fixture.close();
  }
}

// 原HTTP/SSE、已有Task、真实PG与文件工具；仅外部模型输出受控。
describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "基础权限点击接纳与真实Task工作域 integration",
  () => {
    it.each(["allowOnce", "deny"])(
      "本轮切换完全访问保留原审批 %s，下一次操作按新权限执行",
      async (optionId) => {
        await withTask(
          "build",
          undefined,
          async ({ host, outside, model, toolsByRequest }) => {
            const inside = join(host.workspacePath, "original.txt");
            toolsByRequest[0] = {
              id: "pending-write",
              name: "Write",
              arguments: { file_path: inside, content: FILE_SENTINEL },
            };
            toolsByRequest[1] = {
              id: "next-write",
              name: "Write",
              arguments: { file_path: outside, content: FILE_SENTINEL },
            };
            await host.command("sendText", { text: "在原会话继续写文件" });
            const waiting = await vi.waitFor(
              async () => {
                const current = await snapshot(host);
                expect(current.pendingInteractions).toHaveLength(1);
                return current;
              },
              { timeout: 30_000 },
            );
            const interactionId = waiting.pendingInteractions[0]!.interactionId;
            await switchPermission(host, "yolo");
            const updated = await snapshot(host);
            expect(updated.pendingInteractions).toEqual(
              waiting.pendingInteractions,
            );
            expect(updated.config.mode).toBe("yolo");
            expect((await scope(host)).sandboxMode).toBe("danger-full-access");
            expect(await fileContent(inside)).toBeNull();
            const answered = await host.command("resolveInteraction", {
              interactionId,
              answer: { optionId },
            });
            expect(answered.body.result.status).toBe("accepted");
            await vi.waitFor(
              async () => {
                expect(await fileContent(outside)).toBe(FILE_SENTINEL);
              },
              { timeout: 15_000 },
            );
            expect(await fileContent(inside)).toBe(
              optionId === "allowOnce" ? FILE_SENTINEL : null,
            );
            expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(
              "文件模式：danger-full-access",
            );
            const current = await snapshot(host);
            expect(current.pendingInteractions).toEqual([]);
            expect(
              current.control.activeWorks.map(
                (work) => work.foregroundExecutionId,
              ),
            ).toEqual(
              waiting.control.activeWorks.map(
                (work) => work.foregroundExecutionId,
              ),
            );
          },
        );
      },
      90_000,
    );

    it.each(["切换途中", "切换完成后"] as const)(
      "打开完全访问时保留已弹出的计划审批，%s确认后才退出规划",
      checkPlanApproval,
      90_000,
    );

    async function checkPlanApproval(when: "切换途中" | "切换完成后") {
      await withTask("build", undefined, async (input) => {
        const { host, toolsByRequest, fixture } = input;
        toolsByRequest[0] = {
          id: "request-plan-approval",
          name: "ExitPlanMode",
          arguments: { plan: "检查现有测试，再修改计算器。" },
        };
        await host.command("sendText", { text: "提交计划", planEnabled: true });
        const pending = await vi.waitFor(
          async () => {
            const current = await snapshot(host);
            expect(current.pendingInteractions).toHaveLength(1);
            return current.pendingInteractions[0]!;
          },
          { timeout: 30_000 },
        );
        expect(pending.payload).toMatchObject({ toolName: "ExitPlanMode" });
        const approve = () =>
          host.command("resolveInteraction", {
            interactionId: pending.interactionId,
            answer: { action: "accept", content: { answer_0: "approve" } },
          });
        let response: Awaited<ReturnType<typeof approve>>;
        if (when === "切换途中") {
          let answer!: ReturnType<typeof approve>;
          const detach = fixture.app.kernel
            .get("executionScopes")
            .onRevoke(async () => {
              answer = approve();
              await new Promise((resolve) => setTimeout(resolve, 300));
            });
          try {
            await switchPermission(host, "yolo");
            response = await answer;
          } finally {
            detach();
          }
        } else {
          await switchPermission(host, "yolo");
          const current = await snapshot(host);
          expect(current.pendingInteractions).toEqual([pending]);
          expect(current.config).toMatchObject({
            mode: "yolo",
            planEnabled: true,
          });
          response = await approve();
        }
        expect(response.body.result.status).toBe("accepted");
        await vi.waitFor(
          async () => {
            const updated = await snapshot(host);
            expect(updated.config).toMatchObject({
              mode: "yolo",
              planEnabled: false,
            });
            expect(updated.pendingInteractions).toEqual([]);
          },
          { timeout: 15_000 },
        );
      });
    }

    it.each(["build", "yolo"] as const)(
      "从 %s 切换权限时仅中止失去授权的文件读取",
      async (initial) => {
        await withTask(initial, undefined, async (input) => {
          const { host, fixture, outside } = input;
          const handle = await fixture.app.kernel
            .get("executionScopes")
            .openTask(fixture.actor, host.sessionId);
          const expanding = initial === "build";
          const path = await handle.resolvePath(
            expanding ? "inside.txt" : outside,
            "read",
          );
          await writeFile(path, FILE_SENTINEL);
          let release!: () => void;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          const reading = runFileOperation(
            handle,
            undefined,
            async (signal) => {
              signal.addEventListener("abort", release, { once: true });
              await gate;
              return readFile(path, { encoding: "utf8", signal });
            },
          );
          const mode = expanding ? "yolo" : "build";
          const [result, changed] = await Promise.allSettled([
            reading,
            switchPermission(host, mode).finally(release),
          ]);
          if (changed.status === "rejected") throw changed.reason;
          if (expanding)
            expect(result).toEqual({
              status: "fulfilled",
              value: FILE_SENTINEL,
            });
          else
            expect(result).toMatchObject({
              status: "rejected",
              reason: { name: "AbortError" },
            });
          // 旧操作仍受原授权和新授权的共同约束。
          await expect(
            handle.resolvePath(outside, "read"),
          ).rejects.toMatchObject({ code: "path_denied" });
        });
      },
      90_000,
    );

    it("放宽权限途中原文件搜索可以继续检查路径，仍不能越界", async () => {
      await withTask("build", undefined, async ({ fixture, host, outside }) => {
        const scopes = fixture.app.kernel.get("executionScopes");
        const handle = await scopes.openTask(fixture.actor, host.sessionId);
        const path = await handle.resolvePath("inside.txt", "write");
        await writeFile(path, FILE_SENTINEL);
        const detach = scopes.onRevoke(async () => {
          const page = await handle.backend.globPage({ pattern: "*.txt" });
          expect(page.files.map((file) => file.path)).toContain(path);
          await expect(
            handle.resolvePath(outside, "read"),
          ).rejects.toMatchObject({ code: "path_denied" });
        });
        try {
          await switchPermission(host, "yolo");
        } finally {
          detach();
        }
      });
    }, 90_000);

    it("模型在权限切换途中返回工具时当前轮继续执行", async () => {
      let release!: () => void;
      const response = new Promise<void>((resolve) => {
        release = resolve;
      });
      await withTask(
        "build",
        "Read",
        async ({ host, fixture, model }) => {
          const detach = fixture.app.kernel
            .get("executionScopes")
            .onRevoke(async () => {
              release();
              await vi.waitFor(() =>
                expect(model.requests[0]?.closed).toBe(true),
              );
              // 让模型的工具调用在这次真实权限更新期间到达。
              await new Promise((resolve) => setTimeout(resolve, 300));
            });
          try {
            await host.command("sendText", { text: "读取文件" });
            await model.firstRequest;
            await switchPermission(host, "yolo");
            expect((await snapshot(host)).control.lastError).toBeNull();
            const read = await toolResult(host, "Read");
            expect(read.status).toBe("success");
            expect(JSON.stringify(read.output)).toContain(FILE_SENTINEL);
          } finally {
            release();
            detach();
          }
        },
        () => response,
      );
    }, 90_000);

    it("切换权限后队列中未显式选档的输入仍受原目录限制", async () => {
      await withTask(
        "build",
        undefined,
        async ({ host, outside, model, toolsByRequest }) => {
          await writeFile(outside, FILE_SENTINEL);
          toolsByRequest[1] = {
            id: "queued-read",
            name: "Read",
            arguments: { file_path: outside },
          };
          await host.command("sendText", { text: "正在处理" });
          await model.firstRequest;
          await host.command("sendText", {
            text: "按已有授权排队",
            requestedDelivery: "queue",
          });
          await switchPermission(host, "yolo");
          model.finish(0);
          const result = await toolResult(host, "Read");
          expect(result.status).toBe("error");
          expect(JSON.stringify(result.output)).not.toContain(FILE_SENTINEL);
          expect((await scope(host)).sandboxMode).toBe("workspace-write");
        },
      );
    }, 90_000);

    it("菜单收紧后已排队的全权输入不能重新扩大权限", async () => {
      await withTask(
        "yolo",
        undefined,
        async ({ host, outside, model, toolsByRequest }) => {
          await writeFile(outside, FILE_SENTINEL);
          toolsByRequest[1] = {
            id: "queued-restricted-read",
            name: "Read",
            arguments: { file_path: outside },
          };
          await host.command("sendText", { text: "正在处理" });
          await model.firstRequest;
          await host.command("sendText", {
            text: "排队读取文件",
            mode: "yolo",
            requestedDelivery: "queue",
          });
          await switchPermission(host, "build");
          model.finish(0);
          const result = await toolResult(host, "Read");
          expect(result.status).toBe("error");
          expect(JSON.stringify(result.output)).not.toContain(FILE_SENTINEL);
          expect((await snapshot(host)).config.mode).toBe("build");
          expect((await scope(host)).sandboxMode).toBe("workspace-write");
        },
      );
    }, 90_000);

    it("批准的计划超过普通文件读取上限时仍可继续对话", async () => {
      await withTask(
        "build",
        undefined,
        async ({ fixture, host, model, toolsByRequest }) => {
          const settings = await host.client.request(
            "/api/instance/settings",
            { codeReadMaxBytes: 1024 },
            "PATCH",
          );
          expect(settings.status).toBe(200);
          const plan = "Work".repeat(512);
          toolsByRequest[0] = {
            id: "long-plan",
            name: "ExitPlanMode",
            arguments: { plan },
          };
          await host.command("sendText", {
            text: "提交计划",
            planEnabled: true,
          });
          const pending = await vi.waitFor(
            async () => {
              const item = (await snapshot(host)).pendingInteractions[0];
              expect(item?.payload).toMatchObject({ toolName: "ExitPlanMode" });
              return item!;
            },
            { timeout: 30_000 },
          );
          const approved = await host.command("resolveInteraction", {
            interactionId: pending.interactionId,
            answer: { action: "accept", content: { answer_0: "approve" } },
          });
          expect(approved.body.result.status).toBe("accepted");
          await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
            timeout: 30_000,
          });
          model.finish(1);
          await waitPhase(fixture, host.sessionId, "completedSuccess");
          await host.command("sendText", { text: "继续" });
          await vi.waitFor(() => expect(model.requests).toHaveLength(3), {
            timeout: 30_000,
          });
          expect(JSON.stringify(model.requests[2]?.body.messages)).toContain(
            plan,
          );
          model.finish(2);
          await waitPhase(fixture, host.sessionId, "completedSuccess");
        },
      );
    }, 90_000);

    it("菜单更新权限失败后恢复目录，直接发送新消息可继续原会话", async () => {
      await withTask("build", undefined, async ({ host, fixture, model }) => {
        const moved = join(fixture.directory, "moved-project");
        const detach = fixture.app.kernel
          .get("executionScopes")
          .onRevoke(() => rename(host.workspacePath, moved));
        try {
          const current = await snapshot(host);
          const changed = await host.command(
            "switchCollaborationMode",
            { mode: "yolo" },
            undefined,
            { baseRevision: current.revision, baseLogEpoch: current.logEpoch },
          );
          expect(changed.body.result.status).toBe("failed");
          expect(changed.body.result.message).toContain("目录");
          const latest = await snapshot(host);
          const preference = await host.command(
            "setFollowupMode",
            { mode: "guide" },
            undefined,
            { baseRevision: latest.revision, baseLogEpoch: latest.logEpoch },
          );
          expect(preference.status, JSON.stringify(preference.body)).toBe(200);
          expect(preference.body.result.status).toBe("accepted");
          expect((await snapshot(host)).config.followupMode).toBe("guide");
          expect(model.requests).toHaveLength(0);
        } finally {
          detach();
          await rename(moved, host.workspacePath);
        }
        const sent = await host.command("sendText", { text: "继续对话" });
        expect(sent.status, JSON.stringify(sent.body)).toBe(200);
        expect(sent.body.result.status).toBe("accepted");
        await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
          timeout: 30_000,
        });
        expect((await snapshot(host)).config.mode).toBe("build");
        expect((await scope(host)).sandboxMode).toBe("workspace-write");
      });
    }, 90_000);

    it("上次授权未完成时新消息按本次选择核验权限，只执行新输入", async () => {
      await withTask("build", undefined, async ({ host, fixture, model }) => {
        const moved = join(fixture.directory, "moved-project");
        const detach = fixture.app.kernel
          .get("executionScopes")
          .onRevoke(() => rename(host.workspacePath, moved));
        const commandId = randomUUID();
        const original = { text: "上次输入", mode: "yolo" };
        try {
          const sent = await host.command("sendText", original, commandId);
          expect(sent.body.result.status).toBe("accepted");
          await vi.waitFor(
            async () =>
              expect((await snapshot(host)).control.phase).toBe("error"),
            { timeout: 30_000 },
          );
        } finally {
          detach();
          await rename(moved, host.workspacePath);
        }
        expect(
          (await host.command("sendText", original, commandId)).status,
        ).toBe(200);
        expect(model.requests).toHaveLength(0);
        const implicit = await host.command("sendText", { text: "普通输入" });
        expect(implicit.body.result.status).toBe("accepted");
        await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
          timeout: 30_000,
        });
        expect((await scope(host)).sandboxMode).toBe("workspace-write");
        expect((await snapshot(host)).config.mode).toBe("build");
        model.finish(0);
        await waitPhase(fixture, host.sessionId, "completedSuccess");
        const next = await host.command("sendText", {
          text: "这次输入",
          mode: "yolo",
        });
        expect(next.status, JSON.stringify(next.body)).toBe(200);
        expect(next.body.result.status).toBe("accepted");
        await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
          timeout: 30_000,
        });
        expect(JSON.stringify(model.requests[1]!.body.messages)).toContain(
          "这次输入",
        );
        expect((await scope(host)).sandboxMode).toBe("danger-full-access");
      });
    }, 90_000);

    it("已有build Task发送yolo输入后，公开作用域及实际Run都能写授权根外的本机文件", async () => {
      await withTask("build", "Write", async ({ host, outside }) => {
        expect((await scope(host)).sandboxMode).toBe("workspace-write");
        expect(
          (
            await host.command("sendText", {
              text: "以本次完全访问选择写文件",
              mode: "yolo",
              planEnabled: false,
            })
          ).body.result.status,
        ).toBe("accepted");
        const written = await toolResult(host, "Write");
        expect.soft((await scope(host)).sandboxMode).toBe("danger-full-access");
        expect.soft(written.status).toBe("success");
        expect.soft(await fileContent(outside)).toBe(FILE_SENTINEL);
        expect((await snapshot(host)).pendingInteractions).toEqual([]);
      });
    }, 90_000);

    it("已有yolo Task发送build输入后，公开作用域收窄且实际Run不能沿用全盘读取", async () => {
      await withTask("yolo", "Read", async ({ host }) => {
        expect((await scope(host)).sandboxMode).toBe("danger-full-access");
        expect(
          (
            await host.command("sendText", {
              text: "按本次变更前确认选择调查",
              mode: "build",
              planEnabled: false,
            })
          ).body.result.status,
        ).toBe("accepted");
        const read = await toolResult(host, "Read");
        expect.soft((await scope(host)).sandboxMode).toBe("workspace-write");
        expect.soft(read.status).toBe("error");
        expect.soft(JSON.stringify(read.output)).not.toContain(FILE_SENTINEL);
      });
    }, 90_000);

    it.each([
      {
        initial: "build",
        next: "yolo",
        before: "workspace-write",
        after: "danger-full-access",
      },
      {
        initial: "yolo",
        next: "build",
        before: "danger-full-access",
        after: "workspace-write",
      },
    ] as const)(
      "忙时$initial→$next的guide请求排队为新Run，不改旧Run工作域",
      async ({ initial, next, before, after }) => {
        await withTask(initial, undefined, async ({ host, model }) => {
          await host.command("sendText", { text: "保留原前台运行" });
          await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
            timeout: 30_000,
          });
          const first = (await snapshot(host)).control.activeWorks.find(
            (work) => work.kind === "primaryTurn",
          )?.foregroundExecutionId;
          if (!first) throw new Error("真实前台Run未建立");
          const queued = await host.command("sendText", {
            text: "本次权限选择的新工作",
            mode: next,
            planEnabled: false,
            requestedDelivery: "guide",
          });
          expect(queued.body.result.status).toBe("accepted");
          const waiting = await snapshot(host);
          const input = waiting.queue.items.find(
            (item) => item.text === "本次权限选择的新工作",
          );
          expect.soft(input?.delivery.admitted).toBe("queue");
          expect((await scope(host)).sandboxMode).toBe(before);
          expect(
            waiting.control.activeWorks.find(
              (work) => work.kind === "primaryTurn",
            )?.foregroundExecutionId,
          ).toBe(first);
          model.finish(0);
          await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
            timeout: 30_000,
          });
          const running = await snapshot(host);
          expect
            .soft(
              running.control.activeWorks.find(
                (work) => work.kind === "primaryTurn",
              )?.foregroundExecutionId,
            )
            .not.toBe(first);
          expect.soft((await scope(host)).sandboxMode).toBe(after);
        });
      },
      90_000,
    );

    it("同批yolo队列真实Write成功，后续build队列真实Read不能沿用全盘读取", async () => {
      await withTask(
        "build",
        undefined,
        async ({ host, model, outside, toolsByRequest }) => {
          toolsByRequest[1] = {
            id: "queue-full-write",
            name: "Write",
            arguments: { file_path: outside, content: FILE_SENTINEL },
          };
          toolsByRequest[3] = {
            id: "queue-final-read",
            name: "Read",
            arguments: { file_path: outside },
          };
          await host.command("sendText", {
            text: "先保留第一轮",
            mode: "build",
          });
          await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
            timeout: 30_000,
          });
          await host.command("sendText", {
            text: "下一轮完全访问",
            mode: "yolo",
            requestedDelivery: "queue",
          });
          await host.command("sendText", {
            text: "再下一轮变更前确认",
            mode: "build",
            requestedDelivery: "queue",
          });
          expect((await snapshot(host)).queue.items).toHaveLength(2);
          expect((await scope(host)).sandboxMode).toBe("workspace-write");
          model.finish(0);
          const written = await toolResult(host, "Write");
          expect.soft(written.status).toBe("success");
          expect.soft(await fileContent(outside)).toBe(FILE_SENTINEL);
          expect
            .soft((await scope(host)).sandboxMode)
            .toBe("danger-full-access");
          expect((await snapshot(host)).pendingInteractions).toEqual([]);
          await vi.waitFor(() => expect(model.requests).toHaveLength(3), {
            timeout: 30_000,
          });
          model.finish(2);
          const read = await toolResult(host, "Read");
          expect.soft((await scope(host)).sandboxMode).toBe("workspace-write");
          expect.soft(read.status).toBe("error");
          expect(JSON.stringify(read.output)).not.toContain(FILE_SENTINEL);
          expect((await snapshot(host)).queue.items).toEqual([]);
        },
      );
    }, 120_000);

    it("切换完全访问等待资源释放时可停止原运行，切换完成也不继续派发", async () => {
      await withTask("build", undefined, async ({ host, model, fixture }) => {
        await host.command("sendText", { text: "保持本轮直到停止" });
        await model.firstRequest;
        await host.command("sendText", { text: "保留在队列" });
        const current = await snapshot(host);
        expect(current.queue.items).toHaveLength(1);
        const execution = current.control.activeWorks.find(
          (work) => work.kind === "primaryTurn",
        )?.foregroundExecutionId;
        if (!execution || !current.taskControl)
          throw new Error("缺少停止目标或任务身份");
        const observation = { taskControl: current.taskControl };
        let entered = false;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const detach = fixture.app.kernel
          .get("executionScopes")
          .onRevoke(async ({ next }) => {
            if (next.taskId !== host.sessionId) return;
            entered = true;
            await gate;
          });
        const switching = switchPermission(host, "yolo");
        try {
          await vi.waitFor(() => expect(entered).toBe(true), {
            timeout: 30_000,
          });
          const stale = await host.command(
            "stop",
            { expectedForegroundExecutionId: randomUUID() },
            undefined,
            observation,
          );
          expect(stale.status, JSON.stringify(stale.body)).toBe(200);
          expect(stale.body.result).toMatchObject({
            status: "noop",
            reasonCode: "guard.stopTargetChanged",
          });
          expect((await snapshot(host)).control.canStop).toBe(true);
          const stopped = await host.command(
            "stop",
            { expectedForegroundExecutionId: execution },
            undefined,
            observation,
          );
          expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
          expect(stopped.body.result.status).toBe("accepted");
          await vi.waitFor(() => expect(model.requests[0]?.closed).toBe(true));
          expect((await snapshot(host)).control.phase).toBe(
            "completedInterrupted",
          );
        } finally {
          release();
          detach();
          await switching;
        }
        const after = await snapshot(host);
        expect(after.control.canStop).toBe(false);
        expect(after.queue).toMatchObject({
          autoDrain: false,
          pauseReason: "stopped",
          items: [{ text: "保留在队列" }],
        });
        expect(model.requests).toHaveLength(1);
      });
    }, 120_000);

    it("内部权限已更新但尚未派发时Stop获准，迟到接线不得执行模型或真实Write", async () => {
      await withTask(
        "build",
        "Write",
        async ({ host, model, outside, fixture }) => {
          let entered = false;
          let release!: () => void;
          const ready = new Promise<void>((resolve) => {
            release = resolve;
          });
          const stopListening = fixture.app.kernel
            .get("executionScopes")
            .onUpdated(async ({ next }) => {
              if (
                next.taskId !== host.sessionId ||
                next.sandboxMode !== "danger-full-access"
              )
                return;
              entered = true;
              await ready;
            });
          try {
            const accepted = await host.command("sendText", {
              text: "本次完整访问写入",
              mode: "yolo",
            });
            expect(accepted.body.result.status).toBe("accepted");
            await vi.waitFor(() => expect(entered).toBe(true), {
              timeout: 30_000,
            });
            const current = await snapshot(host);
            const execution = current.control.activeWorks.find(
              (work) => work.kind === "primaryTurn",
            )?.foregroundExecutionId;
            if (!execution) throw new Error("权限准备阶段缺少真实Run身份");
            expect(
              (
                await host.command("stop", {
                  expectedForegroundExecutionId: execution,
                })
              ).body.result.status,
            ).toBe("accepted");
            release();
            await vi.waitFor(
              async () =>
                expect((await snapshot(host)).control.phase).not.toBe(
                  "running",
                ),
              { timeout: 30_000 },
            );
            expect.soft(model.requests).toHaveLength(0);
            expect(await fileContent(outside)).toBeNull();
          } finally {
            release();
            stopListening();
          }
        },
      );
    }, 120_000);

    it("内部升权ready后的外部撤权胜过迟到代际迁移，不重新扩大权限或执行Write", async () => {
      await withTask(
        "build",
        "Write",
        async ({ host, model, outside, fixture }) => {
          let entered = false;
          let release!: () => void;
          const ready = new Promise<void>((resolve) => {
            release = resolve;
          });
          const stopListening = fixture.app.kernel
            .get("executionScopes")
            .onUpdated(async ({ next }) => {
              if (
                next.taskId !== host.sessionId ||
                next.sandboxMode !== "danger-full-access"
              )
                return;
              entered = true;
              await ready;
            });
          try {
            expect(
              (
                await host.command("sendText", {
                  text: "升权准备后发生明确撤权",
                  mode: "yolo",
                })
              ).body.result.status,
            ).toBe("accepted");
            await vi.waitFor(() => expect(entered).toBe(true), {
              timeout: 30_000,
            });
            const revoked = await host.client.request(
              `/api/code-ui/tasks/${host.sessionId}/scope`,
              { sandboxMode: "workspace-write" },
              "PATCH",
            );
            expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
            release();
            await vi.waitFor(
              async () =>
                expect((await snapshot(host)).control.phase).toBe("error"),
              { timeout: 30_000 },
            );
            expect
              .soft((await scope(host)).sandboxMode)
              .toBe("workspace-write");
            expect.soft(model.requests).toHaveLength(0);
            expect(await fileContent(outside)).toBeNull();
          } finally {
            release();
            stopListening();
          }
        },
      );
    }, 120_000);

    it("收紧权限后重试旧回复，项目内写入仍须等待确认", async () => {
      await withTask("yolo", undefined, async (task) => {
        const { host, model, toolsByRequest } = task;
        await host.command("sendText", {
          text: "原完全访问输入",
          mode: "yolo",
        });
        await model.firstRequest;
        model.finish(0);
        const target = await vi.waitFor(
          async () => {
            const current = await snapshot(host);
            expect(current.control.phase).toBe("completedSuccess");
            const row = current.rows.window
              .filter((entry) => entry.kind === "assistantText")
              .at(-1);
            if (!row?.actions?.canRetry) throw new Error("等待可重试的回复");
            return { rowId: row.rowId, entityId: row.entityId };
          },
          { timeout: 30_000 },
        );
        await switchPermission(host, "build");
        const file = join(host.workspacePath, "retry.txt");
        toolsByRequest[1] = {
          id: "retry-write",
          name: "Write",
          arguments: { file_path: file, content: FILE_SENTINEL },
        };
        const current = await snapshot(host);
        const guard = {
          baseRevision: current.revision,
          baseLogEpoch: current.logEpoch,
        };
        const retried = await host.command(
          "retryTurn",
          { target },
          undefined,
          guard,
        );
        expect(retried.body.result.status).toBe("accepted");
        const waiting = await vi.waitFor(
          async () => {
            const updated = await snapshot(host);
            expect(
              updated.pendingInteractions.length > 0 ||
                model.requests.length > 2,
            ).toBe(true);
            return updated;
          },
          { timeout: 30_000 },
        );
        expect(waiting.config.mode).toBe("build");
        expect(waiting.pendingInteractions[0]?.payload).toMatchObject({
          toolName: "Write",
        });
        expect(await fileContent(file)).toBeNull();
      });
    }, 120_000);

    it("历史yolo轮次在明确收窄后重试，不重新签发旧全权且真实Read仍被拒绝", async () => {
      await withTask(
        "yolo",
        undefined,
        async ({ host, model, outside, toolsByRequest }) => {
          await writeFile(outside, FILE_SENTINEL);
          await host.command("sendText", {
            text: "原完全访问输入",
            mode: "yolo",
          });
          await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
            timeout: 30_000,
          });
          model.finish(0);
          await vi.waitFor(
            async () =>
              expect((await snapshot(host)).control.phase).toBe(
                "completedSuccess",
              ),
            { timeout: 30_000 },
          );
          const completed = await snapshot(host);
          const target = completed.rows.window
            .filter((row) => row.kind === "assistantText")
            .at(-1);
          if (target?.kind !== "assistantText" || !target.actions?.canRetry)
            throw new Error("原轮次没有公开可重试正文");
          expect(
            (
              await host.client.request(
                `/api/code-ui/tasks/${host.sessionId}/scope`,
                { sandboxMode: "workspace-write" },
                "PATCH",
              )
            ).status,
          ).toBe(200);
          toolsByRequest[1] = {
            id: "retry-read",
            name: "Read",
            arguments: { file_path: outside },
          };
          const current = await snapshot(host);
          const retried = await host.command(
            "retryTurn",
            {
              target: { rowId: target.rowId, entityId: target.entityId },
            },
            undefined,
            { baseRevision: current.revision, baseLogEpoch: current.logEpoch },
          );
          expect(retried.body.result.status, JSON.stringify(retried.body)).toBe(
            "accepted",
          );
          const read = await toolResult(host, "Read");
          expect.soft((await scope(host)).sandboxMode).toBe("workspace-write");
          expect.soft(read.status).toBe("error");
          expect(JSON.stringify(read.output)).not.toContain(FILE_SENTINEL);
        },
      );
    }, 120_000);
  },
);
