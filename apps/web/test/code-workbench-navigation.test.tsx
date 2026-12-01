import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import { Root } from "@zui/Root";
import { afterEach, expect, it, vi } from "vitest";
import { CodeHttpChannelClient } from "../src/components/workbench/zcode/host/httpChannelClient";
import { createCodePlatform } from "../src/components/workbench/zcode/host/platform";
import { createHostWorkbenchNavigation } from "../src/components/workbench/zcode/host/workbenchNavigation";
import { bindCodeWorkspaceServices } from "../src/components/workbench/zcode/host/workspaceServices";
import {
  installCodeRootBrowser,
  restoreCodeRootBrowser,
} from "./setup/code-root-host-browser";
import {
  createCodeRootHostFetch,
  rootProjectId,
  rootWorkspace,
} from "./setup/code-root-host-http";

let client: CodeHttpChannelClient | undefined,
  release: (() => void) | undefined,
  disposeNavigation: (() => void) | undefined;
afterEach(() => {
  cleanup();
  disposeNavigation?.();
  release?.();
  client?.dispose();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  document.body.replaceChildren();
  restoreCodeRootBrowser();
});

it("原Code侧栏使用横排模式按钮，可信宿主能力才显示Flow；导航保持coding且旧菜单不重复", async () => {
  installCodeRootBrowser();
  let fullscreen = false;
  let resize: (() => void) | undefined;
  const theme = vi.fn(async () => {});
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
    platform: "MacIntel",
  });
  vi.stubGlobal("__TAURI__", {
    window: {
      getCurrentWindow: () => ({
        isFullscreen: async () => fullscreen,
        onResized: async (handler: () => void) => {
          resize = handler;
          return () => {};
        },
        setTheme: theme,
      }),
    },
  });
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  vi.stubGlobal("fetch", createCodeRootHostFetch(calls, { rejectOpen: false }));
  const parentFrame = document.createElement("iframe");
  document.body.append(parentFrame);
  const parent = parentFrame.contentWindow;
  if (!parent) throw new Error("父窗口未创建");
  const post = vi.spyOn(parent, "postMessage");
  const navigation = createHostWorkbenchNavigation(parent, [
    "code",
    "design",
    "work",
  ]);
  disposeNavigation = navigation.dispose;
  const host = new CodeHttpChannelClient({ apiBase: "https://host.example" });
  client = host;
  await host.connect();
  host.registerWorkspaces([rootWorkspace]);
  release = bindCodeWorkspaceServices(host);
  render(
    <ZCodeIntlProvider initialLocale="zh-CN">
      <Root
        isMacDesktop
        preferDirectoryBrowser
        services={host.services}
        platform={createCodePlatform(host, { workbenchNavigation: navigation })}
        initialWorkspaceAbsPath="/code"
        initialWorkspaceIdentity={JSON.stringify([rootProjectId, "/code"])}
        restoreSession={false}
        allowRemoteWorkspace={false}
        onInterfaceModeChange={() => {}}
      />
    </ZCodeIntlProvider>,
  );
  const code = await screen.findByRole("radio", { name: "Code" });
  expect(code.getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("radio", { name: "Flow" })).toBeNull();
  // 融合后点 Design：壳内切主区视图（不再向父窗口发 code-navigate——该消息已删）。
  fireEvent.click(screen.getByRole("radio", { name: "Design" }));
  expect(
    screen.getByRole("radio", { name: "Design" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    document.querySelector('[data-workspace-embedded-surface="design"]'),
  ).toBeNull();
  const mainView = () =>
    document
      .querySelector("[data-workspace-main-view]")
      ?.getAttribute("data-workspace-main-view");
  // 壳内主区真实切换：Design 是画布文档主区，Work/Code 共用会话主区（既有决策）。
  await waitFor(() => expect(mainView()).toBe("design"));
  for (const mode of ["Work", "Code"]) {
    fireEvent.click(screen.getByRole("radio", { name: mode }));
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: mode }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await waitFor(() => expect(mainView()).toBe("chat"));
  }
  fireEvent.click(screen.getByRole("radio", { name: "Design" }));
  await waitFor(() => expect(mainView()).toBe("design"));
  const update = {
    type: "kenfutwork:workbench-navigation",
    availableModes: ["code", "design", "flow"],
  };
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: window.location.origin,
      source: window,
      data: update,
    }),
  );
  expect(screen.queryByRole("radio", { name: "Flow" })).toBeNull();
  // 设计面首帧依赖宿主的异步数据面；同步 act 只 flush 这次导航更新，不等待挂载中的 Suspense。
  act(() =>
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: window.location.origin,
        source: parent,
        data: update,
      }),
    ),
  );
  fireEvent.click(await screen.findByRole("radio", { name: "Flow" }));
  expect(
    screen.getByRole("radio", { name: "Flow" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    document.querySelector('[data-workspace-embedded-surface="flow"]'),
  ).not.toBeNull();
  // 全程没有换壳导航请求（唯一权威：workbench-navigation 由父推、壳内自切）。
  expect(
    post.mock.calls.every(
      ([data]) =>
        (data as { type?: string }).type !== "kenfutwork:code-navigate",
    ),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "本地用户" }));
  expect(screen.queryByText("界面模式")).toBeNull();
  await waitFor(() => expect(theme).toHaveBeenCalled());
  await act(async () => {
    fullscreen = true;
    resize?.();
  });
  expect(document.querySelector('[style*="padding-left: 96px"]')).toBeNull();
  await act(async () => {
    fullscreen = false;
    resize?.();
  });
  expect(
    document.querySelector('[style*="padding-left: 96px"]'),
  ).not.toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.keyDown(window, { key: "o", metaKey: true });
  expect(await screen.findByText("显示隐藏目录")).not.toBeNull();
});

it("同页导航支持syncNavigation直接更新可用方式与模式，无需window.parent.postMessage", () => {
  sessionStorage.clear();
  const navigation = createHostWorkbenchNavigation(null, ["code", "design"]);
  disposeNavigation = navigation.dispose;
  expect(navigation.getSnapshot()).toEqual({
    mode: "code",
    availableModes: ["code", "design"],
  });
  navigation.syncNavigation({
    availableModes: ["code", "design", "flow"],
    mode: "flow",
  });
  expect(navigation.getSnapshot()).toEqual({
    mode: "flow",
    availableModes: ["code", "design", "flow"],
  });
  navigation.syncNavigation({
    availableModes: ["code", "design"],
  });
  expect(navigation.getSnapshot()).toEqual({
    mode: "flow",
    availableModes: ["code", "design"],
  });
});
