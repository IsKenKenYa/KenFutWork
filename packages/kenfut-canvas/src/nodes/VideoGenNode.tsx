import type { NodeProps } from "@xyflow/react";
import { Square, Video, Wand2 } from "lucide-react";
import { memo } from "react";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";
import { MentionPromptInput } from "../components/MentionPromptInput.js";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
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

const VIDEO_DURATION_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "5", label: "5 秒" },
  { value: "10", label: "10 秒" },
];

const VIDEO_ASPECT_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "1:1", label: "1:1" },
];

export const videoGenNodeDefinition: NodeTypeDefinition = {
  type: "video-gen",
  icon: Video,
  label: "视频生成",
  category: "generate",
  description: "支持文生视频、首尾帧控制及多模态参考",
  inputs: [
    { id: "prompt", label: "提示词", dataType: "text", multiple: false },
    { id: "firstFrame", label: "首帧", dataType: "image", multiple: false },
    { id: "lastFrame", label: "尾帧", dataType: "image", multiple: false },
    { id: "refs", label: "参考", dataType: "any", multiple: true },
  ],
  outputs: [{ id: "video", label: "视频", dataType: "video" }],
  defaultSize: { width: 290, height: 240 },
  tools: [
    {
      descriptor: {
        nodeType: "video-gen",
        name: "generate",
        description:
          "Generate video from prompt, first/last frames, and multimodal references.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            modelId: { type: "string" },
            durationSec: { type: "number" },
            aspectRatio: { type: "string" },
            withAudio: { type: "boolean" },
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
          ) || "Cinematic motion shot";
        const modelId =
          typeof params.modelId === "string" && params.modelId
            ? params.modelId
            : "demo-video-motion";
        return runNodeGeneration({
          node,
          modality: "video",
          modelId,
          prompt,
          params,
          ...(args.enqueueOnly === true ? { enqueueOnly: true } : {}),
          store,
          ...(adapter ? { adapter } : {}),
          resolvedInputs,
        });
      },
    },
    {
      descriptor: {
        nodeType: "video-gen",
        name: "cancel",
        description: "Cancel an active video generation job.",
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
        nodeType: "video-gen",
        name: "set_params",
        description:
          "Update durationSec, aspectRatio, withAudio or prompt on video-gen.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            durationSec: { type: "number" },
            aspectRatio: { type: "string" },
            withAudio: { type: "boolean" },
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
        nodeType: "video-gen",
        name: "select_history",
        description: "Select a generated history version on video-gen.",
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

export const VideoGenNode = memo(function VideoGenNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);

  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-video-motion";
  const durationSec =
    typeof params.durationSec === "number" ? params.durationSec : 5;
  const aspectRatio =
    typeof params.aspectRatio === "string" ? params.aspectRatio : "16:9";
  const withAudio = Boolean(params.withAudio);
  const isRunning = data.status === "running" || data.status === "queued";
  const selectedModel = useSelectedModelDescriptor(adapter, "video", modelId);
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
    typeof data.label === "string" && data.label ? data.label : "视频生成";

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
      modality: "video",
      modelId,
      prompt:
        resolvePromptWithTextRefs(
          prompt,
          resolvedInputs.references,
          upstreamPrompt,
        ) || label,
      params: sanitizedParams,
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
      nodeType="video-gen"
      selected={Boolean(selected)}
      data={data}
      inputs={videoGenNodeDefinition.inputs}
      outputs={videoGenNodeDefinition.outputs}
      modelLabel={`${durationSec}s`}
      collapsedPreview={
        outputs.video?.url ? (
          <div className="kfc-node__preview-text">
            已生成视频 {outputs.video.label ?? ""}
          </div>
        ) : (
          <p className="kfc-node__preview-text">
            {prompt || "等待输入视频提示词"}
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
            modality="video"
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
            summary={`${durationSec}s · ${aspectRatio}${withAudio ? " · 含声音" : ""}`}
          >
            <div className="kfc-expanded-stack">
              <div className="kfc-grid-2">
                <div className="kfc-field">
                  <label htmlFor={`kfc-vid-duration-${id}`}>时长</label>
                  <CanvasSelect
                    id={`kfc-vid-duration-${id}`}
                    ariaLabel="时长"
                    value={String(durationSec)}
                    onValueChange={(next) =>
                      updateParam({ durationSec: Number(next) })
                    }
                    options={VIDEO_DURATION_OPTIONS}
                  />
                </div>
                <div className="kfc-field">
                  <label htmlFor={`kfc-vid-aspect-${id}`}>比例</label>
                  <CanvasSelect
                    id={`kfc-vid-aspect-${id}`}
                    ariaLabel="比例"
                    value={aspectRatio}
                    onValueChange={(next) => updateParam({ aspectRatio: next })}
                    options={VIDEO_ASPECT_OPTIONS}
                  />
                </div>
              </div>
              <label className="kfc-checkbox-field kfc-checkbox-field--compact">
                <input
                  type="checkbox"
                  checked={withAudio}
                  onChange={(e) => updateParam({ withAudio: e.target.checked })}
                />
                <span>含声音</span>
              </label>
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
              <Wand2 size={11} /> {isRunning ? "生成中" : "生成视频"}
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
