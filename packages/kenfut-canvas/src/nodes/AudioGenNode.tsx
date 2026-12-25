import type { NodeProps } from "@xyflow/react";
import { AudioLines, Square, Wand2 } from "lucide-react";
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
import { runNodeGeneration } from "./generation-runner.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { ModelPicker } from "./ModelPicker.js";
import { NodeShell, ParamSection } from "./NodeShell.js";

const AUDIO_VOICE_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "标准女声", label: "标准女声" },
  { value: "沉稳男声", label: "沉稳男声" },
  { value: "旁白男声", label: "旁白男声" },
];

const AUDIO_EMOTION_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "自然", label: "自然" },
  { value: "欢快", label: "欢快" },
  { value: "沉稳", label: "沉稳" },
  { value: "紧张", label: "紧张" },
];

export const audioGenNodeDefinition: NodeTypeDefinition = {
  type: "audio-gen",
  icon: AudioLines,
  label: "音频生成",
  category: "generate",
  description: "支持语音合成与音效生成，含音色、语速与情感调节",
  inputs: [
    { id: "prompt", label: "提示词", dataType: "text", multiple: false },
  ],
  outputs: [{ id: "audio", label: "音频", dataType: "audio" }],
  defaultSize: { width: 270, height: 210 },
  tools: [
    {
      descriptor: {
        nodeType: "audio-gen",
        name: "generate",
        description: "Generate speech or sound effect audio.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            voice: { type: "string" },
            speed: { type: "number" },
            emotion: { type: "string" },
            enqueueOnly: { type: "boolean" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter, resolvedInputs }) {
        const params = { ...(node.data.params ?? {}), ...args };
        const upstreamPrompt =
          resolvedInputs.byHandle.prompt?.[0]?.output?.text;
        const prompt =
          typeof params.prompt === "string" && params.prompt
            ? params.prompt
            : (upstreamPrompt ?? "Narration voice");
        const modelId =
          typeof params.modelId === "string" && params.modelId
            ? params.modelId
            : "demo-audio-synth";
        return runNodeGeneration({
          node,
          modality: "audio",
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
        nodeType: "audio-gen",
        name: "cancel",
        description: "Cancel an active audio generation job.",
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
        nodeType: "audio-gen",
        name: "set_params",
        description: "Update voice, speed, emotion or prompt on audio-gen.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            voice: { type: "string" },
            speed: { type: "number" },
            emotion: { type: "string" },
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
        nodeType: "audio-gen",
        name: "select_history",
        description: "Select a generated history version on audio-gen.",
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

export const AudioGenNode = memo(function AudioGenNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);

  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-audio-synth";
  const voice = typeof params.voice === "string" ? params.voice : "标准女声";
  const speed = typeof params.speed === "number" ? params.speed : 1.0;
  const emotion = typeof params.emotion === "string" ? params.emotion : "自然";
  const isRunning = data.status === "running" || data.status === "queued";

  const label =
    typeof data.label === "string" && data.label ? data.label : "音频生成";

  const updateParam = (patch: Record<string, unknown>) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: patch },
    });
  };

  const handleSubmit = async () => {
    const selfNode = store.getState().document.nodes.find((n) => n.id === id);
    if (!selfNode) return;
    const upstreamPrompt = resolvedInputs.byHandle.prompt?.[0]?.output?.text;
    await runNodeGeneration({
      node: selfNode,
      modality: "audio",
      modelId,
      prompt: prompt || upstreamPrompt || label,
      params,
      store,
      ...(adapter ? { adapter } : {}),
      resolvedInputs,
    });
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="audio-gen"
      selected={Boolean(selected)}
      data={data}
      inputs={audioGenNodeDefinition.inputs}
      outputs={audioGenNodeDefinition.outputs}
      modelLabel={voice}
      collapsedPreview={
        outputs.audio?.url ? (
          <div className="kfc-node__preview-text">
            已生成音频 {outputs.audio.label ?? ""}
          </div>
        ) : (
          <p className="kfc-node__preview-text">
            {prompt || "等待输入台词或音效描述"}
          </p>
        )
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <MentionPromptInput
            nodeId={id}
            targetHandle="prompt"
            value={prompt}
            onChange={(nextValue) => updateParam({ prompt: nextValue })}
          />
          <ModelPicker
            modality="audio"
            value={modelId}
            onChange={(nextModel) => updateParam({ modelId: nextModel })}
          />
          <ParamSection
            title="更多参数"
            summary={`${voice} · ${emotion} · ${speed}x`}
          >
            <div className="kfc-expanded-stack">
              <div className="kfc-grid-2">
                <div className="kfc-field">
                  <label htmlFor={`kfc-audio-voice-${id}`}>音色</label>
                  <CanvasSelect
                    id={`kfc-audio-voice-${id}`}
                    ariaLabel="音色"
                    value={voice}
                    onValueChange={(next) => updateParam({ voice: next })}
                    options={AUDIO_VOICE_OPTIONS}
                  />
                </div>
                <div className="kfc-field">
                  <label htmlFor={`kfc-audio-emotion-${id}`}>情感</label>
                  <CanvasSelect
                    id={`kfc-audio-emotion-${id}`}
                    ariaLabel="情感"
                    value={emotion}
                    onValueChange={(next) => updateParam({ emotion: next })}
                    options={AUDIO_EMOTION_OPTIONS}
                  />
                </div>
              </div>
              <label className="kfc-field">
                <span>语速 {speed}x</span>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={speed}
                  onChange={(e) =>
                    updateParam({ speed: Number(e.target.value) })
                  }
                />
              </label>
            </div>
          </ParamSection>
          <div className="kfc-action-row">
            <button
              type="button"
              className="kfc-btn kfc-btn--primary"
              disabled={isRunning}
              onClick={() => void handleSubmit()}
            >
              <Wand2 size={11} /> {isRunning ? "生成中" : "生成音频"}
            </button>
            {isRunning ? (
              <button
                type="button"
                className="kfc-btn"
                onClick={() =>
                  store.getState().dispatch({
                    type: "updateNode",
                    nodeId: id,
                    patch: { status: "idle" },
                  })
                }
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
