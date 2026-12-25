export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

/** 大屏高 DPI 单视图设备像素预算上限（约 950×950 物理像素），避免巨型浮层占用过多 GPU 填充率与显存。 */
export const MAX_GLASS_VIEW_PIXELS = 900_000;

/** 单屏覆盖层最大物理像素预算（兼顾 4K/5K 大屏 120Hz 填充率，超出平滑降采样且不低于 1x）。 */
export const MAX_OVERLAY_VIEWPORT_PIXELS = 2_600_000;

/** 根据视图尺寸与屏幕 DPR 计算自适应采样倍率：中小控件保持 2x 锐度，大面积浮层平滑降采样且不低于 1x。 */
export function computeAdaptiveGlassDpr(
  width: number,
  height: number,
  devicePixelRatio = 1,
): number {
  const baseDpr = Math.min(Math.max(1, devicePixelRatio || 1), 2);
  const cssArea = Math.max(1, width * height);
  if (cssArea * baseDpr * baseDpr <= MAX_GLASS_VIEW_PIXELS) {
    return baseDpr;
  }
  return Math.max(1, Math.sqrt(MAX_GLASS_VIEW_PIXELS / cssArea));
}

/** 计算单屏全视口 WebGL2 覆盖层自适应 DPR（最高 2x，超宽 4K/5K 屏幕平滑降采样保护 120Hz）。 */
export function computeOverlayViewportDpr(
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio = 1,
): number {
  const baseDpr = Math.min(Math.max(1, devicePixelRatio || 1), 2);
  const cssArea = Math.max(1, viewportWidth * viewportHeight);
  if (cssArea * baseDpr * baseDpr <= MAX_OVERLAY_VIEWPORT_PIXELS) {
    return baseDpr;
  }
  return Math.max(1, Math.sqrt(MAX_OVERLAY_VIEWPORT_PIXELS / cssArea));
}

export type GlassFace = {
  dark: boolean;
  gamma: number;
  lift: number;
  gain: number;
  curve: number;
  saturation: number;
  bezel: number;
  pull: number;
  shine: number;
  sheen: number;
  hairline: number;
  hairlineCap: number;
  follow?: number;
  kitLight?: number;
  share?: number;
  spread?: number;
  frost?: number;
  split?: number;
  dim?: number;
  tint?: { color: Rgb; alpha: number };
  squircle?: boolean;
  shadow: { y: number; sigma: number; alpha: number };
};

export type GlassTempo = "default" | "quick";

let tempoNow: GlassTempo = "default";
const tempoListeners = new Set<() => void>();

export function setGlassTempo(tempo: GlassTempo) {
  if (tempo === tempoNow) return;
  tempoNow = tempo;
  if (typeof document !== "undefined") {
    if (tempo === "quick") {
      document.documentElement.dataset.glassTempo = "quick";
    } else {
      delete document.documentElement.dataset.glassTempo;
    }
  }
  for (const listener of tempoListeners) {
    listener();
  }
}

export function onGlassTempo(listener: () => void) {
  tempoListeners.add(listener);
  return () => {
    tempoListeners.delete(listener);
  };
}

export const tempoOf = (own?: GlassTempo): GlassTempo => own ?? tempoNow;

export const TEMPO_CSS = `[data-glass-tempo=quick]{--glass-swap-time:.25s;--glass-swap-ease:cubic-bezier(0.23,1,0.32,1);--glass-letter-time:.25s;--glass-letter-ease:cubic-bezier(0.23,1,0.32,1)}
[data-glass-tempo=default]{--glass-swap-time:.38s;--glass-swap-ease:cubic-bezier(.2,.8,.2,1);--glass-letter-time:.4s;--glass-letter-ease:ease-out}`;

export const clamp = (v: number, lo = 0, hi = 1): number =>
  v < lo ? lo : v > hi ? hi : v;

export const lerp = (a: number, b: number, t: number): number =>
  a + (b - a) * t;

export type EventBinding = [
  EventTarget,
  string,
  EventListener,
  (AddEventListenerOptions | boolean)?,
];

/** 批量绑定事件并返回幂等解绑函数，避免长列表增删漏清引发内存泄漏。 */
export function bindEventList(list: readonly EventBinding[]): () => void {
  for (const [t, ev, fn, opt] of list) t.addEventListener(ev, fn, opt);
  return () => {
    for (const [t, ev, fn, opt] of list) t.removeEventListener(ev, fn, opt);
  };
}

export type Spring = { x: number; v: number };

export function stepSpring(
  s: Spring,
  target: number,
  omega: number,
  zeta: number,
  dt: number,
): boolean {
  const d = s.x - target;
  if (zeta > 0.9995) {
    const b = s.v + omega * d;
    const e = Math.exp(-omega * dt);
    s.x = target + (d + b * dt) * e;
    s.v = (s.v - omega * b * dt) * e;
  } else {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const b = (s.v + zeta * omega * d) / wd;
    const e = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    const x = (d * cos + b * sin) * e;
    s.x = target + x;
    s.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
  }
  const settled =
    Math.abs(s.x - target) < 5e-4 * Math.max(1, Math.abs(target)) &&
    Math.abs(s.v) < 0.005;
  if (settled) {
    s.x = target;
    s.v = 0;
  }
  return !settled;
}

export const SPRINGS = {
  press: { omega: 16, zeta: 0.6 },
  hoverX: { omega: 17, zeta: 0.42 },
  hoverY: { omega: 12, zeta: 0.34 },
  lensMove: { omega: 18, zeta: 0.72 },
  lensSize: { omega: 16, zeta: 0.58 },
  pull: { omega: 18, zeta: 0.48 },
} as const;

export const PULL = {
  reach: 14,
  small: 96,
  stretch: 0.06,
  thin: 0.035,
  rubber(dist: number, limit: number): number {
    if (limit <= 0) return 0;
    const sign = dist < 0 ? -1 : 1;
    const abs = Math.abs(dist);
    return (sign * (abs * limit)) / (abs + limit);
  },
} as const;

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function intersectRects(a: RectBox, b: RectBox): RectBox {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) {
    return { left: 0, top: 0, right: 0, bottom: 0 };
  }
  return { left, top, right, bottom };
}

export interface DualKawaseMipLevel {
  level: number;
  width: number;
  height: number;
}

/** 计算 Dual-Kawase 四级降采样模糊金字塔尺寸表（每级严格不小于 16px）。 */
export function computeDualKawasePyramidLevels(
  sourceWidth: number,
  sourceHeight: number,
  levels = 4,
): DualKawaseMipLevel[] {
  const result: DualKawaseMipLevel[] = [];
  let w = Math.max(16, Math.round(sourceWidth));
  let h = Math.max(16, Math.round(sourceHeight));
  const count = Math.max(1, Math.min(6, Math.floor(levels)));
  for (let i = 0; i < count; i++) {
    w = Math.max(16, Math.floor(w / 2));
    h = Math.max(16, Math.floor(h / 2));
    result.push({ level: i + 1, width: w, height: h });
  }
  return result;
}

export function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return (
    0.2126 * lin(clamp(r)) + 0.7152 * lin(clamp(g)) + 0.0722 * lin(clamp(b))
  );
}

/** 结合滞回区间判定文字对比度极性，避免临界亮度附近来回闪烁。 */
export function classifyGlassTone(
  luma: number,
  previous?: "light" | "dark",
): "light" | "dark" {
  if (previous === "dark") return luma > 0.56 ? "light" : "dark";
  if (previous === "light") return luma < 0.44 ? "dark" : "light";
  return luma < 0.5 ? "dark" : "light";
}

/** 从缓存的 16×16 壁纸亮度网格中以 O(1) 采样目标视口矩形的平均亮度。 */
export function sampleLuminanceGrid(
  grid: Float32Array,
  gridSize: number,
  rect: RectBox,
  viewportWidth: number,
  viewportHeight: number,
): number {
  if (
    grid.length < gridSize * gridSize ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return 0.5;
  }
  const x0 = clamp(
    Math.floor((rect.left / viewportWidth) * gridSize),
    0,
    gridSize - 1,
  );
  const x1 = clamp(
    Math.floor((rect.right / viewportWidth) * gridSize),
    x0,
    gridSize - 1,
  );
  const y0 = clamp(
    Math.floor((rect.top / viewportHeight) * gridSize),
    0,
    gridSize - 1,
  );
  const y1 = clamp(
    Math.floor((rect.bottom / viewportHeight) * gridSize),
    y0,
    gridSize - 1,
  );
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    const rowOffset = y * gridSize;
    for (let x = x0; x <= x1; x++) {
      sum += grid[rowOffset + x] ?? 0.5;
      count++;
    }
  }
  return count > 0 ? sum / count : 0.5;
}

const CLIP_OVERFLOW_RE = /hidden|clip|auto|scroll/;
const NON_NONE = (v: string | undefined) => Boolean(v && v !== "none");

function createsFixedContainingBlock(st: CSSStyleDeclaration): boolean {
  const s = st as CSSStyleDeclaration & {
    backdropFilter?: string;
    translate?: string;
    scale?: string;
    rotate?: string;
  };
  return (
    NON_NONE(st.transform) ||
    NON_NONE(st.filter) ||
    NON_NONE(st.perspective) ||
    NON_NONE(s.backdropFilter) ||
    NON_NONE(s.translate) ||
    NON_NONE(s.scale) ||
    NON_NONE(s.rotate) ||
    /transform|filter|perspective|backdrop-filter/.test(st.willChange) ||
    st.contain.includes("paint") ||
    st.contain.includes("layout")
  );
}

const EMPTY_RECT: RectBox = { left: 0, top: 0, right: 0, bottom: 0 };

/** 判定元素计算样式是否处于不可见态（display:none / visibility:hidden / 透明度趋零）。 */
export function isHiddenStyle(st: CSSStyleDeclaration): boolean {
  return (
    st.display === "none" ||
    st.visibility === "hidden" ||
    Number.parseFloat(st.opacity || "1") < 0.02
  );
}

/**
 * 计算元素在所有真实裁剪滚动祖先与视口交集下的精确可见裁剪框：
 * - 任一祖先不可见时直接返回空矩形；
 * - 正确处理 position:fixed 逃逸普通 overflow 并在跨过含 transform/backdrop-filter 等包含块后恢复外层裁剪。
 */
export function computeVisibleClipRect(
  el: Element,
  viewportWidth: number,
  viewportHeight: number,
): RectBox {
  const selfSt = getComputedStyle(el);
  if (isHiddenStyle(selfSt)) return EMPTY_RECT;

  let clip: RectBox = {
    left: 0,
    top: 0,
    right: Math.max(0, viewportWidth),
    bottom: Math.max(0, viewportHeight),
  };
  let isFixedChain = selfSt.position === "fixed";
  let cur: Element | null = el.parentElement;
  while (cur && cur !== document.documentElement) {
    const st = getComputedStyle(cur);
    if (isHiddenStyle(st)) return EMPTY_RECT;
    if (isFixedChain) {
      if (!createsFixedContainingBlock(st)) {
        cur = cur.parentElement;
        continue;
      }
      isFixedChain = st.position === "fixed";
    }
    if (
      CLIP_OVERFLOW_RE.test(st.overflow) ||
      CLIP_OVERFLOW_RE.test(st.overflowX) ||
      CLIP_OVERFLOW_RE.test(st.overflowY)
    ) {
      const r = cur.getBoundingClientRect();
      clip = intersectRects(clip, r);
      if (clip.right <= clip.left || clip.bottom <= clip.top) return clip;
    }
    if (st.position === "fixed") isFixedChain = true;
    cur = cur.parentElement;
  }
  return clip;
}

/** 解析宿主所处的局部或全局深浅色作用域（支持 /design-system 局部明暗卡片预览）。 */
export function isElementDarkScheme(el: Element): boolean {
  const scoped = el.closest<HTMLElement>(
    "[data-kf-scope], [data-theme], .dark, .light",
  );
  if (scoped) {
    const kfScope = scoped.getAttribute("data-kf-scope");
    if (kfScope === "dark" || kfScope === "light") return kfScope === "dark";
    const theme = scoped.getAttribute("data-theme");
    if (theme === "dark" || theme === "light") return theme === "dark";
    if (scoped.classList.contains("dark")) return true;
    if (scoped.classList.contains("light")) return false;
  }
  return document.documentElement.classList.contains("dark");
}

const colorCache = new Map<string, Rgba>();
let colorCtx: CanvasRenderingContext2D | null = null;

/** 将任意 CSS 颜色解析为归一化 RGBA（快路径处理 hex / rgb，其余通过单像素离屏画布缓存解析）。 */
export function parseCssColorToRgba(
  css: string,
  fallback: Rgba = [0.5, 0.5, 0.5, 1],
): Rgba {
  const key = css.trim();
  if (!key) return fallback;
  const cached = colorCache.get(key);
  if (cached) return cached;

  let result: Rgba | null = null;
  if (/^#[\da-f]{6}$/i.test(key)) {
    const n = Number.parseInt(key.slice(1), 16);
    result = [
      ((n >> 16) & 255) / 255,
      ((n >> 8) & 255) / 255,
      (n & 255) / 255,
      1,
    ];
  } else if (typeof document !== "undefined") {
    try {
      if (!colorCtx) {
        const c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        colorCtx = c.getContext("2d", { willReadFrequently: true });
      }
      if (colorCtx) {
        colorCtx.clearRect(0, 0, 1, 1);
        colorCtx.fillStyle = "rgba(0,0,0,0)";
        colorCtx.fillStyle = key;
        colorCtx.fillRect(0, 0, 1, 1);
        const px = colorCtx.getImageData(0, 0, 1, 1).data;
        result = [px[0] / 255, px[1] / 255, px[2] / 255, px[3] / 255];
      }
    } catch {
      result = null;
    }
  }

  const out = result ?? fallback;
  if (colorCache.size > 256) colorCache.clear();
  colorCache.set(key, out);
  return out;
}

export interface SdfGroupableItem {
  id: number;
  groupId: string | null;
  layer: 0 | 1;
  clipRect: RectBox;
}

/** 按堆叠层与液态融接分组将可见宿主归并为批次（同组最多 8 个基元共享单次平滑并集绘制）。 */
export function computeSdfGroupBatches<T extends SdfGroupableItem>(
  items: readonly T[],
  maxPerBatch = 8,
): T[][] {
  const batches: T[][] = [];
  const byGroup = new Map<string, T[]>();

  for (const item of items) {
    if (!item.groupId) {
      batches.push([item]);
      continue;
    }
    const key = `${item.layer}:${item.groupId}`;
    let bucket = byGroup.get(key);
    if (!bucket) {
      bucket = [];
      byGroup.set(key, bucket);
    }
    bucket.push(item);
  }

  for (const bucket of byGroup.values()) {
    for (let i = 0; i < bucket.length; i += maxPerBatch) {
      batches.push(bucket.slice(i, i + maxPerBatch));
    }
  }
  return batches;
}
