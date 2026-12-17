import { MiniMap, Panel, useReactFlow } from "@xyflow/react";
import {
  HelpCircle,
  Map as MapIcon,
  Maximize,
  Minus,
  Plus,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface ViewBarProps {
  zoom: number;
  showMiniMap: boolean;
}

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: "⌘Z", desc: "撤销" },
  { keys: "⇧⌘Z", desc: "重做" },
  { keys: "⌘0", desc: "适应视图" },
  { keys: "Delete", desc: "删除选中" },
  { keys: "拖出端口到空白处", desc: "创建并连接" },
];

/**
 * 左下角视图控制：小地图开关（带展开动画）、缩放滑块与快捷按钮、独立快捷键帮助入口。
 */
export function ViewBar(props: ViewBarProps) {
  const { zoom, showMiniMap } = props;
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const [miniMapOpen, setMiniMapOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const zoomPercent = Math.min(250, Math.max(10, Math.round(zoom * 100)));

  useEffect(() => {
    if (!helpOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) {
        setHelpOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHelpOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [helpOpen]);

  return (
    <Panel position="bottom-left" className="kfc-viewbar">
      <div ref={barRef} className="kfc-viewbar__stack">
        {helpOpen ? (
          <div
            role="dialog"
            aria-label="快捷键说明"
            className="kfc-shortcuts-popover"
          >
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
        {showMiniMap ? (
          <div className="kfc-minimap-wrap" data-open={miniMapOpen}>
            <MiniMap
              pannable
              zoomable
              style={{ width: 148, height: 96, position: "static", margin: 0 }}
            />
          </div>
        ) : null}
        <div className="kfc-viewbar__row">
          <div
            className="kfc-viewbar__pill"
            role="toolbar"
            aria-label="视图控制"
          >
            {showMiniMap ? (
              <button
                type="button"
                className="kfc-viewbar__btn"
                aria-pressed={miniMapOpen}
                aria-label={miniMapOpen ? "关闭小地图" : "打开小地图"}
                title={miniMapOpen ? "关闭小地图" : "打开小地图"}
                onClick={() => setMiniMapOpen((open) => !open)}
              >
                <MapIcon size={16} />
              </button>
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
          </div>
          <button
            type="button"
            className="kfc-viewbar__help-btn"
            aria-pressed={helpOpen}
            aria-label="快捷键说明"
            title="快捷键说明"
            onClick={() => setHelpOpen((open) => !open)}
          >
            <HelpCircle size={16} />
          </button>
        </div>
      </div>
    </Panel>
  );
}
