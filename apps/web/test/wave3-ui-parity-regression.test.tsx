import { readFileSync } from "node:fs";
import path from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeWorkbenchFrame } from "../src/components/workbench/code-workbench-frame";
import { CodeWorkbenchHost } from "../src/components/workbench/zcode/host/CodeWorkbenchHost";
import { ManagementDocumentHost } from "../src/components/workbench/zcode/host/ManagementDocumentHost";
import { CODE_THEME_CHANGE_EVENT } from "../src/lib/workbench-host-bridge";
import {
  installCodeRootBrowser,
  restoreCodeRootBrowser,
} from "./setup/code-root-host-browser";
import {
  createCodeRootHostFetch,
  rootWorkspace,
} from "./setup/code-root-host-http";

const themeHost = vi.hoisted(() => ({
  theme: "system" as string,
  resolvedTheme: "light" as string,
  setTheme: vi.fn(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({
    theme: themeHost.theme,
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

const APP_DIR = path.resolve(import.meta.dirname, "..", "src", "app");
const ZCODE_STYLES = path.resolve(
  import.meta.dirname,
  "..",
  "src",
  "components",
  "workbench",
  "zcode",
  "styles.css",
);

function extractCssBlock(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) return "";
  const end = css.indexOf("\n}", start);
  return css.slice(start, end === -1 ? css.length : end + 2);
}

function stubHostFetch() {
  installCodeRootBrowser();
  const calls: Array<{ service: string; method: string; args: unknown[] }> = [];
  const rootFetch = createCodeRootHostFetch(calls, { rejectOpen: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/plugins")) return Response.json({ plugins: [] });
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  themeHost.theme = "system";
  themeHost.resolvedTheme = "light";
  themeHost.setTheme.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove(
    "dark",
    "theme-zai-light",
    "theme-zai-dark",
  );
  restoreCodeRootBrowser();
});

describe("Wave 3 同页工作台视觉对齐与 StrictMode 稳定性回归", () => {
  it("code-shell.css 使用 :root.theme-zai-dark / :root.theme-zai-light 压过 globals.css .dark/:root 且变量与 zcode/styles.css 一致", () => {
    const codeShell = readFileSync(
      path.join(APP_DIR, "code-shell.css"),
      "utf8",
    );
    const globals = readFileSync(path.join(APP_DIR, "globals.css"), "utf8");
    const zcodeStyles = readFileSync(ZCODE_STYLES, "utf8");

    expect(codeShell).toContain(":root.theme-zai-light");
    expect(codeShell).toContain(":root.theme-zai-dark");
    expect(codeShell).not.toMatch(/^\.theme-zai-dark\s*\{/m);

    const zaiDarkBlock = extractCssBlock(codeShell, ":root.theme-zai-dark");
    const zaiLightBlock = extractCssBlock(
      codeShell,
      ":root.theme-zai-light,\n.theme-zai-light",
    );
    const sourceDarkBlock = extractCssBlock(zcodeStyles, ".theme-zai-dark");
    const sourceLightBlock = extractCssBlock(zcodeStyles, ".theme-zai-light");

    for (const token of [
      "--color-background:",
      "--color-background-win-alt:",
      "--color-background-alt:",
      "--color-card:",
      "--color-border:",
      "--color-input:",
      "--color-input-border:",
      "--color-primary:",
      "--color-foreground:",
      "--color-foreground-subtle:",
    ]) {
      expect(zaiDarkBlock).toContain(token);
      expect(zaiLightBlock).toContain(token);
      expect(sourceDarkBlock).toContain(token);
      expect(sourceLightBlock).toContain(token);
    }

    expect(zaiDarkBlock).toContain("--background: #161616;");
    expect(zaiDarkBlock).toContain("--card: #2b2b2b;");
    expect(zaiDarkBlock).toContain("--border: rgba(255, 255, 255, 0.1);");
    expect(zaiDarkBlock).toContain("--color-background-win-alt: #2b2b2b;");
    expect(zaiLightBlock).toContain("--background: #f8f8f8;");
    expect(zaiLightBlock).toContain("--card: #ffffff;");
    expect(zaiLightBlock).toContain("--border: rgba(13, 13, 13, 0.1);");
    expect(zaiLightBlock).toContain("--color-background-win-alt: #ececee;");

    const globalsDarkBlock = extractCssBlock(globals, ".dark");
    expect(globalsDarkBlock).toContain("--color-background-win-alt: #2b2b2b;");
  });

  it("跟随系统切换到同色主题时保留样式，切换深色后卸载清理主题", async () => {
    stubHostFetch();
    function Harness() {
      const [revision, setRevision] = useState(0);
      themeHost.setTheme = vi.fn(() => setRevision((value) => value + 1));
      return (
        <div data-revision={revision}>
          <CodeWorkbenchFrame />
        </div>
      );
    }

    const view = render(<Harness />);
    await screen.findByTestId("code-workbench-host", {}, { timeout: 15_000 });
    expect(localStorage.getItem("zcode-theme")).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
      true,
    );
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      false,
    );

    act(() => {
      themeHost.theme = "light";
      window.dispatchEvent(
        new CustomEvent(CODE_THEME_CHANGE_EVENT, { detail: "zai-light" }),
      );
    });

    await waitFor(() =>
      expect(
        view.container.querySelector("[data-revision='1']"),
      ).not.toBeNull(),
    );
    expect(localStorage.getItem("zcode-theme")).toBe("zai-light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
      true,
    );
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      false,
    );

    act(() => {
      themeHost.theme = "dark";
      themeHost.resolvedTheme = "dark";
      window.dispatchEvent(
        new CustomEvent(CODE_THEME_CHANGE_EVENT, { detail: "zai-dark" }),
      );
    });

    await waitFor(() =>
      expect(
        view.container.querySelector("[data-revision='2']"),
      ).not.toBeNull(),
    );
    expect(localStorage.getItem("zcode-theme")).toBe("zai-dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      true,
    );
    expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
      false,
    );

    view.unmount();
    expect(document.documentElement.classList.contains("theme-zai-dark")).toBe(
      false,
    );
    expect(document.documentElement.classList.contains("theme-zai-light")).toBe(
      false,
    );
  });

  it("StrictMode 双重挂载卸载下 ManagementDocumentHost 与 CodeWorkbenchHost 不触发误报 console.error", async () => {
    stubHostFetch();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const hostView = render(
      <StrictMode>
        <CodeWorkbenchHost
          apiBase="https://host.example"
          user={{
            id: "instance",
            username: "local",
            displayName: "本地用户",
          }}
          availableModes={["code", "design"]}
          active
        />
      </StrictMode>,
    );

    await screen.findByRole("radio", { name: "Code" }, { timeout: 15_000 });

    const managerView = render(
      <StrictMode>
        <ManagementDocumentHost
          apiBase="https://host.example"
          target={{ page: "settings", section: "appearance" }}
          visible
          user={{
            id: "instance",
            username: "local",
            displayName: "本地用户",
          }}
          onClose={vi.fn()}
        />
      </StrictMode>,
    );

    const appearanceNav = await screen.findByTestId(
      "settings-section-nav-appearance",
      {},
      { timeout: 15_000 },
    );
    fireEvent.click(appearanceNav);
    await screen.findByText(/界面主题|App theme/, {}, { timeout: 15_000 });

    const calls = errorSpy.mock.calls.map((args) => args.map(String).join(" "));
    expect(calls).toEqual([]);

    managerView.unmount();
    hostView.unmount();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
