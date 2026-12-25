import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AppearanceProvider,
  useAppearance,
  useAppearanceActions,
} from "@kenfutwork/ui";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientSceneLucideIcon } from "../src/components/workbench/zcode/components/ClientSceneLucideIcon";
import {
  LocalInstanceProvider,
  useLocalInstance,
} from "../src/lib/local-instance-context";
import { resetWorkbenchBootstrapCache } from "../src/lib/workbench-bootstrap";

afterEach(() => {
  cleanup();
  resetWorkbenchBootstrapCache();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Phase 3 前端首屏包体与瀑布性能护栏", () => {
  it("ClientSceneLucideIcon 使用静态白名单同步渲染，禁止引入 lucide-react/dynamic.mjs 碎片地图", () => {
    const source = readFileSync(
      resolve(
        import.meta.dirname,
        "../src/components/workbench/zcode/components/ClientSceneLucideIcon.tsx",
      ),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["']lucide-react\/dynamic/);

    const { rerender } = render(
      <ClientSceneLucideIcon
        name="sparkles"
        fallback={<span data-testid="fallback">fb</span>}
      />,
    );
    expect(
      document.querySelector('[data-client-scene-lucide-icon="sparkles"]'),
    ).not.toBeNull();
    expect(screen.queryByTestId("fallback")).toBeNull();

    rerender(
      <ClientSceneLucideIcon
        name="unknown-nonexistent-icon"
        fallback={<span data-testid="fallback">fb</span>}
      />,
    );
    expect(screen.getByTestId("fallback")).toBeTruthy();
  });

  it("在 /workbench 路由优先复用 /api/workbench/bootstrap 中的 instance，不再额外发 /api/instance", async () => {
    window.history.replaceState(null, "", "/workbench");
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith("/api/workbench/bootstrap")) {
          return new Response(
            JSON.stringify({
              instance: {
                instanceId: "11111111-1111-4111-8111-111111111111",
                dataDir: "/tmp/kfw-bootstrap-test",
              },
              settings: null,
              plugins: null,
              voiceSettings: null,
              flowStatus: null,
              workStatus: null,
              openDesignStatus: null,
              workspaces: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    function Probe() {
      const { status, instance } = useLocalInstance();
      return (
        <span data-testid="probe">
          {status}:{instance?.instanceId ?? "none"}
        </span>
      );
    }

    render(
      <LocalInstanceProvider>
        <Probe />
      </LocalInstanceProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("probe").textContent).toBe(
        "ready:11111111-1111-4111-8111-111111111111",
      ),
    );
    expect(
      requestedUrls.some((url) => url.endsWith("/api/workbench/bootstrap")),
    ).toBe(true);
    expect(requestedUrls.some((url) => url.endsWith("/api/instance"))).toBe(
      false,
    );
  });

  it("AppearanceActionsContext 在主题状态变更时保持写操作引用稳定，避免只写按钮多余重渲染", async () => {
    let actionConsumerRenders = 0;

    function ActionOnlyButton() {
      actionConsumerRenders += 1;
      const { updateAppearance } = useAppearanceActions();
      return (
        <button
          type="button"
          onClick={() => updateAppearance({ lightThemeId: "warm-paper" })}
        >
          切暖纸
        </button>
      );
    }

    function ThemeDisplay() {
      const { activeThemeId } = useAppearance();
      return <span data-testid="active-theme">{activeThemeId}</span>;
    }

    render(
      <AppearanceProvider applyToDocument={false} persistCache={false}>
        <ActionOnlyButton />
        <ThemeDisplay />
      </AppearanceProvider>,
    );

    const rendersBeforeClick = actionConsumerRenders;
    await userEvent.click(screen.getByRole("button", { name: "切暖纸" }));
    expect(screen.getByTestId("active-theme").textContent).toBe("warm-paper");
    expect(actionConsumerRenders).toBe(rendersBeforeClick);
  });
});
