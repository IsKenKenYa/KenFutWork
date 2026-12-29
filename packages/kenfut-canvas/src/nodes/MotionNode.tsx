import type { NodeProps } from "@xyflow/react";
import { Camera, Clapperboard, FileCode2, Pause, Play } from "lucide-react";
import {
  type CSSProperties,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCanvasEngine } from "../engine/context.js";
import { resolveNodeInputs, useNodeInputs } from "../engine/flow.js";
import { findOpenPosition } from "../engine/layout.js";
import type { NodeTypeDefinition } from "../registry/types.js";
import type { CanvasNodeData, NodePortDescriptor } from "../schema/index.js";
import {
  BUILTIN_MOTION_TEMPLATES,
  buildMotionMarkdownRecipe,
  clampMotionDuration,
  clampMotionProgress,
  DEFAULT_MOTION_TEMPLATE,
  evaluateMotionFrame,
  getMotionCanvasDimensions,
  getMotionTemplateMeta,
  isMotionAspectRatio,
  isMotionEasing,
  isMotionTemplateId,
  MOTION_ASPECT_RATIOS,
  MOTION_EASINGS,
  MOTION_MAX_DURATION_SEC,
  MOTION_MIN_DURATION_SEC,
  type MotionConfig,
  resolveMotionConfig,
} from "./motion-templates.js";
import { NodeShell, ParamSection } from "./NodeShell.js";

export const MOTION_NODE_PORTS: {
  inputs: NodePortDescriptor[];
  outputs: NodePortDescriptor[];
} = {
  inputs: [
    { id: "text", label: "文案输入", dataType: "text", multiple: false },
    { id: "refs", label: "视觉素材", dataType: "image", multiple: true },
  ],
  outputs: [
    { id: "image", label: "静帧快照", dataType: "image" },
    { id: "text", label: "Motion.md 配方", dataType: "text" },
  ],
};

function mergeMotionPatch(
  currentParams: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
): MotionConfig {
  const nextTemplateId = isMotionTemplateId(args.templateId)
    ? args.templateId
    : undefined;
  const base = resolveMotionConfig(currentParams, nextTemplateId);
  const templateDefaults = nextTemplateId
    ? getMotionTemplateMeta(nextTemplateId).defaults
    : undefined;
  const mergedParams: Record<string, unknown> = {
    ...(templateDefaults ?? base),
    ...(!nextTemplateId ? base : {}),
    ...(typeof args.title === "string" ? { title: args.title } : {}),
    ...(typeof args.subtitle === "string" ? { subtitle: args.subtitle } : {}),
    ...(typeof args.kicker === "string" ? { kicker: args.kicker } : {}),
    ...(typeof args.metricValue === "string"
      ? { metricValue: args.metricValue }
      : {}),
    ...(args.durationSec !== undefined
      ? {
          durationSec: clampMotionDuration(args.durationSec, base.durationSec),
        }
      : {}),
    ...(isMotionAspectRatio(args.aspectRatio)
      ? { aspectRatio: args.aspectRatio }
      : {}),
    ...(typeof args.bgColor === "string" ? { bgColor: args.bgColor } : {}),
    ...(typeof args.accentColor === "string"
      ? { accentColor: args.accentColor }
      : {}),
    ...(typeof args.textColor === "string"
      ? { textColor: args.textColor }
      : {}),
    ...(isMotionEasing(args.easing) ? { easing: args.easing } : {}),
  };
  return resolveMotionConfig(mergedParams, nextTemplateId);
}

function splitUpstreamCopy(
  rawText: string | undefined,
  fallback: MotionConfig,
): { title: string; subtitle: string; linked: boolean } {
  if (!rawText) {
    return {
      title: fallback.title,
      subtitle: fallback.subtitle,
      linked: false,
    };
  }
  const lines = rawText
    .split(/\r?\n/u)
    .map((line) => line.replace(/^#+\s*/u, "").trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return {
      title: fallback.title,
      subtitle: fallback.subtitle,
      linked: false,
    };
  }
  return {
    title: lines[0] ?? fallback.title,
    subtitle: lines[1] ?? fallback.subtitle,
    linked: true,
  };
}

/** 将 #rgb / #rrggbb / #rrggbbaa 规范化为标准 rgba(r, g, b, a) 字符串。 */
export function colorWithAlpha(hex: string, alpha: number): string {
  const clampedAlpha = Math.min(
    1,
    Math.max(0, Number.isFinite(alpha) ? alpha : 1),
  );
  const normalized = hex.trim().replace(/^#/u, "");
  let r = 245;
  let g = 158;
  let b = 11;
  let baseAlpha = 1;
  if (/^[0-9a-fA-F]{3}$/u.test(normalized)) {
    const c0 = normalized.charAt(0);
    const c1 = normalized.charAt(1);
    const c2 = normalized.charAt(2);
    r = Number.parseInt(`${c0}${c0}`, 16);
    g = Number.parseInt(`${c1}${c1}`, 16);
    b = Number.parseInt(`${c2}${c2}`, 16);
  } else if (/^[0-9a-fA-F]{6}$/u.test(normalized)) {
    r = Number.parseInt(normalized.slice(0, 2), 16);
    g = Number.parseInt(normalized.slice(2, 4), 16);
    b = Number.parseInt(normalized.slice(4, 6), 16);
  } else if (/^[0-9a-fA-F]{8}$/u.test(normalized)) {
    r = Number.parseInt(normalized.slice(0, 2), 16);
    g = Number.parseInt(normalized.slice(2, 4), 16);
    b = Number.parseInt(normalized.slice(4, 6), 16);
    baseAlpha = Number.parseInt(normalized.slice(6, 8), 16) / 255;
  }
  const finalAlpha = Math.round(clampedAlpha * baseAlpha * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${finalAlpha})`;
}

/** 结合上游连接文案解析最终生效的动效配置，供预览、按钮与节点工具共用。 */
export function resolveEffectiveMotionConfig(
  params: Record<string, unknown> | undefined,
  upstreamText: string | undefined,
): { config: MotionConfig; linked: boolean } {
  const base = resolveMotionConfig(params);
  const copy = splitUpstreamCopy(upstreamText, base);
  return {
    config: {
      ...base,
      title: copy.title,
      subtitle: copy.subtitle,
    },
    linked: copy.linked,
  };
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function loadSnapshotImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
  scale: number,
): void {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (imgW <= 0 || imgH <= 0) return;
  const ratio = Math.max(width / imgW, height / imgH) * scale;
  const drawW = imgW * ratio;
  const drawH = imgH * ratio;
  const drawX = x + (width - drawW) * 0.5;
  const drawY = y + (height - drawH) * 0.5;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  ctx.restore();
}

async function renderMotionFrameToCanvas(
  config: MotionConfig,
  progress: number,
  displayTitle: string,
  displaySubtitle: string,
  refImageUrl?: string,
): Promise<HTMLCanvasElement> {
  const { width, height } = getMotionCanvasDimensions(config.aspectRatio);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("当前环境不支持离屏 Canvas 截帧");
  }

  const frame = evaluateMotionFrame(progress, config);
  const refImage = refImageUrl ? await loadSnapshotImage(refImageUrl) : null;
  ctx.fillStyle = config.bgColor;
  ctx.fillRect(0, 0, width, height);

  if (
    refImage &&
    config.templateId !== "split-showcase" &&
    config.templateId !== "product-launch"
  ) {
    ctx.save();
    ctx.globalAlpha = 0.34;
    drawCoverImage(ctx, refImage, 0, 0, width, height, frame.mediaScale);
    ctx.restore();
  }

  // 舞台环境光晕
  const glow = ctx.createRadialGradient(
    width * 0.5,
    height * 0.42,
    width * 0.04,
    width * 0.5,
    height * 0.42,
    width * 0.56,
  );
  glow.addColorStop(0, colorWithAlpha(config.accentColor, 0.27));
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const padX = Math.round(width * 0.09);
  const centerY = height * 0.5;
  const textAlign =
    config.templateId === "split-showcase" ||
    config.templateId === "lower-third"
      ? "left"
      : "center";
  const anchorX = textAlign === "left" ? padX : width * 0.5;

  if (config.templateId === "cinematic-intro") {
    const barH = Math.round(height * (0.16 - 0.09 * frame.accent));
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, barH);
    ctx.fillRect(0, height - barH, width, barH);
  }

  if (config.templateId === "lower-third") {
    const cardW = Math.min(width - padX * 2, Math.round(width * 0.72));
    const cardH = Math.round(height * 0.24);
    const cardY = height - cardH - Math.round(height * 0.12);
    ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
    ctx.fillRect(padX, cardY, cardW, cardH);
    ctx.fillStyle = config.accentColor;
    ctx.fillRect(padX, cardY, 6, Math.round(cardH * frame.accent));
    ctx.textAlign = "left";
    ctx.fillStyle = config.textColor;
    ctx.font = `700 ${Math.round(height * 0.07)}px sans-serif`;
    ctx.fillText(displayTitle, padX + 20, cardY + cardH * 0.46, cardW - 36);
    ctx.globalAlpha = 0.78 * frame.detail;
    ctx.font = `400 ${Math.round(height * 0.04)}px sans-serif`;
    ctx.fillText(displaySubtitle, padX + 20, cardY + cardH * 0.76, cardW - 36);
    ctx.globalAlpha = 1;
    return canvas;
  }

  if (config.templateId === "split-showcase" && refImage) {
    const mediaX = Math.round(width * 0.54);
    const mediaY = Math.round(height * 0.18);
    const mediaW = Math.round(width * 0.37);
    const mediaH = Math.round(height * 0.64);
    ctx.save();
    ctx.globalAlpha = Math.max(0.12, frame.enterClamped);
    drawCoverImage(
      ctx,
      refImage,
      mediaX,
      mediaY,
      mediaW,
      mediaH,
      frame.mediaScale,
    );
    ctx.strokeStyle = colorWithAlpha(config.accentColor, 0.33);
    ctx.lineWidth = 2;
    ctx.strokeRect(mediaX, mediaY, mediaW, mediaH);
    ctx.restore();
  }

  if (config.templateId === "product-launch" && refImage) {
    const cardW = Math.round(width * 0.58);
    const cardH = Math.round(height * 0.48);
    const cardX = Math.round((width - cardW) * 0.5);
    const cardY = Math.round((height - cardH) * 0.52);
    ctx.save();
    ctx.globalAlpha = Math.max(0.08, frame.enterClamped);
    drawCoverImage(ctx, refImage, cardX, cardY, cardW, cardH, frame.mediaScale);
    ctx.strokeStyle = colorWithAlpha(config.accentColor, 0.27);
    ctx.lineWidth = 2;
    ctx.strokeRect(cardX, cardY, cardW, cardH);
    ctx.restore();
    ctx.textAlign = "center";
    ctx.fillStyle = config.accentColor;
    ctx.font = `600 ${Math.round(Math.min(width, height) * 0.042)}px sans-serif`;
    ctx.globalAlpha = frame.detail;
    ctx.fillText(
      config.kicker || getMotionTemplateMeta(config.templateId).name,
      width * 0.5,
      cardY - height * 0.06,
      width - padX * 2,
    );
    ctx.globalAlpha = 0.85 * frame.detail;
    ctx.fillStyle = config.textColor;
    ctx.font = `400 ${Math.round(Math.min(width, height) * 0.044)}px sans-serif`;
    ctx.fillText(
      `${displayTitle} · ${displaySubtitle}`,
      width * 0.5,
      cardY + cardH + height * 0.09,
      width - padX * 2,
    );
    ctx.globalAlpha = 1;
    return canvas;
  }

  const maxTextWidth =
    config.templateId === "split-showcase" && refImage
      ? Math.round(width * 0.4)
      : width - padX * 2;

  ctx.textAlign = textAlign;
  ctx.fillStyle = config.accentColor;
  ctx.font = `600 ${Math.round(Math.min(width, height) * 0.042)}px sans-serif`;
  ctx.globalAlpha = frame.detail;
  ctx.fillText(
    config.kicker || getMotionTemplateMeta(config.templateId).name,
    anchorX,
    centerY - height * 0.16,
    maxTextWidth,
  );

  if (config.templateId === "metric-card" && config.metricValue) {
    ctx.globalAlpha = frame.enterClamped;
    ctx.font = `800 ${Math.round(Math.min(width, height) * 0.18)}px sans-serif`;
    ctx.fillText(
      config.metricValue,
      anchorX,
      centerY + height * 0.02,
      maxTextWidth,
    );
  } else {
    ctx.globalAlpha = frame.enterClamped;
    ctx.fillStyle = config.textColor;
    ctx.font = `700 ${Math.round(Math.min(width, height) * 0.1)}px sans-serif`;
    const offsetY = (1 - frame.enter) * 18;
    ctx.fillText(displayTitle, anchorX, centerY + offsetY, maxTextWidth);
  }

  // 强调色分割线/进度条
  const barWidth = Math.round(
    maxTextWidth *
      (config.templateId === "metric-card" ? 0.65 : 0.36) *
      frame.accent,
  );
  const barX = textAlign === "left" ? padX : (width - barWidth) * 0.5;
  ctx.globalAlpha = 1;
  ctx.fillStyle = config.accentColor;
  ctx.fillRect(barX, centerY + height * 0.06, barWidth, 4);

  ctx.globalAlpha = 0.8 * frame.detail;
  ctx.fillStyle = config.textColor;
  ctx.font = `400 ${Math.round(Math.min(width, height) * 0.046)}px sans-serif`;
  ctx.fillText(displaySubtitle, anchorX, centerY + height * 0.17, maxTextWidth);
  ctx.globalAlpha = 1;
  return canvas;
}

export const motionNodeDefinition: NodeTypeDefinition = {
  type: "motion",
  icon: Clapperboard,
  label: "动效图形",
  category: "generate",
  description:
    "内置 6 套参数化动效模板，实时 60fps 预览、截取静帧并导出 Motion.md 配方",
  inputs: MOTION_NODE_PORTS.inputs,
  outputs: MOTION_NODE_PORTS.outputs,
  defaultSize: { width: 320, height: 290 },
  defaultData: {
    label: "动效图形",
    status: "idle",
    params: { ...DEFAULT_MOTION_TEMPLATE.defaults },
  },
  tools: [
    {
      descriptor: {
        nodeType: "motion",
        name: "set_motion",
        description:
          "Update motion graphics template, copy, timing, aspect ratio, easing, or palette.",
        parameters: {
          type: "object",
          properties: {
            templateId: {
              type: "string",
              enum: BUILTIN_MOTION_TEMPLATES.map((tpl) => tpl.id),
            },
            title: { type: "string" },
            subtitle: { type: "string" },
            kicker: { type: "string" },
            metricValue: { type: "string" },
            durationSec: {
              type: "number",
              minimum: MOTION_MIN_DURATION_SEC,
              maximum: MOTION_MAX_DURATION_SEC,
            },
            aspectRatio: { type: "string", enum: ["16:9", "9:16", "1:1"] },
            easing: { type: "string", enum: ["ease-out", "spring", "linear"] },
            bgColor: { type: "string" },
            accentColor: { type: "string" },
            textColor: { type: "string" },
          },
        },
        mutatesOutputs: true,
      },
      async execute({ node, args, store }) {
        const nextConfig = mergeMotionPatch(node.data.params, args);
        const recipe = buildMotionMarkdownRecipe(
          nextConfig,
          typeof node.data.label === "string" ? node.data.label : undefined,
        );
        const prevOutputs = node.data.outputs ?? {};
        store.getState().dispatchBatch([
          {
            type: "updateNode",
            nodeId: node.id,
            patch: { params: { ...nextConfig } },
          },
          {
            type: "setNodeOutput",
            nodeId: node.id,
            status: "succeeded",
            outputs: {
              ...prevOutputs,
              text: {
                id: `${node.id}-motion-md`,
                kind: "text",
                text: recipe,
                mimeType: "text/markdown",
                label: "Motion.md",
                createdAt: new Date().toISOString(),
              },
            },
          },
        ]);
        return { config: nextConfig, recipe };
      },
    },
    {
      descriptor: {
        nodeType: "motion",
        name: "export_motion_recipe",
        description:
          "Generate and publish Motion.md recipe to the text output port.",
        parameters: { type: "object", properties: {} },
        mutatesOutputs: true,
      },
      async execute({ node, store }) {
        const latestDoc = store.getState().document;
        const latestNode =
          latestDoc.nodes.find((item) => item.id === node.id) ?? node;
        const resolvedInputs = resolveNodeInputs(latestDoc, latestNode.id);
        const upstreamText = resolvedInputs.byHandle.text?.[0]?.output?.text;
        const { config } = resolveEffectiveMotionConfig(
          latestNode.data.params,
          upstreamText,
        );
        const recipe = buildMotionMarkdownRecipe(
          config,
          typeof latestNode.data.label === "string"
            ? latestNode.data.label
            : undefined,
        );
        const prevOutputs = latestNode.data.outputs ?? {};
        store.getState().dispatch({
          type: "setNodeOutput",
          nodeId: latestNode.id,
          status: "succeeded",
          outputs: {
            ...prevOutputs,
            text: {
              id: `${latestNode.id}-motion-md`,
              kind: "text",
              text: recipe,
              mimeType: "text/markdown",
              label: "Motion.md",
              createdAt: new Date().toISOString(),
            },
          },
        });
        return {
          recipe,
          templateId: config.templateId,
          durationSec: config.durationSec,
          aspectRatio: config.aspectRatio,
        };
      },
    },
  ],
};

function MotionStageVisual(props: {
  config: MotionConfig;
  progress: number;
  title: string;
  subtitle: string;
  refImageUrl: string | undefined;
}) {
  const { config, progress, title, subtitle, refImageUrl } = props;
  const frame = evaluateMotionFrame(progress, config);
  const clipInsetRight = Math.max(0, 100 - frame.clipRevealPct);
  const accentScaleX = frame.accent;
  const headlineY = (1 - frame.enter) * 18;
  const headlineOpacity = Math.max(0.08, frame.enterClamped);
  const detailY = (1 - frame.detail) * 10;

  if (config.templateId === "split-showcase") {
    return (
      <div className="kfc-motion-layout kfc-motion-layout--split">
        <div
          className="kfc-motion-split__copy"
          style={{
            transform: `translate3d(${(1 - frame.enter) * -14}px, 0, 0)`,
            opacity: headlineOpacity,
          }}
        >
          <span
            className="kfc-motion-kicker"
            style={{ color: config.accentColor }}
          >
            {config.kicker}
          </span>
          <strong className="kfc-motion-title">{title}</strong>
          <span
            className="kfc-motion-bar"
            style={{
              backgroundColor: config.accentColor,
              transform: `scaleX(${accentScaleX})`,
            }}
          />
          <span
            className="kfc-motion-subtitle"
            style={{
              opacity: frame.detail,
              transform: `translate3d(0, ${detailY}px, 0)`,
            }}
          >
            {subtitle}
          </span>
        </div>
        <div
          className="kfc-motion-split__media"
          style={{
            transform: `translate3d(${(1 - frame.enter) * 16}px, 0, 0) scale(${frame.mediaScale})`,
            opacity: Math.max(0.12, frame.enterClamped),
            borderColor: colorWithAlpha(config.accentColor, 0.33),
          }}
        >
          {refImageUrl ? (
            <img src={refImageUrl} alt={title} className="kfc-motion-img" />
          ) : (
            <div
              className="kfc-motion-media-placeholder"
              style={{
                background: `linear-gradient(135deg, ${colorWithAlpha(config.accentColor, 0.27)}, ${colorWithAlpha(config.accentColor, 0.07)})`,
              }}
            />
          )}
        </div>
      </div>
    );
  }

  if (config.templateId === "cinematic-intro") {
    const letterboxPct = 18 - 10 * frame.accent;
    return (
      <div className="kfc-motion-layout kfc-motion-layout--center">
        <div
          className="kfc-motion-letterbox kfc-motion-letterbox--top"
          style={{ height: `${letterboxPct}%` }}
        />
        <div
          className="kfc-motion-letterbox kfc-motion-letterbox--bottom"
          style={{ height: `${letterboxPct}%` }}
        />
        <span
          className="kfc-motion-kicker"
          style={{
            color: config.accentColor,
            opacity: frame.detail,
            letterSpacing: "0.24em",
          }}
        >
          {config.kicker}
        </span>
        <strong
          className="kfc-motion-title"
          style={{
            opacity: headlineOpacity,
            transform: `scale(${0.94 + 0.06 * frame.enterClamped})`,
            letterSpacing: `${0.12 - 0.08 * frame.accent}em`,
          }}
        >
          {title}
        </strong>
        <span
          className="kfc-motion-hairline"
          style={{
            backgroundColor: config.accentColor,
            transform: `scaleX(${accentScaleX})`,
          }}
        />
        <span className="kfc-motion-subtitle" style={{ opacity: frame.detail }}>
          {subtitle}
        </span>
      </div>
    );
  }

  if (config.templateId === "metric-card") {
    return (
      <div className="kfc-motion-layout kfc-motion-layout--center">
        <span
          className="kfc-motion-kicker"
          style={{ color: config.accentColor, opacity: frame.detail }}
        >
          {config.kicker}
        </span>
        <span
          className="kfc-motion-metric"
          style={{
            color: config.accentColor,
            opacity: headlineOpacity,
            transform: `scale(${0.8 + 0.2 * frame.enter})`,
          }}
        >
          {config.metricValue || "+100%"}
        </span>
        <strong
          className="kfc-motion-title kfc-motion-title--sm"
          style={{ opacity: frame.detail }}
        >
          {title}
        </strong>
        <div className="kfc-motion-progress-track">
          <div
            className="kfc-motion-progress-fill"
            style={{
              backgroundColor: config.accentColor,
              transform: `scaleX(${accentScaleX})`,
            }}
          />
        </div>
        <span
          className="kfc-motion-subtitle"
          style={{
            opacity: frame.detail,
            transform: `translate3d(0, ${detailY}px, 0)`,
          }}
        >
          {subtitle}
        </span>
      </div>
    );
  }

  if (config.templateId === "lower-third") {
    return (
      <div className="kfc-motion-layout kfc-motion-layout--lower">
        <div
          className="kfc-motion-lower-bar"
          style={{
            transform: `translate3d(${(1 - frame.enter) * -28}px, 0, 0)`,
            opacity: headlineOpacity,
          }}
        >
          <span
            className="kfc-motion-lower-stripe"
            style={{
              backgroundColor: config.accentColor,
              transform: `scaleY(${accentScaleX})`,
            }}
          />
          <div className="kfc-motion-lower-text">
            <span
              className="kfc-motion-kicker"
              style={{ color: config.accentColor }}
            >
              {config.kicker}
            </span>
            <strong className="kfc-motion-title kfc-motion-title--sm">
              {title}
            </strong>
            <span
              className="kfc-motion-subtitle"
              style={{ opacity: frame.detail }}
            >
              {subtitle}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (config.templateId === "product-launch") {
    return (
      <div className="kfc-motion-layout kfc-motion-layout--launch">
        <span
          className="kfc-motion-pill"
          style={{
            borderColor: colorWithAlpha(config.accentColor, 0.47),
            color: config.accentColor,
            opacity: frame.detail,
          }}
        >
          {config.kicker}
        </span>
        <div
          className="kfc-motion-hero-card"
          style={{
            borderColor: colorWithAlpha(config.accentColor, 0.27),
            transform: `translate3d(0, ${(1 - frame.enter) * 14}px, 0) scale(${0.92 + 0.08 * frame.enterClamped})`,
            opacity: headlineOpacity,
          }}
        >
          {refImageUrl ? (
            <img
              src={refImageUrl}
              alt={title}
              className="kfc-motion-img"
              style={{ transform: `scale(${frame.mediaScale})` }}
            />
          ) : (
            <strong className="kfc-motion-title">{title}</strong>
          )}
        </div>
        <div
          className="kfc-motion-launch-footer"
          style={{
            opacity: frame.detail,
            transform: `translate3d(0, ${detailY}px, 0)`,
          }}
        >
          <span className="kfc-motion-subtitle">
            {refImageUrl ? `${title} · ${subtitle}` : subtitle}
          </span>
        </div>
      </div>
    );
  }

  // 默认：kinetic-title 动态主标题
  return (
    <div className="kfc-motion-layout kfc-motion-layout--center">
      <span
        className="kfc-motion-kicker"
        style={{
          color: config.accentColor,
          opacity: frame.detail,
          transform: `translate3d(0, ${detailY}px, 0)`,
        }}
      >
        {config.kicker}
      </span>
      <strong
        className="kfc-motion-title"
        style={{
          opacity: headlineOpacity,
          transform: `translate3d(0, ${headlineY}px, 0)`,
          clipPath: `inset(0 ${clipInsetRight}% 0 0)`,
        }}
      >
        {title}
      </strong>
      <span
        className="kfc-motion-bar"
        style={{
          backgroundColor: config.accentColor,
          transform: `scaleX(${accentScaleX})`,
        }}
      />
      <span
        className="kfc-motion-subtitle"
        style={{
          opacity: frame.detail,
          transform: `translate3d(0, ${detailY}px, 0)`,
        }}
      >
        {subtitle}
      </span>
    </div>
  );
}

export const MotionNode = memo(function MotionNode(props: NodeProps) {
  const { id, selected } = props;
  const data = (props.data ?? {}) as CanvasNodeData;
  const { store, adapter } = useCanvasEngine();
  const resolvedInputs = useNodeInputs(store, id);

  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0.75);
  const [notice, setNotice] = useState<string | null>(null);
  const [busySnapshot, setBusySnapshot] = useState(false);
  const rafRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const baseProgressRef = useRef<number>(0.75);
  const progressRef = useRef<number>(0.75);
  progressRef.current = progress;

  const config = useMemo(() => resolveMotionConfig(data.params), [data.params]);
  const templateMeta = getMotionTemplateMeta(config.templateId);
  const upstreamText = resolvedInputs.byHandle.text?.[0]?.output?.text;
  const refImageUrl = resolvedInputs.byHandle.refs?.find(
    (item) =>
      typeof item.output?.url === "string" && item.output.url.length > 0,
  )?.output?.url;
  const effectiveMotion = useMemo(
    () => resolveEffectiveMotionConfig(data.params, upstreamText),
    [data.params, upstreamText],
  );
  const resolvedCopy = useMemo(
    () => ({
      title: effectiveMotion.config.title,
      subtitle: effectiveMotion.config.subtitle,
      linked: effectiveMotion.linked,
    }),
    [effectiveMotion],
  );

  const label =
    typeof data.label === "string" && data.label ? data.label : "动效图形";

  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    if (prefersReducedMotion()) {
      setProgress(1);
      setPlaying(false);
      setNotice("已按减少动态效果偏好跳至尾帧");
      return;
    }

    startTimeRef.current = performance.now();
    baseProgressRef.current =
      progressRef.current >= 1 ? 0 : progressRef.current;
    const durationMs = Math.max(config.durationSec * 1000, 1000);

    const tick = (now: number) => {
      const elapsed = now - startTimeRef.current;
      const next = (baseProgressRef.current + elapsed / durationMs) % 1;
      setProgress(next);
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [playing, config.durationSec]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const updateParams = (patch: Partial<MotionConfig>) => {
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: { ...config, ...patch } },
    });
  };

  const handleSelectTemplate = (templateId: string) => {
    if (!isMotionTemplateId(templateId)) return;
    const defaults = getMotionTemplateMeta(templateId).defaults;
    store.getState().dispatch({
      type: "updateNode",
      nodeId: id,
      patch: { params: { ...defaults } },
    });
    setProgress(0.75);
  };

  const handleExportRecipe = () => {
    const recipe = buildMotionMarkdownRecipe(
      {
        ...config,
        title: resolvedCopy.title,
        subtitle: resolvedCopy.subtitle,
      },
      label,
    );
    const doc = store.getState().document;
    const selfNode = doc.nodes.find((item) => item.id === id);
    const position = findOpenPosition(doc, {
      anchor: {
        x: (selfNode?.position.x ?? 80) + 360,
        y: selfNode?.position.y ?? 80,
      },
      width: 260,
      height: 170,
      ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
    });
    const recipeNodeId = `text-motion-${Date.now().toString(36)}`;
    const latestOutputs =
      store.getState().document.nodes.find((item) => item.id === id)?.data
        .outputs ?? {};
    store.getState().dispatchBatch([
      {
        type: "setNodeOutput",
        nodeId: id,
        status: "succeeded",
        outputs: {
          ...latestOutputs,
          text: {
            id: `${id}-motion-md`,
            kind: "text",
            text: recipe,
            mimeType: "text/markdown",
            label: "Motion.md",
            createdAt: new Date().toISOString(),
          },
        },
      },
      {
        type: "addNode",
        node: {
          id: recipeNodeId,
          type: "text",
          position,
          ...(selfNode?.parentId ? { parentId: selfNode.parentId } : {}),
          size: { width: 260, height: 170 },
          data: {
            label: `${label} 配方`,
            status: "succeeded",
            params: {
              textType: "markdown",
              text: recipe,
            },
            outputs: {
              text: {
                id: `${recipeNodeId}-text`,
                kind: "text",
                text: recipe,
                mimeType: "text/markdown",
              },
            },
          },
        },
      },
      {
        type: "connectEdge",
        edge: {
          id: `edge-${id}-${recipeNodeId}-${Date.now().toString(36)}`,
          source: id,
          sourceHandle: "text",
          target: recipeNodeId,
          targetHandle: "in",
          order: 0,
          dataType: "text",
          kind: "data",
        },
      },
    ]);
    setNotice("已导出 Motion.md");
  };

  const handleCaptureSnapshot = async () => {
    setBusySnapshot(true);
    try {
      const canvas = await renderMotionFrameToCanvas(
        config,
        progress,
        resolvedCopy.title,
        resolvedCopy.subtitle,
        refImageUrl,
      );
      const dataUrl = canvas.toDataURL("image/png");
      let finalUrl = dataUrl;
      let assetId: string | undefined;

      if (adapter?.assets?.uploadAsset) {
        try {
          const uploaded = await adapter.assets.uploadAsset({
            canvasId: store.getState().document.id ?? "canvas",
            nodeId: id,
            fileName: `${config.templateId}-${Math.round(progress * 100)}.png`,
            mimeType: "image/png",
            data: dataUrl,
          });
          if (uploaded.url) {
            finalUrl = uploaded.url;
            assetId = uploaded.assetId;
          }
        } catch {
          // 上传失败时保留离屏渲染出的本地 PNG data URL，不阻断节点输出。
        }
      }

      // 上传异步返回后读取最新 outputs，避免覆盖并发写入的 text 输出。
      const latestOutputs =
        store.getState().document.nodes.find((item) => item.id === id)?.data
          .outputs ?? {};
      store.getState().dispatch({
        type: "setNodeOutput",
        nodeId: id,
        status: "succeeded",
        outputs: {
          ...latestOutputs,
          image: {
            id: `${id}-snapshot-${Date.now().toString(36)}`,
            kind: "image",
            url: finalUrl,
            ...(assetId ? { assetId } : {}),
            mimeType: "image/png",
            label: `${templateMeta.name} ${(progress * config.durationSec).toFixed(1)}s`,
            createdAt: new Date().toISOString(),
          },
        },
      });
      setNotice("已截取当前帧");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "截帧失败");
    } finally {
      setBusySnapshot(false);
    }
  };

  const currentSec = clampMotionProgress(progress) * config.durationSec;
  const stageAspectStyle = {
    backgroundColor: config.bgColor,
    color: config.textColor,
    "--kfc-motion-accent": config.accentColor,
    aspectRatio: config.aspectRatio.replace(":", " / "),
  } as CSSProperties;

  return (
    <NodeShell
      id={id}
      title={label}
      nodeType="motion"
      selected={Boolean(selected)}
      data={data}
      inputs={MOTION_NODE_PORTS.inputs}
      outputs={MOTION_NODE_PORTS.outputs}
      modelLabel={`${templateMeta.name} · ${config.durationSec.toFixed(1)}s`}
      collapsedPreview={
        <div className="kfc-motion-preview nodrag">
          <div
            className="kfc-motion-stage"
            data-testid={`motion-stage-${id}`}
            data-template={config.templateId}
            data-aspect-ratio={config.aspectRatio}
            style={stageAspectStyle}
          >
            {refImageUrl &&
            config.templateId !== "split-showcase" &&
            config.templateId !== "product-launch" ? (
              <img
                src={refImageUrl}
                alt={resolvedCopy.title}
                className="kfc-motion-bg-image"
                style={{
                  transform: `scale(${evaluateMotionFrame(progress, config).mediaScale})`,
                }}
              />
            ) : null}
            <div
              className="kfc-motion-glow"
              style={{
                background: `radial-gradient(circle at 50% 42%, ${colorWithAlpha(config.accentColor, 0.25)}, transparent 66%)`,
              }}
            />
            <MotionStageVisual
              config={config}
              progress={progress}
              title={resolvedCopy.title}
              subtitle={resolvedCopy.subtitle}
              refImageUrl={refImageUrl}
            />
          </div>

          <div className="kfc-motion-controls">
            <button
              type="button"
              className="kfc-motion-play-btn"
              data-testid={`motion-play-${id}`}
              aria-label={playing ? "暂停预览" : "播放预览"}
              onClick={() => setPlaying((prev) => !prev)}
            >
              {playing ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <input
              type="range"
              className="kfc-motion-slider"
              data-testid={`motion-timeline-${id}`}
              aria-label="动效时间轴进度"
              min={0}
              max={config.durationSec}
              step={0.05}
              value={Number(currentSec.toFixed(2))}
              onChange={(e) => {
                setPlaying(false);
                const nextSec = Number(e.target.value);
                setProgress(clampMotionProgress(nextSec / config.durationSec));
              }}
            />
            <span className="kfc-motion-time" data-testid={`motion-time-${id}`}>
              {`${currentSec.toFixed(1)}s / ${config.durationSec.toFixed(1)}s`}
            </span>
          </div>

          {notice ? (
            <div className="kfc-motion-notice" role="status">
              {notice}
            </div>
          ) : null}
        </div>
      }
      renderExpanded={() => (
        <div className="kfc-expanded-stack">
          <label className="kfc-field">
            <span>动效模板</span>
            <select
              className="kfc-select"
              aria-label="动效模板"
              value={config.templateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
            >
              {BUILTIN_MOTION_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
          </label>

          <div className="kfc-grid-2">
            <label className="kfc-field">
              <span>角标</span>
              <input
                type="text"
                className="kfc-input"
                aria-label="动效角标"
                value={config.kicker}
                onChange={(e) => updateParams({ kicker: e.target.value })}
              />
            </label>
            <label className="kfc-field">
              <span>指标值</span>
              <input
                type="text"
                className="kfc-input"
                aria-label="动效指标值"
                placeholder="如 +340%"
                value={config.metricValue ?? ""}
                onChange={(e) => updateParams({ metricValue: e.target.value })}
              />
            </label>
          </div>

          <label className="kfc-field">
            <span>
              {resolvedCopy.linked ? "主标题（已联动上游文案）" : "主标题"}
            </span>
            <input
              type="text"
              className="kfc-input"
              aria-label="动效主标题"
              value={config.title}
              onChange={(e) => updateParams({ title: e.target.value })}
            />
          </label>

          <label className="kfc-field">
            <span>副标题</span>
            <input
              type="text"
              className="kfc-input"
              aria-label="动效副标题"
              value={config.subtitle}
              onChange={(e) => updateParams({ subtitle: e.target.value })}
            />
          </label>

          <div className="kfc-grid-2">
            <label className="kfc-field">
              <span>时长（秒）</span>
              <input
                type="number"
                className="kfc-input"
                aria-label="动效时长"
                min={MOTION_MIN_DURATION_SEC}
                max={MOTION_MAX_DURATION_SEC}
                step={0.5}
                value={config.durationSec}
                onChange={(e) =>
                  updateParams({
                    durationSec: clampMotionDuration(
                      e.target.value,
                      config.durationSec,
                    ),
                  })
                }
              />
            </label>
            <label className="kfc-field">
              <span>画幅比例</span>
              <select
                className="kfc-select"
                aria-label="动效画幅"
                value={config.aspectRatio}
                onChange={(e) => {
                  if (isMotionAspectRatio(e.target.value)) {
                    updateParams({ aspectRatio: e.target.value });
                  }
                }}
              >
                {MOTION_ASPECT_RATIOS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="kfc-field">
            <span>缓动曲线</span>
            <select
              className="kfc-select"
              aria-label="动效缓动"
              value={config.easing}
              onChange={(e) => {
                if (isMotionEasing(e.target.value)) {
                  updateParams({ easing: e.target.value });
                }
              }}
            >
              {MOTION_EASINGS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <ParamSection title="配色令牌" summary={config.accentColor}>
            <div className="kfc-motion-color-row">
              <label className="kfc-motion-color-field">
                <span>背景</span>
                <input
                  type="color"
                  aria-label="背景色"
                  value={config.bgColor}
                  onChange={(e) => updateParams({ bgColor: e.target.value })}
                />
              </label>
              <label className="kfc-motion-color-field">
                <span>强调</span>
                <input
                  type="color"
                  aria-label="强调色"
                  value={config.accentColor}
                  onChange={(e) =>
                    updateParams({ accentColor: e.target.value })
                  }
                />
              </label>
              <label className="kfc-motion-color-field">
                <span>文字</span>
                <input
                  type="color"
                  aria-label="文字色"
                  value={config.textColor}
                  onChange={(e) => updateParams({ textColor: e.target.value })}
                />
              </label>
            </div>
          </ParamSection>

          <div className="kfc-action-row">
            <button
              type="button"
              className="kfc-btn kfc-btn--primary"
              data-testid={`motion-export-md-${id}`}
              onClick={handleExportRecipe}
            >
              <FileCode2 size={12} /> 导出 Motion.md
            </button>
            <button
              type="button"
              className="kfc-btn"
              data-testid={`motion-capture-frame-${id}`}
              disabled={busySnapshot}
              onClick={() => void handleCaptureSnapshot()}
            >
              <Camera size={12} /> 截取当前帧
            </button>
          </div>
        </div>
      )}
    />
  );
});
