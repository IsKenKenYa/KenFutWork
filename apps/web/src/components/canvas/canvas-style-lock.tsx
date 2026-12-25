"use client";

import type {
  CanvasNode,
  CanvasStoreApi,
  CanvasStyleLock,
  CanvasStyleLockAspectRatio,
} from "@kenfut/canvas";
import { Lock, Palette, Unlock, X } from "lucide-react";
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
import { resolveImageRefPort } from "./canvas-storyboard-studio";

export interface BuiltinStylePreset {
  id: string;
  name: string;
  stylePrompt: string;
  negativePrompt: string;
  aspectRatio: CanvasStyleLockAspectRatio;
}

export const BUILTIN_STYLE_PRESETS: readonly BuiltinStylePreset[] = [
  {
    id: "cyber-neon-cinema",
    name: "赛博霓虹电影",
    stylePrompt:
      "Cyberpunk neon cinema anamorphic lens rain reflections moody teal and magenta lighting high contrast volumetric fog 35mm film grain",
    negativePrompt:
      "flat lighting washed out colors low detail cartoon watermark",
    aspectRatio: "16:9",
  },
  {
    id: "anime-healing-handdrawn",
    name: "日系治愈手绘",
    stylePrompt:
      "Japanese healing hand-drawn anime watercolor sky warm golden sunlight soft cel shading delicate linework nostalgic atmosphere",
    negativePrompt:
      "photorealistic harsh shadows dark horror deformed hands text",
    aspectRatio: "16:9",
  },
  {
    id: "photoreal-film-cinema",
    name: "写实胶片电影",
    stylePrompt:
      "Kodak Portra 400 realistic film photography natural window light shallow depth of field authentic skin texture subtle analog grain",
    negativePrompt: "plastic skin CGI render oversaturated neon blur watermark",
    aspectRatio: "16:9",
  },
  {
    id: "chinese-ink-gongbi",
    name: "国风工笔水墨",
    stylePrompt:
      "Traditional Chinese gongbi and ink wash painting rice paper texture refined brushwork mineral pigments poetic negative space",
    negativePrompt: "3D render cyberpunk western oil paint neon text watermark",
    aspectRatio: "3:4",
  },
  {
    id: "stylized-3d-animation",
    name: "三维动画质感",
    stylePrompt:
      "Stylized 3D animated feature film soft global illumination subsurface scattering tactile fabric materials expressive lighting",
    negativePrompt:
      "2D flat sketch grainy photo uncanny realism low poly watermark",
    aspectRatio: "16:9",
  },
  {
    id: "swiss-minimal-graphic",
    name: "极简瑞士平面",
    stylePrompt:
      "Swiss minimalist graphic design strict grid composition bold geometric shapes clean negative space muted matte palette crisp edges",
    negativePrompt:
      "cluttered background baroque ornament gritty texture blurry watermark",
    aspectRatio: "1:1",
  },
];

const ASPECT_RATIO_OPTIONS: readonly CanvasStyleLockAspectRatio[] = [
  "16:9",
  "9:16",
  "1:1",
  "4:3",
  "3:4",
];

export interface CanvasStyleLockPanelProps {
  store: CanvasStoreApi;
  open: boolean;
  onClose: () => void;
}

function getNodeDisplayLabel(node: CanvasNode): string {
  return typeof node.data.label === "string" &&
    node.data.label.trim().length > 0
    ? node.data.label.trim()
    : node.id;
}

/**
 * 画风锁定右侧抽屉：配置全局画风提示词、负向约束、默认画幅与参考图节点，
 * 供分镜工坊与 Design Agent 统一读取和注入。
 */
export function CanvasStyleLockPanel(props: CanvasStyleLockPanelProps) {
  const { store, open, onClose } = props;
  const styleLock = useStore(store, (state) => state.document.styleLock);
  const nodes = useStore(store, (state) => state.document.nodes);

  const referenceNodes = useMemo(
    () => nodes.filter((node) => resolveImageRefPort(node) !== null),
    [nodes],
  );

  const [presetName, setPresetName] = useState<string>(
    styleLock?.presetName ?? "",
  );
  const [stylePrompt, setStylePrompt] = useState<string>(
    styleLock?.stylePrompt ?? "",
  );
  const [negativePrompt, setNegativePrompt] = useState<string>(
    styleLock?.negativePrompt ?? "",
  );
  const [aspectRatio, setAspectRatio] = useState<
    CanvasStyleLockAspectRatio | undefined
  >(styleLock?.aspectRatio);
  const [referenceNodeId, setReferenceNodeId] = useState<string>(
    styleLock?.referenceNodeId ?? "",
  );

  useEffect(() => {
    if (!open) return;
    setPresetName(styleLock?.presetName ?? "");
    setStylePrompt(styleLock?.stylePrompt ?? "");
    setNegativePrompt(styleLock?.negativePrompt ?? "");
    setAspectRatio(styleLock?.aspectRatio);
    setReferenceNodeId(styleLock?.referenceNodeId ?? "");
  }, [open, styleLock]);

  const trimmedPrompt = stylePrompt.trim();
  const isLocked = Boolean(styleLock);

  const handleSelectPreset = (preset: BuiltinStylePreset) => {
    setPresetName(preset.name);
    setStylePrompt(preset.stylePrompt);
    setNegativePrompt(preset.negativePrompt);
    setAspectRatio(preset.aspectRatio);
  };

  const handleSave = () => {
    if (!trimmedPrompt) return;
    const trimmedNegative = negativePrompt.trim();
    const trimmedPreset = presetName.trim();
    const validRefId = referenceNodes.some(
      (node) => node.id === referenceNodeId,
    )
      ? referenceNodeId
      : undefined;

    const nextStyleLock: CanvasStyleLock = {
      stylePrompt: trimmedPrompt,
      ...(trimmedNegative ? { negativePrompt: trimmedNegative } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(validRefId ? { referenceNodeId: validRefId } : {}),
      ...(trimmedPreset ? { presetName: trimmedPreset } : {}),
    };

    store.getState().dispatch({
      type: "setStyleLock",
      styleLock: nextStyleLock,
    });
  };

  const handleClear = () => {
    store.getState().dispatch({
      type: "setStyleLock",
      styleLock: null,
    });
    setPresetName("");
    setStylePrompt("");
    setNegativePrompt("");
    setAspectRatio(undefined);
    setReferenceNodeId("");
  };

  return (
    <Surface
      asChild
      variant="elevated"
      padding="none"
      className={
        open
          ? "absolute top-[var(--kfc-floating-bar-top,52px)] right-3 bottom-3 z-30 flex w-[360px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border/60 bg-card/95 shadow-lg backdrop-blur-md"
          : "hidden"
      }
    >
      <aside
        aria-label="画风锁定"
        aria-hidden={!open}
        hidden={!open}
        data-testid="canvas-style-lock-panel"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Palette className="h-4 w-4 shrink-0 text-foreground" />
            <h2 className="truncate text-sm font-semibold text-foreground">
              画风锁定
            </h2>
            {isLocked && (
              <Badge
                variant="secondary"
                size="sm"
                data-testid="style-lock-panel-badge"
              >
                {styleLock?.presetName || "已锁定"}
              </Badge>
            )}
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="关闭画风锁定"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              一键预设
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {BUILTIN_STYLE_PRESETS.map((preset) => {
                const active = presetName === preset.name;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    data-testid={`style-preset-${preset.id}`}
                    onClick={() => handleSelectPreset(preset)}
                    className="justify-start px-2 text-xs"
                  >
                    <span className="truncate">{preset.name}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="canvas-style-lock-prompt"
              className="text-xs font-medium text-muted-foreground"
            >
              画风描述
            </label>
            <textarea
              id="canvas-style-lock-prompt"
              value={stylePrompt}
              onChange={(event) => {
                setStylePrompt(event.target.value);
                if (presetName) setPresetName("");
              }}
              placeholder="输入视觉风格关键词"
              aria-label="画风描述"
              rows={4}
              maxLength={2000}
              data-testid="style-lock-prompt"
              className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="canvas-style-lock-negative"
              className="text-xs font-medium text-muted-foreground"
            >
              负向约束
            </label>
            <Input
              id="canvas-style-lock-negative"
              type="text"
              size="sm"
              value={negativePrompt}
              onChange={(event) => setNegativePrompt(event.target.value)}
              placeholder="需要排除的元素"
              aria-label="负向约束"
              maxLength={1000}
              data-testid="style-lock-negative"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              默认画幅
            </span>
            <div className="flex flex-wrap gap-1.5">
              {ASPECT_RATIO_OPTIONS.map((ratio) => {
                const selected = aspectRatio === ratio;
                return (
                  <Button
                    key={ratio}
                    type="button"
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    data-testid={`style-lock-ratio-${ratio}`}
                    onClick={() =>
                      setAspectRatio((prev) =>
                        prev === ratio ? undefined : ratio,
                      )
                    }
                    className="px-2.5 text-xs"
                  >
                    {ratio}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="canvas-style-lock-ref"
              className="text-xs font-medium text-muted-foreground"
            >
              关联参考图
            </label>
            <Select value={referenceNodeId} onValueChange={setReferenceNodeId}>
              <SelectTrigger
                id="canvas-style-lock-ref"
                size="sm"
                aria-label="关联参考图节点"
                data-testid="style-lock-ref-select"
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">未关联参考图</SelectItem>
                {referenceNodes.map((node) => (
                  <SelectItem key={node.id} value={node.id}>
                    {getNodeDisplayLabel(node)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!isLocked}
            data-testid="style-lock-clear"
            onClick={handleClear}
          >
            <Unlock className="h-3.5 w-3.5" />
            <span>解除锁定</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={trimmedPrompt.length === 0}
            data-testid="style-lock-save"
            onClick={handleSave}
          >
            <Lock className="h-3.5 w-3.5" />
            <span>保存画风</span>
          </Button>
        </div>
      </aside>
    </Surface>
  );
}
