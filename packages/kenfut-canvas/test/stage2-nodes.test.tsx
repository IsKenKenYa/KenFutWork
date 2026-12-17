import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createDemoHostAdapter } from "../src/adapter/demo-adapter.js";
import {
  exportAnnotatedPngDataUrl,
  exportMaskPngDataUrl,
  ImageMaskEditor,
} from "../src/components/ImageMaskEditor.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";
import { registerBuiltinNodes } from "../src/registry/builtin.js";
import { NodeActionDispatcher } from "../src/registry/dispatcher.js";
import { createEmptyCanvasDocument } from "../src/schema/index.js";

describe("Stage 2 dual-state nodes, @ mentions, Konva mask & nodeTools", () => {
  it("registers all 10 builtin node types and executes their nodeTools", async () => {
    const registry = registerBuiltinNodes();
    const types = registry.listNodeTypes().map((def) => def.type);
    expect(types).toEqual([
      "group",
      "text",
      "image",
      "video",
      "frame-analysis",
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
          id: "fa1",
          type: "frame-analysis",
          position: { x: 300, y: 560 },
          data: {
            params: { sourceUrl: "demo://vid1.mp4" },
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

    const keyframeRes = await dispatcher.dispatchTool({
      nodeId: "fa1",
      toolName: "extract_keyframes",
      args: {},
    });
    expect(keyframeRes.ok).toBe(true);

    const analyzeRes = await dispatcher.dispatchTool({
      nodeId: "fa1",
      toolName: "analyze_video",
      args: {},
    });
    expect(analyzeRes.ok).toBe(true);
    const faNode = store.getState().document.nodes.find((n) => n.id === "fa1");
    expect(faNode?.data.outputs?.analysis?.text).toContain("2 images");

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

    // 写入包含重复引用的提示词，验证重排时原子同步替换。
    fireEvent.change(textarea, {
      target: { value: "结合 {{ref 1}} 与 {{ref 2}} 并保留 {{ref 1}}" },
    });

    // 点击第二条引用的前移按钮，调整上游顺序并同步提示词中的 {{ref N}}。
    const edgeB = store.getState().document.edges[1];
    expect(edgeB).toBeDefined();
    if (edgeB) {
      fireEvent.click(screen.getByLabelText(`前移 ${edgeB.id}`));
      const updatedEdgeB = store
        .getState()
        .document.edges.find((e) => e.id === edgeB.id);
      expect(updatedEdgeB?.order).toBe(0);
      expect(store.getState().document.nodes[2]?.data.params?.prompt).toBe(
        "结合 {{ref 2}} 与 {{ref 1}} 并保留 {{ref 2}}",
      );
    }

    // 再次点击收起，卸载展开区。
    fireEvent.click(screen.getByTestId("toggle-expand-gen-1"));
    expect(
      screen.queryByTestId("expanded-panel-gen-1"),
    ).not.toBeInTheDocument();
  });

  it("loads library assets from adapter in MentionPromptInput and supports multi-output switching in ImageGenNode", async () => {
    const registry = registerBuiltinNodes();
    const adapter = createDemoHostAdapter({
      libraryAssets: [
        {
          assetId: "lib-1",
          url: "https://assets.example.test/hero.png",
          mimeType: "image/png",
          name: "主角设定图",
          kind: "image",
        },
      ],
    });
    const doc = createEmptyCanvasDocument({ id: "multi-out-test" });
    doc.nodes.push({
      id: "gen-multi",
      type: "image-gen",
      position: { x: 80, y: 80 },
      data: {
        label: "多图生成",
        expanded: true,
        params: { prompt: "" },
        outputs: {
          image: {
            id: "img-0",
            kind: "image",
            url: "https://assets.example.test/out-0.png",
            label: "结果一",
          },
          image_1: {
            id: "img-1",
            kind: "image",
            url: "https://assets.example.test/out-1.png",
            label: "结果二",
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

    const switch1 = await screen.findByTestId(
      "image-gen-output-switch-gen-multi-1",
    );
    fireEvent.click(switch1);
    const previewImg = screen.getByAltText("结果二") as HTMLImageElement;
    expect(previewImg.src).toBe("https://assets.example.test/out-1.png");

    const textarea = screen.getByPlaceholderText("输入提示词或 @ 引用节点");
    fireEvent.change(textarea, { target: { value: "@" } });
    const libBtn = await screen.findByRole("button", { name: /主角设定图/i });
    fireEvent.click(libBtn);
    expect(store.getState().document.nodes[0]?.data.params?.prompt).toContain(
      "https://assets.example.test/hero.png",
    );
  });

  it("opens ImageMaskEditor without crop mode, supports arrow/text annotations, persists strokes/callouts, and isolates maskLayer export", async () => {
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
        maskStrokes: [
          {
            id: "persisted-stroke-1",
            mode: "brush",
            points: [10, 10, 40, 40],
            strokeWidth: 12,
          },
        ],
        annotations: [
          {
            index: 1,
            x: 32,
            y: 48,
            width: 96,
            height: 64,
            note: "已有标注",
          },
        ],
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
    expect(screen.queryByRole("button", { name: /裁切/i })).toBeNull();
    // 确认重新打开后保留了历史持久化标注与笔画。
    const existingInput = screen.getByLabelText(
      "标注说明 1",
    ) as HTMLInputElement;
    expect(existingInput.value).toBe("已有标注");

    fireEvent.click(screen.getByRole("button", { name: /编号标注/i }));
    fireEvent.click(screen.getByRole("button", { name: /添加标注/i }));
    expect(screen.getByLabelText("标注说明 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /箭头/i }));
    fireEvent.click(screen.getByRole("button", { name: /添加标注/i }));
    fireEvent.click(screen.getByRole("button", { name: /文字/i }));
    fireEvent.click(screen.getByRole("button", { name: /添加标注/i }));
    expect(screen.getByLabelText("文字标注 1")).toBeInTheDocument();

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
    expect(sourceNode?.data.annotatedUrl).toBeTruthy();
    expect((sourceNode?.data.maskStrokes as unknown[])?.length).toBe(1);
    expect((sourceNode?.data.arrowAnnotations as unknown[])?.length).toBe(1);
    expect((sourceNode?.data.textAnnotations as unknown[])?.length).toBe(1);

    // 验证纯蒙版导出函数仅输出笔画且绝不合成底图。
    const exportedMask = exportMaskPngDataUrl({
      width: 200,
      height: 200,
      strokes: [
        { id: "s1", mode: "brush", points: [10, 10, 60, 60], strokeWidth: 16 },
      ],
    });
    expect(exportedMask.startsWith("data:image/")).toBe(true);
    expect(exportedMask).not.toContain("bgImage");

    const exportedAnnotated = exportAnnotatedPngDataUrl({
      width: 200,
      height: 200,
      imageUrl: "demo://bg.png",
      callouts: [{ index: 1, x: 10, y: 10, width: 40, height: 30, note: "n1" }],
      arrows: [{ id: "a1", x1: 10, y1: 10, x2: 50, y2: 50 }],
      textLabels: [{ id: "t1", x: 20, y: 80, text: "说明" }],
    });
    expect(exportedAnnotated.startsWith("data:image/")).toBe(true);
  });

  it("calls ImageMaskEditor onSave with annotatedDataUrl and without crop", async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <ImageMaskEditor
        open
        initialMode="annotate"
        initialArrows={[{ id: "a1", x1: 12, y1: 12, x2: 48, y2: 48 }]}
        initialTextLabels={[{ id: "t1", x: 20, y: 60, text: "文字标注" }]}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /应用蒙版/i }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    const payload = onSave.mock.calls[0]?.[0];
    expect(payload?.mode).toBe("annotate");
    expect(payload?.annotatedDataUrl).toMatch(/^data:image\//);
    expect(payload?.arrows).toHaveLength(1);
    expect(payload?.textLabels).toHaveLength(1);
    expect(payload?.crop).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("gates all VideoNode media-process actions including frame capture and derives frame-analysis", async () => {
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
    // 先确认常规步进按钮已渲染，再断言全部抽帧、拉片分析与分离音轨按钮均已隐藏。
    expect(
      await screen.findByRole("button", { name: /上一帧/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /首帧/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /尾帧/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /当前帧/i })).toBeNull();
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
      await screen.findByRole("button", { name: /首帧/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /尾帧/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /当前帧/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /拉片分析/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /分离音轨/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /拉片分析/i }));
    const sceneStrip = await screen.findByTestId("video-scenes-vid-1");
    expect(sceneStrip).toBeInTheDocument();
    expect(screen.getByText("0.0s-4.0s")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /派生拉片节点/i }));
    await waitFor(() => {
      expect(
        storeWith
          .getState()
          .document.nodes.some((n) => n.type === "frame-analysis"),
      ).toBe(true);
    });
  });
});
