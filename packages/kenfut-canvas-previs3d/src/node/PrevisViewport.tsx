import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  buildPrevisThreeScene,
  buildThreeCamera,
  computeSunLighting,
  evaluateCameraAtTime,
  evaluateCharacterAtTime,
  isWebGLAvailable,
} from "../renderer/index.js";
import type { Previs3DScene } from "../schema/index.js";

export interface PrevisViewportProps {
  scene: Previs3DScene;
  activeCameraId?: string;
  timeSec?: number;
  width?: number;
  height?: number;
  viewMode?: "camera" | "director";
}

export function PrevisViewport(props: PrevisViewportProps) {
  const {
    scene,
    activeCameraId,
    timeSec = 0,
    width = 460,
    height = 250,
    viewMode = "camera",
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [orbitOffset, setOrbitOffset] = useState({
    yaw: 0,
    pitch: 0.25,
    zoom: 1,
  });
  const dragRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });

  const webglSupported = useMemo(() => isWebGLAvailable(), []);
  const selectedCamera = useMemo(
    () =>
      scene.cameras.find(
        (c) => c.id === (activeCameraId ?? scene.activeCameraId),
      ) ?? scene.cameras[0],
    [scene.cameras, activeCameraId, scene.activeCameraId],
  );
  const sunLighting = useMemo(
    () => computeSunLighting(scene.lighting),
    [scene.lighting],
  );

  useEffect(() => {
    if (!webglSupported) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        preserveDrawingBuffer: true,
      });
      renderer.setSize(width, height, false);
      renderer.shadowMap.enabled = true;
    } catch {
      return;
    }

    const built = buildPrevisThreeScene(scene, {
      timeSec,
      includeCameraHelpers: viewMode === "director",
    });

    let camera: THREE.PerspectiveCamera;
    if (viewMode === "director" || !selectedCamera) {
      camera = new THREE.PerspectiveCamera(
        45,
        width / Math.max(1, height),
        0.1,
        500,
      );
      const radius = 14 * orbitOffset.zoom;
      const yaw = orbitOffset.yaw + 0.55;
      const pitch = Math.max(0.1, Math.min(1.3, orbitOffset.pitch));
      camera.position.set(
        Math.sin(yaw) * Math.cos(pitch) * radius,
        Math.sin(pitch) * radius + 1.5,
        Math.cos(yaw) * Math.cos(pitch) * radius,
      );
      camera.lookAt(0, 1, 0);
    } else {
      camera = buildThreeCamera(
        selectedCamera,
        timeSec,
        width / Math.max(1, height),
      );
    }

    renderer.render(built.scene, camera);

    return () => {
      built.dispose();
      renderer?.dispose();
    };
  }, [
    webglSupported,
    scene,
    selectedCamera,
    timeSec,
    width,
    height,
    viewMode,
    orbitOffset,
  ]);

  if (webglSupported) {
    return (
      <div
        data-testid="previs3d-viewport-webgl"
        style={{
          position: "relative",
          width: `${width}px`,
          height: `${height}px`,
          borderRadius: "8px",
          overflow: "hidden",
          border: "1px solid var(--kfc-border, #2c3347)",
        }}
        onPointerDown={(event) => {
          dragRef.current = {
            x: event.clientX,
            y: event.clientY,
            active: true,
          };
        }}
        onPointerMove={(event) => {
          if (!dragRef.current.active) return;
          const dx = event.clientX - dragRef.current.x;
          const dy = event.clientY - dragRef.current.y;
          dragRef.current.x = event.clientX;
          dragRef.current.y = event.clientY;
          setOrbitOffset((prev) => ({
            ...prev,
            yaw: prev.yaw - dx * 0.01,
            pitch: Math.max(0.08, Math.min(1.35, prev.pitch + dy * 0.01)),
          }));
        }}
        onPointerUp={() => {
          dragRef.current.active = false;
        }}
        onWheel={(event) => {
          event.stopPropagation();
          setOrbitOffset((prev) => ({
            ...prev,
            zoom: Math.max(
              0.35,
              Math.min(2.8, prev.zoom + event.deltaY * 0.001),
            ),
          }));
        }}
      >
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          style={{ display: "block", width: "100%", height: "100%" }}
        />
      </div>
    );
  }

  // 无 WebGL 环境（例如 jsdom 单测或无 GPU 容器）使用轻量 SVG 舞台俯视投影视图。
  const scale = 12;
  const cx = width / 2;
  const cy = height / 2;
  const evalCam = selectedCamera
    ? evaluateCameraAtTime(selectedCamera, timeSec)
    : null;

  return (
    <div
      data-testid="previs3d-viewport-fallback"
      style={{
        position: "relative",
        width: `${width}px`,
        height: `${height}px`,
        borderRadius: "8px",
        overflow: "hidden",
        background: sunLighting.skyColor,
        border: "1px solid var(--kfc-border, #2c3347)",
      }}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ display: "block" }}
      >
        <title>Previs 3D Stage Viewport</title>
        {[-12, -8, -4, 0, 4, 8, 12].map((gridCoord) => (
          <g key={gridCoord}>
            <line
              x1={cx + gridCoord * scale}
              y1={12}
              x2={cx + gridCoord * scale}
              y2={height - 12}
              stroke="#334155"
              strokeWidth={gridCoord === 0 ? 1.5 : 0.7}
            />
            <line
              x1={12}
              y1={cy + gridCoord * scale}
              x2={width - 12}
              y2={cy + gridCoord * scale}
              stroke="#334155"
              strokeWidth={gridCoord === 0 ? 1.5 : 0.7}
            />
          </g>
        ))}

        {scene.props.map((prop) => {
          const w = (prop.dimensions?.width ?? 1.5) * prop.scale.x * scale;
          const d = (prop.dimensions?.depth ?? 1.5) * prop.scale.z * scale;
          const px = cx + prop.position.x * scale - w / 2;
          const py = cy + prop.position.z * scale - d / 2;
          return (
            <rect
              key={prop.id}
              x={px}
              y={py}
              width={Math.max(6, w)}
              height={Math.max(6, d)}
              fill={prop.color ?? "#cbd5e1"}
              fillOpacity={0.72}
              stroke="#94a3b8"
              strokeWidth={1}
              rx={2}
            />
          );
        })}

        {scene.characters.map((char) => {
          const st = evaluateCharacterAtTime(char, timeSec);
          const x = cx + st.position.x * scale;
          const y = cy + st.position.z * scale;
          const rad = (st.facingDeg * Math.PI) / 180;
          return (
            <g key={char.id}>
              <circle
                cx={x}
                cy={y}
                r={7}
                fill={char.color ?? "#60a5fa"}
                stroke="#f8fafc"
                strokeWidth={1.5}
              />
              <line
                x1={x}
                y1={y}
                x2={x + Math.sin(rad) * 14}
                y2={y + Math.cos(rad) * 14}
                stroke="#f8fafc"
                strokeWidth={1.5}
              />
            </g>
          );
        })}

        {evalCam ? (
          <g>
            <line
              x1={cx + evalCam.position.x * scale}
              y1={cy + evalCam.position.z * scale}
              x2={cx + evalCam.target.x * scale}
              y2={cy + evalCam.target.z * scale}
              stroke="#f59e0b"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
            <circle
              cx={cx + evalCam.position.x * scale}
              cy={cy + evalCam.position.z * scale}
              r={5}
              fill="#f59e0b"
            />
          </g>
        ) : null}
      </svg>

      <div
        style={{
          position: "absolute",
          left: "8px",
          bottom: "6px",
          fontSize: "10px",
          color: "#cbd5e1",
          background: "rgba(15, 23, 42, 0.72)",
          padding: "2px 6px",
          borderRadius: "4px",
        }}
      >
        {selectedCamera
          ? `${selectedCamera.name} · ${selectedCamera.focalLengthMm}mm · ${selectedCamera.shotSize}`
          : "Director View"}
      </div>
    </div>
  );
}
