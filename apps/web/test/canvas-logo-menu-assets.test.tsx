import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  exportAssets: vi.fn(),
  restoreAssets: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/server-api", () => ({
  exportCanvasAssets: mocks.exportAssets,
  restoreCanvasAssets: mocks.restoreAssets,
}));
vi.mock("@/components/toast", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));

import { registerLiquidGlassLoader } from "@kenfutwork/ui";
import { CanvasLogoMenu } from "../src/components/canvas-logo-menu";

const props = {
  accessToken: "token",
  canvasId: "canvas-1",
  projectName: "Canvas",
  hostActions: null,
  onCanvasSync: vi.fn(async () => {}),
  onNewCanvas: vi.fn(),
  onDeleteCanvas: vi.fn(),
};
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
function renderMenu(prepareCanvas: () => Promise<string | null>) {
  return render(<CanvasLogoMenu {...props} prepareCanvas={prepareCanvas} />);
}
async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "菜单" }));
  await screen.findByRole("menu");
}

describe("CanvasLogoMenu asset actions", () => {
  beforeEach(() => {
    mocks.exportAssets.mockReset().mockResolvedValue(new Blob(["archive"]));
    mocks.restoreAssets
      .mockReset()
      .mockResolvedValue({ revision: "revision-2", assetIds: [] });
    mocks.toastError.mockReset();
    props.onCanvasSync.mockClear();
    props.onNewCanvas.mockClear();
    props.onDeleteCanvas.mockClear();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: () => "blob:archive",
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: () => {},
    });
  });
  afterEach(() => {
    cleanup();
    if (originalCreateObjectURL)
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: originalCreateObjectURL,
      });
    else delete (URL as Partial<typeof URL>).createObjectURL;
    if (originalRevokeObjectURL)
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: originalRevokeObjectURL,
      });
    else delete (URL as Partial<typeof URL>).revokeObjectURL;
  });

  it("exports with the revision returned by flushing the current canvas", async () => {
    const prepareCanvas = vi.fn(async () => "revision-after-save");
    renderMenu(prepareCanvas);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /导出素材包/ }));
    await waitFor(() =>
      expect(mocks.exportAssets).toHaveBeenCalledWith(
        "token",
        "canvas-1",
        "revision-after-save",
      ),
    );
  });

  it("requests a new canvas from the shared workbench without touching assets", async () => {
    renderMenu(async () => "revision-after-save");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "新建画布" }));
    expect(props.onNewCanvas).toHaveBeenCalledOnce();
    expect(props.onCanvasSync).not.toHaveBeenCalled();
    expect(mocks.exportAssets).not.toHaveBeenCalled();
  });

  it("deletes the canvas only after an explicit second confirmation", async () => {
    renderMenu(async () => "revision-after-save");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "删除画布" }));
    expect(props.onDeleteCanvas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "确认删除?" }));
    expect(props.onDeleteCanvas).toHaveBeenCalledOnce();
  });

  it("does not export or restore when draft flush fails", async () => {
    renderMenu(async () => null);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /导出素材包/ }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(mocks.exportAssets).not.toHaveBeenCalled();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /恢复素材索引/ }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(2));
    expect(mocks.restoreAssets).not.toHaveBeenCalled();
    expect(props.onCanvasSync).not.toHaveBeenCalled();
  });

  it("restores using the flushed revision and waits for Canvas sync", async () => {
    const prepareCanvas = vi.fn(async () => "revision-after-save");
    renderMenu(prepareCanvas);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /恢复素材索引/ }));
    await waitFor(() =>
      expect(mocks.restoreAssets).toHaveBeenCalledWith(
        "token",
        "canvas-1",
        "revision-after-save",
      ),
    );
    await waitFor(() => expect(props.onCanvasSync).toHaveBeenCalledOnce());
  });

  it("renders verbatim upstream GlassMenu in liquid-glass mode and preserves 2-step delete & export", async () => {
    if (
      typeof Element !== "undefined" &&
      typeof Element.prototype.getAnimations !== "function"
    ) {
      Element.prototype.getAnimations = () => [];
    }
    registerLiquidGlassLoader(() => import("@kenfutwork/ui/liquid-glass"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");

    try {
      const prepareCanvas = vi.fn(async () => "revision-glass");
      renderMenu(prepareCanvas);

      await waitFor(() => {
        const liveTrigger = screen.getByRole("button", { name: "菜单" });
        expect(liveTrigger.hasAttribute("data-glass-host")).toBe(true);
        expect(liveTrigger.querySelector("canvas")).toBeTruthy();
      });
      const trigger = screen.getByRole("button", { name: "菜单" });
      expect(trigger.className).toContain("size-9");
      expect(trigger.className).toContain("rounded-full");

      fireEvent.click(trigger);
      const menu = await screen.findByRole("menu", { hidden: true });
      expect(menu.hasAttribute("data-open")).toBe(true);
      expect(menu.hasAttribute("data-glass-popup")).toBe(true);
      expect(menu.querySelector("[data-glass-list]")).toBeTruthy();

      fireEvent.click(
        screen.getByRole("menuitem", { name: "删除画布", hidden: true }),
      );
      expect(props.onDeleteCanvas).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("menuitem", { name: "确认删除?", hidden: true }),
      );
      expect(props.onDeleteCanvas).toHaveBeenCalledOnce();

      await waitFor(() => {
        expect(screen.queryByRole("menu", { hidden: true })).toBeNull();
      });
      fireEvent.click(screen.getByRole("button", { name: "菜单" }));
      await screen.findByRole("menu", { hidden: true });
      fireEvent.click(
        screen.getByRole("menuitem", { name: /导出素材包/, hidden: true }),
      );
      await waitFor(() =>
        expect(mocks.exportAssets).toHaveBeenCalledWith(
          "token",
          "canvas-1",
          "revision-glass",
        ),
      );
    } finally {
      document.documentElement.removeAttribute("data-kf-pack");
      document.documentElement.removeAttribute("data-kf-surface");
    }
  });
});
