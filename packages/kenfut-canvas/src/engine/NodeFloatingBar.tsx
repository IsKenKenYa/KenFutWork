import {
  ChevronDown,
  ChevronUp,
  Copy,
  MessageSquarePlus,
  Trash2,
} from "lucide-react";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasNode } from "../schema/index.js";
import { useCanvasGlassChrome } from "./context.js";

export type CardColorId =
  | "default"
  | "amber"
  | "rose"
  | "blue"
  | "green"
  | "violet"
  | "coral"
  | "slate";

export interface CardColorOption {
  id: CardColorId;
  label: string;
  swatch: string;
}

export const KFC_CARD_COLORS: readonly CardColorOption[] = [
  { id: "default", label: "默认", swatch: "var(--kfc-surface)" },
  { id: "amber", label: "暖黄", swatch: "#e7c66b" },
  { id: "rose", label: "浅粉", swatch: "#e3a6b4" },
  { id: "blue", label: "浅蓝", swatch: "#8fb7dc" },
  { id: "green", label: "浅绿", swatch: "#96c9a2" },
  { id: "violet", label: "浅紫", swatch: "#b6a2dc" },
  { id: "coral", label: "珊瑚", swatch: "#e4a28b" },
  { id: "slate", label: "青灰", swatch: "#93a8b3" },
];

const COLOR_SUPPORTED_TYPES = new Set(["text", "annotation"]);

export interface NodeFloatingBarProps {
  node: CanvasNode;
  registry?: NodeRegistry | undefined;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onChangeCardColor: (color: CardColorId) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSendToChat?: ((node: CanvasNode) => void) | undefined;
}

function resolveNodeTitle(
  node: CanvasNode,
  registry?: NodeRegistry | undefined,
): string {
  if (typeof node.data.label === "string" && node.data.label.trim()) {
    return node.data.label.trim();
  }
  return registry?.getNodeType(node.type)?.label ?? node.type;
}

/**
 * 选中节点时浮现于画布顶部居中的毛玻璃快捷操作条。
 */
export function NodeFloatingBar(props: NodeFloatingBarProps) {
  const {
    node,
    registry,
    isExpanded,
    onToggleExpand,
    onChangeCardColor,
    onDuplicate,
    onDelete,
    onSendToChat,
  } = props;

  const renderGlassChrome = useCanvasGlassChrome();
  const title = resolveNodeTitle(node, registry);
  const definition = registry?.getNodeType(node.type);
  const Icon = definition?.icon;
  const supportsColor = COLOR_SUPPORTED_TYPES.has(node.type);
  const rawColor = node.data.params?.cardColor;
  const activeColor: CardColorId =
    typeof rawColor === "string" &&
    KFC_CARD_COLORS.some((item) => item.id === rawColor)
      ? (rawColor as CardColorId)
      : "default";

  return (
    <div
      role="toolbar"
      aria-label="选中节点快捷操作"
      data-testid="kfc-node-floating-bar"
      data-glass-host={renderGlassChrome ? "" : undefined}
      className="kfc-floating-bar nodrag nopan nowheel"
    >
      {renderGlassChrome?.({
        surface: "hybrid",
        floating: true,
        swell: false,
        flash: 0.75,
        pull: false,
      })}
      <div className="kfc-floating-bar__content">
        <div className="kfc-floating-bar__identity">
          {Icon ? (
            <span
              className="kfc-floating-bar__icon"
              data-category={definition?.category}
            >
              <Icon size={13} />
            </span>
          ) : null}
          <span className="kfc-floating-bar__title" title={title}>
            {title}
          </span>
        </div>

        {supportsColor ? (
          <>
            <span className="kfc-floating-bar__sep" aria-hidden="true" />
            <fieldset
              className="kfc-floating-bar__colors"
              aria-label="卡片背景色调"
            >
              {KFC_CARD_COLORS.map((color) => {
                const pressed = activeColor === color.id;
                return (
                  <button
                    key={color.id}
                    type="button"
                    className="kfc-floating-bar__swatch"
                    data-card-color={color.id}
                    aria-label={`背景色：${color.label}`}
                    aria-pressed={pressed}
                    title={color.label}
                    style={{ background: color.swatch }}
                    onClick={() => onChangeCardColor(color.id)}
                  />
                );
              })}
            </fieldset>
          </>
        ) : null}

        <span className="kfc-floating-bar__sep" aria-hidden="true" />

        <div className="kfc-floating-bar__actions">
          <button
            type="button"
            className="kfc-floating-bar__btn"
            aria-pressed={isExpanded}
            aria-label={isExpanded ? "收起面板" : "展开参数"}
            title={isExpanded ? "收起面板" : "展开参数"}
            onClick={onToggleExpand}
          >
            {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{isExpanded ? "收起面板" : "展开参数"}</span>
          </button>

          {onSendToChat ? (
            <button
              type="button"
              className="kfc-floating-bar__btn"
              aria-label="添加到对话"
              title="添加到对话"
              onClick={() => onSendToChat(node)}
            >
              <MessageSquarePlus size={14} />
              <span>添加到对话</span>
            </button>
          ) : null}

          <button
            type="button"
            className="kfc-floating-bar__btn"
            aria-label="创建副本"
            title="创建副本"
            onClick={onDuplicate}
          >
            <Copy size={14} />
            <span>创建副本</span>
          </button>

          <button
            type="button"
            className="kfc-floating-bar__btn kfc-floating-bar__btn--danger"
            aria-label="删除"
            title="删除"
            onClick={onDelete}
          >
            <Trash2 size={14} />
            <span>删除</span>
          </button>
        </div>
      </div>
    </div>
  );
}
