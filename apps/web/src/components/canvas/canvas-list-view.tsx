"use client";

import type {
  CanvasEdge,
  CanvasNode,
  CanvasStoreApi,
  NodeRegistry,
} from "@kenfut/canvas";
import {
  Box,
  Crosshair,
  FileText,
  Film,
  FolderKanban,
  Image as ImageIcon,
  MessageSquarePlus,
  Plus,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "zustand";

export interface CanvasListViewProps {
  store: CanvasStoreApi;
  registry: NodeRegistry;
  onAddNode: (type: string) => void;
  onLocateNode: (nodeId: string) => void;
  onSendToChat?: ((node: CanvasNode) => void) | undefined;
}

type CategoryFilter =
  | "all"
  | "text"
  | "image"
  | "video"
  | "audio"
  | "generate"
  | "organize";

type SortMode = "default" | "name" | "type";

const CATEGORY_OPTIONS: Array<{ id: CategoryFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "text", label: "文本" },
  { id: "image", label: "图像" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
  { id: "generate", label: "生成" },
  { id: "organize", label: "批注与分组" },
];

const QUICK_CREATE_OPTIONS: Array<{ type: string; label: string }> = [
  { type: "text", label: "文本" },
  { type: "image", label: "图像" },
  { type: "video", label: "视频" },
  { type: "image-gen", label: "生图" },
  { type: "video-gen", label: "生视频" },
];

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  idle: {
    label: "待命",
    className: "bg-muted text-muted-foreground",
  },
  queued: {
    label: "排队中",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  running: {
    label: "运行中",
    className: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  },
  succeeded: {
    label: "已完成",
    className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  failed: {
    label: "失败",
    className: "bg-destructive/15 text-destructive",
  },
  stale: {
    label: "待更新",
    className: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  },
};

function matchesCategory(type: string, category: CategoryFilter): boolean {
  if (category === "all") return true;
  if (category === "text") return type === "text";
  if (category === "image") return type === "image";
  if (category === "video") {
    return type === "video" || type === "frame-analysis";
  }
  if (category === "audio") return type === "audio";
  if (category === "generate") {
    return type === "image-gen" || type === "video-gen" || type === "audio-gen";
  }
  return type === "annotation" || type === "group";
}

function resolveNodeTitle(node: CanvasNode, registry: NodeRegistry): string {
  const label = node.data.label;
  if (typeof label === "string" && label.trim().length > 0) {
    return label.trim();
  }
  return registry.getNodeType(node.type)?.label ?? node.type;
}

function resolveNodeTypeLabel(type: string, registry: NodeRegistry): string {
  return registry.getNodeType(type)?.label ?? type;
}

function extractPreviewText(node: CanvasNode): string {
  const params = node.data.params ?? {};
  const candidates = [
    params.text,
    params.prompt,
    params.note,
    node.data.outputs?.text?.text,
    node.data.outputs?.note?.text,
  ];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return "";
}

function extractMediaPreview(
  node: CanvasNode,
): { kind: "image" | "video" | "audio"; url: string } | null {
  const outputs = node.data.outputs ?? {};
  const imageUrl = outputs.image?.url;
  const videoUrl = outputs.video?.url;
  const audioUrl = outputs.audio?.url;
  const directUrl =
    typeof node.data.url === "string" && node.data.url.trim().length > 0
      ? node.data.url.trim()
      : undefined;

  if (node.type === "video" || node.type === "video-gen") {
    if (videoUrl) return { kind: "video", url: videoUrl };
    if (directUrl) return { kind: "video", url: directUrl };
  }
  if (node.type === "image" || node.type === "image-gen") {
    if (imageUrl) return { kind: "image", url: imageUrl };
    if (directUrl) return { kind: "image", url: directUrl };
  }
  if (node.type === "audio" || node.type === "audio-gen") {
    if (audioUrl) return { kind: "audio", url: audioUrl };
    if (directUrl) return { kind: "audio", url: directUrl };
  }
  if (videoUrl) return { kind: "video", url: videoUrl };
  if (imageUrl) return { kind: "image", url: imageUrl };
  if (audioUrl) return { kind: "audio", url: audioUrl };
  return null;
}

function renderNodeIcon(type: string) {
  if (type === "text") return <FileText className="h-4 w-4 shrink-0" />;
  if (type === "image") return <ImageIcon className="h-4 w-4 shrink-0" />;
  if (type === "video" || type === "frame-analysis") {
    return <Film className="h-4 w-4 shrink-0" />;
  }
  if (type === "audio") return <Volume2 className="h-4 w-4 shrink-0" />;
  if (type === "image-gen" || type === "video-gen" || type === "audio-gen") {
    return <Sparkles className="h-4 w-4 shrink-0" />;
  }
  if (type === "annotation") return <StickyNote className="h-4 w-4 shrink-0" />;
  if (type === "group") return <FolderKanban className="h-4 w-4 shrink-0" />;
  if (type === "previs3d") return <Box className="h-4 w-4 shrink-0" />;
  return <FileText className="h-4 w-4 shrink-0" />;
}

function countConnectedEdges(edges: CanvasEdge[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const edge of edges) {
    counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
    if (edge.target !== edge.source) {
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * 脱离无限画布的节点列表管理视图，与画布共享同一个 CanvasStoreApi。
 */
export function CanvasListView(props: CanvasListViewProps) {
  const { store, registry, onAddNode, onLocateNode, onSendToChat } = props;
  const nodes = useStore(store, (state) => state.document.nodes);
  const edges = useStore(store, (state) => state.document.edges);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("default");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const edgeCounts = useMemo(() => countConnectedEdges(edges), [edges]);

  const filteredNodes = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const matched = nodes.filter((node) => {
      if (!matchesCategory(node.type, category)) return false;
      if (!normalizedQuery) return true;
      const title = resolveNodeTitle(node, registry).toLowerCase();
      const typeLabel = resolveNodeTypeLabel(node.type, registry).toLowerCase();
      const preview = extractPreviewText(node).toLowerCase();
      return (
        title.includes(normalizedQuery) ||
        node.type.toLowerCase().includes(normalizedQuery) ||
        typeLabel.includes(normalizedQuery) ||
        preview.includes(normalizedQuery)
      );
    });

    if (sortMode === "name") {
      return [...matched].sort((a, b) =>
        resolveNodeTitle(a, registry).localeCompare(
          resolveNodeTitle(b, registry),
          "zh-CN",
        ),
      );
    }
    if (sortMode === "type") {
      return [...matched].sort((a, b) =>
        resolveNodeTypeLabel(a.type, registry).localeCompare(
          resolveNodeTypeLabel(b.type, registry),
          "zh-CN",
        ),
      );
    }
    return matched;
  }, [category, nodes, query, registry, sortMode]);

  const validSelectedIds = useMemo(() => {
    const existing = new Set(nodes.map((node) => node.id));
    return Array.from(selectedIds).filter((id) => existing.has(id));
  }, [nodes, selectedIds]);

  const toggleSelect = (nodeId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  const handleDeleteNodes = (nodeIds: string[]) => {
    if (nodeIds.length === 0) return;
    store.getState().dispatch({ type: "deleteNodes", nodeIds });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of nodeIds) next.delete(id);
      return next;
    });
  };

  const allFilteredSelected =
    filteredNodes.length > 0 &&
    filteredNodes.every((node) => selectedIds.has(node.id));

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const node of filteredNodes) next.delete(node.id);
      } else {
        for (const node of filteredNodes) next.add(node.id);
      }
      return next;
    });
  };

  return (
    <div
      data-testid="canvas-list-view"
      className="flex h-full w-full flex-col bg-background pt-24 text-foreground"
    >
      <div className="flex flex-col gap-3 border-b border-border px-4 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[200px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题、类型、内容或提示词..."
              aria-label="搜索节点"
              className="h-8 w-full rounded-md border border-border bg-card pr-3 pl-8 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as SortMode)}
              aria-label="排序方式"
              className="h-8 rounded-md border border-border bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
            >
              <option value="default">默认顺序</option>
              <option value="name">名称</option>
              <option value="type">类型</option>
            </select>
            <div className="flex flex-wrap items-center gap-1">
              {QUICK_CREATE_OPTIONS.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => onAddNode(item.type)}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs text-foreground transition-colors hover:bg-accent"
                >
                  <Plus className="h-3 w-3" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_OPTIONS.map((option) => {
              const active = category === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCategory(option.id)}
                  className={
                    active
                      ? "rounded-full bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
                      : "rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <span className="text-xs text-muted-foreground">
            共 {filteredNodes.length} / {nodes.length} 项
          </span>
        </div>

        {validSelectedIds.length > 0 && (
          <div
            data-testid="list-batch-bar"
            className="flex items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
          >
            <div className="flex items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  aria-label="全选当前列表"
                />
                <span>已选 {validSelectedIds.length} 项</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleDeleteNodes(validSelectedIds)}
                className="inline-flex items-center gap-1 rounded-md bg-destructive px-2.5 py-1 text-xs font-medium text-destructive-foreground transition-opacity hover:opacity-90"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>批量删除</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs text-foreground hover:bg-accent"
              >
                <X className="h-3.5 w-3.5" />
                <span>取消选择</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {filteredNodes.length === 0 ? (
          <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border text-center">
            <p className="text-sm text-muted-foreground">
              {nodes.length === 0
                ? "当前画布暂无节点，点击上方按钮快速创建。"
                : "没有符合筛选条件的节点。"}
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filteredNodes.map((node) => {
              const title = resolveNodeTitle(node, registry);
              const typeLabel = resolveNodeTypeLabel(node.type, registry);
              const previewText = extractPreviewText(node);
              const mediaPreview = extractMediaPreview(node);
              const linkCount = edgeCounts.get(node.id) ?? 0;
              const statusMeta =
                STATUS_LABELS[node.data.status ?? "idle"] ?? STATUS_LABELS.idle;
              const checked = selectedIds.has(node.id);

              return (
                <li
                  key={node.id}
                  data-testid={`canvas-list-item-${node.id}`}
                  className={
                    checked
                      ? "flex flex-col gap-2.5 rounded-lg border border-primary bg-card p-3 shadow-sm"
                      : "flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3 transition-colors hover:border-border/80"
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(node.id)}
                        aria-label={`选择节点 ${title}`}
                        className="mt-0.5 shrink-0"
                      />
                      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        {renderNodeIcon(node.type)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground">
                          {title}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {typeLabel}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${statusMeta?.className ?? ""}`}
                    >
                      {statusMeta?.label ?? "待命"}
                    </span>
                  </div>

                  {mediaPreview && mediaPreview.kind === "image" && (
                    <div className="h-28 w-full overflow-hidden rounded-md bg-muted">
                      <img
                        src={mediaPreview.url}
                        alt={title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  )}

                  {mediaPreview && mediaPreview.kind === "video" && (
                    <div className="h-28 w-full overflow-hidden rounded-md bg-muted">
                      <video
                        src={mediaPreview.url}
                        muted
                        preload="metadata"
                        className="h-full w-full object-cover"
                      />
                    </div>
                  )}

                  {mediaPreview && mediaPreview.kind === "audio" && (
                    <div className="flex items-center gap-2 rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground">
                      <Volume2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{mediaPreview.url}</span>
                    </div>
                  )}

                  {previewText && (
                    <p className="line-clamp-2 text-xs text-muted-foreground">
                      {previewText}
                    </p>
                  )}

                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <span className="text-[11px] text-muted-foreground">
                      关联连线 {linkCount}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onLocateNode(node.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-accent"
                      >
                        <Crosshair className="h-3 w-3" />
                        <span>定位到画布</span>
                      </button>
                      {onSendToChat && (
                        <button
                          type="button"
                          onClick={() => onSendToChat(node)}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-accent"
                        >
                          <MessageSquarePlus className="h-3 w-3" />
                          <span>添加到对话</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteNodes([node.id])}
                        aria-label={`删除 ${title}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] text-destructive transition-colors hover:bg-destructive/10"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
