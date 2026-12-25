import type { NodeProps } from "@xyflow/react";
import { CheckCircle2, MessageSquare } from "lucide-react";
import { memo } from "react";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";
import { useCanvasEngine } from "../engine/context.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { NodeShell } from "./NodeShell.js";

const ANNOTATION_TAG_OPTIONS: readonly CanvasSelectOption[] = [
  { value: "通用", label: "通用" },
  { value: "评审", label: "评审" },
  { value: "待办", label: "待办" },
  { value: "分镜", label: "分镜" },
  { value: "修改", label: "修改" },
];

export const annotationNodeDefinition: NodeTypeDefinition = {
  type: "annotation",
  icon: MessageSquare,
  label: "批注",
  category: "utility",
  description: "通用批注与评审意见卡片，支持分类标记与处理状态",
  inputs: [{ id: "target", label: "关联", dataType: "any", multiple: true }],
  outputs: [{ id: "note", label: "批注", dataType: "text" }],
  defaultSize: { width: 230, height: 150 },
  tools: [
    {
      descriptor: {
        nodeType: "annotation",
        name: "set_note",
        description: "Update annotation note text and tag.",
        parameters: {
          type: "object",
          properties: {
            note: { type: "string" },
            tag: { type: "string" },
          },
          required: ["note"],
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store }) {
        const note = String(args.note ?? "");
        const tag = typeof args.tag === "string" ? args.tag : "评审";
        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: { params: { note, tag } },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            outputs: {
              note: { id: `${node.id}-note`, kind: "text", text: note },
            },
          },
        ]);
        return { note, tag };
      },
    },
    {
      descriptor: {
        nodeType: "annotation",
        name: "toggle_resolved",
        description: "Toggle resolved flag on an annotation node.",
        parameters: {
          type: "object",
          properties: { resolved: { type: "boolean" } },
        },
      },
      async execute({ node, args, store }) {
        const current = Boolean(node.data.params?.resolved);
        const resolved =
          typeof args.resolved === "boolean" ? args.resolved : !current;
        store.getState().dispatch({
          type: "updateNode",
          nodeId: node.id,
          patch: { params: { resolved } },
        });
        return { resolved };
      },
    },
  ],
};

export const AnnotationNode = memo(function AnnotationNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store } = useCanvasEngine();

  const params = data.params ?? {};
  const note = typeof params.note === "string" ? params.note : "";
  const tag = typeof params.tag === "string" ? params.tag : "通用";
  const resolved = Boolean(params.resolved);

  const label =
    typeof data.label === "string" && data.label ? data.label : "批注";

  const updateNote = (nextNote: string) => {
    store.getState().dispatchBatch([
      {
        type: "updateNode",
        nodeId: id,
        patch: { params: { note: nextNote } },
      },
      {
        type: "setNodeOutput",
        nodeId: id,
        outputs: {
          note: { id: `${id}-note`, kind: "text", text: nextNote },
        },
      },
    ]);
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="annotation"
      selected={Boolean(selected)}
      data={data}
      inputs={annotationNodeDefinition.inputs}
      outputs={annotationNodeDefinition.outputs}
      modelLabel={resolved ? "已处理" : tag}
      hidePreviewWhenExpanded
      collapsedPreview={
        <p className="kfc-node__preview-text">
          {note.trim() ? note : "暂无批注"}
        </p>
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <div className="kfc-grid-2 kfc-grid-2--end">
            <div className="kfc-field">
              <label htmlFor={`kfc-ann-tag-${id}`}>分类</label>
              <CanvasSelect
                id={`kfc-ann-tag-${id}`}
                ariaLabel="分类"
                value={tag}
                onValueChange={(next) =>
                  store.getState().dispatch({
                    type: "updateNode",
                    nodeId: id,
                    patch: { params: { tag: next } },
                  })
                }
                options={ANNOTATION_TAG_OPTIONS}
              />
            </div>
            <button
              type="button"
              className={resolved ? "kfc-btn kfc-btn--active" : "kfc-btn"}
              onClick={() =>
                store.getState().dispatch({
                  type: "updateNode",
                  nodeId: id,
                  patch: { params: { resolved: !resolved } },
                })
              }
            >
              <CheckCircle2 size={11} /> {resolved ? "已处理" : "标记处理"}
            </button>
          </div>
          <textarea
            className="kfc-textarea"
            rows={3}
            aria-label="批注内容"
            value={note}
            placeholder="输入修改意见"
            onChange={(e) => updateNote(e.target.value)}
          />
        </div>
      )}
    />
  );
});
