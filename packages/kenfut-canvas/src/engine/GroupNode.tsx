import { type NodeProps, NodeResizer } from "@xyflow/react";
import { LayoutGrid } from "lucide-react";
import { memo, useState } from "react";
import { useStore } from "zustand";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { useCanvasEngine } from "./context.js";
import { computeDagreLayout } from "./layout.js";

export const groupNodeDefinition: NodeTypeDefinition = {
  type: "group",
  icon: LayoutGrid,
  label: "分组容器",
  category: "group",
  description: "支持嵌套与批量整理的可调尺寸分组容器",
  inputs: [],
  outputs: [],
  defaultSize: { width: 480, height: 320 },
  tools: [
    {
      descriptor: {
        nodeType: "group",
        name: "rename_group",
        description: "Rename the group container label.",
        parameters: {
          type: "object",
          properties: { label: { type: "string" } },
          required: ["label"],
        },
      },
      async execute({ node, args, store }) {
        const nextLabel = String(args.label ?? "").trim() || "分组";
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { label: nextLabel },
        });
        return { label: nextLabel };
      },
    },
  ],
};

export const GroupNode = memo(function GroupNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store } = useCanvasEngine();
  const [editingTitle, setEditingTitle] = useState(false);

  const childCount = useStore(
    store,
    (state) =>
      state.document.nodes.filter((node) => node.parentId === id).length,
  );

  const label =
    typeof data.label === "string" && data.label ? data.label : "分组";
  const accentColor =
    typeof data.params?.color === "string" ? data.params.color : undefined;

  const handleArrangeChildren = () => {
    const doc = store.getState().document;
    const childIds = doc.nodes
      .filter((node) => node.parentId === id)
      .map((child) => child.id);
    if (childIds.length === 0) return;
    const laidOut = computeDagreLayout(doc, {
      direction: "LR",
      nodeIds: childIds,
      marginX: 24,
      marginY: 56,
    });
    if (laidOut.length > 0) {
      store.getState().dispatch({
        type: "arrangeNodes",
        positions: laidOut,
      });
    }
  };

  return (
    <div
      data-testid="kenfut-group-node"
      data-group-id={id}
      className={
        selected ? "kfc-group-node kfc-group-node--selected" : "kfc-group-node"
      }
      style={accentColor ? { borderColor: accentColor } : undefined}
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
        {editingTitle ? (
          <input
            type="text"
            className="kfc-input nodrag"
            aria-label="分组名称"
            defaultValue={label}
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (next) {
                store.getState().dispatch({
                  type: "updateNode",
                  nodeId: id,
                  patch: { label: next },
                });
              }
              setEditingTitle(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="kfc-group-node__title-btn nodrag"
            onClick={() => setEditingTitle(true)}
          >
            {label}
          </button>
        )}
        <div className="kfc-group-node__actions">
          <span className="kfc-group-node__badge">{childCount} 节点</span>
          {childCount > 0 ? (
            <button
              type="button"
              className="kfc-btn kfc-btn--ghost nodrag"
              onClick={handleArrangeChildren}
            >
              <LayoutGrid size={11} /> 整理
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
});
