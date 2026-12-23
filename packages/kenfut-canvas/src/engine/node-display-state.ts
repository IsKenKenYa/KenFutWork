import type { CanvasNode, NodeOutputItem } from "../schema/index.js";

export type CanvasNodeDisplayKind =
  | "empty"
  | "running"
  | "failed"
  | "ready-text"
  | "ready-image"
  | "ready-video"
  | "ready-audio"
  | "ready-scene3d"
  | "ready-generic";

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasOutputContent(item: NodeOutputItem): boolean {
  if (hasNonEmptyString(item.url) || hasNonEmptyString(item.assetId)) {
    return true;
  }
  if (hasNonEmptyString(item.text)) {
    return true;
  }
  return item.data !== undefined && item.data !== null;
}

function mapOutputToDisplayKind(item: NodeOutputItem): CanvasNodeDisplayKind {
  switch (item.kind) {
    case "text":
      return "ready-text";
    case "image":
      return "ready-image";
    case "video":
      return "ready-video";
    case "audio":
      return "ready-audio";
    case "scene3d":
      return "ready-scene3d";
    default:
      return "ready-generic";
  }
}

function resolveKindFromParams(
  nodeType: string,
  params: Record<string, unknown> | undefined,
): CanvasNodeDisplayKind | null {
  if (!params) return null;
  if (nodeType === "text" && hasNonEmptyString(params.text)) {
    return "ready-text";
  }
  if (nodeType === "annotation" && hasNonEmptyString(params.note)) {
    return "ready-text";
  }
  if (nodeType === "image" && hasNonEmptyString(params.url)) {
    return "ready-image";
  }
  if (nodeType === "video" && hasNonEmptyString(params.url)) {
    return "ready-video";
  }
  if (nodeType === "audio" && hasNonEmptyString(params.url)) {
    return "ready-audio";
  }
  if (
    nodeType === "motion" &&
    (hasNonEmptyString(params.templateId) || hasNonEmptyString(params.title))
  ) {
    return "ready-video";
  }
  if (
    nodeType === "previs3d" &&
    (hasNonEmptyString(params.url) ||
      hasNonEmptyString(params.sceneUrl) ||
      (params.scene !== undefined && params.scene !== null))
  ) {
    return "ready-scene3d";
  }
  return null;
}

/** 根据节点运行态、错误态、输出产物与核心参数解析统一显示态。 */
export function resolveNodeDisplayKind(
  node: Pick<CanvasNode, "type" | "data">,
): CanvasNodeDisplayKind {
  const { data } = node;
  if (data.status === "running" || data.status === "queued") {
    return "running";
  }
  if (data.status === "failed" || hasNonEmptyString(data.error)) {
    return "failed";
  }

  const outputs = data.outputs;
  if (outputs) {
    const entries = Object.values(outputs).filter(hasOutputContent);
    if (entries.length > 0) {
      const priority: CanvasNodeDisplayKind[] = [
        "ready-scene3d",
        "ready-video",
        "ready-audio",
        "ready-image",
        "ready-text",
        "ready-generic",
      ];
      let bestIndex = priority.length;
      for (const item of entries) {
        const candidate = mapOutputToDisplayKind(item);
        const index = priority.indexOf(candidate);
        if (index !== -1 && index < bestIndex) {
          bestIndex = index;
        }
      }
      return priority[bestIndex] ?? "ready-generic";
    }
  }

  const fromParams = resolveKindFromParams(node.type, data.params);
  if (fromParams) return fromParams;

  if (data.status === "succeeded") {
    return "ready-generic";
  }
  return "empty";
}
