import { createHash } from "node:crypto";

/** 同前缀工具用原名摘要区分，后缀固定占用 9 个 ASCII 字符。 */
export function shortToolName(name: string, prefixLength: number): string {
  const prefix = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, prefixLength);
  const suffix = createHash("sha256").update(name).digest("hex").slice(0, 8);
  return `${prefix}_${suffix}`;
}

// 函数名上限是模型协议要求。短名与原生 mcp__ 前缀分开，历史调用沿用相同名称。
export function modelToolName(name: string): string {
  if (!name.startsWith("mcp__") || /^[A-Za-z0-9_-]{1,64}$/.test(name))
    return name;
  return shortToolName(name.replace(/^mcp__/, "mcp_fn_"), 64 - 9);
}
