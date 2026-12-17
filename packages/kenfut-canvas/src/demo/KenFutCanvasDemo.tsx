import { Redo2, Sparkles, Undo2, Wand2, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { createDemoHostAdapter } from "../adapter/demo-adapter.js";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { KenFutCanvas } from "../engine/KenFutCanvas.js";
import { computeDagreLayout, findOpenPosition } from "../engine/layout.js";
import { type CanvasStoreApi, createCanvasStore } from "../engine/store.js";
import { registerBuiltinNodes } from "../registry/builtin.js";
import { NodeActionDispatcher } from "../registry/dispatcher.js";
import { createNodeRegistry } from "../registry/node-registry.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasDocument } from "../schema/index.js";

export function createDemoNodeRegistry(): NodeRegistry {
  return registerBuiltinNodes(createNodeRegistry());
}

export function createDemoCanvasDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    id: "demo-canvas",
    title: "KenFutCanvas 演示画布",
    viewport: { x: 30, y: 30, zoom: 0.85 },
    nodes: [
      {
        id: "group-shot-1",
        type: "group",
        position: { x: 40, y: 40 },
        size: { width: 680, height: 340 },
        data: { label: "第一场 雨夜霓虹巷" },
      },
      {
        id: "text-1",
        type: "text",
        parentId: "group-shot-1",
        extent: "parent",
        position: { x: 28, y: 68 },
        size: { width: 250, height: 170 },
        data: {
          label: "分镜脚本",
          status: "succeeded",
          params: { text: "雨夜霓虹巷 广角镜头 低机位推进" },
          outputs: {
            text: {
              id: "text-1-out",
              kind: "text",
              text: "雨夜霓虹巷 广角镜头 低机位推进",
            },
          },
        },
      },
      {
        id: "image-gen-1",
        type: "image-gen",
        parentId: "group-shot-1",
        extent: "parent",
        position: { x: 340, y: 68 },
        size: { width: 290, height: 230 },
        data: {
          label: "概念关键帧",
          status: "idle",
          params: { modelId: "demo-image-studio", aspectRatio: "16:9" },
        },
      },
      {
        id: "video-gen-1",
        type: "video-gen",
        position: { x: 780, y: 80 },
        size: { width: 290, height: 230 },
        data: {
          label: "镜头动态生成",
          status: "idle",
          params: { durationSec: 5 },
        },
      },
      {
        id: "annotation-1",
        type: "annotation",
        position: { x: 780, y: 350 },
        size: { width: 230, height: 150 },
        data: {
          label: "导演批注",
          params: { tag: "分镜", note: "保留地面水渍反光" },
        },
      },
    ],
    edges: [
      {
        id: "edge-text-image",
        source: "text-1",
        sourceHandle: "text",
        target: "image-gen-1",
        targetHandle: "prompt",
        order: 0,
        dataType: "text",
        kind: "data",
      },
      {
        id: "edge-image-video",
        source: "image-gen-1",
        sourceHandle: "image",
        target: "video-gen-1",
        targetHandle: "firstFrame",
        order: 0,
        dataType: "image",
        kind: "data",
      },
    ],
  };
}

export interface KenFutCanvasDemoProps {
  adapter?: KenFutCanvasHostAdapter;
  initialDocument?: CanvasDocument;
}

export function KenFutCanvasDemo(props: KenFutCanvasDemoProps) {
  const registry = useMemo(() => createDemoNodeRegistry(), []);
  const adapter = useMemo(
    () => props.adapter ?? createDemoHostAdapter(),
    [props.adapter],
  );
  const store = useMemo<CanvasStoreApi>(
    () =>
      createCanvasStore({
        registry,
        initialDocument: props.initialDocument ?? createDemoCanvasDocument(),
      }),
    [registry, props.initialDocument],
  );

  const canUndo = useStore(store, (state) => state.past.length > 0);
  const canRedo = useStore(store, (state) => state.future.length > 0);
  const nodeCount = useStore(store, (state) => state.document.nodes.length);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [running, setRunning] = useState(false);

  const handleAddNode = (nodeType: string, label: string) => {
    const doc = store.getState().document;
    const def = registry.getNodeType(nodeType);
    const size = def?.defaultSize ?? { width: 270, height: 220 };
    const position = findOpenPosition(doc, size);
    const nextIndex = doc.nodes.length + 1;
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: `${nodeType}-${nextIndex}`,
        type: nodeType,
        position,
        size,
        data: {
          label: `${label} ${nextIndex}`,
          status: "idle",
        },
      },
    });
  };

  const handleArrange = () => {
    const doc = store.getState().document;
    const positions = computeDagreLayout(doc, { direction: "LR" });
    if (positions.length > 0) {
      store.getState().dispatch({ type: "arrangeNodes", positions });
    }
  };

  const handleRunDemoImage = async () => {
    const doc = store.getState().document;
    const target = doc.nodes.find((node) => node.type === "image-gen");
    if (!target) return;
    setRunning(true);
    try {
      const dispatcher = new NodeActionDispatcher(store, registry, adapter);
      await dispatcher.dispatchTool({
        nodeId: target.id,
        toolName: "generate",
      });
    } finally {
      setRunning(false);
    }
  };

  const handleGroupSelected = () => {
    if (selectedIds.length === 0) return;
    store.getState().dispatch({
      type: "groupNodes",
      groupId: `group-${Date.now().toString(36)}`,
      nodeIds: selectedIds,
      label: "新分组",
    });
  };

  return (
    <div
      data-testid="kenfut-canvas-demo"
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        minHeight: "560px",
        background: "var(--kfc-bg, #0f1117)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          flexWrap: "wrap",
          padding: "10px 14px",
          borderBottom: "1px solid var(--kfc-border, #2c3347)",
          background: "var(--kfc-surface, #181b24)",
          color: "var(--kfc-text, #f1f5f9)",
          fontSize: "13px",
        }}
      >
        <strong style={{ marginRight: "8px" }}>KenFutCanvas</strong>
        <button
          type="button"
          onClick={() => store.getState().undo()}
          disabled={!canUndo}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Undo2 size={14} /> 撤销
        </button>
        <button
          type="button"
          onClick={() => store.getState().redo()}
          disabled={!canRedo}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Redo2 size={14} /> 重做
        </button>
        <button
          type="button"
          onClick={() => handleAddNode("image-gen", "图像生成")}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Sparkles size={14} /> 新增生图
        </button>
        <button
          type="button"
          onClick={() => handleAddNode("audio-gen", "音频生成")}
        >
          新增音频
        </button>
        <button
          type="button"
          onClick={handleArrange}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Workflow size={14} /> 自动排布
        </button>
        <button
          type="button"
          onClick={handleGroupSelected}
          disabled={selectedIds.length === 0}
        >
          成组 {selectedIds.length}
        </button>
        <button
          type="button"
          onClick={() => void handleRunDemoImage()}
          disabled={running}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Wand2 size={14} /> {running ? "生成中" : "运行演示"}
        </button>
        <span style={{ marginLeft: "auto", opacity: 0.7 }}>
          节点 {nodeCount}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          adapter={adapter}
          onSelectionChange={(sel) => setSelectedIds(sel.nodeIds)}
        />
      </div>
    </div>
  );
}
