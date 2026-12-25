import type { FlowThemeMode } from "@kenfutwork/shared";
import { useEffect, useState } from "react";

const APPEARANCE_EVENT = "kenfutwork:appearance-change";

export interface HostAppearanceSnapshot {
  mode: FlowThemeMode;
  stylePack: string;
  tokens: {
    bg: string;
    surface: string;
    fg: string;
    muted: string;
    border: string;
    primary: string;
    primaryFg: string;
    radiusMd: string;
  };
}

export interface PluginThemeBridgeMessage {
  type: "kf-theme/v1";
  mode: FlowThemeMode;
  stylePack: string;
  tokens: HostAppearanceSnapshot["tokens"];
}

/** 宿主当前外观：next-themes 与 KenFut 主题引擎同步写入 `<html class="dark">`。 */
export function readHostThemeMode(): FlowThemeMode {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** 读取宿主根元素当前生效的 KenFut DesignSystem 令牌快照（供 Flow 与插件 iframe 同步）。 */
export function readHostAppearanceSnapshot(): HostAppearanceSnapshot {
  const mode = readHostThemeMode();
  if (typeof document === "undefined" || typeof window === "undefined") {
    return {
      mode,
      stylePack: "kenfut-studio",
      tokens: {
        bg: mode === "dark" ? "#111317" : "#f7f8fa",
        surface: mode === "dark" ? "#1b2029" : "#ffffff",
        fg: mode === "dark" ? "#f1f3f8" : "#111318",
        muted: mode === "dark" ? "#a6adbd" : "#525866",
        border: mode === "dark" ? "#2d3340" : "#dde1e8",
        primary: mode === "dark" ? "#7ea2ff" : "#2e63fa",
        primaryFg: mode === "dark" ? "#0d1117" : "#ffffff",
        radiusMd: "8px",
      },
    };
  }
  const root = document.documentElement;
  const computed = window.getComputedStyle(root);
  const readVar = (name: string, fallback: string) =>
    computed.getPropertyValue(name).trim() || fallback;
  return {
    mode,
    stylePack: root.getAttribute("data-kf-pack") || "kenfut-studio",
    tokens: {
      bg: readVar("--kf-bg", mode === "dark" ? "#111317" : "#f7f8fa"),
      surface: readVar("--kf-card", mode === "dark" ? "#1b2029" : "#ffffff"),
      fg: readVar("--kf-fg", mode === "dark" ? "#f1f3f8" : "#111318"),
      muted: readVar("--kf-fg-muted", mode === "dark" ? "#a6adbd" : "#525866"),
      border: readVar("--kf-border", mode === "dark" ? "#2d3340" : "#dde1e8"),
      primary: readVar("--kf-primary", mode === "dark" ? "#7ea2ff" : "#2e63fa"),
      primaryFg: readVar(
        "--kf-primary-fg",
        mode === "dark" ? "#0d1117" : "#ffffff",
      ),
      radiusMd: readVar("--kf-radius-md", "8px"),
    },
  };
}

/** 构造下发给独立插件面板 iframe 的标准主题同步消息（协议 `kf-theme/v1`）。 */
export function buildPluginThemeMessage(
  snapshot: HostAppearanceSnapshot = readHostAppearanceSnapshot(),
): PluginThemeBridgeMessage {
  return {
    type: "kf-theme/v1",
    mode: snapshot.mode,
    stylePack: snapshot.stylePack,
    tokens: snapshot.tokens,
  };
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
 * 订阅宿主外观。监听 `<html class>`、`data-kf-pack` 与 KenFut 外观事件，
 * 覆盖手动切换、五维风格工坊更新与系统深色变化；flow 内嵌面据此下发 `ff-embed/theme`。
 */
export function useHostThemeMode(): FlowThemeMode {
  const [mode, setMode] = useState<FlowThemeMode>(readHostThemeMode);
  useEffect(() => {
    const sync = () => setMode(readHostThemeMode());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-kf-pack"],
    });
    window.addEventListener(APPEARANCE_EVENT, sync);
    return () => {
      observer.disconnect();
      window.removeEventListener(APPEARANCE_EVENT, sync);
    };
  }, []);
  return mode;
}

/** 订阅宿主完整外观令牌快照（供独立插件 iframe 与外部内嵌面实时同步；未打开面板时传 false 跳过监听）。 */
export function useHostAppearanceSnapshot(
  enabled = true,
): HostAppearanceSnapshot {
  const [snapshot, setSnapshot] = useState<HostAppearanceSnapshot>(
    readHostAppearanceSnapshot,
  );
  useEffect(() => {
    if (!enabled) return;
    const sync = () => setSnapshot(readHostAppearanceSnapshot());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-kf-pack", "data-kf-neutral", "style"],
    });
    window.addEventListener(APPEARANCE_EVENT, sync);
    return () => {
      observer.disconnect();
      window.removeEventListener(APPEARANCE_EVENT, sync);
    };
  }, [enabled]);
  return snapshot;
}
