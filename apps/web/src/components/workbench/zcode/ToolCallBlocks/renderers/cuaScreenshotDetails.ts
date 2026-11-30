// 修改说明：本文件基于 ZCode 源码修改（KenFutWork）。截图尺寸取真实结果元数据，归档截图只接受服务端受控地址。
import { readCuaResultState } from "@zui/ToolCallBlocks/renderers/cuaResultState.js";
import type { ToolCallBlockRenderContext } from "@zui/ToolCallBlocks/shared.js";
import { readToolResultDisplay } from "@zui/ToolCallBlocks/toolResultDisplay.js";

export interface CuaScreenshotDetails {
  dataUrl: string | null;
  width: number | null;
  height: number | null;
  mimeType: string | null;
  fullScreen: boolean;
  zoom: boolean;
  region: string | null;
  clamped: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function findImageDataUrl(value: unknown, depth = 0): string | null {
  if (depth > 5) return null;
  if (typeof value === "string") {
    return /^data:image\/[a-z0-9.+-]+;base64,/iu.test(value) ? value : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findImageDataUrl(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  const mimeType =
    typeof record.mimeType === "string"
      ? record.mimeType
      : typeof record.mime_type === "string"
        ? record.mime_type
        : null;
  const data = typeof record.data === "string" ? record.data : null;
  if (mimeType?.startsWith("image/") && data && !data.startsWith("data:")) {
    return `data:${mimeType};base64,${data}`;
  }
  for (const child of Object.values(record)) {
    const found = findImageDataUrl(child, depth + 1);
    if (found) return found;
  }
  return null;
}

function collectText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** 文本结果里能读到的截图面（原组件口径）。 */
function readTextScreenshotDetails(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): CuaScreenshotDetails {
  const rawOutput = asRecord(toolCall.raw)?.rawOutput;
  const text = `${collectText(toolCall.output)}\n${collectText(rawOutput)}`;
  const dimensions = /(?:(?:Full-screen\s+)?screenshot|Zoom image)\s+(\d+)x(\d+)px/iu.exec(text);
  const attachedMime = /\[Attached\s+(image\/[a-z0-9.+-]+):/iu.exec(text)?.[1] ?? null;
  const dataUrl = findImageDataUrl(toolCall.output) ?? findImageDataUrl(toolCall.raw);
  const dataMime = /^data:(image\/[a-z0-9.+-]+);base64,/iu.exec(dataUrl ?? "")?.[1] ?? null;

  const input = asRecord(toolCall.input);
  const region =
    Array.isArray(input?.region) &&
    input.region.length === 4 &&
    input.region.every((value) => typeof value === "number")
      ? input.region.join(", ")
      : null;
  return {
    dataUrl,
    width: dimensions ? Number(dimensions[1]) : null,
    height: dimensions ? Number(dimensions[2]) : null,
    mimeType: dataMime ?? attachedMime,
    fullScreen: /Full-screen screenshot\s+\d+x\d+px/iu.test(text),
    zoom: /Zoom image/iu.test(text),
    region,
    clamped: /Region clamped/iu.test(text),
  };
}

/** 保留原截图组件；尺寸由真实结果元数据提供，附件仍受原服务鉴权。 */
export function buildCuaScreenshotDetails(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): CuaScreenshotDetails {
  const details = readTextScreenshotDetails(toolCall);
  const result = readCuaResultState(toolCall);
  const image =
    result?.image && typeof result.image === "object"
      ? (result.image as Record<string, unknown>)
      : undefined;
  const display = readToolResultDisplay(toolCall.raw);
  const uri =
    display?.kind === "cua"
      ? display.media?.find(
          (item) => item.mimeType === "image/png" && item.artifactUri,
        )?.artifactUri
      : undefined;
  return {
    ...details,
    ...(Number.isSafeInteger(image?.width) && Number(image?.width) > 0
      ? { width: Number(image?.width) }
      : {}),
    ...(Number.isSafeInteger(image?.height) && Number(image?.height) > 0
      ? { height: Number(image?.height) }
      : {}),
    ...(!details.dataUrl &&
    uri &&
    /^\/api\/computer-use\/snapshots\?taskId=[0-9a-f-]{36}&digest=[0-9a-f]{64}$/u.test(
      uri,
    )
      ? { dataUrl: uri, mimeType: "image/png" }
      : {}),
  };
}
