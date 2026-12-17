"use client";

import type { NodeRegistry } from "@kenfut/canvas";
import {
  Box,
  ChevronsUpDown,
  FolderKanban,
  ImagePlus,
  Plus,
  Redo2,
  Sparkles,
  StickyNote,
  Undo2,
  Workflow,
} from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

export interface KenFutCanvasToolbarProps {
  registry: NodeRegistry;
  onAddNode: (type: string) => void;
  onAutoLayout: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const PREVIS3D_NODE_TYPE = "previs3d";

type IconComponent = ComponentType<{ className?: string }>;

interface AddItem {
  type: string;
  label: string;
  /** registry 未注册（如懒加载的 previs3d）时使用的图标 */
  fallbackIcon?: IconComponent;
}

interface ToolGroup {
  id: string;
  label: string;
  icon: IconComponent;
  items: AddItem[];
}

const TOOL_GROUPS: ToolGroup[] = [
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
      { type: PREVIS3D_NODE_TYPE, label: "3D 预演", fallbackIcon: Box },
    ],
  },
  {
    id: "organize",
    label: "批注与分组",
    icon: StickyNote,
    items: [
      { type: "annotation", label: "批注" },
      { type: "group", label: "分组", fallbackIcon: FolderKanban },
    ],
  },
];

/**
 * 画布左侧竖向快捷栏（TapNow 风格）：同类节点收进分组，点击向右展开；整条工具栏可收起。
 * 节点图标来自 registry，与节点卡片保持一致。
 */
export function KenFutCanvasToolbar(props: KenFutCanvasToolbarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const openGroup = TOOL_GROUPS.find((group) => group.id === openGroupId);

  useEffect(() => {
    if (!openGroupId) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpenGroupId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenGroupId(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openGroupId]);

  const toggleCollapsed = () => {
    setOpenGroupId(null);
    setCollapsed((value) => !value);
  };

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute top-1/2 left-3.5 z-20 flex -translate-y-1/2 items-center"
    >
      <div
        role="toolbar"
        aria-label="画布节点工具栏"
        aria-orientation="vertical"
        className="pointer-events-auto flex flex-col items-center rounded-full border border-border/70 bg-card/90 p-1.5 shadow-xl backdrop-blur-xl"
      >
        <button
          type="button"
          aria-label={collapsed ? "展开工具栏" : "收起工具栏"}
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
          className="group relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-transform duration-150 hover:opacity-90 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {collapsed ? (
            <Plus className="h-4 w-4" />
          ) : (
            <ChevronsUpDown className="h-4 w-4" />
          )}
          <Tip label={collapsed ? "展开工具栏" : "收起工具栏"} />
        </button>

        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
            collapsed
              ? "grid-rows-[0fr] opacity-0"
              : "grid-rows-[1fr] opacity-100"
          }`}
          aria-hidden={collapsed}
          inert={collapsed}
        >
          <div className="flex min-h-0 flex-col items-center gap-0.5 overflow-hidden">
            <span className="my-1 h-px w-5 shrink-0 bg-border/70" />
            {TOOL_GROUPS.map((group) => (
              <ToolbarButton
                key={group.id}
                label={group.label}
                active={openGroupId === group.id}
                icon={<group.icon className="h-4 w-4" />}
                onClick={() =>
                  setOpenGroupId((id) => (id === group.id ? null : group.id))
                }
              />
            ))}
            <span className="my-1 h-px w-5 shrink-0 bg-border/70" />
            <ToolbarButton
              label="自动整理"
              icon={<Workflow className="h-4 w-4" />}
              onClick={props.onAutoLayout}
            />
            <ToolbarButton
              label="撤销"
              shortcut="⌘Z"
              icon={<Undo2 className="h-4 w-4" />}
              onClick={props.onUndo}
            />
            <ToolbarButton
              label="重做"
              shortcut="⇧⌘Z"
              icon={<Redo2 className="h-4 w-4" />}
              onClick={props.onRedo}
            />
          </div>
        </div>
      </div>

      <div
        role="menu"
        aria-label={openGroup?.label}
        data-open={Boolean(openGroup)}
        className="pointer-events-none ml-2.5 flex min-w-[144px] origin-left -translate-x-1 scale-95 flex-col gap-0.5 rounded-2xl border border-border/70 bg-card/90 p-1.5 opacity-0 shadow-xl backdrop-blur-xl transition-[opacity,transform] duration-150 data-[open=true]:pointer-events-auto data-[open=true]:translate-x-0 data-[open=true]:scale-100 data-[open=true]:opacity-100"
      >
        {openGroup?.items.map((item) => {
          const Icon =
            props.registry.getNodeType(item.type)?.icon ?? item.fallbackIcon;
          return (
            <button
              key={item.type}
              type="button"
              role="menuitem"
              onClick={() => {
                props.onAddNode(item.type);
                setOpenGroupId(null);
              }}
              className="flex h-8 items-center gap-2 rounded-xl px-2.5 text-xs text-foreground/85 transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {Icon ? <Icon className="h-4 w-4 shrink-0" /> : null}
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Tip(props: { label: string; shortcut?: string | undefined }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute top-1/2 left-full z-10 ml-2.5 flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
    >
      {props.label}
      {props.shortcut ? (
        <kbd className="font-sans opacity-60">{props.shortcut}</kbd>
      ) : null}
    </span>
  );
}

function ToolbarButton(props: {
  label: string;
  shortcut?: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      aria-pressed={props.active}
      onClick={props.onClick}
      className="group relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground/80 transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-95 aria-pressed:bg-muted aria-pressed:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
    >
      {props.icon}
      {props.active ? null : (
        <Tip label={props.label} shortcut={props.shortcut} />
      )}
    </button>
  );
}
