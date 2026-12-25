"use client";

import {
  type CanvasAssetDescriptor,
  type CanvasNode,
  type CanvasStoreApi,
  findOpenPosition,
  type KenFutCanvasHostAdapter,
  type NodeOutputItem,
} from "@kenfut/canvas";
import {
  Crosshair,
  Film,
  MessageSquarePlus,
  Plus,
  Search,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import {
  Badge,
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Surface,
} from "@/components/ui";

export type CanvasAssetCategory = "role" | "scene" | "item" | "style" | "media";

export const ASSET_CATEGORY_LABELS: Record<CanvasAssetCategory, string> = {
  role: "角色",
  scene: "场景",
  item: "道具",
  style: "风格",
  media: "媒体",
};

type CategoryFilter = "all" | CanvasAssetCategory;
type MediaKind = "image" | "video" | "audio";

const CATEGORY_ORDER: readonly CanvasAssetCategory[] = [
  "role",
  "scene",
  "item",
  "style",
  "media",
];

const FILTER_OPTIONS: ReadonlyArray<{ id: CategoryFilter; label: string }> = [
  { id: "all", label: "全部" },
  ...CATEGORY_ORDER.map((id) => ({
    id,
    label: ASSET_CATEGORY_LABELS[id],
  })),
];

const DEFAULT_MIME_BY_KIND: Record<MediaKind, string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
};

const DEFAULT_SIZE_BY_KIND: Record<
  MediaKind,
  { width: number; height: number }
> = {
  image: { width: 270, height: 220 },
  video: { width: 280, height: 220 },
  audio: { width: 280, height: 180 },
};

interface CanvasAssetLibraryItem {
  key: string;
  id: string;
  source: "canvas" | "library";
  nodeId?: string;
  assetId?: string;
  kind: MediaKind;
  url: string;
  mimeType: string;
  label: string;
  category: CanvasAssetCategory;
  searchText: string;
}

export interface CanvasAssetLibraryProps {
  store: CanvasStoreApi;
  adapter: KenFutCanvasHostAdapter;
  open: boolean;
  onClose: () => void;
  onLocateNode: (nodeId: string) => void;
  onSendToChat?: ((node: CanvasNode) => void) | undefined;
}

function isAssetCategory(value: unknown): value is CanvasAssetCategory {
  return (
    value === "role" ||
    value === "scene" ||
    value === "item" ||
    value === "style" ||
    value === "media"
  );
}

function inferMediaKindFromMime(mimeType: string | undefined): MediaKind {
  if (mimeType?.startsWith("video/")) return "video";
  if (mimeType?.startsWith("audio/")) return "audio";
  return "image";
}

function inferMediaKind(
  kind: string | undefined,
  mimeType: string | undefined,
): MediaKind {
  if (kind === "video" || kind === "audio" || kind === "image") return kind;
  return inferMediaKindFromMime(mimeType);
}

function extractTagsText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .join(" ");
  }
  return typeof value === "string" ? value : "";
}

function extractNodeMediaEntry(
  node: CanvasNode,
): { kind: MediaKind; url: string; mimeType: string; assetId?: string } | null {
  const outputs = node.data.outputs ?? {};
  const directUrl =
    typeof node.data.url === "string" && node.data.url.trim().length > 0
      ? node.data.url.trim()
      : undefined;

  const pickOutput = (
    item: NodeOutputItem | undefined,
    fallbackKind: MediaKind,
  ) => {
    const url = item?.url?.trim();
    if (!url) return null;
    const kind = inferMediaKind(item?.kind, item?.mimeType ?? undefined);
    const resolvedKind =
      kind === "image" || kind === "video" || kind === "audio"
        ? kind
        : fallbackKind;
    return {
      kind: resolvedKind,
      url,
      mimeType: item?.mimeType ?? DEFAULT_MIME_BY_KIND[resolvedKind],
      ...(item?.assetId ? { assetId: item.assetId } : {}),
    };
  };

  if (node.type === "video" || node.type === "video-gen") {
    const fromOutput = pickOutput(outputs.video, "video");
    if (fromOutput) return fromOutput;
    if (directUrl) {
      return {
        kind: "video",
        url: directUrl,
        mimeType: DEFAULT_MIME_BY_KIND.video,
      };
    }
  }
  if (node.type === "audio" || node.type === "audio-gen") {
    const fromOutput = pickOutput(outputs.audio, "audio");
    if (fromOutput) return fromOutput;
    if (directUrl) {
      return {
        kind: "audio",
        url: directUrl,
        mimeType: DEFAULT_MIME_BY_KIND.audio,
      };
    }
  }
  if (node.type === "image" || node.type === "image-gen") {
    const fromOutput = pickOutput(outputs.image, "image");
    if (fromOutput) return fromOutput;
    if (directUrl) {
      return {
        kind: "image",
        url: directUrl,
        mimeType: DEFAULT_MIME_BY_KIND.image,
      };
    }
  }

  for (const preferred of ["video", "image", "audio"] as const) {
    const found = pickOutput(outputs[preferred], preferred);
    if (found) return found;
  }

  for (const item of Object.values(outputs)) {
    if (
      item &&
      (item.kind === "image" ||
        item.kind === "video" ||
        item.kind === "audio") &&
      item.url?.trim()
    ) {
      const url = item.url.trim();
      return {
        kind: item.kind,
        url,
        mimeType: item.mimeType ?? DEFAULT_MIME_BY_KIND[item.kind],
        ...(item.assetId ? { assetId: item.assetId } : {}),
      };
    }
  }

  if (directUrl) {
    return {
      kind: "image",
      url: directUrl,
      mimeType: DEFAULT_MIME_BY_KIND.image,
    };
  }
  return null;
}

function buildCanvasAssetItem(node: CanvasNode): CanvasAssetLibraryItem | null {
  if (node.hidden) return null;
  const media = extractNodeMediaEntry(node);
  if (!media) return null;
  const params = (node.data.params ?? {}) as Record<string, unknown>;
  const category: CanvasAssetCategory = isAssetCategory(params.assetCategory)
    ? params.assetCategory
    : "media";
  const label =
    typeof node.data.label === "string" && node.data.label.trim().length > 0
      ? node.data.label.trim()
      : node.id;
  const prompt = typeof params.prompt === "string" ? params.prompt : "";
  const text = typeof params.text === "string" ? params.text : "";
  const tags = extractTagsText(params.tags);
  return {
    key: media.url,
    id: node.id,
    source: "canvas",
    nodeId: node.id,
    ...(media.assetId ? { assetId: media.assetId } : {}),
    kind: media.kind,
    url: media.url,
    mimeType: media.mimeType,
    label,
    category,
    searchText:
      `${label} ${tags} ${prompt} ${text} ${ASSET_CATEGORY_LABELS[category]}`.toLowerCase(),
  };
}

function buildLibraryAssetItem(
  descriptor: CanvasAssetDescriptor,
): CanvasAssetLibraryItem | null {
  const url = descriptor.url?.trim();
  if (!url) return null;
  const kind = inferMediaKind(descriptor.kind, descriptor.mimeType);
  const label =
    descriptor.label?.trim() || descriptor.name?.trim() || descriptor.assetId;
  return {
    key: url,
    id: descriptor.assetId,
    source: "library",
    assetId: descriptor.assetId,
    kind,
    url,
    mimeType: descriptor.mimeType || DEFAULT_MIME_BY_KIND[kind],
    label,
    category: "media",
    searchText:
      `${label} ${descriptor.name ?? ""} ${ASSET_CATEGORY_LABELS.media}`.toLowerCase(),
  };
}

/** 统计当前画布内带有效媒体输出的资产数量（按 URL 去重）。 */
export function countCanvasMediaAssets(nodes: readonly CanvasNode[]): number {
  const seen = new Set<string>();
  for (const node of nodes) {
    if (node.hidden) continue;
    const media = extractNodeMediaEntry(node);
    if (media) seen.add(media.url);
  }
  return seen.size;
}

function createPlacedNodeId(kind: MediaKind): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${kind}-${suffix}`;
}

function renderAssetPreview(item: CanvasAssetLibraryItem) {
  if (item.kind === "image") {
    return (
      <img
        src={item.url}
        alt={item.label}
        className="h-24 w-full rounded-md bg-muted object-cover"
      />
    );
  }
  if (item.kind === "video") {
    return (
      <div className="flex h-24 w-full items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Film className="h-6 w-6" />
      </div>
    );
  }
  return (
    <div className="flex h-24 w-full items-center justify-center rounded-md bg-muted text-muted-foreground">
      <Volume2 className="h-6 w-6" />
    </div>
  );
}

/**
 * 创作资产库右侧抽屉：聚合画布媒体节点与项目素材库，支持分类筛选、打标、放入画布与发送到对话。
 */
export function CanvasAssetLibrary(props: CanvasAssetLibraryProps) {
  const { store, adapter, open, onClose, onLocateNode, onSendToChat } = props;
  if (!open) return null;
  return (
    <CanvasAssetLibraryPanel
      store={store}
      adapter={adapter}
      onClose={onClose}
      onLocateNode={onLocateNode}
      onSendToChat={onSendToChat}
    />
  );
}

function CanvasAssetLibraryPanel(props: Omit<CanvasAssetLibraryProps, "open">) {
  const { store, adapter, onClose, onLocateNode, onSendToChat } = props;
  const nodes = useStore(store, (state) => state.document.nodes);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [remoteAssets, setRemoteAssets] = useState<CanvasAssetDescriptor[]>([]);
  const [loadingRemote, setLoadingRemote] = useState(false);

  useEffect(() => {
    const listLibrary = adapter.assets.listLibraryAssets;
    if (!listLibrary) return;
    let active = true;
    setLoadingRemote(true);
    void listLibrary()
      .then((items) => {
        if (active) setRemoteAssets(items);
      })
      .catch(() => {
        if (active) setRemoteAssets([]);
      })
      .finally(() => {
        if (active) setLoadingRemote(false);
      });
    return () => {
      active = false;
    };
  }, [adapter.assets]);

  const allAssets = useMemo(() => {
    const merged = new Map<string, CanvasAssetLibraryItem>();
    for (const node of nodes) {
      const item = buildCanvasAssetItem(node);
      if (item && !merged.has(item.key)) {
        merged.set(item.key, item);
      }
    }
    for (const descriptor of remoteAssets) {
      // 忽略宿主 listLibraryAssets 附带的画布节点快照，确保画布素材仅由实时 store 节点驱动。
      if (descriptor.assetId.startsWith("canvas-node:")) continue;
      const item = buildLibraryAssetItem(descriptor);
      if (item && !merged.has(item.key)) {
        merged.set(item.key, item);
      }
    }
    return Array.from(merged.values());
  }, [nodes, remoteAssets]);

  const filteredAssets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return allAssets.filter((item) => {
      if (categoryFilter !== "all" && item.category !== categoryFilter) {
        return false;
      }
      if (!normalizedQuery) return true;
      return item.searchText.includes(normalizedQuery);
    });
  }, [allAssets, categoryFilter, query]);

  const handleCategoryChange = (
    nodeId: string,
    nextCategory: CanvasAssetCategory,
  ) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId,
      patch: { params: { assetCategory: nextCategory } },
    });
  };

  const handlePlaceOnCanvas = (item: CanvasAssetLibraryItem) => {
    const doc = store.getState().document;
    const size = DEFAULT_SIZE_BY_KIND[item.kind];
    const position = findOpenPosition(doc, size);
    const nodeId = createPlacedNodeId(item.kind);
    const outputItem: NodeOutputItem = {
      id: item.assetId ?? nodeId,
      kind: item.kind,
      url: item.url,
      mimeType: item.mimeType,
      ...(item.assetId ? { assetId: item.assetId } : {}),
      label: item.label,
    };
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: nodeId,
        type: item.kind,
        position,
        size,
        data: {
          label: item.label,
          status: "succeeded",
          url: item.url,
          params: { assetCategory: item.category },
          outputs: { [item.kind]: outputItem },
        },
      },
    });
    onLocateNode(nodeId);
  };

  const handleSendAssetToChat = (item: CanvasAssetLibraryItem) => {
    if (!onSendToChat) return;
    if (item.nodeId) {
      const target = store
        .getState()
        .document.nodes.find((node) => node.id === item.nodeId);
      if (target) {
        onSendToChat(target);
        return;
      }
    }
    const outputItem: NodeOutputItem = {
      id: item.assetId ?? item.id,
      kind: item.kind,
      url: item.url,
      mimeType: item.mimeType,
      ...(item.assetId ? { assetId: item.assetId } : {}),
      label: item.label,
    };
    onSendToChat({
      id: `library-${item.id}`,
      type: item.kind,
      position: { x: 0, y: 0 },
      data: {
        label: item.label,
        status: "succeeded",
        url: item.url,
        params: { assetCategory: item.category },
        outputs: { [item.kind]: outputItem },
      },
    });
  };

  return (
    <Surface
      asChild
      variant="elevated"
      padding="none"
      className="absolute top-[var(--kfc-floating-bar-top,52px)] right-3 bottom-3 z-30 flex w-80 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border/60 bg-card/95 shadow-lg backdrop-blur-md"
    >
      <aside aria-label="创作资产库" data-testid="canvas-asset-library">
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">
              创作资产库
            </h2>
            <Badge variant="secondary" size="sm">
              {allAssets.length}
            </Badge>
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="关闭资产库"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex flex-col gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              size="sm"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索名称/标签/提示词"
              aria-label="搜索资产"
              data-testid="asset-library-search"
              className="pr-2 pl-8"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {FILTER_OPTIONS.map((option) => {
              const active = categoryFilter === option.id;
              return (
                <Button
                  key={option.id}
                  type="button"
                  size="xs"
                  variant={active ? "default" : "outline"}
                  aria-pressed={active}
                  data-testid={`asset-filter-${option.id}`}
                  onClick={() => setCategoryFilter(option.id)}
                  className="rounded-full"
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {filteredAssets.length === 0 ? (
            <Surface
              variant="muted"
              padding="md"
              className="flex min-h-[140px] flex-col items-center justify-center border-dashed text-center"
            >
              <span className="text-xs text-muted-foreground">
                {loadingRemote && allAssets.length === 0
                  ? "加载中..."
                  : allAssets.length === 0
                    ? "暂无资产"
                    : "无匹配资产"}
              </span>
            </Surface>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {filteredAssets.map((item) => (
                <Surface
                  key={item.key}
                  asChild
                  variant="default"
                  padding="sm"
                  className="flex flex-col gap-2 rounded-lg"
                >
                  <li
                    data-testid={
                      item.nodeId
                        ? `asset-library-node-${item.nodeId}`
                        : `asset-library-item-${item.id}`
                    }
                  >
                    {renderAssetPreview(item)}
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 truncate text-xs font-medium text-foreground">
                        {item.label}
                      </p>
                      <Badge
                        variant={
                          item.source === "canvas" ? "default" : "outline"
                        }
                        size="sm"
                      >
                        {ASSET_CATEGORY_LABELS[item.category]}
                      </Badge>
                    </div>
                    {item.nodeId && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          分类
                        </span>
                        <Select
                          value={item.category}
                          onValueChange={(value) =>
                            handleCategoryChange(
                              item.nodeId as string,
                              value as CanvasAssetCategory,
                            )
                          }
                        >
                          <SelectTrigger
                            size="xs"
                            aria-label={`设置 ${item.label} 分类`}
                            data-testid={`asset-category-select-${item.nodeId}`}
                            className="min-w-[72px]"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CATEGORY_ORDER.map((cat) => (
                              <SelectItem key={cat} value={cat}>
                                {ASSET_CATEGORY_LABELS[cat]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`asset-place-${item.nodeId ?? item.id}`}
                        onClick={() => handlePlaceOnCanvas(item)}
                        className="text-[11px]"
                      >
                        <Plus className="h-3 w-3" />
                        <span>放入画布</span>
                      </Button>
                      {item.nodeId && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => onLocateNode(item.nodeId as string)}
                          className="text-[11px]"
                        >
                          <Crosshair className="h-3 w-3" />
                          <span>定位</span>
                        </Button>
                      )}
                      {onSendToChat && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => handleSendAssetToChat(item)}
                          className="text-[11px]"
                        >
                          <MessageSquarePlus className="h-3 w-3" />
                          <span>添加到对话</span>
                        </Button>
                      )}
                    </div>
                  </li>
                </Surface>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </Surface>
  );
}
