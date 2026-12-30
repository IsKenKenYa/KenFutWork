import { BUILTIN_STYLE_PACKS, COMPONENT_THEMES } from "@kenfutwork/ui";
import {
  DEFAULT_UI_FONT_SIZE_PX,
  MAX_UI_FONT_SIZE_PX,
  MIN_UI_FONT_SIZE_PX,
  UI_FONT_SIZE_STORAGE_KEY,
} from "../components/workbench/zcode/lib/uiFontSize";

/**
 * 首屏主题引导：在 body 起始处同步执行一段极简内联脚本，
 * 优先读取新版五维外观快照（`kenfutwork-appearance`），兼容回退历史键，
 * 在首帧渲染前写入 `dark`、`data-kf-*` 属性、`color-scheme` 与精确底色，消除闪白/闪黑。
 *
 * 权威真相源仍是服务端本地实例设置（`InstanceThemeSync`）。
 */
export type BootTheme = "light" | "dark";

function normalizeThemePreference(
  value: string | null,
): BootTheme | "system" | null {
  if (value === "dark" || value === "zai-dark") return "dark";
  if (value === "light" || value === "zai-light") return "light";
  if (value === "system") return "system";
  return null;
}

/**
 * 解析首帧主题：**显式选择优先于 system**。
 */
export function resolveBootTheme(
  storedTheme: string | null,
  storedZcodeTheme: string | null,
  prefersDark: boolean,
): BootTheme {
  const a = normalizeThemePreference(storedTheme);
  const b = normalizeThemePreference(storedZcodeTheme);
  const cached =
    a === "dark" || a === "light"
      ? a
      : b === "dark" || b === "light"
        ? b
        : "system";
  if (cached === "dark") return "dark";
  if (cached === "light") return "light";
  return prefersDark ? "dark" : "light";
}

/** 内置风格包的首帧底色与主题设置使用相同的配色表。 */
const PACK_BOOT_BACKGROUND: Record<
  string,
  Record<BootTheme, string>
> = Object.fromEntries(
  BUILTIN_STYLE_PACKS.map((pack) => [
    pack.id,
    {
      light: pack.palettes.light.background,
      dark: pack.palettes.dark.background,
    },
  ]),
);

const PACK_BOOT_SURFACE: Record<string, string> = Object.fromEntries(
  BUILTIN_STYLE_PACKS.map((pack) => [pack.id, pack.surface]),
);

const COMPONENT_BOOT_THEMES = Object.fromEntries(
  COMPONENT_THEMES.map(({ id, basePack, swatches, surface }) => [
    id,
    {
      basePack,
      surface: surface ?? PACK_BOOT_SURFACE[basePack] ?? "solid",
      ...(PACK_BOOT_BACKGROUND[id] ?? {
        light: swatches.light[0],
        dark: swatches.dark[0],
      }),
    },
  ]),
);

/**
 * 内联首帧同步脚本：同时恢复新版 KenFut DesignSystem 五维属性与历史键回退。
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{
var r=document.documentElement;
var apRaw=localStorage.getItem("kenfutwork-appearance");
var ap=null;try{if(apRaw)ap=JSON.parse(apRaw);}catch(e){}
var t=localStorage.getItem("theme"),z=localStorage.getItem("zcode-theme");
function n(x){return x==="zai-dark"?"dark":x==="zai-light"?"light":x==="dark"||x==="light"||x==="system"?x:null}
var a=n(t),b=n(z),am=ap&&n(ap.colorMode);
var p=(a==="dark"||a==="light")?a:(b==="dark"||b==="light")?b:(am==="dark"||am==="light")?am:"system";
var dark=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);
var mode=dark?"dark":"light";
r.classList.toggle("dark",dark);
r.style.colorScheme=mode;
r.setAttribute("data-kf-root","true");
var pb=${JSON.stringify(PACK_BOOT_BACKGROUND)};
var ps=${JSON.stringify(PACK_BOOT_SURFACE)};
var ui=${JSON.stringify(COMPONENT_BOOT_THEMES)};
var pack="zcode-classic";
var surface=ps["zcode-classic"]||"solid";
var bg=dark?pb["zcode-classic"].dark:pb["zcode-classic"].light;
if(ap&&typeof ap==="object"){
var tid=dark?ap.darkThemeId:ap.lightThemeId;
if(Object.hasOwn(ui,tid)){pack=ui[tid].basePack;surface=ui[tid].surface;bg=ui[tid][mode];}
else if(Object.hasOwn(pb,tid)){pack=tid;surface=ps[tid]||"solid";bg=pb[tid][mode];}
else if(typeof tid==="string"&&Array.isArray(ap.customThemes)){
for(var i=0;i<ap.customThemes.length;i++){var ct=ap.customThemes[i];if(ct&&ct.id===tid){pack=ct.basePack||"zcode-classic";surface=ct.surface||ps[pack]||"solid";if(ct.swatches&&ct.swatches[mode]&&ct.swatches[mode][0])bg=ct.swatches[mode][0];break;}}
}
if(ap.neutralPalette&&ap.neutralPalette!=="auto")r.setAttribute("data-kf-neutral",ap.neutralPalette);
if(ap.geometry){if(ap.geometry.radius&&ap.geometry.radius!=="default")r.setAttribute("data-kf-radius",ap.geometry.radius);if(ap.geometry.borderStyle&&ap.geometry.borderStyle!=="hairline")r.setAttribute("data-kf-border",ap.geometry.borderStyle);if(ap.geometry.motion&&ap.geometry.motion!=="standard")r.setAttribute("data-kf-motion",ap.geometry.motion);}
if(ap.layout){if(ap.layout.density&&ap.layout.density!=="default")r.setAttribute("data-kf-density",ap.layout.density);if(ap.layout.sidebar)r.setAttribute("data-kf-sidebar",ap.layout.sidebar);if(ap.layout.chatFlow)r.setAttribute("data-kf-chat",ap.layout.chatFlow);if(ap.layout.panelChrome)r.setAttribute("data-kf-chrome",ap.layout.panelChrome);}
if(ap.typography){if(typeof ap.typography.baseFontSizePx==="number"){r.style.setProperty("--ui-font-size",Math.min(${MAX_UI_FONT_SIZE_PX},Math.max(${MIN_UI_FONT_SIZE_PX},Math.round(ap.typography.baseFontSizePx)))+"px");}if(ap.typography.textFontFamily)r.style.setProperty("--kenfutwork-font-sans",ap.typography.textFontFamily);if(ap.typography.codeFontFamily)r.style.setProperty("--kenfutwork-font-mono",ap.typography.codeFontFamily);}
}else{
var s=localStorage.getItem("kenfutwork-ui-theme"),f=localStorage.getItem("kenfutwork-ui-fonts"),l=localStorage.getItem("kenfutwork-ui-layout");
var size=Number(localStorage.getItem(${JSON.stringify(UI_FONT_SIZE_STORAGE_KEY)})??NaN);
r.style.setProperty("--ui-font-size",(Number.isFinite(size)?Math.min(${MAX_UI_FONT_SIZE_PX},Math.max(${MIN_UI_FONT_SIZE_PX},Math.round(size))):${DEFAULT_UI_FONT_SIZE_PX})+"px");
if(f){var fp=JSON.parse(f);if(fp&&fp.textFontFamily)r.style.setProperty("--kenfutwork-font-sans",fp.textFontFamily);if(fp&&fp.codeFontFamily)r.style.setProperty("--kenfutwork-font-mono",fp.codeFontFamily);}
if(l){var lp=JSON.parse(l);if(lp&&lp.radius&&lp.radius!=="default"){r.setAttribute("data-ui-radius",lp.radius);r.setAttribute("data-kf-radius",lp.radius);}if(lp&&lp.density&&lp.density!=="default"){r.setAttribute("data-ui-density",lp.density);r.setAttribute("data-kf-density",lp.density);}}
surface=ps[pack]||"solid";
}
r.setAttribute("data-kf-pack",pack);
r.setAttribute("data-kf-surface",surface);
r.style.backgroundColor=bg;
}catch(e){}})();`;
