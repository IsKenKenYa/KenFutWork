import * as THREE from "three";
import type {
  Previs3DScene,
  PrevisCamera,
  PrevisShot,
  Vector3,
} from "../schema/index.js";
import { aspectRatioToNumber, evaluateCameraAtTime } from "./camera-math.js";
import {
  composeRgbaGrid2x2,
  encodeRgbaToPngDataUrl,
  renderFallbackRgbaBuffer,
} from "./png-encoder.js";
import { buildPrevisThreeScene, buildThreeCamera } from "./scene-builder.js";

export type RenderBackendMode = "webgl" | "fallback";

export interface ShotRenderOptions {
  width?: number;
  height?: number;
  timeSec?: number;
}

export interface RenderedFrameResult {
  shotId: string;
  shotNumber: string;
  cameraId: string;
  width: number;
  height: number;
  dataUrl: string;
  blob: Blob;
  mode: RenderBackendMode;
}

export interface FourViewSheetResult {
  shotId: string;
  shotNumber: string;
  cameraId: string;
  width: number;
  height: number;
  dataUrl: string;
  blob: Blob;
  views: ["front", "right", "back", "left"];
  mode: RenderBackendMode;
}

export function isWebGLAvailable(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ??
      canvas.getContext("webgl") ??
      canvas.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

function resolveShotAndCamera(
  scene: Previs3DScene,
  shotOrCameraId?: string,
): { shot: PrevisShot | undefined; camera: PrevisCamera } {
  const shot = shotOrCameraId
    ? scene.shots.find((s) => s.id === shotOrCameraId)
    : (scene.shots.find((s) => s.id === scene.activeShotId) ?? scene.shots[0]);

  const targetCameraId =
    shot?.cameraId ?? shotOrCameraId ?? scene.activeCameraId;
  const camera =
    (targetCameraId
      ? scene.cameras.find((c) => c.id === targetCameraId)
      : undefined) ?? scene.cameras[0];

  if (camera) {
    return { shot, camera };
  }

  return {
    shot,
    camera: {
      id: "fallback-cam",
      name: "Default Camera",
      focalLengthMm: 35,
      sensorWidthMm: 36,
      aspectRatio: "16:9",
      shotSize: "WS",
      position: { x: 0, y: 3, z: 9 },
      target: { x: 0, y: 1, z: 0 },
      rollDeg: 0,
      showFrustum: true,
      frustumNear: 0.3,
      frustumFar: 16,
    },
  };
}

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.slice(5, comma) : "image/png;base64";
  const mime = header.split(";")[0] || "image/png";
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes.buffer], { type: mime });
}

export class Previs3DRenderer {
  private webglRenderer: THREE.WebGLRenderer | null = null;
  private webglCanvas: HTMLCanvasElement | null = null;
  private webglChecked = false;

  private ensureWebGLRenderer(
    width: number,
    height: number,
  ): THREE.WebGLRenderer | null {
    if (!this.webglChecked) {
      this.webglChecked = true;
      if (isWebGLAvailable()) {
        try {
          this.webglCanvas = document.createElement("canvas");
          this.webglRenderer = new THREE.WebGLRenderer({
            canvas: this.webglCanvas,
            antialias: true,
            preserveDrawingBuffer: true,
          });
          this.webglRenderer.shadowMap.enabled = true;
        } catch {
          this.webglRenderer = null;
          this.webglCanvas = null;
        }
      }
    }

    if (this.webglRenderer) {
      this.webglRenderer.setSize(width, height, false);
    }
    return this.webglRenderer;
  }

  private renderViewRgbaOrDataUrl(options: {
    previs: Previs3DScene;
    camera: PrevisCamera;
    width: number;
    height: number;
    timeSec: number;
    positionOverride?: Vector3;
    targetOverride?: Vector3;
  }): {
    mode: RenderBackendMode;
    dataUrl: string;
    blob: Blob;
    rgba?: Uint8Array;
  } {
    const {
      previs,
      camera,
      width,
      height,
      timeSec,
      positionOverride,
      targetOverride,
    } = options;
    const evaluated = evaluateCameraAtTime(camera, timeSec);
    const camPos = positionOverride ?? evaluated.position;
    const camTarget = targetOverride ?? evaluated.target;
    const renderer = this.ensureWebGLRenderer(width, height);

    if (renderer && this.webglCanvas) {
      const built = buildPrevisThreeScene(previs, {
        timeSec,
        includeCameraHelpers: false,
      });
      try {
        const effectiveCamera = buildThreeCamera(
          {
            ...camera,
            position: camPos,
            target: camTarget,
          },
          0,
          width / Math.max(1, height),
        );
        renderer.render(built.scene, effectiveCamera);
        const gl = renderer.getContext();
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        // WebGL readPixels 为自底向上行序，翻转为标准自顶向下 RGBA 供四视图拼图使用。
        const flipped = new Uint8Array(width * height * 4);
        const stride = width * 4;
        for (let y = 0; y < height; y += 1) {
          const srcRow = (height - 1 - y) * stride;
          flipped.set(pixels.subarray(srcRow, srcRow + stride), y * stride);
        }
        const dataUrl = this.webglCanvas.toDataURL("image/png");
        return {
          mode: "webgl",
          dataUrl,
          blob: dataUrlToBlob(dataUrl),
          rgba: flipped,
        };
      } finally {
        built.dispose();
      }
    }

    const rgba = renderFallbackRgbaBuffer({
      scene: previs,
      cameraPosition: camPos,
      cameraTarget: camTarget,
      focalLengthMm: evaluated.focalLengthMm,
      sensorWidthMm: camera.sensorWidthMm,
      width,
      height,
      timeSec,
    });
    const encoded = encodeRgbaToPngDataUrl(rgba, width, height);
    return {
      mode: "fallback",
      dataUrl: encoded.dataUrl,
      blob: encoded.blob,
      rgba,
    };
  }

  renderShotFrame(
    scene: Previs3DScene,
    shotOrCameraId?: string,
    options: ShotRenderOptions = {},
  ): RenderedFrameResult {
    const { shot, camera } = resolveShotAndCamera(scene, shotOrCameraId);
    const aspect = aspectRatioToNumber(camera.aspectRatio);
    const width = Math.max(64, Math.round(options.width ?? 480));
    const height = Math.max(
      64,
      Math.round(options.height ?? Math.round(width / aspect)),
    );
    const timeSec = options.timeSec ?? shot?.startTimeSec ?? 0;

    const rendered = this.renderViewRgbaOrDataUrl({
      previs: scene,
      camera,
      width,
      height,
      timeSec,
    });

    return {
      shotId: shot?.id ?? camera.id,
      shotNumber: shot?.shotNumber ?? "S01",
      cameraId: camera.id,
      width,
      height,
      dataUrl: rendered.dataUrl,
      blob: rendered.blob,
      mode: rendered.mode,
    };
  }

  renderFourViewSheet(
    scene: Previs3DScene,
    shotOrCameraId?: string,
    options: ShotRenderOptions = {},
  ): FourViewSheetResult {
    const { shot, camera } = resolveShotAndCamera(scene, shotOrCameraId);
    const aspect = aspectRatioToNumber(camera.aspectRatio);
    const cellW = Math.max(32, Math.round((options.width ?? 480) / 2));
    const cellH = Math.max(
      32,
      Math.round((options.height ?? Math.round((cellW * 2) / aspect)) / 2),
    );
    const timeSec = options.timeSec ?? shot?.startTimeSec ?? 0;
    const evaluated = evaluateCameraAtTime(camera, timeSec);
    const target = evaluated.target;
    const dx = evaluated.position.x - target.x;
    const dz = evaluated.position.z - target.z;
    const radius = Math.max(4, Math.hypot(dx, dz));
    const baseAngle = Math.atan2(dx, dz);
    const elevatedY = Math.max(2.6, evaluated.position.y + 1.4);

    const viewAngles: Array<number> = [
      baseAngle,
      baseAngle + Math.PI / 2,
      baseAngle + Math.PI,
      baseAngle - Math.PI / 2,
    ];

    const quads = viewAngles.map((angle) => {
      const pos: Vector3 = {
        x: target.x + Math.sin(angle) * radius,
        y: elevatedY,
        z: target.z + Math.cos(angle) * radius,
      };
      const view = this.renderViewRgbaOrDataUrl({
        previs: scene,
        camera,
        width: cellW,
        height: cellH,
        timeSec,
        positionOverride: pos,
        targetOverride: target,
      });
      return {
        rgba: view.rgba ?? new Uint8Array(cellW * cellH * 4),
        width: cellW,
        height: cellH,
        mode: view.mode,
      };
    });

    const [first, second, third, fourth] = quads;
    if (!first || !second || !third || !fourth) {
      throw new Error("Expected four rendered views for 2x2 sheet.");
    }
    const composed = composeRgbaGrid2x2([first, second, third, fourth], 4);
    const encoded = encodeRgbaToPngDataUrl(
      composed.rgba,
      composed.width,
      composed.height,
    );

    return {
      shotId: shot?.id ?? camera.id,
      shotNumber: shot?.shotNumber ?? "S01",
      cameraId: camera.id,
      width: composed.width,
      height: composed.height,
      dataUrl: encoded.dataUrl,
      blob: encoded.blob,
      views: ["front", "right", "back", "left"],
      mode: first.mode,
    };
  }

  renderAllShots(
    scene: Previs3DScene,
    options: ShotRenderOptions = {},
  ): RenderedFrameResult[] {
    if (scene.shots.length === 0) {
      return [this.renderShotFrame(scene, scene.activeCameraId, options)];
    }
    return scene.shots.map((shot) =>
      this.renderShotFrame(scene, shot.id, options),
    );
  }

  dispose(): void {
    if (this.webglRenderer) {
      this.webglRenderer.dispose();
      this.webglRenderer = null;
      this.webglCanvas = null;
    }
    this.webglChecked = false;
  }
}
