import { Handle, type NodeProps, Position } from "@xyflow/react";
import { memo } from "react";
import type { CanvasNodeData, NodePortDescriptor } from "../schema/index.js";
import { useCanvasEngine } from "./context.js";
import { useNodeInputs, useNodeOutputs } from "./flow.js";

const FALLBACK_INPUTS: NodePortDescriptor[] = [
  { id: "in", label: "In", dataType: "any" },
];
const FALLBACK_OUTPUTS: NodePortDescriptor[] = [
  { id: "out", label: "Out", dataType: "any" },
];

export const DefaultCanvasNode = memo(function DefaultCanvasNode(
  props: NodeProps,
) {
  const { id, type, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, registry } = useCanvasEngine();

  const typeDef = type ? registry?.getNodeType(type) : undefined;
  const inputs = typeDef?.inputs ?? FALLBACK_INPUTS;
  const outputs = typeDef?.outputs ?? FALLBACK_OUTPUTS;

  const resolvedInputs = useNodeInputs(store, id);
  const liveOutputs = useNodeOutputs(store, id);

  const label =
    typeof data.label === "string" && data.label
      ? data.label
      : (typeDef?.label ?? type ?? id);
  const status = data.status ?? "idle";
  const firstOutput = Object.values(liveOutputs)[0];
  const promptText =
    typeof data.params?.prompt === "string" ? data.params.prompt : undefined;

  return (
    <div
      data-testid={`kenfut-node-${id}`}
      className={selected ? "kfc-node kfc-node--selected" : "kfc-node"}
    >
      <div className="kfc-node__header">
        <span className="kfc-node__title">{label}</span>
        <span className={`kfc-node__status kfc-node__status--${status}`}>
          {status}
        </span>
      </div>

      <div className="kfc-node__body">
        {firstOutput?.kind === "image" && firstOutput.url ? (
          <img
            src={firstOutput.url}
            alt={firstOutput.label ?? label}
            className="kfc-node__preview-image"
          />
        ) : null}
        {firstOutput?.text ? (
          <p className="kfc-node__preview-text">{firstOutput.text}</p>
        ) : promptText ? (
          <p className="kfc-node__preview-text">{promptText}</p>
        ) : null}
        {resolvedInputs.references.length > 0 ? (
          <p className="kfc-node__preview-text">
            Refs: {resolvedInputs.references.length}
          </p>
        ) : null}
        {data.error ? (
          <p
            className="kfc-node__preview-text"
            style={{ color: "var(--kfc-danger)" }}
          >
            {data.error}
          </p>
        ) : null}
      </div>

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
    </div>
  );
});
