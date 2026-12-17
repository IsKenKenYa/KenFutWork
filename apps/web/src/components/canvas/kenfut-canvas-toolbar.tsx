"use client";

import {
  getCanvasTheme,
  type KenFutCanvasThemeId,
  ToolRail,
  type ToolRailGroup,
} from "@kenfut/canvas";
import {
  Box,
  FolderKanban,
  ImagePlus,
  Redo2,
  Sparkles,
  StickyNote,
  Undo2,
  Workflow,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useState } from "react";

const THEME_STORAGE_KEY = "kenfut-canvas:theme";

/**
 * 画布主题偏好：用户选过则使用保存值，否则跟随应用深浅色（石墨 / 纸面）。
 */
export function useKenFutCanvasTheme(): [
  KenFutCanvasThemeId,
  (theme: KenFutCanvasThemeId) => void,
] {
  const { resolvedTheme } = useTheme();
  const [picked, setPicked] = useState<KenFutCanvasThemeId | null>(null);

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY) ?? undefined;
    const meta = getCanvasTheme(stored);
    if (meta) setPicked(meta.id);
  }, []);

  const choose = useCallback((theme: KenFutCanvasThemeId) => {
    setPicked(theme);
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, []);

  return [picked ?? (resolvedTheme === "light" ? "paper" : "graphite"), choose];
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
    id: "assets",
    label: "素材",
    icon: ImagePlus,
    items: [
      { type: "text", label: "文本" },
      { type: "image", label: "图像" },
      { type: "video", label: "视频" },
      { type: "audio", label: "音频" },
    ],
  },
  {
    id: "generate",
    label: "生成与分析",
    icon: Sparkles,
    items: [
      { type: "image-gen", label: "生图" },
      { type: "video-gen", label: "生视频" },
      { type: "frame-analysis", label: "拉片分析" },
      { type: PREVIS3D_NODE_TYPE, label: "3D 预演", icon: Box },
    ],
  },
  {
    id: "organize",
    label: "批注与分组",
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
