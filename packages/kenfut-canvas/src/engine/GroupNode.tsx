import { type NodeProps, NodeResizer } from "@xyflow/react";
import { useStore } from "zustand";
import type { CanvasNodeData } from "../schema/index.js";
import { useCanvasEngine } from "./context.js";

export function GroupNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store } = useCanvasEngine();

  const childCount = useStore(
    store,
    (state) =>
      state.document.nodes.filter((node) => node.parentId === id).length,
  );

  const label =
    typeof data.label === "string" && data.label ? data.label : "Group";

  return (
    <div
      data-testid="kenfut-group-node"
      data-group-id={id}
      className={
        selected ? "kfc-group-node kfc-group-node--selected" : "kfc-group-node"
      }
    >
      <NodeResizer
        minWidth={240}
        minHeight={180}
        isVisible={Boolean(selected)}
        onResizeEnd={(_event, params) => {
          store.getState().dispatch({
            type: "resizeNode",
            nodeId: id,
            size: { width: params.width, height: params.height },
          });
        }}
      />
      <div className="kfc-group-node__header">
        <span>{label}</span>
        <span className="kfc-group-node__badge">{childCount} nodes</span>
      </div>
    </div>
  );
}
