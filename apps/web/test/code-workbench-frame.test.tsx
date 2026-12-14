import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { CodeWorkbenchFrame } from "../src/components/workbench/code-workbench-frame";
import { HOST_NEW_TASK_EVENT } from "../src/components/workbench/zcode/host/hostNewTask";
import { LOCAL_ACCESS_LOST_EVENT } from "../src/lib/local-access";
import {
  CODE_THEME_CHANGE_EVENT,
  requestWorkSave,
} from "../src/lib/workbench-host-bridge";
import {
  installCodeRootBrowser,
  restoreCodeRootBrowser,
} from "./setup/code-root-host-browser";
import {
  createCodeRootHostFetch,
  rootWorkspace,
} from "./setup/code-root-host-http";

const themeHost = vi.hoisted(() => ({
  resolvedTheme: "light",
  setTheme: vi.fn(),
  triggerDownload: vi.fn(),
}));
const api = vi.hoisted(() => ({ saveWorkDocument: vi.fn() }));
vi.mock("@/lib/download", () => ({
  triggerDownload: themeHost.triggerDownload,
}));
vi.mock("@/lib/server-api", () => ({
  saveWorkDocument: api.saveWorkDocument,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({
    theme: themeHost.resolvedTheme,
    resolvedTheme: themeHost.resolvedTheme,
    setTheme: themeHost.setTheme,
  }),
}));

vi.mock("../src/lib/local-instance-context", () => ({
  useLocalInstance: () => ({
    instance: { instanceId: "instance", dataDir: "/data" },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

beforeAll(async () => {
  // 预热 Vite 对 zcode 动态入口的首次编译，避免 Windows 冷变换耗时挤占首个用例的 15s 断言窗口。
  await import("../src/components/workbench/zcode/host/CodeWorkbenchHost");
}, 120_000);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  themeHost.resolvedTheme = "light";
  themeHost.setTheme.mockReset();
  themeHost.triggerDownload.mockReset();
  api.saveWorkDocument.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove(
    "dark",
    "theme-zai-light",
    "theme-zai-dark",
  );
  restoreCodeRootBrowser();
});

const LAZY = { timeout: 15_000 } as const;

function stubWorkbenchFetch(
  plugins: unknown[] = [],
  onRpc?: (call: { service: string; method: string }) => Response | null,
) {
  installCodeRootBrowser();
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const rootFetch = createCodeRootHostFetch(calls, { rejectOpen: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/plugins")) return Response.json({ plugins });
      if (url.endsWith("/api/voice/settings"))
        return Response.json({
          settings: {
            mode: "transcribe",
            listen: null,
            think: null,
            speak: null,
            speakReplies: false,
          },
        });
      if (url.endsWith("/api/models")) return Response.json({ models: [] });
      if (url.endsWith("/api/instance/settings"))
        return Response.json({ settings: { commands: [] } });
      if (url.includes("/api/projects")) return Response.json({ projects: [] });
      if (url.endsWith("/api/code-ui/workspaces"))
        return Response.json({
          workspaces: [
            {
              ...rootWorkspace,
              kind: "code",
              enabledModes: ["code", "design"],
            },
          ],
        });
      if (url.endsWith("/api/code-ui/rpc") && init?.body) {
        const call = JSON.parse(String(init.body));
        if (onRpc) {
          const custom = onRpc(call);
          if (custom) return custom;
        }
        if (call.service === "workspace" && call.method === "open") {
          return Response.json({
            result: {
              ...rootWorkspace,
              kind: "code",
              enabledModes: ["code", "design"],
            },
          });
        }
        if (
          call.service === "file" &&
          call.method === "ensureConversationWorkspace"
        ) {
          return Response.json({
            result: {
              ...rootWorkspace,
              kind: "code",
              enabledModes: ["code", "design"],
              created: true,
              workspacePurpose: "conversation",
            },
          });
        }
      }
      if (
        url.includes("/api/code-ui/") ||
        url.includes("/api/projects/directory-candidates?")
      )
        return rootFetch(url, init);
      return Response.json({});
    }),
  );
  return { calls };
}

it("同页侧栏点击插件入口打开现有面板，无/code-ui iframe壳", async () => {
  stubWorkbenchFetch([
    {
      id: "bundled__mihome",
      installed: true,
      enabled: true,
      scope: "shared",
      ui: [
        {
          id: "devices",
          slot: "sidebar",
          title: "米家",
          url: "panel",
          icon: null,
        },
      ],
    },
  ]);
  const view = render(<CodeWorkbenchFrame />);
  expect(view.container.querySelector('iframe[src*="/code-ui"]')).toBeNull();
  const sidebarPlugin = await screen.findByRole(
    "button",
    { name: "米家" },
    LAZY,
  );
  fireEvent.click(sidebarPlugin);
  const panel = await screen.findByTitle("米家", {}, LAZY);
  expect(panel.getAttribute("src")).toBe(
    `${window.location.origin}/api/plugins/bundled__mihome/panel`,
  );
});

it("窗口聚焦与模式能力更新交错时，插件打开仍读取最新库存，不静默取消", async () => {
  const payload = {
    plugins: [
      {
        id: "bundled__mihome",
        installed: true,
        enabled: true,
        scope: "shared",
        ui: [
          {
            id: "devices",
            slot: "sidebar",
            title: "米家",
            url: "panel",
            icon: null,
          },
        ],
      },
    ],
  };
  let pluginReads = 0;
  let finishOpen: ((response: Response) => void) | undefined;
  installCodeRootBrowser();
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const rootFetch = createCodeRootHostFetch(calls, { rejectOpen: false });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/plugins")) {
        pluginReads++;
        if (pluginReads === 3) {
          return new Promise<Response>((resolve) => {
            finishOpen = resolve;
          });
        }
        return Response.json(payload);
      }
      if (url.endsWith("/api/voice/settings"))
        return Response.json({
          settings: {
            mode: "transcribe",
            listen: null,
            think: null,
            speak: null,
            speakReplies: false,
          },
        });
      if (
        url.includes("/api/code-ui/") ||
        url.includes("/api/projects/directory-candidates?")
      )
        return rootFetch(url, init);
      return Response.json({});
    },
  );
  const view = render(<CodeWorkbenchFrame />);
  const sidebarPlugin = await screen.findByRole(
    "button",
    { name: "米家" },
    LAZY,
  );
  await waitFor(() => expect(pluginReads).toBeGreaterThanOrEqual(2));
  fireEvent.click(sidebarPlugin);
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(pluginReads).toBeGreaterThanOrEqual(4));
  if (!finishOpen) throw new Error("未建立插件打开目录请求");
  view.rerender(
    <CodeWorkbenchFrame availableModes={["code", "design", "flow"]} />,
  );
  finishOpen(Response.json(payload));
  expect(await screen.findByTitle("米家", {}, LAZY)).not.toBeNull();
});

it("Code宿主退出后，晚到的打开读取不再补发请求或打开面板", async () => {
  let pluginReads = 0;
  let holdOpenReads = false;
  let finishOpen: ((response: Response) => void) | undefined;
  const payload = {
    plugins: [
      {
        id: "bundled__mihome",
        installed: true,
        enabled: true,
        scope: "shared",
        ui: [
          {
            id: "devices",
            slot: "sidebar",
            title: "米家",
            url: "panel",
            icon: null,
          },
        ],
      },
    ],
  };
  installCodeRootBrowser();
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const rootFetch = createCodeRootHostFetch(calls, { rejectOpen: false });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/plugins")) {
        pluginReads++;
        if (holdOpenReads && !finishOpen) {
          return new Promise<Response>((resolve) => {
            finishOpen = resolve;
          });
        }
        return Response.json(payload);
      }
      if (url.endsWith("/api/voice/settings"))
        return Response.json({
          settings: {
            mode: "transcribe",
            listen: null,
            think: null,
            speak: null,
            speakReplies: false,
          },
        });
      if (
        url.includes("/api/code-ui/") ||
        url.includes("/api/projects/directory-candidates?")
      )
        return rootFetch(url, init);
      return Response.json({});
    },
  );
  const view = render(<CodeWorkbenchFrame />);
  const sidebarPlugin = await screen.findByRole(
    "button",
    { name: "米家" },
    LAZY,
  );
  holdOpenReads = true;
  fireEvent.click(sidebarPlugin);
  await waitFor(() => expect(finishOpen).toBeDefined(), LAZY);
  const readsAtUnmount = pluginReads;
  view.unmount();
  await act(async () => {
    finishOpen?.(Response.json(payload));
  });
  expect(pluginReads).toBe(readsAtUnmount);
  expect(screen.queryByTitle("米家")).toBeNull();
});

it("同页壳层挂载前显示唯一加载屏，首帧提交后自动撤下", async () => {
  stubWorkbenchFetch();
  const view = render(<CodeWorkbenchFrame />);
  const loader = () => view.container.querySelector('[aria-busy="true"]');
  expect(loader(), "挂载信号前必须有一屏加载动画").not.toBeNull();
  await screen.findByRole("radio", { name: "Code" }, LAZY);
  await waitFor(() => expect(loader()).toBeNull(), LAZY);
});

it("Code 壳主题变更同步到父页统一持久化，卸载后清理工作台主题类", async () => {
  stubWorkbenchFetch();
  const view = render(<CodeWorkbenchFrame />);
  await screen.findByTestId("code-workbench-host", {}, LAZY);
  expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
    true,
  );
  act(() => {
    window.dispatchEvent(
      new CustomEvent(CODE_THEME_CHANGE_EVENT, { detail: "zai-dark" }),
    );
  });
  expect(themeHost.setTheme).toHaveBeenCalledWith("dark");
  view.unmount();
  expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
    false,
  );
});

it("Work 保存由同页桥接统一交付，同 saveId 并发重放只保存一次", async () => {
  stubWorkbenchFetch();
  themeHost.triggerDownload.mockResolvedValue(undefined);
  render(<CodeWorkbenchFrame />);
  await screen.findByTestId("code-workbench-host", {}, LAZY);
  const bytes = new TextEncoder().encode("workbook").buffer;
  const request = {
    saveId: "save-1",
    fileName: "Book1.xlsx",
    mimeType: "application/octet-stream",
    bytes,
  };
  const [first, second] = await Promise.all([
    requestWorkSave(request),
    requestWorkSave(request),
  ]);
  expect(themeHost.triggerDownload).toHaveBeenCalledTimes(1);
  const [name, blob, options] = themeHost.triggerDownload.mock.calls[0] as [
    string,
    Blob,
    { browserFallback: boolean },
  ];
  expect(name).toBe("Book1.xlsx");
  expect(await blob.text()).toBe("workbook");
  expect(options).toEqual({ browserFallback: false });
  expect(first).toEqual({
    saveId: "save-1",
    ok: true,
    error: null,
    path: null,
  });
  expect(second).toEqual(first);
});

it("Work 保存绑定了项目目录时落到项目里，不再走下载目录", async () => {
  stubWorkbenchFetch();
  api.saveWorkDocument.mockResolvedValue({ relativePath: "Book1.xlsx" });
  render(<CodeWorkbenchFrame />);
  await screen.findByTestId("code-workbench-host", {}, LAZY);
  const bytes = new TextEncoder().encode("workbook").buffer;
  const result = await requestWorkSave({
    saveId: "save-project",
    fileName: "Book1.xlsx",
    mimeType: "application/vnd.ms-excel",
    bytes,
    projectId: "44444444-4444-4444-8444-444444444444",
    assetId: "55555555-5555-5555-8555-555555555555",
    relativePath: "Book1.xlsx",
  });
  expect(api.saveWorkDocument).toHaveBeenCalledWith(null, {
    projectId: "44444444-4444-4444-8444-444444444444",
    assetId: "55555555-5555-5555-8555-555555555555",
    relativePath: "Book1.xlsx",
    mimeType: "application/vnd.ms-excel",
    bytes,
  });
  expect(themeHost.triggerDownload).not.toHaveBeenCalled();
  expect(result).toEqual({
    saveId: "save-project",
    ok: true,
    error: null,
    path: null,
    relativePath: "Book1.xlsx",
  });
});

it("落到项目失败要说清原因，不偷偷退回下载目录", async () => {
  stubWorkbenchFetch();
  api.saveWorkDocument.mockRejectedValue(
    new Error("素材路径必须位于项目目录内"),
  );
  render(<CodeWorkbenchFrame />);
  await screen.findByTestId("code-workbench-host", {}, LAZY);
  const result = await requestWorkSave({
    saveId: "save-project-failed",
    fileName: "Book1.xlsx",
    mimeType: "application/vnd.ms-excel",
    bytes: new TextEncoder().encode("workbook").buffer,
    projectId: "44444444-4444-4444-8444-444444444444",
    assetId: "55555555-5555-5555-8555-555555555555",
    relativePath: "../Book1.xlsx",
  });
  expect(result).toEqual({
    saveId: "save-project-failed",
    ok: false,
    error: "素材路径必须位于项目目录内",
    path: null,
  });
  expect(themeHost.triggerDownload).not.toHaveBeenCalled();
});

it("同页宿主初始化后底部显示本地用户且401触发本地接入失效事件", async () => {
  stubWorkbenchFetch([], (call) => {
    if (
      call.service === "mcp-sync" &&
      call.method === "loadMcpFromUserDirectory"
    ) {
      return Response.json({ error: { message: "未授权" } }, { status: 401 });
    }
    return null;
  });
  const lost = vi.fn();
  window.addEventListener(LOCAL_ACCESS_LOST_EVENT, lost);
  render(<CodeWorkbenchFrame />);
  expect(
    await screen.findByRole("button", { name: "本地用户" }, LAZY),
  ).not.toBeNull();
  await waitFor(() => expect(lost).toHaveBeenCalled(), LAZY);
  window.removeEventListener(LOCAL_ACCESS_LOST_EVENT, lost);
});

it("隐藏Code工作区仅锁定自身容器inert并保持数据与外部页面交互，恢复时解除并切模式", async () => {
  stubWorkbenchFetch();
  const view = render(<CodeWorkbenchFrame active={false} />);
  const hostEl = await screen.findByTestId("code-workbench-host", {}, LAZY);
  await screen.findByRole("radio", { name: "Code" }, LAZY);
  expect(hostEl.inert).toBe(true);
  expect(Boolean(document.documentElement.inert)).toBe(false);

  view.rerender(<CodeWorkbenchFrame active mode="design" />);
  await waitFor(() => expect(hostEl.inert).toBe(false));
  await waitFor(() =>
    expect(
      screen
        .getByRole("radio", { name: "Design" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
});

it("管理文档创建任务在壳就绪后按 id 触发一次，重复渲染不重复建草稿", async () => {
  stubWorkbenchFetch();
  const received: unknown[] = [];
  const onNewTask = (event: Event) => {
    received.push((event as CustomEvent).detail);
  };
  window.addEventListener(HOST_NEW_TASK_EVENT, onNewTask);
  const request = {
    id: 1,
    prompt: "创建一个技能：\n",
    executionMode: "creative" as const,
  };
  const view = render(<CodeWorkbenchFrame newTaskRequest={request} />);
  await waitFor(() => expect(received).toHaveLength(1), LAZY);
  expect(received[0]).toEqual({
    prompt: "创建一个技能：\n",
    executionMode: "creative",
  });

  view.rerender(
    <CodeWorkbenchFrame
      newTaskRequest={{
        id: 1,
        prompt: "创建一个技能：\n",
        executionMode: "creative",
      }}
    />,
  );
  expect(received).toHaveLength(1);

  view.rerender(
    <CodeWorkbenchFrame
      newTaskRequest={{
        id: 2,
        prompt: "创建一个插件：\n",
        executionMode: "creative",
      }}
    />,
  );
  await waitFor(() => expect(received).toHaveLength(2));
  expect(received[1]).toEqual({
    prompt: "创建一个插件：\n",
    executionMode: "creative",
  });
  window.removeEventListener(HOST_NEW_TASK_EVENT, onNewTask);
});

it("Code插件面板切换到非活动工作区时保留同一弹窗iframe，返回后恢复原面板", async () => {
  stubWorkbenchFetch([
    {
      id: "bundled__mihome",
      installed: true,
      enabled: true,
      scope: "shared",
      ui: [
        {
          id: "devices",
          slot: "sidebar",
          title: "米家",
          url: "panel",
          icon: null,
        },
      ],
    },
  ]);
  const view = render(<CodeWorkbenchFrame active />);
  const sidebarPlugin = await screen.findByRole(
    "button",
    { name: "米家" },
    LAZY,
  );
  fireEvent.click(sidebarPlugin);
  const panel = await screen.findByTitle("米家", {}, LAZY);
  view.rerender(<CodeWorkbenchFrame active={false} />);
  expect(screen.getByTitle("米家")).toBe(panel);
  expect(screen.queryByRole("dialog", { name: "米家" })).toBeNull();
  view.rerender(<CodeWorkbenchFrame active />);
  expect(
    await screen.findByRole("dialog", { name: "米家" }, LAZY),
  ).not.toBeNull();
  expect(screen.getByTitle("米家")).toBe(panel);
});
