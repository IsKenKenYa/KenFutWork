// @vitest-environment jsdom

import { DEFAULT_APPEARANCE_SETTINGS } from "@kenfutwork/shared";
import { AppearanceProvider, useAppearance } from "@kenfutwork/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKenFutCanvasTheme } from "../src/components/canvas/kenfut-canvas-toolbar";
import {
  buildPluginThemeMessage,
  readHostAppearanceSnapshot,
  useHostThemeMode,
} from "../src/components/workbench/zcode/host/hostTheme";
import { InstanceThemeSync } from "../src/lib/instance-theme";

const mockHost = vi.hoisted(() => ({
  instance: {},
  theme: "light",
  resolvedTheme: "light",
  setTheme: vi.fn(),
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({
    resolvedTheme: mockHost.resolvedTheme,
    theme: mockHost.theme,
    setTheme: mockHost.setTheme,
  }),
}));
vi.mock("../src/lib/local-instance-context", () => ({
  useLocalInstance: () => ({ instance: mockHost.instance }),
}));
vi.mock("../src/lib/server-api", () => ({
  fetchInstanceSettings: mockHost.fetchSettings,
  updateInstanceSettings: mockHost.updateSettings,
  fetchPluginThemes: vi.fn(async () => ({ themes: [] })),
  uploadInstanceWallpaper: vi.fn(async () => ({
    url: "/api/instance/settings/wallpaper?v=test",
    contentType: "image/png",
    bytes: 64,
  })),
  deleteInstanceWallpaper: vi.fn(async () => undefined),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  mockHost.theme = "light";
  mockHost.resolvedTheme = "light";
  mockHost.setTheme.mockReset();
  mockHost.fetchSettings.mockReset();
  mockHost.updateSettings.mockReset();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-kf-pack");
});

function CanvasAndHostProbe() {
  const { updateAppearance } = useAppearance();
  const [canvasTheme, setCanvasTheme, followWorkbench] = useKenFutCanvasTheme();
  const hostMode = useHostThemeMode();
  return (
    <div>
      <span data-testid="canvas-theme">{canvasTheme}</span>
      <span data-testid="canvas-follow">{String(followWorkbench)}</span>
      <span data-testid="host-mode">{hostMode}</span>
      <button
        type="button"
        onClick={() =>
          updateAppearance({
            lightThemeId: "swiss-grid",
            darkThemeId: "swiss-grid",
          })
        }
      >
        切瑞士网格
      </button>
      <button
        type="button"
        onClick={() => updateAppearance({ colorMode: "dark" })}
      >
        切深色
      </button>
      <button type="button" onClick={() => setCanvasTheme("darkroom")}>
        画布独立暗房
      </button>
      <button type="button" onClick={() => setCanvasTheme("swiss")}>
        画布独立瑞士
      </button>
    </div>
  );
}

describe("AppearanceProvider 跨宿主与画布主题桥接", () => {
  it("画布默认跟随全局风格包，手动切换后进入独立预设覆写", () => {
    render(
      <AppearanceProvider initialSettings={DEFAULT_APPEARANCE_SETTINGS}>
        <CanvasAndHostProbe />
      </AppearanceProvider>,
    );

    expect(screen.getByTestId("canvas-theme").textContent).toBe("paper");
    expect(screen.getByTestId("canvas-follow").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "切瑞士网格" }));
    expect(screen.getByTestId("canvas-theme").textContent).toBe("swiss");
    expect(screen.getByTestId("canvas-follow").textContent).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "画布独立暗房" }));
    expect(screen.getByTestId("canvas-theme").textContent).toBe("darkroom");
    expect(screen.getByTestId("canvas-follow").textContent).toBe("false");
  });

  it("hostTheme 同步感知 AppearanceProvider 明暗与风格包切换并构造 kf-theme/v1 消息", () => {
    render(
      <AppearanceProvider initialSettings={DEFAULT_APPEARANCE_SETTINGS}>
        <CanvasAndHostProbe />
      </AppearanceProvider>,
    );

    expect(screen.getByTestId("host-mode").textContent).toBe("light");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "切瑞士网格" }));
      fireEvent.click(screen.getByRole("button", { name: "切深色" }));
    });

    expect(screen.getByTestId("host-mode").textContent).toBe("dark");
    const snapshot = readHostAppearanceSnapshot();
    expect(snapshot.mode).toBe("dark");
    expect(snapshot.stylePack).toBe("swiss-grid");

    const message = buildPluginThemeMessage(snapshot);
    expect(message).toMatchObject({
      type: "kf-theme/v1",
      mode: "dark",
      stylePack: "swiss-grid",
    });
  });

  it("深色工作台下切换画布预设不重置明暗，连续 A->B->A 落库最终值 A，且读取期本机编辑不被覆盖", async () => {
    mockHost.theme = "dark";
    mockHost.resolvedTheme = "dark";

    let resolveFetch:
      | ((value: {
          settings: {
            theme: string;
            appearance: typeof DEFAULT_APPEARANCE_SETTINGS;
          };
        }) => void)
      | undefined;
    mockHost.fetchSettings.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const patchResolvers: Array<() => void> = [];
    mockHost.updateSettings.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          patchResolvers.push(resolve);
        }),
    );

    render(
      <AppearanceProvider initialSettings={DEFAULT_APPEARANCE_SETTINGS}>
        <InstanceThemeSync />
        <CanvasAndHostProbe />
      </AppearanceProvider>,
    );

    // 1. 读取未返回期间用户先切到独立暗房画布
    fireEvent.click(screen.getByRole("button", { name: "画布独立暗房" }));
    expect(screen.getByTestId("canvas-theme").textContent).toBe("darkroom");

    // 2. 服务端返回旧默认值：不得覆盖读取期的本机画布编辑，也不应改掉工作台 dark 模式
    await act(async () => {
      resolveFetch?.({
        settings: {
          theme: "zai-dark",
          appearance: DEFAULT_APPEARANCE_SETTINGS,
        },
      });
    });

    expect(screen.getByTestId("canvas-theme").textContent).toBe("darkroom");
    expect(mockHost.setTheme).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(mockHost.updateSettings).toHaveBeenCalledTimes(1),
    );
    expect(mockHost.updateSettings.mock.calls[0]?.[1]).toMatchObject({
      appearance: {
        canvasSync: { followWorkbench: false, overrideThemeId: "darkroom" },
      },
    });

    // 3. 在首个 PATCH (A=darkroom) 返回后，连续 A -> B(swiss) -> A(darkroom) 且 B 在途未返回时，最终仍须排队保存 A
    act(() => patchResolvers[0]?.());
    fireEvent.click(screen.getByRole("button", { name: "画布独立瑞士" }));
    await waitFor(() =>
      expect(mockHost.updateSettings).toHaveBeenCalledTimes(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "画布独立暗房" }));

    act(() => patchResolvers[1]?.());
    await waitFor(() =>
      expect(mockHost.updateSettings).toHaveBeenCalledTimes(3),
    );
    expect(mockHost.updateSettings.mock.calls[2]?.[1]).toMatchObject({
      appearance: {
        canvasSync: { followWorkbench: false, overrideThemeId: "darkroom" },
      },
    });
    act(() => patchResolvers[2]?.());
    expect(mockHost.setTheme).not.toHaveBeenCalled();
  });
});
