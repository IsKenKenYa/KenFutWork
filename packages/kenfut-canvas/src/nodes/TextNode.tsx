import type { NodeProps } from "@xyflow/react";
import { FileText, Sparkles, Wand2 } from "lucide-react";
import { memo, useState } from "react";
import { useCanvasEngine } from "../engine/context.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData } from "../schema/index.js";
import { NodeShell } from "./NodeShell.js";

export type TextSubtype =
  | "plain"
  | "markdown"
  | "prompt"
  | "script"
  | "document";

export const TEXT_SUBTYPE_OPTIONS: Array<{
  value: TextSubtype;
  label: string;
  placeholder: string;
}> = [
  { value: "plain", label: "普通文本", placeholder: "输入文本内容" },
  { value: "markdown", label: "Markdown", placeholder: "输入 Markdown 内容" },
  { value: "prompt", label: "提示词", placeholder: "输入提示词内容" },
  { value: "script", label: "分镜剧本", placeholder: "输入剧本或分镜描述" },
  { value: "document", label: "说明文档", placeholder: "输入说明或纪要内容" },
];

function resolveTextSubtype(raw: unknown): TextSubtype {
  return TEXT_SUBTYPE_OPTIONS.some((opt) => opt.value === raw)
    ? (raw as TextSubtype)
    : "plain";
}

export const textNodeDefinition: NodeTypeDefinition = {
  type: "text",
  icon: FileText,
  label: "文本",
  category: "input",
  description:
    "通用文本节点，支持普通文本、Markdown、提示词、分镜剧本与文档类型切换",
  inputs: [{ id: "in", label: "参考", dataType: "any", multiple: true }],
  outputs: [{ id: "text", label: "文本", dataType: "text" }],
  defaultSize: { width: 260, height: 170 },
  tools: [
    {
      descriptor: {
        nodeType: "text",
        name: "set_text",
        description:
          "Set text content and optional textType, then publish output.",
        parameters: {
          type: "object",
          properties: {
            text: { type: "string" },
            textType: {
              type: "string",
              enum: ["plain", "markdown", "prompt", "script", "document"],
            },
          },
          required: ["text"],
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store }) {
        const text = String(args.text ?? "");
        const textType =
          args.textType !== undefined
            ? resolveTextSubtype(args.textType)
            : resolveTextSubtype(node.data.params?.textType);
        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: { params: { text, textType } },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs: {
              text: {
                id: `${node.id}-text`,
                kind: "text",
                text,
                createdAt: new Date().toISOString(),
              },
            },
          },
        ]);
        return { text, textType };
      },
    },
    {
      descriptor: {
        nodeType: "text",
        name: "enhance_text",
        description: "Expand or polish text using host aiText adapter.",
        parameters: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["expand", "polish"] },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store, adapter }) {
        if (!adapter?.aiText) {
          throw new Error("宿主未提供文本辅助能力");
        }
        const currentText =
          typeof node.data.params?.text === "string"
            ? node.data.params.text
            : (node.data.outputs?.text?.text ?? "");
        const mode = args.mode === "polish" ? "polish" : "expand";
        const systemPrompt =
          mode === "polish"
            ? "Polish this script concisely."
            : "Expand this storyboard prompt with clear visual details.";
        const { text } = await adapter.aiText.complete({
          prompt: currentText,
          systemPrompt,
        });
        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: { params: { text } },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs: {
              text: {
                id: `${node.id}-text-${Date.now().toString(36)}`,
                kind: "text",
                text,
                createdAt: new Date().toISOString(),
              },
            },
          },
        ]);
        return { text };
      },
    },
  ],
};

export const TextNode = memo(function TextNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const [busy, setBusy] = useState(false);

  const textValue =
    typeof data.params?.text === "string"
      ? data.params.text
      : (data.outputs?.text?.text ?? "");
  const textType = resolveTextSubtype(data.params?.textType);
  const subtypeMeta =
    TEXT_SUBTYPE_OPTIONS.find((opt) => opt.value === textType) ??
    TEXT_SUBTYPE_OPTIONS[0];

  const label =
    typeof data.label === "string" && data.label ? data.label : "文本";

  const commitText = (nextText: string) => {
    store.getState().dispatchBatch([
      {
        type: "updateNode",
        nodeId: id,
        patch: { params: { text: nextText, textType } },
      },
      {
        type: "setNodeOutput",
        nodeId: id,
        status: nextText.trim() ? "succeeded" : "idle",
        outputs: {
          text: {
            id: `${id}-text`,
            kind: "text",
            text: nextText,
          },
        },
      },
    ]);
  };

  const updateTextType = (nextType: TextSubtype) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: { textType: nextType } },
    });
  };

  const handleAiAssist = async (mode: "expand" | "polish") => {
    if (!adapter?.aiText) return;
    setBusy(true);
    try {
      const { text } = await adapter.aiText.complete({
        prompt: textValue,
        systemPrompt:
          mode === "polish" ? "Polish concisely" : "Expand visual details",
      });
      commitText(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="text"
      selected={Boolean(selected)}
      data={data}
      inputs={textNodeDefinition.inputs}
      outputs={textNodeDefinition.outputs}
      modelLabel={
        textValue.length > 0
          ? `${subtypeMeta?.label ?? "普通文本"} · ${textValue.length} 字`
          : (subtypeMeta?.label ?? "普通文本")
      }
      hidePreviewWhenExpanded
      collapsedPreview={
        <p className="kfc-node__preview-text">
          {textValue.trim() ? textValue : "空文本"}
        </p>
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <label className="kfc-field">
            <span>文本类型</span>
            <select
              className="kfc-select"
              aria-label="文本类型"
              value={textType}
              onChange={(e) =>
                updateTextType(resolveTextSubtype(e.target.value))
              }
            >
              {TEXT_SUBTYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <textarea
            className="kfc-textarea"
            rows={4}
            aria-label="文本内容"
            value={textValue}
            placeholder={subtypeMeta?.placeholder ?? "输入文本内容"}
            onChange={(e) => commitText(e.target.value)}
          />
          {adapter?.aiText ? (
            <div className="kfc-action-row">
              <button
                type="button"
                className="kfc-btn"
                disabled={busy}
                onClick={() => void handleAiAssist("expand")}
              >
                <Sparkles size={12} /> 扩写
              </button>
              <button
                type="button"
                className="kfc-btn"
                disabled={busy}
                onClick={() => void handleAiAssist("polish")}
              >
                <Wand2 size={12} /> 润色
              </button>
            </div>
          ) : null}
        </div>
      )}
    />
  );
});
