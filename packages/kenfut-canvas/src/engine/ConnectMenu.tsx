import { useEffect, useRef } from "react";
import type { NodeRegistry } from "../registry/types.js";
import { useCanvasGlassChrome } from "./context.js";
import type { ConnectableNodeType } from "./validation.js";

export interface ConnectMenuProps {
  /** 相对画布根容器的像素位置 */
  x: number;
  y: number;
  items: ConnectableNodeType[];
  registry: NodeRegistry;
  onPick: (item: ConnectableNodeType) => void;
  onClose: () => void;
}

/**
 * 从端口拖出连线并松手在空白处时，列出能直接接上的节点类型。
 */
export function ConnectMenu(props: ConnectMenuProps) {
  const { x, y, items, registry, onPick, onClose } = props;
  const renderGlassChrome = useCanvasGlassChrome();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="创建并连接节点"
      data-glass-host={renderGlassChrome ? "" : undefined}
      className="kfc-connect-menu"
      style={{ left: x, top: y }}
    >
      {renderGlassChrome?.({
        surface: "frosted",
        floating: true,
        swell: false,
        pull: false,
      })}
      <div className="kfc-connect-menu__title">创建并连接</div>
      {items.length === 0 ? (
        <div className="kfc-connect-menu__empty">没有可连接的卡片类型</div>
      ) : (
        items.map((item) => {
          const Icon = registry.getNodeType(item.type)?.icon;
          return (
            <button
              key={item.type}
              type="button"
              role="menuitem"
              className="kfc-connect-menu__item"
              onClick={() => onPick(item)}
            >
              {Icon ? <Icon size={14} /> : null}
              <span>{item.label}</span>
            </button>
          );
        })
      )}
    </div>
  );
}
