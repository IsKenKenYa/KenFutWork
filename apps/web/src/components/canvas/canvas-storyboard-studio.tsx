"use client";

import {
  type CanvasCommand,
  type CanvasDocument,
  type CanvasNode,
  type CanvasStoreApi,
  type CanvasStyleLock,
  findOpenPosition,
  type KenFutCanvasHostAdapter,
  type NodeOutputItem,
} from "@kenfut/canvas";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Surface,
  Textarea,
} from "@/components/ui";
import {
  ASSET_CATEGORY_LABELS,
  type CanvasAssetCategory,
} from "./canvas-asset-library";

export type StoryboardShotSize = "特写" | "近景" | "中景" | "全景" | "航拍";
export type StoryboardCameraMove = "固定" | "推镜" | "拉镜" | "摇镜" | "跟拍";

export interface StoryboardShotDraft {
  id: string;
  shotSize: StoryboardShotSize;
  cameraMove: StoryboardCameraMove;
  durationSec: number;
  prompt: string;
  dialogue: string;
  referenceNodeIds: string[];
}

export interface BuildStoryboardGraphOptions {
  document: CanvasDocument;
  shots: readonly StoryboardShotDraft[];
  includeVideoNodes?: boolean | undefined;
  idPrefix?: string | undefined;
  styleLock?: CanvasStyleLock | undefined;
}

export interface BuildStoryboardGraphResult {
  groupId: string;
  commands: CanvasCommand[];
  shotCount: number;
}

export interface CanvasStoryboardStudioProps {
  store: CanvasStoreApi;
  adapter: KenFutCanvasHostAdapter;
  open: boolean;
  onClose: () => void;
  onApplied: (groupId: string) => void;
}

interface StoryboardReferenceAsset {
  nodeId: string;
  label: string;
  category: CanvasAssetCategory;
  thumbnailUrl?: string;
}

const SHOT_SIZE_OPTIONS: readonly StoryboardShotSize[] = [
  "特写",
  "近景",
  "中景",
  "全景",
  "航拍",
];

const CAMERA_MOVE_OPTIONS: readonly StoryboardCameraMove[] = [
  "固定",
  "推镜",
  "拉镜",
  "摇镜",
  "跟拍",
];

const DEFAULT_DURATION_SEC = 5;
const MIN_DURATION_SEC = 2;
const MAX_DURATION_SEC = 15;

const IMAGE_GEN_SIZE = { width: 290, height: 240 };
const VIDEO_GEN_SIZE = { width: 290, height: 240 };
const GROUP_PADDING = 36;
const GROUP_HEADER_HEIGHT = 44;
const COL_GAP = 80;
const ROW_GAP = 56;
const GROUP_OPEN_GAP = 60;

// copy-guard-ignore: 仅用于调用 AI 模型的系统提示词，不展示在界面
const AI_SCRIPT_BREAKDOWN_SYSTEM_PROMPT =
  "你是分镜导演助手。把用户提供的故事或剧本拆解为 JSON 数组，每项仅包含 shotSize（特写|近景|中景|全景|航拍）、cameraMove（固定|推镜|拉镜|摇镜|跟拍）、durationSec（2到15的整数）、prompt（中文画面描述）、dialogue（可选对白字符串）。只输出 JSON 数组。";

function isAssetCategory(value: unknown): value is CanvasAssetCategory {
  return (
    value === "role" ||
    value === "scene" ||
    value === "item" ||
    value === "style" ||
    value === "media"
  );
}

function isShotSize(value: unknown): value is StoryboardShotSize {
  return (
    typeof value === "string" &&
    (SHOT_SIZE_OPTIONS as readonly string[]).includes(value)
  );
}

function isCameraMove(value: unknown): value is StoryboardCameraMove {
  return (
    typeof value === "string" &&
    (CAMERA_MOVE_OPTIONS as readonly string[]).includes(value)
  );
}

function clampDurationSec(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_DURATION_SEC;
  return Math.min(
    MAX_DURATION_SEC,
    Math.max(MIN_DURATION_SEC, Math.round(numeric)),
  );
}

function createStoryboardId(prefix: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}-${suffix}`;
}

function hasShotPrompt(shot: StoryboardShotDraft): boolean {
  return shot.prompt.trim().length > 0;
}

function createDefaultShotDraft(index: number): StoryboardShotDraft {
  return {
    id: createStoryboardId(`shot-${index + 1}`),
    shotSize: index % 2 === 0 ? "中景" : "近景",
    cameraMove: index % 2 === 0 ? "固定" : "推镜",
    durationSec: DEFAULT_DURATION_SEC,
    prompt: "",
    dialogue: "",
    referenceNodeIds: [],
  };
}

function extractImageOutputUrl(node: CanvasNode): string | undefined {
  const outputs = node.data.outputs ?? {};
  const imageOut: NodeOutputItem | undefined = outputs.image;
  if (imageOut?.url?.trim()) return imageOut.url.trim();
  if (outputs.frame?.url?.trim()) return outputs.frame.url.trim();
  for (const item of Object.values(outputs)) {
    if (item?.kind === "image" && item.url?.trim()) {
      return item.url.trim();
    }
  }
  if (
    (node.type === "image" || node.type === "image-gen") &&
    typeof node.data.url === "string" &&
    node.data.url.trim().length > 0
  ) {
    return node.data.url.trim();
  }
  return undefined;
}

/**
 * 统一解析可用于图像参考连线的输出端口：
 * 仅允许 image / image-gen（"image"）及已产出有效 frame.url 的 video 节点（"frame"）。
 */
export function resolveImageRefPort(
  node: CanvasNode,
): "image" | "frame" | null {
  if (node.hidden) return null;
  if (node.type === "image" || node.type === "image-gen") return "image";
  if (node.type === "video") {
    return node.data.outputs?.frame?.url?.trim() ? "frame" : null;
  }
  return null;
}

function collectReferenceAssets(
  nodes: readonly CanvasNode[],
): StoryboardReferenceAsset[] {
  const result: StoryboardReferenceAsset[] = [];
  for (const node of nodes) {
    if (!resolveImageRefPort(node)) continue;
    const params = (node.data.params ?? {}) as Record<string, unknown>;
    const category: CanvasAssetCategory = isAssetCategory(params.assetCategory)
      ? params.assetCategory
      : "media";
    const label =
      typeof node.data.label === "string" && node.data.label.trim().length > 0
        ? node.data.label.trim()
        : node.id;
    const thumbnailUrl = extractImageOutputUrl(node);
    result.push({
      nodeId: node.id,
      label,
      category,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
    });
  }
  return result;
}

function parseStoryboardScriptResponse(rawText: string): StoryboardShotDraft[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const hasJsonFence = Boolean(fenced && /```json\b/i.test(trimmed));
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const looksLikeJson =
    hasJsonFence || candidate.startsWith("[") || candidate.startsWith("{");

  if (looksLikeJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const shots: StoryboardShotDraft[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const prompt =
        typeof record.prompt === "string" ? record.prompt.trim() : "";
      if (!prompt) continue;
      shots.push({
        id: createStoryboardId(`shot-${shots.length + 1}`),
        shotSize: isShotSize(record.shotSize) ? record.shotSize : "中景",
        cameraMove: isCameraMove(record.cameraMove)
          ? record.cameraMove
          : "固定",
        durationSec: clampDurationSec(record.durationSec),
        prompt,
        dialogue:
          typeof record.dialogue === "string" ? record.dialogue.trim() : "",
        referenceNodeIds: [],
      });
    }
    return shots;
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const shots: StoryboardShotDraft[] = [];
  for (const line of lines) {
    const cleaned = line
      .replace(/^(?:镜头\s*\d+|shot\s*\d+|\d+)[.:、：)\s-]+/i, "")
      .replace(/^[-*•]\s+/, "")
      .trim();
    if (!cleaned) continue;
    shots.push({
      id: createStoryboardId(`shot-${shots.length + 1}`),
      shotSize: "中景",
      cameraMove: "固定",
      durationSec: DEFAULT_DURATION_SEC,
      prompt: cleaned,
      dialogue: "",
      referenceNodeIds: [],
    });
  }
  return shots;
}

/**
 * 纯函数：根据分镜草稿列表原子构造分镜工作流的 CanvasCommand[]。
 * 过滤空描述镜头；首个命令为父 group 节点，满足 React Flow v12 父节点前置要求。
 */
export function buildStoryboardGraphCommands(
  options: BuildStoryboardGraphOptions,
): BuildStoryboardGraphResult {
  const {
    document,
    shots,
    includeVideoNodes = true,
    idPrefix,
    styleLock,
  } = options;
  const effectiveStylePrompt = styleLock?.stylePrompt.trim() ?? "";
  const effectiveNegativePrompt = styleLock?.negativePrompt?.trim() ?? "";
  const effectiveAspectRatio = styleLock?.aspectRatio;
  const effectiveStyleRefNodeId = styleLock?.referenceNodeId?.trim() ?? "";
  const validShots = shots.filter(hasShotPrompt);
  if (validShots.length === 0) {
    return { groupId: "", commands: [], shotCount: 0 };
  }

  const prefix = idPrefix?.trim() || createStoryboardId("storyboard");
  const groupId = `${prefix}-group`;
  const nodeById = new Map(document.nodes.map((node) => [node.id, node]));

  const groupWidth = includeVideoNodes
    ? GROUP_PADDING * 2 + IMAGE_GEN_SIZE.width + COL_GAP + VIDEO_GEN_SIZE.width
    : GROUP_PADDING * 2 + IMAGE_GEN_SIZE.width;
  const groupHeight =
    GROUP_HEADER_HEIGHT +
    GROUP_PADDING * 2 +
    validShots.length * IMAGE_GEN_SIZE.height +
    Math.max(0, validShots.length - 1) * ROW_GAP;

  const groupPosition = findOpenPosition(document, {
    width: groupWidth,
    height: groupHeight,
    gap: GROUP_OPEN_GAP,
  });

  const commands: CanvasCommand[] = [
    {
      type: "addNode",
      node: {
        id: groupId,
        type: "group",
        position: groupPosition,
        size: { width: groupWidth, height: groupHeight },
        data: {
          label: `分镜工作流 · ${validShots.length} 镜`,
        },
      },
    },
  ];

  validShots.forEach((shot, index) => {
    const shotNumber = index + 1;
    const rowY =
      GROUP_HEADER_HEIGHT +
      index * (IMAGE_GEN_SIZE.height + ROW_GAP) +
      GROUP_PADDING;
    const imageNodeId = `${prefix}-shot-${shotNumber}-img`;
    const durationSec = clampDurationSec(shot.durationSec);
    const trimmedPrompt = shot.prompt.trim();
    const trimmedDialogue = shot.dialogue.trim();

    const validRefs: Array<{ nodeId: string; sourceHandle: string }> = [];
    const seenRefIds = new Set<string>();
    const appendRefIfValid = (refId: string) => {
      if (!refId || seenRefIds.has(refId)) return;
      const sourceNode = nodeById.get(refId);
      if (!sourceNode) return;
      const sourceHandle = resolveImageRefPort(sourceNode);
      if (!sourceHandle) return;
      seenRefIds.add(refId);
      validRefs.push({ nodeId: sourceNode.id, sourceHandle });
    };
    for (const refId of shot.referenceNodeIds) {
      appendRefIfValid(refId);
    }
    if (effectiveStyleRefNodeId) {
      appendRefIfValid(effectiveStyleRefNodeId);
    }

    const refTokens = validRefs.map((_, refIdx) => `{{ref ${refIdx + 1}}}`);
    const shouldInjectStylePrompt =
      effectiveStylePrompt.length > 0 &&
      !trimmedPrompt.includes(effectiveStylePrompt);
    const imagePromptParts = [
      ...refTokens,
      `景别：${shot.shotSize}`,
      `运镜：${shot.cameraMove}`,
      trimmedPrompt,
      ...(shouldInjectStylePrompt ? [`画风：${effectiveStylePrompt}`] : []),
      ...(trimmedDialogue ? [`对白：${trimmedDialogue}`] : []),
    ];
    const imagePrompt = imagePromptParts.join(" ");

    commands.push({
      type: "addNode",
      node: {
        id: imageNodeId,
        type: "image-gen",
        parentId: groupId,
        extent: "parent",
        position: { x: GROUP_PADDING, y: rowY },
        size: { ...IMAGE_GEN_SIZE },
        data: {
          label: `镜头 #${shotNumber} · 关键帧`,
          status: "idle",
          params: {
            prompt: imagePrompt,
            shotSize: shot.shotSize,
            cameraMove: shot.cameraMove,
            durationSec,
            ...(effectiveAspectRatio
              ? { aspectRatio: effectiveAspectRatio }
              : {}),
            ...(effectiveNegativePrompt
              ? { negativePrompt: effectiveNegativePrompt }
              : {}),
            ...(trimmedDialogue ? { dialogue: trimmedDialogue } : {}),
          },
        },
      },
    });

    validRefs.forEach((ref, refIndex) => {
      commands.push({
        type: "connectEdge",
        edge: {
          id: `${prefix}-edge-${shotNumber}-ref-${refIndex}`,
          source: ref.nodeId,
          sourceHandle: ref.sourceHandle,
          target: imageNodeId,
          targetHandle: "refs",
          order: refIndex,
          dataType: "image",
          kind: "data",
        },
      });
    });

    if (includeVideoNodes) {
      const videoNodeId = `${prefix}-shot-${shotNumber}-vid`;
      const videoPromptParts = [
        `运镜：${shot.cameraMove}`,
        trimmedPrompt,
        ...(trimmedDialogue ? [`对白：${trimmedDialogue}`] : []),
      ];
      commands.push({
        type: "addNode",
        node: {
          id: videoNodeId,
          type: "video-gen",
          parentId: groupId,
          extent: "parent",
          position: {
            x: GROUP_PADDING + IMAGE_GEN_SIZE.width + COL_GAP,
            y: rowY,
          },
          size: { ...VIDEO_GEN_SIZE },
          data: {
            label: `镜头 #${shotNumber} · 动态视频`,
            status: "idle",
            params: {
              prompt: videoPromptParts.join(" "),
              durationSec,
              shotSize: shot.shotSize,
              cameraMove: shot.cameraMove,
              ...(effectiveAspectRatio
                ? { aspectRatio: effectiveAspectRatio }
                : {}),
              ...(trimmedDialogue ? { dialogue: trimmedDialogue } : {}),
            },
          },
        },
      });

      commands.push({
        type: "connectEdge",
        edge: {
          id: `${prefix}-edge-${shotNumber}-img-to-vid`,
          source: imageNodeId,
          sourceHandle: "image",
          target: videoNodeId,
          targetHandle: "refs",
          order: 0,
          dataType: "image",
          kind: "data",
        },
      });
    }
  });

  return { groupId, commands, shotCount: validShots.length };
}

/**
 * 分镜工坊右侧抽屉：通过结构化镜头表编排多镜工作流，绑定画布参考节点并一键铺入画布。
 */
export function CanvasStoryboardStudio(props: CanvasStoryboardStudioProps) {
  return <CanvasStoryboardStudioPanel {...props} />;
}

function CanvasStoryboardStudioPanel(props: CanvasStoryboardStudioProps) {
  const { store, adapter, open, onClose, onApplied } = props;
  const nodes = useStore(store, (state) => state.document.nodes);
  const styleLock = useStore(store, (state) => state.document.styleLock);
  const referenceAssets = useMemo(() => collectReferenceAssets(nodes), [nodes]);
  const hasAiText = typeof adapter.aiText?.complete === "function";

  const [shots, setShots] = useState<StoryboardShotDraft[]>(() => [
    createDefaultShotDraft(0),
    createDefaultShotDraft(1),
  ]);
  const [includeVideoNodes, setIncludeVideoNodes] = useState(true);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [scriptInput, setScriptInput] = useState("");
  const [parsingScript, setParsingScript] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const draftRef = useRef({ shots, scriptInput });
  draftRef.current = { shots, scriptInput };

  const pendingShots = useMemo(
    () => shots.filter((shot) => !hasShotPrompt(shot)),
    [shots],
  );
  const validShotCount = shots.length - pendingShots.length;

  const updateShot = (
    shotId: string,
    updater: (shot: StoryboardShotDraft) => StoryboardShotDraft,
  ) => {
    setShots((prev) =>
      prev.map((item) => (item.id === shotId ? updater(item) : item)),
    );
  };

  const handleAddShot = () => {
    setShots((prev) => [...prev, createDefaultShotDraft(prev.length)]);
  };

  const handleRemoveShot = (shotId: string) => {
    setShots((prev) => prev.filter((item) => item.id !== shotId));
  };

  const handleMoveShot = (index: number, direction: -1 | 1) => {
    setShots((prev) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const current = next[index];
      const target = next[targetIndex];
      if (!current || !target) return prev;
      next[index] = target;
      next[targetIndex] = current;
      return next;
    });
  };

  const handleToggleReference = (shotId: string, nodeId: string) => {
    updateShot(shotId, (shot) => {
      const exists = shot.referenceNodeIds.includes(nodeId);
      return {
        ...shot,
        referenceNodeIds: exists
          ? shot.referenceNodeIds.filter((id) => id !== nodeId)
          : [...shot.referenceNodeIds, nodeId],
      };
    });
  };

  const handleBreakdownScript = async () => {
    const complete = adapter.aiText?.complete;
    const text = scriptInput.trim();
    if (!complete || !text) return;
    const isCurrentDraft = () =>
      draftRef.current.shots === shots &&
      draftRef.current.scriptInput === scriptInput;
    setParsingScript(true);
    setScriptError(null);
    try {
      const result = await complete({
        prompt: text,
        systemPrompt: AI_SCRIPT_BREAKDOWN_SYSTEM_PROMPT,
      });
      if (!isCurrentDraft()) return;
      const parsedShots = parseStoryboardScriptResponse(result.text);
      if (parsedShots.length === 0) {
        setScriptError("未解析到有效镜头");
        return;
      }
      setShots(parsedShots);
      setScriptOpen(false);
    } catch {
      if (isCurrentDraft()) setScriptError("剧本拆解失败");
    } finally {
      setParsingScript(false);
    }
  };

  const handleApplyToCanvas = () => {
    const doc = store.getState().document;
    const { groupId, commands } = buildStoryboardGraphCommands({
      document: doc,
      shots,
      includeVideoNodes,
      styleLock: doc.styleLock,
    });
    if (!groupId || commands.length === 0) return;
    store.getState().dispatchBatch(commands);
    // 只移除已铺入画布的镜头，保留未完成的镜头和剧本原文。
    setShots(
      pendingShots.length
        ? pendingShots
        : [createDefaultShotDraft(0), createDefaultShotDraft(1)],
    );
    if (!pendingShots.length) setIncludeVideoNodes(true);
    setScriptError(null);
    onApplied(groupId);
  };

  return (
    <Surface
      asChild
      variant="elevated"
      padding="none"
      className={
        open
          ? "absolute top-[var(--kfc-floating-bar-top,52px)] right-3 bottom-3 z-30 flex w-[380px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border/60 shadow-lg"
          : "hidden"
      }
    >
      <aside
        aria-label="分镜工坊"
        aria-hidden={!open}
        hidden={!open}
        data-testid="canvas-storyboard-studio"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Clapperboard className="h-4 w-4 shrink-0 text-foreground" />
            <h2 className="truncate text-sm font-semibold text-foreground">
              分镜工坊
            </h2>
            <Badge variant="secondary" size="sm">
              {shots.length}
            </Badge>
            {styleLock && (
              <Badge
                variant="outline"
                size="sm"
                data-testid="storyboard-style-lock-badge"
                className="shrink-0 whitespace-nowrap"
              >
                已应用画风锁定
              </Badge>
            )}
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="关闭分镜工坊"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id="storyboard-include-video"
              checked={includeVideoNodes}
              data-testid="storyboard-include-video"
              onCheckedChange={(checked) =>
                setIncludeVideoNodes(checked === true)
              }
            />
            <Label
              htmlFor="storyboard-include-video"
              className="cursor-pointer text-xs font-normal text-foreground"
            >
              同步视频节点
            </Label>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="storyboard-add-shot"
            onClick={handleAddShot}
          >
            <Plus className="h-3 w-3" />
            <span>新增镜头</span>
          </Button>
        </div>

        {hasAiText && (
          <div className="border-b border-border/60 px-3 py-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={scriptOpen}
              data-testid="storyboard-toggle-script"
              onClick={() => setScriptOpen((prev) => !prev)}
              className="w-full justify-between px-1.5 text-xs"
            >
              <span className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 拆解剧本</span>
              </span>
              {scriptOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </Button>
            {scriptOpen && (
              <div className="mt-2 flex flex-col gap-2">
                <textarea
                  value={scriptInput}
                  onChange={(event) => setScriptInput(event.target.value)}
                  placeholder="粘贴故事或剧本"
                  aria-label="剧本内容"
                  rows={3}
                  data-testid="storyboard-script-input"
                  className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                />
                {scriptError && (
                  <p role="alert" className="text-xs text-destructive">
                    {scriptError}
                  </p>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={parsingScript || scriptInput.trim().length === 0}
                  data-testid="storyboard-breakdown-submit"
                  onClick={() => void handleBreakdownScript()}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>{parsingScript ? "拆解中..." : "AI 拆解镜头"}</span>
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-3">
          {shots.length === 0 ? (
            <Surface
              variant="muted"
              padding="md"
              className="flex min-h-[140px] flex-col items-center justify-center gap-2 border-dashed text-center"
            >
              <span className="text-xs text-muted-foreground">暂无镜头</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handleAddShot}
              >
                <Plus className="h-3 w-3" />
                <span>新增镜头</span>
              </Button>
            </Surface>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {shots.map((shot, index) => (
                <Surface
                  key={shot.id}
                  asChild
                  variant="default"
                  padding="sm"
                  className="flex flex-col gap-2 rounded-lg"
                >
                  <li data-testid={`storyboard-shot-${index}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {`镜头 #${index + 1}`}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={index === 0}
                          aria-label={`上移镜头 #${index + 1}`}
                          data-testid={`storyboard-shot-up-${index}`}
                          onClick={() => handleMoveShot(index, -1)}
                        >
                          <ArrowUp className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={index === shots.length - 1}
                          aria-label={`下移镜头 #${index + 1}`}
                          data-testid={`storyboard-shot-down-${index}`}
                          onClick={() => handleMoveShot(index, 1)}
                        >
                          <ArrowDown className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`删除镜头 #${index + 1}`}
                          data-testid={`storyboard-shot-delete-${index}`}
                          onClick={() => handleRemoveShot(shot.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                        <span>景别</span>
                        <Select
                          value={shot.shotSize}
                          onValueChange={(value) =>
                            updateShot(shot.id, (prev) => ({
                              ...prev,
                              shotSize: value as StoryboardShotSize,
                            }))
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={`镜头 #${index + 1} 景别`}
                            data-testid={`storyboard-shot-size-${index}`}
                            className="w-full"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SHOT_SIZE_OPTIONS.map((option) => (
                              <SelectItem key={option} value={option}>
                                {option}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                        <span>运镜</span>
                        <Select
                          value={shot.cameraMove}
                          onValueChange={(value) =>
                            updateShot(shot.id, (prev) => ({
                              ...prev,
                              cameraMove: value as StoryboardCameraMove,
                            }))
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={`镜头 #${index + 1} 运镜`}
                            data-testid={`storyboard-shot-move-${index}`}
                            className="w-full"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CAMERA_MOVE_OPTIONS.map((option) => (
                              <SelectItem key={option} value={option}>
                                {option}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                        <label htmlFor={`storyboard-shot-duration-${shot.id}`}>
                          时长(秒)
                        </label>
                        <Input
                          id={`storyboard-shot-duration-${shot.id}`}
                          type="number"
                          size="sm"
                          min={MIN_DURATION_SEC}
                          max={MAX_DURATION_SEC}
                          value={shot.durationSec}
                          onChange={(event) =>
                            updateShot(shot.id, (prev) => ({
                              ...prev,
                              durationSec: clampDurationSec(event.target.value),
                            }))
                          }
                          aria-label={`镜头 #${index + 1} 时长`}
                          data-testid={`storyboard-shot-duration-${index}`}
                        />
                      </div>
                    </div>

                    <Textarea
                      value={shot.prompt}
                      onChange={(event) =>
                        updateShot(shot.id, (prev) => ({
                          ...prev,
                          prompt: event.target.value,
                        }))
                      }
                      placeholder="镜头画面描述"
                      aria-label={`镜头 #${index + 1} 画面描述`}
                      rows={2}
                      data-testid={`storyboard-shot-prompt-${index}`}
                      className="min-h-[56px] resize-none px-2.5 py-1.5 text-xs"
                    />

                    <Input
                      type="text"
                      size="sm"
                      value={shot.dialogue}
                      onChange={(event) =>
                        updateShot(shot.id, (prev) => ({
                          ...prev,
                          dialogue: event.target.value,
                        }))
                      }
                      placeholder="对白或旁白"
                      aria-label={`镜头 #${index + 1} 对白`}
                      data-testid={`storyboard-shot-dialogue-${index}`}
                    />

                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-muted-foreground">
                        参考资产
                      </span>
                      {referenceAssets.length === 0 ? (
                        <span className="text-[11px] text-muted-foreground">
                          暂无可选资产
                        </span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {referenceAssets.map((asset) => {
                            const selected = shot.referenceNodeIds.includes(
                              asset.nodeId,
                            );
                            return (
                              <Button
                                key={asset.nodeId}
                                type="button"
                                size="xs"
                                variant={selected ? "default" : "outline"}
                                aria-pressed={selected}
                                data-testid={`storyboard-shot-${index}-ref-${asset.nodeId}`}
                                onClick={() =>
                                  handleToggleReference(shot.id, asset.nodeId)
                                }
                                className="h-6 max-w-full gap-1 rounded-full px-2 text-[11px]"
                              >
                                <span className="truncate">{asset.label}</span>
                                <Badge
                                  variant={selected ? "outline" : "secondary"}
                                  size="sm"
                                  className="px-1 text-[10px]"
                                >
                                  {ASSET_CATEGORY_LABELS[asset.category]}
                                </Badge>
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </li>
                </Surface>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">
            {`有效镜头 ${validShotCount}/${shots.length}`}
          </span>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={validShotCount === 0}
            data-testid="storyboard-apply-button"
            onClick={handleApplyToCanvas}
          >
            <span>一键铺入画布</span>
          </Button>
        </div>
      </aside>
    </Surface>
  );
}
