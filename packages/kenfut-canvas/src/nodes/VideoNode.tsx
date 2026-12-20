import type { NodeProps } from "@xyflow/react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film,
  Music,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import { findOpenPosition } from "../engine/layout.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import type { VideoSceneSlice } from "./FrameAnalysisNode.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { NodeShell } from "./NodeShell.js";

function readVideoScenes(data: CanvasNodeData): VideoSceneSlice[] {
  if (!Array.isArray(data.scenes)) return [];
  return data.scenes.filter(
    (item): item is VideoSceneSlice =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as VideoSceneSlice).startSec === "number" &&
      typeof (item as VideoSceneSlice).endSec === "number",
  );
}

export const videoNodeDefinition: NodeTypeDefinition = {
  type: "video",
  icon: Film,
  label: "视频卡片",
  category: "media",
  description: "悬停静音预览、逐帧步进与首尾当前帧截取",
  inputs: [{ id: "in", label: "输入", dataType: "video", multiple: true }],
  outputs: [
    { id: "video", label: "视频", dataType: "video" },
    { id: "frame", label: "帧图", dataType: "image" },
    { id: "audio", label: "音轨", dataType: "audio" },
  ],
  defaultSize: { width: 280, height: 220 },
  tools: [
    {
      descriptor: {
        nodeType: "video",
        name: "extract_frame",
        description:
          "Capture first, last, or timestamp frame and create a downstream image node.",
        parameters: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["first", "last", "timestamp"] },
            timestampSec: { type: "number" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter, resolvedInputs }) {
        const videoUrl =
          node.data.outputs?.video?.url ??
          resolvedInputs.byHandle.in?.[0]?.output?.url;
        if (!videoUrl) {
          throw new Error("缺少视频输入");
        }
        if (!adapter?.mediaProcess?.extractFrame) {
          throw new Error("宿主未配置抽帧能力");
        }
        const mode =
          args.mode === "last" || args.mode === "timestamp"
            ? args.mode
            : "first";
        const asset = await adapter.mediaProcess.extractFrame({
          sourceUrl: videoUrl,
          position: mode,
          ...(typeof args.timestampSec === "number"
            ? { timestampSec: args.timestampSec }
            : {}),
        });
        const frameUrl = asset.url;
        const doc = store.getState().document;
        const position = findOpenPosition(doc, {
          anchor: { x: node.position.x + 320, y: node.position.y },
          width: 260,
          height: 210,
          ...(node.parentId ? { parentId: node.parentId } : {}),
        });
        const newId = `image-frame-${Date.now().toString(36)}`;
        store.getState().dispatchBatch([
          {
            type: "addNode",
            node: {
              id: newId,
              type: "image",
              position,
              ...(node.parentId ? { parentId: node.parentId } : {}),
              size: { width: 260, height: 210 },
              data: {
                label: `视频截帧 ${mode}`,
                status: "succeeded",
                outputs: {
                  image: {
                    id: `${newId}-img`,
                    kind: "image",
                    url: frameUrl,
                    mimeType: "image/png",
                  },
                },
              },
            },
          },
          {
            type: "connectEdge",
            edge: {
              id: `edge-${node.id}-${newId}-${Date.now().toString(36)}`,
              source: node.id,
              sourceHandle: "frame",
              target: newId,
              targetHandle: "in",
              order: 0,
              dataType: "image",
              kind: "data",
            },
          },
        ]);
        return { frameNodeId: newId, frameUrl };
      },
    },
    {
      descriptor: {
        nodeType: "video",
        name: "select_history",
        description: "Switch active history version on a video node.",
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

export const VideoNode = memo(function VideoNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mediaAvailable, setMediaAvailable] = useState(
    Boolean(adapter?.mediaProcess),
  );

  const videoOutput = outputs.video ?? resolvedInputs.byHandle.in?.[0]?.output;
  const videoUrl = videoOutput?.url;
  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-video-motion";
  const scenes = readVideoScenes(data);

  useEffect(() => {
    setMediaAvailable(Boolean(adapter?.mediaProcess));
  }, [adapter]);

  const canExtractFrame =
    mediaAvailable && Boolean(adapter?.mediaProcess?.extractFrame);
  const canDetectScenes =
    mediaAvailable && Boolean(adapter?.mediaProcess?.detectScenes);
  const canExtractAudio =
    mediaAvailable && Boolean(adapter?.mediaProcess?.extractAudio);

  const label =
    typeof data.label === "string" && data.label ? data.label : "视频卡片";

  const stepFrame = (deltaFrames: number) => {
    const el = videoRef.current;
    if (!el) return;
    const duration = Number.isFinite(el.duration) ? el.duration : 10;
    const next = Math.max(
      0,
      Math.min(duration, el.currentTime + deltaFrames / 24),
    );
    el.currentTime = next;
  };

  const captureFrame = async (mode: "first" | "last" | "timestamp") => {
    if (!videoUrl || !adapter?.mediaProcess?.extractFrame) return;
    const currentSec = videoRef.current?.currentTime ?? 0;
    const asset = await adapter.mediaProcess.extractFrame({
      sourceUrl: videoUrl,
      position: mode,
      ...(mode === "timestamp" ? { timestampSec: currentSec } : {}),
    });
    const frameUrl = asset.url;

    const doc = store.getState().document;
    const selfNode = doc.nodes.find((item) => item.id === id);
    const position = findOpenPosition(doc, {
      anchor: {
        x: (selfNode?.position.x ?? 80) + 320,
        y: selfNode?.position.y ?? 80,
      },
      width: 260,
      height: 210,
      ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
    });
    const newId = `image-${Date.now().toString(36)}`;
    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: newId,
          type: "image",
          position,
          ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
          size: { width: 260, height: 210 },
          data: {
            label: `截取帧 ${mode}`,
            status: "succeeded",
            outputs: {
              image: {
                id: `${newId}-img`,
                kind: "image",
                url: frameUrl,
                mimeType: "image/png",
              },
            },
          },
        },
      },
      {
        type: "connectEdge",
        edge: {
          id: `edge-${id}-${newId}-${Date.now().toString(36)}`,
          source: id,
          sourceHandle: "frame",
          target: newId,
          targetHandle: "in",
          order: 0,
          dataType: "image",
          kind: "data",
        },
      },
    ]);
  };

  const handleDetectScenes = async () => {
    if (!adapter?.mediaProcess?.detectScenes || !videoUrl) return;
    const nextScenes = await adapter.mediaProcess.detectScenes({
      sourceUrl: videoUrl,
    });
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { data: { scenes: nextScenes } },
    });
  };

  const handleDeriveFrameAnalysis = () => {
    const doc = store.getState().document;
    const selfNode = doc.nodes.find((item) => item.id === id);
    const position = findOpenPosition(doc, {
      anchor: {
        x: (selfNode?.position.x ?? 80) + 320,
        y: (selfNode?.position.y ?? 80) + 80,
      },
      width: 300,
      height: 240,
      ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
    });
    const newId = `frame-analysis-${Date.now().toString(36)}`;
    const firstKeyframe = scenes.find((s) =>
      Boolean(s.keyframeUrl),
    )?.keyframeUrl;
    store.getState().dispatchBatch([
      {
        type: "addNode",
        node: {
          id: newId,
          type: "frame-analysis",
          position,
          ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
          size: { width: 300, height: 240 },
          data: {
            label: "拉片分析",
            status: "succeeded",
            scenes,
            params: {
              ...(videoUrl
                ? { sourceUrl: videoUrl, scenesSourceUrl: videoUrl }
                : {}),
              scenes,
            },
            ...(firstKeyframe
              ? {
                  outputs: {
                    frames: {
                      id: `${newId}-frames`,
                      kind: "image",
                      url: firstKeyframe,
                      mimeType: "image/png",
                      label: `${scenes.length} 关键帧`,
                    },
                  },
                }
              : {}),
          },
        },
      },
      {
        type: "connectEdge",
        edge: {
          id: `edge-${id}-${newId}-${Date.now().toString(36)}`,
          source: id,
          sourceHandle: "video",
          target: newId,
          targetHandle: "video",
          order: 0,
          dataType: "video",
          kind: "data",
        },
      },
    ]);
  };

  const handleExtractAudio = async () => {
    if (!adapter?.mediaProcess?.extractAudio || !videoUrl) return;
    const asset = await adapter.mediaProcess.extractAudio({
      sourceUrl: videoUrl,
    });
    store.getState().dispatch({
      type: "setNodeOutput",
      nodeId: id,
      outputs: {
        ...outputs,
        audio: {
          id: asset.assetId,
          kind: "audio",
          url: asset.url,
          mimeType: asset.mimeType,
        },
      },
    });
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="video"
      selected={Boolean(selected)}
      data={data}
      inputs={videoNodeDefinition.inputs}
      outputs={videoNodeDefinition.outputs}
      modelLabel={modelId}
      collapsedPreview={
        videoUrl ? (
          <video
            ref={videoRef}
            src={videoUrl}
            muted
            loop
            playsInline
            controls
            className="kfc-node__preview-video"
            onMouseEnter={() => {
              void videoRef.current?.play()?.catch(() => {});
            }}
            onMouseLeave={() => {
              videoRef.current?.pause();
            }}
          />
        ) : (
          <div className="kfc-empty-media">
            <Film size={20} strokeWidth={1.5} />
            <span>暂无视频</span>
          </div>
        )
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <div className="kfc-action-row">
            <button
              type="button"
              className="kfc-btn"
              onClick={() => stepFrame(-1)}
            >
              <ChevronLeft size={11} /> 上一帧
            </button>
            <button
              type="button"
              className="kfc-btn"
              onClick={() => stepFrame(1)}
            >
              下一帧 <ChevronRight size={11} />
            </button>
            {canExtractFrame ? (
              <>
                <button
                  type="button"
                  className="kfc-btn"
                  disabled={!videoUrl}
                  onClick={() => void captureFrame("first")}
                >
                  <Camera size={11} /> 首帧
                </button>
                <button
                  type="button"
                  className="kfc-btn"
                  disabled={!videoUrl}
                  onClick={() => void captureFrame("last")}
                >
                  <Camera size={11} /> 尾帧
                </button>
                <button
                  type="button"
                  className="kfc-btn"
                  disabled={!videoUrl}
                  onClick={() => void captureFrame("timestamp")}
                >
                  <Camera size={11} /> 当前帧
                </button>
              </>
            ) : null}
          </div>

          {canDetectScenes || canExtractAudio ? (
            <div className="kfc-action-row">
              {canDetectScenes ? (
                <button
                  type="button"
                  className="kfc-btn"
                  disabled={!videoUrl}
                  onClick={() => void handleDetectScenes()}
                >
                  <Clapperboard size={11} /> 拉片分析
                </button>
              ) : null}
              {canExtractAudio ? (
                <button
                  type="button"
                  className="kfc-btn"
                  disabled={!videoUrl}
                  onClick={() => void handleExtractAudio()}
                >
                  <Music size={11} /> 分离音轨
                </button>
              ) : null}
            </div>
          ) : null}

          {scenes.length > 0 ? (
            <div
              className="kfc-expanded-stack"
              data-testid={`video-scenes-${id}`}
            >
              <div className="kfc-action-row">
                <span className="kfc-node__preview-text">
                  {`分镜片段 ${scenes.length}`}
                </span>
                <button
                  type="button"
                  className="kfc-btn"
                  onClick={handleDeriveFrameAnalysis}
                >
                  <Clapperboard size={11} /> 派生拉片节点
                </button>
              </div>
              <div className="kfc-scene-list">
                {scenes.map((scene, idx) => (
                  <div
                    key={`${scene.startSec}-${scene.endSec}-${scene.keyframeUrl ?? ""}`}
                    className="kfc-scene-item"
                  >
                    {scene.keyframeUrl ? (
                      <img
                        src={scene.keyframeUrl}
                        alt={`分镜 ${idx + 1}`}
                        className="kfc-scene-thumb"
                      />
                    ) : null}
                    <span>{`${scene.startSec.toFixed(1)}s-${scene.endSec.toFixed(1)}s`}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <label className="kfc-field">
            <span>提示词</span>
            <textarea
              className="kfc-textarea"
              rows={2}
              value={prompt}
              onChange={(e) =>
                store.getState().dispatch({
                  type: "updateNode",
                  nodeId: id,
                  patch: { params: { prompt: e.target.value } },
                })
              }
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
