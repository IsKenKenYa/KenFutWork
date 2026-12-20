import type { FlowThemeMode } from "@kenfutwork/shared";
import { useEffect, useState } from "react";

/** 宿主当前外观：next-themes 把深色写成 `<html class="dark">`。 */
export function readHostThemeMode(): FlowThemeMode {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * 首帧外观提示：握手消息要等 flow 前端跑起来才收得到，深色宿主里会先闪一帧浅色。
 * 地址上的 `ff-theme` 只作外观提示，flow 首帧先按它着色，握手后仍以主题消息为准。
 * 地址不合法时原样返回，由 FlowCanvasEmbed 已有的地址校验给出提示。
 */
export function withFlowThemeHint(
  frontendUrl: string,
  mode: FlowThemeMode,
): string {
  try {
    const url = new URL(frontendUrl);
    url.searchParams.set("ff-theme", mode);
    return url.toString();
  } catch {
    return frontendUrl;
  }
}

/**
 * 订阅宿主外观。主题切换只改 html 的 class，监听它就能跟上手动切换与系统深色变化；
 * flow 内嵌面据此向 iframe 下发 `ff-embed/theme`。
 */
export function useHostThemeMode(): FlowThemeMode {
  const [mode, setMode] = useState<FlowThemeMode>(readHostThemeMode);
  useEffect(() => {
    const sync = () => setMode(readHostThemeMode());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);
  return mode;
}
