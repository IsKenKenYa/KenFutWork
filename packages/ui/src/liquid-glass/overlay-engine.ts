"use client";

import {
  bindEventList,
  clamp,
  classifyGlassTone,
  computeDualKawasePyramidLevels,
  computeOverlayViewportDpr,
  computeSdfGroupBatches,
  computeVisibleClipRect,
  intersectRects,
  isHiddenStyle,
  parseCssColorToRgba,
  type RectBox,
  relativeLuminance,
  sampleLuminanceGrid,
} from "./overlay-math";

const MAX_SHAPES = 8;
const LUMA_GRID = 16;
const BACKDROP_MAX_W = 1024;
const IDLE_DISPOSE_MS = 450;

export interface OverlayGlassShape {
  cx: number;
  cy: number;
  hx: number;
  hy: number;
  radii: [number, number, number, number];
}

export interface OverlayGlassDrawDescriptor {
  shapes: OverlayGlassShape[];
  clipRect: RectBox;
  smoothK: number;
  /** [lensMode, surfaceKind, bevel, refract] */
  optA: [number, number, number, number];
  /** [dispersion, saturation, frostMix, interiorAlpha] */
  optE: [number, number, number, number];
  /** [shine, sheen, rimWidth, inner] */
  optF: [number, number, number, number];
  /** [caustic, hairline, dark(0|1), follow] */
  optG: [number, number, number, number];
  /** [tintR, tintG, tintB, tintAlpha] */
  tint: [number, number, number, number];
  /** [flashX, flashY, flashStrength] */
  flash: [number, number, number];
}

export interface OverlayGlassEntry {
  readonly id: number;
  readonly host: HTMLElement;
  layer: 0 | 1;
  groupId: string | null;
  visible: boolean;
  live: boolean;
  tracksPointer: boolean;
  step: (dt: number, reducedMotion: boolean) => boolean;
  describe: (
    viewportWidth: number,
    viewportHeight: number,
    sampleLuminance: (rect: RectBox) => number,
  ) => OverlayGlassDrawDescriptor | null;
  onReady?: (tone: "light" | "dark") => void;
  onLost?: () => void;
}

export interface GlassEngineStats {
  active: boolean;
  contextCount: number;
  entryCount: number;
  visibleCount: number;
  drawCalls: number;
  readbackCount: 0;
  domSnapshotCount: 0;
  pyramidLevels: number;
  paused: boolean;
  contextLost: boolean;
  lastFrameMs: number;
}

export interface OverlayGlassEngine {
  init: () => boolean;
  allocateId: () => number;
  add: (entry: OverlayGlassEntry) => void;
  remove: (entry: OverlayGlassEntry) => void;
  drive: (fn: (dt: number) => boolean) => boolean;
  wake: () => void;
  markBackdropDirty: () => void;
  sampleLuminance: (rect: RectBox) => number;
  getStats: () => GlassEngineStats;
  dispose: () => void;
}

const GLSL_HEAD = "#version 300 es\nprecision highp float;\n";

/** 全屏三角形顶点着色器（零 VBO 分配）。 */
const QUAD_VERT = `${GLSL_HEAD}out vec2 vUv;void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));vUv=p;gl_Position=vec4(p*2.-1.,0.,1.);}`;

/** Dual-Kawase 降采样着色器。 */
const KAWASE_DOWN_FRAG = `${GLSL_HEAD}uniform sampler2D uT;uniform vec2 uH;in vec2 vUv;out vec4 o;void main(){vec4 s=texture(uT,vUv)*4.;s+=texture(uT,vUv-uH)+texture(uT,vUv+uH)+texture(uT,vUv+vec2(uH.x,-uH.y))+texture(uT,vUv-vec2(uH.x,-uH.y));o=s*.125;}`;

/** Dual-Kawase 升采样着色器。 */
const KAWASE_UP_FRAG = `${GLSL_HEAD}uniform sampler2D uT;uniform vec2 uH;in vec2 vUv;out vec4 o;void main(){vec4 s=texture(uT,vUv+vec2(-uH.x*2.,0.))+texture(uT,vUv+vec2(-uH.x,uH.y))*2.+texture(uT,vUv+vec2(0.,uH.y*2.))+texture(uT,vUv+vec2(uH.x,uH.y))*2.+texture(uT,vUv+vec2(uH.x*2.,0.))+texture(uT,vUv+vec2(uH.x,-uH.y))*2.+texture(uT,vUv+vec2(0.,-uH.y*2.))+texture(uT,vUv+vec2(-uH.x,-uH.y))*2.;o=s/12.;}`;

/**
 * 单遍多基元液态玻璃片元着色器：
 * - 解析 L4 G² 连续曲率超椭圆 SDF（零 pow() NaN 风险）；
 * - 同组多基元多项式 smin 液态融接（最多 8 基元）；
 * - 紧凑 6 组 vec4 uniform 降低 WebGL2 驱动调用开销；
 * - Dual-Kawase 折射 + RGB 色散 + 演播室主光/反光/指针追光菲涅尔环 + 文本安全中心透明度。
 */
const GLASS_FRAG = `${GLSL_HEAD}uniform sampler2D uS;uniform sampler2D uB;
uniform vec4 uV;uniform vec3 uP;
uniform int uN;uniform vec4 uR[${MAX_SHAPES}];uniform vec4 uC[${MAX_SHAPES}];
uniform vec4 uA;uniform vec4 uE;uniform vec4 uF;uniform vec4 uG;uniform vec4 uTi;uniform vec4 uFl;
out vec4 o;
float sdSq(vec2 p,vec2 b,vec4 c){
vec2 rp=p.x>0.?vec2(c.y,c.z):vec2(c.x,c.w);
float r=clamp(p.y>0.?rp.y:rp.x,0.,min(b.x,b.y));
vec2 q=abs(p)-(b-vec2(r));vec2 ps=max(q,0.);float ins=min(max(q.x,q.y),0.);
if(r<.5||(ps.x<=1e-4&&ps.y<=1e-4))return length(ps)+ins-r;
vec2 u=ps/r;vec2 u2=u*u;
return mix(length(ps),sqrt(sqrt(u2.x*u2.x+u2.y*u2.y))*r,.56)+ins-r;
}
float smin(float a,float b,float k){if(k<=.5)return min(a,b);float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float sdf(vec2 p){
float d=1e6;
for(int i=0;i<${MAX_SHAPES};i++){if(i>=uN)break;vec4 r=uR[i];float di=sdSq(p-r.xy,r.zw,uC[i]);d=(i==0)?di:smin(d,di,uFl.w);}
return d;
}
vec3 bg(vec2 p,float fr){vec2 uv=clamp(vec2(p.x/uV.x,1.-p.y/uV.y),.002,.998);return mix(texture(uS,uv).rgb,texture(uB,uv).rgb,clamp(fr,0.,1.));}
void main(){
vec2 p=vec2(gl_FragCoord.x,uV.w-gl_FragCoord.y)/uV.z;
float d=sdf(p);if(d>1.35)discard;
float aa=max(.75,1./uV.z);float bm=1.-smoothstep(-aa,aa,d);
vec2 n=normalize(vec2(sdf(p+vec2(1.,0.))-sdf(p-vec2(1.,0.)),sdf(p+vec2(0.,1.))-sdf(p-vec2(0.,1.)))+vec2(1e-5,0.));
float bv=max(3.,uA.z);float et=clamp(1.+d/bv,0.,1.);float bc=et*et*(3.-2.*et);
vec2 ro=-n*(uA.w*bc);
if(uA.x>.5&&uN>0)ro+=-(p-uR[0].xy)*.075*(1.-bc*.4);
float dp=uE.x*uA.w*(.45+.55*bc);
float lf=mix(uE.z,uE.z*.42,bc*(uA.y>.5?.85:.45));
vec3 rc=dp>.12?vec3(bg(p+ro+n*dp,lf).r,bg(p+ro,lf).g,bg(p+ro-n*dp,lf).b):bg(p+ro,lf);
float lm=dot(rc,vec3(.2126,.7152,.0722));
rc=clamp(mix(vec3(lm),rc,uE.y),0.,1.);
rc=mix(rc,uTi.rgb,uTi.a*(1.-bc*.35));
vec2 kd=normalize(vec2(-.62,-.78));
if(uG.w>.01&&uP.z>.5){vec2 tp=uP.xy-p;float pd=length(tp);kd=normalize(mix(kd,tp/max(pd,24.),uG.w*clamp(1.-pd/420.,0.,1.)*.78));}
float rb=exp(-pow(abs(d+.35)/max(1.,uF.z),1.55))*bm;
float sp=(pow(max(0.,dot(n,kd)),1.75)+pow(max(0.,dot(n,-kd)),2.4)*.42+.14)*uF.x;
vec3 st=mix(vec3(1.),vec3(.92,.96,1.),uG.z);vec3 rg=st*sp*rb;
float ts=smoothstep(.45,-.85,n.y)*bc*uF.y*bm;
float is=(1.-et)*uF.w*.18*bm;
float cg=pow(max(0.,dot(n,vec2(.18,.98))),2.2)*bc*uG.x*bm;
vec3 cc=mix(vec3(1.,.97,.92),vec3(.76,.88,1.),uG.z);
float pg=uFl.z>.005?exp(-dot(p-uFl.xy,p-uFl.xy)/4800.)*uFl.z*.45*bm:0.;
float hb=smoothstep(1.25,.15,abs(d-.25))*uG.y;
vec3 hc=mix(vec3(.06,.08,.12),vec3(1.),uG.z*.72);
float ba=uA.x>.5?mix(uE.w,mix(.34,.62,uA.y>.5?1.:.45),bc):mix(uE.w,mix(.46,.76,uA.y>.5?1.:.35),bc);
vec3 gr=rc*(1.-is)+st*ts+cc*cg+st*pg;
float ga=clamp(ba*bm,0.,.96);
vec3 rgb=gr*ga+rg+hc*hb*.45;
float a=clamp(ga+length(rg)*.55+hb*.45,0.,1.);
if(a<.003)discard;
o=vec4(clamp(rgb,0.,1.),a);
}`;

type PresetRadial = [number, number, number, string];
type PresetPalette = [string, string, string, ...PresetRadial[]];

const PRESET_PALETTES: Record<string, [PresetPalette, PresetPalette]> = {
  "prism-silk": [
    [
      "#edf3fb",
      "#f6f8fc",
      "#f2effa",
      [0.14, 0.12, 0.62, "#5ca8ff6b"],
      [0.86, 0.2, 0.6, "#a492ff57"],
      [0.52, 0.9, 0.64, "#48ceda4d"],
    ],
    [
      "#090e18",
      "#101829",
      "#141226",
      [0.16, 0.16, 0.62, "#3e84ff61"],
      [0.84, 0.22, 0.6, "#8462f552"],
      [0.5, 0.88, 0.64, "#2cb6c64d"],
    ],
  ],
  "aurora-mist": [
    [
      "#eaf2f4",
      "#f3f7fa",
      "#e5edf6",
      [0.22, 0.18, 0.64, "#44b8b25c"],
      [0.78, 0.36, 0.62, "#568ae857"],
      [0.32, 0.86, 0.6, "#8ea6d447"],
    ],
    [
      "#081217",
      "#0d1722",
      "#0b1320",
      [0.2, 0.18, 0.64, "#2ab2a857"],
      [0.8, 0.34, 0.62, "#407ae652"],
      [0.36, 0.86, 0.6, "#5c72a842"],
    ],
  ],
  "warm-dunes": [
    [
      "#f5efe5",
      "#faf6ef",
      "#ede3d3",
      [0.18, 0.22, 0.64, "#e0985657"],
      [0.82, 0.76, 0.62, "#c47a5447"],
    ],
    [
      "#171310",
      "#201914",
      "#14100d",
      [0.18, 0.22, 0.64, "#d4863e4d"],
      [0.82, 0.76, 0.62, "#b25c3a42"],
    ],
  ],
  "studio-glass": [
    [
      "#eef1f6",
      "#e8edf5",
      "#e3e8f0",
      [0.22, 0.16, 0.6, "#ffffffbf"],
      [0.54, 0.48, 0.56, "#2e63fa29"],
      [0.78, 0.72, 0.52, "#6384d22e"],
    ],
    [
      "#0d1118",
      "#121926",
      "#161d2a",
      [0.24, 0.18, 0.58, "#94b2eb38"],
      [0.54, 0.48, 0.56, "#4e80ff3d"],
      [0.76, 0.74, 0.54, "#6692f02e"],
    ],
  ],
  "deep-ocean": [
    [
      "#e5eef8",
      "#edf4fb",
      "#dce9f5",
      [0.78, 0.16, 0.62, "#3884e05c"],
      [0.18, 0.82, 0.64, "#2c9ebc52"],
    ],
    [
      "#060d19",
      "#0b182c",
      "#071321",
      [0.78, 0.16, 0.62, "#2676e461"],
      [0.18, 0.82, 0.64, "#1c98b652"],
    ],
  ],
};

function makeProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
): WebGLProgram | null {
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function makeTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function bindShaderProgram(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
): void {
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL2RenderingContext.useProgram 不是 React Hook
  gl.useProgram(prog);
}

const OPEN_SUFFIX = ':not([data-state="closed"]):not([hidden])';
const slotSel = (slots: readonly string[], suffix = "") =>
  slots.map((s) => `[data-slot="${s}"]${suffix}`).join(",");

const PORTAL_SELECTOR = `[role="dialog"],[role="alertdialog"],[data-radix-popper-content-wrapper],[data-testid="management-document-host"],${slotSel(["dialog-content", "alert-dialog-content", "sheet-content", "popover-content", "dropdown-menu-content", "select-content", "tooltip-content", "context-menu-content"])}`;
const MODAL_BACKDROP_SELECTOR = `[data-glass-dialog-backdrop]:not([hidden]),${slotSel(["dialog-overlay", "alert-dialog-overlay", "sheet-overlay"], OPEN_SUFFIX)}`;
const NON_GLASS_OCCLUDER_SELECTOR = slotSel(
  ["tooltip-content", "hover-card-content", "alert-dialog-content"],
  OPEN_SUFFIX,
);

/** 计算元素所处定位堆叠祖先的最大有效数值 z-index（供高 z-index 弹窗动态抬升覆盖层）。 */
export function resolveHostStackZIndex(host: HTMLElement): number {
  let maxZ = 0;
  let cur: HTMLElement | null = host;
  while (cur && cur !== document.documentElement) {
    const st = getComputedStyle(cur);
    if (st.position !== "static") {
      const z = Number.parseInt(st.zIndex, 10);
      if (Number.isFinite(z) && z > maxZ) maxZ = z;
    }
    cur = cur.parentElement;
  }
  return maxZ;
}

export function detectHostStackingLayer(host: HTMLElement): 0 | 1 {
  if (host.closest(PORTAL_SELECTOR)) return 1;
  return resolveHostStackZIndex(host) >= 40 ? 1 : 0;
}

export function detectHostMergeGroup(host: HTMLElement): string | null {
  const el = host.closest<HTMLElement>("[data-glass-merge-group]");
  return el ? el.getAttribute("data-glass-merge-group") || "merge" : null;
}

interface MipTarget {
  w: number;
  h: number;
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

/** 闭包工厂创建单屏零回读 WebGL2 Overlay 合成引擎（零类字段冗余开销，便于压缩与树摇）。 */
export function createOverlayGlassEngine(): OverlayGlassEngine {
  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let downProg: WebGLProgram | null = null;
  let upProg: WebGLProgram | null = null;
  let glassProg: WebGLProgram | null = null;
  let uDownT: WebGLUniformLocation | null = null;
  let uDownH: WebGLUniformLocation | null = null;
  let uUpT: WebGLUniformLocation | null = null;
  let uUpH: WebGLUniformLocation | null = null;
  let uLoc: (WebGLUniformLocation | null)[] = [];

  let sourceTex: WebGLTexture | null = null;
  let mips: MipTarget[] = [];
  let upTarget: MipTarget | null = null;
  let backdropCanvas: HTMLCanvasElement | null = null;
  let lumaCanvas: HTMLCanvasElement | null = null;
  const lumaGrid = new Float32Array(LUMA_GRID * LUMA_GRID).fill(0.5);
  let backdropDirty = true;
  let backdropSig = "";
  let watchedImg: HTMLImageElement | null = null;

  const entries = new Set<OverlayGlassEntry>();
  const drivers = new Set<(dt: number) => boolean>();
  let nextId = 1;

  let vw = 0;
  let vh = 0;
  let dpr = 1;
  let ptrX = 0;
  let ptrY = 0;
  let hasPtr = false;

  let rafId: number | null = null;
  let lastTick = 0;
  let dirty = true;
  let paused = false;
  let contextLost = false;
  let disposed = false;
  let disposeTimer: number | null = null;

  let rootObs: MutationObserver | null = null;
  let bodyObs: MutationObserver | null = null;
  let reducedQ: MediaQueryList | null = null;

  let lastDrawCalls = 0;
  let lastVisible = 0;
  let lastFrameMs = 0;

  const rectBuf = new Float32Array(MAX_SHAPES * 4);
  const radiiBuf = new Float32Array(MAX_SHAPES * 4);

  const sampleLuminance = (rect: RectBox): number =>
    sampleLuminanceGrid(lumaGrid, LUMA_GRID, rect, vw || 1, vh || 1);

  const wake = () => {
    dirty = true;
    if (paused || contextLost || disposed || !gl || rafId !== null) return;
    lastTick = performance.now();
    rafId = window.requestAnimationFrame(onFrame);
  };

  const syncViewport = () => {
    if (!canvas || !gl) return;
    const nextW = Math.max(1, window.innerWidth || 1);
    const nextH = Math.max(1, window.innerHeight || 1);
    const nextDpr = computeOverlayViewportDpr(
      nextW,
      nextH,
      window.devicePixelRatio || 1,
    );
    const pw = Math.max(1, Math.round(nextW * nextDpr));
    const ph = Math.max(1, Math.round(nextH * nextDpr));
    if (
      vw !== nextW ||
      vh !== nextH ||
      dpr !== nextDpr ||
      canvas.width !== pw ||
      canvas.height !== ph
    ) {
      vw = nextW;
      vh = nextH;
      dpr = nextDpr;
      canvas.width = pw;
      canvas.height = ph;
    }
  };

  const clearMips = () => {
    if (gl) {
      for (const m of mips) {
        gl.deleteFramebuffer(m.fbo);
        gl.deleteTexture(m.tex);
      }
      if (upTarget) {
        gl.deleteFramebuffer(upTarget.fbo);
        gl.deleteTexture(upTarget.tex);
      }
    }
    mips = [];
    upTarget = null;
  };

  const ensureMips = (srcW: number, srcH: number) => {
    if (!gl) return;
    const lvls = computeDualKawasePyramidLevels(srcW, srcH, 4);
    if (
      mips.length === lvls.length &&
      mips[0]?.w === lvls[0]?.width &&
      mips[0]?.h === lvls[0]?.height &&
      upTarget
    ) {
      return;
    }
    clearMips();
    const g = gl;
    const make = (w: number, h: number): MipTarget | null => {
      const tex = makeTexture(g);
      const fbo = g.createFramebuffer();
      if (!tex || !fbo) {
        if (tex) g.deleteTexture(tex);
        if (fbo) g.deleteFramebuffer(fbo);
        return null;
      }
      g.bindTexture(g.TEXTURE_2D, tex);
      g.texImage2D(
        g.TEXTURE_2D,
        0,
        g.RGBA8,
        w,
        h,
        0,
        g.RGBA,
        g.UNSIGNED_BYTE,
        null,
      );
      g.bindFramebuffer(g.FRAMEBUFFER, fbo);
      g.framebufferTexture2D(
        g.FRAMEBUFFER,
        g.COLOR_ATTACHMENT0,
        g.TEXTURE_2D,
        tex,
        0,
      );
      return { w, h, tex, fbo };
    };
    for (const l of lvls) {
      const t = make(l.width, l.height);
      if (t) mips.push(t);
    }
    const up = lvls[1] ?? lvls[0];
    if (up) upTarget = make(up.width, up.height);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
  };

  const updateLumaGrid = (src: HTMLCanvasElement, darkFallback: boolean) => {
    try {
      if (!lumaCanvas) {
        lumaCanvas = document.createElement("canvas");
        lumaCanvas.width = LUMA_GRID;
        lumaCanvas.height = LUMA_GRID;
      }
      const lctx = lumaCanvas.getContext("2d", { willReadFrequently: true });
      if (!lctx) {
        lumaGrid.fill(darkFallback ? 0.15 : 0.85);
        return;
      }
      lctx.drawImage(src, 0, 0, LUMA_GRID, LUMA_GRID);
      const data = lctx.getImageData(0, 0, LUMA_GRID, LUMA_GRID).data;
      const total = LUMA_GRID * LUMA_GRID;
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        lumaGrid[i] = relativeLuminance(
          data[o] / 255,
          data[o + 1] / 255,
          data[o + 2] / 255,
        );
      }
    } catch {
      lumaGrid.fill(darkFallback ? 0.15 : 0.85);
    }
  };

  const runKawase = (srcW: number, srcH: number) => {
    if (!gl || !sourceTex || !downProg || !upProg || !vao || mips.length === 0)
      return;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(vao);
    bindShaderProgram(gl, downProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uDownT, 0);

    let tex = sourceTex;
    let w = srcW;
    let h = srcH;
    for (const m of mips) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo);
      gl.viewport(0, 0, m.w, m.h);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform2f(uDownH, 0.5 / w, 0.5 / h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      tex = m.tex;
      w = m.w;
      h = m.h;
    }
    if (upTarget && mips.length >= 2) {
      const deep = mips[mips.length - 1];
      bindShaderProgram(gl, upProg);
      gl.uniform1i(uUpT, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, upTarget.fbo);
      gl.viewport(0, 0, upTarget.w, upTarget.h);
      gl.bindTexture(gl.TEXTURE_2D, deep.tex);
      gl.uniform2f(uUpH, 0.5 / deep.w, 0.5 / deep.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  const onImgLoad = () => {
    backdropDirty = true;
    wake();
  };

  const rebuildBackdropIfNeeded = () => {
    if (!gl || !sourceTex || !downProg || !upProg || !vao) return;
    const isDark = document.documentElement.classList.contains("dark");
    const backdropEl = document.querySelector<HTMLElement>(
      "[data-glass-backdrop]",
    );
    const kind = backdropEl?.getAttribute("data-kf-wallpaper-layer") ?? "";
    const presetId = backdropEl?.getAttribute("data-kf-wallpaper-preset") ?? "";
    const img =
      kind === "custom" ? (backdropEl?.querySelector("img") ?? null) : null;
    const src = img?.currentSrc || img?.src || "";
    const ready = Boolean(img?.complete && img.naturalWidth > 0);
    const opAttr = backdropEl?.firstElementChild
      ? (backdropEl.firstElementChild as HTMLElement).style.opacity || "1"
      : "1";
    const rootSt = getComputedStyle(document.documentElement);
    const baseBg =
      rootSt.getPropertyValue("--kf-bg").trim() ||
      (isDark ? "#0d1117" : "#f4f6fa");
    const primary = rootSt.getPropertyValue("--kf-primary").trim() || "#2e63fa";
    const wpOp = rootSt.getPropertyValue("--kf-wallpaper-opacity").trim();
    const sig = `${isDark ? 1 : 0}|${kind}|${presetId}|${src}|${ready ? 1 : 0}|${opAttr}|${wpOp}|${baseBg}|${primary}|${vw}x${vh}`;

    if (img !== watchedImg) {
      watchedImg?.removeEventListener("load", onImgLoad);
      watchedImg = img;
      if (img && !ready)
        img.addEventListener("load", onImgLoad, { once: true });
    }
    if (!backdropDirty && sig === backdropSig) return;
    backdropDirty = false;
    backdropSig = sig;

    const aspect = clamp(vh / Math.max(1, vw), 0.35, 3.5);
    const texW = Math.max(128, Math.min(BACKDROP_MAX_W, Math.round(vw * 0.6)));
    const texH = Math.max(128, Math.round(texW * aspect));
    if (!backdropCanvas) backdropCanvas = document.createElement("canvas");
    backdropCanvas.width = texW;
    backdropCanvas.height = texH;
    const ctx = backdropCanvas.getContext("2d");

    if (ctx) {
      const op = clamp(Number.parseFloat(opAttr) || 1, 0.1, 1);
      ctx.fillStyle = baseBg;
      ctx.fillRect(0, 0, texW, texH);

      let drewImg = false;
      if (kind === "custom" && img && ready) {
        try {
          const sc = Math.max(
            texW / img.naturalWidth,
            texH / img.naturalHeight,
          );
          const dw = img.naturalWidth * sc;
          const dh = img.naturalHeight * sc;
          ctx.save();
          ctx.globalAlpha = op;
          ctx.drawImage(img, (texW - dw) / 2, (texH - dh) / 2, dw, dh);
          ctx.restore();
          drewImg = true;
        } catch {
          drewImg = false;
        }
      }

      if (!drewImg) {
        const pair = PRESET_PALETTES[presetId];
        const drawStops = (
          b0: string,
          b1: string,
          b2: string,
          radials: Array<[number, number, number, string]>,
        ) => {
          const g = ctx.createLinearGradient(0, 0, texW, texH);
          g.addColorStop(0, b0);
          g.addColorStop(0.5, b1);
          g.addColorStop(1, b2);
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, texW, texH);
          const span = Math.max(texW, texH);
          for (const [rx, ry, rr, col] of radials) {
            const rg = ctx.createRadialGradient(
              rx * texW,
              ry * texH,
              0,
              rx * texW,
              ry * texH,
              rr * span,
            );
            rg.addColorStop(0, col);
            rg.addColorStop(1, "rgba(0,0,0,0)");
            ctx.fillStyle = rg;
            ctx.fillRect(0, 0, texW, texH);
          }
        };
        if (kind === "preset" && pair) {
          const [b0, b1, b2, ...radials] = pair[isDark ? 1 : 0];
          ctx.save();
          ctx.globalAlpha = op;
          drawStops(b0, b1, b2, radials);
          ctx.restore();
        } else {
          const [pr, pg, pb] = parseCssColorToRgba(
            primary,
            [0.18, 0.39, 0.98, 1],
          );
          drawStops(
            isDark ? "#101724" : "#f8fafe",
            baseBg,
            isDark ? "#0b101b" : "#e9eef7",
            [
              [
                0.2,
                0.14,
                0.65,
                `rgba(${Math.round(pr * 255)},${Math.round(pg * 255)},${Math.round(pb * 255)},${isDark ? 0.18 : 0.14})`,
              ],
            ],
          );
        }
      }
      updateLumaGrid(backdropCanvas, isDark);
    }

    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    try {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        backdropCanvas,
      );
    } catch {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array(isDark ? [18, 24, 36, 255] : [242, 245, 250, 255]),
      );
    }
    ensureMips(texW, texH);
    runKawase(texW, texH);
  };

  const renderFrame = () => {
    if (!gl || !glassProg || !vao || !sourceTex) return;
    syncViewport();
    rebuildBackdropIfNeeded();

    const pw = canvas?.width ?? vw;
    const ph = canvas?.height ?? vh;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, pw, ph);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (entries.size === 0) {
      lastDrawCalls = 0;
      lastVisible = 0;
      return;
    }

    const hasModal = Boolean(document.querySelector(MODAL_BACKDROP_SELECTOR));
    const mgmtEl = document.querySelector<HTMLElement>(
      '[data-testid="management-document-host"]:not([hidden])',
    );
    const activeMgmt =
      mgmtEl && !isHiddenStyle(getComputedStyle(mgmtEl)) ? mgmtEl : null;

    type Prep = {
      id: number;
      entry: OverlayGlassEntry;
      groupId: string | null;
      layer: 0 | 1;
      clipRect: RectBox;
      desc: OverlayGlassDrawDescriptor;
    };
    const elevated: Prep[] = [];
    const base: Prep[] = [];
    let maxElevatedZ = 64;

    for (const entry of entries) {
      if (!entry.visible || !entry.host.isConnected) continue;
      if (entry.layer === 0 && (hasModal || activeMgmt)) continue;
      if (activeMgmt && entry.layer === 1 && !activeMgmt.contains(entry.host)) {
        if (resolveHostStackZIndex(entry.host) <= 40) continue;
      }
      const desc = entry.describe(vw, vh, sampleLuminance);
      if (
        !desc ||
        desc.shapes.length === 0 ||
        desc.clipRect.right <= desc.clipRect.left ||
        desc.clipRect.bottom <= desc.clipRect.top
      ) {
        continue;
      }
      const item: Prep = {
        id: entry.id,
        entry,
        groupId: entry.groupId,
        layer: entry.layer,
        clipRect: desc.clipRect,
        desc,
      };
      if (entry.layer === 1) {
        elevated.push(item);
        const z = resolveHostStackZIndex(entry.host);
        if (z > maxElevatedZ) maxElevatedZ = z;
      } else {
        base.push(item);
      }
    }

    // 动态同步覆盖层 z-index（上限 9990，使 z-[105..130] 数据库弹窗控件可见且不盖住 z-[9999] Toast）
    if (canvas) {
      const targetZ = String(Math.max(65, Math.min(9990, maxElevatedZ + 1)));
      if (canvas.style.zIndex !== targetZ) canvas.style.zIndex = targetZ;
    }

    lastVisible = elevated.length + base.length;
    if (lastVisible === 0) {
      lastDrawCalls = 0;
      return;
    }

    const applyScissor = (rect: RectBox): boolean => {
      if (!gl) return false;
      const sx = Math.max(0, Math.floor(rect.left * dpr));
      const sy = Math.max(0, Math.floor((vh - rect.bottom) * dpr));
      const sw = Math.max(0, Math.ceil(rect.right * dpr) - sx);
      const sh = Math.max(0, Math.ceil((vh - rect.top) * dpr) - sy);
      if (sw <= 0 || sh <= 0) return false;
      gl.scissor(sx, sy, sw, sh);
      return true;
    };

    // 对非玻璃浮层（Tooltip / HoverCard / AlertDialog）在模板缓冲写入遮罩 1，阻止底层玻璃穿透
    let hasNonGlassOccluder = false;
    if (base.length > 0) {
      const occs = document.querySelectorAll<HTMLElement>(
        NON_GLASS_OCCLUDER_SELECTOR,
      );
      if (occs.length > 0) {
        gl.enable(gl.SCISSOR_TEST);
        gl.stencilMask(0xff);
        gl.clearStencil(1);
        for (const el of occs) {
          const r = el.getBoundingClientRect();
          if (r.width >= 2 && r.height >= 2 && applyScissor(r)) {
            gl.clear(gl.STENCIL_BUFFER_BIT);
            hasNonGlassOccluder = true;
          }
        }
        gl.clearStencil(0);
      }
    }

    bindShaderProgram(gl, glassProg);
    gl.bindVertexArray(vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);

    const blurTex = upTarget?.tex ?? mips[0]?.tex ?? sourceTex;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(uLoc[0], 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blurTex);
    gl.uniform1i(uLoc[1], 1);
    gl.uniform4f(uLoc[2], vw, vh, dpr, ph);
    gl.uniform3f(uLoc[3], ptrX, ptrY, hasPtr ? 1 : 0);

    let calls = 0;
    const drawPass = (items: Prep[], writeStencil: boolean) => {
      if (!gl || items.length === 0) return;
      if (writeStencil) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0xff);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      } else if (elevated.length > 0 || hasNonGlassOccluder) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, 0, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }

      for (const batch of computeSdfGroupBatches(items, MAX_SHAPES)) {
        const primary = batch[0];
        let clip = primary.clipRect;
        let count = 0;
        let minL = Number.POSITIVE_INFINITY;
        let minT = Number.POSITIVE_INFINITY;
        let maxR = Number.NEGATIVE_INFINITY;
        let maxB = Number.NEGATIVE_INFINITY;

        for (const item of batch) {
          clip = {
            left: Math.min(clip.left, item.clipRect.left),
            top: Math.min(clip.top, item.clipRect.top),
            right: Math.max(clip.right, item.clipRect.right),
            bottom: Math.max(clip.bottom, item.clipRect.bottom),
          };
          for (const sh of item.desc.shapes) {
            if (count >= MAX_SHAPES) break;
            const o = count * 4;
            rectBuf[o] = sh.cx;
            rectBuf[o + 1] = sh.cy;
            rectBuf[o + 2] = sh.hx;
            rectBuf[o + 3] = sh.hy;
            radiiBuf[o] = sh.radii[0];
            radiiBuf[o + 1] = sh.radii[1];
            radiiBuf[o + 2] = sh.radii[2];
            radiiBuf[o + 3] = sh.radii[3];
            minL = Math.min(minL, sh.cx - sh.hx);
            minT = Math.min(minT, sh.cy - sh.hy);
            maxR = Math.max(maxR, sh.cx + sh.hx);
            maxB = Math.max(maxB, sh.cy + sh.hy);
            count++;
          }
        }
        if (count === 0) continue;

        const pad = Math.max(4, primary.desc.smoothK * 0.5 + 3);
        const bounds = intersectRects(clip, {
          left: minL - pad,
          top: minT - pad,
          right: maxR + pad,
          bottom: maxB + pad,
        });
        if (
          bounds.right <= bounds.left ||
          bounds.bottom <= bounds.top ||
          !applyScissor(bounds)
        ) {
          continue;
        }
        const d = primary.desc;
        gl.uniform1i(uLoc[4], count);
        gl.uniform4fv(uLoc[5], rectBuf);
        gl.uniform4fv(uLoc[6], radiiBuf);
        gl.uniform4fv(uLoc[7], d.optA);
        gl.uniform4fv(uLoc[8], d.optE);
        gl.uniform4fv(uLoc[9], d.optF);
        gl.uniform4fv(uLoc[10], d.optG);
        gl.uniform4fv(uLoc[11], d.tint);
        gl.uniform4f(
          uLoc[12],
          d.flash[0],
          d.flash[1],
          d.flash[2],
          batch.length > 1 || count > 1 ? Math.max(d.smoothK, 14) : 0,
        );
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        calls++;

        for (const item of batch) {
          if (item.entry.onReady) {
            const s0 = item.desc.shapes[0];
            const luma = sampleLuminance({
              left: s0.cx - s0.hx,
              top: s0.cy - s0.hy,
              right: s0.cx + s0.hx,
              bottom: s0.cy + s0.hy,
            });
            const prev =
              item.entry.host.dataset.glassTone === "light" ||
              item.entry.host.dataset.glassTone === "dark"
                ? item.entry.host.dataset.glassTone
                : undefined;
            item.entry.onReady(classifyGlassTone(luma, prev));
          }
        }
      }
    };

    drawPass(elevated, true);
    drawPass(base, false);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    lastDrawCalls = calls;
  };

  const scheduleDisposeIfEmpty = () => {
    if (entries.size === 0 && drivers.size === 0 && disposeTimer === null) {
      disposeTimer = window.setTimeout(() => {
        disposeTimer = null;
        if (entries.size === 0 && drivers.size === 0) dispose();
      }, IDLE_DISPOSE_MS);
    }
  };

  const onFrame = (now: number) => {
    rafId = null;
    if (paused || contextLost || disposed || !gl) return;
    const t0 = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
    lastTick = now;

    const reduced = Boolean(reducedQ?.matches);
    let keep = false;
    for (const fn of [...drivers]) {
      if (fn(dt)) keep = true;
      else drivers.delete(fn);
    }
    if (entries.size === 0 && drivers.size === 0) {
      scheduleDisposeIfEmpty();
    }
    for (const entry of entries) {
      if (entry.step(dt, reduced)) {
        keep = true;
        dirty = true;
      }
      if (entry.visible && entry.live) {
        keep = true;
        dirty = true;
      }
    }
    if (dirty) {
      dirty = false;
      renderFrame();
    }
    lastFrameMs = performance.now() - t0;
    if (keep && !paused && !contextLost) {
      rafId = window.requestAnimationFrame(onFrame);
    }
  };

  const onPtrMove = (e: PointerEvent) => {
    ptrX = e.clientX;
    ptrY = e.clientY;
    hasPtr = true;
    for (const entry of entries) {
      if (entry.visible && entry.tracksPointer) {
        wake();
        break;
      }
    }
  };

  const onPtrLeave = () => {
    if (!hasPtr) return;
    hasPtr = false;
    for (const entry of entries) {
      if (entry.visible && entry.tracksPointer) {
        wake();
        break;
      }
    }
  };

  const onScroll = () => {
    if (entries.size > 0) wake();
  };

  const onResize = () => {
    syncViewport();
    backdropDirty = true;
    wake();
  };

  const onVis = () => {
    paused = document.hidden;
    if (paused) {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else if (entries.size > 0 || drivers.size > 0) {
      wake();
    }
  };

  const onLost = (e: Event) => {
    e.preventDefault();
    contextLost = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    for (const entry of entries) entry.onLost?.();
  };

  const onRestored = () => {
    contextLost = false;
    dispose();
    if (entries.size > 0 && init()) {
      backdropDirty = true;
      wake();
    }
  };

  let unbindEvents: (() => void) | null = null;

  const detachListeners = () => {
    unbindEvents?.();
    unbindEvents = null;
    rootObs?.disconnect();
    rootObs = null;
    bodyObs?.disconnect();
    bodyObs = null;
    watchedImg?.removeEventListener("load", onImgLoad);
    watchedImg = null;
  };

  const dispose = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (disposeTimer !== null) {
      window.clearTimeout(disposeTimer);
      disposeTimer = null;
    }
    detachListeners();
    clearMips();
    if (gl) {
      if (sourceTex) gl.deleteTexture(sourceTex);
      if (downProg) gl.deleteProgram(downProg);
      if (upProg) gl.deleteProgram(upProg);
      if (glassProg) gl.deleteProgram(glassProg);
      if (vao) gl.deleteVertexArray(vao);
    }
    sourceTex = null;
    downProg = null;
    upProg = null;
    glassProg = null;
    vao = null;
    gl = null;
    if (canvas) {
      canvas.remove();
      canvas = null;
    }
    disposed = true;
    lastDrawCalls = 0;
    lastVisible = 0;
  };

  const init = (): boolean => {
    if (gl && canvas && !disposed) return true;
    if (typeof window === "undefined" || typeof document === "undefined") {
      return false;
    }
    const nextCanvas = document.createElement("canvas");
    nextCanvas.setAttribute("aria-hidden", "true");
    nextCanvas.setAttribute("data-kf-glass-overlay", "webgl2");
    nextCanvas.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:65;contain:strict;";

    let nextGl: WebGL2RenderingContext | null = null;
    try {
      nextGl = nextCanvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: true,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
    } catch {
      nextGl = null;
    }
    if (!nextGl) return false;

    canvas = nextCanvas;
    gl = nextGl;
    downProg = makeProgram(nextGl, QUAD_VERT, KAWASE_DOWN_FRAG);
    upProg = makeProgram(nextGl, QUAD_VERT, KAWASE_UP_FRAG);
    glassProg = makeProgram(nextGl, QUAD_VERT, GLASS_FRAG);
    vao = nextGl.createVertexArray();
    sourceTex = makeTexture(nextGl);
    if (!downProg || !upProg || !glassProg || !vao || !sourceTex) {
      dispose();
      return false;
    }
    const dp = downProg;
    const up = upProg;
    const gp = glassProg;
    uDownT = nextGl.getUniformLocation(dp, "uT");
    uDownH = nextGl.getUniformLocation(dp, "uH");
    uUpT = nextGl.getUniformLocation(up, "uT");
    uUpH = nextGl.getUniformLocation(up, "uH");
    uLoc = [
      "uS",
      "uB",
      "uV",
      "uP",
      "uN",
      "uR",
      "uC",
      "uA",
      "uE",
      "uF",
      "uG",
      "uTi",
      "uFl",
    ].map((name) => nextGl.getUniformLocation(gp, name));

    disposed = false;
    contextLost = false;
    paused = document.hidden;
    backdropDirty = true;
    document.body.appendChild(nextCanvas);
    syncViewport();

    unbindEvents = bindEventList([
      [window, "pointermove", onPtrMove as EventListener, { passive: true }],
      [window, "pointerleave", onPtrLeave as EventListener, { passive: true }],
      [
        window,
        "scroll",
        onScroll as EventListener,
        { passive: true, capture: true },
      ],
      [window, "resize", onResize as EventListener, { passive: true }],
      [document, "visibilitychange", onVis as EventListener],
      [nextCanvas, "webglcontextlost", onLost as EventListener],
      [nextCanvas, "webglcontextrestored", onRestored as EventListener],
    ]);
    reducedQ = window.matchMedia("(prefers-reduced-motion: reduce)");

    if (typeof MutationObserver !== "undefined") {
      rootObs = new MutationObserver(() => {
        backdropDirty = true;
        wake();
      });
      rootObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: [
          "class",
          "style",
          "data-ui-theme",
          "data-kf-pack",
          "data-kf-surface",
          "data-kf-wallpaper",
          "data-kf-wallpaper-kind",
          "data-kf-wallpaper-id",
        ],
      });
      // 仅唤醒重绘以刷新浮层遮挡/模板掩码，不置 backdropDirty，避免 Tooltip/Menu 挂卸重建 Dual-Kawase 金字塔。
      bodyObs = new MutationObserver(() => {
        wake();
      });
      bodyObs.observe(document.body, { childList: true, subtree: false });
    }
    return true;
  };

  return {
    init,
    allocateId: () => nextId++,
    add(entry) {
      if (disposeTimer !== null) {
        window.clearTimeout(disposeTimer);
        disposeTimer = null;
      }
      if (!gl) init();
      entries.add(entry);
      wake();
    },
    remove(entry) {
      entries.delete(entry);
      wake();
      scheduleDisposeIfEmpty();
    },
    drive(fn) {
      if (disposed || (!gl && entries.size === 0)) return false;
      if (disposeTimer !== null) {
        window.clearTimeout(disposeTimer);
        disposeTimer = null;
      }
      drivers.add(fn);
      wake();
      return true;
    },
    wake,
    markBackdropDirty() {
      backdropDirty = true;
      wake();
    },
    sampleLuminance,
    getStats: () => ({
      active: Boolean(gl && !disposed),
      contextCount: gl && !disposed ? 1 : 0,
      entryCount: entries.size,
      visibleCount: lastVisible,
      drawCalls: lastDrawCalls,
      readbackCount: 0,
      domSnapshotCount: 0,
      pyramidLevels: mips.length,
      paused,
      contextLost,
      lastFrameMs,
    }),
    dispose,
  };
}

let singleton: OverlayGlassEngine | null = null;
let probeFailed = false;

export function getOverlayGlassEngine(): OverlayGlassEngine | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  if (probeFailed) return null;
  if (!singleton) {
    const candidate = createOverlayGlassEngine();
    if (!candidate.init()) {
      probeFailed = true;
      return null;
    }
    singleton = candidate;
  }
  return singleton;
}

const IDLE_STATS: GlassEngineStats = Object.freeze({
  active: false,
  contextCount: 0,
  entryCount: 0,
  visibleCount: 0,
  drawCalls: 0,
  readbackCount: 0,
  domSnapshotCount: 0,
  pyramidLevels: 0,
  paused: false,
  contextLost: false,
  lastFrameMs: 0,
});

export function getGlassEngineStats(): GlassEngineStats {
  return singleton ? singleton.getStats() : IDLE_STATS;
}

export function readElementCornerRadii(
  st: CSSStyleDeclaration,
  width: number,
  height: number,
): [number, number, number, number] {
  const maxR = Math.min(width, height) / 2;
  const parse = (raw: string) => {
    if (!raw) return 0;
    const val = raw.endsWith("%")
      ? (Math.min(width, height) * Number.parseFloat(raw)) / 100
      : Number.parseFloat(raw) || 0;
    return clamp(val, 0, maxR);
  };
  return [
    parse(st.borderTopLeftRadius),
    parse(st.borderTopRightRadius),
    parse(st.borderBottomRightRadius),
    parse(st.borderBottomLeftRadius),
  ];
}

export { computeVisibleClipRect };
