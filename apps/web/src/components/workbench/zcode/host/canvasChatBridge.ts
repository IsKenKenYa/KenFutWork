import type { CanvasNode } from "@kenfut/canvas";

export const CANVAS_SEND_TO_CHAT_EVENT = "kenfutwork:canvas-send-to-chat";
export const CANVAS_ACTIVE_NODE_CHANGE_EVENT =
  "kenfutwork:canvas-active-node-change";
export const FOCUS_SESSION_EVENT = "kenfutwork:focus-session";
export const CONVERSATION_PANE_COLLAPSED_STORAGE_KEY =
  "kenfutwork:conversation-pane-collapsed";

const MAX_REFERENCE_PREVIEW_CHARS = 120;
const MAX_ACTIVE_NODE_TITLE_CHARS = 14;

const activeCanvasNodeGetters = new Map<string, () => CanvasNode | null>();

const NODE_TYPE_LABELS: Readonly<Record<string, string>> = {
  text: "文本节点",
  annotation: "批注节点",
  image: "图像节点",
  video: "视频节点",
  audio: "音频节点",
  "frame-analysis": "拉片分析节点",
  "image-gen": "图像生成节点",
  "video-gen": "视频生成节点",
  "audio-gen": "音频生成节点",
  motion: "动效图形节点",
  previs3d: "3D预演节点",
  group: "分组节点",
};

const TEXT_LIKE_NODE_TYPES = new Set(["text", "annotation"]);

export interface CanvasSendToChatDetail {
  node: CanvasNode;
  referenceText: string;
}

function truncatePreview(raw: string, maxChars = MAX_REFERENCE_PREVIEW_CHARS) {
  const normalized = raw.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars)}…`;
}

function readNodeString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveNodeTypeLabel(type: string): string {
  return NODE_TYPE_LABELS[type] ?? `${type}节点`;
}

function readNodeMediaReference(node: CanvasNode): string | null {
  const outputs = node.data.outputs;
  if (outputs) {
    for (const item of Object.values(outputs)) {
      if (!item || typeof item !== "object") continue;
      const url = readNodeString(item.url);
      if (url) {
        return url.startsWith("data:")
          ? "素材链接: [内联数据]（文本引用）"
          : `素材链接: ${url}（文本引用）`;
      }
      const assetId = readNodeString(item.assetId);
      if (assetId) {
        return `素材引用: ${assetId}（文本引用）`;
      }
    }
  }
  const directUrl = readNodeString(node.data.url);
  if (directUrl) {
    return directUrl.startsWith("data:")
      ? "素材链接: [内联数据]（文本引用）"
      : `素材链接: ${directUrl}（文本引用）`;
  }
  const directAssetId = readNodeString(node.data.assetId);
  if (directAssetId) {
    return `素材引用: ${directAssetId}（文本引用）`;
  }
  return null;
}

/** 将画布节点格式化为简洁可读的中文对话引用片段。 */
export function formatCanvasNodeChatReference(node: CanvasNode): string {
  const typeLabel = resolveNodeTypeLabel(node.type);
  const title = readNodeString(node.data.label) ?? typeLabel;
  const header = `@[${title}](${typeLabel}，ID: ${node.id})`;
  const params = node.data.params ?? {};

  if (TEXT_LIKE_NODE_TYPES.has(node.type)) {
    const content =
      readNodeString(params.text) ??
      readNodeString(params.prompt) ??
      readNodeString(params.note) ??
      readNodeString(node.data.outputs?.text?.text) ??
      readNodeString(node.data.outputs?.note?.text);
    return content ? `${header}：${truncatePreview(content)}` : header;
  }

  const prompt =
    readNodeString(params.prompt) ??
    readNodeString(params.text) ??
    readNodeString(params.note);
  const details: string[] = [];
  if (prompt) {
    details.push(`提示词：${truncatePreview(prompt)}`);
  }
  const mediaReference = readNodeMediaReference(node);
  if (mediaReference) {
    details.push(mediaReference);
  }
  return details.length > 0 ? `${header}（${details.join("，")}）` : header;
}

export function isCanvasSendToChatEvent(
  event: Event,
): event is CustomEvent<CanvasSendToChatDetail> {
  if (typeof CustomEvent === "undefined" || !(event instanceof CustomEvent)) {
    return false;
  }
  const detail = event.detail as Partial<CanvasSendToChatDetail> | null;
  return Boolean(
    detail &&
      typeof detail === "object" &&
      detail.node &&
      typeof detail.referenceText === "string" &&
      detail.referenceText.length > 0,
  );
}

/** 生成画布节点简短标题，供纯画布态迷你对话胶囊展示。 */
export function formatCanvasNodeShortTitle(
  node: CanvasNode,
  maxChars = MAX_ACTIVE_NODE_TITLE_CHARS,
): string {
  const title =
    readNodeString(node.data.label) ?? resolveNodeTypeLabel(node.type);
  return truncatePreview(title, maxChars);
}

/** 通知订阅者某个画布的活跃选中节点展示信息发生变化（SSR 安全）。 */
export function notifyActiveCanvasNodeForChat(canvasId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ canvasId: string | null }>(
      CANVAS_ACTIVE_NODE_CHANGE_EVENT,
      { detail: { canvasId: canvasId ?? null } },
    ),
  );
}

/** 按 canvasId 读取当前画布单个选中节点的最新快照。 */
export function getActiveCanvasNodeForChat(
  canvasId: string | null,
): CanvasNode | null {
  if (!canvasId) return null;
  const getNode = activeCanvasNodeGetters.get(canvasId);
  return getNode ? getNode() : null;
}

/** 按 canvasId 注册或清除当前画布单个选中节点的实时读取函数并广播变更事件（SSR 安全）。 */
export function setActiveCanvasNodeForChat(
  canvasId: string,
  getNode: (() => CanvasNode | null) | null,
): void {
  const prev = activeCanvasNodeGetters.get(canvasId) ?? null;
  if (prev === getNode) return;
  if (getNode) {
    activeCanvasNodeGetters.set(canvasId, getNode);
  } else {
    activeCanvasNodeGetters.delete(canvasId);
  }
  notifyActiveCanvasNodeForChat(canvasId);
}

/** 订阅活跃画布选中节点变更，由订阅者按当前可见 canvasId 拉取最新节点（SSR 安全）。 */
export function subscribeActiveCanvasNodeForChat(
  listener: () => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handler = () => {
    listener();
  };
  window.addEventListener(CANVAS_ACTIVE_NODE_CHANGE_EVENT, handler);
  return () => {
    window.removeEventListener(CANVAS_ACTIVE_NODE_CHANGE_EVENT, handler);
  };
}

/** 派发画布节点「添加到对话」事件，并通知工作台展开/聚焦会话面板。 */
export function dispatchCanvasNodeToChat(
  node: CanvasNode,
): CanvasSendToChatDetail {
  const detail: CanvasSendToChatDetail = {
    node,
    referenceText: formatCanvasNodeChatReference(node),
  };
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<CanvasSendToChatDetail>(CANVAS_SEND_TO_CHAT_EVENT, {
        detail,
        cancelable: true,
      }),
    );
    window.dispatchEvent(new Event(FOCUS_SESSION_EVENT));
  }
  return detail;
}

export function readConversationPaneCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(
      CONVERSATION_PANE_COLLAPSED_STORAGE_KEY,
    );
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function writeConversationPaneCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      CONVERSATION_PANE_COLLAPSED_STORAGE_KEY,
      collapsed ? "1" : "0",
    );
  } catch {
    // 无痕模式或存储受限时忽略持久化失败，不影响当前会话响应。
  }
}
