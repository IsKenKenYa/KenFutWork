"use client";

import type { NodeRegistry } from "@kenfut/canvas";
import {
  Box,
  ChevronsUpDown,
  FolderKanban,
  GripHorizontal,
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
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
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
const TOOLBAR_OFFSET_STORAGE_KEY = "kenfut-canvas:toolbar-offset";

interface ToolbarOffset {
  x: number;
  y: number;
}

function readStoredToolbarOffset(): ToolbarOffset {
  try {
    const raw = window.localStorage.getItem(TOOLBAR_OFFSET_STORAGE_KEY);
    if (!raw) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as Partial<ToolbarOffset>;
    if (
      typeof parsed.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // 忽略受限环境或无效缓存
  }
  return { x: 0, y: 0 };
}

function writeStoredToolbarOffset(offset: ToolbarOffset): void {
  try {
    window.localStorage.setItem(
      TOOLBAR_OFFSET_STORAGE_KEY,
      JSON.stringify(offset),
    );
  } catch {
    // 忽略受限环境写入失败
  }
}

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
 * 画布左侧竖向快捷栏（TapNow 风格）：支持拖拽定位与双击复位，同类节点收进分组展开，整条工具栏可收起。
 * 节点图标来自 registry，与节点卡片保持一致。
 */
export function KenFutCanvasToolbar(props: KenFutCanvasToolbarProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [offset, setOffset] = useState<ToolbarOffset>(() =>
    readStoredToolbarOffset(),
  );
  const [openLeft, setOpenLeft] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    lastOffset: ToolbarOffset;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
    parentLeft: number;
    parentWidth: number;
    barLeft: number;
    barWidth: number;
  } | null>(null);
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

  const handleDragPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    event.stopPropagation();
    const capsuleEl = capsuleRef.current;
    const parentEl =
      (rootRef.current?.offsetParent as HTMLElement | null) ??
      rootRef.current?.parentElement;
    const parentRect = parentEl?.getBoundingClientRect();
    const barRect = capsuleEl?.getBoundingClientRect();
    const hasBounds = Boolean(
      parentRect &&
        barRect &&
        parentRect.width > 0 &&
        parentRect.height > 0 &&
        barRect.width > 0 &&
        barRect.height > 0,
    );
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
      lastOffset: offset,
      minDx:
        hasBounds && parentRect && barRect
          ? parentRect.left + 8 - barRect.left
          : Number.NEGATIVE_INFINITY,
      maxDx:
        hasBounds && parentRect && barRect
          ? parentRect.right - 8 - barRect.right
          : Number.POSITIVE_INFINITY,
      minDy:
        hasBounds && parentRect && barRect
          ? parentRect.top + 8 - barRect.top
          : Number.NEGATIVE_INFINITY,
      maxDy:
        hasBounds && parentRect && barRect
          ? parentRect.bottom - 8 - barRect.bottom
          : Number.POSITIVE_INFINITY,
      parentLeft: parentRect?.left ?? 0,
      parentWidth: parentRect?.width ?? 0,
      barLeft: barRect?.left ?? 0,
      barWidth: barRect?.width ?? 0,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleDragPointerMove = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = Math.min(
      drag.maxDx,
      Math.max(drag.minDx, event.clientX - drag.startX),
    );
    const dy = Math.min(
      drag.maxDy,
      Math.max(drag.minDy, event.clientY - drag.startY),
    );
    const nextOffset = { x: drag.originX + dx, y: drag.originY + dy };
    drag.lastOffset = nextOffset;
    setOffset(nextOffset);
    if (drag.parentWidth > 0) {
      setOpenLeft(
        drag.barLeft + dx + drag.barWidth / 2 - drag.parentLeft >
          drag.parentWidth * 0.5,
      );
    }
  };

  const handleDragPointerEnd = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    writeStoredToolbarOffset(drag.lastOffset);
  };

  const handleDragReset = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const zero = { x: 0, y: 0 };
    setOffset(zero);
    setOpenLeft(false);
    writeStoredToolbarOffset(zero);
  };

  const tipSide = openLeft ? "left" : "right";

  return (
    <div
      ref={rootRef}
      style={{
        transform: `translate3d(${offset.x}px, calc(-50% + ${offset.y}px), 0)`,
      }}
      className={`pointer-events-none absolute top-1/2 left-3.5 z-20 flex items-center ${
        openLeft ? "flex-row-reverse" : ""
      }`}
    >
      <div
        ref={capsuleRef}
        role="toolbar"
        aria-label="画布节点工具栏"
        aria-orientation="vertical"
        className="pointer-events-auto flex flex-col items-center rounded-full border border-black/[0.08] bg-card/88 p-1.5 shadow-[0_10px_28px_rgba(15,23,42,0.1),0_1px_2px_rgba(15,23,42,0.05)] backdrop-blur-xl dark:border-white/[0.09] dark:shadow-[0_12px_32px_rgba(0,0,0,0.42)]"
      >
        <button
          type="button"
          aria-label="拖动工具栏位置"
          title="拖动调整位置（双击复位）"
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={handleDragPointerEnd}
          onPointerCancel={handleDragPointerEnd}
          onDoubleClick={handleDragReset}
          className="flex h-5 w-7 shrink-0 cursor-grab items-center justify-center rounded-full text-foreground/45 transition-colors hover:text-foreground active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          style={{ touchAction: "none" }}
        >
          <GripHorizontal className="h-3.5 w-3.5" />
        </button>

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
          <Tip label={collapsed ? "展开工具栏" : "收起工具栏"} side={tipSide} />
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
                tipSide={tipSide}
                icon={<group.icon className="h-4 w-4" />}
                onClick={() =>
                  setOpenGroupId((id) => (id === group.id ? null : group.id))
                }
              />
            ))}
            <span className="my-1 h-px w-5 shrink-0 bg-border/70" />
            <ToolbarButton
              label="自动整理"
              tipSide={tipSide}
              icon={<Workflow className="h-4 w-4" />}
              onClick={props.onAutoLayout}
            />
            <ToolbarButton
              label="撤销"
              shortcut="⌘Z"
              tipSide={tipSide}
              icon={<Undo2 className="h-4 w-4" />}
              onClick={props.onUndo}
            />
            <ToolbarButton
              label="重做"
              shortcut="⇧⌘Z"
              tipSide={tipSide}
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
        className={`pointer-events-none flex min-w-[144px] scale-95 flex-col gap-0.5 rounded-[14px] border border-black/[0.08] bg-card/92 p-1.5 opacity-0 shadow-[0_10px_28px_rgba(15,23,42,0.1),0_1px_2px_rgba(15,23,42,0.05)] backdrop-blur-xl transition-[opacity,transform] duration-150 data-[open=true]:pointer-events-auto data-[open=true]:translate-x-0 data-[open=true]:scale-100 data-[open=true]:opacity-100 dark:border-white/[0.09] dark:shadow-[0_12px_32px_rgba(0,0,0,0.42)] ${
          openLeft
            ? "mr-2.5 origin-right translate-x-1"
            : "ml-2.5 origin-left -translate-x-1"
        }`}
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

function Tip(props: {
  label: string;
  shortcut?: string | undefined;
  side?: "left" | "right";
}) {
  const posClass =
    props.side === "left" ? "right-full mr-2.5" : "left-full ml-2.5";
  return (
    <span
      role="tooltip"
      className={`pointer-events-none absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 ${posClass}`}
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
  tipSide?: "left" | "right";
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
        <Tip
          label={props.label}
          shortcut={props.shortcut}
          {...(props.tipSide ? { side: props.tipSide } : {})}
        />
      )}
    </button>
  );
}
