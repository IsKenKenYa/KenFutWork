// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { groupChatSummarySchema, zcodeUiProtocol } from "@kenfutwork/shared";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectMenu,
  type MenuFixture,
  type OriginalSessionView,
  renderOriginalSession,
} from "./setup/code-public-session";

const fixturePath = fileURLToPath(
  new URL(
    "../../server/src/features/code-ui/code-ui-http.fixture.ts",
    import.meta.url,
  ),
);

afterEach(async () => {
  cleanup();
  (await import("@zui/host/surfaceApi.js")).setSurfaceApiBase("");
  vi.unstubAllGlobals();
});

function observeDraftSubmission(fixture: MenuFixture, text: string) {
  const request = globalThis.fetch;
  const submitted: Array<{ type: string; sessionId: string }> = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = {
    receivedBudget: false,
    prewarmed: false,
    heldSession: "",
    rejected: 0,
    submitted,
    release,
  };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const binding = url.endsWith("/agent") && init?.method === "PATCH";
      const rpc =
        url === `${fixture.baseUrl}/api/code-ui/rpc` &&
        typeof init?.body === "string"
          ? JSON.parse(init.body)
          : null;
      const args = rpc?.args?.[0];
      const command = args?.envelope;
      if (
        !state.rejected &&
        ((text === "绑定失败" && binding) ||
          (text === "失败后改选" && command?.type === "sendText"))
      ) {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        const response = await request(input, {
          ...init,
          headers,
          credentials: "omit",
        });
        state.rejected = response.status;
        return response;
      }
      const response = await request(input, init);
      if (binding && response.ok) {
        const agent = groupChatSummarySchema.parse(
          await response.clone().json(),
        );
        submitted.push({ type: agent.agentRef ?? "", sessionId: agent.id });
      }
      if (rpc?.method === "attachmentBudgetV4" && response.ok) {
        state.receivedBudget = true;
        if (args.sessionId) state.prewarmed = true;
      }
      if (command?.type === "createSession") {
        if (command.payload.firstInput) {
          submitted.push({ type: "firstInput", sessionId: "" });
        } else if (
          (text === "未预热改回内置" || text === "核对附件") &&
          !state.heldSession
        ) {
          const receipt = await response.clone().json();
          state.heldSession = receipt.result.result.sessionId;
          await gate;
        }
      }
      if (command?.type === "sendText" || command?.type === "sendGoalCommand") {
        const receipt = await response.clone().json();
        submitted.push({
          ...command,
          goalControl: args.goalControl,
          receipt: receipt.result ?? receipt.message,
        });
      }
      return response;
    },
  );
  return state;
}

async function selectBuiltIn(view: OriginalSessionView["view"]) {
  const { default: userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup({ document });
  const trigger = await view.findByTestId("chat-mode-select-trigger");
  await user.click(trigger);
  await user.click(
    await view.findByRole(
      "menuitemradio",
      { name: "内置" },
      { timeout: 10_000 },
    ),
  );
  await waitFor(() =>
    expect(trigger.getAttribute("data-agent-ref")).toBe("first-party"),
  );
}

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "原会话智能体入口 integration",
  () => {
    it("未安装团队插件时，已有单聊能直接使用设置页保存的 Pi 引擎", async () => {
      const http: {
        createCodeUiHttpFixture(): Promise<MenuFixture>;
      } = await import(fixturePath);
      const { createCodeSessionFixture } = await import(
        "../../server/src/features/code-ui/host-session.fixture.js"
      );
      const fixture = await http.createCodeUiHttpFixture();
      let host:
        | Awaited<ReturnType<typeof createCodeSessionFixture>>
        | undefined;
      let session: OriginalSessionView | undefined;
      try {
        host = await createCodeSessionFixture(undefined, {
          client: fixture.client,
        });
        const saved = await fixture.client.request(
          "/api/instance/settings",
          { defaultHarnessId: "codex:default" },
          "PATCH",
        );
        expect(saved.status).toBe(200);
        await connectMenu(fixture);
        const drafts = await import("@zui/v4/composer/composerDraftStore.js");
        const { projectId, workspacePath, sessionId } = host;
        session = await renderOriginalSession(fixture, host, () => {
          vi.stubGlobal("DOMParser", window.DOMParser);
          drafts.persistV4ComposerDraft(
            workspacePath,
            JSON.stringify([projectId, workspacePath]),
            sessionId,
            { text: "核对本机目录", mode: "build" },
          );
        });
        const { view } = session;
        const trigger = await view.findByTestId("chat-mode-select-trigger");
        await view.findByTestId("local-agents-disabled-notice");
        expect(trigger.getAttribute("data-agent-ref")).toBe("codex:default");
        const send = await view.findByTestId("v4-composer-send");
        expect(send.hasAttribute("disabled")).toBe(true);
        const { HostAgentGovernanceSection } = await import(
          "@zui/host/AgentGovernanceSection.js"
        );
        const { ServiceProvider } = await import("@zui/hooks/useServices.js");
        const { default: userEvent } = await import(
          "@testing-library/user-event"
        );
        const user = userEvent.setup({ document });
        const settings = render(
          <ServiceProvider services={session.client.services}>
            <HostAgentGovernanceSection />
          </ServiceProvider>,
        );
        const engine = await settings.findByRole(
          "combobox",
          { name: "执行引擎" },
          { timeout: 15_000 },
        );
        engine.focus();
        await user.keyboard("pi");
        await waitFor(() => expect(engine.textContent).toContain("Pi"));
        await user.click(settings.getByRole("button", { name: "保存" }));
        await settings.findByText("已保存");
        settings.unmount();
        expect(trigger.getAttribute("data-agent-ref")).toBe("pi-rpc");
        expect(view.queryByTestId("local-agents-disabled-notice")).toBeNull();
        expect(send.hasAttribute("disabled")).toBe(false);
      } finally {
        session?.dispose();
        session?.releaseDom();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it("另一窗口改用 Codex 后，已有单聊仍按发送时显示的内置引擎执行", async () => {
      const http: {
        createCodeUiHttpFixture(): Promise<
          MenuFixture & {
            database: {
              persistence: {
                queryOne<T>(sql: string, values: unknown[]): Promise<T | null>;
              };
            };
          }
        >;
      } = await import(fixturePath);
      const { createCodeSessionFixture } = await import(
        "../../server/src/features/code-ui/host-session.fixture.js"
      );
      const fixture = await http.createCodeUiHttpFixture();
      let host:
        | Awaited<ReturnType<typeof createCodeSessionFixture>>
        | undefined;
      let session: OriginalSessionView | undefined;
      try {
        const { client } = fixture;
        const installed = await client.request("/api/plugins/install", {
          builtin: "kenfutwork-local-agents",
          allowLifecycleScripts: false,
        });
        expect(installed.status, JSON.stringify(installed.body)).toBe(201);
        host = await createCodeSessionFixture(fixture.baseUrl, { client });
        const { projectId, workspacePath, sessionId } = host;
        const snapshot = zcodeUiProtocol.conversationSnapshotSchema.parse(
          await host.snapshot(),
        );
        expect(snapshot.meta.agentRef ?? null).toBeNull();
        const { modelSelection } = snapshot.config;
        const text = "请用当前显示的引擎检查目录";
        await connectMenu(fixture);
        const { submitted } = observeDraftSubmission(fixture, text);
        const drafts = await import("@zui/v4/composer/composerDraftStore.js");
        session = await renderOriginalSession(fixture, host, () => {
          vi.stubGlobal("DOMParser", window.DOMParser);
          drafts.persistV4ComposerDraft(
            workspacePath,
            JSON.stringify([projectId, workspacePath]),
            sessionId,
            {
              text,
              mode: "build",
              ...(modelSelection ? { modelSelection } : {}),
            },
          );
        });
        const { view } = session;
        const displayed = () =>
          view
            .getByTestId("chat-mode-select-trigger")
            .getAttribute("data-agent-ref");
        await waitFor(() => {
          expect(displayed()).toBe("first-party");
          expect(view.getByTestId("v4-composer-input").textContent).toBe(text);
          expect(
            view.getByTestId("v4-composer-send").hasAttribute("disabled"),
          ).toBe(false);
        });
        const saved = await client.request(
          "/api/instance/settings",
          {
            defaultHarnessId: "codex:default",
            cliDriverPreferences: {
              codex: {
                authMode: "native",
                cliPath: join(workspacePath, "not-installed"),
              },
            },
          },
          "PATCH",
        );
        expect(saved.body.settings.defaultHarnessId).toBe("codex:default");
        expect(displayed()).toBe("first-party");
        fireEvent.click(view.getByTestId("v4-composer-send"));
        await vi.waitFor(
          () =>
            expect(submitted.at(-1)).toMatchObject({
              sessionId,
              type: "sendText",
              receipt: { status: "accepted" },
            }),
          { timeout: 15_000 },
        );
        const record = await fixture.database.persistence.queryOne<{
          inputs: unknown[];
        }>(
          "select state->'inputs' as inputs from public.code_ui_sessions where id=$1",
          [sessionId],
        );
        expect(record?.inputs).toMatchObject([
          { harnessId: "first-party", intent: { text } },
        ]);
      } finally {
        session?.dispose();
        session?.releaseDom();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it.each([
      ["sendText", "核对目录", false],
      ["sendText", "核对附件", false],
      ["sendText", "默认引擎", false],
      ["sendText", "改回内置", true],
      ["sendText", "未预热改回内置", true],
      ["sendText", "绑定失败", false],
      ["sendText", "失败后改选", true],
      ["sendGoalCommand", "/goal 核对目录", false],
      ["sendGoalCommand", "/goal 核对目录", true],
    ] as const)(
      "本机智能体首发 %s 按任务需要使用模型，正文 %s，宿主已配模型 %s",
      async (type, text, withModel) => {
        const explicitBuiltIn = text.endsWith("改回内置");
        const defaultCodex = text === "默认引擎" || explicitBuiltIn;
        const selectedAgent = explicitBuiltIn ? "first-party" : "codex:default";
        const http: {
          createCodeUiHttpFixture(): Promise<MenuFixture>;
        } = await import(fixturePath);
        const { createCodeSessionFixture } = await import(
          "../../server/src/features/code-ui/host-session.fixture.js"
        );
        const fixture = await http.createCodeUiHttpFixture();
        let host:
          | Awaited<ReturnType<typeof createCodeSessionFixture>>
          | undefined;
        let session: OriginalSessionView | undefined;
        let observation: ReturnType<typeof observeDraftSubmission> | undefined;
        try {
          const { client } = fixture;
          const installed = await client.request("/api/plugins/install", {
            builtin: "kenfutwork-local-agents",
            allowLifecycleScripts: false,
          });
          expect(installed.status, JSON.stringify(installed.body)).toBe(201);
          host = await createCodeSessionFixture(
            withModel ? fixture.baseUrl : undefined,
            { client },
          );
          const { projectId, workspacePath } = host;
          const { modelSelection } =
            zcodeUiProtocol.conversationSnapshotSchema.parse(
              await host.snapshot(),
            ).config;
          expect(Boolean(modelSelection)).toBe(withModel);
          // 只核对真实绑定和发送请求，不允许执行本机已登录的程序。
          const saved = await client.request(
            "/api/instance/settings",
            {
              ...(defaultCodex ? { defaultHarnessId: "codex:default" } : {}),
              cliDriverPreferences: {
                codex: {
                  authMode: "native",
                  cliPath: join(workspacePath, "not-installed"),
                },
              },
            },
            "PATCH",
          );
          expect(saved.status).toBe(200);
          await connectMenu(fixture);
          const observed = observeDraftSubmission(fixture, text);
          observation = observed;
          const { submitted } = observed;
          const drafts = await import("@zui/v4/composer/composerDraftStore.js");
          const agents = await import("@zui/host/localAgentsPluginState.js");
          session = await renderOriginalSession(
            fixture,
            { ...host, sessionId: null },
            () => {
              vi.stubGlobal("DOMParser", window.DOMParser);
              if (text !== "默认引擎")
                agents.setPendingDraftAgentRef(selectedAgent);
              drafts.persistV4ComposerDraft(
                workspacePath,
                JSON.stringify([projectId, workspacePath]),
                drafts.V4_DRAFT_SCOPE_ROOT,
                {
                  text,
                  mode: "build",
                  ...(modelSelection ? { modelSelection } : {}),
                },
              );
            },
          );
          const { view } = session;
          if (defaultCodex || text === "失败后改选" || text === "绑定失败")
            await vi.waitFor(() => {
              const trigger = view.getByTestId("chat-mode-select-trigger");
              expect(trigger.getAttribute("data-agent-ref")).toBe(
                selectedAgent,
              );
              if (text === "未预热改回内置") {
                expect(observed.heldSession).not.toBe("");
                expect(observed.prewarmed).toBe(false);
              } else expect(observed.prewarmed).toBe(true);
            });
          if (text === "核对附件") {
            await vi.waitFor(() => {
              expect(observed.receivedBudget).toBe(true);
              expect(observed.heldSession).not.toBe("");
            });
            const input = view.container.querySelector('input[type="file"]');
            if (!input) throw new Error("未显示附件入口");
            fireEvent.change(input, {
              target: {
                files: [
                  new File(["read me"], "readme.txt", { type: "text/plain" }),
                ],
              },
            });
            const uploadStatus = () =>
              view.container
                .querySelector("[data-upload-status]")
                ?.getAttribute("data-upload-status");
            await vi.waitFor(() =>
              expect(uploadStatus()).toBe("waitingSession"),
            );
            observed.release();
            await vi.waitFor(() => expect(uploadStatus()).toBe("ready"));
          }
          const send = await waitFor(() => {
            expect(view.getByTestId("v4-composer-input").textContent).toBe(
              text,
            );
            const button = view.getByTestId("v4-composer-send");
            expect(button.hasAttribute("disabled")).toBe(false);
            expect(view.queryByTestId("chat-error-banner")).toBeNull();
            return button;
          });
          fireEvent.click(send);
          if (text === "失败后改选" || text === "绑定失败") {
            await view.findByTestId("chat-error-banner");
            expect(observed.rejected).toBe(401);
            expect(view.getByTestId("v4-composer-input").textContent).toBe(
              text,
            );
            if (text === "绑定失败") {
              expect(submitted).toEqual([]);
              return;
            }
            await selectBuiltIn(view);
            fireEvent.click(view.getByTestId("v4-composer-send"));
          }
          if (!withModel && type === "sendGoalCommand") {
            await view.findByText(
              "目标验收需要对话模型，请在供应商设置中添加。",
            );
            expect(view.getByTestId("v4-composer-input").textContent).toBe(
              text,
            );
            expect(submitted).toEqual([]);
            return;
          }
          await vi.waitFor(() => expect(submitted.at(-1)?.type).toBe(type), {
            timeout: 15_000,
          });
          const sentId = submitted[0]?.sessionId;
          expect(submitted).toMatchObject([
            ...(text === "默认引擎"
              ? []
              : [{ type: selectedAgent, sessionId: expect.any(String) }]),
            ...(text === "失败后改选"
              ? [{ type: "first-party", sessionId: sentId }]
              : []),
            {
              type,
              sessionId: sentId,
              taskControl: { projectId },
              receipt: { status: "accepted" },
              payload: {
                text: type === "sendText" ? text : "核对目录",
                harnessId:
                  text === "失败后改选" ? "first-party" : selectedAgent,
                mode: "build",
                planEnabled: false,
              },
            },
          ]);
          if (explicitBuiltIn && sentId) {
            expect(sentId).not.toBe(observed.heldSession);
            observed.release();
            const current = await client.request(
              `/api/code-ui/sessions/${sentId}`,
            );
            expect(current.body.snapshot.meta.agentRef).toBe("first-party");
            session.showSession(sentId);
            await vi.waitFor(() => {
              const trigger = view.getByTestId("chat-mode-select-trigger");
              expect(trigger.getAttribute("data-agent-ref")).toBe(
                "first-party",
              );
            });
          }
          if (text === "核对附件") {
            expect(submitted[1]).toHaveProperty("payload.attachments", [
              expect.objectContaining({
                fileName: "readme.txt",
                ref: expect.stringMatching(/^code-attachment:/),
              }),
            ]);
          }
          if (withModel) {
            expect(submitted.at(-1)).toHaveProperty(
              "payload.modelSelection",
              modelSelection,
            );
            if (type === "sendGoalCommand")
              expect(submitted.at(-1)).toHaveProperty(
                "goalControl.expectedGoal",
                null,
              );
          } else
            expect(submitted.at(-1)).not.toHaveProperty(
              "payload.modelSelection",
            );
        } finally {
          observation?.release();
          session?.dispose();
          session?.releaseDom();
          await host?.dispose();
          await fixture.close();
        }
      },
      120_000,
    );

    it("群聊列表尚未返回时，恢复的草稿仍发给点选和手写的成员", async () => {
      const http: {
        createCodeUiHttpFixture(): Promise<MenuFixture>;
      } = await import(fixturePath);
      const { createCodeSessionFixture } = await import(
        "../../server/src/features/code-ui/host-session.fixture.js"
      );
      const fixture = await http.createCodeUiHttpFixture();
      let host:
        | Awaited<ReturnType<typeof createCodeSessionFixture>>
        | undefined;
      let session: OriginalSessionView | undefined;
      let release!: () => void;
      const directoryReply = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        const { client } = fixture;
        const installed = await client.request("/api/plugins/install", {
          builtin: "kenfutwork-local-agents",
          allowLifecycleScripts: false,
        });
        expect(installed.status, JSON.stringify(installed.body)).toBe(201);
        host = await createCodeSessionFixture(fixture.baseUrl, { client });
        const { projectId, workspacePath } = host;
        const { modelSelection } =
          zcodeUiProtocol.conversationSnapshotSchema.parse(
            await host.snapshot(),
          ).config;
        if (!modelSelection) throw new Error("缺少已选择的对话模型");
        const member = "custom-acp:review";
        const writer = "custom-acp:writer";
        const message = "请 @复核 和 @编写 核对目录";
        const created = await client.request("/api/group-chats", {
          projectId,
          title: "检查收件人",
          adminAgentRef: "first-party",
          members: [
            {
              agentRef: "first-party",
              displayName: "内置",
              iconKind: "first-party",
              role: "admin",
            },
            {
              agentRef: member,
              displayName: "复核",
              iconKind: "acp",
              role: "member",
            },
            {
              agentRef: writer,
              displayName: "编写",
              iconKind: "acp",
              role: "member",
            },
          ],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const group = groupChatSummarySchema.parse(created.body);
        await connectMenu(fixture);
        const request = globalThis.fetch;
        const submissions: unknown[] = [];
        vi.stubGlobal(
          "fetch",
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            const response = await request(input, init);
            if (url === `${fixture.baseUrl}/api/conversations/agents`)
              await directoryReply;
            if (
              url === `${fixture.baseUrl}/api/group-chats/${group.id}/messages`
            )
              submissions.push(await response.clone().json());
            if (
              url === `${fixture.baseUrl}/api/code-ui/rpc` &&
              typeof init?.body === "string" &&
              JSON.parse(init.body).args?.[0]?.envelope?.type === "sendText"
            )
              submissions.push("单聊");
            return response;
          },
        );
        const drafts = await import("@zui/v4/composer/composerDraftStore.js");
        session = await renderOriginalSession(
          fixture,
          { ...host, sessionId: group.id },
          () => {
            vi.stubGlobal("DOMParser", window.DOMParser);
            drafts.persistV4ComposerDraft(
              workspacePath,
              JSON.stringify([projectId, workspacePath]),
              group.id,
              {
                text: message,
                groupMentions: [member],
                mode: "build",
                modelSelection,
              },
            );
          },
        );
        const { view } = session;
        const send = await waitFor(() => {
          expect(view.getByTestId("v4-composer-input").textContent).toBe(
            message,
          );
          const button = view.getByTestId("v4-composer-send");
          expect(button.hasAttribute("disabled")).toBe(false);
          return button;
        });
        fireEvent.click(send);
        await vi.waitFor(() => expect(submissions).toHaveLength(1));
        expect(submissions[0]).toMatchObject({ targets: [member, writer] });
      } finally {
        release();
        session?.dispose();
        session?.releaseDom();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);

    it("群聊草稿按会话保留成员，移除后只发给管理员，支持 Esc 停止", async () => {
      const http: {
        createCodeUiHttpFixture(): Promise<MenuFixture & { directory: string }>;
      } = await import(fixturePath);
      const fixture = await http.createCodeUiHttpFixture();
      let session: OriginalSessionView | undefined;
      try {
        const { client } = fixture;
        const installed = await client.request("/api/plugins/install", {
          builtin: "kenfutwork-local-agents",
          allowLifecycleScripts: false,
        });
        expect(installed.status, JSON.stringify(installed.body)).toBe(201);
        const workspacePath = join(fixture.directory, "group-chat");
        await mkdir(workspacePath);
        const stream = await client.openCodeStream();
        const opened = await client.request("/api/code-ui/rpc", {
          connectionId: stream.ready.hello.connectionId,
          service: "workspace",
          method: "open",
          args: [{ path: workspacePath }],
        });
        expect(opened.status, JSON.stringify(opened.body)).toBe(200);
        const groupInput = {
          projectId: opened.body.result.projectId,
          title: "群聊执行",
          adminAgentRef: "first-party",
          members: [
            {
              agentRef: "first-party",
              displayName: "内置",
              iconKind: "first-party",
              role: "admin",
            },
            {
              agentRef: "opencode:default",
              displayName: "OpenCode",
              iconKind: "opencode",
              role: "member",
            },
          ],
        };
        const created = await client.request("/api/group-chats", groupInput);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const group = groupChatSummarySchema.parse(created.body);
        const other = groupChatSummarySchema.parse(
          (
            await client.request("/api/group-chats", {
              ...groupInput,
              title: "另一个群聊",
            })
          ).body,
        );
        const identity = JSON.stringify([group.projectId, workspacePath]);
        await connectMenu(fixture);
        const request = globalThis.fetch;
        const replies: unknown[] = [];
        const endpoint = `${fixture.baseUrl}/api/group-chats/${group.id}/`;
        vi.stubGlobal(
          "fetch",
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const response = await request(input, init);
            if (String(input).startsWith(endpoint)) {
              replies.push(await response.clone().json());
            }
            return response;
          },
        );
        const drafts = await import("@zui/v4/composer/composerDraftStore.js");
        session = await renderOriginalSession(
          fixture,
          {
            clientId: randomUUID(),
            sessionId: group.id,
            projectId: group.projectId,
            workspacePath,
          },
          () => {
            vi.stubGlobal("DOMParser", window.DOMParser);
            drafts.persistV4ComposerDraft(workspacePath, identity, group.id, {
              text: "检查目录 @open",
            });
            drafts.persistV4ComposerDraft(workspacePath, identity, other.id, {
              text: "复核说明 @内置",
            });
          },
        );
        const { view } = session;
        const picker = await view.findByRole(
          "listbox",
          { name: "群聊成员候选" },
          { timeout: 15_000 },
        );
        fireEvent.click(picker.querySelector('[role="option"]')!);
        await view.findByText("@OpenCode");
        session.showSession(other.id);
        const otherPicker = await view.findByRole("listbox", {
          name: "群聊成员候选",
        });
        expect(view.queryByText("@OpenCode")).toBeNull();
        fireEvent.click(otherPicker.querySelector('[role="option"]')!);
        await view.findByText("@内置");
        session.showSession(group.id);
        await view.findByText("@OpenCode");
        expect(view.queryByText("@内置")).toBeNull();
        fireEvent.click(await view.findByRole("button", { name: "移除成员" }));
        await waitFor(() => {
          expect(
            view.getByTestId("v4-composer-input").textContent?.trim(),
          ).toBe("检查目录");
          expect(
            view.getByTestId("v4-composer-send").hasAttribute("disabled"),
          ).toBe(false);
        });
        expect(
          view.getByTestId("v4-composer").querySelector('input[type="file"]'),
        ).toBeNull();
        fireEvent.click(view.getByTestId("v4-composer-send"));
        await waitFor(() =>
          expect(replies[0]).toMatchObject({ targets: ["first-party"] }),
        );
        await view.findByTestId("v4-stop");
        fireEvent.keyDown(window, { key: "Escape" });
        await waitFor(() =>
          expect(replies[1]).toMatchObject({ id: group.id, stopped: true }),
        );
        await waitFor(() => expect(view.queryByTestId("v4-stop")).toBeNull());
        session.showSession(other.id);
        await view.findByText("@内置");
        await waitFor(() =>
          expect(
            view.getByTestId("v4-composer-input").textContent?.trim(),
          ).toBe("复核说明"),
        );
        fireEvent.click(view.getByTestId("v4-composer-send"));
        fireEvent.click(await view.findByTestId("v4-stop"));
        await waitFor(() => expect(view.queryByText("@内置")).toBeNull());
        expect(
          drafts.readV4ComposerDraft(workspacePath, identity, other.id)
            ?.groupMentions,
        ).toBeUndefined();
      } finally {
        session?.dispose();
        session?.releaseDom();
        await fixture.close();
      }
    }, 120_000);

    it("等待一个群聊的回执时，另一个群聊能独立发送并保留自己的状态", async () => {
      const http: {
        createCodeUiHttpFixture(): Promise<MenuFixture>;
      } = await import(fixturePath);
      const { createCodeSessionFixture } = await import(
        "../../server/src/features/code-ui/host-session.fixture.js"
      );
      const fixture = await http.createCodeUiHttpFixture();
      let host:
        | Awaited<ReturnType<typeof createCodeSessionFixture>>
        | undefined;
      let session: OriginalSessionView | undefined;
      let releaseFirst!: () => void;
      let releaseSecond!: () => void;
      const firstReply = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const secondReply = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      try {
        const { client } = fixture;
        const installed = await client.request("/api/plugins/install", {
          builtin: "kenfutwork-local-agents",
          allowLifecycleScripts: false,
        });
        expect(installed.status, JSON.stringify(installed.body)).toBe(201);
        host = await createCodeSessionFixture(fixture.baseUrl, { client });
        const { projectId, workspacePath } = host;
        const identity = JSON.stringify([projectId, workspacePath]);
        async function createGroup(title: string) {
          const result = await client.request("/api/group-chats", {
            title,
            projectId,
            adminAgentRef: "first-party",
            members: [
              {
                agentRef: "first-party",
                displayName: "内置",
                iconKind: "first-party",
                role: "admin",
              },
              {
                agentRef: "custom-acp:review",
                displayName: "复核",
                iconKind: "acp",
                role: "member",
              },
            ],
          });
          return groupChatSummarySchema.parse(result.body).id;
        }
        const first = await createGroup("项目讨论");
        const second = await createGroup("资料复核");
        await connectMenu(fixture);
        const request = globalThis.fetch;
        const statuses: number[] = [];
        const accessError = "本机连接凭据缺失或无效，请从桌面重新连接。";
        vi.stubGlobal(
          "fetch",
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            const base = `${fixture.baseUrl}/api/group-chats`;
            const previous = url === `${base}/${first}/messages`;
            if (!previous && url !== `${base}/${second}/messages`)
              return request(input, init);
            // 仅第一条请求不携带接入凭据。两条真实回执分开交给输入框。
            const reply = await request(
              input,
              previous ? { ...init, credentials: "omit" } : init,
            );
            statuses.push(reply.status);
            await (previous ? firstReply : secondReply);
            return reply;
          },
        );
        const drafts = await import("@zui/v4/composer/composerDraftStore.js");
        session = await renderOriginalSession(
          fixture,
          { ...host, sessionId: first },
          () => {
            vi.stubGlobal("DOMParser", window.DOMParser);
            for (const [id, text] of [
              [first, "第一条"],
              [second, "第二条"],
            ] as const)
              drafts.persistV4ComposerDraft(workspacePath, identity, id, {
                text,
              });
          },
        );
        const { view } = session;
        const sendButton = () => view.getByTestId("v4-composer-send");
        const ready = (text: string) =>
          waitFor(() => {
            expect(view.getByTestId("v4-composer-input").textContent).toBe(
              text,
            );
            expect(sendButton().hasAttribute("disabled")).toBe(false);
          });
        await ready("第一条");
        fireEvent.click(sendButton());
        await vi.waitFor(() => expect(statuses).toEqual([401]));
        session.showSession(second);
        await ready("第二条");
        fireEvent.click(sendButton());
        await vi.waitFor(() => expect(statuses).toEqual([401, 200]));
        session.showSession(first);
        await view.findByText("第一条");
        expect(sendButton().hasAttribute("disabled")).toBe(true);
        session.showSession(second);
        await view.findByText("第二条");
        releaseFirst();
        session.showSession(first);
        await view.findByText(accessError);
        await ready("第一条");
        session.showSession(second);
        await view.findByText("第二条");
        expect(view.queryByText(accessError)).toBeNull();
        expect(sendButton().hasAttribute("disabled")).toBe(true);
        releaseSecond();
        await waitFor(() =>
          expect(view.getByTestId("v4-composer-input").textContent).toBe(""),
        );
        session.showSession(first);
        await ready("第一条");
        expect(view.getByText(accessError)).toBeTruthy();
        expect(statuses).toEqual([401, 200]);
      } finally {
        releaseFirst();
        releaseSecond();
        session?.dispose();
        session?.releaseDom();
        await host?.dispose();
        await fixture.close();
      }
    }, 120_000);
  },
);
