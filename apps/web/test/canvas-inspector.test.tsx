import { createCanvasStore, createEmptyCanvasDocument } from "@kenfut/canvas";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CanvasFilesPanelProps } from "../src/components/canvas-files-panel";

vi.mock("../src/components/canvas-files-panel", () => ({
  CanvasFilesPanel: ({
    active,
    canvasId,
    onRestoreAssets,
  }: CanvasFilesPanelProps) => (
    <div data-testid="files" data-active={active}>
      {canvasId}
      <button
        type="button"
        onClick={() => {
          void onRestoreAssets();
        }}
      >
        恢复素材
      </button>
    </div>
  ),
}));

import { CanvasInspector } from "../src/components/canvas-inspector";

afterEach(cleanup);

test("图层与素材在画布控件中独立切换，保持原资源恢复入口", () => {
  const restore = vi.fn(async () => {});
  const store = createCanvasStore({
    initialDocument: {
      ...createEmptyCanvasDocument({ id: "canvas-a" }),
      nodes: [
        {
          id: "node-1",
          type: "text",
          position: { x: 0, y: 0 },
          data: { label: "分镜文本" },
        },
      ],
    },
  });
  const view = render(
    <CanvasInspector
      canvasId="canvas-a"
      store={store}
      accessToken={null}
      prepareCanvasAssetOperation={async () => "revision-a"}
      onCanvasSync={async () => {}}
      onRestoreAssets={restore}
    />,
  );
  expect(view.queryByRole("complementary")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "图层" }));
  expect(view.getByRole("complementary", { name: "图层" })).toBeTruthy();
  expect(view.getByText("分镜文本")).toBeTruthy();
  expect(view.getByTestId("files").getAttribute("data-active")).toBe("false");
  fireEvent.click(view.getByRole("button", { name: "素材" }));
  expect(view.getByRole("complementary", { name: "素材" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "恢复素材" }));
  expect(restore).toHaveBeenCalledOnce();
  fireEvent.click(view.getByRole("button", { name: "收起" }));
  expect(view.queryByRole("complementary")).toBeNull();
});

test("CanvasInspector 在液态玻璃模式下用单层 ButtonGroup 承载触发按钮，并支持挂载到外部顶栏插槽", () => {
  document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
  document.documentElement.setAttribute("data-kf-surface", "liquid");
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  try {
    const store = createCanvasStore({
      initialDocument: createEmptyCanvasDocument({ id: "canvas-glass" }),
    });
    const view = render(
      <CanvasInspector
        canvasId="canvas-glass"
        store={store}
        accessToken={null}
        prepareCanvasAssetOperation={async () => "rev-1"}
        onCanvasSync={async () => {}}
        onRestoreAssets={async () => {}}
        triggerContainer={slot}
      />,
    );
    const group = slot.querySelector<HTMLElement>('[data-slot="button-group"]');
    expect(group).toBeTruthy();
    expect(group?.hasAttribute("data-glass-host")).toBe(true);
    // 玻璃分组内按钮不得重复嵌套 data-glass-host
    expect(group?.querySelector("[data-glass-host]")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "图层" }));
    expect(view.getByRole("complementary", { name: "图层" })).toBeTruthy();
  } finally {
    slot.remove();
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  }
});
