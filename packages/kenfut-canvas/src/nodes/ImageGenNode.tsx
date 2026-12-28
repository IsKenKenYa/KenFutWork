import type { NodeProps } from "@xyflow/react";
import { Sparkles, Square, Wand2 } from "lucide-react";
import { memo, useMemo, useState } from "react";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";
import { MentionPromptInput } from "../components/MentionPromptInput.js";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData, NodeOutputItem } from "../schema/index.js";
import {
  DriverParamsFields,
  getMissingRequiredDriverParams,
  resolveEffectiveDriverParams,
  useSelectedModelDescriptor,
} from "./DriverParamsFields.js";
import {
  resolvePromptWithTextRefs,
  runNodeGeneration,
} from "./generation-runner.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { ModelPicker } from "./ModelPicker.js";
import { NodeShell, ParamSection } from "./NodeShell.js";

const IMAGE_GEN_ASPECT_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "1:1", label: "1:1" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "4:3", label: "4:3" },
  { value: "3:4", label: "3:4" },
];

const IMAGE_GEN_COUNT_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "1", label: "1" },
  { value: "2", label: "2" },
  { value: "4", label: "4" },
];

function collectImageOutputs(
  outputs: Record<string, NodeOutputItem>,
): Array<{ key: string; item: NodeOutputItem }> {
  const entries: Array<{ key: string; order: number; item: NodeOutputItem }> =
    [];
  for (const [key, item] of Object.entries(outputs)) {
    if (item?.kind !== "image" || !item.url) continue;
    if (key === "image") {
      entries.push({ key, order: 0, item });
      continue;
    }
    const match = /^image_(\d+)$/.exec(key);
    if (match) {
      entries.push({ key, order: Number(match[1]), item });
    }
  }
  entries.sort((a, b) => a.order - b.order);
  return entries.map(({ key, item }) => ({ key, item }));
}

export const imageGenNodeDefinition: NodeTypeDefinition = {
  type: "image-gen",
  icon: Sparkles,
  label: "图像生成",
  category: "generate",
  description: "支持文生图、单图及多图参考与 @ 引用排序",
  inputs: [
    { id: "prompt", label: "提示词", dataType: "text", multiple: false },
    { id: "refs", label: "参考图", dataType: "image", multiple: true },
    { id: "mask", label: "蒙版", dataType: "image", multiple: false },
  ],
  outputs: [{ id: "image", label: "图像", dataType: "image" }],
  defaultSize: { width: 290, height: 240 },
  tools: [
    {
      descriptor: {
        nodeType: "image-gen",
        name: "generate",
        description:
          "Generate an image using upstream prompt, ordered references, and mask.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            modelId: { type: "string" },
            aspectRatio: { type: "string" },
            count: { type: "number" },
            enqueueOnly: { type: "boolean" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter, resolvedInputs }) {
        const params = { ...(node.data.params ?? {}), ...args };
        const upstreamPrompt =
          resolvedInputs.byHandle.prompt?.[0]?.output?.text;
        const rawPrompt =
          typeof params.prompt === "string" ? params.prompt : "";
        const prompt =
          resolvePromptWithTextRefs(
            rawPrompt,
            resolvedInputs.references,
            upstreamPrompt,
          ) || "Concept art";
        const modelId =
          typeof params.modelId === "string" && params.modelId
            ? params.modelId
            : "demo-image-studio";
        const maskUrl = resolvedInputs.byHandle.mask?.[0]?.output?.url;
        return runNodeGeneration({
          node,
          modality: "image",
          modelId,
          prompt,
          params,
          ...(maskUrl
            ? { maskUrl, maskFormat: "canvas-strokes" as const }
            : {}),
          ...(args.enqueueOnly === true ? { enqueueOnly: true } : {}),
          store,
          ...(adapter ? { adapter } : {}),
          resolvedInputs,
        });
      },
    },
    {
      descriptor: {
        nodeType: "image-gen",
        name: "cancel",
        description: "Cancel an in-flight image generation job.",
        parameters: { type: "object", properties: {} },
      },
      async execute({ node, store, adapter }) {
        const jobId =
          typeof node.data.activeJobId === "string"
            ? node.data.activeJobId
            : undefined;
        if (jobId && adapter?.generation.cancelGeneration) {
          await adapter.generation.cancelGeneration(jobId);
        }
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { status: "idle" },
        });
        return { cancelled: true };
      },
    },
    {
      descriptor: {
        nodeType: "image-gen",
        name: "set_params",
        description:
          "Update prompt, modelId, aspectRatio or count on an image-gen node.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            modelId: { type: "string" },
            aspectRatio: { type: "string" },
            count: { type: "number" },
          },
        },
      },
      async execute({ node, args, store }) {
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { params: args },
        });
        return { params: args };
      },
    },
    {
      descriptor: {
        nodeType: "image-gen",
        name: "select_history",
        description: "Select a generated history item on an image-gen node.",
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
  ],
};

export const ImageGenNode = memo(function ImageGenNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const [selectedOutputIdx, setSelectedOutputIdx] = useState(0);

  const imageOutputs = useMemo(() => collectImageOutputs(outputs), [outputs]);
  const activeOutputIdx = Math.min(
    selectedOutputIdx,
    Math.max(0, imageOutputs.length - 1),
  );
  const activeImageOutput = imageOutputs[activeOutputIdx]?.item;

  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-image-studio";
  const aspectRatio =
    typeof params.aspectRatio === "string" ? params.aspectRatio : "16:9";
  const count = typeof params.count === "number" ? params.count : 1;
  const isRunning = data.status === "running" || data.status === "queued";
  const selectedModel = useSelectedModelDescriptor(adapter, "image", modelId);
  const driverParameters = (
    params.driverParameters &&
    typeof params.driverParameters === "object" &&
    !Array.isArray(params.driverParameters)
      ? params.driverParameters
      : {}
  ) as Record<string, unknown>;
  const missingRequired = getMissingRequiredDriverParams(
    selectedModel,
    driverParameters,
  );

  const label =
    typeof data.label === "string" && data.label ? data.label : "图像生成";

  const updateParam = (patch: Record<string, unknown>) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: patch },
    });
  };

  const handleSubmit = async () => {
    if (missingRequired.length > 0) return;
    const selfNode = store.getState().document.nodes.find((n) => n.id === id);
    if (!selfNode) return;
    const upstreamPrompt = resolvedInputs.byHandle.prompt?.[0]?.output?.text;
    const maskUrl = resolvedInputs.byHandle.mask?.[0]?.output?.url;
    const effectiveDriverParams = resolveEffectiveDriverParams(
      selectedModel,
      driverParameters,
    );
    const mediaDriverId =
      selectedModel?.mediaDriverId ??
      (typeof params.mediaDriverId === "string"
        ? params.mediaDriverId
        : undefined);
    const { driverParameters: _ignoredDriverParams, ...restParams } = params;
    const sanitizedParams = effectiveDriverParams
      ? { ...restParams, driverParameters: effectiveDriverParams }
      : restParams;
    await runNodeGeneration({
      node: selfNode,
      modality: "image",
      modelId,
      prompt:
        resolvePromptWithTextRefs(
          prompt,
          resolvedInputs.references,
          upstreamPrompt,
        ) || label,
      params: sanitizedParams,
      ...(maskUrl ? { maskUrl, maskFormat: "canvas-strokes" as const } : {}),
      ...(mediaDriverId ? { mediaDriverId } : {}),
      ...(effectiveDriverParams
        ? { driverParameters: effectiveDriverParams }
        : {}),
      store,
      ...(adapter ? { adapter } : {}),
      resolvedInputs,
    });
  };

  const handleCancel = async () => {
    const jobId =
      typeof data.activeJobId === "string" ? data.activeJobId : undefined;
    if (jobId && adapter?.generation.cancelGeneration) {
      await adapter.generation.cancelGeneration(jobId);
    }
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { status: "idle" },
    });
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="image-gen"
      selected={Boolean(selected)}
      data={data}
      inputs={imageGenNodeDefinition.inputs}
      outputs={imageGenNodeDefinition.outputs}
      modelLabel={modelId}
      collapsedPreview={
        activeImageOutput?.url ? (
          <div className="kfc-expanded-stack">
            <img
              src={activeImageOutput.url}
              alt={activeImageOutput.label ?? label}
              className="kfc-node__preview-image"
            />
            {imageOutputs.length > 1 ? (
              <div
                className="kfc-output-strip nodrag"
                data-testid={`image-gen-outputs-${id}`}
              >
                {imageOutputs.map((entry, idx) => (
                  <button
                    key={entry.key}
                    type="button"
                    data-testid={`image-gen-output-switch-${id}-${idx}`}
                    aria-label={`结果 ${idx + 1}`}
                    className={
                      idx === activeOutputIdx
                        ? "kfc-output-thumb kfc-output-thumb--active"
                        : "kfc-output-thumb"
                    }
                    onClick={() => setSelectedOutputIdx(idx)}
                  >
                    <img src={entry.item.url} alt={`结果 ${idx + 1}`} />
                    <span>{`#${idx + 1}`}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="kfc-node__preview-text">
            {prompt || "等待输入生图提示词"}
          </p>
        )
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <MentionPromptInput
            nodeId={id}
            targetHandle="refs"
            value={prompt}
            onChange={(nextValue) => updateParam({ prompt: nextValue })}
          />
          <ModelPicker
            modality="image"
            value={modelId}
            onChange={(nextModel) =>
              updateParam({
                modelId: nextModel,
                driverParameters: {},
                mediaDriverId: undefined,
              })
            }
          />
          <ParamSection
            title="更多参数"
            summary={`${aspectRatio} · ${count} 张`}
          >
            <div className="kfc-grid-2">
              <div className="kfc-field">
                <label htmlFor={`kfc-imggen-aspect-${id}`}>比例</label>
                <CanvasSelect
                  id={`kfc-imggen-aspect-${id}`}
                  ariaLabel="比例"
                  value={aspectRatio}
                  onValueChange={(next) => updateParam({ aspectRatio: next })}
                  options={IMAGE_GEN_ASPECT_OPTIONS}
                />
              </div>
              <div className="kfc-field">
                <label htmlFor={`kfc-imggen-count-${id}`}>张数</label>
                <CanvasSelect
                  id={`kfc-imggen-count-${id}`}
                  ariaLabel="张数"
                  value={String(count)}
                  onValueChange={(next) => updateParam({ count: Number(next) })}
                  options={IMAGE_GEN_COUNT_OPTIONS}
                />
              </div>
            </div>
          </ParamSection>
          <DriverParamsFields
            model={selectedModel}
            values={driverParameters}
            onChange={(nextValues) =>
              updateParam({ driverParameters: nextValues })
            }
          />
          <div className="kfc-action-row">
            <button
              type="button"
              className="kfc-btn kfc-btn--primary"
              disabled={isRunning || missingRequired.length > 0}
              onClick={() => void handleSubmit()}
            >
              <Wand2 size={11} /> {isRunning ? "生成中" : "生成图像"}
            </button>
            {isRunning ? (
              <button
                type="button"
                className="kfc-btn"
                onClick={() => void handleCancel()}
              >
                <Square size={11} /> 取消
              </button>
            ) : null}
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
  );
});
