import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createDemoHostAdapter } from "../src/adapter/demo-adapter.js";
import {
  exportMaskPngDataUrl,
  ImageMaskEditor,
} from "../src/components/ImageMaskEditor.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";
import { registerBuiltinNodes } from "../src/registry/builtin.js";
import { NodeActionDispatcher } from "../src/registry/dispatcher.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

describe("Stage 2 dual-state nodes, @ mentions, Konva mask & nodeTools", () => {
  it("registers all 9 builtin node types and executes their nodeTools", async () => {
    const registry = registerBuiltinNodes();
    const types = registry.listNodeTypes().map((def) => def.type);
    expect(types).toEqual([
      "group",
      "text",
      "image",
      "video",
      "audio",
      "image-gen",
      "video-gen",
      "audio-gen",
      "annotation",
    ]);

    const adapter = createDemoHostAdapter();
    const store = createCanvasStore({ registry });
    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: "g1",
          type: "group",
          position: { x: 0, y: 0 },
          data: { label: "初始组" },
        },
      },
      {
        type: "addNode",
        node: {
          id: "t1",
          type: "text",
          position: { x: 20, y: 60 },
          data: { params: { text: "海边日落" } },
        },
      },
      {
        type: "addNode",
        node: {
          id: "img1",
          type: "image",
          position: { x: 300, y: 60 },
          data: {
            outputs: {
              image: { id: "o1", kind: "image", url: "demo://img1.png" },
            },
          },
        },
      },
      {
        type: "addNode",
        node: {
          id: "vid1",
          type: "video",
          position: { x: 300, y: 320 },
          data: {
            outputs: {
              video: { id: "v1", kind: "video", url: "demo://vid1.mp4" },
            },
          },
        },
      },
      {
        type: "addNode",
        node: {
          id: "aud1",
          type: "audio",
          position: { x: 600, y: 60 },
          data: {},
        },
      },
      {
        type: "addNode",
        node: {
          id: "ag1",
          type: "audio-gen",
          position: { x: 600, y: 320 },
          data: {},
        },
      },
      {
        type: "addNode",
        node: {
          id: "ann1",
          type: "annotation",
          position: { x: 900, y: 60 },
          data: {},
        },
      },
    ]);

    const dispatcher = new NodeActionDispatcher(store, registry, adapter);

    const renameRes = await dispatcher.dispatchTool({
      nodeId: "g1",
      toolName: "rename_group",
      args: { label: "第一幕" },
    });
    expect(renameRes.ok).toBe(true);

    const enhanceRes = await dispatcher.dispatchTool({
      nodeId: "t1",
      toolName: "enhance_text",
      args: { mode: "expand" },
    });
    expect(enhanceRes.ok).toBe(true);

    const deriveRes = await dispatcher.dispatchTool({
      nodeId: "img1",
      toolName: "derive_image_gen",
      args: { prompt: "加一点金色云霞" },
    });
    expect(deriveRes.ok).toBe(true);

    const extractRes = await dispatcher.dispatchTool({
      nodeId: "vid1",
      toolName: "extract_frame",
      args: { mode: "first" },
    });
    expect(extractRes.ok).toBe(true);

    const trimRes = await dispatcher.dispatchTool({
      nodeId: "aud1",
      toolName: "set_trim_range",
      args: { startSec: 2, endSec: 8 },
    });
    expect(trimRes.ok).toBe(true);

    const audioGenRes = await dispatcher.dispatchTool({
      nodeId: "ag1",
      toolName: "generate",
      args: { prompt: "海浪拍岸旁白", voice: "旁白男声" },
    });
    expect(audioGenRes.ok).toBe(true);

    const noteRes = await dispatcher.dispatchTool({
      nodeId: "ann1",
      toolName: "set_note",
      args: { note: "前景加人物剪影", tag: "修改" },
    });
    expect(noteRes.ok).toBe(true);
    await dispatcher.dispatchTool({
      nodeId: "ann1",
      toolName: "toggle_resolved",
      args: { resolved: true },
    });

    const ann = store.getState().document.nodes.find((n) => n.id === "ann1");
    expect(ann?.data.params?.resolved).toBe(true);
    expect(ann?.data.outputs?.note?.text).toBe("前景加人物剪影");
  });

  it("toggles dual-state node cards and supports @ mention auto-edge + ref reordering", async () => {
    const registry = registerBuiltinNodes();
    const adapter = createDemoHostAdapter();
    const doc = createEmptyCanvasDocument({ id: "mention-test" });
    doc.nodes.push(
      {
        id: "img-ref-a",
        type: "image",
        position: { x: 40, y: 40 },
        data: {
          label: "参考图甲",
          outputs: {
            image: { id: "a", kind: "image", url: "demo://a.png" },
          },
        },
      },
      {
        id: "img-ref-b",
        type: "image",
        position: { x: 40, y: 280 },
        data: {
          label: "参考图乙",
          outputs: {
            image: { id: "b", kind: "image", url: "demo://b.png" },
          },
        },
      },
      {
        id: "gen-1",
        type: "image-gen",
        position: { x: 380, y: 120 },
        data: {
          label: "合成生图",
          params: { prompt: "" },
        },
      },
    );

    const store = createCanvasStore({ registry, initialDocument: doc });

    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas store={store} registry={registry} adapter={adapter} />
      </div>,
    );

    // 初始收起态：不挂载完整参数面板。
    const toggleBtn = await screen.findByTestId("toggle-expand-gen-1");
    expect(
      screen.queryByTestId("expanded-panel-gen-1"),
    ).not.toBeInTheDocument();

    // 点击展开面板。
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId("expanded-panel-gen-1")).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText("输入提示词或 @ 引用节点");
    fireEvent.change(textarea, { target: { value: "融合 @" } });

    const popover = screen.getByTestId("mention-popover-gen-1");
    expect(popover).toBeInTheDocument();

    // 选中未连线的参考图甲，自动连线并插入 {{ref 1}}。
    fireEvent.click(await screen.findByRole("button", { name: /参考图甲/i }));
    expect(store.getState().document.edges).toHaveLength(1);
    expect(store.getState().document.nodes[2]?.data.params?.prompt).toContain(
      "{{ref 1}}",
    );

    // 再输入 @ 选中参考图乙，自动连线并插入 {{ref 2}}。
    fireEvent.change(textarea, { target: { value: "融合 {{ref 1}} 与 @" } });
    fireEvent.click(await screen.findByRole("button", { name: /参考图乙/i }));
    expect(store.getState().document.edges).toHaveLength(2);
    expect(store.getState().document.nodes[2]?.data.params?.prompt).toContain(
      "{{ref 2}}",
    );

    // 点击第二条引用的前移按钮，调整上游顺序。
    const edgeB = store.getState().document.edges[1];
    expect(edgeB).toBeDefined();
    if (edgeB) {
      fireEvent.click(screen.getByLabelText(`前移 ${edgeB.id}`));
      const updatedEdgeB = store
        .getState()
        .document.edges.find((e) => e.id === edgeB.id);
      expect(updatedEdgeB?.order).toBe(0);
    }

    // 再次点击收起，卸载展开区。
    fireEvent.click(screen.getByTestId("toggle-expand-gen-1"));
    expect(
      screen.queryByTestId("expanded-panel-gen-1"),
    ).not.toBeInTheDocument();
  });

  it("opens Konva ImageMaskEditor, creates callouts/masks, exports data URL, and derives downstream node", async () => {
    const registry = registerBuiltinNodes();
    const adapter = createDemoHostAdapter();
    const doc = createEmptyCanvasDocument({ id: "mask-test" });
    doc.nodes.push({
      id: "img-src",
      type: "image",
      position: { x: 80, y: 80 },
      data: {
        label: "底图",
        expanded: true,
        outputs: {
          image: {
            id: "img-src-o1",
            kind: "image",
            url: "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22/%3E",
          },
        },
      },
    });

    const store = createCanvasStore({ registry, initialDocument: doc });
    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas store={store} registry={registry} adapter={adapter} />
      </div>,
    );

    fireEvent.click(await screen.findByTestId("open-mask-img-src"));

    const modal = await screen.findByTestId("image-mask-editor-modal");
    expect(modal).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /编号标注/i }));
    fireEvent.click(screen.getByRole("button", { name: /添加标注/i }));
    expect(screen.getByLabelText("标注说明 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /派生重绘/i }));

    await waitFor(() => {
      expect(store.getState().document.nodes).toHaveLength(2);
    });
    const derived = store
      .getState()
      .document.nodes.find((n) => n.type === "image-gen");
    expect(derived).toBeDefined();
    expect(store.getState().document.edges.length).toBeGreaterThanOrEqual(1);
    const sourceNode = store
      .getState()
      .document.nodes.find((n) => n.id === "img-src");
    expect(sourceNode?.data.outputs?.mask?.url).toBeTruthy();

    // 验证纯矢量/画布蒙版导出函数返回合法 data URL。
    const exported = exportMaskPngDataUrl({
      width: 200,
      height: 200,
      strokes: [
        { id: "s1", mode: "brush", points: [10, 10, 60, 60], strokeWidth: 16 },
      ],
    });
    expect(exported.startsWith("data:image/")).toBe(true);
  });

  it("calls ImageMaskEditor onSave with crop rectangle in crop mode", async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <ImageMaskEditor
        open
        initialMode="crop"
        onClose={onClose}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /应用蒙版/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0]?.[0]?.crop).toEqual({
      x: 0,
      y: 0,
      width: 512,
      height: 384,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gates VideoNode media-process actions on adapter.mediaProcess availability", async () => {
    const registry = registerBuiltinNodes();
    const adapterWithMedia = createDemoHostAdapter();
    const adapterWithoutMedia = createDemoHostAdapter();
    delete adapterWithoutMedia.mediaProcess;

    const doc = createEmptyCanvasDocument({ id: "video-gate" });
    doc.nodes.push({
      id: "vid-1",
      type: "video",
      position: { x: 80, y: 80 },
      data: {
        label: "素材视频",
        expanded: true,
        outputs: {
          video: { id: "v1", kind: "video", url: "demo://clip.mp4" },
        },
      },
    });

    const storeWithout = createCanvasStore({
      registry,
      initialDocument: structuredClone(doc),
    });
    const { unmount } = render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas
          store={storeWithout}
          registry={registry}
          adapter={adapterWithoutMedia}
        />
      </div>,
    );
    // 先确认展开面板里的常规按钮已可见（节点已测量完成），再断言条件按钮不出现。
    expect(
      await screen.findByRole("button", { name: /首帧/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /拉片分析/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /分离音轨/i })).toBeNull();
    unmount();

    const storeWith = createCanvasStore({
      registry,
      initialDocument: structuredClone(doc),
    });
    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas
          store={storeWith}
          registry={registry}
          adapter={adapterWithMedia}
        />
      </div>,
    );
    expect(
      await screen.findByRole("button", { name: /拉片分析/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /分离音轨/i }),
    ).toBeInTheDocument();
  });
});
