const NOTICE_RESERVE_CHARS = 160;
const HEAD_RATIO = 0.6;
const MIN_BUDGET_CHARS = 200;

export interface PruneTextResult {
  text: string;
  pruned: boolean;
  removedChars: number;
}

function isJsonPayload(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function sliceHead(text: string, size: number): string {
  if (size <= 0) return "";
  const sliced = text.slice(0, size);
  const last = sliced.charCodeAt(sliced.length - 1);
  // 高位代理单独出现会拆坏 emoji 与其它星形平面字符，向回收一位。
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

function sliceTail(text: string, size: number): string {
  if (size <= 0) return "";
  const sliced = text.slice(text.length - size);
  const first = sliced.charCodeAt(0);
  return first >= 0xdc00 && first <= 0xdfff ? sliced.slice(1) : sliced;
}

export function pruneToolResultText(
  text: string,
  maxChars: number,
): PruneTextResult {
  if (!Number.isFinite(maxChars) || maxChars < MIN_BUDGET_CHARS)
    return { text, pruned: false, removedChars: 0 };
  if (text.length <= maxChars) return { text, pruned: false, removedChars: 0 };
  if (isJsonPayload(text)) return { text, pruned: false, removedChars: 0 };

  const budget = Math.max(0, maxChars - NOTICE_RESERVE_CHARS);
  const headSize = Math.floor(budget * HEAD_RATIO);
  const tailSize = budget - headSize;
  const head = sliceHead(text, headSize);
  const tail = sliceTail(text, tailSize);
  const removedChars = text.length - head.length - tail.length;
  const notice = `\n\n[较早的工具结果已折叠：省略 ${removedChars} 字符，原文共 ${text.length} 字符并仍保留在会话记录里；需要完整内容时请缩小查询范围或分页读取]\n\n`;
  return { text: `${head}${notice}${tail}`, pruned: true, removedChars };
}
