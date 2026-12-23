import {
  DEFAULT_UI_FONT_SIZE_PX,
  MAX_UI_FONT_SIZE_PX,
  MIN_UI_FONT_SIZE_PX,
  UI_FONT_SIZE_STORAGE_KEY,
} from "../components/workbench/zcode/lib/uiFontSize";

/**
 * 首屏主题引导：`next-themes` 的脚本与 CSS 之间仍有一帧浏览器默认白底，
 * 已持久化深色的实例刷新时会闪白。这里在 body 起始处同步执行一段内联脚本，
 * 先按本地缓存（next-themes 的 `theme`，回退 iframe 用的 `zcode-theme`）落主题类与底色。
 *
 * 主题权威来源仍是实例设置（`InstanceThemeSync`）；本模块只做首帧缓存解析。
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
 *
 * next-themes 把 `system` 也写进 `theme`，旧实现 `n(t) || n(z)` 会被这个
 * truthy 的 "system" 短路，导致 iframe 里已存的 `zcode-theme=zai-dark` 被忽略，
 * 刷新首帧闪白并回到跟随系统。两份缓存只要有一份是明确的 light/dark，就以它为准。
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

/** 与 globals.css 的 --background 取值对应；只用于首帧，主题类就绪后由 token 接管。 */
const BOOT_BACKGROUND: Record<BootTheme, string> = {
  light: "#ffffff",
  dark: "#0a0a0a",
};

/** 内置皮肤首帧底色（与 code-shell.css 皮肤块一致，避免换肤后刷新首帧闪色）。 */
const SKIN_BOOT_BACKGROUND: Record<string, Record<BootTheme, string>> = {
  "deepseek-harness": { light: "#ffffff", dark: "#151517" },
  "warm-paper": { light: "#f7f4ee", dark: "#171513" },
  "nordic-slate": { light: "#f4f6fa", dark: "#10151e" },
};

/**
 * 内联执行版本，逻辑与 `resolveBootTheme` 一致（首帧不能等待模块加载）。
 * 同时恢复已选视觉皮肤（data-ui-theme）与自定义字体变量。
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{
var t=localStorage.getItem("theme"),z=localStorage.getItem("zcode-theme"),s=localStorage.getItem("kenfutwork-ui-theme"),f=localStorage.getItem("kenfutwork-ui-fonts"),l=localStorage.getItem("kenfutwork-ui-layout"),c=localStorage.getItem("kenfutwork-ui-custom-themes");
function n(x){return x==="zai-dark"?"dark":x==="zai-light"?"light":x==="dark"||x==="light"||x==="system"?x:null}
var a=n(t),b=n(z);
var p=(a==="dark"||a==="light")?a:(b==="dark"||b==="light")?b:"system";
var dark=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);
var r=document.documentElement;
var size=Number(localStorage.getItem(${JSON.stringify(UI_FONT_SIZE_STORAGE_KEY)})??NaN);
r.style.setProperty("--ui-font-size",(Number.isFinite(size)?Math.min(${MAX_UI_FONT_SIZE_PX},Math.max(${MIN_UI_FONT_SIZE_PX},Math.round(size))):${DEFAULT_UI_FONT_SIZE_PX})+"px");
r.classList.toggle("dark",dark);
r.style.colorScheme=dark?"dark":"light";
var sb=${JSON.stringify(SKIN_BOOT_BACKGROUND)};
var bg=dark?"${BOOT_BACKGROUND.dark}":"${BOOT_BACKGROUND.light}";
if(s&&s!=="zcode"&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(s)){
r.setAttribute("data-ui-theme",s);
if(sb[s]){bg=dark?sb[s].dark:sb[s].light;}
else if(c){var arr=JSON.parse(c);if(Array.isArray(arr)){for(var i=0;i<arr.length;i++){if(arr[i]&&arr[i].id===s&&arr[i].swatches){var sw=dark?arr[i].swatches.dark:arr[i].swatches.light;if(sw&&sw[0])bg=sw[0];break;}}}}
}
r.style.backgroundColor=bg;
if(f){var fp=JSON.parse(f);if(fp&&typeof fp.textFontFamily==="string"&&fp.textFontFamily){r.style.setProperty("--kenfutwork-font-sans",fp.textFontFamily);}if(fp&&typeof fp.codeFontFamily==="string"&&fp.codeFontFamily){r.style.setProperty("--kenfutwork-font-mono",fp.codeFontFamily);}}
if(l){var lp=JSON.parse(l);if(lp&&lp.radius&&lp.radius!=="default"){r.setAttribute("data-ui-radius",lp.radius);}if(lp&&lp.density&&lp.density!=="default"){r.setAttribute("data-ui-density",lp.density);}}
}catch(e){}})();`;
