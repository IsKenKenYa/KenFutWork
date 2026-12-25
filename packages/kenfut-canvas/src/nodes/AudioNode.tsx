import type { NodeProps } from "@xyflow/react";
import { Pause, Play, Scissors, Volume2 } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import type WaveSurfer from "wavesurfer.js";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { NodeShell } from "./NodeShell.js";

export const audioNodeDefinition: NodeTypeDefinition = {
  type: "audio",
  icon: Volume2,
  label: "音频卡片",
  category: "media",
  description: "基于 wavesurfer.js 的波形预览与选区裁剪",
  inputs: [{ id: "in", label: "输入", dataType: "audio", multiple: true }],
  outputs: [{ id: "audio", label: "音频", dataType: "audio" }],
  defaultSize: { width: 270, height: 190 },
  tools: [
    {
      descriptor: {
        nodeType: "audio",
        name: "set_trim_range",
        description: "Set startSec and endSec trim selection on an audio node.",
        parameters: {
          type: "object",
          properties: {
            startSec: { type: "number" },
            endSec: { type: "number" },
          },
          required: ["startSec", "endSec"],
        },
      },
      async execute({ node, args, store }) {
        const startSec = Number(args.startSec ?? 0);
        const endSec = Number(args.endSec ?? 0);
        if (endSec < startSec || startSec < 0) {
          throw new Error("裁剪区间无效");
        }
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { params: { startSec, endSec } },
        });
        return { startSec, endSec };
      },
    },
  ],
};

export const AudioNode = memo(function AudioNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const waveContainerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [playing, setPlaying] = useState(false);

  const audioOutput = outputs.audio ?? resolvedInputs.byHandle.in?.[0]?.output;
  const audioUrl = audioOutput?.url;
  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const startSec = typeof params.startSec === "number" ? params.startSec : 0;
  const endSec = typeof params.endSec === "number" ? params.endSec : 10;

  useEffect(() => {
    const container = waveContainerRef.current;
    if (!container || !audioUrl) return;
    // 无头 jsdom 缺失完整媒体/Canvas API 时跳过 WaveSurfer 实例初始化。
    if (typeof window === "undefined" || typeof Audio === "undefined") return;

    let cancelled = false;
    let instance: WaveSurfer | null = null;
    void import("wavesurfer.js")
      .then(({ default: WaveSurferCtor }) => {
        if (cancelled) return;
        try {
          instance = WaveSurferCtor.create({
            container,
            height: 44,
            waveColor: "#64748b",
            progressColor: "#22c55e",
            cursorColor: "#f8fafc",
            barWidth: 2,
            url: audioUrl,
          });
          instance.on("play", () => setPlaying(true));
          instance.on("pause", () => setPlaying(false));
          instance.on("finish", () => setPlaying(false));
          wsRef.current = instance;
        } catch {
          wsRef.current = null;
        }
      })
      .catch(() => {
        if (!cancelled) wsRef.current = null;
      });

    return () => {
      cancelled = true;
      if (instance) {
        try {
          instance.destroy();
        } catch {
          // 忽略销毁阶段环境差异。
        }
      }
      wsRef.current = null;
    };
  }, [audioUrl]);

  const label =
    typeof data.label === "string" && data.label ? data.label : "音频卡片";

  const updateParam = (patch: Record<string, unknown>) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: patch },
    });
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="audio"
      selected={Boolean(selected)}
      data={data}
      inputs={audioNodeDefinition.inputs}
      outputs={audioNodeDefinition.outputs}
      modelLabel={`${startSec}s-${endSec}s`}
      collapsedPreview={
        <div className="kfc-audio-preview">
          <div ref={waveContainerRef} className="kfc-waveform" />
          <div className="kfc-action-row">
            <button
              type="button"
              className="kfc-btn"
              disabled={!audioUrl}
              onClick={() => {
                void wsRef.current?.playPause();
              }}
            >
              {playing ? <Pause size={11} /> : <Play size={11} />}
              <span>{playing ? "暂停" : "播放"}</span>
            </button>
            <span className="kfc-node__preview-text">
              {audioUrl ? "已载入音频" : "暂无音频"}
            </span>
          </div>
        </div>
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <div className="kfc-grid-2">
            <label className="kfc-field">
              <span>起点秒</span>
              <input
                type="number"
                min={0}
                className="kfc-input"
                value={startSec}
                onChange={(e) =>
                  updateParam({ startSec: Math.max(0, Number(e.target.value)) })
                }
              />
            </label>
            <label className="kfc-field">
              <span>终点秒</span>
              <input
                type="number"
                min={0}
                className="kfc-input"
                value={endSec}
                onChange={(e) =>
                  updateParam({ endSec: Math.max(0, Number(e.target.value)) })
                }
              />
            </label>
          </div>
          <button
            type="button"
            className="kfc-btn"
            onClick={() =>
              updateParam({
                trimmedRange: { startSec, endSec },
              })
            }
          >
            <Scissors size={11} /> 应用裁剪
          </button>
          <label className="kfc-field">
            <span>提示词</span>
            <textarea
              className="kfc-textarea"
              rows={2}
              value={prompt}
              onChange={(e) => updateParam({ prompt: e.target.value })}
            />
          </label>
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
