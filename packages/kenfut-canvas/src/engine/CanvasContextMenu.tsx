import {
  ArrowDown,
  ArrowRight,
  AudioLines,
  Box,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  FileText,
  FolderKanban,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  Maximize,
  Plus,
  Redo2,
  Sparkles,
  StickyNote,
  Undo2,
  Video,
} from "lucide-react";
import { type ComponentType, useEffect, useRef, useState } from "react";
import type { CanvasPosition } from "../schema/index.js";
import { useCanvasGlassChrome } from "./context.js";
import { BUILTIN_CANVAS_TEMPLATES } from "./templates.js";

type MenuIcon = ComponentType<{ size?: number | string; className?: string }>;

interface AddNodeCategory {
  id: string;
  label: string;
  icon: MenuIcon;
  items: Array<{ type: string; label: string; icon: MenuIcon }>;
}

const ADD_NODE_CATEGORIES: readonly AddNodeCategory[] = [
  {
    id: "basic",
    label: "通用基础",
    icon: Layers,
    items: [
      { type: "text", label: "文本", icon: FileText },
      { type: "image", label: "图像", icon: ImageIcon },
      { type: "video", label: "视频", icon: Video },
      { type: "audio", label: "音频", icon: AudioLines },
    ],
  },
  {
    id: "generate",
    label: "AI 生成",
    icon: Sparkles,
    items: [
      { type: "image-gen", label: "图像生成", icon: Sparkles },
      { type: "video-gen", label: "视频生成", icon: Video },
      { type: "audio-gen", label: "音频生成", icon: AudioLines },
    ],
  },
  {
    id: "studio",
    label: "分析与预演",
    icon: Clapperboard,
    items: [
      { type: "motion", label: "动效图形", icon: Clapperboard },
      { type: "frame-analysis", label: "拉片分析", icon: Clapperboard },
      { type: "previs3d", label: "3D 预演", icon: Box },
    ],
  },
  {
    id: "organize",
    label: "组织与批注",
    icon: StickyNote,
    items: [
      { type: "annotation", label: "批注", icon: StickyNote },
      { type: "group", label: "分组", icon: FolderKanban },
    ],
  },
];

export interface CanvasContextMenuProps {
  x: number;
  y: number;
  flow: CanvasPosition;
  canUndo: boolean;
  canRedo: boolean;
  onAddNode: (type: string, position: CanvasPosition) => void;
  onApplyTemplate?: (templateId: string, position: CanvasPosition) => void;
  onArrange: (direction: "LR" | "TB") => void;
  onUndo: () => void;
  onRedo: () => void;
  onFitView: () => void;
  onClose: () => void;
}

/**
 * 空白画布右键上下文菜单，支持分级添加节点、水平/垂直整理及常用画布操作。
 */
export function CanvasContextMenu(props: CanvasContextMenuProps) {
  const {
    x,
    y,
    flow,
    canUndo,
    canRedo,
    onAddNode,
    onApplyTemplate,
    onArrange,
    onUndo,
    onRedo,
    onFitView,
    onClose,
  } = props;
  const renderGlassChrome = useCanvasGlassChrome();
  const menuRef = useRef<HTMLDivElement>(null);
  const [addSectionOpen, setAddSectionOpen] = useState(true);
  const [templateSectionOpen, setTemplateSectionOpen] = useState(false);
  const [openCategoryId, setOpenCategoryId] = useState<string | null>("basic");

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="画布快捷菜单"
      data-glass-host={renderGlassChrome ? "" : undefined}
      className="kfc-context-menu nodrag nopan nowheel"
      style={{ left: x, top: y }}
    >
      {renderGlassChrome?.({
        surface: "frosted",
        floating: true,
        swell: false,
        pull: false,
      })}
      <div className="kfc-context-menu__scroll">
        <button
          type="button"
          role="menuitem"
          aria-expanded={addSectionOpen}
          className="kfc-context-menu__item kfc-context-menu__item--parent"
          onClick={() => setAddSectionOpen((open) => !open)}
        >
          <Plus size={14} />
          <span>添加节点</span>
          <span className="kfc-context-menu__chevron">
            {addSectionOpen ? (
              <ChevronDown size={13} />
            ) : (
              <ChevronRight size={13} />
            )}
          </span>
        </button>

        {addSectionOpen ? (
          <div className="kfc-context-menu__categories">
            {ADD_NODE_CATEGORIES.map((category) => {
              const expanded = openCategoryId === category.id;
              const CategoryIcon = category.icon;
              return (
                <div key={category.id} className="kfc-context-menu__group">
                  <button
                    type="button"
                    role="menuitem"
                    aria-expanded={expanded}
                    className="kfc-context-menu__item kfc-context-menu__item--category"
                    onClick={() =>
                      setOpenCategoryId((current) =>
                        current === category.id ? null : category.id,
                      )
                    }
                  >
                    <CategoryIcon size={13} />
                    <span>{category.label}</span>
                    <span className="kfc-context-menu__chevron">
                      {expanded ? (
                        <ChevronDown size={12} />
                      ) : (
                        <ChevronRight size={12} />
                      )}
                    </span>
                  </button>
                  {expanded ? (
                    <div className="kfc-context-menu__sublist">
                      {category.items.map((item) => {
                        const ItemIcon = item.icon;
                        return (
                          <button
                            key={item.type}
                            type="button"
                            role="menuitem"
                            className="kfc-context-menu__item kfc-context-menu__item--sub"
                            onClick={() => {
                              onAddNode(item.type, flow);
                              onClose();
                            }}
                          >
                            <ItemIcon size={13} />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {onApplyTemplate ? (
          <>
            <hr className="kfc-context-menu__sep" />
            <button
              type="button"
              role="menuitem"
              aria-expanded={templateSectionOpen}
              className="kfc-context-menu__item kfc-context-menu__item--parent"
              onClick={() => setTemplateSectionOpen((open) => !open)}
            >
              <LayoutTemplate size={14} />
              <span>使用模板</span>
              <span className="kfc-context-menu__chevron">
                {templateSectionOpen ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )}
              </span>
            </button>
            {templateSectionOpen ? (
              <div className="kfc-context-menu__sublist">
                {BUILTIN_CANVAS_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    role="menuitem"
                    className="kfc-context-menu__item kfc-context-menu__item--sub"
                    onClick={() => {
                      onApplyTemplate(tpl.id, flow);
                      onClose();
                    }}
                  >
                    <LayoutTemplate size={13} />
                    <span>{tpl.name}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        <hr className="kfc-context-menu__sep" />

        <button
          type="button"
          role="menuitem"
          className="kfc-context-menu__item"
          onClick={() => {
            onArrange("LR");
            onClose();
          }}
        >
          <ArrowRight size={14} />
          <span>水平整理</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="kfc-context-menu__item"
          onClick={() => {
            onArrange("TB");
            onClose();
          }}
        >
          <ArrowDown size={14} />
          <span>垂直整理</span>
        </button>

        <hr className="kfc-context-menu__sep" />

        <button
          type="button"
          role="menuitem"
          disabled={!canUndo}
          className="kfc-context-menu__item"
          onClick={() => {
            onUndo();
            onClose();
          }}
        >
          <Undo2 size={14} />
          <span>撤销</span>
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canRedo}
          className="kfc-context-menu__item"
          onClick={() => {
            onRedo();
            onClose();
          }}
        >
          <Redo2 size={14} />
          <span>重做</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="kfc-context-menu__item"
          onClick={() => {
            onFitView();
            onClose();
          }}
        >
          <Maximize size={14} />
          <span>适应视图</span>
        </button>
      </div>
    </div>
  );
}
