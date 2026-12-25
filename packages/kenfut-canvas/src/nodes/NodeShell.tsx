import { Handle, Position, useConnection } from "@xyflow/react";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { useCanvasEngine, useCanvasHdScale } from "../engine/context.js";
import { resolveNodeDisplayKind } from "../engine/node-display-state.js";
import { canConnectPorts } from "../engine/validation.js";
import type {
  CanvasNodeData,
  NodePortDescriptor,
  NodeStatus,
} from "../schema/index.js";

export interface NodeShellProps {
  id: string;
  title: string;
  icon?: ReactNode;
  /** 节点类型，用于从 registry 取图标 */
  nodeType?: string;
  selected: boolean;
  data: CanvasNodeData;
  inputs: NodePortDescriptor[];
  outputs: NodePortDescriptor[];
  modelLabel?: string;
  collapsedPreview: ReactNode;
  /** 展开编辑区后是否隐藏顶部预览区，避免正文与输入框重复显示 */
  hidePreviewWhenExpanded?: boolean;
  renderExpanded?: () => ReactNode;
  className?: string;
}

const STATUS_LABELS: Record<NodeStatus, string> = {
  idle: "就绪",
  queued: "排队",
  running: "生成中",
  succeeded: "完成",
  failed: "失败",
  stale: "待更新",
};

const PORT_ROW = 26;

const CARD_COLOR_SET = new Set([
  "amber",
  "rose",
  "blue",
  "green",
  "violet",
  "coral",
  "slate",
]);

type PortConnectState = "origin" | "valid" | "invalid";

/** 参数面板折叠分组：默认收起次要项，保留摘要提示 */
export function ParamSection(props: {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      className="kfc-param-section nodrag"
      open={props.defaultOpen || undefined}
    >
      <summary className="kfc-param-section__summary">
        <span>{props.title}</span>
        <span className="kfc-param-section__right">
          {props.summary ? (
            <span className="kfc-param-section__meta">{props.summary}</span>
          ) : null}
          <ChevronDown size={12} className="kfc-param-section__chevron" />
        </span>
      </summary>
      <div className="kfc-param-section__body">{props.children}</div>
    </details>
  );
}

export const NodeShell = memo(function NodeShell(props: NodeShellProps) {
  const {
    id,
    title,
    icon,
    nodeType,
    selected,
    data,
    inputs,
    outputs,
    modelLabel,
    collapsedPreview,
    hidePreviewWhenExpanded = false,
    renderExpanded,
    className,
  } = props;

  const { store, registry } = useCanvasEngine();
  const hdScale = useCanvasHdScale();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [surfaceHeight, setSurfaceHeight] = useState<number | null>(null);

  // 仅在高倍缩放（hdScale > 1）时同步内层未缩放高度到外层占位盒，维持 React Flow 节点尺寸与连线手柄坐标不变。
  useLayoutEffect(() => {
    if (hdScale <= 1) {
      setSurfaceHeight(null);
      return;
    }
    const el = surfaceRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = el.offsetHeight;
      if (next > 0) {
        setSurfaceHeight((prev) =>
          prev !== null && Math.abs(prev - next) < 0.5 ? prev : next,
        );
      }
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hdScale]);

  const hdActive = hdScale > 1 && surfaceHeight !== null && surfaceHeight > 0;
  const outerStyle = hdActive
    ? ({
        height: surfaceHeight,
        "--kfc-hd-scale": String(hdScale),
      } as CSSProperties)
    : undefined;
  const definition = nodeType ? registry?.getNodeType(nodeType) : undefined;
  const RegistryIcon = definition?.icon;
  const iconNode = icon ?? (RegistryIcon ? <RegistryIcon size={13} /> : null);
  // 仅订阅自身聚焦状态，避免切换焦点时重渲染画布上其他无关节点。
  const isFocused = useStore(store, (state) => state.focusedNodeId === id);
  const isExpanded = data.expanded ?? isFocused;
  const status: NodeStatus = data.status ?? "idle";
  const displayKind = resolveNodeDisplayKind({
    type: nodeType ?? "generic",
    data,
  });

  // 连线拖拽中：逐端口判断能否接上，不兼容的端口与整张卡片淡化
  const connection = useConnection();
  const from = connection.inProgress ? connection.fromHandle : null;
  const portState = (
    port: NodePortDescriptor,
    side: "source" | "target",
  ): PortConnectState | undefined => {
    if (!from) return undefined;
    if (from.nodeId === id) {
      return from.id === port.id && from.type === side ? "origin" : "invalid";
    }
    if (from.type === side) return "invalid";
    const doc = store.getState().document;
    const result =
      from.type === "source"
        ? canConnectPorts(
            doc,
            {
              source: from.nodeId,
              sourceHandle: from.id ?? "out",
              target: id,
              targetHandle: port.id,
              kind: "data",
            },
            registry,
          )
        : canConnectPorts(
            doc,
            {
              source: id,
              sourceHandle: port.id,
              target: from.nodeId,
              targetHandle: from.id ?? "in",
              kind: "data",
            },
            registry,
          );
    return result.valid ? "valid" : "invalid";
  };

  const inputStates = inputs.map((port) => portState(port, "target"));
  const outputStates = outputs.map((port) => portState(port, "source"));
  const connecting = from !== null && from.nodeId !== id;
  const hasValidPort = [...inputStates, ...outputStates].includes("valid");

  const toggleExpanded = () => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { expanded: !isExpanded },
    });
  };

  const portRows = Math.max(inputs.length, outputs.length, 1);
  const cardStyle = {
    minHeight: Math.max(48, portRows * PORT_ROW + 24),
  } satisfies CSSProperties;
  const showPreview = !(isExpanded && hidePreviewWhenExpanded);
  const hasMainContent = showPreview || Boolean(data.error);

  const rawCardColor = data.params?.cardColor;
  const cardColor =
    typeof rawCardColor === "string" && CARD_COLOR_SET.has(rawCardColor)
      ? rawCardColor
      : undefined;

  return (
    <div
      data-testid={`kenfut-node-${id}`}
      data-node-type={nodeType}
      data-node-display-kind={displayKind}
      data-category={definition?.category}
      data-card-color={cardColor}
      data-expanded={isExpanded ? "true" : "false"}
      data-hd-scale={hdScale > 1 ? String(hdScale) : undefined}
      data-connect={
        connecting ? (hasValidPort ? "candidate" : "incompatible") : undefined
      }
      className={[
        "kfc-node",
        selected ? "kfc-node--selected" : "",
        isExpanded ? "kfc-node--expanded" : "kfc-node--collapsed",
        hdActive ? "kfc-node--hd" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={outerStyle}
    >
      <div ref={surfaceRef} className="kfc-node__surface">
        <div className="kfc-node__topbar">
          <div className="kfc-node__title-wrap">
            {iconNode ? (
              <span className="kfc-node__icon">{iconNode}</span>
            ) : null}
            <span className="kfc-node__title">{title}</span>
          </div>
          <div className="kfc-node__badges">
            {modelLabel ? (
              <span className="kfc-node__meta">{modelLabel}</span>
            ) : null}
            {status !== "idle" ? (
              <span className={`kfc-node__status kfc-node__status--${status}`}>
                {status === "running" ? (
                  <Loader2 size={10} className="kfc-spin" />
                ) : null}
                {STATUS_LABELS[status]}
              </span>
            ) : null}
            {renderExpanded ? (
              <button
                type="button"
                className="kfc-node__expand-toggle nodrag"
                data-testid={`toggle-expand-${id}`}
                aria-label={isExpanded ? "收起面板" : "展开参数"}
                title={isExpanded ? "收起面板" : "展开参数"}
                onClick={toggleExpanded}
              >
                {isExpanded ? (
                  <ChevronUp size={13} />
                ) : (
                  <ChevronDown size={13} />
                )}
              </button>
            ) : null}
          </div>
        </div>

        <div className="kfc-node__card" style={cardStyle}>
          {hasMainContent ? (
            <div className="kfc-node__main">
              {showPreview ? (
                <div className="kfc-node__body">{collapsedPreview}</div>
              ) : null}

              {data.error ? (
                <div className="kfc-node__error" role="alert">
                  {data.error}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="kfc-node__rail">
            {inputs.map((port, index) => (
              <PortHandle
                key={port.id}
                port={port}
                side="target"
                index={index}
                count={inputs.length}
                state={inputStates[index]}
              />
            ))}
            {outputs.map((port, index) => (
              <PortHandle
                key={port.id}
                port={port}
                side="source"
                index={index}
                count={outputs.length}
                state={outputStates[index]}
              />
            ))}
          </div>

          {isExpanded && renderExpanded ? (
            <div
              className="kfc-node__expanded nodrag"
              data-testid={`expanded-panel-${id}`}
            >
              {renderExpanded()}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});

function PortHandle(props: {
  port: NodePortDescriptor;
  side: "source" | "target";
  index: number;
  count: number;
  state: PortConnectState | undefined;
}) {
  const { port, side, index, count, state } = props;
  const label = port.label ?? port.id;
  const top = count === 1 ? "50%" : 14 + index * PORT_ROW + PORT_ROW / 2;
  return (
    <Handle
      id={port.id}
      type={side}
      position={side === "target" ? Position.Left : Position.Right}
      className="kfc-handle"
      data-port-type={port.dataType}
      data-connect={state}
      aria-label={`${side === "target" ? "输入" : "输出"} ${label}（${port.dataType}）`}
      style={{ top }}
    >
      <span className="kfc-handle__label" data-side={side}>
        {label}
        <em>{port.dataType}</em>
      </span>
    </Handle>
  );
}
