export interface FastCanvasViewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface FastCanvasRenderOptions {
  theme: "light" | "dark";
  backgroundColor?: string;
  images?: ReadonlyMap<string, CanvasImageSource>;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 10;

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampFastCanvasZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * 从 Excalidraw `appState` 提取首帧视口坐标与背景色，保持与 Excalidraw 坐标系完全一致。
 */
export function extractInitialViewport(
  appState: Record<string, unknown> | undefined,
): { viewport: FastCanvasViewport; backgroundColor: string | undefined } {
  const scrollX = finiteNumber(appState?.scrollX, 0);
  const scrollY = finiteNumber(appState?.scrollY, 0);
  const rawZoom = appState?.zoom;
  const zoomValue =
    typeof rawZoom === "number"
      ? rawZoom
      : rawZoom && typeof rawZoom === "object" && "value" in rawZoom
        ? finiteNumber((rawZoom as { value?: unknown }).value, 1)
        : 1;
  const backgroundColor =
    typeof appState?.viewBackgroundColor === "string" &&
    appState.viewBackgroundColor.trim()
      ? appState.viewBackgroundColor
      : undefined;
  return {
    viewport: {
      scrollX,
      scrollY,
      zoom: clampFastCanvasZoom(zoomValue),
    },
    backgroundColor,
  };
}

/** 屏幕像素位移换算为场景滚动量。 */
export function applyViewportPan(
  viewport: FastCanvasViewport,
  deltaScreenX: number,
  deltaScreenY: number,
): FastCanvasViewport {
  return {
    ...viewport,
    scrollX: viewport.scrollX + deltaScreenX / viewport.zoom,
    scrollY: viewport.scrollY + deltaScreenY / viewport.zoom,
  };
}

/** 以光标屏幕位置为锚点缩放，保证光标下的画布坐标保持静止。 */
export function applyViewportZoomAtPoint(
  viewport: FastCanvasViewport,
  nextZoomRaw: number,
  screenX: number,
  screenY: number,
): FastCanvasViewport {
  const nextZoom = clampFastCanvasZoom(nextZoomRaw);
  const sceneX = screenX / viewport.zoom - viewport.scrollX;
  const sceneY = screenY / viewport.zoom - viewport.scrollY;
  return {
    scrollX: screenX / nextZoom - sceneX,
    scrollY: screenY / nextZoom - sceneY,
    zoom: nextZoom,
  };
}

function resolveCanvasBackground(
  backgroundColor: string | undefined,
  theme: "light" | "dark",
): string {
  if (theme === "dark") {
    if (
      !backgroundColor ||
      backgroundColor.toLowerCase() === "#ffffff" ||
      backgroundColor.toLowerCase() === "#fff"
    ) {
      return "#121212";
    }
  }
  return backgroundColor ?? (theme === "dark" ? "#121212" : "#ffffff");
}

function resolveStrokeColor(
  rawColor: unknown,
  theme: "light" | "dark",
): string {
  const color = typeof rawColor === "string" && rawColor ? rawColor : "#1e1e1e";
  if (
    theme === "dark" &&
    (color.toLowerCase() === "#1e1e1e" ||
      color.toLowerCase() === "#000000" ||
      color.toLowerCase() === "#000")
  ) {
    return "#e5e5e5";
  }
  return color;
}

function computeElementBounds(el: Record<string, unknown>): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  const x = finiteNumber(el.x, 0);
  const y = finiteNumber(el.y, 0);
  const width = finiteNumber(el.width, 0);
  const height = finiteNumber(el.height, 0);
  let minX = Math.min(x, x + width);
  let maxX = Math.max(x, x + width);
  let minY = Math.min(y, y + height);
  let maxY = Math.max(y, y + height);

  if (Array.isArray(el.points) && el.points.length > 0) {
    for (const point of el.points) {
      if (!Array.isArray(point) || point.length < 2) continue;
      const px = x + finiteNumber(point[0], 0);
      const py = y + finiteNumber(point[1], 0);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  // 留出旋转外接与线宽余量，避免视锥裁剪误切边缘图元
  const margin = Math.max(Math.abs(width), Math.abs(height)) * 0.45 + 32;
  return {
    minX: minX - margin,
    minY: minY - margin,
    maxX: maxX + margin,
    maxY: maxY + margin,
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  if (r <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function applyStrokeStyle(
  ctx: CanvasRenderingContext2D,
  el: Record<string, unknown>,
  theme: "light" | "dark",
): void {
  ctx.strokeStyle = resolveStrokeColor(el.strokeColor, theme);
  ctx.lineWidth = Math.max(0.5, finiteNumber(el.strokeWidth, 2));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (typeof ctx.setLineDash === "function") {
    const style = el.strokeStyle;
    if (style === "dashed") {
      ctx.setLineDash([8, 6]);
    } else if (style === "dotted") {
      ctx.setLineDash([2, 4]);
    } else {
      ctx.setLineDash([]);
    }
  }
}

function shouldFill(el: Record<string, unknown>): string | null {
  const bg = el.backgroundColor;
  if (typeof bg !== "string" || !bg || bg === "transparent") return null;
  return bg;
}

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  strokeWidth: number,
): void {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const headLen = Math.max(10, strokeWidth * 4.5);
  const spread = Math.PI / 6;
  ctx.beginPath();
  ctx.moveTo(
    toX - headLen * Math.cos(angle - spread),
    toY - headLen * Math.sin(angle - spread),
  );
  ctx.lineTo(toX, toY);
  ctx.lineTo(
    toX - headLen * Math.cos(angle + spread),
    toY - headLen * Math.sin(angle + spread),
  );
  ctx.stroke();
}

function resolveFontFamily(rawFontFamily: unknown): string {
  switch (rawFontFamily) {
    case 1:
      return '"Virgil", "Segoe Print", cursive, sans-serif';
    case 3:
      return '"Cascadia Code", ui-monospace, SFMono-Regular, monospace';
    default:
      return 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  }
}

/**
 * 极速原生 Canvas2D 首帧渲染器（无外部依赖）：
 * 直接消费 Excalidraw 场景 JSON，在动态编辑器包加载期间十几毫秒内绘出完整画布。
 */
export function renderFastCanvasScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  elements: readonly Record<string, unknown>[],
  viewport: FastCanvasViewport,
  options: FastCanvasRenderOptions,
): { renderedCount: number; culledCount: number } {
  const safeDpr = Math.max(1, finiteNumber(dpr, 1));
  ctx.save();
  ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
  ctx.fillStyle = resolveCanvasBackground(
    options.backgroundColor,
    options.theme,
  );
  ctx.fillRect(0, 0, width, height);

  ctx.scale(viewport.zoom, viewport.zoom);
  ctx.translate(viewport.scrollX, viewport.scrollY);

  const viewMinX = -viewport.scrollX;
  const viewMinY = -viewport.scrollY;
  const viewMaxX = viewMinX + width / viewport.zoom;
  const viewMaxY = viewMinY + height / viewport.zoom;

  let renderedCount = 0;
  let culledCount = 0;

  for (const el of elements) {
    if (el.isDeleted === true) continue;
    const type = typeof el.type === "string" ? el.type : "";
    if (!type) continue;

    const bounds = computeElementBounds(el);
    if (
      bounds.maxX < viewMinX ||
      bounds.minX > viewMaxX ||
      bounds.maxY < viewMinY ||
      bounds.minY > viewMaxY
    ) {
      culledCount += 1;
      continue;
    }

    renderedCount += 1;
    const x = finiteNumber(el.x, 0);
    const y = finiteNumber(el.y, 0);
    const w = finiteNumber(el.width, 0);
    const h = finiteNumber(el.height, 0);
    const angle = finiteNumber(el.angle, 0);
    const opacity = Math.max(
      0,
      Math.min(1, finiteNumber(el.opacity, 100) / 100),
    );

    ctx.save();
    ctx.globalAlpha = opacity;
    if (angle !== 0) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(angle);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }

    const fill = shouldFill(el);
    if (type === "rectangle" || type === "embeddable") {
      applyStrokeStyle(ctx, el, options.theme);
      const hasRoundness = Boolean(el.roundness);
      const radius = hasRoundness
        ? Math.min(16, Math.min(Math.abs(w), Math.abs(h)) * 0.2)
        : 0;
      drawRoundedRectPath(ctx, x, y, w, h, radius);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.stroke();
    } else if (type === "frame") {
      applyStrokeStyle(ctx, el, options.theme);
      ctx.strokeStyle =
        options.theme === "dark"
          ? "rgba(229,229,229,0.45)"
          : "rgba(30,30,30,0.35)";
      drawRoundedRectPath(ctx, x, y, w, h, 4);
      ctx.stroke();
      const name = typeof el.name === "string" && el.name ? el.name : "";
      if (name) {
        ctx.fillStyle =
          options.theme === "dark"
            ? "rgba(229,229,229,0.7)"
            : "rgba(30,30,30,0.65)";
        ctx.font = `12px ${resolveFontFamily(2)}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(name, x + 2, y - 4);
      }
    } else if (type === "diamond") {
      applyStrokeStyle(ctx, el, options.theme);
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.stroke();
    } else if (type === "ellipse") {
      applyStrokeStyle(ctx, el, options.theme);
      ctx.beginPath();
      ctx.ellipse(
        x + w / 2,
        y + h / 2,
        Math.abs(w) / 2,
        Math.abs(h) / 2,
        0,
        0,
        Math.PI * 2,
      );
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.stroke();
    } else if (type === "line" || type === "arrow" || type === "freedraw") {
      applyStrokeStyle(ctx, el, options.theme);
      const points = Array.isArray(el.points) ? el.points : [];
      if (points.length >= 2) {
        ctx.beginPath();
        const first = points[0];
        ctx.moveTo(
          x + finiteNumber(first?.[0], 0),
          y + finiteNumber(first?.[1], 0),
        );
        for (let i = 1; i < points.length; i += 1) {
          const pt = points[i];
          ctx.lineTo(
            x + finiteNumber(pt?.[0], 0),
            y + finiteNumber(pt?.[1], 0),
          );
        }
        if (fill && type === "line" && points.length >= 3) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        ctx.stroke();
        if (type === "arrow") {
          const last = points[points.length - 1];
          const prev = points[points.length - 2];
          if (el.endArrowhead !== null) {
            drawArrowhead(
              ctx,
              x + finiteNumber(prev?.[0], 0),
              y + finiteNumber(prev?.[1], 0),
              x + finiteNumber(last?.[0], 0),
              y + finiteNumber(last?.[1], 0),
              ctx.lineWidth,
            );
          }
          if (el.startArrowhead) {
            const second = points[1];
            drawArrowhead(
              ctx,
              x + finiteNumber(second?.[0], 0),
              y + finiteNumber(second?.[1], 0),
              x + finiteNumber(first?.[0], 0),
              y + finiteNumber(first?.[1], 0),
              ctx.lineWidth,
            );
          }
        }
      }
    } else if (type === "text") {
      const text = typeof el.text === "string" ? el.text : "";
      if (text) {
        const fontSize = Math.max(8, finiteNumber(el.fontSize, 20));
        const lineHeight = finiteNumber(el.lineHeight, 1.25) * fontSize;
        const textAlign =
          el.textAlign === "center" || el.textAlign === "right"
            ? el.textAlign
            : "left";
        ctx.fillStyle = resolveStrokeColor(el.strokeColor, options.theme);
        ctx.font = `${fontSize}px ${resolveFontFamily(el.fontFamily)}`;
        ctx.textAlign = textAlign;
        ctx.textBaseline = "top";
        const anchorX =
          textAlign === "center"
            ? x + w / 2
            : textAlign === "right"
              ? x + w
              : x;
        const lines = text.split("\n");
        const totalTextHeight = lines.length * lineHeight;
        const startY =
          el.verticalAlign === "middle"
            ? y + Math.max(0, (h - totalTextHeight) / 2)
            : y;
        for (let i = 0; i < lines.length; i += 1) {
          ctx.fillText(lines[i] ?? "", anchorX, startY + i * lineHeight);
        }
      }
    } else if (type === "image") {
      const fileId = typeof el.fileId === "string" ? el.fileId : "";
      const bitmap = fileId ? options.images?.get(fileId) : undefined;
      if (bitmap) {
        const scale = Array.isArray(el.scale) ? el.scale : [1, 1];
        const sx = finiteNumber(scale[0], 1) < 0 ? -1 : 1;
        const sy = finiteNumber(scale[1], 1) < 0 ? -1 : 1;
        if (sx < 0 || sy < 0) {
          ctx.translate(x + w / 2, y + h / 2);
          ctx.scale(sx, sy);
          ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
        } else {
          ctx.drawImage(bitmap, x, y, w, h);
        }
      } else {
        // 图片仍在解码期间显示极简柔和占位框，避免视觉跳动
        ctx.fillStyle =
          options.theme === "dark"
            ? "rgba(255,255,255,0.06)"
            : "rgba(0,0,0,0.04)";
        ctx.strokeStyle =
          options.theme === "dark"
            ? "rgba(255,255,255,0.14)"
            : "rgba(0,0,0,0.12)";
        ctx.lineWidth = 1;
        drawRoundedRectPath(ctx, x, y, w, h, 4);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  ctx.restore();
  return { renderedCount, culledCount };
}
