"use client";

import {
  Box,
  Clapperboard,
  Film,
  FolderKanban,
  ImagePlus,
  Maximize2,
  Music,
  Redo2,
  Sparkles,
  StickyNote,
  Type,
  Undo2,
  Video,
  Workflow,
} from "lucide-react";
import type { ReactNode } from "react";

export interface KenFutCanvasToolbarProps {
  onAddNode: (type: string) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const PREVIS3D_NODE_TYPE = "previs3d";

/**
 * 画布底部节点与视图操作工具栏。
 */
export function KenFutCanvasToolbar(props: KenFutCanvasToolbarProps) {
  return (
    <div
      role="toolbar"
      aria-label="画布节点工具栏"
      className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-card/95 px-2 py-1.5 text-xs shadow-lg backdrop-blur"
    >
      <ToolbarButton
        label="文本"
        icon={<Type className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("text")}
      />
      <ToolbarButton
        label="图像"
        icon={<ImagePlus className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("image")}
      />
      <ToolbarButton
        label="视频"
        icon={<Film className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("video")}
      />
      <ToolbarButton
        label="音频"
        icon={<Music className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("audio")}
      />
      <span className="mx-0.5 h-4 w-px bg-border" />
      <ToolbarButton
        label="生图"
        icon={<Sparkles className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("image-gen")}
      />
      <ToolbarButton
        label="生视频"
        icon={<Video className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("video-gen")}
      />
      <ToolbarButton
        label="拉片分析"
        icon={<Clapperboard className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("frame-analysis")}
      />
      <ToolbarButton
        label="3D 预演"
        icon={<Box className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode(PREVIS3D_NODE_TYPE)}
      />
      <ToolbarButton
        label="批注"
        icon={<StickyNote className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("annotation")}
      />
      <ToolbarButton
        label="分组"
        icon={<FolderKanban className="h-3.5 w-3.5" />}
        onClick={() => props.onAddNode("group")}
      />
      <span className="mx-0.5 h-4 w-px bg-border" />
      <ToolbarButton
        label="整理"
        icon={<Workflow className="h-3.5 w-3.5" />}
        onClick={props.onAutoLayout}
      />
      <ToolbarButton
        label="适配"
        icon={<Maximize2 className="h-3.5 w-3.5" />}
        onClick={props.onFitView}
      />
      <ToolbarButton
        label="撤销"
        icon={<Undo2 className="h-3.5 w-3.5" />}
        onClick={props.onUndo}
      />
      <ToolbarButton
        label="重做"
        icon={<Redo2 className="h-3.5 w-3.5" />}
        onClick={props.onRedo}
      />
    </div>
  );
}

function ToolbarButton(props: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex items-center gap-1 rounded-lg px-2 py-1 text-foreground transition-colors hover:bg-muted"
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}
