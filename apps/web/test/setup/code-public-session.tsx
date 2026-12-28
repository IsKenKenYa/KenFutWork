import { randomUUID } from "node:crypto";
import { render } from "@testing-library/react";
import { expect, vi } from "vitest";
import { z } from "zod";
import type { CodeUiTestClient } from "../../../server/src/features/code-ui/host-client.fixture.js";
import type { createCodeSessionFixture } from "../../../server/src/features/code-ui/host-session.fixture.js";
import type { CodeHttpChannelClient } from "../../src/components/workbench/zcode/host/httpChannelClient";
import { installCodePublicHostDom } from "./code-public-host-dom";
import { loadCodePublicHostProviders } from "./code-public-host-ui";

type Host = Awaited<ReturnType<typeof createCodeSessionFixture>>;

/** 同项目下新建一个兄弟 Task：运行记录与检查点测试要验证「不串到别的 Task」。 */
export async function createPublicSiblingTask(host: Host) {
  const result = await host.stream.rpc("sendConversationCommandV4", [
    {
      workspacePath: host.workspacePath,
      projectId: host.projectId,
      envelope: {
        commandId: randomUUID(),
        clientId: host.clientId,
        sessionId: null,
        type: "createSession",
        payload: { workspaceId: host.projectId },
        issuedAt: Date.now(),
      },
    },
  ]);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return z.object({ sessionId: z.uuid() }).parse(result.body.result.result)
    .sessionId;
}
export type PublicFixture = {
  client: CodeUiTestClient;
  baseUrl: string;
  app: {
    kernel: { get(key: "localAccess"): { getDesktopToken(): Promise<string> } };
  };
  close(): Promise<void>;
};
export type MenuFixture = PublicFixture & { origin: string; cookie: string };

// Node 的 fetch 没有浏览器 Cookie 存储。仅为当前服务附上真实的会话凭据。
export async function connectMenu(fixture: Omit<MenuFixture, "app">) {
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

export type OriginalSessionView = {
  client: CodeHttpChannelClient;
  view: ReturnType<typeof render>;
  showSession(sessionId: string, focusedSplitId?: string): void;
  dispose(): void;
  releaseDom(): void;
};
export async function renderOriginalSession(
  fixture: PublicFixture | Omit<MenuFixture, "app">,
  host: Pick<Host, "clientId" | "workspacePath" | "projectId"> & {
    sessionId: string | null;
    onSessionCreated?(id: string): void;
  },
  prepareBrowser?: () => void,
): Promise<OriginalSessionView> {
  const releaseDom = await installCodePublicHostDom();
  prepareBrowser?.();
  localStorage.setItem("zcode-v4-client-id:v1", host.clientId);
  const [pane, conversation, channel, workspace, Providers] = await Promise.all(
    [
      import("@zui/v4/SessionPane"),
      import("@zui/v4/V4ConversationContext"),
      import("../../src/components/workbench/zcode/host/httpChannelClient"),
      import("../../src/components/workbench/zcode/host/workspaceServices"),
      loadCodePublicHostProviders(),
    ],
  );
  const client = new channel.CodeHttpChannelClient({
    apiBase: fixture.baseUrl,
    ...("app" in fixture
      ? {
          accessToken: await fixture.app.kernel
            .get("localAccess")
            .getDesktopToken(),
        }
      : {}),
  });
  let releaseServices: (() => void) | undefined;
  try {
    await client.connect();
    await client.openWorkspace(host.workspacePath, host.projectId);
    let sessionId = host.sessionId;
    let splitId: string | undefined;
    client.setViewerContextResolver(() => {
      const taskId = splitId ?? sessionId;
      return taskId
        ? { kind: "task", taskId }
        : { kind: "project", projectId: host.projectId };
    });
    releaseServices = workspace.bindCodeWorkspaceServices(client);
    const scope = {
      workspacePath: host.workspacePath,
      workspaceIdentity: JSON.stringify([host.projectId, host.workspacePath]),
    };
    const renderPane = (
      paneId: string,
      id: string | null,
      focused: boolean,
    ) => (
      <conversation.V4PaneConversationProvider scope={scope}>
        <pane.SessionPane
          paneId={paneId}
          sessionId={id}
          focused={focused}
          {...(id ? { rootSessionId: id } : {})}
          {...(host.onSessionCreated
            ? { onSessionCreated: host.onSessionCreated }
            : {})}
          {...scope}
        />
      </conversation.V4PaneConversationProvider>
    );
    const paneTree = () => (
      <Providers client={client}>
        {renderPane("actual-queue-pane", sessionId, !splitId)}
        {splitId && renderPane("split-pane", splitId, true)}
      </Providers>
    );
    const view = render(paneTree());
    let disposed = false;
    return {
      client,
      view,
      showSession(id, focusedSplitId) {
        sessionId = id;
        splitId = focusedSplitId;
        view.rerender(paneTree());
      },
      releaseDom,
      dispose() {
        if (disposed) return;
        disposed = true;
        view.unmount();
        releaseServices?.();
        client.dispose();
      },
    };
  } catch (error) {
    releaseServices?.();
    client.dispose();
    releaseDom();
    throw error;
  }
}
