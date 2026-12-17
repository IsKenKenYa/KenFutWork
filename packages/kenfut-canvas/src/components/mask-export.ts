import type Konva from "konva";

export interface MaskStroke {
  id: string;
  mode: "brush" | "eraser";
  points: number[];
  strokeWidth: number;
}

export interface NumberedCallout {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  note: string;
}

export interface ArrowAnnotation {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color?: string;
}

export interface TextAnnotation {
  id: string;
  x: number;
  y: number;
  text: string;
  color?: string;
}

export type ImageEditorMode = "mask" | "annotate";
export type AnnotateTool = "callout" | "arrow" | "text";

export function has2dCanvasSupport(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return (
      typeof canvas.getContext === "function" &&
      canvas.getContext("2d") !== null
    );
  } catch {
    return false;
  }
}

/** 仅导出纯蒙版图层或笔画，绝不合成底图；若存在原图则按原图自然尺寸缩放导出。 */
export function exportMaskPngDataUrl(params: {
  width: number;
  height: number;
  strokes: MaskStroke[];
  maskLayer?: Konva.Layer | null;
  bgImage?: HTMLImageElement | null;
}): string {
  const { width, height, strokes, maskLayer, bgImage } = params;
  const hasNaturalSize =
    bgImage && bgImage.naturalWidth > 0 && bgImage.naturalHeight > 0;
  const targetWidth = hasNaturalSize ? bgImage.naturalWidth : width;
  const targetHeight = hasNaturalSize ? bgImage.naturalHeight : height;
  const scaleX = width > 0 ? targetWidth / width : 1;
  const scaleY = height > 0 ? targetHeight / height : 1;
  const strokeScale = (scaleX + scaleY) / 2;

  if (
    targetWidth === width &&
    targetHeight === height &&
    maskLayer &&
    typeof maskLayer.toDataURL === "function" &&
    (typeof maskLayer.visible !== "function" || maskLayer.visible())
  ) {
    try {
      const layerUrl = maskLayer.toDataURL({ mimeType: "image/png" });
      if (layerUrl.startsWith("data:image/")) {
        return layerUrl;
      }
    } catch {
      // 无头环境下若 Konva 画布不可用，退回离屏渲染。
    }
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx =
      typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (ctx) {
      ctx.clearRect(0, 0, targetWidth, targetHeight);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const stroke of strokes) {
        if (stroke.points.length < 2) continue;
        ctx.save();
        ctx.globalCompositeOperation =
          stroke.mode === "eraser" ? "destination-out" : "source-over";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = stroke.strokeWidth * strokeScale;
        ctx.beginPath();
        ctx.moveTo(
          (stroke.points[0] ?? 0) * scaleX,
          (stroke.points[1] ?? 0) * scaleY,
        );
        for (let i = 2; i < stroke.points.length; i += 2) {
          ctx.lineTo(
            (stroke.points[i] ?? 0) * scaleX,
            (stroke.points[i + 1] ?? 0) * scaleY,
          );
        }
        ctx.stroke();
        ctx.restore();
      }
      const dataUrl = canvas.toDataURL("image/png");
      if (dataUrl.startsWith("data:image/png")) {
        return dataUrl;
      }
    }
  }

  const paths = strokes
    .filter((stroke) => stroke.mode === "brush" && stroke.points.length >= 2)
    .map((stroke) => {
      const pairs: string[] = [];
      for (let i = 0; i < stroke.points.length; i += 2) {
        const px = Number(((stroke.points[i] ?? 0) * scaleX).toFixed(2));
        const py = Number(((stroke.points[i + 1] ?? 0) * scaleY).toFixed(2));
        pairs.push(`${i === 0 ? "M" : "L"}${px} ${py}`);
      }
      const scaledWidth = Number((stroke.strokeWidth * strokeScale).toFixed(2));
      return `<path d="${pairs.join(" ")}" stroke="#ffffff" stroke-width="${scaledWidth}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${targetWidth}" height="${targetHeight}" viewBox="0 0 ${targetWidth} ${targetHeight}">${paths}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function drawArrowOnCanvas(
  ctx: CanvasRenderingContext2D,
  arrow: ArrowAnnotation,
): void {
  const color = arrow.color ?? "#38bdf8";
  const headLen = 10;
  const angle = Math.atan2(arrow.y2 - arrow.y1, arrow.x2 - arrow.x1);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(arrow.x1, arrow.y1);
  ctx.lineTo(arrow.x2, arrow.y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(arrow.x2, arrow.y2);
  ctx.lineTo(
    arrow.x2 - headLen * Math.cos(angle - Math.PI / 6),
    arrow.y2 - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    arrow.x2 - headLen * Math.cos(angle + Math.PI / 6),
    arrow.y2 - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** 导出底图与标注叠加结果（框选编号、箭头与文字标签）。 */
export function exportAnnotatedPngDataUrl(params: {
  width: number;
  height: number;
  bgImage?: HTMLImageElement | null;
  imageUrl?: string;
  callouts: NumberedCallout[];
  arrows: ArrowAnnotation[];
  textLabels: TextAnnotation[];
  stage?: Konva.Stage | null;
}): string {
  const {
    width,
    height,
    bgImage,
    imageUrl,
    callouts,
    arrows,
    textLabels,
    stage,
  } = params;

  if (stage && typeof stage.toDataURL === "function") {
    try {
      const stageUrl = stage.toDataURL({ mimeType: "image/png" });
      if (stageUrl.startsWith("data:image/")) {
        return stageUrl;
      }
    } catch {
      // 跨域底图或无头环境无法导出舞台时退回离屏渲染。
    }
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx =
      typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (ctx) {
      if (bgImage) {
        try {
          ctx.drawImage(bgImage, 0, 0, width, height);
        } catch {
          ctx.fillStyle = "#0f172a";
          ctx.fillRect(0, 0, width, height);
        }
      } else {
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, width, height);
      }

      for (const callout of callouts) {
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 2;
        ctx.strokeRect(callout.x, callout.y, callout.width, callout.height);
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(callout.x, callout.y, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#0f172a";
        ctx.font = "11px sans-serif";
        ctx.fillText(`[${callout.index}]`, callout.x - 8, callout.y + 4);
      }

      for (const arrow of arrows) {
        drawArrowOnCanvas(ctx, arrow);
      }

      for (const item of textLabels) {
        ctx.fillStyle = item.color ?? "#f8fafc";
        ctx.font = "bold 14px sans-serif";
        ctx.fillText(item.text, item.x, item.y);
      }

      try {
        const dataUrl = canvas.toDataURL("image/png");
        if (dataUrl.startsWith("data:image/png")) {
          return dataUrl;
        }
      } catch {
        // 退回矢量合成输出。
      }
    }
  }

  const bgSvg = imageUrl
    ? `<image href="${escapeXml(imageUrl)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none"/>`
    : `<rect width="${width}" height="${height}" fill="#0f172a"/>`;
  const calloutSvg = callouts
    .map(
      (c) =>
        `<rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" stroke="#f59e0b" stroke-width="2" fill="none"/><circle cx="${c.x}" cy="${c.y}" r="12" fill="#f59e0b"/><text x="${c.x - 8}" y="${c.y + 4}" font-size="11" fill="#0f172a">[${c.index}]</text>`,
    )
    .join("");
  const arrowSvg = arrows
    .map((a) => {
      const color = escapeXml(a.color ?? "#38bdf8");
      return `<line x1="${a.x1}" y1="${a.y1}" x2="${a.x2}" y2="${a.y2}" stroke="${color}" stroke-width="3"/>`;
    })
    .join("");
  const textSvg = textLabels
    .map((t) => {
      const color = escapeXml(t.color ?? "#f8fafc");
      return `<text x="${t.x}" y="${t.y}" font-size="14" font-weight="bold" fill="${color}">${escapeXml(t.text)}</text>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bgSvg}${calloutSvg}${arrowSvg}${textSvg}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
