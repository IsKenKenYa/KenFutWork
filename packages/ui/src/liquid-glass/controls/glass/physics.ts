import { clamp, lerp, type Spring, stepSpring } from "../../overlay-math";

export { lerp, type Spring, stepSpring };

/** The slider's press spring: pressSpeed 16, pressBounce 0.4. */
export const PRESS = { omega: 16, zeta: 0.6 };

/**
 * Hover swell springs. Width and height use different speeds and low damping, so they
 * overshoot out of phase and the glass wobbles like a drop of liquid as it grows.
 */
export const HOVER_X = { omega: 17, zeta: 0.42 };
export const HOVER_Y = { omega: 12, zeta: 0.34 };

export const saturate = (v: number) => clamp(v, 0, 1);

/** All lens values are in design units (the slider's 750 × 532 frame). */
export type LensState = {
  x: number;
  y: number;
  hx: number;
  hy: number;
  radius: number;
  bevel: number;
  refract: number;
  mag: number;
  disp: number;
  blurCenter: number;
  blurEdge: number;
  frost: number;
  rim: number;
  caustic: number;
  inner: number;
  topRefl: number;
  shadowOpacity: number;
  shadowSoftness: number;
  shadowOffset: number;
  stretchX: number;
  stretchY: number;
  shiftX: number;
  frostCenter?: string;
  frostEdge?: string;
  visible?: boolean;
};

export type GlassOptics = {
  refraction: number;
  restRefraction: number;
  bevelWidth: number;
  cornerRadius: number;
  magnification: number;
  dispersion: number;
  blurCenter: number;
  blurEdge: number;
  frostBlur: number;
  rimIntensity: number;
  topReflection: number;
  innerShading: number;
  causticStrength: number;
  shadowOpacity: number;
  shadowSoftness: number;
  shadowOffset: number;
};

/** Defaults of the hero slider (params.ts). */
export const sliderOptics: GlassOptics = {
  refraction: 37,
  restRefraction: 6,
  bevelWidth: 62,
  cornerRadius: 126,
  magnification: 0,
  dispersion: 0.12,
  blurCenter: 0.35,
  blurEdge: 2.2,
  frostBlur: 4,
  rimIntensity: 0.55,
  topReflection: 0.3,
  innerShading: 0.1,
  causticStrength: 0.08,
  shadowOpacity: 0.12,
  shadowSoftness: 34,
  shadowOffset: 22,
};

/**
 * Morph between a small resting pill and the big pressed lens (engine applyPress).
 * `press` may overshoot 0…1 with the spring; `frost` is the resting frost amount.
 */
export function pressedLens(
  press: number,
  rest: { w: number; h: number },
  lens: { w: number; h: number },
  frostAtRest: number,
  o: GlassOptics = sliderOptics,
): Omit<LensState, "x" | "y" | "stretchX" | "stretchY" | "shiftX"> {
  const p = Math.max(-0.12, Math.min(1.15, press));
  const pc = saturate(press);
  const hx = lerp(rest.w / 2, lens.w / 2, p);
  const hy = lerp(rest.h / 2, lens.h / 2, p);
  const frost = frostAtRest * (1 - pc);
  const clear = 1 - frost;
  return {
    hx,
    hy,
    radius: Math.min(
      lerp(rest.h / 2, o.cornerRadius, pc),
      Math.min(hx, hy) - 1,
    ),
    bevel: Math.max(lerp(rest.h * 0.42, o.bevelWidth, pc), 2),
    refract: lerp(o.restRefraction, o.refraction, pc) * lerp(0.06, 1, clear),
    mag: o.magnification * pc,
    disp: o.dispersion * clear,
    blurCenter: lerp(o.blurCenter, o.frostBlur, frost),
    blurEdge: lerp(o.blurEdge, o.frostBlur, frost),
    frost,
    rim: o.rimIntensity * lerp(0.04, 1, clear),
    caustic: o.causticStrength * clear,
    // A fully frosted (white) pill is flat: no inner shading bands or top dimming.
    inner: o.innerShading * clear,
    topRefl: o.topReflection * clear,
    // Only clear glass casts a shadow; a frosted pill sits flat.
    shadowOpacity: o.shadowOpacity * lerp(0.55, 1, pc) * clear,
    shadowSoftness: o.shadowSoftness * lerp(0.6, 1, pc),
    shadowOffset: o.shadowOffset * lerp(0.5, 1, pc),
  };
}
