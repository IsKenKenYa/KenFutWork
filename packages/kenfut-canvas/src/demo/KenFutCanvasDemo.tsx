import { Redo2, Sparkles, Undo2, Wand2, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { createDemoHostAdapter } from "../adapter/demo-adapter.js";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { KenFutCanvas } from "../engine/KenFutCanvas.js";
import { computeDagreLayout, findOpenPosition } from "../engine/layout.js";
import { type CanvasStoreApi, createCanvasStore } from "../engine/store.js";
import { NodeActionDispatcher } from "../registry/dispatcher.js";
import { createNodeRegistry } from "../registry/node-registry.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasDocument } from "../schema/index.js";

export function createDemoNodeRegistry(): NodeRegistry {
  const registry = createNodeRegistry();

  registry.registerNodeType({
    type: "prompt",
    label: "Prompt",
    category: "input",
    inputs: [],
    outputs: [{ id: "text", label: "Prompt", dataType: "text" }],
    defaultSize: { width: 250, height: 150 },
    tools: [
      {
        descriptor: {
          nodeType: "prompt",
          name: "set_prompt",
          description:
            "Update the prompt text and publish it to downstream nodes.",
          parameters: {
            type: "object",
            properties: {
              prompt: { type: "string" },
            },
            required: ["prompt"],
          },
          mutatesOutputs: true,
        },
        async execute({ node, args, store }) {
          const promptText = String(args.prompt ?? "");
          store.getState().dispatchBatch([
            {
              type: "updateNode",
              nodeId: node.id,
              patch: { params: { prompt: promptText } },
            },
            {
              type: "setNodeOutput",
              nodeId: node.id,
              status: "succeeded",
              outputs: {
                text: {
                  id: `${node.id}-out`,
                  kind: "text",
                  text: promptText,
                  createdAt: new Date().toISOString(),
                },
              },
            },
          ]);
          return { prompt: promptText };
        },
      },
    ],
  });

  registry.registerNodeType({
    type: "imageGen",
    label: "Image Generator",
    category: "generate",
    inputs: [
      { id: "prompt", label: "Prompt", dataType: "text", multiple: false },
      { id: "refs", label: "References", dataType: "image", multiple: true },
    ],
    outputs: [{ id: "image", label: "Image", dataType: "image" }],
    defaultSize: { width: 270, height: 220 },
    tools: [
      {
        descriptor: {
          nodeType: "imageGen",
          name: "generate",
          description:
            "Generate an image from upstream prompt and reference edges.",
          parameters: {
            type: "object",
            properties: {
              prompt: { type: "string" },
              modelId: { type: "string" },
            },
          },
          mutatesOutputs: true,
        },
        async execute({ node, args, store, adapter, resolvedInputs }) {
          const upstreamPrompt =
            resolvedInputs.byHandle.prompt?.[0]?.output?.text;
          const prompt =
            typeof args.prompt === "string"
              ? args.prompt
              : (upstreamPrompt ??
                (typeof node.data.params?.prompt === "string"
                  ? node.data.params.prompt
                  : "Cinema concept art"));
          const modelId =
            typeof args.modelId === "string"
              ? args.modelId
              : "demo-image-studio";
          if (!adapter) {
            throw new Error("Host adapter is required to generate.");
          }
          const { jobId } = await adapter.generation.submitGeneration({
            canvasId: store.getState().document.id ?? "demo",
            nodeId: node.id,
            modality: "image",
            modelId,
            prompt,
            references: resolvedInputs.references.map((ref) => ({
              kind: ref.output?.kind ?? "any",
              order: ref.order,
              ...(ref.output?.url ? { url: ref.output.url } : {}),
              ...(ref.output?.text ? { text: ref.output.text } : {}),
            })),
          });
          const status = await adapter.generation.getGenerationStatus(jobId);
          const outputs = status.outputs ?? {};
          store.getState().dispatch({
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs,
            appendHistory: {
              id: jobId,
              createdAt: new Date().toISOString(),
              prompt,
              outputs,
            },
          });
          return { jobId, outputs };
        },
      },
    ],
  });

  registry.registerNodeType({
    type: "videoGen",
    label: "Video Generator",
    category: "generate",
    inputs: [
      { id: "prompt", label: "Prompt", dataType: "text", multiple: false },
      { id: "frame", label: "Start Frame", dataType: "image", multiple: true },
    ],
    outputs: [{ id: "video", label: "Video", dataType: "video" }],
    defaultSize: { width: 270, height: 190 },
  });

  registry.registerNodeType({
    type: "audioGen",
    label: "Audio Synth",
    category: "generate",
    inputs: [
      { id: "prompt", label: "Script", dataType: "text", multiple: false },
    ],
    outputs: [{ id: "audio", label: "Audio", dataType: "audio" }],
    defaultSize: { width: 250, height: 160 },
  });

  registry.registerNodeType({
    type: "preview",
    label: "Universal Preview",
    category: "utility",
    inputs: [{ id: "input", label: "Input", dataType: "any", multiple: true }],
    outputs: [],
    defaultSize: { width: 240, height: 160 },
  });

  return registry;
}

export function createDemoCanvasDocument(): CanvasDocument {
  return {
    schemaVersion: 1,
    id: "demo-canvas",
    title: "KenFutCanvas Standalone Demo",
    viewport: { x: 40, y: 40, zoom: 0.9 },
    nodes: [
      {
        id: "group-shot-1",
        type: "group",
        position: { x: 40, y: 40 },
        size: { width: 640, height: 320 },
        data: { label: "Shot 01 - Opening Scene" },
      },
      {
        id: "prompt-1",
        type: "prompt",
        parentId: "group-shot-1",
        extent: "parent",
        position: { x: 28, y: 68 },
        size: { width: 240, height: 150 },
        data: {
          label: "Scene Prompt",
          status: "succeeded",
          params: { prompt: "Rainy neon alley in wide anamorphic shot" },
          outputs: {
            text: {
              id: "prompt-1-out",
              kind: "text",
              text: "Rainy neon alley in wide anamorphic shot",
            },
          },
        },
      },
      {
        id: "image-1",
        type: "imageGen",
        parentId: "group-shot-1",
        extent: "parent",
        position: { x: 336, y: 68 },
        size: { width: 260, height: 210 },
        data: {
          label: "Keyframe Concept",
          status: "idle",
          params: { modelId: "demo-image-studio" },
        },
      },
      {
        id: "video-1",
        type: "videoGen",
        position: { x: 740, y: 110 },
        size: { width: 260, height: 190 },
        data: {
          label: "Shot Motion",
          status: "idle",
        },
      },
    ],
    edges: [
      {
        id: "edge-prompt-image",
        source: "prompt-1",
        sourceHandle: "text",
        target: "image-1",
        targetHandle: "prompt",
        order: 0,
        dataType: "text",
        kind: "data",
      },
      {
        id: "edge-image-video",
        source: "image-1",
        sourceHandle: "image",
        target: "video-1",
        targetHandle: "frame",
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

  const handleAddImageNode = () => {
    const doc = store.getState().document;
    const position = findOpenPosition(doc, { width: 270, height: 220 });
    const nextIndex = doc.nodes.length + 1;
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: `image-${nextIndex}`,
        type: "imageGen",
        position,
        size: { width: 270, height: 220 },
        data: {
          label: `Image Node ${nextIndex}`,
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
    const target = doc.nodes.find((node) => node.type === "imageGen");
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
      label: "New Group",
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
          padding: "10px 14px",
          borderBottom: "1px solid var(--kfc-border, #2c3347)",
          background: "var(--kfc-surface, #181b24)",
          color: "var(--kfc-text, #f1f5f9)",
          fontSize: "13px",
        }}
      >
        <strong style={{ marginRight: "8px" }}>KenFutCanvas Demo</strong>
        <button
          type="button"
          onClick={() => store.getState().undo()}
          disabled={!canUndo}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Undo2 size={14} /> Undo
        </button>
        <button
          type="button"
          onClick={() => store.getState().redo()}
          disabled={!canRedo}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Redo2 size={14} /> Redo
        </button>
        <button
          type="button"
          onClick={handleAddImageNode}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Sparkles size={14} /> Add Image Node
        </button>
        <button
          type="button"
          onClick={handleArrange}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Workflow size={14} /> Auto Arrange
        </button>
        <button
          type="button"
          onClick={handleGroupSelected}
          disabled={selectedIds.length === 0}
        >
          Group Selected ({selectedIds.length})
        </button>
        <button
          type="button"
          onClick={() => void handleRunDemoImage()}
          disabled={running}
          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
        >
          <Wand2 size={14} /> {running ? "Generating..." : "Run Demo Gen"}
        </button>
        <span style={{ marginLeft: "auto", opacity: 0.7 }}>
          Nodes: {nodeCount}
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
