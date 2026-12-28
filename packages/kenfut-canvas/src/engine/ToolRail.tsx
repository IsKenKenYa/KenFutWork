import { ChevronsUpDown, GripHorizontal, Plus, Puzzle } from "lucide-react";
import {
  type ComponentType,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCanvasEngine } from "./context.js";

type RailIcon = ComponentType<{ size?: number | string; className?: string }>;

export interface ToolRailItem {
  type: string;
  label: string;
  /** registry 未注册该类型（如懒加载节点）时使用的图标 */
  icon?: RailIcon;
}

export interface ToolRailGroup {
  id: string;
  label: string;
  icon: RailIcon;
  items: ToolRailItem[];
}

export interface ToolRailAction {
  id: string;
  label: string;
  icon: RailIcon;
  shortcut?: string;
  onClick: () => void;
}

export interface ToolRailProps {
  groups: ToolRailGroup[];
  actions?: ToolRailAction[];
  onAddNode: (type: string) => void;
  ariaLabel?: string;
  /** 记住拖动位置的 localStorage key */
  storageKey?: string;
}

interface Offset {
  x: number;
  y: number;
}

function readOffset(key: string): Offset {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(key) ?? "null",
    ) as Partial<Offset> | null;
    if (
      parsed &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      typeof parsed.x === "number" &&
      typeof parsed.y === "number"
    ) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // 受限环境或缓存损坏时回到默认位置
  }
  return { x: 0, y: 0 };
}

function writeOffset(key: string, offset: Offset): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(offset));
  } catch {
    // 受限环境写入失败不影响使用
  }
}

/**
 * 画布左侧竖向工具栏：分组按钮向侧边展开节点菜单，整条可收起，可拖动定位并双击复位。
 * 节点图标与分类色来自 registry，颜色随画布主题变化。
 */
export function ToolRail(props: ToolRailProps) {
  const {
    groups,
    actions = [],
    onAddNode,
    ariaLabel = "画布工具栏",
    storageKey = "kenfut-canvas:toolbar-offset",
  } = props;
  const { registry, renderGlassChrome } = useCanvasEngine();
  const [collapsed, setCollapsed] = useState(false);
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);
  const [offset, setOffset] = useState<Offset>(() => readOffset(storageKey));
  const [side, setSide] = useState<"right" | "left">("right");
  const rootRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origin: Offset;
    last: Offset;
    bounds: { minX: number; maxX: number; minY: number; maxY: number };
    parentLeft: number;
    parentWidth: number;
    barCenter: number;
  } | null>(null);
  const knownTypes = new Set(
    groups.flatMap((group) => group.items.map((item) => item.type)),
  );
  const extraItems: ToolRailItem[] = (registry?.listNodeTypes() ?? [])
    .filter((def) => !knownTypes.has(def.type))
    .map((def) => ({
      type: def.type,
      label: def.label,
      ...(def.icon ? { icon: def.icon } : {}),
    }));
  const resolvedGroups: ToolRailGroup[] =
    extraItems.length > 0
      ? [
          ...groups,
          {
            id: "extensions",
            label: "扩展应用",
            icon: Puzzle,
            items: extraItems,
          },
        ]
      : groups;
  const openGroup = resolvedGroups.find((group) => group.id === openGroupId);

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

  const onGripDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const parent = rootRef.current?.parentElement?.getBoundingClientRect();
    const bar = capsuleRef.current?.getBoundingClientRect();
    const measurable = Boolean(parent?.width && bar?.width);
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      origin: offset,
      last: offset,
      bounds:
        measurable && parent && bar
          ? {
              minX: parent.left + 8 - bar.left,
              maxX: parent.right - 8 - bar.right,
              minY: parent.top + 8 - bar.top,
              maxY: parent.bottom - 8 - bar.bottom,
            }
          : {
              minX: Number.NEGATIVE_INFINITY,
              maxX: Number.POSITIVE_INFINITY,
              minY: Number.NEGATIVE_INFINITY,
              maxY: Number.POSITIVE_INFINITY,
            },
      parentLeft: parent?.left ?? 0,
      parentWidth: parent?.width ?? 0,
      barCenter: bar ? bar.left + bar.width / 2 : 0,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onGripMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { bounds } = drag;
    const dx = Math.min(
      bounds.maxX,
      Math.max(bounds.minX, event.clientX - drag.startX),
    );
    const dy = Math.min(
      bounds.maxY,
      Math.max(bounds.minY, event.clientY - drag.startY),
    );
    drag.last = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    setOffset(drag.last);
    if (drag.parentWidth > 0) {
      setSide(
        drag.barCenter + dx - drag.parentLeft > drag.parentWidth / 2
          ? "left"
          : "right",
      );
    }
  };

  const notifyGlassMeasure = () => {
    if (!renderGlassChrome) return;
    requestAnimationFrame(() => {
      const hosts = rootRef.current?.querySelectorAll("[data-glass-host]");
      if (!hosts) return;
      for (const host of hosts) {
        host.dispatchEvent(new Event("glass-measure"));
      }
    });
  };

  const onGripUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    writeOffset(storageKey, drag.last);
    notifyGlassMeasure();
  };

  const onGripReset = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const zero = { x: 0, y: 0 };
    setOffset(zero);
    setSide("right");
    writeOffset(storageKey, zero);
    notifyGlassMeasure();
  };

  return (
    <div
      ref={rootRef}
      className="kfc-rail nodrag nopan nowheel"
      data-side={side}
      style={{
        transform: `translate3d(${offset.x}px, calc(-50% + ${offset.y}px), 0)`,
      }}
    >
      <div
        ref={capsuleRef}
        role="toolbar"
        aria-label={ariaLabel}
        aria-orientation="vertical"
        data-glass-host={renderGlassChrome ? "" : undefined}
        className="kfc-rail__capsule"
      >
        {renderGlassChrome?.({
          surface: "hybrid",
          floating: true,
          swell: false,
          flash: 0.75,
          pull: false,
          restHeight: 42,
        })}
        <button
          type="button"
          className="kfc-rail__grip"
          aria-label="拖动工具栏位置"
          title="拖动调整位置（双击复位）"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
          onDoubleClick={onGripReset}
        >
          <GripHorizontal size={14} />
        </button>
        <button
          type="button"
          className="kfc-rail__btn kfc-rail__btn--solid"
          aria-label={collapsed ? "展开工具栏" : "收起工具栏"}
          aria-expanded={!collapsed}
          onClick={() => {
            setOpenGroupId(null);
            setCollapsed((value) => !value);
          }}
        >
          {collapsed ? <Plus size={16} /> : <ChevronsUpDown size={16} />}
          <span className="kfc-tip" role="tooltip">
            {collapsed ? "展开工具栏" : "收起工具栏"}
          </span>
        </button>
        <div
          className="kfc-rail__collapse"
          data-collapsed={collapsed}
          aria-hidden={collapsed}
          inert={collapsed}
        >
          <div>
            <span className="kfc-rail__sep" />
            {resolvedGroups.map((group) => (
              <button
                key={group.id}
                type="button"
                className="kfc-rail__btn"
                aria-label={group.label}
                aria-pressed={openGroupId === group.id}
                onClick={() =>
                  setOpenGroupId((id) => (id === group.id ? null : group.id))
                }
              >
                <group.icon size={16} />
                {openGroupId === group.id ? null : (
                  <span className="kfc-tip" role="tooltip">
                    {group.label}
                  </span>
                )}
              </button>
            ))}
            {actions.length > 0 ? <span className="kfc-rail__sep" /> : null}
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className="kfc-rail__btn"
                aria-label={action.label}
                onClick={action.onClick}
              >
                <action.icon size={16} />
                <span className="kfc-tip" role="tooltip">
                  {action.label}
                  {action.shortcut ? <kbd>{action.shortcut}</kbd> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        role="menu"
        aria-label={openGroup?.label}
        data-glass-host={renderGlassChrome && openGroup ? "" : undefined}
        className="kfc-rail__menu"
        data-open={Boolean(openGroup)}
      >
        {openGroup
          ? renderGlassChrome?.({
              surface: "frosted",
              floating: true,
              swell: false,
              pull: false,
            })
          : null}
        {openGroup ? (
          <div className="kfc-rail__menu-title">{openGroup.label}</div>
        ) : null}
        {openGroup?.items.map((item) => {
          const definition = registry?.getNodeType(item.type);
          const Icon = definition?.icon ?? item.icon;
          return (
            <button
              key={item.type}
              type="button"
              role="menuitem"
              className="kfc-rail__item"
              data-category={definition?.category}
              onClick={() => {
                onAddNode(item.type);
                setOpenGroupId(null);
              }}
            >
              {Icon ? <Icon size={15} /> : null}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
