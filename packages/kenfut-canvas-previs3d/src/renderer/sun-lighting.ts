import * as SunCalc from "suncalc";
import type { PrevisLighting, Vector3 } from "../schema/index.js";

export type SkyPhase = "day" | "golden" | "twilight" | "night";

export interface ComputedSunLighting {
  date: Date;
  phase: SkyPhase;
  sunAltitudeDeg: number;
  sunAzimuthDeg: number;
  sunDirection: Vector3;
  sunPosition: Vector3;
  sunColor: string;
  sunIntensity: number;
  ambientColor: string;
  ambientIntensity: number;
  fillDirection: Vector3;
  fillColor: string;
  fillIntensity: number;
  skyColor: string;
  groundBounceColor: string;
  moonAltitudeDeg: number;
  moonAzimuthDeg: number;
  moonDirection: Vector3;
  moonIllumination: number;
  moonIntensity: number;
  moonColor: string;
}

const SUN_DISTANCE = 45;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * 将 SunCalc v2 的地平坐标（北=0°顺时针方位角、地平线仰角）转换为 Three.js Y-up 单位方向向量。
 * +X=东, -Z=北, +Y=天顶。
 */
export function horizontalAnglesToDirection(
  altitudeDeg: number,
  azimuthDeg: number,
): Vector3 {
  const alt = degToRad(altitudeDeg);
  const az = degToRad(azimuthDeg);
  const cosAlt = Math.cos(alt);
  return {
    x: cosAlt * Math.sin(az),
    y: Math.sin(alt),
    z: -cosAlt * Math.cos(az),
  };
}

function resolveEffectiveDate(lighting: PrevisLighting): Date {
  const baseMs = Date.parse(lighting.dateTime);
  const base = Number.isFinite(baseMs)
    ? new Date(baseMs)
    : new Date("2026-06-21T06:30:00.000Z");

  if (lighting.timeOfDayHours === undefined) {
    return base;
  }

  // 按经度估算时区小时偏移，使时间滑块 12:00 对应当地正午。
  const tzOffsetHours = Math.round(lighting.longitude / 15);
  const clampedHours = Math.max(0, Math.min(24, lighting.timeOfDayHours));
  const totalMinutes = Math.round(clampedHours * 60);
  const utcDate = new Date(
    Date.UTC(
      base.getUTCFullYear(),
      base.getUTCMonth(),
      base.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  utcDate.setUTCMinutes(totalMinutes - tzOffsetHours * 60);
  return utcDate;
}

function resolvePhase(
  altitudeDeg: number,
  preset: PrevisLighting["preset"],
): SkyPhase {
  if (preset === "night") return "night";
  if (preset === "dusk") return "twilight";
  if (preset === "golden") return "golden";
  if (preset === "noon" || preset === "overcast") return "day";

  if (altitudeDeg > 14) return "day";
  if (altitudeDeg > 1) return "golden";
  if (altitudeDeg > -6) return "twilight";
  return "night";
}

function applyPresetOverrides(
  lighting: PrevisLighting,
  rawAltitudeDeg: number,
  rawAzimuthDeg: number,
): { altitudeDeg: number; azimuthDeg: number } {
  switch (lighting.preset) {
    case "noon":
      return {
        altitudeDeg: Math.max(62, rawAltitudeDeg),
        azimuthDeg: rawAzimuthDeg,
      };
    case "golden":
      return { altitudeDeg: 8, azimuthDeg: 255 };
    case "dusk":
      return { altitudeDeg: -2.5, azimuthDeg: 278 };
    case "night":
      return { altitudeDeg: -25, azimuthDeg: rawAzimuthDeg };
    case "overcast":
      return {
        altitudeDeg: Math.max(35, rawAltitudeDeg),
        azimuthDeg: rawAzimuthDeg,
      };
    default:
      return { altitudeDeg: rawAltitudeDeg, azimuthDeg: rawAzimuthDeg };
  }
}

export function computeSunLighting(
  lighting: PrevisLighting,
): ComputedSunLighting {
  const date = resolveEffectiveDate(lighting);
  const sunPos = SunCalc.getPosition(
    date,
    lighting.latitude,
    lighting.longitude,
  );
  const moonPos = SunCalc.getMoonPosition(
    date,
    lighting.latitude,
    lighting.longitude,
  );
  const moonIllum = SunCalc.getMoonIllumination(date);

  const { altitudeDeg, azimuthDeg } = applyPresetOverrides(
    lighting,
    sunPos.altitude,
    sunPos.azimuth,
  );
  const phase = resolvePhase(altitudeDeg, lighting.preset);
  const sunDirection = horizontalAnglesToDirection(altitudeDeg, azimuthDeg);
  const sunPosition: Vector3 = {
    x: sunDirection.x * SUN_DISTANCE,
    y: sunDirection.y * SUN_DISTANCE,
    z: sunDirection.z * SUN_DISTANCE,
  };

  const elevationFactor = Math.max(0, Math.min(1, (altitudeDeg + 3) / 28));
  const overcastScale = lighting.preset === "overcast" ? 0.55 : 1;
  const sunIntensity =
    altitudeDeg <= -4
      ? 0
      : Number(
          (lighting.sunIntensity * elevationFactor * overcastScale).toFixed(3),
        );

  const sunColor =
    lighting.preset === "overcast"
      ? "#e2e8f0"
      : phase === "day"
        ? "#fff7ea"
        : phase === "golden"
          ? "#ffb36b"
          : phase === "twilight"
            ? "#ff7a59"
            : "#64748b";

  const skyColor =
    lighting.preset === "overcast"
      ? "#94a3b8"
      : phase === "day"
        ? "#1e293b"
        : phase === "golden"
          ? "#2e2433"
          : phase === "twilight"
            ? "#181d31"
            : "#090d16";

  const ambientColor =
    phase === "night"
      ? "#475569"
      : phase === "twilight"
        ? "#818cf8"
        : "#cbd5e1";

  const ambientIntensity =
    phase === "night"
      ? Math.max(0.22, lighting.ambientIntensity * 0.45)
      : lighting.preset === "overcast"
        ? lighting.ambientIntensity * 1.35
        : lighting.ambientIntensity;

  // 补光位于太阳对侧偏高处，避免暗部死黑。
  const fillDirection: Vector3 = {
    x: -sunDirection.x * 0.7,
    y: Math.max(0.35, Math.abs(sunDirection.y) * 0.6),
    z: -sunDirection.z * 0.7,
  };
  const fillLen =
    Math.hypot(fillDirection.x, fillDirection.y, fillDirection.z) || 1;
  fillDirection.x /= fillLen;
  fillDirection.y /= fillLen;
  fillDirection.z /= fillLen;

  const moonDirection = horizontalAnglesToDirection(
    moonPos.altitude,
    moonPos.azimuth,
  );
  const moonVisible =
    lighting.includeMoon && moonPos.altitude > 0 && phase === "night";
  const moonIntensity = moonVisible
    ? Number((0.25 + moonIllum.fraction * 0.45).toFixed(3))
    : 0;

  return {
    date,
    phase,
    sunAltitudeDeg: Number(altitudeDeg.toFixed(2)),
    sunAzimuthDeg: Number(azimuthDeg.toFixed(2)),
    sunDirection,
    sunPosition,
    sunColor,
    sunIntensity,
    ambientColor,
    ambientIntensity: Number(ambientIntensity.toFixed(3)),
    fillDirection,
    fillColor: lighting.fillColor,
    fillIntensity: lighting.fillIntensity,
    skyColor,
    groundBounceColor: phase === "night" ? "#0f172a" : "#334155",
    moonAltitudeDeg: Number(moonPos.altitude.toFixed(2)),
    moonAzimuthDeg: Number(moonPos.azimuth.toFixed(2)),
    moonDirection,
    moonIllumination: Number(moonIllum.fraction.toFixed(3)),
    moonIntensity,
    moonColor: "#9ab4ff",
  };
}
