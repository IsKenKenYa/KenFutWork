import { Handle, Position } from "@xyflow/react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { useCanvasEngine } from "../engine/context.js";
import type {
  CanvasNodeData,
  NodePortDescriptor,
  NodeStatus,
} from "../schema/index.js";

export interface NodeShellProps {
  id: string;
  title: string;
  icon?: ReactNode;
  selected: boolean;
  data: CanvasNodeData;
  inputs: NodePortDescriptor[];
  outputs: NodePortDescriptor[];
  modelLabel?: string;
  collapsedPreview: ReactNode;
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

export function NodeShell(props: NodeShellProps) {
  const {
    id,
    title,
    icon,
    selected,
    data,
    inputs,
    outputs,
    modelLabel,
    collapsedPreview,
    renderExpanded,
    className,
  } = props;

  const { store } = useCanvasEngine();
  const focusedNodeId = useStore(store, (state) => state.focusedNodeId);
  const isExpanded = data.expanded ?? focusedNodeId === id;
  const status: NodeStatus = data.status ?? "idle";

  const toggleExpanded = () => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { expanded: !isExpanded },
    });
  };

  return (
    <div
      data-testid={`kenfut-node-${id}`}
      data-expanded={isExpanded ? "true" : "false"}
      className={[
        "kfc-node",
        selected ? "kfc-node--selected" : "",
        isExpanded ? "kfc-node--expanded" : "kfc-node--collapsed",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="kfc-node__header">
        <div className="kfc-node__title-wrap">
          {icon}
          <span className="kfc-node__title">{title}</span>
        </div>
        <div className="kfc-node__badges">
          {modelLabel ? (
            <span className="kfc-node__model-badge">{modelLabel}</span>
          ) : null}
          <span className={`kfc-node__status kfc-node__status--${status}`}>
            {STATUS_LABELS[status]}
          </span>
        </div>
      </div>

      <div className="kfc-node__body">{collapsedPreview}</div>

      {data.error ? (
        <div className="kfc-node__error" role="alert">
          {data.error}
        </div>
      ) : null}

      <div className="kfc-node__ports">
        <div className="kfc-node__port-col">
          {inputs.map((port) => (
            <div key={port.id} className="kfc-node__port-item">
              <Handle
                id={port.id}
                type="target"
                position={Position.Left}
                className="kfc-handle"
                data-port-type={port.dataType}
              />
              <span>{port.label ?? port.id}</span>
            </div>
          ))}
        </div>

        <div className="kfc-node__port-col">
          {outputs.map((port) => (
            <div
              key={port.id}
              className="kfc-node__port-item kfc-node__port-item--out"
            >
              <span>{port.label ?? port.id}</span>
              <Handle
                id={port.id}
                type="source"
                position={Position.Right}
                className="kfc-handle"
                data-port-type={port.dataType}
              />
            </div>
          ))}
        </div>
      </div>

      {renderExpanded ? (
        <div className="kfc-node__footer-bar">
          <button
            type="button"
            className="kfc-expand-btn nodrag"
            data-testid={`toggle-expand-${id}`}
            onClick={toggleExpanded}
          >
            {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            <span>{isExpanded ? "收起面板" : "展开参数"}</span>
          </button>
        </div>
      ) : null}

      {isExpanded && renderExpanded ? (
        <div
          className="kfc-node__expanded nodrag"
          data-testid={`expanded-panel-${id}`}
        >
          {renderExpanded()}
        </div>
      ) : null}
    </div>
  );
}
