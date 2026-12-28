import { MiniMap, Panel, useReactFlow } from "@xyflow/react";
import {
  Eye,
  EyeOff,
  GripVertical,
  HelpCircle,
  Map as MapIcon,
  Maximize,
  Minus,
  Palette,
  Plus,
} from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCanvasGlassChrome } from "./context.js";
import {
  type KenFutCanvasHostTheme,
  type KenFutCanvasThemeId,
  KFC_THEMES,
} from "./themes.js";

export interface ViewBarProps {
  zoom: number;
  showMiniMap: boolean;
  /** 连线显示状态；与 onToggleEdgesVisible 同时提供时显示连线显隐按钮 */
  edgesVisible?: boolean | undefined;
  onToggleEdgesVisible?: (() => void) | undefined;
  /** 当前主题；与 onThemeChange 同时提供时显示主题选择器 */
  theme?: KenFutCanvasThemeId | undefined;
  onThemeChange?: ((theme: KenFutCanvasThemeId) => void) | undefined;
  /** 宿主联动主题信息（仅宿主接入联动时提供） */
  hostTheme?: KenFutCanvasHostTheme | undefined;
  followHostTheme?: boolean | undefined;
  onFollowHostThemeChange?: ((follow: boolean) => void) | undefined;
}

interface ViewBarOffset {
  x: number;
  y: number;
}

const VIEWBAR_OFFSET_STORAGE_KEY = "kenfut-canvas:viewbar-offset";

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: "⌘Z", desc: "撤销" },
  { keys: "⇧⌘Z", desc: "重做" },
  { keys: "⌘0", desc: "适应视图" },
  { keys: "Delete", desc: "删除选中" },
  { keys: "拖出端口到空白处", desc: "创建并连接" },
];

function readStoredOffset(): ViewBarOffset {
  try {
    const raw = window.localStorage.getItem(VIEWBAR_OFFSET_STORAGE_KEY);
    if (!raw) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as Partial<ViewBarOffset>;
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

function writeStoredOffset(offset: ViewBarOffset): void {
  try {
    window.localStorage.setItem(
      VIEWBAR_OFFSET_STORAGE_KEY,
      JSON.stringify(offset),
    );
  } catch {
    // 忽略受限环境写入失败
  }
}

/**
 * 左下角视图控制：小地图开关（带展开动画）、缩放滑块与快捷按钮、独立快捷键帮助入口，并支持拖拽调位与双击复位。
 */
export function ViewBar(props: ViewBarProps) {
  const {
    zoom,
    showMiniMap,
    edgesVisible = true,
    onToggleEdgesVisible,
    theme,
    onThemeChange,
    hostTheme,
    followHostTheme = false,
    onFollowHostThemeChange,
  } = props;
  const renderGlassChrome = useCanvasGlassChrome();
  const supportsHostLink = Boolean(hostTheme && onFollowHostThemeChange);
  const hostSwatch: readonly [string, string, string, string, string] =
    hostTheme?.swatch ??
    (hostTheme?.scheme === "light"
      ? ["#f7f8fa", "#ffffff", "#2e63fa", "#3f6f8f", "#b8572f"]
      : ["#111317", "#1b2029", "#7ea2ff", "#7fa7a0", "#d9a15b"]);
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const [miniMapOpen, setMiniMapOpen] = useState(false);
  const [popover, setPopover] = useState<"help" | "theme" | null>(null);
  const helpOpen = popover === "help";
  const [offset, setOffset] = useState<ViewBarOffset>(() => readStoredOffset());
  const [placeBelow, setPlaceBelow] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    lastOffset: ViewBarOffset;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
    canvasTop: number;
    canvasHeight: number;
    rowTop: number;
  } | null>(null);
  const zoomPercent = Math.min(250, Math.max(10, Math.round(zoom * 100)));

  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) {
        setPopover(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPopover(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [popover]);

  const handleDragPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    event.stopPropagation();
    const rowEl = rowRef.current;
    const rootEl = barRef.current?.closest(".kfc-canvas-root");
    const canvasRect = rootEl?.getBoundingClientRect();
    const rowRect = rowEl?.getBoundingClientRect();
    const hasBounds = Boolean(
      canvasRect &&
        rowRect &&
        canvasRect.width > 0 &&
        canvasRect.height > 0 &&
        rowRect.width > 0 &&
        rowRect.height > 0,
    );
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
      lastOffset: offset,
      minDx:
        hasBounds && canvasRect && rowRect
          ? canvasRect.left + 8 - rowRect.left
          : Number.NEGATIVE_INFINITY,
      maxDx:
        hasBounds && canvasRect && rowRect
          ? canvasRect.right - 8 - rowRect.right
          : Number.POSITIVE_INFINITY,
      minDy:
        hasBounds && canvasRect && rowRect
          ? canvasRect.top + 8 - rowRect.top
          : Number.NEGATIVE_INFINITY,
      maxDy:
        hasBounds && canvasRect && rowRect
          ? canvasRect.bottom - 8 - rowRect.bottom
          : Number.POSITIVE_INFINITY,
      canvasTop: canvasRect?.top ?? 0,
      canvasHeight: canvasRect?.height ?? 0,
      rowTop: rowRect?.top ?? 0,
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
    if (drag.canvasHeight > 0) {
      setPlaceBelow(
        drag.rowTop + dy - drag.canvasTop < drag.canvasHeight * 0.35,
      );
    }
  };

  const notifyGlassMeasure = () => {
    if (!renderGlassChrome) return;
    requestAnimationFrame(() => {
      const hosts = barRef.current?.querySelectorAll("[data-glass-host]");
      if (!hosts) return;
      for (const host of hosts) {
        host.dispatchEvent(new Event("glass-measure"));
      }
    });
  };

  const handleDragPointerEnd = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    writeStoredOffset(drag.lastOffset);
    notifyGlassMeasure();
  };

  const handleDragReset = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const zero = { x: 0, y: 0 };
    setOffset(zero);
    setPlaceBelow(false);
    writeStoredOffset(zero);
    notifyGlassMeasure();
  };

  return (
    <Panel position="bottom-left" className="kfc-viewbar">
      <div
        ref={barRef}
        className="kfc-viewbar__stack nodrag nopan"
        data-placement={placeBelow ? "bottom" : "top"}
        style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
      >
        {helpOpen ? (
          <div
            role="dialog"
            aria-label="快捷键说明"
            data-glass-host={renderGlassChrome ? "" : undefined}
            className="kfc-shortcuts-popover"
          >
            {renderGlassChrome?.({
              surface: "frosted",
              floating: true,
              swell: false,
              pull: false,
            })}
            <div className="kfc-shortcuts-popover__title">画布操作提示</div>
            <ul className="kfc-shortcuts-popover__list">
              {SHORTCUTS.map((item) => (
                <li key={item.keys} className="kfc-shortcuts-popover__row">
                  <span>{item.desc}</span>
                  <kbd>{item.keys}</kbd>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {popover === "theme" && onThemeChange ? (
          <div
            role="dialog"
            aria-label="画布主题"
            data-glass-host={renderGlassChrome ? "" : undefined}
            className="kfc-theme-picker"
          >
            {renderGlassChrome?.({
              surface: "frosted",
              floating: true,
              swell: false,
              pull: false,
            })}
            <div className="kfc-theme-picker__title">画布主题</div>
            <div role="radiogroup" aria-label="画布主题选项">
              {supportsHostLink ? (
                <>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={followHostTheme}
                    className="kfc-theme-option kfc-theme-option--host"
                    onClick={() => onFollowHostThemeChange?.(true)}
                  >
                    <span
                      className="kfc-theme-option__swatch"
                      aria-hidden="true"
                    >
                      {hostSwatch.map((color, index) => (
                        <span
                          // biome-ignore lint/suspicious/noArrayIndexKey: 色样顺序固定
                          key={index}
                          style={{ background: color }}
                        />
                      ))}
                    </span>
                    <span className="kfc-theme-option__name">
                      跟随宿主主题
                      {hostTheme?.label ? ` · ${hostTheme.label}` : ""}
                    </span>
                    <span className="kfc-theme-option__desc">
                      自动同步外部工作台配色与表面材质
                    </span>
                  </button>
                  <div className="kfc-theme-picker__section">独立画布预设</div>
                </>
              ) : null}
              <div className="kfc-theme-picker__grid">
                {KFC_THEMES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={!followHostTheme && item.id === theme}
                    className="kfc-theme-option"
                    onClick={() => {
                      if (followHostTheme) onFollowHostThemeChange?.(false);
                      onThemeChange(item.id);
                    }}
                  >
                    <span
                      className="kfc-theme-option__swatch"
                      aria-hidden="true"
                    >
                      {item.swatch.map((color, index) => (
                        <span
                          // biome-ignore lint/suspicious/noArrayIndexKey: 色样顺序固定
                          key={index}
                          style={{ background: color }}
                        />
                      ))}
                    </span>
                    <span className="kfc-theme-option__name">{item.label}</span>
                    <span className="kfc-theme-option__desc">
                      {item.description}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
        {/* 仅在展开时挂载 MiniMap，避免折叠态每帧参与 React Flow 坐标同步 */}
        {showMiniMap && miniMapOpen ? (
          <div className="kfc-minimap-wrap" data-open="true">
            <MiniMap
              pannable
              zoomable
              nodeBorderRadius={6}
              style={{ width: 148, height: 96, position: "static", margin: 0 }}
            />
          </div>
        ) : null}
        <div ref={rowRef} className="kfc-viewbar__row">
          <div
            className="kfc-viewbar__pill"
            role="toolbar"
            aria-label="视图控制"
            data-glass-host={renderGlassChrome ? "" : undefined}
          >
            {renderGlassChrome?.({
              surface: "hybrid",
              floating: true,
              swell: false,
              flash: 0.75,
              pull: false,
            })}
            <button
              type="button"
              className="kfc-viewbar__drag nodrag nopan"
              aria-label="拖动视图控制栏"
              title="拖动调整位置（双击复位）"
              onPointerDown={handleDragPointerDown}
              onPointerMove={handleDragPointerMove}
              onPointerUp={handleDragPointerEnd}
              onPointerCancel={handleDragPointerEnd}
              onDoubleClick={handleDragReset}
            >
              <GripVertical size={14} />
            </button>
            {showMiniMap ? (
              <>
                <button
                  type="button"
                  className="kfc-viewbar__btn"
                  aria-pressed={miniMapOpen}
                  aria-label={miniMapOpen ? "关闭小地图" : "打开小地图"}
                  title={miniMapOpen ? "关闭小地图" : "打开小地图"}
                  onClick={() => setMiniMapOpen((open) => !open)}
                >
                  <MapIcon size={15} />
                </button>
                <span className="kfc-viewbar__sep" aria-hidden="true" />
              </>
            ) : null}
            <button
              type="button"
              className="kfc-viewbar__btn"
              aria-label="缩小"
              title="缩小"
              onClick={() => void zoomOut({ duration: 160 })}
            >
              <Minus size={16} />
            </button>
            <input
              type="range"
              className="kfc-viewbar__slider"
              min={10}
              max={250}
              step={5}
              value={zoomPercent}
              aria-label="缩放比例"
              title={`缩放 ${zoomPercent}%`}
              onChange={(event) =>
                void zoomTo(Number(event.target.value) / 100, { duration: 80 })
              }
            />
            <button
              type="button"
              className="kfc-viewbar__zoom"
              aria-label="重置为 100%"
              title="重置为 100%"
              onClick={() => void zoomTo(1, { duration: 160 })}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="kfc-viewbar__btn"
              aria-label="放大"
              title="放大"
              onClick={() => void zoomIn({ duration: 160 })}
            >
              <Plus size={16} />
            </button>
            <button
              type="button"
              className="kfc-viewbar__btn"
              aria-label="适应视图"
              title="适应视图（⌘0）"
              onClick={() => void fitView({ padding: 0.16, duration: 200 })}
            >
              <Maximize size={16} />
            </button>
            {onToggleEdgesVisible ? (
              <>
                <span className="kfc-viewbar__sep" aria-hidden="true" />
                <button
                  type="button"
                  className="kfc-viewbar__btn"
                  aria-pressed={edgesVisible}
                  aria-label={edgesVisible ? "隐藏连线" : "显示连线"}
                  title={edgesVisible ? "隐藏连线" : "显示连线"}
                  onClick={onToggleEdgesVisible}
                >
                  {edgesVisible ? <Eye size={15} /> : <EyeOff size={15} />}
                </button>
              </>
            ) : null}
          </div>
          {onThemeChange ? (
            <button
              type="button"
              data-glass-host={renderGlassChrome ? "" : undefined}
              className="kfc-viewbar__help-btn"
              aria-pressed={popover === "theme"}
              aria-label="画布主题"
              title="画布主题"
              onClick={() =>
                setPopover((open) => (open === "theme" ? null : "theme"))
              }
            >
              {renderGlassChrome?.({
                surface: "hybrid",
                floating: true,
                swell: true,
                pull: true,
              })}
              <Palette size={16} />
            </button>
          ) : null}
          <button
            type="button"
            data-glass-host={renderGlassChrome ? "" : undefined}
            className="kfc-viewbar__help-btn"
            aria-pressed={helpOpen}
            aria-label="快捷键说明"
            title="快捷键说明"
            onClick={() =>
              setPopover((open) => (open === "help" ? null : "help"))
            }
          >
            {renderGlassChrome?.({
              surface: "hybrid",
              floating: true,
              swell: true,
              pull: true,
            })}
            <HelpCircle size={16} />
          </button>
        </div>
      </div>
    </Panel>
  );
}
