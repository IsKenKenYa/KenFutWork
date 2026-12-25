"use client";

import type {
  CanvasEdge,
  CanvasNode,
  CanvasStoreApi,
  NodeRegistry,
} from "@kenfut/canvas";
import {
  Box,
  Clapperboard,
  Crosshair,
  FileText,
  Film,
  FolderKanban,
  Image as ImageIcon,
  Link2,
  MessageSquarePlus,
  Play,
  Plus,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Surface,
} from "@/components/ui";

export interface CanvasListViewProps {
  store: CanvasStoreApi;
  registry: NodeRegistry;
  onAddNode: (type: string) => void;
  onLocateNode: (nodeId: string) => void;
  onSendToChat?: ((node: CanvasNode) => void) | undefined;
  onBatchGenerate?:
    | ((nodeIds: string[]) => Promise<{ succeeded: number; failed: number }>)
    | undefined;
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

const STATUS_LABELS: Record<
  string,
  {
    label: string;
    dotClass: string;
    textClass: string;
  }
> = {
  idle: {
    label: "待命",
    dotClass: "bg-muted-foreground/60",
    textClass: "text-muted-foreground",
  },
  queued: {
    label: "排队中",
    dotClass: "bg-warning",
    textClass: "text-warning",
  },
  running: {
    label: "运行中",
    dotClass: "bg-primary animate-pulse",
    textClass: "text-primary",
  },
  succeeded: {
    label: "已完成",
    dotClass: "bg-success",
    textClass: "text-success",
  },
  failed: {
    label: "失败",
    dotClass: "bg-destructive",
    textClass: "text-destructive",
  },
  stale: {
    label: "待更新",
    dotClass: "bg-warning",
    textClass: "text-warning",
  },
};

function matchesCategory(type: string, category: CategoryFilter): boolean {
  if (category === "all") return true;
  if (category === "text") return type === "text";
  if (category === "image") return type === "image";
  if (category === "video") {
    return type === "video" || type === "frame-analysis" || type === "motion";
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
  if (type === "motion") {
    return registry.getNodeType(type)?.label ?? "动效图形";
  }
  return registry.getNodeType(type)?.label ?? type;
}

function extractPreviewText(node: CanvasNode): string {
  const params = node.data.params ?? {};
  const candidates = [
    params.text,
    params.prompt,
    params.note,
    node.type === "motion" ? params.title : undefined,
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

function renderNodeIcon(type: string, className = "h-3.5 w-3.5 shrink-0") {
  if (type === "text") return <FileText className={className} />;
  if (type === "image") return <ImageIcon className={className} />;
  if (type === "video" || type === "frame-analysis") {
    return <Film className={className} />;
  }
  if (type === "motion") {
    return <Clapperboard className={className} />;
  }
  if (type === "audio") return <Volume2 className={className} />;
  if (type === "image-gen" || type === "video-gen" || type === "audio-gen") {
    return <Sparkles className={className} />;
  }
  if (type === "annotation") return <StickyNote className={className} />;
  if (type === "group") return <FolderKanban className={className} />;
  if (type === "previs3d") return <Box className={className} />;
  return <FileText className={className} />;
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
  const {
    store,
    registry,
    onAddNode,
    onLocateNode,
    onSendToChat,
    onBatchGenerate,
  } = props;
  const nodes = useStore(store, (state) => state.document.nodes);
  const edges = useStore(store, (state) => state.document.edges);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("default");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmingBatch, setConfirmingBatch] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResult, setBatchResult] = useState<{
    succeeded: number;
    failed: number;
  } | null>(null);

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

  const runnableIds = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return validSelectedIds.filter((id) => {
      const node = byId.get(id);
      if (!node) return false;
      if (node.type !== "image-gen" && node.type !== "video-gen") {
        return false;
      }
      return node.data.status !== "running" && node.data.status !== "queued";
    });
  }, [nodes, validSelectedIds]);

  const runnableKey = runnableIds.join("|");
  useEffect(() => {
    void runnableKey;
    setConfirmingBatch(false);
  }, [runnableKey]);

  const handleConfirmBatchGenerate = async () => {
    if (!onBatchGenerate || batchRunning || runnableIds.length === 0) {
      return;
    }
    const targetIds = [...runnableIds];
    setConfirmingBatch(false);
    setBatchRunning(true);
    setBatchResult(null);
    try {
      const summary = await onBatchGenerate(targetIds);
      setBatchResult(summary);
    } catch {
      setBatchResult({ succeeded: 0, failed: targetIds.length });
    } finally {
      setBatchRunning(false);
    }
  };

  const toggleSelect = (nodeId: string) => {
    setBatchResult(null);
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
      data-workspace-canvas-surface="true"
      className="flex h-full w-full flex-col bg-background pt-[var(--kfc-floating-bar-top,56px)] text-foreground"
    >
      <div className="flex flex-col gap-2 border-b border-border/60 bg-background/55 px-4 py-2 backdrop-blur-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {CATEGORY_OPTIONS.map((option) => {
              const active = category === option.id;
              return (
                <Button
                  key={option.id}
                  type="button"
                  size="xs"
                  variant={active ? "secondary" : "ghost"}
                  aria-pressed={active}
                  onClick={() => setCategory(option.id)}
                  className={
                    active
                      ? "h-7 rounded-md px-2.5 text-xs font-medium text-foreground"
                      : "h-7 rounded-md px-2.5 text-xs font-normal text-muted-foreground hover:text-foreground"
                  }
                >
                  {option.label}
                </Button>
              );
            })}
            <span className="ml-1 text-[11px] tabular-nums text-muted-foreground">
              {filteredNodes.length} / {nodes.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索节点"
                aria-label="搜索节点"
                className="h-8 pr-2.5 pl-8 text-xs"
              />
            </div>
            <Select
              value={sortMode}
              onValueChange={(value) => setSortMode(value as SortMode)}
            >
              <SelectTrigger
                size="sm"
                aria-label="排序方式"
                className="h-8 min-w-[104px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">默认顺序</SelectItem>
                <SelectItem value="name">名称</SelectItem>
                <SelectItem value="type">类型</SelectItem>
              </SelectContent>
            </Select>
            <Surface
              variant="muted"
              padding="none"
              className="inline-flex h-8 items-center gap-0.5 rounded-lg p-0.5"
            >
              {QUICK_CREATE_OPTIONS.map((item) => (
                <Button
                  key={item.type}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => onAddNode(item.type)}
                  className="h-7 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <Plus className="h-3 w-3" />
                  <span>{item.label}</span>
                </Button>
              ))}
            </Surface>
          </div>
        </div>

        {validSelectedIds.length > 0 && (
          <Surface
            data-testid="list-batch-bar"
            variant="muted"
            padding="none"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-primary/30 bg-primary/5 px-3 py-1.5 text-xs"
          >
            <div className="flex items-center gap-3">
              <div className="inline-flex items-center gap-1.5">
                <Checkbox
                  id="canvas-list-select-all"
                  checked={allFilteredSelected}
                  onCheckedChange={toggleSelectAllFiltered}
                  aria-label="全选当前列表"
                />
                <label
                  htmlFor="canvas-list-select-all"
                  className="cursor-pointer select-none"
                >
                  已选 {validSelectedIds.length} 项
                </label>
              </div>
              {batchResult ? (
                <Badge
                  variant={batchResult.failed > 0 ? "warning" : "success"}
                  size="sm"
                >
                  {batchResult.failed > 0
                    ? `成功 ${batchResult.succeeded} · 失败 ${batchResult.failed}`
                    : `已提交 ${batchResult.succeeded} 项`}
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {onBatchGenerate && (batchRunning || runnableIds.length > 0) ? (
                confirmingBatch && !batchRunning ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      data-testid="list-batch-generate-confirm"
                      onClick={() => void handleConfirmBatchGenerate()}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>确认生成 {runnableIds.length} 项</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setConfirmingBatch(false)}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    data-testid="list-batch-generate"
                    disabled={batchRunning}
                    onClick={() => {
                      setBatchResult(null);
                      setConfirmingBatch(true);
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {batchRunning
                        ? "批量运行中"
                        : `批量生成 (${runnableIds.length})`}
                    </span>
                  </Button>
                )
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => handleDeleteNodes(validSelectedIds)}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>批量删除</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setConfirmingBatch(false);
                  setBatchResult(null);
                  setSelectedIds(new Set());
                }}
              >
                <X className="h-3.5 w-3.5" />
                <span>取消选择</span>
              </Button>
            </div>
          </Surface>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {filteredNodes.length === 0 ? (
          <Surface
            variant="muted"
            padding="md"
            className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 border-dashed text-center"
          >
            <p className="text-sm text-muted-foreground">
              {nodes.length === 0 ? "暂无节点" : "无匹配节点"}
            </p>
          </Surface>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredNodes.map((node) => {
              const title = resolveNodeTitle(node, registry);
              const typeLabel = resolveNodeTypeLabel(node.type, registry);
              const previewText = extractPreviewText(node);
              const mediaPreview = extractMediaPreview(node);
              const linkCount = edgeCounts.get(node.id) ?? 0;
              const statusMeta = STATUS_LABELS[node.data.status ?? "idle"] ?? {
                label: "待命",
                dotClass: "bg-muted-foreground/60",
                textClass: "text-muted-foreground",
              };
              const checked = selectedIds.has(node.id);
              const showTypeTag = title !== typeLabel;

              return (
                <Surface
                  key={node.id}
                  asChild
                  variant="default"
                  padding="none"
                  className={
                    checked
                      ? "group flex flex-col overflow-hidden rounded-xl border-primary/50 ring-2 ring-primary/70 transition-all"
                      : "group flex flex-col overflow-hidden rounded-xl border-border/60 transition-all hover:border-border"
                  }
                >
                  <li data-testid={`canvas-list-item-${node.id}`}>
                    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-t-xl border-b border-border/50 bg-muted/35">
                      {mediaPreview?.kind === "image" ? (
                        <img
                          src={mediaPreview.url}
                          alt={title}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      ) : mediaPreview?.kind === "video" ? (
                        <div className="relative h-full w-full bg-foreground/90">
                          <video
                            src={mediaPreview.url}
                            muted
                            preload="metadata"
                            className="h-full w-full object-cover"
                          />
                          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                            <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-background/80 text-foreground shadow-sm backdrop-blur-sm">
                              <Play className="ml-0.5 h-4 w-4 fill-current" />
                            </span>
                          </div>
                        </div>
                      ) : mediaPreview?.kind === "audio" ? (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-muted-foreground">
                          <Volume2 className="h-7 w-7 opacity-60" />
                          <span className="max-w-full truncate text-[11px]">
                            {mediaPreview.url}
                          </span>
                        </div>
                      ) : previewText ? (
                        <p className="line-clamp-4 p-3.5 text-xs leading-relaxed text-foreground/80">
                          {previewText}
                        </p>
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-muted-foreground/55">
                          {renderNodeIcon(node.type, "h-8 w-8")}
                          <span className="text-[11px]">暂无内容</span>
                        </div>
                      )}

                      <label
                        className={
                          checked
                            ? "absolute top-2.5 left-2.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-border/60 bg-background/90 opacity-100 shadow-xs backdrop-blur-sm transition-opacity"
                            : "absolute top-2.5 left-2.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border border-border/50 bg-background/75 opacity-60 backdrop-blur-sm transition-opacity group-hover:opacity-100"
                        }
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(node.id)}
                          aria-label={`选择节点 ${title}`}
                          className="h-3.5 w-3.5 cursor-pointer accent-primary"
                        />
                      </label>

                      <span className="pointer-events-none absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full border border-border/50 bg-background/85 px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm">
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`}
                        />
                        <span className={statusMeta.textClass}>
                          {statusMeta.label}
                        </span>
                      </span>
                    </div>

                    <div className="flex min-w-0 items-center justify-between gap-2 px-3.5 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0 text-muted-foreground">
                          {renderNodeIcon(node.type, "h-3.5 w-3.5 shrink-0")}
                        </span>
                        <p className="truncate text-sm font-medium text-foreground">
                          {title}
                        </p>
                      </div>
                      {showTypeTag && (
                        <Badge
                          variant="secondary"
                          size="sm"
                          className="shrink-0"
                        >
                          {typeLabel}
                        </Badge>
                      )}
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-1 border-t border-border/40 px-3 py-2">
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                        <Link2 className="h-3 w-3 opacity-70" />
                        <span>关联连线 {linkCount}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => onLocateNode(node.id)}
                          className="px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <Crosshair className="h-3 w-3" />
                          <span>定位到画布</span>
                        </Button>
                        {onSendToChat && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => onSendToChat(node)}
                            className="px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            <MessageSquarePlus className="h-3 w-3" />
                            <span>添加到对话</span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => handleDeleteNodes([node.id])}
                          aria-label={`删除 ${title}`}
                          className="px-1.5 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>删除</span>
                        </Button>
                      </div>
                    </div>
                  </li>
                </Surface>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
