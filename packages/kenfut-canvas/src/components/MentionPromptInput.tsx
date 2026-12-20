import { ArrowLeft, ArrowRight, AtSign, Link2, Sparkles } from "lucide-react";
import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import type { CanvasAssetDescriptor } from "../adapter/types.js";
import { useCanvasEngine } from "../engine/context.js";
import { useNodeInputs } from "../engine/flow.js";
import { canConnectPorts } from "../engine/validation.js";
import type {
  CanvasCommand,
  CanvasNode,
  PortDataType,
} from "../schema/index.js";

export interface MentionLibraryAsset {
  id: string;
  label: string;
  kind: PortDataType;
  url: string;
}

export interface MentionPromptInputProps {
  nodeId: string;
  targetHandle?: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder?: string;
  libraryAssets?: MentionLibraryAsset[];
}

function resolveDefaultSourceHandle(
  sourceNode: CanvasNode,
  preferredKind?: PortDataType,
  outputs?: Array<{ id: string; dataType: PortDataType }>,
): string {
  if (outputs && outputs.length > 0) {
    if (preferredKind && preferredKind !== "any") {
      const exact = outputs.find((p) => p.dataType === preferredKind);
      if (exact) return exact.id;
    }
    const first = outputs[0];
    if (first) return first.id;
  }
  const outputKeys = Object.keys(sourceNode.data.outputs ?? {});
  if (outputKeys[0]) return outputKeys[0];
  if (sourceNode.type === "text") return "text";
  if (sourceNode.type === "video" || sourceNode.type === "video-gen") {
    return "video";
  }
  if (sourceNode.type === "audio" || sourceNode.type === "audio-gen") {
    return "audio";
  }
  return "image";
}

function mapDescriptorToMentionAsset(
  asset: CanvasAssetDescriptor,
): MentionLibraryAsset {
  const kind: PortDataType =
    asset.kind ??
    (asset.mimeType.startsWith("video/")
      ? "video"
      : asset.mimeType.startsWith("audio/")
        ? "audio"
        : "image");
  return {
    id: asset.assetId,
    label: asset.label ?? asset.name ?? asset.assetId,
    kind,
    url: asset.url,
  };
}

export function MentionPromptInput(props: MentionPromptInputProps) {
  const {
    nodeId,
    targetHandle = "refs",
    value,
    onChange,
    placeholder = "输入提示词或 @ 引用节点",
    libraryAssets: propLibraryAssets,
  } = props;

  const { store, registry, adapter } = useCanvasEngine();
  const document = useStore(store, (state) => state.document);
  const resolvedInputs = useNodeInputs(store, nodeId);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState<number>(0);
  const [dragEdgeId, setDragEdgeId] = useState<string | null>(null);
  const [adapterLibraryAssets, setAdapterLibraryAssets] = useState<
    MentionLibraryAsset[]
  >([]);

  const isMentionOpen = mentionQuery !== null;

  const refreshLibraryAssets = useCallback(() => {
    const listLibrary = adapter?.assets?.listLibraryAssets;
    if (!listLibrary) {
      setAdapterLibraryAssets([]);
      return () => {};
    }
    let active = true;
    void listLibrary()
      .then((items) => {
        if (!active) return;
        setAdapterLibraryAssets(items.map(mapDescriptorToMentionAsset));
      })
      .catch(() => {
        if (active) setAdapterLibraryAssets([]);
      });
    return () => {
      active = false;
    };
  }, [adapter]);

  useEffect(() => refreshLibraryAssets(), [refreshLibraryAssets]);

  useEffect(() => {
    // 展开 @ 弹窗时重新读取以纳入画布新产出的媒体节点（远程列表走宿主 TTL 缓存）。
    if (!isMentionOpen) return;
    return refreshLibraryAssets();
  }, [isMentionOpen, refreshLibraryAssets]);

  const mergedLibraryAssets = useMemo(() => {
    const byId = new Map<string, MentionLibraryAsset>();
    for (const item of propLibraryAssets ?? []) {
      byId.set(item.id, item);
    }
    for (const item of adapterLibraryAssets) {
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
    return Array.from(byId.values());
  }, [propLibraryAssets, adapterLibraryAssets]);

  const currentNode = useMemo(
    () => document.nodes.find((node) => node.id === nodeId),
    [document.nodes, nodeId],
  );

  const candidateNodes = useMemo(() => {
    const query = (mentionQuery ?? "").trim().toLowerCase();
    return document.nodes.filter((node) => {
      if (node.id === nodeId || node.type === "group") return false;
      if (!query) return true;
      const label =
        typeof node.data.label === "string"
          ? node.data.label.toLowerCase()
          : "";
      return (
        node.id.toLowerCase().includes(query) ||
        node.type.toLowerCase().includes(query) ||
        label.includes(query)
      );
    });
  }, [document.nodes, nodeId, mentionQuery]);

  const filteredAssets = useMemo(() => {
    const query = (mentionQuery ?? "").trim().toLowerCase();
    if (!query) return mergedLibraryAssets;
    return mergedLibraryAssets.filter((asset) =>
      asset.label.toLowerCase().includes(query),
    );
  }, [mergedLibraryAssets, mentionQuery]);

  const connectedBySource = useMemo(() => {
    const map = new Map<string, number>();
    for (const ref of resolvedInputs.references) {
      if (!map.has(ref.sourceNodeId)) {
        map.set(ref.sourceNodeId, ref.refIndex);
      }
    }
    return map;
  }, [resolvedInputs.references]);

  const insertToken = (token: string) => {
    const current = value;
    const caret = textareaRef.current?.selectionStart ?? current.length;
    const prefix =
      mentionQuery !== null ? current.slice(0, mentionStart) : current;
    const suffix = mentionQuery !== null ? current.slice(caret) : "";
    const spacer =
      prefix.length > 0 && !prefix.endsWith(" ") && !prefix.endsWith("\n")
        ? " "
        : "";
    const nextText = `${prefix}${spacer}${token} ${suffix.trimStart()}`;
    onChange(nextText);
    setMentionQuery(null);
  };

  const handleTextChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = event.target.value;
    onChange(nextValue);

    const caret = event.target.selectionStart ?? nextValue.length;
    const beforeCaret = nextValue.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
    if (match) {
      const tokenText = match[1] ?? "";
      setMentionQuery(tokenText);
      setMentionStart(caret - tokenText.length - 1);
    } else {
      setMentionQuery(null);
    }
  };

  const handleSelectNode = (sourceNode: CanvasNode) => {
    const existingRefIndex = connectedBySource.get(sourceNode.id);
    if (existingRefIndex !== undefined) {
      insertToken(`{{ref ${existingRefIndex}}}`);
      return;
    }

    const sourceDef = registry?.getNodeType(sourceNode.type);
    const targetDef = currentNode
      ? registry?.getNodeType(currentNode.type)
      : undefined;
    const preferredInputPort = targetDef?.inputs.find(
      (port) => port.id === targetHandle,
    );
    const sourceHandle = resolveDefaultSourceHandle(
      sourceNode,
      preferredInputPort?.dataType,
      sourceDef?.outputs,
    );

    const sourcePort = sourceDef?.outputs.find(
      (port) => port.id === sourceHandle,
    );
    const candidateTargetPort =
      targetDef?.inputs.find(
        (port) =>
          port.id === targetHandle &&
          (port.dataType === "any" ||
            !sourcePort ||
            sourcePort.dataType === port.dataType ||
            sourcePort.dataType === "any"),
      ) ??
      targetDef?.inputs.find(
        (port) =>
          sourcePort &&
          (port.dataType === sourcePort.dataType ||
            port.dataType === "any" ||
            sourcePort.dataType === "any"),
      );

    const resolvedTargetHandle = candidateTargetPort?.id ?? targetHandle;
    const candidate = {
      source: sourceNode.id,
      sourceHandle,
      target: nodeId,
      targetHandle: resolvedTargetHandle,
      kind: "data" as const,
    };

    const validation = canConnectPorts(document, candidate, registry);
    if (!validation.valid) {
      // 若数据端口不兼容则建立视觉参考连线，保持引用链路可追踪。
      const visualCheck = canConnectPorts(
        document,
        { ...candidate, kind: "visual" },
        registry,
      );
      if (!visualCheck.valid) {
        return;
      }
      const nextOrder = resolvedInputs.ordered.length;
      store.getState().dispatch({
        type: "connectEdge",
        edge: {
          id: `edge-ref-${sourceNode.id}-${nodeId}-${Date.now().toString(36)}`,
          source: sourceNode.id,
          sourceHandle,
          target: nodeId,
          targetHandle: resolvedTargetHandle,
          order: nextOrder,
          kind: "visual",
        },
      });
      insertToken(`{{ref ${nextOrder + 1}}}`);
      return;
    }

    const nextOrder = resolvedInputs.ordered.length;
    store.getState().dispatch({
      type: "connectEdge",
      edge: {
        id: `edge-ref-${sourceNode.id}-${nodeId}-${Date.now().toString(36)}`,
        source: sourceNode.id,
        sourceHandle,
        target: nodeId,
        targetHandle: resolvedTargetHandle,
        order: nextOrder,
        ...(sourcePort ? { dataType: sourcePort.dataType } : {}),
        kind: "data",
      },
    });
    insertToken(`{{ref ${nextOrder + 1}}}`);
  };

  const handleReorder = (fromIndex: number, toIndex: number) => {
    const refs = resolvedInputs.references;
    if (
      toIndex < 0 ||
      toIndex >= refs.length ||
      fromIndex < 0 ||
      fromIndex >= refs.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const reorderedRefs = refs.slice();
    const [movedRef] = reorderedRefs.splice(fromIndex, 1);
    if (!movedRef) return;
    reorderedRefs.splice(toIndex, 0, movedRef);

    const orderedIds = reorderedRefs.map((item) => item.edgeId);

    // 使用单次扫描映射替换所有 {{ref N}}，并与重排连线合并为一次可撤销操作。
    const oldToNew = new Map<number, number>();
    reorderedRefs.forEach((item, nextIdx) => {
      const nextRefIndex = nextIdx + 1;
      if (item.refIndex !== nextRefIndex) {
        oldToNew.set(item.refIndex, nextRefIndex);
      }
    });
    let remapped = value;
    if (oldToNew.size > 0 && /\{\{ref\s+\d+\}\}/.test(value)) {
      remapped = value.replace(
        /\{\{ref\s+(\d+)\}\}/g,
        (match, numText: string) => {
          const oldNum = Number(numText);
          const nextNum = oldToNew.get(oldNum);
          return nextNum !== undefined ? `{{ref ${nextNum}}}` : match;
        },
      );
    }

    const commands: CanvasCommand[] = [
      {
        type: "reorderIncomingEdges",
        targetNodeId: nodeId,
        orderedEdgeIds: orderedIds,
      },
    ];
    if (remapped !== value) {
      commands.push({
        type: "updateNode",
        nodeId,
        patch: { params: { prompt: remapped } },
      });
    }
    store.getState().dispatchBatch(commands);
  };

  return (
    <div className="kfc-mention-input">
      <div className="kfc-mention-input__toolbar">
        <button
          type="button"
          className="kfc-btn kfc-btn--ghost"
          onClick={() => setMentionQuery((prev) => (prev === null ? "" : null))}
        >
          <AtSign size={12} /> 引用节点
        </button>
      </div>

      <textarea
        ref={textareaRef}
        className="kfc-textarea nodrag"
        rows={3}
        value={value}
        placeholder={placeholder}
        onChange={handleTextChange}
      />

      {mentionQuery !== null ? (
        <div
          className="kfc-mention-popover nodrag"
          data-testid={`mention-popover-${nodeId}`}
        >
          <div className="kfc-mention-popover__title">选择引用节点</div>
          {candidateNodes.length === 0 && filteredAssets.length === 0 ? (
            <div className="kfc-mention-popover__empty">暂无可引用节点</div>
          ) : null}
          {candidateNodes.map((node) => {
            const label =
              typeof node.data.label === "string" && node.data.label
                ? node.data.label
                : node.id;
            const refNum = connectedBySource.get(node.id);
            return (
              <button
                key={node.id}
                type="button"
                className="kfc-mention-item"
                onClick={() => handleSelectNode(node)}
              >
                <Link2 size={12} />
                <span>{label}</span>
                <span className="kfc-mention-item__tag">
                  {refNum !== undefined ? `已连 ref ${refNum}` : "自动连线"}
                </span>
              </button>
            );
          })}
          {filteredAssets.map((asset) => (
            <button
              key={asset.id}
              type="button"
              className="kfc-mention-item"
              onClick={() => insertToken(asset.url)}
            >
              <Sparkles size={12} />
              <span>{asset.label}</span>
              <span className="kfc-mention-item__tag">素材库</span>
            </button>
          ))}
        </div>
      ) : null}

      {resolvedInputs.references.length > 0 ? (
        <ul className="kfc-ref-strip nodrag" aria-label="上游引用排序">
          {resolvedInputs.references.map((ref, idx) => {
            const sourceNode = document.nodes.find(
              (item) => item.id === ref.sourceNodeId,
            );
            const sourceLabel =
              typeof sourceNode?.data.label === "string" &&
              sourceNode.data.label
                ? sourceNode.data.label
                : ref.sourceNodeId;
            return (
              <li
                key={ref.edgeId}
                draggable
                onDragStart={() => setDragEdgeId(ref.edgeId)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  if (!dragEdgeId) return;
                  const fromIdx = resolvedInputs.references.findIndex(
                    (item) => item.edgeId === dragEdgeId,
                  );
                  if (fromIdx !== -1) {
                    handleReorder(fromIdx, idx);
                  }
                  setDragEdgeId(null);
                }}
                className="kfc-ref-chip"
                data-testid={`ref-chip-${ref.edgeId}`}
              >
                <span>
                  {`{{ref ${ref.refIndex}}}`} {sourceLabel}
                </span>
                <button
                  type="button"
                  aria-label={`前移 ${ref.edgeId}`}
                  disabled={idx === 0}
                  onClick={() => handleReorder(idx, idx - 1)}
                >
                  <ArrowLeft size={10} />
                </button>
                <button
                  type="button"
                  aria-label={`后移 ${ref.edgeId}`}
                  disabled={idx === resolvedInputs.references.length - 1}
                  onClick={() => handleReorder(idx, idx + 1)}
                >
                  <ArrowRight size={10} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
