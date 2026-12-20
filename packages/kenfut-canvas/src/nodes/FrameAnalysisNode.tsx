import type { NodeProps } from "@xyflow/react";
import { Clapperboard, Film, Sparkles } from "lucide-react";
import { memo, useState } from "react";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { NodeShell } from "./NodeShell.js";

export interface VideoSceneSlice {
  startSec: number;
  endSec: number;
  keyframeUrl?: string;
}

function readScenes(data: CanvasNodeData): VideoSceneSlice[] {
  const candidate = Array.isArray(data.scenes)
    ? data.scenes
    : Array.isArray(data.params?.scenes)
      ? data.params.scenes
      : [];
  return candidate.filter(
    (item): item is VideoSceneSlice =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as VideoSceneSlice).startSec === "number" &&
      typeof (item as VideoSceneSlice).endSec === "number",
  );
}

function getValidScenes(
  data: CanvasNodeData,
  currentSourceUrl?: string,
): VideoSceneSlice[] {
  const scenesSourceUrl =
    typeof data.params?.scenesSourceUrl === "string"
      ? data.params.scenesSourceUrl
      : typeof data.params?.sourceUrl === "string"
        ? data.params.sourceUrl
        : undefined;
  if (
    currentSourceUrl &&
    scenesSourceUrl &&
    scenesSourceUrl !== currentSourceUrl
  ) {
    return [];
  }
  return readScenes(data);
}

function formatScenesSummary(scenes: VideoSceneSlice[]): string {
  if (scenes.length === 0) return "暂无分镜切片";
  const segments = scenes
    .map(
      (s, idx) =>
        `镜头${idx + 1}(${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}s)`,
    )
    .join(" ");
  return `共${scenes.length}个镜头 ${segments}`;
}

export const frameAnalysisNodeDefinition: NodeTypeDefinition = {
  type: "frame-analysis",
  icon: Clapperboard,
  label: "拉片分析",
  category: "media",
  description: "视频镜头切分、关键帧缩略条与画面分析摘要",
  inputs: [{ id: "video", label: "视频", dataType: "video", multiple: false }],
  outputs: [
    { id: "analysis", label: "分析", dataType: "text" },
    { id: "frames", label: "关键帧", dataType: "image" },
  ],
  defaultSize: { width: 300, height: 240 },
  tools: [
    {
      descriptor: {
        nodeType: "frame-analysis",
        name: "extract_keyframes",
        description:
          "Detect scene cuts and extract keyframe thumbnails from input video.",
        parameters: {
          type: "object",
          properties: {
            threshold: { type: "number" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter, resolvedInputs }) {
        const sourceUrl =
          resolvedInputs.byHandle.video?.[0]?.output?.url ??
          (typeof node.data.params?.sourceUrl === "string"
            ? node.data.params.sourceUrl
            : undefined);
        if (!sourceUrl) {
          throw new Error("缺少视频输入");
        }
        if (!adapter?.mediaProcess?.detectScenes) {
          throw new Error("宿主未配置镜头切分能力");
        }
        const scenes = await adapter.mediaProcess.detectScenes({
          sourceUrl,
          ...(typeof args.threshold === "number"
            ? { threshold: args.threshold }
            : {}),
        });
        const firstKeyframe = scenes.find((s) =>
          Boolean(s.keyframeUrl),
        )?.keyframeUrl;
        const nextOutputs = {
          ...(node.data.outputs ?? {}),
          ...(firstKeyframe
            ? {
                frames: {
                  id: `${node.id}-frames`,
                  kind: "image" as const,
                  url: firstKeyframe,
                  mimeType: "image/png",
                  label: `${scenes.length} 关键帧`,
                },
              }
            : {}),
        };
        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: {
              data: { scenes },
              params: { sourceUrl, scenesSourceUrl: sourceUrl, scenes },
            },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs: nextOutputs,
          },
        ]);
        return { sceneCount: scenes.length, scenes };
      },
    },
    {
      descriptor: {
        nodeType: "frame-analysis",
        name: "analyze_video",
        description:
          "Analyze video scene cuts and keyframes to produce a visual summary.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            threshold: { type: "number" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter, resolvedInputs }) {
        if (!adapter?.aiText?.complete) {
          throw new Error("宿主未配置视觉分析能力");
        }
        const sourceUrl =
          resolvedInputs.byHandle.video?.[0]?.output?.url ??
          (typeof node.data.params?.sourceUrl === "string"
            ? node.data.params.sourceUrl
            : undefined);
        let scenes = getValidScenes(node.data, sourceUrl);
        if (scenes.length === 0) {
          if (!sourceUrl) {
            throw new Error("缺少视频输入");
          }
          if (!adapter.mediaProcess?.detectScenes) {
            throw new Error("宿主未配置镜头切分能力");
          }
          scenes = await adapter.mediaProcess.detectScenes({
            sourceUrl,
            ...(typeof args.threshold === "number"
              ? { threshold: args.threshold }
              : {}),
          });
        }

        const keyframeUrls = scenes
          .map((s) => s.keyframeUrl)
          .filter(
            (url): url is string => typeof url === "string" && url.length > 0,
          );
        const prompt =
          typeof args.prompt === "string" && args.prompt.trim()
            ? args.prompt.trim()
            : `分析视频分镜节奏与画面要素：${formatScenesSummary(scenes)}`;

        const completed = await adapter.aiText.complete({
          prompt,
          systemPrompt:
            "Summarize the video shots, pacing, and visual continuity concisely.",
          ...(keyframeUrls.length > 0 ? { images: keyframeUrls } : {}),
        });
        const summary = completed.text;

        const firstKeyframe = keyframeUrls[0];
        const nextOutputs = {
          ...(node.data.outputs ?? {}),
          analysis: {
            id: `${node.id}-analysis`,
            kind: "text" as const,
            text: summary,
            createdAt: new Date().toISOString(),
          },
          ...(firstKeyframe
            ? {
                frames: {
                  id: `${node.id}-frames`,
                  kind: "image" as const,
                  url: firstKeyframe,
                  mimeType: "image/png",
                  label: `${scenes.length} 关键帧`,
                },
              }
            : {}),
        };

        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: {
              data: { scenes, analysisSummary: summary },
              params: {
                ...(sourceUrl ? { sourceUrl, scenesSourceUrl: sourceUrl } : {}),
                scenes,
                summary,
              },
            },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs: nextOutputs,
          },
        ]);

        return { sceneCount: scenes.length, scenes, summary };
      },
    },
  ],
};

export const FrameAnalysisNode = memo(function FrameAnalysisNode(
  props: NodeProps,
) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const [busy, setBusy] = useState(false);

  const videoUrl =
    resolvedInputs.byHandle.video?.[0]?.output?.url ??
    (typeof data.params?.sourceUrl === "string"
      ? data.params.sourceUrl
      : undefined);
  const scenes = getValidScenes(data, videoUrl);
  const summary =
    outputs.analysis?.text ??
    (typeof data.analysisSummary === "string"
      ? data.analysisSummary
      : typeof data.params?.summary === "string"
        ? data.params.summary
        : "");
  const canDetectScenes = Boolean(adapter?.mediaProcess?.detectScenes);
  const canAnalyzeVisual = Boolean(adapter?.aiText?.complete);
  const label =
    typeof data.label === "string" && data.label ? data.label : "拉片分析";

  const handleExtractKeyframes = async () => {
    if (!canDetectScenes || !adapter?.mediaProcess?.detectScenes || !videoUrl) {
      return;
    }
    setBusy(true);
    try {
      const nextScenes = await adapter.mediaProcess.detectScenes({
        sourceUrl: videoUrl,
      });
      const firstKeyframe = nextScenes.find((s) =>
        Boolean(s.keyframeUrl),
      )?.keyframeUrl;
      store.getState().dispatchBatch([
        {
          type: "updateNode",
          nodeId: id,
          patch: {
            data: { scenes: nextScenes },
            params: {
              sourceUrl: videoUrl,
              scenesSourceUrl: videoUrl,
              scenes: nextScenes,
            },
          },
        },
        {
          type: "setNodeOutput",
          nodeId: id,
          status: "succeeded",
          outputs: {
            ...outputs,
            ...(firstKeyframe
              ? {
                  frames: {
                    id: `${id}-frames`,
                    kind: "image",
                    url: firstKeyframe,
                    mimeType: "image/png",
                    label: `${nextScenes.length} 关键帧`,
                  },
                }
              : {}),
          },
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyze = async () => {
    if (!adapter?.aiText?.complete) return;
    setBusy(true);
    try {
      let currentScenes = scenes;
      if (
        currentScenes.length === 0 &&
        canDetectScenes &&
        adapter?.mediaProcess?.detectScenes &&
        videoUrl
      ) {
        currentScenes = await adapter.mediaProcess.detectScenes({
          sourceUrl: videoUrl,
        });
      }
      const keyframeUrls = currentScenes
        .map((s) => s.keyframeUrl)
        .filter(
          (url): url is string => typeof url === "string" && url.length > 0,
        );
      const res = await adapter.aiText.complete({
        prompt: `分析视频分镜节奏与画面要素：${formatScenesSummary(currentScenes)}`,
        systemPrompt:
          "Summarize the video shots, pacing, and visual continuity concisely.",
        ...(keyframeUrls.length > 0 ? { images: keyframeUrls } : {}),
      });
      const nextSummary = res.text;
      const firstKeyframe = keyframeUrls[0];
      store.getState().dispatchBatch([
        {
          type: "updateNode",
          nodeId: id,
          patch: {
            data: { scenes: currentScenes, analysisSummary: nextSummary },
            params: {
              ...(videoUrl
                ? { sourceUrl: videoUrl, scenesSourceUrl: videoUrl }
                : {}),
              scenes: currentScenes,
              summary: nextSummary,
            },
          },
        },
        {
          type: "setNodeOutput",
          nodeId: id,
          status: "succeeded",
          outputs: {
            ...outputs,
            analysis: {
              id: `${id}-analysis`,
              kind: "text",
              text: nextSummary,
              createdAt: new Date().toISOString(),
            },
            ...(firstKeyframe
              ? {
                  frames: {
                    id: `${id}-frames`,
                    kind: "image",
                    url: firstKeyframe,
                    mimeType: "image/png",
                    label: `${currentScenes.length} 关键帧`,
                  },
                }
              : {}),
          },
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const firstPreview =
    scenes.length > 0
      ? (outputs.frames?.url ??
        scenes.find((s) => Boolean(s.keyframeUrl))?.keyframeUrl)
      : undefined;

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="frame-analysis"
      selected={Boolean(selected)}
      data={data}
      inputs={frameAnalysisNodeDefinition.inputs}
      outputs={frameAnalysisNodeDefinition.outputs}
      modelLabel={`${scenes.length} 镜头`}
      collapsedPreview={
        <div className="kfc-expanded-stack">
          {firstPreview ? (
            <img
              src={firstPreview}
              alt={label}
              className="kfc-node__preview-image"
            />
          ) : null}
          {summary || scenes.length > 0 ? (
            <p className="kfc-node__preview-text">
              {summary || formatScenesSummary(scenes)}
            </p>
          ) : (
            <div className="kfc-empty-media">
              <Clapperboard size={20} strokeWidth={1.5} />
              <span>等待拉片分析</span>
            </div>
          )}
        </div>
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <div className="kfc-action-row">
            {canDetectScenes ? (
              <button
                type="button"
                className="kfc-btn"
                disabled={busy || !videoUrl}
                onClick={() => void handleExtractKeyframes()}
              >
                <Film size={11} /> 提取关键帧
              </button>
            ) : null}
            {canAnalyzeVisual ? (
              <button
                type="button"
                className="kfc-btn kfc-btn--primary"
                disabled={busy || (!videoUrl && scenes.length === 0)}
                onClick={() => void handleAnalyze()}
              >
                <Sparkles size={11} /> 画面分析
              </button>
            ) : null}
          </div>

          {scenes.length > 0 ? (
            <div
              className="kfc-scene-list"
              data-testid={`frame-analysis-scenes-${id}`}
            >
              {scenes.map((scene, idx) => (
                <div
                  key={`${scene.startSec}-${scene.endSec}-${scene.keyframeUrl ?? ""}`}
                  className="kfc-scene-item"
                >
                  {scene.keyframeUrl ? (
                    <img
                      src={scene.keyframeUrl}
                      alt={`镜头 ${idx + 1}`}
                      className="kfc-scene-thumb"
                    />
                  ) : null}
                  <span>{`${scene.startSec.toFixed(1)}s-${scene.endSec.toFixed(1)}s`}</span>
                </div>
              ))}
            </div>
          ) : null}

          <label className="kfc-field">
            <span>画面摘要</span>
            <textarea
              className="kfc-textarea"
              rows={3}
              aria-label="画面摘要"
              value={summary}
              onChange={(e) => {
                const next = e.target.value;
                store.getState().dispatchBatch([
                  {
                    type: "updateNode",
                    nodeId: id,
                    patch: {
                      data: { analysisSummary: next },
                      params: { summary: next },
                    },
                  },
                  {
                    type: "setNodeOutput",
                    nodeId: id,
                    outputs: {
                      ...outputs,
                      analysis: {
                        id: `${id}-analysis`,
                        kind: "text",
                        text: next,
                      },
                    },
                  },
                ]);
              }}
            />
          </label>
        </div>
      )}
    />
  );
});
