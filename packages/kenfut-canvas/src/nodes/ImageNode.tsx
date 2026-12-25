import type { NodeProps } from "@xyflow/react";
import {
  Brush,
  Film,
  Image as ImageIcon,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { memo, useMemo, useState } from "react";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";
import type { ImageMaskEditorSavePayload } from "../components/ImageMaskEditor.js";
import { LazyImageMaskEditor } from "../components/LazyImageMaskEditor.js";
import type {
  ArrowAnnotation,
  MaskStroke,
  NumberedCallout,
  TextAnnotation,
} from "../components/mask-export.js";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import { findOpenPosition } from "../engine/layout.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { runNodeGeneration } from "./generation-runner.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { ModelPicker } from "./ModelPicker.js";
import { NodeShell, ParamSection } from "./NodeShell.js";

const IMAGE_NODE_ASPECT_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "1:1", label: "1:1" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "4:3", label: "4:3" },
];

export const imageNodeDefinition: NodeTypeDefinition = {
  type: "image",
  icon: ImageIcon,
  label: "图像卡片",
  category: "media",
  description: "双态图像预览、参数回溯、局部蒙版与派生节点入口",
  inputs: [{ id: "in", label: "输入", dataType: "image", multiple: true }],
  outputs: [
    { id: "image", label: "图像", dataType: "image" },
    { id: "mask", label: "蒙版", dataType: "image" },
    { id: "annotated", label: "标注图", dataType: "image" },
  ],
  defaultSize: { width: 270, height: 220 },
  tools: [
    {
      descriptor: {
        nodeType: "image",
        name: "set_image_prompt",
        description:
          "Update prompt, negativePrompt, aspectRatio or seed on an image node.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            negativePrompt: { type: "string" },
            aspectRatio: { type: "string" },
            seed: { type: "number" },
          },
        },
      },
      async execute({ node, args, store }) {
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { params: args },
        });
        return { nodeId: node.id, params: args };
      },
    },
    {
      descriptor: {
        nodeType: "image",
        name: "select_history",
        description: "Switch active history version on an image node.",
        parameters: {
          type: "object",
          properties: { historyId: { type: "string" } },
          required: ["historyId"],
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store }) {
        const historyId = String(args.historyId ?? "");
        store.getState().dispatch({
          type: "selectNodeHistory",
          nodeId: node.id,
          historyId,
        });
        return { historyId };
      },
    },
    {
      descriptor: {
        nodeType: "image",
        name: "derive_image_gen",
        description:
          "Create and connect a downstream image-gen node from this image.",
        parameters: {
          type: "object",
          properties: { prompt: { type: "string" } },
        },
      },
      async execute({ node, args, store }) {
        const doc = store.getState().document;
        const position = findOpenPosition(doc, {
          anchor: { x: node.position.x + 320, y: node.position.y },
          width: 280,
          height: 240,
          ...(node.parentId ? { parentId: node.parentId } : {}),
        });
        const newId = `image-gen-${Date.now().toString(36)}`;
        store.getState().dispatchBatch([
          {
            type: "addNode",
            node: {
              id: newId,
              type: "image-gen",
              position,
              ...(node.parentId ? { parentId: node.parentId } : {}),
              size: { width: 280, height: 240 },
              data: {
                label: "派生生图",
                params: {
                  prompt:
                    typeof args.prompt === "string" ? args.prompt : "{{ref 1}}",
                },
              },
            },
          },
          {
            type: "connectEdge",
            edge: {
              id: `edge-${node.id}-${newId}-${Date.now().toString(36)}`,
              source: node.id,
              sourceHandle: "image",
              target: newId,
              targetHandle: "refs",
              order: 0,
              dataType: "image",
              kind: "data",
            },
          },
        ]);
        return { derivedNodeId: newId };
      },
    },
  ],
};

export const ImageNode = memo(function ImageNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const [maskOpen, setMaskOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<"image" | "annotated">(
    "image",
  );

  const imageOutput = outputs.image ?? resolvedInputs.byHandle.in?.[0]?.output;
  const imageUrl = imageOutput?.url;
  const annotatedUrl =
    outputs.annotated?.url ??
    (typeof data.annotatedUrl === "string" ? data.annotatedUrl : undefined);
  const activePreviewUrl =
    previewMode === "annotated" && annotatedUrl ? annotatedUrl : imageUrl;
  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const negativePrompt =
    typeof params.negativePrompt === "string" ? params.negativePrompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-image-studio";
  const aspectRatio =
    typeof params.aspectRatio === "string" ? params.aspectRatio : "16:9";
  const seed = typeof params.seed === "number" ? params.seed : "";

  const persistedStrokes = useMemo(
    () =>
      Array.isArray(data.maskStrokes) ? (data.maskStrokes as MaskStroke[]) : [],
    [data.maskStrokes],
  );
  const persistedCallouts = useMemo(
    () =>
      Array.isArray(data.annotations)
        ? (data.annotations as NumberedCallout[])
        : [],
    [data.annotations],
  );
  const persistedArrows = useMemo(
    () =>
      Array.isArray(data.arrowAnnotations)
        ? (data.arrowAnnotations as ArrowAnnotation[])
        : [],
    [data.arrowAnnotations],
  );
  const persistedTextLabels = useMemo(
    () =>
      Array.isArray(data.textAnnotations)
        ? (data.textAnnotations as TextAnnotation[])
        : [],
    [data.textAnnotations],
  );

  const label =
    typeof data.label === "string" && data.label ? data.label : "图像卡片";

  const updateParam = (patch: Record<string, unknown>) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: patch },
    });
  };

  const spawnDownstream = (
    targetType: "image-gen" | "video-gen",
    targetHandle: string,
    nodeLabel: string,
    maskUrl?: string,
  ) => {
    const doc = store.getState().document;
    const selfNode = doc.nodes.find((item) => item.id === id);
    const anchorX = (selfNode?.position.x ?? 80) + 320;
    const anchorY = selfNode?.position.y ?? 80;
    const position = findOpenPosition(doc, {
      anchor: { x: anchorX, y: anchorY },
      width: 280,
      height: 240,
      ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
    });
    const newId = `${targetType}-${Date.now().toString(36)}`;
    const edges = [
      {
        type: "connectEdge" as const,
        edge: {
          id: `edge-${id}-${newId}-img-${Date.now().toString(36)}`,
          source: id,
          sourceHandle: "image",
          target: newId,
          targetHandle,
          order: 0,
          dataType: "image" as const,
          kind: "data" as const,
        },
      },
    ];
    if (maskUrl && targetType === "image-gen") {
      edges.push({
        type: "connectEdge" as const,
        edge: {
          id: `edge-${id}-${newId}-mask-${Date.now().toString(36)}`,
          source: id,
          sourceHandle: "mask",
          target: newId,
          targetHandle: "mask",
          order: 1,
          dataType: "image" as const,
          kind: "data" as const,
        },
      });
    }

    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: newId,
          type: targetType,
          position,
          ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
          size: { width: 280, height: 240 },
          data: {
            label: nodeLabel,
            params: {
              prompt: prompt || "{{ref 1}}",
            },
          },
        },
      },
      ...edges,
    ]);
  };

  const handleSaveMask = async (payload: ImageMaskEditorSavePayload) => {
    let finalMaskUrl = payload.maskDataUrl;
    if (adapter && finalMaskUrl) {
      const uploaded = await adapter.assets.uploadAsset({
        canvasId: store.getState().document.id ?? "canvas",
        nodeId: id,
        fileName: `${id}-mask.png`,
        mimeType: "image/png",
        data: finalMaskUrl,
      });
      finalMaskUrl = uploaded.url;
    }

    let finalAnnotatedUrl = payload.annotatedDataUrl;
    if (adapter && finalAnnotatedUrl) {
      const uploaded = await adapter.assets.uploadAsset({
        canvasId: store.getState().document.id ?? "canvas",
        nodeId: id,
        fileName: `${id}-annotated.png`,
        mimeType: "image/png",
        data: finalAnnotatedUrl,
      });
      finalAnnotatedUrl = uploaded.url;
    }

    const nextOutputs = { ...outputs };
    if (finalMaskUrl) {
      nextOutputs.mask = {
        id: `${id}-mask-${Date.now().toString(36)}`,
        kind: "image",
        url: finalMaskUrl,
        mimeType: "image/png",
        label: "局部蒙版",
      };
    }
    if (finalAnnotatedUrl) {
      nextOutputs.annotated = {
        id: `${id}-annotated-${Date.now().toString(36)}`,
        kind: "image",
        url: finalAnnotatedUrl,
        mimeType: "image/png",
        label: "标注图",
      };
    }

    store.getState().dispatchBatch([
      {
        type: "updateNode",
        nodeId: id,
        patch: {
          data: {
            maskStrokes: payload.strokes,
            annotations: payload.callouts,
            arrowAnnotations: payload.arrows,
            textAnnotations: payload.textLabels,
            ...(finalAnnotatedUrl ? { annotatedUrl: finalAnnotatedUrl } : {}),
          },
        },
      },
      {
        type: "setNodeOutput",
        nodeId: id,
        outputs: nextOutputs,
      },
    ]);

    if (payload.deriveEditNode) {
      spawnDownstream("image-gen", "refs", "局部重绘", finalMaskUrl);
    }
  };

  const handleRegenerate = async () => {
    const selfNode = store.getState().document.nodes.find((n) => n.id === id);
    if (!selfNode) return;
    await runNodeGeneration({
      node: selfNode,
      modality: "image",
      modelId,
      prompt: prompt || label,
      params,
      store,
      ...(adapter ? { adapter } : {}),
      resolvedInputs,
    });
  };

  return (
    <>
      <NodeShell
        id={id}
        title={label}
        nodeType="image"
        selected={Boolean(selected)}
        data={data}
        inputs={imageNodeDefinition.inputs}
        outputs={imageNodeDefinition.outputs}
        modelLabel={modelId}
        collapsedPreview={
          activePreviewUrl ? (
            <div className="kfc-expanded-stack">
              <img
                src={activePreviewUrl}
                alt={previewMode === "annotated" ? "标注图" : label}
                className="kfc-node__preview-image"
              />
              {annotatedUrl && imageUrl ? (
                <div className="kfc-output-strip nodrag">
                  <button
                    type="button"
                    data-testid={`image-preview-mode-${id}-image`}
                    className={
                      previewMode === "image"
                        ? "kfc-output-thumb kfc-output-thumb--active"
                        : "kfc-output-thumb"
                    }
                    onClick={() => setPreviewMode("image")}
                  >
                    原图
                  </button>
                  <button
                    type="button"
                    data-testid={`image-preview-mode-${id}-annotated`}
                    className={
                      previewMode === "annotated"
                        ? "kfc-output-thumb kfc-output-thumb--active"
                        : "kfc-output-thumb"
                    }
                    onClick={() => setPreviewMode("annotated")}
                  >
                    标注图
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="kfc-empty-media">
              <ImageIcon size={20} strokeWidth={1.5} />
              <span>暂无图像</span>
            </div>
          )
        }
        renderExpanded={() => (
          <div className="kfc-expanded-stack">
            <label className="kfc-field">
              <span>提示词</span>
              <textarea
                className="kfc-textarea"
                rows={2}
                value={prompt}
                onChange={(e) => updateParam({ prompt: e.target.value })}
              />
            </label>
            <ParamSection
              title="更多参数"
              summary={`${modelId} · ${aspectRatio}`}
            >
              <div className="kfc-expanded-stack">
                <label className="kfc-field">
                  <span>负向词</span>
                  <input
                    type="text"
                    className="kfc-input"
                    value={negativePrompt}
                    onChange={(e) =>
                      updateParam({ negativePrompt: e.target.value })
                    }
                  />
                </label>
                <div className="kfc-grid-2">
                  <ModelPicker
                    modality="image"
                    value={modelId}
                    onChange={(nextModel) =>
                      updateParam({ modelId: nextModel })
                    }
                  />
                  <div className="kfc-field">
                    <label htmlFor={`kfc-img-aspect-${id}`}>比例</label>
                    <CanvasSelect
                      id={`kfc-img-aspect-${id}`}
                      ariaLabel="比例"
                      value={aspectRatio}
                      onValueChange={(next) =>
                        updateParam({ aspectRatio: next })
                      }
                      options={IMAGE_NODE_ASPECT_OPTIONS}
                    />
                  </div>
                </div>
                <label className="kfc-field">
                  <span>种子</span>
                  <input
                    type="number"
                    className="kfc-input"
                    value={seed}
                    onChange={(e) =>
                      updateParam({
                        seed: e.target.value
                          ? Number(e.target.value)
                          : undefined,
                      })
                    }
                  />
                </label>
              </div>
            </ParamSection>

            {resolvedInputs.references.length > 0 ? (
              <div className="kfc-ref-summary">
                上游引用 {resolvedInputs.references.length} 项
              </div>
            ) : null}

            <div className="kfc-action-row">
              <button
                type="button"
                className="kfc-btn"
                onClick={() => void handleRegenerate()}
              >
                <RefreshCw size={11} /> 再生成
              </button>
              <button
                type="button"
                className="kfc-btn"
                onClick={() => spawnDownstream("image-gen", "refs", "派生生图")}
              >
                <Sparkles size={11} /> 派生生图
              </button>
              <button
                type="button"
                className="kfc-btn"
                onClick={() =>
                  spawnDownstream("video-gen", "firstFrame", "首帧生视频")
                }
              >
                <Film size={11} /> 设为首帧
              </button>
              <button
                type="button"
                className="kfc-btn"
                onClick={() =>
                  spawnDownstream("video-gen", "lastFrame", "尾帧生视频")
                }
              >
                <Film size={11} /> 设为尾帧
              </button>
              <button
                type="button"
                className="kfc-btn"
                data-testid={`open-mask-${id}`}
                onClick={() => setMaskOpen(true)}
              >
                <Brush size={11} /> 局部蒙版
              </button>
            </div>

            <HistoryStrip
              nodeId={id}
              {...(data.history ? { history: data.history } : {})}
              {...(data.activeHistoryId
                ? { activeHistoryId: data.activeHistoryId }
                : {})}
            />
          </div>
        )}
      />

      <LazyImageMaskEditor
        open={maskOpen}
        {...(imageUrl ? { imageUrl } : {})}
        initialStrokes={persistedStrokes}
        initialCallouts={persistedCallouts}
        initialArrows={persistedArrows}
        initialTextLabels={persistedTextLabels}
        onClose={() => setMaskOpen(false)}
        onSave={handleSaveMask}
      />
    </>
  );
});
