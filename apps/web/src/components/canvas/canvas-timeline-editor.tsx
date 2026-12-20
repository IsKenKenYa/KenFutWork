"use client";

import {
  type CanvasNode,
  type CanvasStoreApi,
  findOpenPosition,
  type KenFutCanvasHostAdapter,
} from "@kenfut/canvas";
import {
  ArrowLeft,
  ArrowRight,
  Crosshair,
  Download,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  Plus,
  Trash2,
  Volume2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";

export interface CanvasTimelineEditorProps {
  store: CanvasStoreApi;
  adapter: KenFutCanvasHostAdapter;
  mediaProcessAvailable: boolean;
  onLocateNode: (nodeId: string) => void;
  /** 隐藏态跳过节点订阅与媒体列表遍历，避免拖慢画布主视图编辑。 */
  isActive?: boolean;
}

type AspectRatio = "16:9" | "9:16" | "1:1";
type TrackKind = "video" | "audio";

interface MediaLibraryAsset {
  nodeId: string;
  title: string;
  mediaKind: "video" | "image" | "audio";
  track: TrackKind;
  sourceUrl: string;
  defaultStartSec: number;
  defaultEndSec: number;
}

interface TimelineClip {
  id: string;
  track: TrackKind;
  nodeId: string;
  title: string;
  mediaKind: "video" | "image" | "audio";
  sourceUrl: string;
  startSec: number;
  endSec: number;
}

const SUPPORTED_MEDIA_NODE_TYPES = new Set([
  "video",
  "image",
  "audio",
  "video-gen",
  "image-gen",
  "audio-gen",
]);

const ASPECT_OPTIONS: Array<{ id: AspectRatio; className: string }> = [
  { id: "16:9", className: "aspect-video max-h-[260px]" },
  { id: "9:16", className: "aspect-[9/16] max-h-[260px]" },
  { id: "1:1", className: "aspect-square max-h-[260px]" },
];

const MIN_CLIP_DURATION = 0.5;
const MAX_CLIP_END_SEC = 300;
const EMPTY_NODES: CanvasNode[] = [];

function formatSeconds(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const remain = safe - mins * 60;
  return `${mins}:${remain.toFixed(1).padStart(4, "0")}`;
}

function readNodeMediaAsset(node: CanvasNode): MediaLibraryAsset | null {
  if (!SUPPORTED_MEDIA_NODE_TYPES.has(node.type)) return null;
  const outputs = node.data.outputs ?? {};
  const directUrl =
    typeof node.data.url === "string" && node.data.url.trim().length > 0
      ? node.data.url.trim()
      : undefined;
  const videoUrl = outputs.video?.url;
  const imageUrl = outputs.image?.url;
  const audioUrl = outputs.audio?.url;

  let mediaKind: "video" | "image" | "audio" | null = null;
  let sourceUrl: string | undefined;

  if (node.type === "video" || node.type === "video-gen") {
    sourceUrl = videoUrl ?? directUrl;
    mediaKind = sourceUrl ? "video" : null;
  } else if (node.type === "audio" || node.type === "audio-gen") {
    sourceUrl = audioUrl ?? directUrl;
    mediaKind = sourceUrl ? "audio" : null;
  } else if (node.type === "image" || node.type === "image-gen") {
    sourceUrl = imageUrl ?? directUrl;
    mediaKind = sourceUrl ? "image" : null;
  }

  if (!mediaKind || !sourceUrl) return null;

  const params = node.data.params ?? {};
  const rawStart =
    typeof params.startSec === "number" &&
    Number.isFinite(params.startSec) &&
    params.startSec >= 0
      ? params.startSec
      : 0;
  const fallbackDuration = mediaKind === "image" ? 3 : 5;
  const rawEnd =
    typeof params.endSec === "number" &&
    Number.isFinite(params.endSec) &&
    params.endSec > rawStart
      ? params.endSec
      : rawStart + fallbackDuration;

  const title =
    typeof node.data.label === "string" && node.data.label.trim().length > 0
      ? node.data.label.trim()
      : node.id;

  return {
    nodeId: node.id,
    title,
    mediaKind,
    track: mediaKind === "audio" ? "audio" : "video",
    sourceUrl,
    defaultStartSec: rawStart,
    defaultEndSec: rawEnd,
  };
}

function createClipId(nodeId: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 6)
      : Math.random().toString(36).slice(2, 8);
  return `clip-${nodeId}-${suffix}`;
}

function clipDuration(clip: TimelineClip): number {
  return Math.max(MIN_CLIP_DURATION, clip.endSec - clip.startSec);
}

/**
 * 轻量多轨剪辑工作台：直接复用画布节点媒体并支持 FFmpeg 拼接导出回画布。
 */
export function CanvasTimelineEditor(props: CanvasTimelineEditorProps) {
  const {
    store,
    adapter,
    mediaProcessAvailable,
    onLocateNode,
    isActive = true,
  } = props;
  const nodes = useStore(store, (state) =>
    isActive ? state.document.nodes : EMPTY_NODES,
  );

  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("16:9");
  const [clips, setClips] = useState<TimelineClip[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedNodeId, setExportedNodeId] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const lastLibraryAssetsRef = useRef<MediaLibraryAsset[]>([]);
  const libraryAssets = useMemo(() => {
    if (!isActive) return lastLibraryAssetsRef.current;
    const list: MediaLibraryAsset[] = [];
    for (const node of nodes) {
      const asset = readNodeMediaAsset(node);
      if (asset) list.push(asset);
    }
    lastLibraryAssetsRef.current = list;
    return list;
  }, [isActive, nodes]);

  const videoClips = useMemo(
    () => clips.filter((clip) => clip.track === "video"),
    [clips],
  );
  const audioClips = useMemo(
    () => clips.filter((clip) => clip.track === "audio"),
    [clips],
  );

  const selectedClip = useMemo(
    () => clips.find((clip) => clip.id === selectedClipId) ?? null,
    [clips, selectedClipId],
  );

  const previewClip = selectedClip ?? videoClips[0] ?? audioClips[0] ?? null;
  const previewStartSec = previewClip?.startSec ?? 0;
  const previewEndSec = previewClip?.endSec ?? 0;
  const previewDuration = previewClip ? clipDuration(previewClip) : 0;
  const canTrimAndConcat =
    mediaProcessAvailable &&
    typeof adapter.mediaProcess?.trimAndConcat === "function";
  const canExport = canTrimAndConcat && videoClips.length > 0 && !exporting;

  useEffect(() => {
    const mediaEl =
      previewClip?.mediaKind === "video"
        ? videoRef.current
        : previewClip?.mediaKind === "audio"
          ? audioRef.current
          : null;
    if (!mediaEl) return;
    if (isPlaying) {
      if (
        mediaEl.currentTime < previewStartSec ||
        mediaEl.currentTime >= previewEndSec
      ) {
        mediaEl.currentTime = previewStartSec;
        setPlayheadSec(0);
      }
      const promise = mediaEl.play?.();
      if (promise && typeof promise.catch === "function") {
        promise.catch(() => {
          setIsPlaying(false);
        });
      }
    } else {
      mediaEl.pause?.();
    }
  }, [isPlaying, previewClip?.mediaKind, previewStartSec, previewEndSec]);

  const handleTogglePlay = () => {
    if (!previewClip) return;
    const nextPlaying = !isPlaying;
    if (nextPlaying) {
      const mediaEl =
        previewClip.mediaKind === "video"
          ? videoRef.current
          : previewClip.mediaKind === "audio"
            ? audioRef.current
            : null;
      if (
        mediaEl &&
        (mediaEl.currentTime < previewClip.startSec ||
          mediaEl.currentTime >= previewClip.endSec)
      ) {
        mediaEl.currentTime = previewClip.startSec;
        setPlayheadSec(0);
      }
    }
    setIsPlaying(nextPlaying);
  };

  const handleMediaLoadedMetadata = (mediaEl: HTMLMediaElement) => {
    if (!previewClip) return;
    if (
      mediaEl.currentTime < previewClip.startSec ||
      mediaEl.currentTime >= previewClip.endSec
    ) {
      mediaEl.currentTime = previewClip.startSec;
      setPlayheadSec(0);
    }
  };

  const handleMediaTimeUpdate = (mediaEl: HTMLMediaElement) => {
    if (!previewClip) return;
    if (mediaEl.currentTime >= previewClip.endSec) {
      mediaEl.pause?.();
      mediaEl.currentTime = previewClip.endSec;
      setIsPlaying(false);
      setPlayheadSec(clipDuration(previewClip));
      return;
    }
    if (mediaEl.currentTime < previewClip.startSec) {
      mediaEl.currentTime = previewClip.startSec;
      setPlayheadSec(0);
      return;
    }
    setPlayheadSec(
      Math.max(
        0,
        Math.min(
          clipDuration(previewClip),
          mediaEl.currentTime - previewClip.startSec,
        ),
      ),
    );
  };

  const selectClipForPreview = (clip: TimelineClip) => {
    setIsPlaying(false);
    setSelectedClipId(clip.id);
    setPlayheadSec(0);
    const mediaEl =
      clip.mediaKind === "video"
        ? videoRef.current
        : clip.mediaKind === "audio"
          ? audioRef.current
          : null;
    if (
      mediaEl &&
      (mediaEl.currentTime < clip.startSec ||
        mediaEl.currentTime >= clip.endSec)
    ) {
      mediaEl.currentTime = clip.startSec;
    }
  };

  const addAssetToTrack = (asset: MediaLibraryAsset) => {
    // 视频轨暂仅支持视频素材拼接，避免静态图片输出废片。
    if (asset.mediaKind === "image") return;
    const nextClip: TimelineClip = {
      id: createClipId(asset.nodeId),
      track: asset.track,
      nodeId: asset.nodeId,
      title: asset.title,
      mediaKind: asset.mediaKind,
      sourceUrl: asset.sourceUrl,
      startSec: asset.defaultStartSec,
      endSec: Math.max(
        asset.defaultStartSec + MIN_CLIP_DURATION,
        asset.defaultEndSec,
      ),
    };
    setClips((prev) => [...prev, nextClip]);
    setSelectedClipId(nextClip.id);
    setPlayheadSec(0);
    setExportError(null);
  };

  const handleImportAllVideos = () => {
    const videoAssets = libraryAssets.filter(
      (asset) => asset.mediaKind === "video",
    );
    if (videoAssets.length === 0) return;
    const existingVideoNodes = new Set(
      clips.filter((c) => c.track === "video").map((c) => c.nodeId),
    );
    const added = videoAssets
      .filter((asset) => !existingVideoNodes.has(asset.nodeId))
      .map<TimelineClip>((asset) => ({
        id: createClipId(asset.nodeId),
        track: "video",
        nodeId: asset.nodeId,
        title: asset.title,
        mediaKind: asset.mediaKind,
        sourceUrl: asset.sourceUrl,
        startSec: asset.defaultStartSec,
        endSec: Math.max(
          asset.defaultStartSec + MIN_CLIP_DURATION,
          asset.defaultEndSec,
        ),
      }));
    if (added.length === 0) return;
    setClips((prev) => [...prev, ...added]);
    if (!selectedClipId) {
      setSelectedClipId(added[0]?.id ?? null);
    }
    setExportError(null);
  };

  const moveClip = (clipId: string, direction: -1 | 1) => {
    setClips((prev) => {
      const target = prev.find((clip) => clip.id === clipId);
      if (!target) return prev;
      const sameTrack = prev.filter((clip) => clip.track === target.track);
      const index = sameTrack.findIndex((clip) => clip.id === clipId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= sameTrack.length) {
        return prev;
      }
      const reordered = [...sameTrack];
      const moved = reordered[index];
      const swapped = reordered[nextIndex];
      if (!moved || !swapped) return prev;
      reordered[index] = swapped;
      reordered[nextIndex] = moved;
      const otherTrack = prev.filter((clip) => clip.track !== target.track);
      return target.track === "video"
        ? [...reordered, ...otherTrack]
        : [...otherTrack, ...reordered];
    });
  };

  const removeClip = (clipId: string) => {
    setClips((prev) => prev.filter((clip) => clip.id !== clipId));
    if (selectedClipId === clipId) {
      setSelectedClipId(null);
    }
    setExportError(null);
  };

  const updateClipRange = (
    clipId: string,
    patch: { startSec?: number; endSec?: number },
  ) => {
    setClips((prev) =>
      prev.map((clip) => {
        if (clip.id !== clipId) return clip;
        const nextStart =
          patch.startSec !== undefined && Number.isFinite(patch.startSec)
            ? Math.max(0, patch.startSec)
            : clip.startSec;
        const minEnd = nextStart + MIN_CLIP_DURATION;
        const rawEnd =
          patch.endSec !== undefined && Number.isFinite(patch.endSec)
            ? patch.endSec
            : clip.endSec;
        const nextEnd = Math.max(minEnd, rawEnd);
        return {
          ...clip,
          startSec: Number(nextStart.toFixed(1)),
          endSec: Number(nextEnd.toFixed(1)),
        };
      }),
    );
  };

  const handleSeek = (nextOffsetSec: number) => {
    if (!previewClip) return;
    const duration = clipDuration(previewClip);
    const offset = Math.max(0, Math.min(duration, nextOffsetSec));
    setPlayheadSec(offset);
    const targetTime = previewClip.startSec + offset;
    if (previewClip.mediaKind === "video" && videoRef.current) {
      videoRef.current.currentTime = targetTime;
    } else if (previewClip.mediaKind === "audio" && audioRef.current) {
      audioRef.current.currentTime = targetTime;
    }
  };

  const handleExport = async () => {
    const trimAndConcat = adapter.mediaProcess?.trimAndConcat;
    if (!canTrimAndConcat || !trimAndConcat || videoClips.length === 0) return;
    if (audioClips.length > 0) {
      setExportError("暂不支持混入音频轨，请先清空 A1");
      return;
    }
    if (videoClips.some((clip) => clip.mediaKind !== "video")) {
      setExportError("暂不支持图片拼接");
      return;
    }
    setExporting(true);
    setExportError(null);
    setExportedNodeId(null);
    try {
      const outputFileName = `timeline-${Date.now().toString(36)}.mp4`;
      const asset = await trimAndConcat({
        clips: videoClips.map((clip) => ({
          sourceUrl: clip.sourceUrl,
          startSec: clip.startSec,
          endSec: clip.endSec,
        })),
        outputFileName,
      });
      const doc = store.getState().document;
      const size = { width: 280, height: 220 };
      const position = findOpenPosition(doc, size);
      const newNodeId = `video-export-${Date.now().toString(36)}`;
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: newNodeId,
          type: "video",
          position,
          size,
          data: {
            label: asset.name || "剪辑成片",
            status: "succeeded",
            outputs: {
              video: {
                id: asset.assetId || `${newNodeId}-video`,
                kind: "video",
                url: asset.url,
                ...(asset.assetId ? { assetId: asset.assetId } : {}),
                mimeType: asset.mimeType || "video/mp4",
                label: asset.name || "剪辑成片",
              },
            },
          },
        },
      });
      setExportedNodeId(newNodeId);
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : "导出失败，请检查媒体服务",
      );
    } finally {
      setExporting(false);
    }
  };

  const aspectClass =
    ASPECT_OPTIONS.find((item) => item.id === aspectRatio)?.className ??
    "aspect-video max-h-[260px]";

  const sliderMaxEnd = selectedClip
    ? Math.max(MAX_CLIP_END_SEC, selectedClip.endSec + 10)
    : MAX_CLIP_END_SEC;

  return (
    <div
      data-testid="canvas-timeline-editor"
      className="flex h-full w-full flex-col overflow-hidden bg-background pt-24 text-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 pb-3">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">多轨剪辑</span>
          <span className="text-xs text-muted-foreground">
            视频 {videoClips.length} · 音频 {audioClips.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <fieldset
            aria-label="画面比例"
            className="inline-flex items-center rounded-md border border-border bg-card p-0.5"
          >
            {ASPECT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={aspectRatio === option.id}
                onClick={() => setAspectRatio(option.id)}
                className={
                  aspectRatio === option.id
                    ? "rounded px-2 py-1 text-xs font-medium bg-primary text-primary-foreground"
                    : "rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                }
              >
                {option.id}
              </button>
            ))}
          </fieldset>

          <button
            type="button"
            disabled={!canExport}
            onClick={() => void handleExport()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exporting ? "导出中..." : "导出成片"}</span>
          </button>
        </div>
      </div>

      {!canTrimAndConcat && (
        <p
          role="note"
          className="border-b border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
        >
          未启用 FFmpeg · 导出已禁用
        </p>
      )}

      {exportError && (
        <p
          role="alert"
          className="border-b border-destructive/30 bg-destructive/10 px-4 py-1.5 text-xs text-destructive"
        >
          {exportError}
        </p>
      )}

      {exportedNodeId && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-1.5 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <span>已导出到画布</span>
          <button
            type="button"
            onClick={() => onLocateNode(exportedNodeId)}
            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent"
          >
            <Crosshair className="h-3 w-3" />
            <span>查看导出节点</span>
          </button>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-4 md:grid-cols-[1fr_280px]">
        <div className="flex min-h-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
          <div className="flex min-h-[160px] flex-1 items-center justify-center overflow-hidden rounded-md bg-muted/60 p-2">
            {previewClip ? (
              <div
                data-aspect-ratio={aspectRatio}
                className={`relative flex w-full items-center justify-center overflow-hidden rounded bg-black ${aspectClass}`}
              >
                {previewClip.mediaKind === "video" && (
                  <video
                    ref={videoRef}
                    src={previewClip.sourceUrl}
                    className="h-full w-full object-contain"
                    onLoadedMetadata={(event) =>
                      handleMediaLoadedMetadata(event.currentTarget)
                    }
                    onTimeUpdate={(event) =>
                      handleMediaTimeUpdate(event.currentTarget)
                    }
                    onEnded={() => setIsPlaying(false)}
                  >
                    <track kind="captions" />
                  </video>
                )}
                {previewClip.mediaKind === "image" && (
                  <img
                    src={previewClip.sourceUrl}
                    alt={previewClip.title}
                    className="h-full w-full object-contain"
                  />
                )}
                {previewClip.mediaKind === "audio" && (
                  <div className="flex flex-col items-center gap-2 text-xs text-white/80">
                    <Volume2 className="h-8 w-8" />
                    <span>{previewClip.title}</span>
                    <audio
                      ref={audioRef}
                      src={previewClip.sourceUrl}
                      onLoadedMetadata={(event) =>
                        handleMediaLoadedMetadata(event.currentTarget)
                      }
                      onTimeUpdate={(event) =>
                        handleMediaTimeUpdate(event.currentTarget)
                      }
                      onEnded={() => setIsPlaying(false)}
                    >
                      <track kind="captions" />
                    </audio>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">添加素材以预览</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!previewClip}
              aria-label={isPlaying ? "暂停" : "播放"}
              onClick={handleTogglePlay}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground hover:bg-accent disabled:opacity-50"
            >
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
            </button>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatSeconds(playheadSec)} / {formatSeconds(previewDuration)}
            </span>
            <input
              type="range"
              aria-label="播放进度"
              min={0}
              max={previewDuration > 0 ? previewDuration : 1}
              step={0.1}
              value={Math.min(Math.max(0, playheadSec), previewDuration || 1)}
              disabled={previewDuration <= 0}
              onChange={(event) => handleSeek(Number(event.target.value))}
              className="min-w-0 flex-1"
            />
          </div>
        </div>

        <aside
          aria-label="画布媒体素材库"
          className="flex min-h-0 flex-col gap-2 rounded-lg border border-border bg-card p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">素材库</span>
            <span className="text-[11px] text-muted-foreground">
              {libraryAssets.length} 项
            </span>
          </div>
          <button
            type="button"
            disabled={
              !libraryAssets.some((asset) => asset.mediaKind === "video")
            }
            onClick={handleImportAllVideos}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>自动导入全部视频片段</span>
          </button>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {libraryAssets.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                暂无媒体节点
              </p>
            ) : (
              libraryAssets.map((asset) => {
                const isImage = asset.mediaKind === "image";
                return (
                  <div
                    key={asset.nodeId}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-muted-foreground">
                        {asset.mediaKind === "video" ? (
                          <Film className="h-3.5 w-3.5" />
                        ) : isImage ? (
                          <ImageIcon className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium">
                          {asset.title}
                        </p>
                        <p className="text-[10px] text-muted-foreground">
                          {isImage
                            ? "暂不支持图片拼接"
                            : asset.track === "video"
                              ? "V1 视频轨"
                              : "A1 音频轨"}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isImage}
                      title={isImage ? "暂不支持图片拼接" : undefined}
                      onClick={() => addAssetToTrack(asset)}
                      aria-label={
                        isImage
                          ? `${asset.title} 暂不支持图片拼接`
                          : `将 ${asset.title} 加入轨道`
                      }
                      className="shrink-0 rounded border border-border bg-card px-2 py-1 text-[11px] hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isImage ? "暂不支持" : "加入轨道"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>

      <div className="flex flex-col gap-2 border-t border-border bg-card/60 px-4 py-3">
        {selectedClip && (
          <div
            data-testid="selected-clip-controls"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2 text-xs"
          >
            <div className="flex items-center gap-2">
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                {selectedClip.track === "video" ? "V1" : "A1"}
              </span>
              <span className="max-w-[160px] truncate font-medium">
                {selectedClip.title}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">入点（秒）</span>
                <input
                  type="number"
                  aria-label="入点秒数"
                  min={0}
                  step={0.5}
                  value={selectedClip.startSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      startSec: Number(event.target.value),
                    })
                  }
                  className="h-7 w-16 rounded border border-border bg-background px-1.5 text-xs tabular-nums"
                />
                <input
                  type="range"
                  aria-label="片段入点"
                  min={0}
                  max={Math.max(0, selectedClip.endSec - MIN_CLIP_DURATION)}
                  step={0.5}
                  value={selectedClip.startSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      startSec: Number(event.target.value),
                    })
                  }
                  className="w-20"
                />
              </label>

              <label className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">出点（秒）</span>
                <input
                  type="number"
                  aria-label="出点秒数"
                  min={selectedClip.startSec + MIN_CLIP_DURATION}
                  step={0.5}
                  value={selectedClip.endSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      endSec: Number(event.target.value),
                    })
                  }
                  className="h-7 w-16 rounded border border-border bg-background px-1.5 text-xs tabular-nums"
                />
                <input
                  type="range"
                  aria-label="片段出点"
                  min={selectedClip.startSec + MIN_CLIP_DURATION}
                  max={sliderMaxEnd}
                  step={0.5}
                  value={selectedClip.endSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      endSec: Number(event.target.value),
                    })
                  }
                  className="w-20"
                />
              </label>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="左移片段"
                onClick={() => moveClip(selectedClip.id, -1)}
                className="inline-flex items-center gap-0.5 rounded border border-border bg-background px-2 py-1 hover:bg-accent"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>左移</span>
              </button>
              <button
                type="button"
                aria-label="右移片段"
                onClick={() => moveClip(selectedClip.id, 1)}
                className="inline-flex items-center gap-0.5 rounded border border-border bg-background px-2 py-1 hover:bg-accent"
              >
                <ArrowRight className="h-3 w-3" />
                <span>右移</span>
              </button>
              <button
                type="button"
                onClick={() => removeClip(selectedClip.id)}
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="h-3 w-3" />
                <span>移除片段</span>
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-stretch gap-2">
            <div className="flex w-20 shrink-0 items-center justify-center rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground">
              视频轨 V1
            </div>
            <div
              data-testid="timeline-track-video"
              className="flex min-h-[44px] flex-1 items-center gap-1.5 overflow-x-auto rounded-md border border-border bg-background p-1.5"
            >
              {videoClips.length === 0 ? (
                <span className="px-2 text-xs text-muted-foreground">
                  暂无视频片段
                </span>
              ) : (
                videoClips.map((clip) => {
                  const selected = selectedClipId === clip.id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => selectClipForPreview(clip)}
                      className={
                        selected
                          ? "flex shrink-0 flex-col items-start rounded border border-primary bg-primary/15 px-2.5 py-1 text-left text-xs"
                          : "flex shrink-0 flex-col items-start rounded border border-border bg-card px-2.5 py-1 text-left text-xs hover:border-primary/50"
                      }
                    >
                      <span className="max-w-[140px] truncate font-medium">
                        {clip.title}
                      </span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {clip.startSec}s - {clip.endSec}s
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="flex items-stretch gap-2">
            <div className="flex w-20 shrink-0 items-center justify-center rounded-md border border-border bg-card text-[11px] font-medium text-muted-foreground">
              音频轨 A1
            </div>
            <div
              data-testid="timeline-track-audio"
              className="flex min-h-[44px] flex-1 items-center gap-1.5 overflow-x-auto rounded-md border border-border bg-background p-1.5"
            >
              {audioClips.length === 0 ? (
                <span className="px-2 text-xs text-muted-foreground">
                  暂无音频片段
                </span>
              ) : (
                audioClips.map((clip) => {
                  const selected = selectedClipId === clip.id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => selectClipForPreview(clip)}
                      className={
                        selected
                          ? "flex shrink-0 flex-col items-start rounded border border-primary bg-primary/15 px-2.5 py-1 text-left text-xs"
                          : "flex shrink-0 flex-col items-start rounded border border-border bg-card px-2.5 py-1 text-left text-xs hover:border-primary/50"
                      }
                    >
                      <span className="max-w-[140px] truncate font-medium">
                        {clip.title}
                      </span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {clip.startSec}s - {clip.endSec}s
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
