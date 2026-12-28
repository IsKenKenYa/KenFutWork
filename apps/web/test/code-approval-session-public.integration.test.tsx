// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  codeTaskScopeResponseSchema,
  type zcodeUiProtocol as protocol,
} from "@kenfutwork/shared";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { createCodeSessionFixture } from "../../server/src/features/code-ui/host-session.fixture.js";
import {
  connectMenu,
  createPublicSiblingTask,
  type MenuFixture as Fixture,
  type OriginalSessionView,
  type PublicFixture,
  renderOriginalSession,
} from "./setup/code-public-session";

type Host = Awaited<ReturnType<typeof createCodeSessionFixture>>;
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

// 仅延后权限保存的真实回执，同时观察消息是否提前发到服务端。
function holdPermissionReply(fixture: Fixture) {
  const request = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { held: false, submissions: 0, release };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      let sessionPermission = false;
      if (
        url === `${fixture.baseUrl}/api/code-ui/rpc` &&
        typeof init?.body === "string"
      ) {
        const command = JSON.parse(init.body).args?.[0]?.envelope;
        sessionPermission = command?.type === "switchCollaborationMode";
        if (command?.type === "sendText" || command?.payload?.firstInput)
          state.submissions++;
      }
      const response = await request(input, init);
      if (
        sessionPermission ||
        (url === `${fixture.baseUrl}/api/permissions/tier` &&
          init?.method === "PUT")
      ) {
        state.held = true;
        await gate;
      }
      return response;
    },
  );
  return state;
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
    it("分屏权限快捷键仅改变获得焦点的会话", async () => {
      const [http, sessions, history] = await Promise.all([
        import(fixturePath) as Promise<{
          createCodeUiHttpFixture(): Promise<Fixture>;
        }>,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import(historyPath) as Promise<History>,
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      try {
        const task = await sessions.createCodeSessionFixture(fixture.baseUrl, {
          client: fixture.client,
          initialConfig: { mode: "edit", planEnabled: false },
        });
        host = task;
        const sibling = await createPublicSiblingTask(task);
        await connectMenu(fixture);
        session = await renderOriginalSession(fixture, task);
        releaseDom = session.releaseDom;
        const { view } = session;
        const triggerId = "chat-mode-select-trigger";
        await waitFor(() =>
          expect(view.getByTestId(triggerId).textContent).toContain("自动审批"),
        );
        session.showSession(task.sessionId, sibling);
        const right = await waitFor(() => {
          const menus = view.getAllByTestId(triggerId);
          expect(menus.map((menu) => menu.hasAttribute("disabled"))).toEqual([
            false,
            false,
          ]);
          const second = menus[1];
          if (!second) throw new Error("未打开右侧会话");
          expect(second.textContent).toContain("变更前确认");
          return second;
        });
        right.focus();
        expect(document.activeElement === right).toBe(true);
        fireEvent.keyDown(right, {
          key: "M",
          code: "KeyM",
          ctrlKey: true,
          shiftKey: true,
        });
        await waitFor(() => expect(right.textContent).toContain("自动审批"));
        for (const id of [task.sessionId, sibling]) {
          const current = await history.snapshot(fixture, id);
          expect(current.config.mode).toBe("edit");
        }
        const { default: userEvent } = await import(
          "@testing-library/user-event"
        );
        const user = userEvent.setup({ document });
        await waitFor(() => expect(right.hasAttribute("disabled")).toBe(false));
        await user.click(right);
        await user.click(
          await view.findByRole("menuitemradio", { name: "变更前确认" }),
        );
        await waitFor(() => {
          expect(right.textContent).toContain("变更前确认");
          expect(document.activeElement?.getAttribute("data-testid")).toBe(
            "v4-composer-input",
          );
          expect(
            document.activeElement
              ?.closest("[data-session-id]")
              ?.getAttribute("data-session-id"),
          ).toBe(sibling);
        });
      } finally {
        session?.dispose();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it.each(["立即", "保存后"] as const)(
      "新计划草稿收紧权限后%s发送，首条消息保留规划和变更前确认",
      verifyDraftPermission,
      120_000,
    );

    async function verifyDraftPermission(when: "立即" | "保存后") {
      const [http, sessions, history, drafts] = await Promise.all([
        import(fixturePath) as Promise<{
          createCodeUiHttpFixture(): Promise<Fixture>;
        }>,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import(historyPath) as Promise<History>,
        import("@zui/v4/composer/composerDraftStore.js"),
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      let pending: ReturnType<typeof holdPermissionReply> | undefined;
      try {
        const task = await sessions.createCodeSessionFixture(fixture.baseUrl, {
          client: fixture.client,
        });
        host = task;
        const { config } = await history.snapshot(fixture, task.sessionId);
        const modelSelection = config.modelSelection;
        if (!modelSelection) throw new Error("草稿测试缺少可选模型");
        const text = "核对首条消息的计划权限";
        let createdId = "";
        await connectMenu(fixture);
        session = await renderOriginalSession(
          fixture,
          {
            ...task,
            sessionId: null,
            onSessionCreated(id) {
              createdId = id;
            },
          },
          () =>
            drafts.persistV4ComposerDraft(
              task.workspacePath,
              JSON.stringify([task.projectId, task.workspacePath]),
              drafts.V4_DRAFT_SCOPE_ROOT,
              { text, mode: "build", modelSelection },
            ),
        );
        releaseDom = session.releaseDom;
        const { view } = session;
        await selectPermission(view, "完全访问");
        await selectPermission(view, "计划");
        if (when === "立即") pending = holdPermissionReply(fixture);
        const { trigger, user } = await clickPermission(view, "变更前确认");
        if (pending) await vi.waitFor(() => expect(pending?.held).toBe(true));
        await waitFor(() => {
          if (!pending) expect(trigger.hasAttribute("disabled")).toBe(false);
          expect(trigger.textContent).toContain("计划");
          expect(trigger.textContent).toContain("变更前确认");
        });
        const send = view.getByTestId("v4-composer-send");
        expect(send.hasAttribute("disabled")).toBe(false);
        await user.click(send);
        if (pending) {
          expect(pending.submissions).toBe(0);
          pending.release();
        }
        await vi.waitFor(() => expect(createdId).not.toBe(""), {
          timeout: 15_000,
        });
        if (pending) expect(pending.submissions).toBe(1);
        const sent = await history.snapshot(fixture, createdId);
        expect(sent.rows.window).toContainEqual(
          expect.objectContaining({ kind: "userInput", text }),
        );
        expect(sent.config).toMatchObject({ mode: "build", planEnabled: true });
      } finally {
        pending?.release();
        session?.dispose();
        await host?.dispose();
        await fixture.close();
      }
    }

    it("本机智能体按当前会话显示权限，收紧后立即发送须等待确认", async () => {
      const [http, sessions, drafts, agents] = await Promise.all([
        import(fixturePath) as Promise<{
          createCodeUiHttpFixture(): Promise<Fixture>;
        }>,
        import("../../server/src/features/code-ui/host-session.fixture.js"),
        import("@zui/v4/composer/composerDraftStore.js"),
        import("@zui/host/localAgentsPluginState.js"),
      ]);
      const fixture = await http.createCodeUiHttpFixture();
      let host: Host | undefined;
      let session: OriginalSessionView | undefined;
      let pending: ReturnType<typeof holdPermissionReply> | undefined;
      try {
        const { client } = fixture;
        const installed = await client.request("/api/plugins/install", {
          builtin: "kenfutwork-local-agents",
          allowLifecycleScripts: false,
        });
        expect(installed.status).toBe(201);
        const task = await sessions.createCodeSessionFixture(undefined, {
          client,
          initialConfig: { mode: "yolo", planEnabled: false },
        });
        host = task;
        // 检查真实会话和沙箱权限，不执行用户机器上的 CLI。
        const saved = await client.request(
          "/api/instance/settings",
          {
            cliDriverPreferences: {
              codex: {
                authMode: "native",
                cliPath: join(task.workspacePath, "not-installed"),
              },
            },
          },
          "PATCH",
        );
        expect(saved.status).toBe(200);
        const bound = await client.request(
          `/api/conversations/${task.sessionId}/agent`,
          { agentRef: "codex:default" },
          "PATCH",
        );
        expect(bound.status).toBe(200);
        await connectMenu(fixture);
        const text = "确认当前会话的权限";
        session = await renderOriginalSession(fixture, task, () => {
          agents.notifyGroupChatsChanged();
          drafts.persistV4ComposerDraft(
            task.workspacePath,
            JSON.stringify([task.projectId, task.workspacePath]),
            task.sessionId,
            { text },
          );
        });
        releaseDom = session.releaseDom;
        const { view } = session;
        await waitFor(() => {
          const menu = view.getByTestId("chat-mode-select-trigger");
          expect(menu.getAttribute("data-agent-ref")).toBe("codex:default");
          expect(menu.textContent).toContain("完全访问");
          expect(view.getByTestId("v4-composer-input").textContent).toBe(text);
        });
        pending = holdPermissionReply(fixture);
        const { user } = await clickPermission(view, "变更前确认");
        await vi.waitFor(() => expect(pending?.held).toBe(true));
        const send = view.getByTestId("v4-composer-send");
        expect(send.hasAttribute("disabled")).toBe(false);
        await user.click(send);
        expect(pending.submissions).toBe(0);
        pending.release();
        await vi.waitFor(async () => {
          const current = await task.snapshot();
          expect(current.rows.window).toContainEqual(
            expect.objectContaining({ kind: "userInput", text }),
          );
          expect(current.config.mode).toBe("build");
        });
        expect(pending.submissions).toBe(1);
        const scope = await client.request(
          `/api/code-ui/tasks/${task.sessionId}/scope`,
        );
        expect(
          codeTaskScopeResponseSchema.parse(scope.body).scope.sandboxMode,
        ).toBe("workspace-write");
      } finally {
        pending?.release();
        session?.dispose();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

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

    it.each([
      "立即发送",
      "切换会话再发送",
      "发送并切换会话",
      "发送并切回原会话",
    ] as const)(
      "收紧权限后%s，等待原命令回执并按新权限提交",
      verifyRestrictedSend,
      120_000,
    );
    it.each(["权限保存失败", "消息发送失败"] as const)(
      "发送后切换会话且%s，两个会话各自保留原草稿",
      verifyRestrictedSend,
      120_000,
    );

    async function verifyRestrictedSend(
      action:
        | "立即发送"
        | "切换会话再发送"
        | "发送并切换会话"
        | "发送并切回原会话"
        | "权限保存失败"
        | "消息发送失败",
    ) {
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
      let dismissNotifications: (() => void) | undefined;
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
        const denied = action === "权限保存失败";
        const sendFailed = action === "消息发送失败";
        const heldCommand = sendFailed ? "sendText" : "switchCollaborationMode";
        let heldStatus: number | undefined;
        // 延后指定命令的真实回执。失败场景只让这一次请求缺少接入凭据。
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
            if (command?.type !== heldCommand) return request(input, init);
            if (denied || sendFailed) {
              const headers = new Headers(init.headers);
              headers.delete("authorization");
              init = { ...init, headers, credentials: "omit" };
            }
            const response = await request(input, init);
            heldStatus = response.status;
            await gate;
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
        // 提示消息使用独立的 React 根，销毁窗口前按真实返回的 ID 关闭。
        const notifications = await import("@zui/components/ui/toast.js");
        const toast = vi.spyOn(notifications, "toast");
        dismissNotifications = () => {
          for (const result of toast.mock.results) {
            if (result.type === "return")
              notifications.dismissToast(result.value);
          }
          toast.mockRestore();
        };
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
        const { user, trigger } = await clickPermission(view, "变更前确认");
        if (sendFailed) {
          await waitFor(() => {
            expect(trigger.textContent).toContain("变更前确认");
            expect(trigger.hasAttribute("disabled")).toBe(false);
          });
        } else {
          await vi.waitFor(() => expect(heldStatus).toBe(denied ? 401 : 200));
        }
        if (action === "切换会话再发送") {
          const sibling = await createPublicSiblingTask(task);
          session.showSession(sibling);
          release();
          await waitFor(() => {
            const menu = view.getByTestId("chat-mode-select-trigger");
            expect(menu.hasAttribute("disabled")).toBe(false);
            expect(menu.textContent).toContain("变更前确认");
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
        if (action !== "立即发送" && action !== "切换会话再发送") {
          await waitFor(() => expect(send.hasAttribute("disabled")).toBe(true));
          if (sendFailed) await vi.waitFor(() => expect(heldStatus).toBe(401));
          const sibling = await createPublicSiblingTask(task);
          drafts.persistV4ComposerDraft(draftKey[0], draftKey[1], sibling, {
            text: "另一会话的草稿",
          });
          session.showSession(sibling);
          const text = () => view.getByTestId("v4-composer-input").textContent;
          await waitFor(() => expect(text()).toContain("另一会话的草稿"));
          const returned = action === "发送并切回原会话";
          if (returned) {
            session.showSession(task.sessionId);
            await waitFor(() => expect(text()).toBe("SEND_AFTER_RESTRICT"));
          }
          release();
          if (!returned) {
            await waitFor(() =>
              expect(
                view.getByTestId("v4-composer-send").hasAttribute("disabled"),
              ).toBe(false),
            );
            expect(text()).toBe("另一会话的草稿");
          }
          const failed = denied || sendFailed;
          const expectedText = failed ? "SEND_AFTER_RESTRICT" : "";
          await waitFor(() =>
            expect(drafts.readV4ComposerDraft(...draftKey)).toMatchObject({
              text: expectedText,
              mode: denied ? "yolo" : "build",
            }),
          );
          expect(sent).toHaveLength(denied ? 0 : 1);
          if (!returned) session.showSession(task.sessionId);
          await waitFor(() => expect(text()).toBe(expectedText));
          if (failed) return;
        }
        const nextText = "等待期间输入的新内容";
        if (action === "立即发送") {
          expect(sent).toHaveLength(0);
          const editor = view.getByTestId(
            "v4-composer-input",
          ) as HTMLElement & {
            __zcodeLexicalInputE2E: { setText(text: string): void };
          };
          await act(async () =>
            editor.__zcodeLexicalInputE2E.setText(nextText),
          );
          expect(editor.textContent).toBe(nextText);
        }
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
        if (action === "立即发送") {
          await waitFor(() =>
            expect(
              view.getByTestId("v4-composer-send").hasAttribute("disabled"),
            ).toBe(false),
          );
          expect(view.getByTestId("v4-composer-input").textContent).toBe(
            nextText,
          );
          expect(drafts.readV4ComposerDraft(...draftKey)?.text).toBe(nextText);
        }
      } finally {
        release();
        session?.dispose();
        if (dismissNotifications) await act(dismissNotifications);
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
