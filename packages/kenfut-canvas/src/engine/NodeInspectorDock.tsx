import { Minimize2, PencilLine, Send, SlidersHorizontal } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import type { NodeRegistry } from "../registry/types.js";
import type { CanvasEdge, CanvasNode } from "../schema/index.js";
import { resolveNodeInputs } from "./flow.js";
import type { CanvasStoreApi } from "./store.js";

const DOCK_SUPPORTED_TYPES = new Set([
  "text",
  "image",
  "image-gen",
  "video",
  "video-gen",
  "audio-gen",
  "frame-analysis",
]);

const GENERATION_NODE_TYPES = new Set(["image-gen", "video-gen", "audio-gen"]);

export function supportsInspectorDock(nodeType: string): boolean {
  return DOCK_SUPPORTED_TYPES.has(nodeType);
}

export interface NodeInspectorDockProps {
  node: CanvasNode;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  store: CanvasStoreApi;
  registry?: NodeRegistry | undefined;
  adapter?: KenFutCanvasHostAdapter | undefined;
  isExpanded: boolean;
  onToggleExpand: () => void;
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
 * 选中节点时渲染在画布底部居中的悬浮提示词栏，支持快速编辑、上游引用计数与折叠最小化。
 */
export function NodeInspectorDock(props: NodeInspectorDockProps) {
  const {
    node,
    nodes,
    edges,
    store,
    registry,
    adapter,
    isExpanded,
    onToggleExpand,
  } = props;
  const [minimized, setMinimized] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isTextNode = node.type === "text";
  const isGenerationNode = GENERATION_NODE_TYPES.has(node.type);
  const isNodeBusy =
    node.data.status === "running" || node.data.status === "queued";
  const title = resolveNodeTitle(node, registry);
  const refCount = useMemo(
    () => resolveNodeInputs({ nodes, edges }, node.id).references.length,
    [nodes, edges, node.id],
  );

  const textValue = isTextNode
    ? typeof node.data.params?.text === "string"
      ? node.data.params.text
      : (node.data.outputs?.text?.text ?? "")
    : typeof node.data.params?.prompt === "string"
      ? node.data.params.prompt
      : "";

  const commitValue = (nextValue: string) => {
    if (isTextNode) {
      store.getState().dispatchBatch([
        {
          type: "updateNode",
          nodeId: node.id,
          patch: { params: { text: nextValue } },
        },
        {
          type: "setNodeOutput",
          nodeId: node.id,
          status: nextValue.trim() ? "succeeded" : "idle",
          outputs: {
            text: {
              id: `${node.id}-text`,
              kind: "text",
              text: nextValue,
            },
          },
        },
      ]);
      return;
    }

    store.getState().dispatch({
      type: "updateNode",
      nodeId: node.id,
      patch: { params: { prompt: nextValue } },
    });
  };

  const handleQuickTrigger = () => {
    if (isSubmitting || isNodeBusy) {
      return;
    }
    if (!isGenerationNode) {
      onToggleExpand();
      return;
    }
    const generateTool = registry
      ?.getNodeType(node.type)
      ?.tools?.find((tool) => tool.descriptor.name === "generate");
    if (generateTool && adapter) {
      const currentDoc = store.getState().document;
      const currentNode =
        currentDoc.nodes.find((item) => item.id === node.id) ?? node;
      if (
        currentNode.data.status === "running" ||
        currentNode.data.status === "queued"
      ) {
        return;
      }
      const resolvedInputs = resolveNodeInputs(currentDoc, node.id);
      setIsSubmitting(true);
      void generateTool
        .execute({
          node: currentNode,
          args: { prompt: textValue },
          store,
          adapter,
          resolvedInputs,
        })
        .catch((error: unknown) => {
          store.getState().dispatch({
            type: "updateNode",
            nodeId: node.id,
            patch: {
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
            },
          });
        })
        .finally(() => {
          setIsSubmitting(false);
        });
      return;
    }
    if (!isExpanded) {
      onToggleExpand();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (isSubmitting || isNodeBusy) {
        return;
      }
      handleQuickTrigger();
    }
  };

  if (minimized) {
    return (
      <div
        data-testid="kfc-inspector-dock"
        data-minimized="true"
        className="kfc-inspector-dock kfc-inspector-dock--minimized nodrag nopan nowheel"
      >
        <button
          type="button"
          className="kfc-inspector-dock__restore"
          aria-label="编辑当前节点"
          onClick={() => setMinimized(false)}
        >
          <PencilLine size={13} />
          <span>编辑当前节点</span>
          <span className="kfc-inspector-dock__chip">{title}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="kfc-inspector-dock"
      data-minimized="false"
      className="kfc-inspector-dock nodrag nopan nowheel"
    >
      <div className="kfc-inspector-dock__header">
        <div className="kfc-inspector-dock__meta">
          <span className="kfc-inspector-dock__title">{title}</span>
          <span className="kfc-inspector-dock__chip">引用 {refCount}</span>
        </div>
        <div className="kfc-inspector-dock__header-actions">
          {isGenerationNode ? (
            <button
              type="button"
              className="kfc-inspector-dock__action"
              aria-pressed={isExpanded}
              onClick={onToggleExpand}
            >
              <SlidersHorizontal size={12} />
              <span>{isExpanded ? "收起参数" : "展开完整参数"}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="kfc-inspector-dock__icon-btn"
            aria-label="最小化提示词栏"
            title="最小化提示词栏"
            onClick={() => setMinimized(true)}
          >
            <Minimize2 size={13} />
          </button>
        </div>
      </div>

      <div className="kfc-inspector-dock__composer">
        <textarea
          className="kfc-inspector-dock__textarea"
          rows={2}
          aria-label={isTextNode ? "快捷文本内容" : "快捷提示词"}
          placeholder={
            isTextNode
              ? "输入节点文本（⌘/Ctrl+Enter 切换参数面板）"
              : "输入提示词（⌘/Ctrl+Enter 快捷触发）"
          }
          value={textValue}
          onChange={(event) => commitValue(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          className="kfc-inspector-dock__submit"
          disabled={isSubmitting || isNodeBusy}
          aria-label={isGenerationNode ? "快捷触发生成" : "展开完整参数"}
          title={
            isNodeBusy
              ? "任务执行中"
              : isGenerationNode
                ? "快捷触发（⌘/Ctrl+Enter）"
                : "切换参数面板"
          }
          onClick={handleQuickTrigger}
        >
          <Send size={13} />
        </button>
      </div>
    </div>
  );
}
