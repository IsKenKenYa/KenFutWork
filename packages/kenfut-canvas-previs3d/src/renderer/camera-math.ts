import type {
  AspectRatio,
  BlockingKeyframe,
  CharacterPose,
  PrevisCamera,
  PrevisCharacter,
  Vector3,
} from "../schema/index.js";

const ASPECT_RATIO_MAP: Record<AspectRatio, number> = {
  "16:9": 16 / 9,
  "2.39:1": 2.39,
  "1.85:1": 1.85,
  "4:3": 4 / 3,
  "9:16": 9 / 16,
};

export function aspectRatioToNumber(ratio: AspectRatio): number {
  return ASPECT_RATIO_MAP[ratio] ?? 16 / 9;
}

/**
 * 将全画幅焦段（mm）转换为 Three.js 所需的垂直视场角（度）。
 * 竖屏画幅以长边作为 sensorWidthMm 基准，确保焦段视角与真实摄影机一致。
 */
export function focalLengthToVerticalFovDeg(
  focalLengthMm: number,
  sensorWidthMm = 36,
  aspect = 16 / 9,
): number {
  const safeFocal = Math.max(8, Math.min(300, focalLengthMm));
  const safeSensor = Math.max(10, sensorWidthMm);
  const safeAspect = Math.max(0.25, aspect);
  const frameHeightMm = safeAspect >= 1 ? safeSensor / safeAspect : safeSensor;
  const fovRad = 2 * Math.atan(frameHeightMm / (2 * safeFocal));
  const fovDeg = (fovRad * 180) / Math.PI;
  return Number(Math.max(5, Math.min(130, fovDeg)).toFixed(2));
}

export function lerpNumber(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep01(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

export function lerpVector3(a: Vector3, b: Vector3, t: number): Vector3 {
  return {
    x: lerpNumber(a.x, b.x, t),
    y: lerpNumber(a.y, b.y, t),
    z: lerpNumber(a.z, b.z, t),
  };
}

export function interpolateAngleDeg(a: number, b: number, t: number): number {
  const delta = ((((b - a) % 360) + 540) % 360) - 180;
  return a + delta * t;
}

export interface EvaluatedCameraState {
  position: Vector3;
  target: Vector3;
  focalLengthMm: number;
  rollDeg: number;
  aspect: number;
  fovDeg: number;
}

export function evaluateCameraAtTime(
  camera: PrevisCamera,
  timeSec = 0,
): EvaluatedCameraState {
  const aspect = aspectRatioToNumber(camera.aspectRatio);
  const keyframes = camera.keyframes
    ? camera.keyframes.slice().sort((a, b) => a.timeSec - b.timeSec)
    : [];

  if (keyframes.length === 0) {
    return {
      position: { ...camera.position },
      target: { ...camera.target },
      focalLengthMm: camera.focalLengthMm,
      rollDeg: camera.rollDeg,
      aspect,
      fovDeg: focalLengthToVerticalFovDeg(
        camera.focalLengthMm,
        camera.sensorWidthMm,
        aspect,
      ),
    };
  }

  const first = keyframes[0];
  const last = keyframes[keyframes.length - 1];
  if (!first || !last) {
    return evaluateCameraAtTime({ ...camera, keyframes: undefined }, timeSec);
  }

  if (timeSec <= first.timeSec) {
    const focal = first.focalLengthMm ?? camera.focalLengthMm;
    return {
      position: { ...first.position },
      target: { ...first.target },
      focalLengthMm: focal,
      rollDeg: first.rollDeg ?? camera.rollDeg,
      aspect,
      fovDeg: focalLengthToVerticalFovDeg(focal, camera.sensorWidthMm, aspect),
    };
  }

  if (timeSec >= last.timeSec) {
    const focal = last.focalLengthMm ?? camera.focalLengthMm;
    return {
      position: { ...last.position },
      target: { ...last.target },
      focalLengthMm: focal,
      rollDeg: last.rollDeg ?? camera.rollDeg,
      aspect,
      fovDeg: focalLengthToVerticalFovDeg(focal, camera.sensorWidthMm, aspect),
    };
  }

  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const prev = keyframes[i];
    const next = keyframes[i + 1];
    if (!prev || !next) continue;
    if (timeSec >= prev.timeSec && timeSec <= next.timeSec) {
      const span = Math.max(1e-6, next.timeSec - prev.timeSec);
      const rawT = (timeSec - prev.timeSec) / span;
      const t = next.easing === "linear" ? rawT : smoothstep01(rawT);
      const prevFocal = prev.focalLengthMm ?? camera.focalLengthMm;
      const nextFocal = next.focalLengthMm ?? camera.focalLengthMm;
      const prevRoll = prev.rollDeg ?? camera.rollDeg;
      const nextRoll = next.rollDeg ?? camera.rollDeg;
      const focalLengthMm = lerpNumber(prevFocal, nextFocal, t);
      return {
        position: lerpVector3(prev.position, next.position, t),
        target: lerpVector3(prev.target, next.target, t),
        focalLengthMm,
        rollDeg: lerpNumber(prevRoll, nextRoll, t),
        aspect,
        fovDeg: focalLengthToVerticalFovDeg(
          focalLengthMm,
          camera.sensorWidthMm,
          aspect,
        ),
      };
    }
  }

  return evaluateCameraAtTime({ ...camera, keyframes: undefined }, timeSec);
}

export interface EvaluatedCharacterState {
  position: Vector3;
  facingDeg: number;
  pose: CharacterPose;
}

export function evaluateCharacterAtTime(
  character: PrevisCharacter,
  timeSec = 0,
): EvaluatedCharacterState {
  const path: BlockingKeyframe[] = character.blockingPath
    ? character.blockingPath.slice().sort((a, b) => a.timeSec - b.timeSec)
    : [];

  if (path.length === 0) {
    return {
      position: { ...character.position },
      facingDeg: character.facingDeg,
      pose: character.pose,
    };
  }

  const first = path[0];
  const last = path[path.length - 1];
  if (!first || !last) {
    return {
      position: { ...character.position },
      facingDeg: character.facingDeg,
      pose: character.pose,
    };
  }

  if (timeSec <= first.timeSec) {
    return {
      position: { ...first.position },
      facingDeg: first.facingDeg ?? character.facingDeg,
      pose: first.pose ?? character.pose,
    };
  }

  if (timeSec >= last.timeSec) {
    return {
      position: { ...last.position },
      facingDeg: last.facingDeg ?? character.facingDeg,
      pose: last.pose ?? character.pose,
    };
  }

  for (let i = 0; i < path.length - 1; i += 1) {
    const prev = path[i];
    const next = path[i + 1];
    if (!prev || !next) continue;
    const holdUntil = prev.timeSec + (prev.stopSec ?? 0);
    if (timeSec >= prev.timeSec && timeSec <= next.timeSec) {
      if (timeSec <= holdUntil) {
        return {
          position: { ...prev.position },
          facingDeg: prev.facingDeg ?? character.facingDeg,
          pose: prev.pose ?? character.pose,
        };
      }
      const span = Math.max(1e-6, next.timeSec - holdUntil);
      const t = Math.max(0, Math.min(1, (timeSec - holdUntil) / span));
      return {
        position: lerpVector3(prev.position, next.position, t),
        facingDeg: interpolateAngleDeg(
          prev.facingDeg ?? character.facingDeg,
          next.facingDeg ?? character.facingDeg,
          t,
        ),
        pose: t < 0.85 ? "walk" : (next.pose ?? character.pose),
      };
    }
  }

  return {
    position: { ...character.position },
    facingDeg: character.facingDeg,
    pose: character.pose,
  };
}

export interface CameraBasis {
  forward: Vector3;
  right: Vector3;
  up: Vector3;
  distance: number;
}

export function computeCameraLookBasis(
  position: Vector3,
  target: Vector3,
): CameraBasis {
  const dx = target.x - position.x;
  const dy = target.y - position.y;
  const dz = target.z - position.z;
  const distance = Math.hypot(dx, dy, dz) || 1;
  const forward: Vector3 = {
    x: dx / distance,
    y: dy / distance,
    z: dz / distance,
  };

  // 世界向上轴为 (0, 1, 0)；当机位垂直俯仰时退化到 (0, 0, -1)。
  const worldUp: Vector3 =
    Math.abs(forward.y) > 0.99 ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 };

  // right = normalize(forward x worldUp)
  const rx = forward.y * worldUp.z - forward.z * worldUp.y;
  const ry = forward.z * worldUp.x - forward.x * worldUp.z;
  const rz = forward.x * worldUp.y - forward.y * worldUp.x;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const right: Vector3 = { x: rx / rLen, y: ry / rLen, z: rz / rLen };

  // up = right x forward
  const up: Vector3 = {
    x: right.y * forward.z - right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y - right.y * forward.x,
  };

  return { forward, right, up, distance };
}
