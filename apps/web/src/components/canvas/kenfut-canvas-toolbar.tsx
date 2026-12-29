"use client";

import {
  getCanvasTheme,
  type KenFutCanvasThemeId,
  ToolRail,
  type ToolRailGroup,
} from "@kenfut/canvas";
import { useOptionalAppearance } from "@kenfutwork/ui";
import {
  Box,
  Clapperboard,
  FolderKanban,
  Layers,
  Redo2,
  Sparkles,
  StickyNote,
  Undo2,
  Workflow,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useState } from "react";

const THEME_STORAGE_KEY = "kenfut-canvas:theme";
const THEME_CHANGE_EVENT = "kenfut-canvas:theme-change";

/**
 * 画布主题偏好：
 * - 在 AppearanceProvider 内时，默认跟随全局 KenFut Theme（canvasSync.followWorkbench）；
 * - 用户在画布工具栏手动切换主题后，自动切为画布独立覆写并同步写入 AppearanceProvider 与本地缓存。
 */
export function useKenFutCanvasTheme(): [
  KenFutCanvasThemeId,
  (theme: KenFutCanvasThemeId) => void,
  boolean,
] {
  const { resolvedTheme } = useTheme();
  const appearanceCtx = useOptionalAppearance();
  const [picked, setPicked] = useState<KenFutCanvasThemeId | null>(null);

  useEffect(() => {
    const readStored = () => {
      const stored =
        window.localStorage.getItem(THEME_STORAGE_KEY) ?? undefined;
      const meta = getCanvasTheme(stored);
      setPicked(meta ? meta.id : null);
    };
    readStored();

    const handleThemeChange = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const meta =
        typeof detail === "string" ? getCanvasTheme(detail) : undefined;
      if (meta) setPicked(meta.id);
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        readStored();
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const choose = useCallback(
    (theme: KenFutCanvasThemeId) => {
      setPicked(theme);
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
      window.dispatchEvent(
        new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }),
      );
      appearanceCtx?.updateAppearance({
        canvasSync: {
          followWorkbench: false,
          overrideThemeId: theme,
        },
      });
    },
    [appearanceCtx],
  );

  const followWorkbench =
    appearanceCtx?.settings.canvasSync.followWorkbench ?? picked === null;
  const fromAppearance = appearanceCtx
    ? getCanvasTheme(appearanceCtx.canvasThemeId)?.id
    : undefined;
  const activeTheme: KenFutCanvasThemeId = followWorkbench
    ? (fromAppearance ?? (resolvedTheme === "light" ? "paper" : "graphite"))
    : (fromAppearance ??
      picked ??
      (resolvedTheme === "light" ? "paper" : "graphite"));

  return [activeTheme, choose, followWorkbench];
}

export interface KenFutCanvasToolbarProps {
  onAddNode: (type: string) => void;
  onAutoLayout: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const PREVIS3D_NODE_TYPE = "previs3d";

const TOOL_GROUPS: ToolRailGroup[] = [
  {
    id: "basic",
    label: "通用基础",
    icon: Layers,
    items: [
      { type: "text", label: "文本" },
      { type: "image", label: "图像" },
      { type: "video", label: "视频" },
      { type: "audio", label: "音频" },
    ],
  },
  {
    id: "generate",
    label: "AI 生成",
    icon: Sparkles,
    items: [
      { type: "image-gen", label: "图像生成" },
      { type: "video-gen", label: "视频生成" },
      { type: "audio-gen", label: "音频生成" },
    ],
  },
  {
    id: "studio",
    label: "分析与预演",
    icon: Clapperboard,
    items: [
      { type: "motion", label: "动效图形" },
      { type: "frame-analysis", label: "拉片分析" },
      { type: PREVIS3D_NODE_TYPE, label: "3D 预演", icon: Box },
    ],
  },
  {
    id: "organize",
    label: "组织与批注",
    icon: StickyNote,
    items: [
      { type: "annotation", label: "批注" },
      { type: "group", label: "分组", icon: FolderKanban },
    ],
  },
];

/**
 * KenFutWork 画布左侧工具栏：节点分组与常用操作，外观由 @kenfut/canvas 主题决定。
 */
export function KenFutCanvasToolbar(props: KenFutCanvasToolbarProps) {
  return (
    <ToolRail
      ariaLabel="画布节点工具栏"
      groups={TOOL_GROUPS}
      onAddNode={props.onAddNode}
      actions={[
        {
          id: "layout",
          label: "自动整理",
          icon: Workflow,
          onClick: props.onAutoLayout,
        },
        {
          id: "undo",
          label: "撤销",
          shortcut: "⌘Z",
          icon: Undo2,
          onClick: props.onUndo,
        },
        {
          id: "redo",
          label: "重做",
          shortcut: "⇧⌘Z",
          icon: Redo2,
          onClick: props.onRedo,
        },
      ]}
    />
  );
}
