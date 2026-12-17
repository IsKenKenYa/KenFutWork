import {
  useCanvasEngine,
  useNodeInputs,
  useNodeOutputs,
} from "@kenfut/canvas/engine";
import type { CanvasNodeData } from "@kenfut/canvas/schema";
import { Handle, type NodeProps, Position } from "@xyflow/react";
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Film,
  Layers,
  Sun,
} from "lucide-react";
import { useMemo, useState, useSyncExternalStore } from "react";
import { computeSunLighting, Previs3DRenderer } from "../renderer/index.js";
import type { Previs3DScene } from "../schema/index.js";
import { PrevisViewport } from "./PrevisViewport.js";
import {
  exportStoryboardToCanvas,
  readSceneFromNode,
  uploadRenderedFrameAsset,
  writeSceneToNodeCommand,
} from "./scene-store-helpers.js";

export function Previs3DNodeCard(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, registry, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);
  const liveOutputs = useNodeOutputs(store, id);

  const [viewMode, setViewMode] = useState<"camera" | "director">("camera");
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const focusedNodeId = useSyncExternalStore(
    store.subscribe,
    () => store.getState().focusedNodeId,
    () => store.getState().focusedNodeId,
  );
  const expanded = data.expanded ?? focusedNodeId === id;
  const nodeRecord = useSyncExternalStore(
    store.subscribe,
    () => store.getState().document.nodes.find((n) => n.id === id),
    () => store.getState().document.nodes.find((n) => n.id === id),
  );
  const scene: Previs3DScene = useMemo(
    () =>
      readSceneFromNode(
        nodeRecord ?? {
          id,
          type: "previs3d",
          position: { x: 0, y: 0 },
          data,
        },
      ),
    [nodeRecord, id, data],
  );

  const activeCamera = useMemo(
    () =>
      scene.cameras.find((c) => c.id === scene.activeCameraId) ??
      scene.cameras[0],
    [scene.cameras, scene.activeCameraId],
  );

  const activeShot = useMemo(
    () =>
      scene.shots.find((s) => s.id === scene.activeShotId) ?? scene.shots[0],
    [scene.shots, scene.activeShotId],
  );

  const sunLighting = useMemo(
    () => computeSunLighting(scene.lighting),
    [scene.lighting],
  );

  const previewUrl = liveOutputs.frames?.url;
  const label =
    typeof data.label === "string" && data.label ? data.label : scene.title;
  const sunHours = scene.lighting.timeOfDayHours ?? 14.5;

  const updateScene = (nextScene: Previs3DScene) => {
    const current = nodeRecord ?? {
      id,
      type: "previs3d",
      position: { x: 0, y: 0 },
      data,
    };
    store.getState().dispatch(writeSceneToNodeCommand(current, nextScene));
  };

  const toggleExpanded = () => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { expanded: !expanded },
    });
  };

  const handleSelectCamera = (cameraId: string) => {
    updateScene({
      ...scene,
      activeCameraId: cameraId,
    });
  };

  const handleSelectShot = (shotId: string, cameraId: string) => {
    updateScene({
      ...scene,
      activeShotId: shotId,
      activeCameraId: cameraId,
    });
  };

  const handleSunTimeChange = (hours: number) => {
    updateScene({
      ...scene,
      lighting: {
        ...scene.lighting,
        timeOfDayHours: hours,
      },
    });
  };

  const handleRenderPreview = async () => {
    const renderer = new Previs3DRenderer();
    try {
      const frame = renderer.renderShotFrame(
        scene,
        activeShot?.id ?? activeCamera?.id,
        { width: 480, height: 270 },
      );
      const uploaded = await uploadRenderedFrameAsset({
        ...(adapter ? { adapter } : {}),
        canvasId: store.getState().document.id ?? "canvas",
        nodeId: id,
        fileName: `${frame.shotNumber.toLowerCase()}-preview.png`,
        dataUrl: frame.dataUrl,
      });
      store.getState().dispatch({
        type: "setNodeOutput",
        nodeId: id,
        status: "succeeded",
        outputs: {
          ...liveOutputs,
          frames: {
            id: `${id}-preview-${Date.now().toString(36)}`,
            kind: "image",
            url: uploaded.url,
            ...(uploaded.assetId ? { assetId: uploaded.assetId } : {}),
            mimeType: "image/png",
            label: `${frame.shotNumber} ${activeCamera?.shotSize ?? "MS"}`,
            createdAt: new Date().toISOString(),
          },
        },
      });
    } finally {
      renderer.dispose();
    }
  };

  const handleExportStoryboard = async () => {
    const exported = await exportStoryboardToCanvas({
      store,
      ...(registry ? { registry } : {}),
      ...(adapter ? { adapter } : {}),
      nodeId: id,
      scene,
    });
    setExportMessage(`${exported.createdImageNodeIds.length} 镜 + EDL`);
  };

  return (
    <div
      data-testid={`previs3d-node-${id}`}
      className={selected ? "kfc-node kfc-node--selected" : "kfc-node"}
      style={{
        width: expanded ? "492px" : "296px",
        maxWidth: expanded ? "520px" : "320px",
        background: "var(--kfc-surface, #181b24)",
        border: selected
          ? "1px solid var(--kfc-border-active, #60a5fa)"
          : "1px solid var(--kfc-border, #2c3347)",
        borderRadius: "12px",
        color: "var(--kfc-text, #f1f5f9)",
        fontSize: "12px",
      }}
    >
      <div
        className="kfc-node__header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          padding: "8px 10px",
          borderBottom: "1px solid var(--kfc-border, #2c3347)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <Clapperboard size={14} />
          <span className="kfc-node__title" style={{ fontWeight: 600 }}>
            {label}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <span
            data-testid={`previs3d-camera-badge-${id}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              fontSize: "10px",
              padding: "2px 6px",
              borderRadius: "999px",
              background: "rgba(56, 189, 248, 0.16)",
              color: "#38bdf8",
            }}
          >
            <Camera size={11} /> {scene.cameras.length} 机位
          </span>

          <button
            type="button"
            data-testid={`previs3d-expand-toggle-${id}`}
            onClick={toggleExpanded}
            aria-label={expanded ? "Collapse Previs3D" : "Expand Previs3D"}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "2px",
              padding: "2px 6px",
              borderRadius: "6px",
              border: "1px solid var(--kfc-border, #2c3347)",
              background: "var(--kfc-surface-elevated, #202534)",
              color: "var(--kfc-text, #f1f5f9)",
              cursor: "pointer",
              fontSize: "11px",
            }}
          >
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {expanded ? "收起" : "展开"}
          </button>
        </div>
      </div>

      <div style={{ padding: "10px" }}>
        {!expanded ? (
          <button
            type="button"
            data-testid={`previs3d-collapsed-preview-${id}`}
            onClick={toggleExpanded}
            style={{
              display: "block",
              width: "100%",
              padding: 0,
              border: "1px solid var(--kfc-border, #2c3347)",
              borderRadius: "8px",
              background: "var(--kfc-bg, #0f1117)",
              color: "inherit",
              overflow: "hidden",
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            {previewUrl ? (
              <img
                src={previewUrl}
                alt={label}
                style={{
                  display: "block",
                  width: "100%",
                  height: "132px",
                  objectFit: "cover",
                }}
              />
            ) : (
              <PrevisViewport
                scene={scene}
                {...(activeCamera ? { activeCameraId: activeCamera.id } : {})}
                timeSec={activeShot?.startTimeSec ?? 0}
                width={274}
                height={132}
                viewMode="camera"
              />
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "6px 8px",
                fontSize: "11px",
                color: "var(--kfc-text-muted, #94a3b8)",
              }}
            >
              <span>
                {activeCamera
                  ? `${activeCamera.name} · ${activeCamera.focalLengthMm}mm`
                  : "未选机位"}
              </span>
              <span>{scene.shots.length} 镜</span>
            </div>
          </button>
        ) : (
          <div
            data-testid={`previs3d-expanded-panel-${id}`}
            style={{ display: "flex", flexDirection: "column", gap: "10px" }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "6px",
              }}
            >
              <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                {scene.cameras.map((cam) => {
                  const isActive = cam.id === activeCamera?.id;
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      data-testid={`previs3d-cam-${cam.id}`}
                      onClick={() => handleSelectCamera(cam.id)}
                      style={{
                        padding: "3px 8px",
                        borderRadius: "6px",
                        border: isActive
                          ? "1px solid #f59e0b"
                          : "1px solid var(--kfc-border, #2c3347)",
                        background: isActive
                          ? "rgba(245, 158, 11, 0.2)"
                          : "var(--kfc-surface-elevated, #202534)",
                        color: isActive
                          ? "#fbbf24"
                          : "var(--kfc-text, #f1f5f9)",
                        cursor: "pointer",
                        fontSize: "11px",
                      }}
                    >
                      {cam.name} {cam.focalLengthMm}mm
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                data-testid={`previs3d-viewmode-${id}`}
                onClick={() =>
                  setViewMode((prev) =>
                    prev === "camera" ? "director" : "camera",
                  )
                }
                style={{
                  padding: "3px 8px",
                  borderRadius: "6px",
                  border: "1px solid var(--kfc-border, #2c3347)",
                  background: "var(--kfc-surface-elevated, #202534)",
                  color: "var(--kfc-text-muted, #94a3b8)",
                  cursor: "pointer",
                  fontSize: "11px",
                }}
              >
                {viewMode === "camera" ? "机位视角" : "导演全景"}
              </button>
            </div>

            <PrevisViewport
              scene={scene}
              {...(activeCamera ? { activeCameraId: activeCamera.id } : {})}
              timeSec={activeShot?.startTimeSec ?? 0}
              width={468}
              height={220}
              viewMode={viewMode}
            />

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "6px 8px",
                borderRadius: "8px",
                background: "var(--kfc-surface-elevated, #202534)",
              }}
            >
              <Sun size={14} color="#fbbf24" />
              <span style={{ fontSize: "11px", minWidth: "44px" }}>
                {Math.floor(sunHours)}:
                {String(Math.round((sunHours % 1) * 60)).padStart(2, "0")}
              </span>
              <input
                type="range"
                data-testid={`previs3d-sun-slider-${id}`}
                aria-label="Sun Time"
                min={0}
                max={24}
                step={0.25}
                value={sunHours}
                onChange={(event) =>
                  handleSunTimeChange(Number.parseFloat(event.target.value))
                }
                style={{ flex: 1 }}
              />
              <span
                data-testid={`previs3d-sun-phase-${id}`}
                style={{
                  fontSize: "10px",
                  color: "var(--kfc-text-muted, #94a3b8)",
                }}
              >
                {sunLighting.phase} · {sunLighting.sunAltitudeDeg}°
              </span>
            </div>

            <div
              data-testid={`previs3d-shot-list-${id}`}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                maxHeight: "120px",
                overflowY: "auto",
              }}
            >
              {scene.shots.map((shot) => {
                const cam = scene.cameras.find((c) => c.id === shot.cameraId);
                const isShotActive = shot.id === activeShot?.id;
                return (
                  <button
                    key={shot.id}
                    type="button"
                    data-testid={`previs3d-shot-${shot.id}`}
                    onClick={() => handleSelectShot(shot.id, shot.cameraId)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      padding: "5px 8px",
                      borderRadius: "6px",
                      border: isShotActive
                        ? "1px solid var(--kfc-border-active, #60a5fa)"
                        : "1px solid var(--kfc-border, #2c3347)",
                      background: isShotActive
                        ? "rgba(59, 130, 246, 0.16)"
                        : "var(--kfc-bg, #0f1117)",
                      color: "var(--kfc-text, #f1f5f9)",
                      cursor: "pointer",
                      fontSize: "11px",
                      textAlign: "left",
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>
                      {shot.shotNumber} {shot.title ?? cam?.name ?? ""}
                    </span>
                    <span style={{ color: "var(--kfc-text-muted, #94a3b8)" }}>
                      {cam?.shotSize ?? "MS"} · {shot.durationSec}s
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
              }}
            >
              <button
                type="button"
                data-testid={`previs3d-render-preview-${id}`}
                onClick={() => void handleRenderPreview()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "5px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  border: "1px solid var(--kfc-border, #2c3347)",
                  background: "var(--kfc-surface-elevated, #202534)",
                  color: "var(--kfc-text, #f1f5f9)",
                  cursor: "pointer",
                  fontSize: "11px",
                }}
              >
                <Film size={13} /> 渲染关键帧
              </button>

              <button
                type="button"
                data-testid={`previs3d-export-canvas-${id}`}
                onClick={() => void handleExportStoryboard()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "5px",
                  padding: "6px 12px",
                  borderRadius: "8px",
                  border: "1px solid var(--kfc-accent, #3b82f6)",
                  background: "var(--kfc-accent, #3b82f6)",
                  color: "#ffffff",
                  cursor: "pointer",
                  fontSize: "11px",
                  fontWeight: 600,
                }}
              >
                <Layers size={13} /> 导出分镜画布
              </button>
            </div>

            {exportMessage ? (
              <div
                data-testid={`previs3d-export-status-${id}`}
                style={{ fontSize: "11px", color: "#22c55e" }}
              >
                {exportMessage}
              </div>
            ) : null}

            {resolvedInputs.references.length > 0 ? (
              <div
                style={{
                  fontSize: "10px",
                  color: "var(--kfc-text-muted, #94a3b8)",
                }}
              >
                上游参考 {resolvedInputs.references.length}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div
        className="kfc-node__ports"
        style={{
          display: "flex",
          justifyContent: "space-between",
          padding: "4px 10px 8px",
          fontSize: "10px",
          color: "var(--kfc-text-muted, #94a3b8)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          <div style={{ position: "relative", paddingLeft: "8px" }}>
            <Handle
              id="script"
              type="target"
              position={Position.Left}
              className="kfc-handle"
              data-port-type="text"
            />
            <span>剧本</span>
          </div>
          <div style={{ position: "relative", paddingLeft: "8px" }}>
            <Handle
              id="refs"
              type="target"
              position={Position.Left}
              className="kfc-handle"
              data-port-type="image"
            />
            <span>参考</span>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: "4px",
          }}
        >
          <div style={{ position: "relative", paddingRight: "8px" }}>
            <span>场景</span>
            <Handle
              id="scene3d"
              type="source"
              position={Position.Right}
              className="kfc-handle"
              data-port-type="scene3d"
            />
          </div>
          <div style={{ position: "relative", paddingRight: "8px" }}>
            <span>分镜</span>
            <Handle
              id="frames"
              type="source"
              position={Position.Right}
              className="kfc-handle"
              data-port-type="image"
            />
          </div>
          <div style={{ position: "relative", paddingRight: "8px" }}>
            <span>EDL</span>
            <Handle
              id="edl"
              type="source"
              position={Position.Right}
              className="kfc-handle"
              data-port-type="text"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
