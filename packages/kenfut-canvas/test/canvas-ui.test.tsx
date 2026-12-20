import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  createDemoCanvasDocument,
  createDemoNodeRegistry,
  KenFutCanvasDemo,
} from "../src/demo/KenFutCanvasDemo.js";
import { useNodeInputs, useNodeOutputs } from "../src/engine/flow.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";
import { ToolRail } from "../src/engine/ToolRail.js";

function FlowHooksProbe(props: {
  store: ReturnType<typeof createCanvasStore>;
  nodeId: string;
}) {
  const inputs = useNodeInputs(props.store, props.nodeId);
  const outputs = useNodeOutputs(props.store, props.nodeId);
  return (
    <div>
      <span data-testid="probe-input-text">
        {inputs.byHandle.prompt?.[0]?.output?.text ?? "empty"}
      </span>
      <span data-testid="probe-output-url">{outputs.image?.url ?? "none"}</span>
    </div>
  );
}

describe("KenFutCanvas UI, GroupNode, hooks & standalone demo", () => {
  it("renders KenFutCanvas with GroupNode, live hook propagation, and undo/redo keyboard shortcuts", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
        <FlowHooksProbe store={store} nodeId="image-gen-1" />
      </div>,
    );

    expect(screen.getByTestId("kenfut-canvas-root")).toBeInTheDocument();
    expect(screen.getByTestId("kenfut-group-node")).toBeInTheDocument();
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "雨夜霓虹巷 广角镜头 低机位推进",
    );

    // 推送上游 text 新输出，Hook 应实时刷新。
    act(() => {
      store.getState().dispatch({
        type: "setNodeOutput",
        nodeId: "text-1",
        outputs: {
          text: { id: "t-new", kind: "text", text: "清晨雾气街道" },
        },
      });
    });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "清晨雾气街道",
    );

    // Ctrl+Z 撤销，Ctrl+Shift+Z 重做。
    const root = screen.getByTestId("kenfut-canvas-root");
    fireEvent.keyDown(root, { key: "z", ctrlKey: true });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "雨夜霓虹巷 广角镜头 低机位推进",
    );

    fireEvent.keyDown(root, { key: "z", ctrlKey: true, shiftKey: true });
    expect(screen.getByTestId("probe-input-text")).toHaveTextContent(
      "清晨雾气街道",
    );
  });

  it("renders standalone KenFutCanvasDemo and executes add node, generate, and undo/redo", async () => {
    render(<KenFutCanvasDemo />);
    expect(screen.getByTestId("kenfut-canvas-demo")).toBeInTheDocument();
    expect(screen.getByText("节点 5")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /新增生图/i }));
    expect(screen.getByText("节点 6")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /撤销/i }));
    expect(screen.getByText("节点 5")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /重做/i }));
    expect(screen.getByText("节点 6")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /运行演示/i }));
    await waitFor(() => {
      expect(screen.getAllByText("完成").length).toBeGreaterThanOrEqual(2);
    });
  });

  it("updates controlled viewport in store when Controls zoom button is clicked", async () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const initialZoom = store.getState().document.viewport.zoom;

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const zoomInButton = screen.getByRole("button", { name: "放大" });
    fireEvent.click(zoomInButton);

    await waitFor(() => {
      expect(store.getState().document.viewport.zoom).toBeGreaterThan(
        initialZoom,
      );
    });
    expect(store.getState().canUndo()).toBe(false);
  });

  it("expands only the focused node and ignores multi-selection expansion", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createDemoCanvasDocument();
    const store = createCanvasStore({
      registry,
      initialDocument: doc,
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    expect(
      screen.queryByTestId("expanded-panel-text-1"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("expanded-panel-image-gen-1"),
    ).not.toBeInTheDocument();

    act(() => {
      store.getState().setFocusedNode("text-1");
    });
    expect(screen.getByTestId("expanded-panel-text-1")).toBeInTheDocument();
    expect(
      screen.queryByTestId("expanded-panel-image-gen-1"),
    ).not.toBeInTheDocument();

    act(() => {
      store.getState().setFocusedNode("image-gen-1");
    });
    expect(
      screen.queryByTestId("expanded-panel-text-1"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("expanded-panel-image-gen-1"),
    ).toBeInTheDocument();
  });

  it("renders external node topbar above card, hides duplicate text preview on expand, folds secondary params, and provides zoom slider & shortcuts help", () => {
    const registry = createDemoNodeRegistry();
    const doc = createDemoCanvasDocument();
    const store = createCanvasStore({
      registry,
      initialDocument: doc,
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const textNodeEl = screen.getByTestId("kenfut-node-text-1");
    const topbar = textNodeEl.querySelector(".kfc-node__topbar");
    const card = textNodeEl.querySelector(".kfc-node__card");
    expect(topbar).not.toBeNull();
    expect(card).not.toBeNull();
    expect(card?.contains(topbar ?? null)).toBe(false);
    expect(textNodeEl.querySelector(".kfc-node__body")).not.toBeNull();

    // TextNode 展开后移除 .kfc-node__main 空白预览区，同时端口仍在卡片内
    act(() => {
      store.getState().setFocusedNode("text-1");
    });
    expect(textNodeEl.querySelector(".kfc-node__main")).toBeNull();
    expect(textNodeEl.querySelector(".kfc-node__body")).toBeNull();
    expect(card?.querySelector(".kfc-node__rail")).not.toBeNull();

    // ImageGenNode 次要参数（比例/张数）默认折叠在 <details> 中
    act(() => {
      store.getState().setFocusedNode("image-gen-1");
    });
    const imageGenExpanded = screen.getByTestId("expanded-panel-image-gen-1");
    const details = imageGenExpanded.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);

    // ViewBar 包含缩放滑块与快捷键弹窗（Esc 关闭）
    const slider = screen.getByRole("slider", { name: "缩放比例" });
    expect(slider).toBeInTheDocument();

    const helpBtn = screen.getByRole("button", { name: "快捷键说明" });
    fireEvent.click(helpBtn);
    expect(
      screen.getByRole("dialog", { name: "快捷键说明" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "快捷键说明" }),
    ).not.toBeInTheDocument();
  });

  it("allows dragging ViewBar via handle and resetting position on double-click", () => {
    window.localStorage.removeItem("kenfut-canvas:viewbar-offset");
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const dragHandle = screen.getByRole("button", { name: "拖动视图控制栏" });
    const stack = dragHandle.closest(".kfc-viewbar__stack") as HTMLElement;
    expect(stack).not.toBeNull();

    fireEvent.pointerDown(dragHandle, {
      clientX: 100,
      clientY: 500,
      pointerId: 1,
    });
    fireEvent.pointerMove(dragHandle, {
      clientX: 180,
      clientY: 440,
      pointerId: 1,
    });
    fireEvent.pointerUp(dragHandle, {
      clientX: 180,
      clientY: 440,
      pointerId: 1,
    });

    expect(stack.style.transform).toBe("translate3d(80px, -60px, 0)");

    fireEvent.doubleClick(dragHandle);
    expect(stack.style.transform).toBe("translate3d(0px, 0px, 0)");
  });

  it("retains initial node dimensions for MiniMap and syncs external store viewport updates", async () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开小地图" }));
    await waitFor(() => {
      expect(
        container.querySelectorAll(".react-flow__minimap-node").length,
      ).toBe(5);
    });

    act(() => {
      store.getState().setViewport({ x: 140, y: 90, zoom: 0.64 });
    });

    await waitFor(() => {
      expect(screen.getByTestId("kenfut-canvas-root")).toHaveAttribute(
        "data-lod",
        "mid",
      );
      expect(screen.getByRole("slider", { name: "缩放比例" })).toHaveValue(
        "64",
      );
    });
  });

  it("places expand toggle in topbar without footer bar, hides idle status pill, and folds ImageNode secondary params", () => {
    const registry = createDemoNodeRegistry();
    const doc = createDemoCanvasDocument();
    doc.nodes.push({
      id: "image-idle-1",
      type: "image",
      position: { x: 40, y: 420 },
      size: { width: 270, height: 220 },
      data: { label: "参考角色", status: "idle", params: {} },
    });
    const store = createCanvasStore({ registry, initialDocument: doc });

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    expect(container.querySelector(".kfc-node__footer-bar")).toBeNull();
    const imgNode = screen.getByTestId("kenfut-node-image-idle-1");
    expect(imgNode.querySelector(".kfc-node__status")).toBeNull();
    const topbar = imgNode.querySelector(".kfc-node__topbar");
    const toggleBtn = screen.getByTestId("toggle-expand-image-idle-1");
    expect(topbar?.contains(toggleBtn)).toBe(true);

    fireEvent.click(toggleBtn);
    const expanded = screen.getByTestId("expanded-panel-image-idle-1");
    const details = expanded.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);
  });

  it("supports TextNode subtype switching, general AnnotationNode defaults, and dynamic ToolRail extension group", () => {
    const registry = createDemoNodeRegistry();
    registry.registerNodeType({
      type: "market-chart",
      label: "数据图表",
      category: "utility",
      inputs: [],
      outputs: [],
    });
    const doc = createDemoCanvasDocument();
    doc.nodes.push({
      id: "ann-general",
      type: "annotation",
      position: { x: 40, y: 420 },
      data: {},
    });
    const store = createCanvasStore({ registry, initialDocument: doc });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry}>
          <ToolRail groups={[]} onAddNode={() => {}} />
        </KenFutCanvas>
      </div>,
    );

    // 文本节点默认归属普通文本，可在卡内切换为 Markdown / 分镜剧本等子类型
    act(() => {
      store.getState().setFocusedNode("text-1");
    });
    const subtypeSelect = screen.getByLabelText(
      "文本类型",
    ) as HTMLSelectElement;
    expect(subtypeSelect.value).toBe("plain");
    fireEvent.change(subtypeSelect, { target: { value: "markdown" } });
    expect(
      store.getState().document.nodes.find((n) => n.id === "text-1")?.data
        .params?.textType,
    ).toBe("markdown");
    expect(
      screen.getByPlaceholderText("输入 Markdown 内容"),
    ).toBeInTheDocument();

    // 批注节点默认名称为「批注」、分类为「通用」
    const annNode = screen.getByTestId("kenfut-node-ann-general");
    expect(annNode).toHaveTextContent("批注");
    expect(annNode).toHaveTextContent("通用");

    // 第三方/应用市场注册节点自动收纳进 ToolRail 的「扩展应用」二级菜单
    fireEvent.click(screen.getByRole("button", { name: "扩展应用" }));
    expect(
      screen.getByRole("menuitem", { name: "数据图表" }),
    ).toBeInTheDocument();
  });
});
