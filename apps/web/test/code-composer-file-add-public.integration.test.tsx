// @vitest-environment node
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { installCodePublicHostDom } from "./setup/code-public-host-dom";
import { loadCodePublicHostProviders } from "./setup/code-public-host-ui";
import type { PublicFixture } from "./setup/code-public-session";

const fixturePath = fileURLToPath(
  new URL(
    "../../server/src/features/code-ui/code-ui-http.fixture.ts",
    import.meta.url,
  ),
);
let releaseDom: (() => void) | undefined;
afterEach(() => {
  cleanup();
  releaseDom?.();
  releaseDom = undefined;
  vi.unstubAllGlobals();
});

async function checkFileSearchAfterError(
  client: CodeHttpChannelClient,
  root: string,
  projectId: string,
) {
  const [{ useFileMentionProvider }, { ServiceProvider }] = await Promise.all([
    import("@zui/mentions/providers/fileMentionProvider"),
    import("@zui/hooks/useServices"),
  ]);
  let requests = 0;
  client.setViewerContextResolver(() => {
    requests += 1;
    return { kind: "project", projectId };
  });
  const directory = join(root, "docs");
  const identity = JSON.stringify([projectId, root]);
  const hook = renderHook(
    (query: string) =>
      useFileMentionProvider(directory, identity, query, true, "空", "文件"),
    {
      initialProps: "guide",
      wrapper: ({ children }) => (
        <ServiceProvider services={client.services}>{children}</ServiceProvider>
      ),
    },
  );
  await waitFor(() => expect(hook.result.current.error).toBeInstanceOf(Error));
  await mkdir(directory);
  await writeFile(join(directory, "guide.txt"), "guide");
  hook.rerender("guide.txt");
  await waitFor(() =>
    expect(hook.result.current.items).toMatchObject([{ label: "guide.txt" }]),
  );
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.loading).toBe(false);
  // 原输入框已卸载，每次文件查询由真实 HTTP 客户端获取一次项目身份。
  const before = requests;
  hook.rerender("没有匹配的文件");
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.error).toBeNull();
  expect(hook.result.current.items).toEqual([]);
  expect(requests - before).toBe(1);
}

describe.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "原 ConversationComposer 文件添加公开接线 integration",
  () => {
    it("恢复编辑后文件只追加一次，搜索失败后可以改词继续搜索", async () => {
      const fixtureLoading: Promise<{
        createCodeUiHttpFixture(): Promise<
          PublicFixture & { directory: string }
        >;
      }> = import(fixturePath);
      const http = await fixtureLoading;
      const fixture = await http.createCodeUiHttpFixture();
      let disposeClient: (() => void) | undefined;
      let releaseServices: (() => void) | undefined;
      try {
        const projectDirectory = join(fixture.directory, "disabled-composer");
        await mkdir(projectDirectory);
        const imagePath = join(projectDirectory, "app-icon.png");
        await copyFile(
          fileURLToPath(new URL("../public/app-icon.png", import.meta.url)),
          imagePath,
        );
        const stream = await fixture.client.openCodeStream();
        const opened = await fixture.client.request("/api/code-ui/rpc", {
          connectionId: stream.ready.hello.connectionId,
          service: "workspace",
          method: "open",
          args: [{ path: projectDirectory }],
        });
        expect(opened.status, JSON.stringify(opened.body)).toBe(200);
        releaseDom = await installCodePublicHostDom();
        const [
          channel,
          workspace,
          composer,
          draftControl,
          drafts,
          files,
          transports,
          Providers,
        ] = await Promise.all([
          import("../src/components/workbench/zcode/host/httpChannelClient"),
          import("../src/components/workbench/zcode/host/workspaceServices"),
          import("@zui/v4/ConversationComposer"),
          import("@zui/v4/composer/useDraftConfigControl"),
          import("@zui/v4/composer/composerDraftStore"),
          import("@zui/lib/workspaceFileDrag"),
          import("@zui/v4/agentConversationTransport"),
          loadCodePublicHostProviders(),
        ]);
        const client = new channel.CodeHttpChannelClient({
          apiBase: fixture.baseUrl,
          accessToken: await fixture.app.kernel
            .get("localAccess")
            .getDesktopToken(),
        });
        disposeClient = () => client.dispose();
        await client.connect();
        const project = await client.openWorkspace(
          projectDirectory,
          opened.body.result.projectId,
        );
        releaseServices = workspace.bindCodeWorkspaceServices(client);
        const scope = {
          workspacePath: projectDirectory,
          workspaceIdentity: JSON.stringify([
            project.projectId,
            projectDirectory,
          ]),
        };
        const draftText = "保留这条未发送的草稿";
        drafts.persistV4ComposerDraft(
          projectDirectory,
          scope.workspaceIdentity,
          drafts.V4_DRAFT_SCOPE_ROOT,
          {
            text: draftText,
            mode: "build",
          },
        );
        const transport = transports.createAgentConversationTransport(
          client.services.zcodeAgentService,
          scope,
        );
        function FileComposer({ disabled }: { disabled: boolean }) {
          const [agentRef, selectAgent] = useState("first-party");
          const owner = draftControl.useDraftConfigControl({
            ...scope,
            sessionId: null,
            modelSelectionService: client.services.modelSelectionService,
            agentStartupAllowed: false,
          });
          return (
            <composer.ConversationComposer
              {...scope}
              selectedAgentRef={agentRef}
              onSelectAgentRef={selectAgent}
              snapshot={null}
              draftMode
              disabled={disabled}
              autoFocusEnabled={false}
              composerDraft={owner.composerDraft}
              updateComposerContent={owner.updateComposerContent}
              replaceComposerDraft={owner.replaceComposerDraft}
              modelSelectionView={
                owner.modelSelectionRead.state.status === "ready"
                  ? owner.modelSelectionRead.state.view
                  : null
              }
              modelSelectionState={owner.modelSelectionRead.state}
              modelSelectionReload={owner.modelSelectionRead.reload}
              attachmentPut={transport.attachmentPut}
              attachmentBudget={transport.attachmentBudget}
              onSendText={async () => {
                throw new Error("禁用输入框不能发送消息");
              }}
              onStop={() => {
                throw new Error("本次添加文件不能停止运行");
              }}
              onSelectModel={owner.handleDraftSelectModel}
              onSelectThought={owner.handleDraftSelectThought}
              onSwitchMode={owner.handleDraftSwitchMode}
            />
          );
        }
        const originalComposer = (disabled: boolean) => (
          <Providers client={client}>
            <FileComposer disabled={disabled} />
          </Providers>
        );
        const view = render(originalComposer(true));
        const input = await view.findByRole("textbox");
        await waitFor(() => expect(input.textContent).toBe(draftText));
        expect(input.getAttribute("contenteditable")).toBe("false");

        const addImage = () =>
          files.dispatchWorkspaceFileAddToChat({
            type: "file",
            ...scope,
            path: imagePath,
            relativePath: "app-icon.png",
            name: "app-icon.png",
          });
        let accepted = false;
        act(() => {
          accepted = addImage();
        });

        expect(accepted).toBe(false);
        expect(input.textContent).toBe(draftText);

        view.rerender(originalComposer(false));
        act(() => {
          accepted = addImage();
        });
        expect(accepted).toBe(true);
        await waitFor(() =>
          expect(input.textContent).toContain("app-icon.png"),
        );
        expect(input.textContent).toContain(draftText);
        const afterFirstAdd = input.textContent;

        view.rerender(originalComposer(true));
        act(() => {
          accepted = addImage();
        });
        expect(accepted).toBe(false);
        expect(input.textContent).toBe(afterFirstAdd);

        view.rerender(originalComposer(false));
        act(() => {
          accepted = addImage();
        });
        expect(accepted).toBe(true);
        await waitFor(() =>
          expect(input.textContent?.match(/app-icon\.png/g)).toHaveLength(2),
        );
        view.unmount();
        await checkFileSearchAfterError(
          client,
          project.path,
          project.projectId,
        );
      } finally {
        cleanup();
        releaseServices?.();
        disposeClient?.();
        await fixture.close();
      }
    }, 90_000);
  },
);
