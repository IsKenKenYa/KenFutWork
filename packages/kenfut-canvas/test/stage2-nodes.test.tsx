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

      // 单次 undo 必须同时还原连线顺序与提示词编号；单次 redo 同步重演。
      expect(store.getState().undo()).toBe(true);
      expect(
        store.getState().document.edges.find((e) => e.id === edgeB.id)?.order,
      ).toBe(1);
      expect(store.getState().document.nodes[2]?.data.params?.prompt).toBe(
        "结合 {{ref 1}} 与 {{ref 2}} 并保留 {{ref 1}}",
      );

      expect(store.getState().redo()).toBe(true);
      expect(
        store.getState().document.edges.find((e) => e.id === edgeB.id)?.order,
      ).toBe(0);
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
    expect(sourceNode?.data.outputs?.annotated?.url).toBeTruthy();
    expect(sourceNode?.data.outputs?.image?.url).toBeTruthy();
    expect(sourceNode?.data.annotatedUrl).toBeTruthy();
    expect((sourceNode?.data.maskStrokes as unknown[])?.length).toBe(1);
    expect((sourceNode?.data.arrowAnnotations as unknown[])?.length).toBe(1);
    expect((sourceNode?.data.textAnnotations as unknown[])?.length).toBe(1);

    // 验证原图 / 标注图预览切换按钮工作正常。
    fireEvent.click(
      await screen.findByTestId("image-preview-mode-img-src-annotated"),
    );
    const annotatedImg = screen.getByAltText("标注图") as HTMLImageElement;
    expect(annotatedImg.src).toBeTruthy();
    fireEvent.click(screen.getByTestId("image-preview-mode-img-src-image"));
    expect(screen.getByAltText("底图")).toBeInTheDocument();

    // 验证纯蒙版导出函数按原图自然尺寸缩放导出且绝不合成底图。
    const exportedMask = exportMaskPngDataUrl({
      width: 512,
      height: 384,
      strokes: [
        {
          id: "s1",
          mode: "brush",
          points: [256, 192, 512, 384],
          strokeWidth: 16,
        },
      ],
      bgImage: {
        naturalWidth: 1024,
        naturalHeight: 768,
      } as HTMLImageElement,
    });
    expect(exportedMask.startsWith("data:image/")).toBe(true);
    expect(exportedMask).not.toContain("bgImage");
    expect(decodeURIComponent(exportedMask)).toContain('width="1024"');
    expect(decodeURIComponent(exportedMask)).toContain('height="768"');
    expect(decodeURIComponent(exportedMask)).toContain("M512 384 L1024 768");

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

  it("validates required driver parameters, excludes mask from references, and supports enqueueOnly", async () => {
    const registry = registerBuiltinNodes();
    const baseAdapter = createDemoHostAdapter({
      models: [
        {
          id: "driver:drv-1:custom-img",
          name: "自定义驱动模型",
          provider: "media-driver",
          modalities: ["image"],
          source: "driver",
          mediaDriverId: "drv-1",
          paramsSchema: {
            type: "object",
            properties: {
              style: { type: "string", title: "画面风格" },
              steps: { type: "number", title: "步数", default: 20 },
            },
            required: ["style"],
          },
        },
      ],
    });

    const submittedInputs: Array<{
      maskUrl?: string;
      mediaDriverId?: string;
      driverParameters?: Record<string, unknown>;
      references?: Array<{ url?: string }>;
    }> = [];
    const subscribers = new Map<
      string,
      (status: {
        jobId: string;
        status: "succeeded";
        outputs: Record<string, { id: string; kind: "image"; url: string }>;
      }) => void
    >();

    const adapter = {
      ...baseAdapter,
      generation: {
        async submitGeneration(
          input: Parameters<typeof baseAdapter.generation.submitGeneration>[0],
        ) {
          submittedInputs.push({
            ...(input.maskUrl ? { maskUrl: input.maskUrl } : {}),
            ...(input.mediaDriverId
              ? { mediaDriverId: input.mediaDriverId }
              : {}),
            ...(input.driverParameters
              ? { driverParameters: input.driverParameters }
              : {}),
            ...(input.references ? { references: input.references } : {}),
          });
          return { jobId: "drv-job-1" };
        },
        async getGenerationStatus() {
          return new Promise<never>(() => {});
        },
        subscribeGeneration(
          jobId: string,
          cb: (status: {
            jobId: string;
            status: "succeeded";
            outputs: Record<string, { id: string; kind: "image"; url: string }>;
          }) => void,
        ) {
          subscribers.set(jobId, cb);
          return () => {
            subscribers.delete(jobId);
          };
        },
      },
    };

    const doc = createEmptyCanvasDocument({ id: "driver-test" });
    doc.nodes.push(
      {
        id: "img-ref",
        type: "image",
        position: { x: 40, y: 40 },
        data: {
          label: "参考图",
          outputs: {
            image: {
              id: "r1",
              kind: "image",
              url: "https://assets.example.test/ref.png",
            },
            mask: {
              id: "m1",
              kind: "image",
              url: "https://assets.example.test/mask.png",
            },
          },
        },
      },
      {
        id: "gen-drv",
        type: "image-gen",
        position: { x: 360, y: 40 },
        data: {
          label: "驱动生图",
          expanded: true,
          params: {
            modelId: "driver:drv-1:custom-img",
            prompt: "赛博城市",
          },
        },
      },
    );
    doc.edges.push(
      {
        id: "edge-ref",
        source: "img-ref",
        sourceHandle: "image",
        target: "gen-drv",
        targetHandle: "refs",
        order: 0,
        dataType: "image",
        kind: "data",
      },
      {
        id: "edge-mask",
        source: "img-ref",
        sourceHandle: "mask",
        target: "gen-drv",
        targetHandle: "mask",
        order: 1,
        dataType: "image",
        kind: "data",
      },
    );

    const store = createCanvasStore({ registry, initialDocument: doc });
    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas store={store} registry={registry} adapter={adapter} />
      </div>,
    );

    expect(
      await screen.findByTestId("driver-params-missing-hint"),
    ).toBeInTheDocument();
    const generateBtn = screen.getByRole("button", { name: /生成图像/i });
    expect(generateBtn).toBeDisabled();

    const styleInput = screen.getByLabelText(/画面风格/i);
    fireEvent.change(styleInput, { target: { value: "水墨" } });
    expect(generateBtn).not.toBeDisabled();

    // 通过 nodeTool 验证 enqueueOnly 立即返回 running + jobId，且蒙版不混入 references。
    const dispatcher = new NodeActionDispatcher(store, registry, adapter);
    const enqueued = await dispatcher.dispatchTool({
      nodeId: "gen-drv",
      toolName: "generate",
      args: {
        enqueueOnly: true,
        mediaDriverId: "drv-1",
        driverParameters: { style: "水墨", steps: 20 },
      },
    });
    expect(enqueued.ok).toBe(true);
    if (enqueued.ok) {
      expect(enqueued.result.jobId).toBe("drv-job-1");
      expect(enqueued.result.status).toBe("running");
    }
    expect(submittedInputs[0]?.maskUrl).toBe(
      "https://assets.example.test/mask.png",
    );
    expect(submittedInputs[0]?.references).toHaveLength(1);
    expect(submittedInputs[0]?.references?.[0]?.url).toBe(
      "https://assets.example.test/ref.png",
    );
    expect(submittedInputs[0]?.mediaDriverId).toBe("drv-1");
    expect(submittedInputs[0]?.driverParameters).toEqual({
      style: "水墨",
      steps: 20,
    });

    // 模拟后台订阅推送完成事件，节点应自动写入产物。
    subscribers.get("drv-job-1")?.({
      jobId: "drv-job-1",
      status: "succeeded",
      outputs: {
        image: {
          id: "out-1",
          kind: "image",
          url: "https://assets.example.test/out.png",
        },
      },
    });
    const finalGenNode = store
      .getState()
      .document.nodes.find((n) => n.id === "gen-drv");
    expect(finalGenNode?.data.status).toBe("succeeded");
    expect(finalGenNode?.data.outputs?.image?.url).toBe(
      "https://assets.example.test/out.png",
    );
  });

  it("hides FrameAnalysisNode visual button without aiText and re-extracts scenes when video changes", async () => {
    const registry = registerBuiltinNodes();
    const adapterWithoutAi = createDemoHostAdapter();
    delete adapterWithoutAi.aiText;

    const doc = createEmptyCanvasDocument({ id: "fa-gate" });
    doc.nodes.push(
      {
        id: "vid-src",
        type: "video",
        position: { x: 40, y: 40 },
        data: {
          outputs: {
            video: { id: "v1", kind: "video", url: "demo://video-v2.mp4" },
          },
        },
      },
      {
        id: "fa-node",
        type: "frame-analysis",
        position: { x: 360, y: 40 },
        data: {
          expanded: true,
          scenes: [
            {
              startSec: 0,
              endSec: 2,
              keyframeUrl: "demo://old-v1-frame.png",
            },
          ],
          params: {
            sourceUrl: "demo://video-v1.mp4",
            scenesSourceUrl: "demo://video-v1.mp4",
          },
        },
      },
    );
    doc.edges.push({
      id: "edge-vid-fa",
      source: "vid-src",
      sourceHandle: "video",
      target: "fa-node",
      targetHandle: "video",
      order: 0,
      dataType: "video",
      kind: "data",
    });

    const store = createCanvasStore({ registry, initialDocument: doc });
    render(
      <div style={{ width: 960, height: 640 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          adapter={adapterWithoutAi}
        />
      </div>,
    );

    expect(
      await screen.findByRole("button", { name: /提取关键帧/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /画面分析/i })).toBeNull();
    // 上游视频已切换到 video-v2，旧 video-v1 的关键帧条必须失效隐藏。
    expect(screen.queryByTestId("frame-analysis-scenes-fa-node")).toBeNull();

    const dispatcherNoAi = new NodeActionDispatcher(
      store,
      registry,
      adapterWithoutAi,
    );
    const failedAnalyze = await dispatcherNoAi.dispatchTool({
      nodeId: "fa-node",
      toolName: "analyze_video",
      args: {},
    });
    expect(failedAnalyze.ok).toBe(false);

    const adapterWithAi = createDemoHostAdapter();
    expect(adapterWithAi.mediaProcess).toBeDefined();
    if (!adapterWithAi.mediaProcess) return;
    const detectSpy = vi.spyOn(adapterWithAi.mediaProcess, "detectScenes");
    const dispatcherWithAi = new NodeActionDispatcher(
      store,
      registry,
      adapterWithAi,
    );
    const reextractedAnalyze = await dispatcherWithAi.dispatchTool({
      nodeId: "fa-node",
      toolName: "analyze_video",
      args: {},
    });
    expect(reextractedAnalyze.ok).toBe(true);
    expect(detectSpy).toHaveBeenCalledWith({
      sourceUrl: "demo://video-v2.mp4",
    });
    const updatedFa = store
      .getState()
      .document.nodes.find((n) => n.id === "fa-node");
    expect(updatedFa?.data.params?.scenesSourceUrl).toBe("demo://video-v2.mp4");
  });
});
