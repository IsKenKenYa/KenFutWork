// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  codeTaskScopeResponseSchema,
  type zcodeUiProtocol as protocol,
} from "@kenfutwork/shared";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { createCodeSessionFixture } from "../../server/src/features/code-ui/host-session.fixture.js";
import {
  createPublicSiblingTask,
  type OriginalSessionView,
  type PublicFixture,
  renderOriginalSession,
} from "./setup/code-public-session";

type Host = Awaited<ReturnType<typeof createCodeSessionFixture>>;
type Fixture = PublicFixture & { origin: string; cookie: string };
const fixturePath = fileURLToPath(
  new URL(
    "../../server/src/features/code-ui/code-ui-http.fixture.ts",
    import.meta.url,
  ),
);
const historyPath = fileURLToPath(
  new URL(
    "../../server/src/features/code-ui/history-fork.fixture.ts",
    import.meta.url,
  ),
);
type History = {
  snapshot(
    fixture: PublicFixture,
    id: string,
  ): Promise<protocol.ConversationSnapshot>;
  waitPhase(
    fixture: PublicFixture,
    id: string,
    phase: string,
  ): Promise<protocol.ConversationSnapshot>;
};
let releaseDom: (() => void) | undefined;

// Node 的 fetch 没有浏览器 Cookie 存储。仅为当前服务附上真实的会话凭据。
async function connectMenu(fixture: Fixture) {
  const surface = await import("@zui/host/surfaceApi.js");
  const request = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== fixture.baseUrl || init?.credentials !== "include")
      return request(input, init);
    const headers = new Headers(init.headers);
    if (headers.has("authorization")) return request(input, init);
    headers.set("origin", fixture.origin);
    headers.set("cookie", fixture.cookie);
    return request(input, { ...init, headers });
  });
  surface.setSurfaceApiBase(fixture.baseUrl);
}

async function clickPermission(
  view: OriginalSessionView["view"],
  label: string,
) {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  const trigger = await view.findByTestId("chat-mode-select-trigger");
  expect(trigger.closest('[aria-hidden="true"]') === null).toBe(true);
  await waitFor(() => expect(trigger.hasAttribute("disabled")).toBe(false));
  await user.click(trigger);
  await user.click(await view.findByRole("menuitemradio", { name: label }));
  return { trigger, user };
}

async function selectPermission(
  view: OriginalSessionView["view"],
  label: string,
) {
  const { trigger } = await clickPermission(view, label);
  await waitFor(() => expect(trigger.textContent).toContain(label));
}

afterEach(async () => {
  cleanup();
  const surface = await import("@zui/host/surfaceApi.js");
  surface.setSurfaceApiBase("");
  releaseDom?.();
  releaseDom = undefined;
  vi.unstubAllGlobals();
});

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "原SessionPane审批GUI公开接线 integration",
  () => {
    it("切换权限仅影响当前任务，切换会话后保留选择并能改回原权限", async () => {
      const httpLoading: Promise<{
        createCodeUiHttpFixture(): Promise<Fixture>;
      }> = import(fixturePath);
      const [http, sessions, history] = await Promise.all([
        httpLoading,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import(historyPath) as Promise<History>,
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      try {
        const task = await sessions.createCodeSessionFixture(fixture.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "build", planEnabled: false },
        });
        host = task;
        const defaults = await task.client.request("/api/permissions/tier");
        expect(defaults.status).toBe(200);
        await connectMenu(fixture);
        session = await renderOriginalSession(fixture, task);
        releaseDom = session.releaseDom;
        const { view } = session;
        for (const [label, mode, sandboxMode] of [
          ["完全访问", "yolo", "danger-full-access"],
          ["变更前确认", "build", "workspace-write"],
        ] as const) {
          await selectPermission(view, label);
          const current = await history.snapshot(fixture, task.sessionId);
          expect(current.config.mode).toBe(mode);
          const result = await task.client.request(
            `/api/code-ui/tasks/${task.sessionId}/scope`,
          );
          expect(
            codeTaskScopeResponseSchema.parse(result.body).scope.sandboxMode,
          ).toBe(sandboxMode);
          const settings = await task.client.request("/api/permissions/tier");
          expect(settings.body.tier).toBe(defaults.body.tier);
          if (mode === "yolo") {
            const sibling = await createPublicSiblingTask(task);
            for (const [id, expected] of [
              [sibling, "变更前确认"],
              [task.sessionId, "完全访问"],
            ] as const) {
              session.showSession(id);
              await waitFor(() =>
                expect(
                  view.getByTestId("chat-mode-select-trigger").textContent,
                ).toContain(expected),
              );
            }
          }
        }
      } finally {
        session?.dispose();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it.each(["立即发送", "切换会话再发送"] as const)(
      "收紧权限后%s，等待原命令回执并按新权限提交",
      verifyRestrictedSend,
      120_000,
    );

    async function verifyRestrictedSend(action: "立即发送" | "切换会话再发送") {
      const httpLoading: Promise<{
        createCodeUiHttpFixture(): Promise<Fixture>;
      }> = import(fixturePath);
      const [http, sessions, streams, history, drafts] = await Promise.all([
        httpLoading,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import("../../server/src/features/code-ui/model-stream.fixture.js"),
        import(historyPath) as Promise<History>,
        import("@zui/v4/composer/composerDraftStore.js"),
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      const model = await streams.heldModel();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      try {
        const task = await sessions.createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "yolo", planEnabled: false },
        });
        host = task;
        await task.command("sendText", {
          text: "HOLD_CURRENT_RUN",
          mode: "yolo",
          planEnabled: false,
        });
        await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
          timeout: 30_000,
        });
        await connectMenu(fixture);
        const request = globalThis.fetch;
        const sent: unknown[] = [];
        let held = false;
        // 仅延后真实权限命令的回执，让发送与权限选择发生在同一轮操作中。
        vi.stubGlobal(
          "fetch",
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            if (
              url !== `${fixture.baseUrl}/api/code-ui/rpc` ||
              typeof init?.body !== "string"
            )
              return request(input, init);
            const command = JSON.parse(init.body).args?.[0]?.envelope;
            if (command?.type === "sendText") sent.push(command.payload);
            const response = await request(input, init);
            if (command?.type === "switchCollaborationMode") {
              held = true;
              await gate;
            }
            return response;
          },
        );
        const draftKey = [
          task.workspacePath,
          JSON.stringify([task.projectId, task.workspacePath]),
          task.sessionId,
        ] as const;
        session = await renderOriginalSession(fixture, task, () =>
          drafts.persistV4ComposerDraft(...draftKey, {
            text: "SEND_AFTER_RESTRICT",
          }),
        );
        releaseDom = session.releaseDom;
        const { view } = session;
        await waitFor(() => {
          expect(
            view.getByTestId("chat-mode-select-trigger").textContent,
          ).toContain("完全访问");
          expect(drafts.readV4ComposerDraft(...draftKey)).toMatchObject({
            mode: "yolo",
            modeSource: "explicit",
          });
        });
        const { user } = await clickPermission(view, "变更前确认");
        await vi.waitFor(() => expect(held).toBe(true));
        if (action === "切换会话再发送") {
          const sibling = await createPublicSiblingTask(task);
          session.showSession(sibling);
          release();
          await waitFor(() => {
            const trigger = view.getByTestId("chat-mode-select-trigger");
            expect(trigger.hasAttribute("disabled")).toBe(false);
            expect(trigger.textContent).toContain("变更前确认");
            expect(drafts.readV4ComposerDraft(...draftKey)).toMatchObject({
              text: "SEND_AFTER_RESTRICT",
              mode: "build",
              modeSource: "explicit",
            });
          });
          session.showSession(task.sessionId);
          await waitFor(() => {
            expect(view.getByTestId("v4-composer-input").textContent).toContain(
              "SEND_AFTER_RESTRICT",
            );
            expect(
              view.getByTestId("v4-composer-send").hasAttribute("disabled"),
            ).toBe(false);
          });
        }
        const send = view.getByTestId("v4-composer-send");
        expect(send.hasAttribute("disabled")).toBe(false);
        await user.click(send);
        if (action === "立即发送") expect(sent).toHaveLength(0);
        release();
        const queued = await vi.waitFor(
          async () => {
            const current = await history.snapshot(fixture, task.sessionId);
            expect(current.queue.items).toHaveLength(1);
            return current.queue.items[0];
          },
          { timeout: 15_000 },
        );
        const input = {
          text: "SEND_AFTER_RESTRICT",
          mode: "build",
          planEnabled: false,
        };
        expect(sent).toEqual([expect.objectContaining(input)]);
        expect(queued).toMatchObject(input);
      } finally {
        release();
        session?.dispose();
        if (host) await host.command("stop", {});
        await host?.dispose();
        await model.close();
        await fixture.close();
      }
    }

    it("计划审批卡切换完全访问后保留原请求，点击批准才退出规划", async () => {
      const httpLoading: Promise<{
        createCodeUiHttpFixture(): Promise<Fixture>;
      }> = import(fixturePath);
      const [http, sessions, streams, history] = await Promise.all([
        httpLoading,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import("../../server/src/features/code-ui/model-stream.fixture.js"),
        import(historyPath) as Promise<History>,
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      const model = await streams.heldModel({
        initialTool: {
          id: "original-plan-approval",
          name: "ExitPlanMode",
          arguments: { plan: "检查现有测试，再修改计算器。" },
        },
      });
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      try {
        const task = await sessions.createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "build", planEnabled: true },
        });
        host = task;
        await task.command("sendText", { text: "提交计划", planEnabled: true });
        const pending = await vi.waitFor(
          async () => {
            const current = await history.snapshot(fixture, task.sessionId);
            expect(current.pendingInteractions).toMatchObject([
              { payload: { kind: "userInput", toolName: "ExitPlanMode" } },
            ]);
            return current.pendingInteractions;
          },
          { timeout: 30_000 },
        );
        await connectMenu(fixture);
        session = await renderOriginalSession(fixture, task);
        releaseDom = session.releaseDom;
        const { view } = session;
        const approve = await view.findByRole(
          "option",
          { name: /批准/ },
          { timeout: 30_000 },
        );
        await waitFor(() =>
          expect(
            approve
              .closest("[data-elicitation-dialog-card]")
              ?.contains(view.getByTestId("chat-mode-select-trigger")),
          ).toBe(true),
        );
        const { trigger, user } = await clickPermission(view, "完全访问");
        await waitFor(() => expect(trigger.textContent).toContain("完全访问"));
        const waiting = await history.snapshot(fixture, task.sessionId);
        expect(waiting.config).toMatchObject({
          mode: "yolo",
          planEnabled: true,
        });
        expect(waiting.pendingInteractions).toEqual(pending);
        expect(model.requests).toHaveLength(1);
        await user.click(view.getByRole("option", { name: /批准/ }));
        await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
          timeout: 30_000,
        });
        model.finish(1);
        const completed = await history.waitPhase(
          fixture,
          task.sessionId,
          "completedSuccess",
        );
        expect(completed.config).toMatchObject({
          mode: "yolo",
          planEnabled: false,
        });
        expect(completed.pendingInteractions).toEqual([]);
      } finally {
        session?.dispose();
        if (host) await host.command("stop", {});
        await host?.dispose();
        await model.close();
        await fixture.close();
      }
    }, 120_000);

    it.each(["Write", "Bash"] as const)(
      "等待审批时可以切换权限且保留原请求，超过模型阈值后仍可允许 %s 并继续执行",
      verifyApproval,
      120_000,
    );

    async function verifyApproval(toolName: "Write" | "Bash") {
      const httpLoading: Promise<{
        createCodeUiHttpFixture(): Promise<Fixture>;
      }> = import(fixturePath);
      const historyLoading: Promise<History> = import(historyPath);
      const [http, sessions, streams, history] = await Promise.all([
        httpLoading,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import("../../server/src/features/code-ui/model-stream.fixture.js"),
        historyLoading,
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      const tools: NonNullable<
        Parameters<typeof streams.heldModel>[0]
      >["toolsByRequest"] = {};
      const model = await streams.heldModel({ toolsByRequest: tools });
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      try {
        host = await sessions.createCodeSessionFixture(model.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "build", planEnabled: false },
        });
        const currentHost = host;
        const file = join(host.workspacePath, "original-approval.txt");
        tools[0] = {
          id: "original-approval-card",
          name: toolName,
          arguments:
            toolName === "Write"
              ? { file_path: file, content: "ORIGINAL_APPROVAL_GUI_DONE" }
              : {
                  command:
                    "printf 'ORIGINAL_APPROVAL_GUI_DONE' | tee original-approval.txt",
                },
        };
        expect(
          (
            await host.client.request(
              "/api/instance/settings",
              { agentStreamIdleTimeoutMs: 2_000 },
              "PATCH",
            )
          ).status,
        ).toBe(200);
        await host.command("sendText", { text: "DISPLAY_REAL_APPROVAL" });
        let pending: protocol.PendingInteraction | undefined;
        await vi.waitFor(
          async () => {
            const current = await history.snapshot(
              fixture,
              currentHost.sessionId,
            );
            pending = current.pendingInteractions.find(
              (entry) => entry.payload.kind === "permission",
            );
            expect(pending?.payload.kind).toBe("permission");
          },
          { timeout: 30_000 },
        );
        if (pending?.payload.kind !== "permission")
          throw new Error("原审批GUI用例缺少真实等待");
        const allow = pending.payload.options.find(
          (option) => option.response?.decision === "allow",
        );
        if (!allow) throw new Error("原审批没有一次性允许选项");
        await connectMenu(fixture);
        session = await renderOriginalSession(fixture, host);
        releaseDom = session.releaseDom;
        const { view } = session;
        await waitFor(
          () =>
            expect(
              view.container.querySelector(
                '[data-permission-option-kind="allowOnce"]',
              ),
            ).not.toBeNull(),
          { timeout: 30_000 },
        );
        expect(view.container.textContent).toContain("original-approval.txt");
        if (toolName === "Bash")
          expect(view.container.textContent).toContain(
            "ORIGINAL_APPROVAL_GUI_DONE",
          );
        await selectPermission(view, "完全访问");
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        const waiting = await history.snapshot(fixture, host.sessionId);
        expect(waiting.config.mode).toBe("yolo");
        expect(waiting.control.phase).toBe("running");
        expect(
          waiting.pendingInteractions.map((entry) => entry.interactionId),
        ).toContain(pending.interactionId);
        await expect(readFile(file, "utf8")).rejects.toMatchObject({
          code: "ENOENT",
        });
        const approve = view.container.querySelector(
          '[data-permission-option-kind="allowOnce"]',
        );
        if (!approve) throw new Error("原允许选项已消失");
        fireEvent.click(approve);
        await vi.waitFor(() => expect(model.requests).toHaveLength(2), {
          timeout: 30_000,
        });
        model.finish(1);
        const completed = await history.waitPhase(
          fixture,
          host.sessionId,
          "completedSuccess",
        );
        expect(completed.pendingInteractions).toEqual([]);
        expect(
          completed.rows.window.filter(
            (row) => row.kind === "toolCall" && row.toolName === toolName,
          ),
        ).toContainEqual(
          expect.objectContaining({
            status: "success",
            ...(toolName === "Bash"
              ? {
                  output: expect.objectContaining({
                    text: expect.stringContaining("ORIGINAL_APPROVAL_GUI_DONE"),
                  }),
                }
              : {}),
          }),
        );
        expect(await readFile(file, "utf8")).toBe("ORIGINAL_APPROVAL_GUI_DONE");
        await waitFor(
          () =>
            expect(
              view.container.querySelector(
                '[data-permission-option-kind="allowOnce"]',
              ),
            ).toBeNull(),
          { timeout: 30_000 },
        );
      } finally {
        session?.dispose();
        if (host) await host.dispose();
        await model.close();
        await fixture.close();
      }
    }
  },
);
