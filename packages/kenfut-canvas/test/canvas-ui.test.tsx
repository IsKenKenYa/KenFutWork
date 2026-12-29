import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  createDemoCanvasDocument,
  createDemoNodeRegistry,
  KenFutCanvasDemo,
} from "../src/demo/KenFutCanvasDemo.js";
import {
  computeDocumentFingerprint,
  computeEdgeHash,
  computeNodeHash,
  fnv1a32,
} from "../src/engine/fingerprint.js";
import { useNodeInputs, useNodeOutputs } from "../src/engine/flow.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { resolveNodeDisplayKind } from "../src/engine/node-display-state.js";
import { createCanvasStore } from "../src/engine/store.js";
import { ToolRail } from "../src/engine/ToolRail.js";
import {
  BUILTIN_CANVAS_TEMPLATES,
  instantiateCanvasTemplate,
} from "../src/engine/templates.js";
import { resolvePromptWithTextRefs } from "../src/nodes/generation-runner.js";
import { imageGenNodeDefinition } from "../src/nodes/ImageGenNode.js";
import { colorWithAlpha } from "../src/nodes/MotionNode.js";
import {
  BUILTIN_MOTION_TEMPLATES,
  buildMotionMarkdownRecipe,
  DEFAULT_MOTION_TEMPLATE,
  evaluateMotionEasing,
  resolveMotionConfig,
} from "../src/nodes/motion-templates.js";
import { videoGenNodeDefinition } from "../src/nodes/VideoGenNode.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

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
  it("首帧按内容测量文本节点并保留分组尺寸", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const { container } = render(
      <KenFutCanvas store={store} registry={registry} />,
    );
    const text = container.querySelector<HTMLElement>(
      '.react-flow__node[data-id="text-1"]',
    );
    expect(text?.style.width).toBe("250px");
    expect(text?.style.height).toBe("");
    expect(
      container.querySelector('.react-flow__node[data-id="group-shot-1"]'),
    ).toHaveStyle({ width: "680px", height: "340px" });
  });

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

  it("renders empty quickbar and creates a focused node or delegates to onAddNode", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createEmptyCanvasDocument(),
    });
    const onAddNode = vi.fn();

    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} onAddNode={onAddNode} />
      </div>,
    );

    const quickbar = screen.getByTestId("kfc-empty-quickbar");
    expect(
      within(quickbar).getByRole("button", { name: "3D 预演" }),
    ).toBeInTheDocument();
    fireEvent.click(within(quickbar).getByRole("button", { name: "图像生成" }));
    expect(onAddNode).toHaveBeenCalledWith("image-gen");
    expect(store.getState().document.nodes).toHaveLength(0);

    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    fireEvent.click(
      within(screen.getByTestId("kfc-empty-quickbar")).getByRole("button", {
        name: "文本",
      }),
    );
    expect(store.getState().document.nodes).toHaveLength(1);
    const created = store.getState().document.nodes[0];
    expect(created?.type).toBe("text");
    expect(store.getState().focusedNodeId).toBe(created?.id);
    expect(screen.queryByTestId("kfc-empty-quickbar")).not.toBeInTheDocument();
  });

  it("supports NodeFloatingBar card colors, send to chat, duplicate, and delete", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const onSendToChat = vi.fn();

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          onSendToChat={onSendToChat}
        />
      </div>,
    );

    expect(
      screen.queryByRole("toolbar", { name: "选中节点快捷操作" }),
    ).not.toBeInTheDocument();

    act(() => {
      store.getState().setFocusedNode("text-1");
    });

    const bar = screen.getByRole("toolbar", { name: "选中节点快捷操作" });
    const textNodeEl = screen.getByTestId("kenfut-node-text-1");

    // 切换暖黄背景色并验证 DOM 与 store 同步，切回默认后移除 data-card-color
    fireEvent.click(within(bar).getByRole("button", { name: "背景色：暖黄" }));
    expect(
      store.getState().document.nodes.find((n) => n.id === "text-1")?.data
        .params?.cardColor,
    ).toBe("amber");
    expect(textNodeEl).toHaveAttribute("data-card-color", "amber");

    fireEvent.click(within(bar).getByRole("button", { name: "背景色：默认" }));
    expect(textNodeEl).not.toHaveAttribute("data-card-color");

    // 添加到对话回调
    fireEvent.click(within(bar).getByRole("button", { name: "添加到对话" }));
    expect(onSendToChat).toHaveBeenCalledTimes(1);
    expect(onSendToChat.mock.calls[0]?.[0]?.id).toBe("text-1");

    // 创建副本（+36, +36）并聚焦新节点
    const original = store
      .getState()
      .document.nodes.find((n) => n.id === "text-1");
    const countBefore = store.getState().document.nodes.length;
    fireEvent.click(within(bar).getByRole("button", { name: "创建副本" }));
    expect(store.getState().document.nodes).toHaveLength(countBefore + 1);
    const copyId = store.getState().focusedNodeId;
    expect(copyId).not.toBe("text-1");
    const copied = store.getState().document.nodes.find((n) => n.id === copyId);
    expect(copied?.position).toEqual({
      x: (original?.position.x ?? 0) + 36,
      y: (original?.position.y ?? 0) + 36,
    });

    // 删除当前聚焦副本
    fireEvent.click(within(bar).getByRole("button", { name: "删除" }));
    expect(store.getState().document.nodes.some((n) => n.id === copyId)).toBe(
      false,
    );
    expect(store.getState().focusedNodeId).toBeNull();
  });

  it("syncs prompt and text in NodeInspectorDock, toggles expand and minimizes", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });

    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    act(() => {
      store.getState().setFocusedNode("text-1");
    });

    const textDock = screen.getByTestId("kfc-inspector-dock");
    const textArea = within(textDock).getByLabelText("快捷文本内容");
    fireEvent.change(textArea, { target: { value: "黄昏海边长镜头" } });
    const textNode = store
      .getState()
      .document.nodes.find((n) => n.id === "text-1");
    expect(textNode?.data.params?.text).toBe("黄昏海边长镜头");
    expect(textNode?.data.outputs?.text?.text).toBe("黄昏海边长镜头");

    // 切换到 image-gen-1：显示上游引用数量并同步 prompt
    act(() => {
      store.getState().setFocusedNode("image-gen-1");
    });
    const genDock = screen.getByTestId("kfc-inspector-dock");
    expect(genDock).toHaveTextContent("引用 1");
    const promptInput = within(genDock).getByLabelText("快捷提示词");
    fireEvent.change(promptInput, { target: { value: "赛博朋克雨夜街景" } });
    expect(
      store.getState().document.nodes.find((n) => n.id === "image-gen-1")?.data
        .params?.prompt,
    ).toBe("赛博朋克雨夜街景");

    // 切换完整参数面板
    expect(
      screen.getByTestId("expanded-panel-image-gen-1"),
    ).toBeInTheDocument();
    fireEvent.click(within(genDock).getByRole("button", { name: "收起参数" }));
    expect(
      screen.queryByTestId("expanded-panel-image-gen-1"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(genDock).getByRole("button", { name: "展开完整参数" }),
    );
    expect(
      screen.getByTestId("expanded-panel-image-gen-1"),
    ).toBeInTheDocument();

    // 最小化并恢复
    fireEvent.click(
      within(genDock).getByRole("button", { name: "最小化提示词栏" }),
    );
    expect(
      screen.getByRole("button", { name: "编辑当前节点" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "编辑当前节点" }));
    expect(
      within(screen.getByTestId("kfc-inspector-dock")).getByLabelText(
        "快捷提示词",
      ),
    ).toBeInTheDocument();

    // 关闭悬浮栏
    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          showFloatingDock={false}
        />
      </div>,
    );
    expect(screen.queryByTestId("kfc-inspector-dock")).not.toBeInTheDocument();
  });

  it("opens CanvasContextMenu on pane right-click, creates nodes, arranges LR/TB, and closes on Escape", () => {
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

    const pane = container.querySelector(".react-flow__pane") as HTMLElement;
    expect(pane).not.toBeNull();

    fireEvent.contextMenu(pane, { clientX: 200, clientY: 160 });
    const menu = screen.getByRole("menu", { name: "画布快捷菜单" });
    expect(menu).toBeInTheDocument();

    // Esc 关闭
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("menu", { name: "画布快捷菜单" }),
    ).not.toBeInTheDocument();

    // 再次打开并新建文本节点
    const countBefore = store.getState().document.nodes.length;
    fireEvent.contextMenu(pane, { clientX: 200, clientY: 160 });
    fireEvent.click(
      within(screen.getByRole("menu", { name: "画布快捷菜单" })).getByRole(
        "menuitem",
        { name: "文本" },
      ),
    );
    expect(store.getState().document.nodes).toHaveLength(countBefore + 1);

    // 水平整理与垂直整理
    fireEvent.contextMenu(pane, { clientX: 200, clientY: 160 });
    fireEvent.click(
      within(screen.getByRole("menu", { name: "画布快捷菜单" })).getByRole(
        "menuitem",
        { name: "水平整理" },
      ),
    );
    const afterLR = store
      .getState()
      .document.nodes.map((n) => `${n.id}:${n.position.x},${n.position.y}`);

    fireEvent.contextMenu(pane, { clientX: 200, clientY: 160 });
    fireEvent.click(
      within(screen.getByRole("menu", { name: "画布快捷菜单" })).getByRole(
        "menuitem",
        { name: "垂直整理" },
      ),
    );
    const afterTB = store
      .getState()
      .document.nodes.map((n) => `${n.id}:${n.position.x},${n.position.y}`);
    expect(afterTB).not.toEqual(afterLR);
  });

  it("toggles data-edges-hidden from ViewBar edge visibility button", () => {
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

    const root = screen.getByTestId("kenfut-canvas-root");
    expect(root).toHaveAttribute("data-edges-hidden", "false");

    const hideBtn = screen.getByRole("button", { name: "隐藏连线" });
    expect(hideBtn).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(hideBtn);
    expect(root).toHaveAttribute("data-edges-hidden", "true");

    const showBtn = screen.getByRole("button", { name: "显示连线" });
    expect(showBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(showBtn);
    expect(root).toHaveAttribute("data-edges-hidden", "false");
  });

  it("blocks duplicate generation trigger from NodeInspectorDock while node is running or queued", () => {
    const registry = createDemoNodeRegistry();
    const generateSpy = vi.fn().mockResolvedValue(undefined);
    const existing = registry.getNodeType("image-gen");
    if (!existing) throw new Error("missing image-gen node type");
    registry.registerNodeType(
      {
        ...existing,
        tools: [
          {
            descriptor: {
              name: "generate",
              description: "生成测试图像",
              inputSchema: { type: "object", properties: {} },
            },
            execute: generateSpy,
          },
        ],
      },
      { override: true },
    );

    const doc = createDemoCanvasDocument();
    const genNode = doc.nodes.find((n) => n.id === "image-gen-1");
    if (!genNode) throw new Error("missing image-gen-1");
    genNode.data.status = "running";
    const store = createCanvasStore({ registry, initialDocument: doc });
    const adapterStub = {
      storage: {
        loadDocument: vi.fn(),
        saveDocument: vi.fn(),
      },
      assets: {
        uploadAsset: vi.fn(),
        resolveAssetUrl: vi.fn(),
      },
      models: {
        listModels: vi.fn().mockResolvedValue([]),
      },
      generation: {
        submitGeneration: vi.fn(),
        getGenerationStatus: vi.fn(),
      },
    };

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} adapter={adapterStub} />
      </div>,
    );

    act(() => {
      store.getState().setFocusedNode("image-gen-1");
    });

    const dock = screen.getByTestId("kfc-inspector-dock");
    const submitBtn = within(dock).getByRole("button", {
      name: "快捷触发生成",
    }) as HTMLButtonElement;
    const promptInput = within(dock).getByLabelText("快捷提示词");
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(submitBtn);
    fireEvent.keyDown(promptInput, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(promptInput, { key: "Enter", metaKey: true });
    expect(generateSpy).not.toHaveBeenCalled();

    // queued 状态同样禁用
    act(() => {
      store.getState().dispatch({
        type: "updateNode",
        nodeId: "image-gen-1",
        patch: { status: "queued" },
      });
    });
    expect(submitBtn.disabled).toBe(true);
    fireEvent.keyDown(promptInput, { key: "Enter", ctrlKey: true });
    expect(generateSpy).not.toHaveBeenCalled();

    // 恢复为 idle 后可正常触发
    act(() => {
      store.getState().dispatch({
        type: "updateNode",
        nodeId: "image-gen-1",
        patch: { status: "idle" },
      });
    });
    expect(submitBtn.disabled).toBe(false);
    fireEvent.keyDown(promptInput, { key: "Enter", ctrlKey: true });
    expect(generateSpy).toHaveBeenCalledTimes(1);
  });

  it("forwards computed flow position to onAddNode from pane context menu", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const onAddNode = vi.fn();

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} onAddNode={onAddNode} />
      </div>,
    );

    const pane = container.querySelector(".react-flow__pane") as HTMLElement;
    fireEvent.contextMenu(pane, { clientX: 240, clientY: 180 });
    fireEvent.click(
      within(screen.getByRole("menu", { name: "画布快捷菜单" })).getByRole(
        "menuitem",
        { name: "文本" },
      ),
    );

    expect(onAddNode).toHaveBeenCalledTimes(1);
    const [type, position] = onAddNode.mock.calls[0] ?? [];
    expect(type).toBe("text");
    expect(position).toEqual(
      expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
      }),
    );
  });

  it("instantiates short-drama-storyboard template from empty canvas in a single undo step", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createEmptyCanvasDocument(),
    });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const templateBar = screen.getByTestId("kfc-empty-templates");
    expect(within(templateBar).getByText("从模板开始")).toBeInTheDocument();
    fireEvent.click(
      within(templateBar).getByRole("button", { name: "短剧分镜工作流" }),
    );

    const doc = store.getState().document;
    expect(doc.nodes).toHaveLength(5);
    expect(doc.edges).toHaveLength(5);

    const keyframe = doc.nodes.find((n) => n.data.label === "分镜关键帧");
    expect(keyframe).toBeTruthy();
    const keyframePrompt = String(keyframe?.data.params?.prompt ?? "");
    expect(keyframePrompt).toContain("{{ref 1}}");
    expect(keyframePrompt).toContain("{{ref 2}}");

    const refEdges = doc.edges
      .filter((e) => e.target === keyframe?.id && e.targetHandle === "refs")
      .sort((a, b) => a.order - b.order);
    expect(refEdges).toHaveLength(2);
    expect(refEdges[0]?.order).toBe(0);
    expect(refEdges[1]?.order).toBe(1);

    // 整个模板实例化仅占用一次撤销步
    expect(store.getState().past).toHaveLength(1);
    act(() => {
      store.getState().undo();
    });
    expect(store.getState().document.nodes).toHaveLength(0);
    expect(store.getState().document.edges).toHaveLength(0);
  });

  it("instantiates a template at clicked position via pane context menu", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const beforeCount = store.getState().document.nodes.length;

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const pane = container.querySelector(".react-flow__pane") as HTMLElement;
    fireEvent.contextMenu(pane, { clientX: 300, clientY: 220 });
    const ctxMenu = screen.getByRole("menu", { name: "画布快捷菜单" });
    fireEvent.click(
      within(ctxMenu).getByRole("menuitem", { name: "使用模板" }),
    );
    fireEvent.click(
      within(ctxMenu).getByRole("menuitem", { name: "角色三视图设定" }),
    );

    const doc = store.getState().document;
    expect(doc.nodes).toHaveLength(beforeCount + 3);
    const briefNode = doc.nodes.find((n) => n.data.label === "角色外貌设定");
    const sheetNode = doc.nodes.find((n) => n.data.label === "四视图角色板");
    expect(briefNode).toBeTruthy();
    expect(sheetNode).toBeTruthy();
    const { viewport } = store.getState().document;
    const expectedX = (300 - viewport.x) / viewport.zoom;
    const expectedY = (220 - viewport.y) / viewport.zoom;
    expect(briefNode?.position.x).toBeCloseTo(expectedX, 4);
    expect(briefNode?.position.y).toBeCloseTo(expectedY, 4);
    expect((sheetNode?.position.x ?? 0) > (briefNode?.position.x ?? 0)).toBe(
      true,
    );
  });

  it("keeps nodes/edges references and skips node re-renders on viewport pan/zoom", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createDemoCanvasDocument(),
    });
    const initialNodesRef = store.getState().document.nodes;
    const initialEdgesRef = store.getState().document.edges;
    let probeRenderCount = 0;

    function RenderCountProbe() {
      probeRenderCount += 1;
      const inputs = useNodeInputs(store, "image-gen-1");
      return (
        <span data-testid="render-count-probe">{inputs.ordered.length}</span>
      );
    }

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
        <RenderCountProbe />
      </div>,
    );

    const rendersAfterMount = probeRenderCount;
    act(() => {
      store.getState().setViewport({ x: 120, y: 80, zoom: 1.25 });
      store.getState().setViewport({ x: -240, y: 160, zoom: 0.65 });
      store.getState().setViewport({ x: 40, y: -60, zoom: 0.9 });
    });

    expect(store.getState().document.nodes).toBe(initialNodesRef);
    expect(store.getState().document.edges).toBe(initialEdgesRef);
    expect(probeRenderCount).toBe(rendersAfterMount);
  });

  it("unmounts MiniMap when collapsed and mounts it only after opening", () => {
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

    expect(container.querySelector(".react-flow__minimap")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "打开小地图" }));
    expect(container.querySelector(".react-flow__minimap")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "关闭小地图" }));
    expect(container.querySelector(".react-flow__minimap")).toBeNull();
  });

  it("populates text outputs on all builtin templates and excludes unsupported audio-gen nodes", () => {
    for (const template of BUILTIN_CANVAS_TEMPLATES) {
      const { nodes } = template.buildGraph();
      for (const node of nodes) {
        if (
          node.type === "text" &&
          typeof node.data.params?.text === "string"
        ) {
          expect(node.data.outputs?.text).toEqual({
            id: `${node.id}:text`,
            kind: "text",
            text: node.data.params.text,
          });
        }
      }
      if (template.id === "commercial-visual") {
        expect(nodes.some((n) => n.type === "audio-gen")).toBe(false);
        expect(nodes.map((n) => n.data.label)).toEqual([
          "创意简报",
          "主视觉画面",
          "动态宣传镜头",
        ]);
      }
    }
  });

  it("expands text {{ref N}} placeholders and prepends upstream prompt without duplication", async () => {
    const refs = [
      {
        refIndex: 1,
        edgeId: "e-text",
        order: 0,
        sourceNodeId: "t1",
        sourceHandle: "text",
        targetHandle: "prompt",
        kind: "data" as const,
        output: { id: "t1:text", kind: "text" as const, text: "赛博雨夜天台" },
      },
      {
        refIndex: 2,
        edgeId: "e-img",
        order: 1,
        sourceNodeId: "i1",
        sourceHandle: "image",
        targetHandle: "refs",
        kind: "data" as const,
        output: {
          id: "i1:image",
          kind: "image" as const,
          url: "https://example.test/ref.png",
        },
      },
    ];

    expect(
      resolvePromptWithTextRefs(
        "{{ref 1}}，保持 {{ref 2}} 人物一致性",
        refs,
        "赛博雨夜天台",
      ),
    ).toBe("赛博雨夜天台，保持 {{ref 2}} 人物一致性");

    expect(
      resolvePromptWithTextRefs("冷色霓虹特写", refs, "赛博雨夜天台"),
    ).toBe("赛博雨夜天台\n冷色霓虹特写");

    const submittedPrompts: string[] = [];
    const registry = createDemoNodeRegistry();
    const doc = createDemoCanvasDocument();
    const store = createCanvasStore({ registry, initialDocument: doc });
    const adapterStub = {
      generation: {
        submitGeneration: async (input: { prompt: string }) => {
          submittedPrompts.push(input.prompt);
          return { jobId: `job-${submittedPrompts.length}` };
        },
        getGenerationStatus: async () => ({
          status: "succeeded" as const,
          outputs: {},
        }),
      },
    } as never;

    const textRef = refs[0];
    const imageRef = refs[1];
    if (!textRef || !imageRef) throw new Error("missing refs");
    const resolvedInputs = {
      nodeId: "gen-1",
      ordered: refs,
      byHandle: { prompt: [textRef], refs: [imageRef] },
      references: refs,
      explicitInputs: {},
    };
    const imgTool = imageGenNodeDefinition.tools?.find(
      (t) => t.descriptor.name === "generate",
    );
    const vidTool = videoGenNodeDefinition.tools?.find(
      (t) => t.descriptor.name === "generate",
    );
    const imageNode = doc.nodes.find((n) => n.id === "image-gen-1");
    if (!imageNode) throw new Error("missing image-gen-1");

    await imgTool?.execute({
      node: imageNode,
      args: { prompt: "{{ref 1}}，广角镜头参考 {{ref 2}}" },
      store,
      adapter: adapterStub,
      resolvedInputs,
    });
    await vidTool?.execute({
      node: imageNode,
      args: { prompt: "缓慢推进镜头" },
      store,
      adapter: adapterStub,
      resolvedInputs,
    });

    expect(submittedPrompts).toEqual([
      "赛博雨夜天台，广角镜头参考 {{ref 2}}",
      "赛博雨夜天台\n缓慢推进镜头",
    ]);
  });

  it("renders KenFutEdge ref badge, streaming class, and deletes edge from midpoint button", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "src-1",
        type: "text",
        position: { x: 0, y: 0 },
        size: { width: 240, height: 140 },
        data: { label: "源文本", status: "running" },
      },
      {
        id: "dst-1",
        type: "image-gen",
        position: { x: 360, y: 0 },
        size: { width: 240, height: 160 },
        data: { label: "目标生成", status: "idle" },
      },
    );
    doc.edges.push({
      id: "edge-1",
      source: "src-1",
      sourceHandle: "text",
      target: "dst-1",
      targetHandle: "refs",
      order: 1,
      kind: "data",
    });
    const store = createCanvasStore({ registry, initialDocument: doc });

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    await waitFor(() => {
      expect(container.querySelector(".react-flow__edge-path")).not.toBeNull();
    });

    const edgePath = container.querySelector(".react-flow__edge-path");
    expect(edgePath).toHaveClass("kfc-edge--streaming");
    expect(screen.getByText("#1")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除连线" }),
    ).not.toBeInTheDocument();

    const hitPath = container.querySelector(".kfc-edge__hit") as SVGElement;
    expect(hitPath).not.toBeNull();
    fireEvent.mouseEnter(hitPath);

    const deleteBtn = screen.getByRole("button", { name: "删除连线" });
    fireEvent.click(deleteBtn);
    expect(store.getState().document.edges).toHaveLength(0);
  });

  it("renumbers remaining ref badge from #2 to #1 after disconnecting the first reference edge", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "src-a",
        type: "image",
        position: { x: 0, y: 0 },
        size: { width: 220, height: 140 },
        data: { label: "参考图 A", status: "idle" },
      },
      {
        id: "src-b",
        type: "image",
        position: { x: 0, y: 200 },
        size: { width: 220, height: 140 },
        data: { label: "参考图 B", status: "idle" },
      },
      {
        id: "dst-ref",
        type: "image-gen",
        position: { x: 380, y: 100 },
        size: { width: 240, height: 160 },
        data: { label: "目标生成", status: "idle" },
      },
    );
    doc.edges.push(
      {
        id: "edge-first",
        source: "src-a",
        sourceHandle: "image",
        target: "dst-ref",
        targetHandle: "refs",
        order: 0,
        kind: "data",
      },
      {
        id: "edge-second",
        source: "src-b",
        sourceHandle: "image",
        target: "dst-ref",
        targetHandle: "refs",
        order: 1,
        kind: "data",
      },
    );
    const store = createCanvasStore({ registry, initialDocument: doc });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("kfc-edge-label-edge-first")).toHaveTextContent(
        "#1",
      );
      expect(
        screen.getByTestId("kfc-edge-label-edge-second"),
      ).toHaveTextContent("#2");
    });

    act(() => {
      store.getState().dispatch({
        type: "disconnectEdge",
        edgeId: "edge-first",
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("kfc-edge-label-edge-first"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId("kfc-edge-label-edge-second"),
      ).toHaveTextContent("#1");
    });
  });

  it("renders KenFutEdge label alongside #N ref badge and hover delete button", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "src-lbl",
        type: "text",
        position: { x: 0, y: 0 },
        size: { width: 220, height: 120 },
        data: { label: "源文本", status: "idle" },
      },
      {
        id: "dst-lbl",
        type: "image-gen",
        position: { x: 360, y: 0 },
        size: { width: 240, height: 160 },
        data: { label: "目标生成", status: "idle" },
      },
    );
    doc.edges.push({
      id: "edge-labeled",
      source: "src-lbl",
      sourceHandle: "text",
      target: "dst-lbl",
      targetHandle: "refs",
      order: 0,
      kind: "data",
      label: "主风格",
    });
    const store = createCanvasStore({ registry, initialDocument: doc });

    const { container } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("kfc-edge-label-edge-labeled"),
      ).toBeInTheDocument();
    });

    const overlay = screen.getByTestId("kfc-edge-label-edge-labeled");
    expect(within(overlay).getByText("#1")).toBeInTheDocument();
    expect(within(overlay).getByText("主风格")).toHaveClass("kfc-edge-label");
    expect(
      within(overlay).queryByRole("button", { name: "删除连线" }),
    ).not.toBeInTheDocument();

    const hitPath = container.querySelector(".kfc-edge__hit") as SVGElement;
    fireEvent.mouseEnter(hitPath);
    expect(
      within(overlay).getByRole("button", { name: "删除连线" }),
    ).toBeInTheDocument();
  });

  it("focuses canvas root on blank pane click so E toggles edges immediately", () => {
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

    const root = screen.getByTestId("kenfut-canvas-root");
    const pane = container.querySelector(".react-flow__pane") as HTMLElement;
    expect(root).toHaveAttribute("tabindex", "-1");
    expect(root).toHaveAttribute("data-edges-hidden", "false");

    fireEvent.click(pane);
    expect(document.activeElement).toBe(root);

    fireEvent.keyDown(document.activeElement ?? root, { key: "e" });
    expect(root).toHaveAttribute("data-edges-hidden", "true");
  });

  it("supports Cmd/Ctrl+D duplicate, E toggle edges, G group nodes, and ignores shortcuts inside textarea", () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "n-1",
        type: "text",
        position: { x: 40, y: 80 },
        size: { width: 240, height: 140 },
        selected: true,
        data: { label: "节点 A", params: { text: "镜头 A" } },
      },
      {
        id: "n-2",
        type: "text",
        position: { x: 340, y: 80 },
        size: { width: 240, height: 140 },
        selected: true,
        data: { label: "节点 B", params: { text: "镜头 B" } },
      },
    );
    const store = createCanvasStore({ registry, initialDocument: doc });

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    const root = screen.getByTestId("kenfut-canvas-root");

    // E 切换连线显隐
    expect(root).toHaveAttribute("data-edges-hidden", "false");
    fireEvent.keyDown(root, { key: "e" });
    expect(root).toHaveAttribute("data-edges-hidden", "true");
    fireEvent.keyDown(root, { key: "e" });
    expect(root).toHaveAttribute("data-edges-hidden", "false");

    // Ctrl+D 复制当前选中的 2 个节点（+36, +36）并选中新副本
    fireEvent.keyDown(root, { key: "d", ctrlKey: true });
    expect(store.getState().document.nodes).toHaveLength(4);
    const copiedNodes = store
      .getState()
      .document.nodes.filter((n) => n.id !== "n-1" && n.id !== "n-2");
    expect(copiedNodes).toHaveLength(2);
    expect(copiedNodes.map((n) => n.position)).toEqual([
      { x: 76, y: 116 },
      { x: 376, y: 116 },
    ]);

    // G 将当前选中的 ≥ 2 个非分组节点包裹为 group 分组框
    fireEvent.keyDown(root, { key: "g" });
    const groups = store
      .getState()
      .document.nodes.filter((n) => n.type === "group");
    expect(groups).toHaveLength(1);
    const groupId = groups[0]?.id;
    expect(
      copiedNodes.every(
        (copy) =>
          store.getState().document.nodes.find((n) => n.id === copy.id)
            ?.parentId === groupId,
      ),
    ).toBe(true);

    // 聚焦文本节点展开 textarea 后按 E / F 不应误触发快捷键
    act(() => {
      store.getState().setFocusedNode("n-1");
    });
    const textarea = within(screen.getByTestId("expanded-panel-n-1")).getByRole(
      "textbox",
    );
    fireEvent.keyDown(textarea, { key: "e" });
    fireEvent.keyDown(textarea, { key: "f" });
    expect(root).toHaveAttribute("data-edges-hidden", "false");
  });

  it("resolves unified node display kind and exposes data-node-display-kind on NodeShell", () => {
    expect(
      resolveNodeDisplayKind({
        type: "text",
        data: {},
      }),
    ).toBe("empty");
    expect(
      resolveNodeDisplayKind({
        type: "image-gen",
        data: { status: "running" },
      }),
    ).toBe("running");
    expect(
      resolveNodeDisplayKind({
        type: "image-gen",
        data: { status: "queued" },
      }),
    ).toBe("running");
    expect(
      resolveNodeDisplayKind({
        type: "image-gen",
        data: { status: "failed", error: "网络异常" },
      }),
    ).toBe("failed");
    expect(
      resolveNodeDisplayKind({
        type: "text",
        data: { outputs: { text: { id: "t1", kind: "text", text: "你好" } } },
      }),
    ).toBe("ready-text");
    expect(
      resolveNodeDisplayKind({
        type: "image",
        data: {
          outputs: {
            image: {
              id: "i1",
              kind: "image",
              url: "https://example.test/a.png",
            },
          },
        },
      }),
    ).toBe("ready-image");
    expect(
      resolveNodeDisplayKind({
        type: "video",
        data: {
          outputs: {
            video: {
              id: "v1",
              kind: "video",
              url: "https://example.test/a.mp4",
            },
          },
        },
      }),
    ).toBe("ready-video");

    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push({
      id: "run-1",
      type: "image-gen",
      position: { x: 0, y: 0 },
      data: { label: "生成中", status: "running" },
    });
    const store = createCanvasStore({ registry, initialDocument: doc });
    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );
    expect(screen.getByTestId("kenfut-node-run-1")).toHaveAttribute(
      "data-node-display-kind",
      "running",
    );
  });

  it("computes deterministic FNV-1a document fingerprint ignoring viewport and selected", () => {
    expect(fnv1a32("kenfut")).toMatch(/^[0-9a-f]{8}$/);
    expect(fnv1a32("kenfut")).toBe(fnv1a32("kenfut"));
    expect(fnv1a32("kenfut")).not.toBe(fnv1a32("kenfut!"));
    // UTF-16 高低字节完整混入，避免中英文混排字节边界碰撞。
    expect(fnv1a32("中A")).not.toBe(fnv1a32("-䅎"));

    const baseDoc = createDemoCanvasDocument();
    const fpBase = computeDocumentFingerprint(baseDoc);
    expect(fpBase).toMatch(/^[0-9a-f]{8}$/);
    expect(computeDocumentFingerprint(baseDoc)).toBe(fpBase);

    // 仅改 viewport 与 selected 时指纹不变
    const viewAndSelectDoc = {
      ...baseDoc,
      viewport: { x: 420, y: -180, zoom: 1.75 },
      nodes: baseDoc.nodes.map((node, idx) => ({
        ...node,
        selected: idx === 0,
      })),
    };
    expect(computeDocumentFingerprint(viewAndSelectDoc)).toBe(fpBase);

    const firstNode = baseDoc.nodes[0];
    const firstEdge = baseDoc.edges[0];
    if (!firstNode || !firstEdge) throw new Error("demo doc missing fixtures");
    expect(computeNodeHash({ ...firstNode, selected: true })).toBe(
      computeNodeHash({ ...firstNode, selected: false }),
    );
    expect(computeEdgeHash(firstEdge)).toBe(computeEdgeHash({ ...firstEdge }));

    // 改节点坐标、文本、连线时指纹立刻变化
    const movedDoc = {
      ...baseDoc,
      nodes: baseDoc.nodes.map((node) =>
        node.id === firstNode.id
          ? {
              ...node,
              position: { x: node.position.x + 1, y: node.position.y },
            }
          : node,
      ),
    };
    expect(computeDocumentFingerprint(movedDoc)).not.toBe(fpBase);

    const textEditedDoc = {
      ...baseDoc,
      nodes: baseDoc.nodes.map((node) =>
        node.id === "text-1"
          ? {
              ...node,
              data: {
                ...node.data,
                params: { ...(node.data.params ?? {}), text: "修改后的文案" },
              },
            }
          : node,
      ),
    };
    expect(computeDocumentFingerprint(textEditedDoc)).not.toBe(fpBase);

    const edgeEditedDoc = {
      ...baseDoc,
      edges: baseDoc.edges.map((edge) =>
        edge.id === firstEdge.id ? { ...edge, order: edge.order + 1 } : edge,
      ),
    };
    expect(computeDocumentFingerprint(edgeEditedDoc)).not.toBe(fpBase);
  });

  it("polishes prompt in NodeInspectorDock via adapter.aiText, hides button when unavailable, and surfaces errors", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push({
      id: "gen-polish-1",
      type: "image-gen",
      position: { x: 40, y: 40 },
      size: { width: 290, height: 240 },
      data: {
        label: "海报生成",
        status: "idle",
        params: { prompt: "雨夜街道上的 {{ref 1}}" },
      },
    });
    const store = createCanvasStore({ registry, initialDocument: doc });
    const completeSpy = vi
      .fn()
      .mockResolvedValueOnce({
        text: "广角低机位雨夜霓虹街道，湿地倒影光影，主角 {{ref 1}} 居中构图",
      })
      .mockRejectedValueOnce(new Error("模型限流"));
    const adapterWithAi = {
      storage: { loadDocument: vi.fn(), saveDocument: vi.fn() },
      assets: { uploadAsset: vi.fn(), resolveAssetUrl: vi.fn() },
      models: { listModels: vi.fn().mockResolvedValue([]) },
      generation: { submitGeneration: vi.fn(), getGenerationStatus: vi.fn() },
      aiText: { complete: completeSpy },
    };

    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          adapter={adapterWithAi}
        />
      </div>,
    );

    act(() => {
      store.getState().setFocusedNode("gen-polish-1");
    });

    const enhanceBtn = screen.getByTestId(
      "inspector-enhance-prompt",
    ) as HTMLButtonElement;
    expect(enhanceBtn).toHaveAttribute("aria-label", "润色提示词");
    expect(enhanceBtn.disabled).toBe(false);

    fireEvent.click(enhanceBtn);
    await waitFor(() => {
      expect(completeSpy).toHaveBeenCalledTimes(1);
      expect(completeSpy.mock.calls[0]?.[0]).toEqual({
        systemPrompt: expect.stringContaining("{{ref N}}"),
        prompt: "雨夜街道上的 {{ref 1}}",
      });
      expect(
        store.getState().document.nodes.find((n) => n.id === "gen-polish-1")
          ?.data.params?.prompt,
      ).toBe("广角低机位雨夜霓虹街道，湿地倒影光影，主角 {{ref 1}} 居中构图");
    });

    // 第二次失败应通过画布 notice 提示，不吞异常
    fireEvent.click(screen.getByTestId("inspector-enhance-prompt"));
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("模型限流");
    });

    // running 状态禁用润色按钮
    act(() => {
      store.getState().dispatch({
        type: "updateNode",
        nodeId: "gen-polish-1",
        patch: { status: "running" },
      });
    });
    expect(
      (screen.getByTestId("inspector-enhance-prompt") as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // 无 aiText 能力时不渲染润色按钮
    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );
    expect(
      screen.queryByTestId("inspector-enhance-prompt"),
    ).not.toBeInTheDocument();
  });

  it("ignores late aiText polish response when user edited prompt while waiting", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push({
      id: "gen-polish-race",
      type: "image-gen",
      position: { x: 40, y: 40 },
      size: { width: 290, height: 240 },
      data: {
        label: "竞态润色测试",
        status: "idle",
        params: { prompt: "原始草稿" },
      },
    });
    const store = createCanvasStore({ registry, initialDocument: doc });
    let resolvePolish: ((value: { text: string }) => void) | undefined;
    const completeSpy = vi.fn(
      () =>
        new Promise<{ text: string }>((resolve) => {
          resolvePolish = resolve;
        }),
    );

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          adapter={{
            storage: { loadDocument: vi.fn(), saveDocument: vi.fn() },
            assets: { uploadAsset: vi.fn(), resolveAssetUrl: vi.fn() },
            models: { listModels: vi.fn().mockResolvedValue([]) },
            generation: {
              submitGeneration: vi.fn(),
              getGenerationStatus: vi.fn(),
            },
            aiText: { complete: completeSpy },
          }}
        />
      </div>,
    );

    act(() => {
      store.getState().setFocusedNode("gen-polish-race");
    });

    fireEvent.click(screen.getByTestId("inspector-enhance-prompt"));
    await waitFor(() => {
      expect(completeSpy).toHaveBeenCalledTimes(1);
    });

    // 用户在等待期间手动修改了提示词
    fireEvent.change(screen.getByLabelText("快捷提示词"), {
      target: { value: "用户最新编辑" },
    });

    await act(async () => {
      resolvePolish?.({ text: "迟到的润色结果" });
      await Promise.resolve();
    });

    expect(
      store.getState().document.nodes.find((n) => n.id === "gen-polish-race")
        ?.data.params?.prompt,
    ).toBe("用户最新编辑");
  });

  it("renders MotionNode stage, switches all 6 templates, scrubs timeline, exports Motion.md, and runs node tools", async () => {
    // 验证纯函数缓动边界与确定性
    expect(evaluateMotionEasing(0, "linear")).toBe(0);
    expect(evaluateMotionEasing(0.5, "linear")).toBe(0.5);
    expect(evaluateMotionEasing(1, "linear")).toBe(1);
    expect(evaluateMotionEasing(0, "ease-out")).toBe(0);
    expect(evaluateMotionEasing(1, "ease-out")).toBe(1);
    expect(evaluateMotionEasing(0.5, "ease-out")).toBeGreaterThan(0.5);
    expect(evaluateMotionEasing(0, "spring")).toBe(0);
    expect(evaluateMotionEasing(1, "spring")).toBe(1);
    expect(evaluateMotionEasing(-0.2, "linear")).toBe(0);
    expect(evaluateMotionEasing(1.5, "linear")).toBe(1);

    const recipePreview = buildMotionMarkdownRecipe(
      resolveMotionConfig({ templateId: "metric-card", metricValue: "+340%" }),
      "季度指标",
    );
    expect(recipePreview).toContain("# Motion Recipe: 季度指标");
    expect(recipePreview).toContain("metric-card");
    expect(recipePreview).toContain("+340%");
    expect(recipePreview).toContain("## 时间轴节拍");

    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument();
    doc.nodes.push(
      {
        id: "copy-1",
        type: "text",
        position: { x: 0, y: 0 },
        data: {
          label: "上游文案",
          outputs: {
            text: {
              id: "copy-1-text",
              kind: "text",
              text: "光影新品发布\n三秒极速出片",
            },
          },
        },
      },
      {
        id: "ref-img-1",
        type: "image",
        position: { x: 0, y: 200 },
        data: {
          label: "视觉参考",
          outputs: {
            image: {
              id: "ref-img-1-out",
              kind: "image",
              url: "https://example.test/hero.png",
            },
          },
        },
      },
      {
        id: "motion-1",
        type: "motion",
        position: { x: 360, y: 40 },
        size: { width: 320, height: 290 },
        data: {
          label: "开场动效",
          status: "idle",
          expanded: true,
          params: { ...DEFAULT_MOTION_TEMPLATE.defaults },
        },
      },
    );
    doc.edges.push(
      {
        id: "e-text-motion",
        source: "copy-1",
        sourceHandle: "text",
        target: "motion-1",
        targetHandle: "text",
        order: 0,
        dataType: "text",
        kind: "data",
      },
      {
        id: "e-img-motion",
        source: "ref-img-1",
        sourceHandle: "image",
        target: "motion-1",
        targetHandle: "refs",
        order: 0,
        dataType: "image",
        kind: "data",
      },
    );

    const store = createCanvasStore({ registry, initialDocument: doc });
    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );

    // 上游文案与视觉参考图自动联动到实时舞台
    const stage = screen.getByTestId("motion-stage-motion-1");
    expect(stage).toHaveTextContent("光影新品发布");
    expect(stage.querySelector("img")).toHaveAttribute(
      "src",
      "https://example.test/hero.png",
    );
    expect(screen.getByTestId("kenfut-node-motion-1")).toHaveAttribute(
      "data-node-display-kind",
      "ready-video",
    );

    // 依次切换全部 6 套动效模板
    const templateSelect = screen.getByLabelText(
      "动效模板",
    ) as HTMLSelectElement;
    expect(BUILTIN_MOTION_TEMPLATES).toHaveLength(6);
    for (const tpl of BUILTIN_MOTION_TEMPLATES) {
      fireEvent.change(templateSelect, { target: { value: tpl.id } });
      expect(stage).toHaveAttribute("data-template", tpl.id);
    }

    // 拖动时间轴进度更新读数
    const timeline = screen.getByTestId(
      "motion-timeline-motion-1",
    ) as HTMLInputElement;
    fireEvent.change(timeline, { target: { value: "1.2" } });
    expect(screen.getByTestId("motion-time-motion-1")).toHaveTextContent(
      "1.2s / 4.0s",
    );

    // 导出 Motion.md 写入 outputs.text 并创建连接的 Markdown 节点
    fireEvent.click(screen.getByTestId("motion-export-md-motion-1"));
    const motionAfterExport = store
      .getState()
      .document.nodes.find((n) => n.id === "motion-1");
    expect(motionAfterExport?.data.outputs?.text?.text).toContain(
      "# Motion Recipe: 开场动效",
    );
    expect(motionAfterExport?.data.outputs?.text?.text).toContain(
      "lower-third",
    );
    const derivedMarkdownNode = store
      .getState()
      .document.nodes.find((n) => n.id.startsWith("text-motion-"));
    expect(derivedMarkdownNode?.type).toBe("text");
    expect(derivedMarkdownNode?.data.params?.textType).toBe("markdown");
    expect(
      store
        .getState()
        .document.edges.some(
          (e) =>
            e.source === "motion-1" &&
            e.sourceHandle === "text" &&
            e.target === derivedMarkdownNode?.id,
        ),
    ).toBe(true);

    // 验证 nodeTools set_motion 与 export_motion_recipe
    const setMotionTool = registry.getNodeToolHandler("motion", "set_motion");
    const exportRecipeTool = registry.getNodeToolHandler(
      "motion",
      "export_motion_recipe",
    );
    if (!setMotionTool || !exportRecipeTool) {
      throw new Error("missing motion node tools");
    }
    const targetNode = store
      .getState()
      .document.nodes.find((n) => n.id === "motion-1");
    if (!targetNode) throw new Error("missing motion-1 node");
    const setResult = await setMotionTool.execute({
      node: targetNode,
      args: {
        templateId: "cinematic-intro",
        title: "Agent 更新片头",
        durationSec: 7,
        accentColor: "#ff5500",
      },
      store,
      resolvedInputs: {
        nodeId: "motion-1",
        ordered: [],
        byHandle: {},
        references: [],
        explicitInputs: {},
      },
    });
    expect(setResult.config).toMatchObject({
      templateId: "cinematic-intro",
      title: "Agent 更新片头",
      durationSec: 7,
      accentColor: "#ff5500",
    });
    const updatedNode = store
      .getState()
      .document.nodes.find((n) => n.id === "motion-1");
    if (!updatedNode) throw new Error("missing updated motion-1 node");
    const exportResult = await exportRecipeTool.execute({
      node: updatedNode,
      args: {},
      store,
      resolvedInputs: {
        nodeId: "motion-1",
        ordered: [],
        byHandle: {},
        references: [],
        explicitInputs: {},
      },
    });
    // 上游文案已连接至 motion-1，export_motion_recipe 应优先使用上游文案而不是回退本地 params
    expect(String(exportResult.recipe)).toContain("光影新品发布");
    expect(String(exportResult.recipe)).toContain("三秒极速出片");

    // 校验 3/6/8 位 hex 颜色规范化工具
    expect(colorWithAlpha("#f80", 0.25)).toBe("rgba(255, 136, 0, 0.25)");
    expect(colorWithAlpha("#ff5500", 0.4)).toBe("rgba(255, 85, 0, 0.4)");
    expect(colorWithAlpha("#ff550080", 0.5)).toBe("rgba(255, 85, 0, 0.251)");
    expect(colorWithAlpha("invalid", 0.3)).toBe("rgba(245, 158, 11, 0.3)");
  });

  it("preserves concurrent outputs.text when MotionNode snapshot upload resolves", async () => {
    const registry = createDemoNodeRegistry();
    const doc = createEmptyCanvasDocument({ id: "canvas-motion-race" });
    doc.nodes.push({
      id: "motion-race",
      type: "motion",
      position: { x: 80, y: 80 },
      size: { width: 320, height: 290 },
      data: {
        label: "并发动效",
        status: "idle",
        expanded: true,
        params: { ...DEFAULT_MOTION_TEMPLATE.defaults },
      },
    });

    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    const originalToDataUrl = HTMLCanvasElement.prototype.toDataURL;
    const stubCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      globalAlpha: 1,
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => stubCtx,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,ZmFrZQ==",
    );

    let resolveUpload: ((v: { url: string; assetId: string }) => void) | null =
      null;
    const uploadAsset = vi.fn(
      () =>
        new Promise<{ url: string; assetId: string }>((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const store = createCanvasStore({ registry, initialDocument: doc });
    try {
      render(
        <div style={{ width: 960, height: 640 }}>
          <KenFutCanvas
            store={store}
            registry={registry}
            adapter={{ assets: { uploadAsset } }}
          />
        </div>,
      );

      fireEvent.click(screen.getByTestId("motion-capture-frame-motion-race"));
      await waitFor(() => expect(uploadAsset).toHaveBeenCalledTimes(1));

      // 在上传未完成期间并发写入 outputs.text
      act(() => {
        store.getState().dispatch({
          type: "setNodeOutput",
          nodeId: "motion-race",
          status: "succeeded",
          outputs: {
            text: {
              id: "concurrent-md",
              kind: "text",
              text: "# Concurrent Motion Recipe",
              mimeType: "text/markdown",
            },
          },
        });
      });

      await act(async () => {
        resolveUpload?.({
          url: "https://example.test/snap.png",
          assetId: "asset-snap-1",
        });
      });

      const finalOutputs = store
        .getState()
        .document.nodes.find((n) => n.id === "motion-race")?.data.outputs;
      expect(finalOutputs?.image?.url).toBe("https://example.test/snap.png");
      expect(finalOutputs?.text?.text).toBe("# Concurrent Motion Recipe");
    } finally {
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toDataURL = originalToDataUrl;
    }
  });

  it("instantiates motion-product-launch builtin template with connected motion stage", () => {
    const registry = createDemoNodeRegistry();
    const store = createCanvasStore({
      registry,
      initialDocument: createEmptyCanvasDocument(),
    });
    const result = instantiateCanvasTemplate(store, "motion-product-launch");
    expect(result.template.name).toBe("动效产品宣传片");
    expect(result.nodes.map((n) => n.type)).toEqual([
      "text",
      "image-gen",
      "motion",
      "video-gen",
    ]);
    expect(result.edges).toHaveLength(4);
    const motionNode = result.nodes.find((n) => n.type === "motion");
    const videoNode = result.nodes.find((n) => n.type === "video-gen");
    expect(
      result.edges.some(
        (e) =>
          e.source === motionNode?.id &&
          e.sourceHandle === "image" &&
          e.target === videoNode?.id &&
          e.targetHandle === "refs",
      ),
    ).toBe(true);
  });
});
