import type { NodeProps } from "@xyflow/react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Film,
  Music,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs, useNodeOutputs } from "../engine/flow.js";
import { findOpenPosition } from "../engine/layout.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { HistoryStrip } from "./HistoryStrip.js";
import { NodeShell } from "./NodeShell.js";

export const videoNodeDefinition: NodeTypeDefinition = {
  type: "video",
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
      async execute({ node, args, store, adapter }) {
        const videoUrl = node.data.outputs?.video?.url ?? "demo://video.mp4";
        const mode =
          args.mode === "last" || args.mode === "timestamp"
            ? args.mode
            : "first";
        let frameUrl = videoUrl;
        if (adapter?.mediaProcess?.extractFrame) {
          const asset = await adapter.mediaProcess.extractFrame({
            sourceUrl: videoUrl,
            position: mode,
            ...(typeof args.timestampSec === "number"
              ? { timestampSec: args.timestampSec }
              : {}),
          });
          frameUrl = asset.url;
        }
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

export function VideoNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const outputs = useNodeOutputs(store, id);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mediaAvailable, setMediaAvailable] = useState(false);

  const videoOutput = outputs.video ?? resolvedInputs.byHandle.in?.[0]?.output;
  const videoUrl = videoOutput?.url;
  const params = data.params ?? {};
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const modelId =
    typeof params.modelId === "string" ? params.modelId : "demo-video-motion";

  useEffect(() => {
    setMediaAvailable(Boolean(adapter?.mediaProcess));
  }, [adapter]);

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
    const sourceUrl = videoUrl ?? "demo://video.mp4";
    const currentSec = videoRef.current?.currentTime ?? 0;
    let frameUrl = `demo://frame/${id}-${mode}.png`;

    if (adapter?.mediaProcess?.extractFrame) {
      const asset = await adapter.mediaProcess.extractFrame({
        sourceUrl,
        position: mode,
        ...(mode === "timestamp" ? { timestampSec: currentSec } : {}),
      });
      frameUrl = asset.url;
    }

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
    const scenes = await adapter.mediaProcess.detectScenes({
      sourceUrl: videoUrl,
    });
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { data: { scenes } },
    });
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
      icon={<Film size={13} />}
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
          <div className="kfc-empty-media">暂无视频</div>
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
            <button
              type="button"
              className="kfc-btn"
              onClick={() => void captureFrame("first")}
            >
              <Camera size={11} /> 首帧
            </button>
            <button
              type="button"
              className="kfc-btn"
              onClick={() => void captureFrame("last")}
            >
              <Camera size={11} /> 尾帧
            </button>
            <button
              type="button"
              className="kfc-btn"
              onClick={() => void captureFrame("timestamp")}
            >
              <Camera size={11} /> 当前帧
            </button>
          </div>

          {mediaAvailable ? (
            <div className="kfc-action-row">
              <button
                type="button"
                className="kfc-btn"
                onClick={() => void handleDetectScenes()}
              >
                <Clapperboard size={11} /> 拉片分析
              </button>
              <button
                type="button"
                className="kfc-btn"
                onClick={() => void handleExtractAudio()}
              >
                <Music size={11} /> 分离音轨
              </button>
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
}
