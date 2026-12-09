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
import { Workbench } from "../src/components/workbench/workbench";
import {
  LocalInstanceBoundary,
  LocalInstanceProvider,
} from "../src/lib/local-instance-context";
import { PLUGIN_INVENTORY_CHANGED_EVENT } from "../src/lib/plugin-panels";
import { CODE_THEME_CHANGE_EVENT } from "../src/lib/workbench-host-bridge";
import {
  installCodeRootBrowser,
  restoreCodeRootBrowser,
} from "./setup/code-root-host-browser";
import {
  createCodeRootHostFetch,
  rootWorkspace,
} from "./setup/code-root-host-http";

const navigation = vi.hoisted(() => ({
  query: "",
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(navigation.query),
}));
const themeHost = vi.hoisted(() => ({
  resolvedTheme: "light",
  setTheme: vi.fn(),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({
    theme: themeHost.resolvedTheme,
    resolvedTheme: themeHost.resolvedTheme,
    setTheme: themeHost.setTheme,
  }),
}));

beforeAll(async () => {
  // 预热 Vite 对 zcode 动态入口的首次编译，避免 Windows 冷变换耗时挤占首个用例的 15s 断言窗口。
  await import("../src/components/workbench/zcode/host/CodeWorkbenchHost");
}, 30_000);

afterEach(() => {
  cleanup();
  themeHost.resolvedTheme = "light";
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove(
    "dark",
    "theme-zai-light",
    "theme-zai-dark",
  );
  navigation.query = "";
  restoreCodeRootBrowser();
});

const LAZY = { timeout: 15_000 } as const;

function installFixture(
  flowInstalled = false,
  flowEnabled = false,
  flowStatus?: Promise<Response>,
  pluginEnabled = true,
  plugins?: Array<{ name: string; installed: boolean; enabled: boolean }>,
) {
  installCodeRootBrowser();
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const rootFetch = createCodeRootHostFetch(calls, { rejectOpen: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/api/instance"))
        return Response.json({
          instanceId: "11111111-1111-4111-8111-111111111111",
          dataDir: "/data",
        });
      if (path.endsWith("/api/plugins"))
        return Response.json({
          plugins: (
            plugins ??
            (flowInstalled
              ? [
                  {
                    name: "kenfutwork-flow",
                    installed: true,
                    enabled: pluginEnabled,
                  },
                ]
              : [])
          ).map((plugin) => ({ ...plugin, id: plugin.name, ui: [] })),
        });
      if (path.endsWith("/api/flow/host/status")) {
        if (flowStatus) return flowStatus.then((response) => response.clone());
        return Response.json({
          enabled: flowEnabled,
          frontendUrl: flowEnabled ? "https://flow.example.test" : null,
          reasons: [],
        });
      }
      if (path.endsWith("/api/work/host/status"))
        return Response.json({
          enabled: false,
          registeredEditors: 0,
          reasons: [],
        });
      if (path.endsWith("/api/voice/settings"))
        return Response.json({
          settings: {
            mode: "transcribe",
            listen: null,
            think: null,
            speak: null,
            speakReplies: false,
          },
        });
      if (path.endsWith("/api/models")) return Response.json({ models: [] });
      if (path.endsWith("/api/instance/settings"))
        return Response.json({ settings: { commands: [] } });
      if (path.includes("/api/projects"))
        return Response.json({ projects: [] });
      if (path.endsWith("/api/code-ui/workspaces"))
        return Response.json({
          workspaces: [
            {
              ...rootWorkspace,
              kind: "code",
              enabledModes: ["code", "design"],
            },
          ],
        });
      if (path.endsWith("/api/code-ui/rpc") && init?.body) {
        const call = JSON.parse(String(init.body));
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
        path.includes("/api/code-ui/") ||
        path.includes("/api/projects/directory-candidates?")
      )
        return rootFetch(path, init);
      return Response.json({});
    }),
  );
  return { calls };
}

function host() {
  return (
    <LocalInstanceProvider>
      <LocalInstanceBoundary>
        <Workbench />
      </LocalInstanceBoundary>
    </LocalInstanceProvider>
  );
}

async function renderWorkbenchHost(tree = host()) {
  const view = render(tree);
  const workbenchHost = await screen.findByTestId(
    "code-workbench-host",
    {},
    LAZY,
  );
  await screen.findByRole("radio", { name: "Code" }, LAZY);
  return { view, workbenchHost };
}

it("工作台同页直连渲染Code宿主，彻底移除/code-ui/index.html iframe且URL深链一次性消费", async () => {
  installFixture();
  navigation.query = "mode=design";
  const { view, workbenchHost } = await renderWorkbenchHost();
  expect(view.container.querySelector('iframe[src*="/code-ui"]')).toBeNull();
  expect(screen.queryByTitle("设计项目 画布")).toBeNull();
  expect(workbenchHost.getAttribute("aria-label")).toBe("Code 工作台");
  await waitFor(() =>
    expect(navigation.replace).toHaveBeenCalledWith("/workbench"),
  );
});

it("深链design使壳内Design选中并切到design主区；无flow插件时只出现Code与Design", async () => {
  installFixture();
  navigation.query = "mode=design";
  await renderWorkbenchHost();
  await waitFor(() => {
    expect(
      screen
        .getByRole("radio", { name: "Design" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
  expect(screen.queryByRole("radio", { name: "Flow" })).toBeNull();
  await waitFor(() =>
    expect(
      document
        .querySelector("[data-workspace-main-view]")
        ?.getAttribute("data-workspace-main-view"),
    ).toBe("design"),
  );
});

it("刷新没有深链时恢复当前窗口在sessionStorage保存的模式选择", async () => {
  sessionStorage.setItem("kenfutwork:workbench-mode", "design");
  installFixture();
  await renderWorkbenchHost();
  await waitFor(() =>
    expect(
      screen
        .getByRole("radio", { name: "Design" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
});

it("明确Code深链覆盖先前的界面选择", async () => {
  sessionStorage.setItem("kenfutwork:workbench-mode", "design");
  installFixture();
  navigation.query = "mode=code";
  await renderWorkbenchHost();
  await waitFor(() =>
    expect(
      screen.getByRole("radio", { name: "Code" }).getAttribute("aria-checked"),
    ).toBe("true"),
  );
});

it("flow可用时出现Flow入口；插件停用后库存事件即时收口且保持当前mode", async () => {
  const plugin = { name: "kenfutwork-flow", installed: true, enabled: true };
  installFixture(true, true, undefined, true, [plugin]);
  await renderWorkbenchHost();
  await screen.findByRole("radio", { name: "Flow" }, LAZY);
  expect(
    screen.getByRole("radio", { name: "Code" }).getAttribute("aria-checked"),
  ).toBe("true");

  plugin.enabled = false;
  act(() => {
    window.dispatchEvent(new Event(PLUGIN_INVENTORY_CHANGED_EVENT));
  });
  await waitFor(
    () => expect(screen.queryByRole("radio", { name: "Flow" })).toBeNull(),
    LAZY,
  );
  expect(
    screen.getByRole("radio", { name: "Code" }).getAttribute("aria-checked"),
  ).toBe("true");
});

it("同一Code宿主仅初始与明确外部模式变更切mode，能力更新不重推旧mode", async () => {
  installFixture();
  const tree = (mode: "code" | "design", flow = false) => (
    <LocalInstanceProvider>
      <LocalInstanceBoundary>
        <CodeWorkbenchFrame
          mode={mode}
          availableModes={
            flow ? ["code", "design", "flow"] : ["code", "design"]
          }
        />
      </LocalInstanceBoundary>
    </LocalInstanceProvider>
  );
  const { view, workbenchHost } = await renderWorkbenchHost(tree("code"));
  fireEvent.click(screen.getByRole("radio", { name: "Design" }));
  await waitFor(() =>
    expect(
      screen
        .getByRole("radio", { name: "Design" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  view.rerender(tree("code", true));
  await screen.findByRole("radio", { name: "Flow" }, LAZY);
  // 能力更新不能把壳内已选的 Design 弹回旧 mode
  expect(
    screen.getByRole("radio", { name: "Design" }).getAttribute("aria-checked"),
  ).toBe("true");
  view.rerender(tree("design", true));
  expect(screen.getByTestId("code-workbench-host")).toBe(workbenchHost);
});

it("状态探针慢于插件探针：?mode=flow 不被中间态改写成 design，结果稳定后按真实可用性进入flow", async () => {
  let settle!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    settle = resolve;
  });
  installFixture(true, true, pending);
  navigation.query = "mode=flow";
  await renderWorkbenchHost();
  expect(screen.queryByRole("radio", { name: "Flow" })).toBeNull();
  expect(
    screen.getByRole("radio", { name: "Code" }).getAttribute("aria-checked"),
  ).toBe("true");
  await act(async () => {
    settle(
      Response.json({
        enabled: true,
        frontendUrl: "https://flow.example.test",
        reasons: [],
      }),
    );
  });
  const flow = await screen.findByRole("radio", { name: "Flow" }, LAZY);
  await waitFor(() => expect(flow.getAttribute("aria-checked")).toBe("true"));
});

it("深链flow但宿主适配层未配齐时仍进flow（入口只看插件安装态）", async () => {
  installFixture(true, false);
  navigation.query = "mode=flow";
  await renderWorkbenchHost();
  const flow = await screen.findByRole("radio", { name: "Flow" }, LAZY);
  await waitFor(() => expect(flow.getAttribute("aria-checked")).toBe("true"));
});

it("同页管理文档预挂载隐藏，点击打开并切换设置后关闭仍保持Code宿主", async () => {
  installFixture();
  const { workbenchHost } = await renderWorkbenchHost();
  const manager = await screen.findByTestId(
    "management-document-host",
    {},
    LAZY,
  );
  expect(manager.hasAttribute("hidden")).toBe(true);
  expect(document.querySelector('iframe[src*="/code-ui"]')).toBeNull();

  act(() => window.dispatchEvent(new Event("kenfutwork:open-model-settings")));
  await waitFor(() => expect(manager.hasAttribute("hidden")).toBe(false), LAZY);
  expect(screen.getByTestId("code-workbench-host")).toBe(workbenchHost);
  expect(workbenchHost.inert).toBe(true);

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  expect(screen.queryByRole("dialog")).toBeNull();

  const backButton = await screen.findByTestId(
    "settings-back-button",
    {},
    LAZY,
  );
  fireEvent.click(backButton);
  await waitFor(() => expect(manager.hasAttribute("hidden")).toBe(true), LAZY);
  await waitFor(() => expect(workbenchHost.inert).toBe(false), LAZY);
  expect(screen.getByTestId("code-workbench-host")).toBe(workbenchHost);
});

it("同页外观主题双向同步：resolvedTheme同步到Code宿主，壳内主题变更同步next-themes", async () => {
  installFixture();
  themeHost.resolvedTheme = "dark";
  await renderWorkbenchHost();
  await waitFor(() =>
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      true,
    ),
  );
  act(() => {
    window.dispatchEvent(
      new CustomEvent(CODE_THEME_CHANGE_EVENT, { detail: "zai-light" }),
    );
  });
  expect(themeHost.setTheme).toHaveBeenCalledWith("light");
});

it("旧模型入口重复触发只打开同一同页管理文档，不创建第二个实例", async () => {
  installFixture();
  await renderWorkbenchHost();
  const manager = await screen.findByTestId(
    "management-document-host",
    {},
    LAZY,
  );
  expect(manager.hasAttribute("hidden")).toBe(true);
  act(() => window.dispatchEvent(new Event("kenfutwork:open-model-settings")));
  await waitFor(() => expect(manager.hasAttribute("hidden")).toBe(false), LAZY);
  act(() => window.dispatchEvent(new Event("kenfutwork:open-model-settings")));
  expect(screen.getAllByTestId("management-document-host")).toHaveLength(1);
  expect(screen.getByTestId("management-document-host")).toBe(manager);
});
