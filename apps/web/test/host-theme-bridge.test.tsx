// @vitest-environment jsdom

import { DEFAULT_APPEARANCE_SETTINGS } from "@kenfutwork/shared";
import { AppearanceProvider, useAppearance } from "@kenfutwork/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKenFutCanvasTheme } from "../src/components/canvas/kenfut-canvas-toolbar";
import {
  buildPluginThemeMessage,
  readHostAppearanceSnapshot,
  useHostThemeMode,
} from "../src/components/workbench/zcode/host/hostTheme";

vi.mock("next-themes", () => ({
  useTheme: () => ({
    resolvedTheme: "light",
    theme: "light",
    setTheme: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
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
});
