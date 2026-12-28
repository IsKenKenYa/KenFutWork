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
  Clapperboard,
  Crosshair,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Pause,
  Play,
  Plus,
  Trash2,
  Type,
  Volume2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  Badge,
  Button,
  Input,
  SegmentedControl,
  type SegmentedControlOption,
  Slider,
  Surface,
} from "@/components/ui";

export type MediaProcessStatus =
  | "checking"
  | "available"
  | "missing"
  | "failed";

export interface CanvasTimelineEditorProps {
  store: CanvasStoreApi;
  adapter: KenFutCanvasHostAdapter;
  mediaProcessStatus: MediaProcessStatus;
  onLocateNode: (nodeId: string) => void;
  /** 隐藏态跳过节点订阅与媒体列表遍历，避免拖慢画布主视图编辑。 */
  isActive?: boolean;
}

type AspectRatio = "16:9" | "9:16" | "1:1";
type TrackKind = "video" | "audio";
export type SubtitlePosition = "bottom" | "center" | "top";

export interface SubtitleClip {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  position: SubtitlePosition;
}

interface MediaLibraryAsset {
  nodeId: string;
  nodeType: string;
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
  "motion",
]);

const ASPECT_OPTIONS: Array<{ id: AspectRatio; className: string }> = [
  { id: "16:9", className: "aspect-video max-h-[260px]" },
  { id: "9:16", className: "aspect-[9/16] max-h-[260px]" },
  { id: "1:1", className: "aspect-square max-h-[260px]" },
];

const ASPECT_CONTROL_OPTIONS: Array<SegmentedControlOption<AspectRatio>> =
  ASPECT_OPTIONS.map((option) => ({
    value: option.id,
    label: option.id,
  }));

const SUBTITLE_POSITION_OPTIONS: Array<
  SegmentedControlOption<SubtitlePosition>
> = [
  { value: "bottom", label: "底部" },
  { value: "center", label: "居中" },
  { value: "top", label: "顶部" },
];

const SUBTITLE_POSITION_CLASS: Record<SubtitlePosition, string> = {
  bottom: "bottom-3 left-1/2 -translate-x-1/2",
  center: "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
  top: "top-3 left-1/2 -translate-x-1/2",
};

const MIN_CLIP_DURATION = 0.5;
const MAX_IMAGE_CLIP_DURATION = 60;
const MAX_CLIP_END_SEC = 300;
const DEFAULT_SUBTITLE_DURATION = 3;
const EMPTY_NODES: CanvasNode[] = [];

function formatSeconds(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const remain = safe - mins * 60;
  return `${mins}:${remain.toFixed(1).padStart(4, "0")}`;
}

function formatSrtTimestamp(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

/** 将字幕轨片段格式化为标准 SubRip（SRT）文本。 */
export function formatTimelineSrt(subtitles: readonly SubtitleClip[]): string {
  const ordered = subtitles
    .filter((item) => item.text.trim().length > 0)
    .slice()
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  if (ordered.length === 0) return "";
  return `${ordered
    .map((item, index) => {
      const start = Math.max(0, item.startSec);
      const end = Math.max(start + 0.1, item.endSec);
      return `${index + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${item.text.trim()}`;
    })
    .join("\n\n")}\n`;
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
  } else if (node.type === "motion") {
    if (videoUrl) {
      sourceUrl = videoUrl;
      mediaKind = "video";
    } else if (imageUrl ?? directUrl) {
      sourceUrl = imageUrl ?? directUrl;
      mediaKind = "image";
    }
  }

  if (!mediaKind || !sourceUrl) return null;

  const params = node.data.params ?? {};
  const rawStart =
    typeof params.startSec === "number" &&
    Number.isFinite(params.startSec) &&
    params.startSec >= 0
      ? params.startSec
      : 0;
  const motionDuration =
    node.type === "motion" &&
    typeof params.durationSec === "number" &&
    Number.isFinite(params.durationSec) &&
    params.durationSec > 0
      ? Math.min(MAX_IMAGE_CLIP_DURATION, params.durationSec)
      : undefined;
  const fallbackDuration = motionDuration ?? (mediaKind === "image" ? 3 : 5);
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
    nodeType: node.type,
    title,
    mediaKind,
    track: mediaKind === "audio" ? "audio" : "video",
    sourceUrl,
    defaultStartSec: rawStart,
    defaultEndSec: rawEnd,
  };
}

function createId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 6)
      : Math.random().toString(36).slice(2, 8);
  return `${prefix}-${suffix}`;
}

function createClipId(nodeId: string): string {
  return createId(`clip-${nodeId}`);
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
    mediaProcessStatus,
    onLocateNode,
    isActive = true,
  } = props;
  const nodes = useStore(store, (state) =>
    isActive ? state.document.nodes : EMPTY_NODES,
  );

  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("16:9");
  const [clips, setClips] = useState<TimelineClip[]>([]);
  const [subtitles, setSubtitles] = useState<SubtitleClip[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string | null>(
    null,
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedNodeId, setExportedNodeId] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playheadSecRef = useRef<number>(0);
  playheadSecRef.current = playheadSec;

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
  const selectedSubtitle = useMemo(
    () => subtitles.find((item) => item.id === selectedSubtitleId) ?? null,
    [subtitles, selectedSubtitleId],
  );
  const previewClip = selectedClip ?? videoClips[0] ?? audioClips[0] ?? null;
  const previewClipId = previewClip?.id ?? null;
  const previewMediaKind = previewClip?.mediaKind ?? null;
  const previewStartSec = previewClip?.startSec ?? 0;
  const previewEndSec = previewClip?.endSec ?? 0;
  const previewDuration = previewClip ? clipDuration(previewClip) : 0;

  const activeClipTimelineOffset = useMemo(() => {
    if (!previewClip || previewClip.track !== "video") return 0;
    let offset = 0;
    for (const clip of videoClips) {
      if (clip.id === previewClip.id) break;
      offset += clipDuration(clip);
    }
    return offset;
  }, [previewClip, videoClips]);

  // playheadSec 已为当前片段内部偏移秒数，累加前置 V1 片段时长后与 SRT 时间轴一致。
  const timelineCursorSec = activeClipTimelineOffset + Math.max(0, playheadSec);

  const activeSubtitles = useMemo(
    () =>
      subtitles.filter(
        (item) =>
          item.text.trim().length > 0 &&
          timelineCursorSec >= item.startSec &&
          timelineCursorSec <= item.endSec,
      ),
    [subtitles, timelineCursorSec],
  );
  const hasShotAssets = useMemo(
    () =>
      libraryAssets.some(
        (asset) => asset.mediaKind === "video" || asset.mediaKind === "image",
      ),
    [libraryAssets],
  );
  const canTrimAndConcat =
    mediaProcessStatus === "available" &&
    typeof adapter.mediaProcess?.trimAndConcat === "function";
  const canExport = canTrimAndConcat && videoClips.length > 0 && !exporting;
  const canExportSrt = subtitles.some((item) => item.text.trim().length > 0);

  useEffect(() => {
    const mediaEl =
      previewMediaKind === "video"
        ? videoRef.current
        : previewMediaKind === "audio"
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
  }, [isPlaying, previewMediaKind, previewStartSec, previewEndSec]);

  useEffect(() => {
    if (!isPlaying || previewMediaKind !== "image" || !previewClipId) return;
    const duration = Math.max(
      MIN_CLIP_DURATION,
      previewEndSec - previewStartSec,
    );
    const baseOffset =
      playheadSecRef.current >= duration
        ? 0
        : Math.max(0, playheadSecRef.current);
    const startTime = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const next = baseOffset + (now - startTime) / 1000;
      if (next >= duration) {
        setPlayheadSec(duration);
        setIsPlaying(false);
        return;
      }
      setPlayheadSec(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    isPlaying,
    previewMediaKind,
    previewClipId,
    previewStartSec,
    previewEndSec,
  ]);

  const handleTogglePlay = () => {
    if (!previewClip) return;
    const nextPlaying = !isPlaying;
    if (nextPlaying) {
      if (previewClip.mediaKind === "image") {
        if (playheadSec >= clipDuration(previewClip)) {
          setPlayheadSec(0);
        }
      } else {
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
    setSelectedSubtitleId(null);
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
    setSelectedSubtitleId(null);
    setSelectedClipId(nextClip.id);
    setPlayheadSec(0);
    setExportError(null);
  };

  const handleImportAllShots = () => {
    const shotAssets = libraryAssets.filter(
      (asset) => asset.mediaKind === "video" || asset.mediaKind === "image",
    );
    if (shotAssets.length === 0) return;
    const existingVideoNodes = new Set(
      clips.filter((c) => c.track === "video").map((c) => c.nodeId),
    );
    const added = shotAssets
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
      setSelectedSubtitleId(null);
      setSelectedClipId(added[0]?.id ?? null);
    }
    setExportError(null);
  };

  const handleAddSubtitle = () => {
    const lastEnd = subtitles.reduce(
      (max, item) => Math.max(max, item.endSec),
      0,
    );
    const nextStart = Number(lastEnd.toFixed(1));
    const nextSub: SubtitleClip = {
      id: createId("sub"),
      text: "字幕文案",
      startSec: nextStart,
      endSec: Number((nextStart + DEFAULT_SUBTITLE_DURATION).toFixed(1)),
      position: "bottom",
    };
    setSubtitles((prev) => [...prev, nextSub]);
    setSelectedClipId(null);
    setSelectedSubtitleId(nextSub.id);
  };

  const selectSubtitle = (item: SubtitleClip) => {
    setSelectedClipId(null);
    setSelectedSubtitleId(item.id);
  };

  const updateSubtitle = (
    subtitleId: string,
    patch: Partial<Omit<SubtitleClip, "id">>,
  ) => {
    setSubtitles((prev) =>
      prev.map((item) => {
        if (item.id !== subtitleId) return item;
        const nextStart =
          patch.startSec !== undefined && Number.isFinite(patch.startSec)
            ? Math.max(0, patch.startSec)
            : item.startSec;
        const rawEnd =
          patch.endSec !== undefined && Number.isFinite(patch.endSec)
            ? patch.endSec
            : item.endSec;
        const nextEnd = Math.max(nextStart + MIN_CLIP_DURATION, rawEnd);
        return {
          ...item,
          text: patch.text ?? item.text,
          position: patch.position ?? item.position,
          startSec: Number(nextStart.toFixed(1)),
          endSec: Number(nextEnd.toFixed(1)),
        };
      }),
    );
  };

  const removeSubtitle = (subtitleId: string) => {
    setSubtitles((prev) => prev.filter((item) => item.id !== subtitleId));
    if (selectedSubtitleId === subtitleId) {
      setSelectedSubtitleId(null);
    }
  };

  const handleExportSrt = () => {
    const content = formatTimelineSrt(subtitles);
    if (!content) return;
    if (
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      return;
    }
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `timeline-${Date.now().toString(36)}.srt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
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
        const maxEnd =
          clip.mediaKind === "image"
            ? nextStart + MAX_IMAGE_CLIP_DURATION
            : Number.POSITIVE_INFINITY;
        const nextEnd = Math.min(maxEnd, Math.max(minEnd, rawEnd));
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
    setExporting(true);
    setExportError(null);
    setExportedNodeId(null);
    try {
      const outputFileName = `timeline-${Date.now().toString(36)}.mp4`;
      const asset = await trimAndConcat({
        clips: videoClips.map((clip) => ({
          sourceUrl: clip.sourceUrl,
          kind: clip.mediaKind === "image" ? "image" : "video",
          startSec: clip.startSec,
          endSec: clip.endSec,
          ...(clip.mediaKind === "image"
            ? {
                durationSec: Number(
                  Math.min(MAX_IMAGE_CLIP_DURATION, clipDuration(clip)).toFixed(
                    1,
                  ),
                ),
              }
            : {}),
        })),
        ...(audioClips.length > 0
          ? {
              audioClips: audioClips.map((clip) => ({
                sourceUrl: clip.sourceUrl,
                startSec: clip.startSec,
                endSec: clip.endSec,
              })),
            }
          : {}),
        aspectRatio,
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
    ? selectedClip.mediaKind === "image"
      ? selectedClip.startSec + MAX_IMAGE_CLIP_DURATION
      : Math.max(MAX_CLIP_END_SEC, selectedClip.endSec + 10)
    : MAX_CLIP_END_SEC;

  return (
    <div
      data-testid="canvas-timeline-editor"
      data-workspace-canvas-surface="true"
      className="flex h-full w-full flex-col overflow-hidden bg-background pt-[var(--kfc-floating-bar-top,56px)] text-foreground"
    >
      <Surface
        variant="default"
        padding="none"
        className="flex flex-wrap items-center justify-between gap-2 rounded-none border-x-0 border-t-0 border-b border-border/60 bg-background/55 px-4 py-2.5 backdrop-blur-sm"
      >
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">多轨剪辑</span>
          <Badge variant="secondary" size="sm">
            视频 {videoClips.length} · 音频 {audioClips.length} · 字幕{" "}
            {subtitles.length}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<AspectRatio>
            ariaLabel="画面比例"
            size="sm"
            value={aspectRatio}
            onValueChange={setAspectRatio}
            options={ASPECT_CONTROL_OPTIONS}
          />

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canExportSrt}
            onClick={handleExportSrt}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>导出 SRT</span>
          </Button>

          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={!canExport}
            onClick={() => void handleExport()}
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exporting ? "导出中..." : "导出成片"}</span>
          </Button>
        </div>
      </Surface>

      {!canTrimAndConcat && (
        <p
          role="note"
          className="border-b border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
        >
          {mediaProcessStatus === "failed"
            ? "导出工具检测失败 · 重新打开剪辑再试"
            : mediaProcessStatus === "checking"
              ? "正在检测导出工具"
              : "请检查 FFmpeg 和 FFprobe"}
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
        <Surface
          asChild
          variant="default"
          padding="none"
          className="flex items-center justify-between gap-2 rounded-none border-x-0 border-t-0 border-b border-success/30 bg-success/10 px-4 py-1.5 text-xs text-success"
        >
          <div role="status">
            <span>已导出到画布</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onLocateNode(exportedNodeId)}
            >
              <Crosshair className="h-3 w-3" />
              <span>查看导出节点</span>
            </Button>
          </div>
        </Surface>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-4 md:grid-cols-[1fr_280px]">
        <Surface
          variant="default"
          padding="md"
          className="flex min-h-0 flex-col gap-2"
        >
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
                {activeSubtitles.map((item) => (
                  <div
                    key={item.id}
                    data-testid="timeline-subtitle-overlay"
                    data-position={item.position}
                    className={`pointer-events-none absolute max-w-[90%] rounded bg-black/70 px-2.5 py-1 text-center text-xs text-white ${SUBTITLE_POSITION_CLASS[item.position]}`}
                  >
                    {item.text}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">添加素材以预览</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="outline"
              disabled={!previewClip}
              aria-label={isPlaying ? "暂停" : "播放"}
              onClick={handleTogglePlay}
            >
              {isPlaying ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
            </Button>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {formatSeconds(playheadSec)} / {formatSeconds(previewDuration)}
            </span>
            <Slider
              aria-label="播放进度"
              size="sm"
              min={0}
              max={previewDuration > 0 ? previewDuration : 1}
              step={0.1}
              value={Math.min(Math.max(0, playheadSec), previewDuration || 1)}
              disabled={previewDuration <= 0}
              onValueChange={handleSeek}
              className="min-w-0 flex-1"
            />
          </div>
        </Surface>

        <Surface
          asChild
          variant="default"
          padding="md"
          className="flex min-h-0 flex-col gap-2"
        >
          <aside aria-label="画布媒体素材库">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">素材库</span>
              <Badge variant="secondary" size="sm">
                {libraryAssets.length} 项
              </Badge>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!hasShotAssets}
              onClick={handleImportAllShots}
              className="w-full"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>导入全部镜头</span>
            </Button>

            <div className="flex-1 space-y-1.5 overflow-y-auto">
              {libraryAssets.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  暂无媒体节点
                </p>
              ) : (
                libraryAssets.map((asset) => {
                  const isImage = asset.mediaKind === "image";
                  const isMotion = asset.nodeType === "motion";
                  return (
                    <Surface
                      key={asset.nodeId}
                      variant="muted"
                      padding="sm"
                      className="flex items-center justify-between gap-2 rounded-lg"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="shrink-0 text-muted-foreground">
                          {isMotion ? (
                            <Clapperboard className="h-3.5 w-3.5" />
                          ) : asset.mediaKind === "video" ? (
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
                              ? "V1 图片段"
                              : asset.track === "video"
                                ? "V1 视频轨"
                                : "A1 音频轨"}
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => addAssetToTrack(asset)}
                        aria-label={`将 ${asset.title} 加入轨道`}
                        className="text-[11px]"
                      >
                        加入轨道
                      </Button>
                    </Surface>
                  );
                })
              )}
            </div>
          </aside>
        </Surface>
      </div>

      <Surface
        variant="muted"
        padding="none"
        className="flex flex-col gap-2 rounded-none border-x-0 border-t border-b-0 px-4 py-3"
      >
        {selectedClip && (
          <Surface
            data-testid="selected-clip-controls"
            variant="elevated"
            padding="sm"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg text-xs"
          >
            <div className="flex items-center gap-2">
              <Badge variant="default" size="sm">
                {selectedClip.track === "video" ? "V1" : "A1"}
              </Badge>
              <span className="max-w-[160px] truncate font-medium">
                {selectedClip.title}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">入点（秒）</span>
                <Input
                  type="number"
                  size="sm"
                  aria-label="入点秒数"
                  min={0}
                  step={0.5}
                  value={selectedClip.startSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      startSec: Number(event.target.value),
                    })
                  }
                  className="w-16 px-1.5 tabular-nums"
                />
                <Slider
                  aria-label="片段入点"
                  size="sm"
                  min={0}
                  max={Math.max(0, selectedClip.endSec - MIN_CLIP_DURATION)}
                  step={0.5}
                  value={selectedClip.startSec}
                  onValueChange={(next) =>
                    updateClipRange(selectedClip.id, {
                      startSec: next,
                    })
                  }
                  className="w-20"
                />
              </div>

              <div className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">出点（秒）</span>
                <Input
                  type="number"
                  size="sm"
                  aria-label="出点秒数"
                  min={selectedClip.startSec + MIN_CLIP_DURATION}
                  max={
                    selectedClip.mediaKind === "image"
                      ? selectedClip.startSec + MAX_IMAGE_CLIP_DURATION
                      : undefined
                  }
                  step={0.5}
                  value={selectedClip.endSec}
                  onChange={(event) =>
                    updateClipRange(selectedClip.id, {
                      endSec: Number(event.target.value),
                    })
                  }
                  className="w-16 px-1.5 tabular-nums"
                />
                <Slider
                  aria-label="片段出点"
                  size="sm"
                  min={selectedClip.startSec + MIN_CLIP_DURATION}
                  max={sliderMaxEnd}
                  step={0.5}
                  value={selectedClip.endSec}
                  onValueChange={(next) =>
                    updateClipRange(selectedClip.id, {
                      endSec: next,
                    })
                  }
                  className="w-20"
                />
              </div>
            </div>

            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label="左移片段"
                onClick={() => moveClip(selectedClip.id, -1)}
              >
                <ArrowLeft className="h-3 w-3" />
                <span>左移</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label="右移片段"
                onClick={() => moveClip(selectedClip.id, 1)}
              >
                <ArrowRight className="h-3 w-3" />
                <span>右移</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => removeClip(selectedClip.id)}
              >
                <Trash2 className="h-3 w-3" />
                <span>移除片段</span>
              </Button>
            </div>
          </Surface>
        )}

        {selectedSubtitle && (
          <Surface
            data-testid="selected-subtitle-controls"
            variant="elevated"
            padding="sm"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg text-xs"
          >
            <div className="flex items-center gap-2">
              <Badge variant="default" size="sm">
                T1
              </Badge>
              <Input
                type="text"
                size="sm"
                aria-label="字幕文本"
                value={selectedSubtitle.text}
                onChange={(event) =>
                  updateSubtitle(selectedSubtitle.id, {
                    text: event.target.value,
                  })
                }
                placeholder="输入字幕"
                className="w-44"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor="subtitle-start-sec"
                className="inline-flex items-center gap-1.5"
              >
                <span className="text-muted-foreground">开始（秒）</span>
                <Input
                  id="subtitle-start-sec"
                  type="number"
                  size="sm"
                  aria-label="字幕开始秒数"
                  min={0}
                  step={0.5}
                  value={selectedSubtitle.startSec}
                  onChange={(event) =>
                    updateSubtitle(selectedSubtitle.id, {
                      startSec: Number(event.target.value),
                    })
                  }
                  className="w-16 px-1.5 tabular-nums"
                />
              </label>

              <label
                htmlFor="subtitle-end-sec"
                className="inline-flex items-center gap-1.5"
              >
                <span className="text-muted-foreground">结束（秒）</span>
                <Input
                  id="subtitle-end-sec"
                  type="number"
                  size="sm"
                  aria-label="字幕结束秒数"
                  min={selectedSubtitle.startSec + MIN_CLIP_DURATION}
                  step={0.5}
                  value={selectedSubtitle.endSec}
                  onChange={(event) =>
                    updateSubtitle(selectedSubtitle.id, {
                      endSec: Number(event.target.value),
                    })
                  }
                  className="w-16 px-1.5 tabular-nums"
                />
              </label>

              <SegmentedControl<SubtitlePosition>
                ariaLabel="字幕位置"
                size="sm"
                value={selectedSubtitle.position}
                onValueChange={(position) =>
                  updateSubtitle(selectedSubtitle.id, { position })
                }
                options={SUBTITLE_POSITION_OPTIONS}
              />
            </div>

            <Button
              type="button"
              size="xs"
              variant="destructive"
              onClick={() => removeSubtitle(selectedSubtitle.id)}
            >
              <Trash2 className="h-3 w-3" />
              <span>删除字幕</span>
            </Button>
          </Surface>
        )}

        <div className="space-y-2">
          <div className="flex items-stretch gap-2">
            <Surface
              variant="default"
              padding="none"
              className="flex w-20 shrink-0 items-center justify-center rounded-lg text-[11px] font-medium text-muted-foreground"
            >
              视频轨 V1
            </Surface>
            <Surface
              data-testid="timeline-track-video"
              variant="default"
              padding="none"
              className="flex min-h-[44px] flex-1 items-center gap-1.5 overflow-x-auto rounded-lg bg-background p-1.5"
            >
              {videoClips.length === 0 ? (
                <span className="px-2 text-xs text-muted-foreground">
                  暂无视频片段
                </span>
              ) : (
                videoClips.map((clip) => {
                  const selected = selectedClipId === clip.id;
                  return (
                    <Button
                      key={clip.id}
                      type="button"
                      size="sm"
                      variant={selected ? "secondary" : "outline"}
                      onClick={() => selectClipForPreview(clip)}
                      className={
                        selected
                          ? "h-auto shrink-0 flex-col items-start gap-0 rounded-lg border-primary bg-primary/15 px-2.5 py-1 text-left text-xs text-foreground"
                          : "h-auto shrink-0 flex-col items-start gap-0 rounded-lg px-2.5 py-1 text-left text-xs hover:border-primary/50"
                      }
                    >
                      <span className="max-w-[140px] truncate font-medium">
                        {clip.title}
                      </span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {clip.startSec}s - {clip.endSec}s
                      </span>
                    </Button>
                  );
                })
              )}
            </Surface>
          </div>

          <div className="flex items-stretch gap-2">
            <Surface
              variant="default"
              padding="none"
              className="flex w-20 shrink-0 items-center justify-center rounded-lg text-[11px] font-medium text-muted-foreground"
            >
              音频轨 A1
            </Surface>
            <Surface
              data-testid="timeline-track-audio"
              variant="default"
              padding="none"
              className="flex min-h-[44px] flex-1 items-center gap-1.5 overflow-x-auto rounded-lg bg-background p-1.5"
            >
              {audioClips.length === 0 ? (
                <span className="px-2 text-xs text-muted-foreground">
                  暂无音频片段
                </span>
              ) : (
                audioClips.map((clip) => {
                  const selected = selectedClipId === clip.id;
                  return (
                    <Button
                      key={clip.id}
                      type="button"
                      size="sm"
                      variant={selected ? "secondary" : "outline"}
                      onClick={() => selectClipForPreview(clip)}
                      className={
                        selected
                          ? "h-auto shrink-0 flex-col items-start gap-0 rounded-lg border-primary bg-primary/15 px-2.5 py-1 text-left text-xs text-foreground"
                          : "h-auto shrink-0 flex-col items-start gap-0 rounded-lg px-2.5 py-1 text-left text-xs hover:border-primary/50"
                      }
                    >
                      <span className="max-w-[140px] truncate font-medium">
                        {clip.title}
                      </span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {clip.startSec}s - {clip.endSec}s
                      </span>
                    </Button>
                  );
                })
              )}
            </Surface>
          </div>

          <div className="flex items-stretch gap-2">
            <Surface
              variant="default"
              padding="none"
              className="flex w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium text-muted-foreground"
            >
              <span className="inline-flex items-center gap-1">
                <Type className="h-3 w-3" />
                <span>字幕轨 T1</span>
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handleAddSubtitle}
                className="h-5 px-1.5 text-[10px]"
              >
                新增字幕
              </Button>
            </Surface>
            <Surface
              data-testid="timeline-track-subtitle"
              variant="default"
              padding="none"
              className="flex min-h-[44px] flex-1 items-center gap-1.5 overflow-x-auto rounded-lg bg-background p-1.5"
            >
              {subtitles.length === 0 ? (
                <span className="px-2 text-xs text-muted-foreground">
                  暂无字幕片段
                </span>
              ) : (
                subtitles.map((item) => {
                  const selected = selectedSubtitleId === item.id;
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      size="sm"
                      variant={selected ? "secondary" : "outline"}
                      onClick={() => selectSubtitle(item)}
                      className={
                        selected
                          ? "h-auto shrink-0 flex-col items-start gap-0 rounded-lg border-primary bg-primary/15 px-2.5 py-1 text-left text-xs text-foreground"
                          : "h-auto shrink-0 flex-col items-start gap-0 rounded-lg px-2.5 py-1 text-left text-xs hover:border-primary/50"
                      }
                    >
                      <span className="max-w-[140px] truncate font-medium">
                        {item.text.trim() || "空白字幕"}
                      </span>
                      <span className="text-[10px] tabular-nums text-muted-foreground">
                        {item.startSec}s - {item.endSec}s
                      </span>
                    </Button>
                  );
                })
              )}
            </Surface>
          </div>
        </div>
      </Surface>
    </div>
  );
}
