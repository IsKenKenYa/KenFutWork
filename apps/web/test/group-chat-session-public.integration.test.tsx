// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { groupChatSummarySchema, zcodeUiProtocol } from "@kenfutwork/shared";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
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

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "原会话群聊入口 integration",
  () => {
    it("群聊列表尚未返回时，恢复的草稿仍发给指定成员", async () => {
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
                text: "核对目录",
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
            "核对目录",
          );
          const button = view.getByTestId("v4-composer-send");
          expect(button.hasAttribute("disabled")).toBe(false);
          return button;
        });
        fireEvent.click(send);
        await vi.waitFor(() => expect(submissions).toHaveLength(1));
        expect(submissions[0]).toMatchObject({ targets: [member] });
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
  },
);
