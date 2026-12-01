import { type FileHandle, open } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import postcss, { type AtRule, type Declaration, type Rule } from "postcss";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type { DesignLintIssue, DesignStudioService } from "./types.js";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;

const MAX_DESIGN_FILE_BYTES = 5 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = new Set([".html", ".htm", ".css"]);

function isElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node && "attrs" in node;
}

function getAttr(el: HtmlElement, name: string): string | undefined {
  const target = name.toLowerCase();
  const attr = el.attrs.find((item) => item.name.toLowerCase() === target);
  return attr?.value;
}

function hasAttr(el: HtmlElement, name: string): boolean {
  const target = name.toLowerCase();
  return el.attrs.some((item) => item.name.toLowerCase() === target);
}

function extractVisibleText(el: HtmlElement): string {
  const parts: string[] = [];
  const walk = (node: HtmlNode) => {
    if ("value" in node && typeof node.value === "string") {
      parts.push(node.value);
      return;
    }
    if (isElement(node)) {
      if (node.tagName === "img") {
        const alt = getAttr(node, "alt")?.trim();
        if (alt) parts.push(alt);
      }
      if (getAttr(node, "aria-hidden") === "true") return;
      for (const child of node.childNodes ?? []) {
        walk(child);
      }
      return;
    }
    if ("childNodes" in node && Array.isArray(node.childNodes)) {
      for (const child of node.childNodes) walk(child);
    }
  };
  for (const child of el.childNodes ?? []) walk(child);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function hasLabelChild(el: HtmlElement): boolean {
  const label = getAttr(el, "aria-label")?.trim();
  if (label) return true;
  const labelledBy = getAttr(el, "aria-labelledby")?.trim();
  if (labelledBy) return true;
  const title = getAttr(el, "title")?.trim();
  if (title) return true;
  return false;
}

function isRemoteOrDataUri(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("//") ||
    /^(https?|data|blob|mailto|tel|javascript):/i.test(trimmed)
  );
}

function stripQueryAndHash(raw: string): string {
  return raw.split("#")[0]?.split("?")[0]?.trim() ?? "";
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseColorLiteral(raw: string): RgbColor | null {
  const value = raw.trim().toLowerCase();
  const hex3 = /^#([0-9a-f]{3})$/i.exec(value);
  if (hex3?.[1]) {
    const h = hex3[1];
    return {
      r: Number.parseInt((h[0] ?? "0") + (h[0] ?? "0"), 16),
      g: Number.parseInt((h[1] ?? "0") + (h[1] ?? "0"), 16),
      b: Number.parseInt((h[2] ?? "0") + (h[2] ?? "0"), 16),
    };
  }
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value);
  if (hex6?.[1]) {
    const h = hex6[1];
    return {
      r: Number.parseInt(h.slice(0, 2), 16),
      g: Number.parseInt(h.slice(2, 4), 16),
      b: Number.parseInt(h.slice(4, 6), 16),
    };
  }
  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      value,
    );
  if (rgb) {
    const alpha = rgb[4] !== undefined ? Number.parseFloat(rgb[4]) : 1;
    if (alpha < 0.85) return null;
    return {
      r: Math.min(255, Number.parseInt(rgb[1] ?? "0", 10)),
      g: Math.min(255, Number.parseInt(rgb[2] ?? "0", 10)),
      b: Math.min(255, Number.parseInt(rgb[3] ?? "0", 10)),
    };
  }
  if (value === "white") return { r: 255, g: 255, b: 255 };
  if (value === "black") return { r: 0, g: 0, b: 0 };
  return null;
}

function relativeLuminance(rgb: RgbColor): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
  );
}

function contrastRatio(a: RgbColor, b: RgbColor): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVarRefs(
  value: string,
): Array<{ name: string; hasFallback: boolean }> {
  const refs: Array<{ name: string; hasFallback: boolean }> = [];
  const pattern = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(,)?/g;
  for (const match of value.matchAll(pattern)) {
    if (match[1]) {
      refs.push({ name: match[1], hasFallback: match[2] === "," });
    }
  }
  return refs;
}

function extractCssUrls(value: string): string[] {
  const urls: string[] = [];
  const pattern = /url\(\s*["']?([^"')]+?)["']?\s*\)/gi;
  for (const match of value.matchAll(pattern)) {
    if (match[1]) urls.push(match[1].trim());
  }
  return urls;
}

async function readScopedTextFile(
  scopeHandle: ExecutionScopeHandle,
  rawPath: string,
  signal?: AbortSignal,
): Promise<{ resolvedPath: string; content: string }> {
  signal?.throwIfAborted();
  const resolvedPath = await scopeHandle.resolvePath(rawPath, "read");
  signal?.throwIfAborted();

  let handle: FileHandle;
  try {
    handle = await open(resolvedPath, "r");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      throw new Error(`找不到目标原型文件：${rawPath}`);
    }
    throw error;
  }

  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`目标路径必须是普通文件，不能是目录：${rawPath}`);
    }
    if (info.size > MAX_DESIGN_FILE_BYTES) {
      throw new Error(`原型文件体积超过 5MB 上限：${rawPath}`);
    }
    if ((await scopeHandle.resolvePath(rawPath, "read")) !== resolvedPath) {
      throw new Error(`路径授权复验失败：${rawPath}`);
    }
    const content = (await handle.readFile()).toString("utf8");
    signal?.throwIfAborted();
    return { resolvedPath, content };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function verifyLocalAssetExists(
  scopeHandle: ExecutionScopeHandle,
  baseFileDir: string,
  assetRef: string,
): Promise<boolean> {
  const cleaned = stripQueryAndHash(assetRef);
  if (!cleaned) return true;
  const candidate = resolve(baseFileDir, cleaned);
  try {
    const resolved = await scopeHandle.resolvePath(candidate, "read");
    const handle = await open(resolved, "r");
    try {
      const info = await handle.stat();
      return info.isFile();
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch {
    return false;
  }
}

interface ParsedCssChunk {
  filePath: string;
  baseLine: number;
  cssText: string;
  allowOverflowWithoutMedia?: boolean;
}

function collectCssVariables(chunks: readonly ParsedCssChunk[]): {
  defined: Map<string, string>;
  parseErrors: Array<{ filePath: string; line: number; message: string }>;
} {
  const defined = new Map<string, string>();
  const parseErrors: Array<{
    filePath: string;
    line: number;
    message: string;
  }> = [];
  for (const chunk of chunks) {
    try {
      const root = postcss.parse(chunk.cssText);
      root.walkDecls((decl) => {
        if (decl.prop.startsWith("--")) {
          defined.set(decl.prop, decl.value.trim());
        }
      });
    } catch (error) {
      parseErrors.push({
        filePath: chunk.filePath,
        line: chunk.baseLine,
        message: `CSS 语法解析失败：${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return { defined, parseErrors };
}

function resolveColorWithTokens(
  rawValue: string,
  definedVars: Map<string, string>,
): RgbColor | null {
  const direct = parseColorLiteral(rawValue);
  if (direct) return direct;
  const varMatch = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(rawValue.trim());
  if (varMatch?.[1]) {
    const resolved = definedVars.get(varMatch[1]);
    if (resolved) return parseColorLiteral(resolved);
  }
  return null;
}

function insideResponsiveAtRule(decl: Declaration): boolean {
  let cursor: { type?: string; parent?: unknown } | undefined = decl.parent;
  while (cursor) {
    if (cursor.type === "atrule") {
      const atRule = cursor as AtRule;
      if (
        atRule.name.toLowerCase() === "media" &&
        /min-width/i.test(atRule.params)
      ) {
        return true;
      }
    }
    cursor = cursor.parent as { type?: string; parent?: unknown } | undefined;
  }
  return false;
}

async function analyzeCssChunks(input: {
  scopeHandle: ExecutionScopeHandle;
  chunks: readonly ParsedCssChunk[];
  definedVars: Map<string, string>;
  issues: DesignLintIssue[];
}): Promise<void> {
  const { scopeHandle, chunks, definedVars, issues } = input;

  for (const chunk of chunks) {
    let root: ReturnType<typeof postcss.parse>;
    try {
      root = postcss.parse(chunk.cssText);
    } catch {
      continue;
    }

    const declContainers: Array<{ decls: Declaration[] }> = [];
    root.walkRules((rule: Rule) => {
      const decls: Declaration[] = [];
      rule.each((node) => {
        if (node.type === "decl") decls.push(node);
      });
      declContainers.push({ decls });
    });
    // 内联 style="..." 没有外层 Rule，直接挂在 Root 下
    const rootDecls: Declaration[] = [];
    root.each((node) => {
      if (node.type === "decl") rootDecls.push(node);
    });
    if (rootDecls.length > 0) {
      declContainers.push({ decls: rootDecls });
    }

    for (const container of declContainers) {
      let fgDecl: Declaration | undefined;
      let bgDecl: Declaration | undefined;
      let hasMaxWidth100 = false;

      for (const decl of container.decls) {
        const prop = decl.prop.toLowerCase();
        if (prop === "color") fgDecl = decl;
        if (prop === "background-color" || prop === "background") bgDecl = decl;
        if (prop === "max-width" && /100%|100vw/i.test(decl.value)) {
          hasMaxWidth100 = true;
        }
      }

      if (fgDecl && bgDecl) {
        const fg = resolveColorWithTokens(fgDecl.value, definedVars);
        const bg = resolveColorWithTokens(bgDecl.value, definedVars);
        if (fg && bg) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) {
            const line =
              chunk.baseLine + ((fgDecl.source?.start?.line ?? 1) - 1);
            issues.push({
              rule: "low-contrast",
              severity: ratio < 3.0 ? "error" : "warning",
              filePath: chunk.filePath,
              line,
              message: `文本与背景对比度仅 ${ratio.toFixed(2)}:1（建议至少 4.5:1）：color=${fgDecl.value}, ${bgDecl.prop}=${bgDecl.value}`,
            });
          }
        }
      }

      for (const decl of container.decls) {
        const prop = decl.prop.toLowerCase();
        const line = chunk.baseLine + ((decl.source?.start?.line ?? 1) - 1);

        // 1) 未定义 CSS 变量检查
        for (const ref of extractCssVarRefs(decl.value)) {
          if (!definedVars.has(ref.name)) {
            issues.push({
              rule: "undefined-css-var",
              severity: ref.hasFallback ? "warning" : "error",
              filePath: chunk.filePath,
              line,
              message: `引用了未定义的 CSS 变量 ${ref.name}${ref.hasFallback ? "（已提供兜底值）" : ""}`,
              snippet: `${decl.prop}: ${decl.value}`,
            });
          }
        }

        // 2) 固定大像素宽度溢出风险（无 max-width: 100% 且不在 min-width 媒体查询内）
        if (
          (prop === "width" || prop === "min-width") &&
          !hasMaxWidth100 &&
          !insideResponsiveAtRule(decl)
        ) {
          const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(decl.value.trim());
          if (pxMatch?.[1] && Number.parseFloat(pxMatch[1]) > 480) {
            issues.push({
              rule: "hardcoded-overflow",
              severity: "warning",
              filePath: chunk.filePath,
              line,
              message: `存在固定大宽度 ${prop}: ${decl.value}，小屏设备可能横向溢出（建议改用 max-width: 100% 或流式单位）`,
              snippet: `${decl.prop}: ${decl.value}`,
            });
          }
        }

        // 3) CSS url(...) 引用资源校验
        const baseDir = dirname(chunk.filePath);
        for (const urlRef of extractCssUrls(decl.value)) {
          if (isRemoteOrDataUri(urlRef)) continue;
          const exists = await verifyLocalAssetExists(
            scopeHandle,
            baseDir,
            urlRef,
          );
          if (!exists) {
            issues.push({
              rule: "broken-image-src",
              severity: "error",
              filePath: chunk.filePath,
              line,
              message: `CSS 引用的本地资源不存在或超出授权目录：${urlRef}`,
            });
          }
        }
      }
    }
  }
}

/** 创建 Design 工作室服务：提供 HTML/CSS 原型静态质量预检工具。 */
export function createDesignStudioService(): DesignStudioService {
  return {
    async lint(scopeHandle, input, signal) {
      const rawPath = input.filePath.trim();
      if (!rawPath) {
        throw new Error("file_path 不能为空。");
      }
      if (!scopeHandle) {
        throw new Error(
          "design_lint 必须绑定有效的 Task 执行作用域（scopeHandle）。",
        );
      }
      const ext = extname(rawPath).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        throw new Error(
          `design_lint 仅支持 .html / .htm / .css 文件，当前为：${ext || "未知"}`,
        );
      }

      const mainFile = await readScopedTextFile(scopeHandle, rawPath, signal);
      const issues: DesignLintIssue[] = [];
      const checkedFiles: string[] = [mainFile.resolvedPath];
      const cssChunks: ParsedCssChunk[] = [];

      if (input.tokensPath?.trim()) {
        const tokensFile = await readScopedTextFile(
          scopeHandle,
          input.tokensPath.trim(),
          signal,
        );
        checkedFiles.push(tokensFile.resolvedPath);
        cssChunks.push({
          filePath: tokensFile.resolvedPath,
          baseLine: 1,
          cssText: tokensFile.content,
        });
      }

      if (ext === ".css") {
        cssChunks.push({
          filePath: mainFile.resolvedPath,
          baseLine: 1,
          cssText: mainFile.content,
        });
      } else {
        const document = parse(mainFile.content, {
          sourceCodeLocationInfo: true,
        });
        const baseDir = dirname(mainFile.resolvedPath);
        let headLine = 1;
        let hasViewportWithDeviceWidth = false;
        const labelForIds = new Set<string>();
        const allElements: Array<{
          el: HtmlElement;
          inLabel: boolean;
        }> = [];

        const walk = (node: HtmlNode, inLabel: boolean) => {
          if (isElement(node)) {
            const tag = node.tagName.toLowerCase();
            if (tag === "head") {
              headLine = node.sourceCodeLocation?.startLine ?? 1;
            }
            if (tag === "label") {
              const forId = getAttr(node, "for")?.trim();
              if (forId) labelForIds.add(forId);
            }
            allElements.push({ el: node, inLabel });
            const nextInLabel = inLabel || tag === "label";
            for (const child of node.childNodes ?? []) {
              walk(child, nextInLabel);
            }
            return;
          }
          if ("childNodes" in node && Array.isArray(node.childNodes)) {
            for (const child of node.childNodes) {
              walk(child, inLabel);
            }
          }
        };
        walk(document, false);

        for (const { el, inLabel } of allElements) {
          const tag = el.tagName.toLowerCase();
          const line = el.sourceCodeLocation?.startLine ?? 1;
          const column = el.sourceCodeLocation?.startCol;

          if (
            tag === "meta" &&
            getAttr(el, "name")?.toLowerCase() === "viewport"
          ) {
            const content = getAttr(el, "content") ?? "";
            if (/width\s*=\s*device-width/i.test(content)) {
              hasViewportWithDeviceWidth = true;
            }
          }

          if (tag === "style") {
            const textNode = el.childNodes.find(
              (child) => "value" in child && typeof child.value === "string",
            );
            const cssText =
              textNode && "value" in textNode ? textNode.value : "";
            const contentLine =
              el.sourceCodeLocation?.startTag?.endLine ?? line;
            if (cssText.trim()) {
              cssChunks.push({
                filePath: mainFile.resolvedPath,
                baseLine: contentLine,
                cssText,
              });
            }
          }

          if (tag === "link") {
            const rel = (getAttr(el, "rel") ?? "").toLowerCase();
            const href = getAttr(el, "href");
            if (rel.split(/\s+/).includes("stylesheet") && href) {
              if (!isRemoteOrDataUri(href)) {
                const cleaned = stripQueryAndHash(href);
                const candidate = resolve(baseDir, cleaned);
                // 已读过的样式表直接跳过：重复 <link> 不重复读盘，也不重复解析
                if (!checkedFiles.includes(candidate)) {
                  try {
                    const linked = await readScopedTextFile(
                      scopeHandle,
                      candidate,
                      signal,
                    );
                    if (!checkedFiles.includes(linked.resolvedPath)) {
                      checkedFiles.push(linked.resolvedPath);
                    }
                    cssChunks.push({
                      filePath: linked.resolvedPath,
                      baseLine: 1,
                      cssText: linked.content,
                    });
                  } catch {
                    issues.push({
                      rule: "broken-stylesheet-href",
                      severity: "error",
                      filePath: mainFile.resolvedPath,
                      line,
                      ...(column !== undefined ? { column } : {}),
                      message: `样式表链接失效或超出授权目录：${href}`,
                    });
                  }
                }
              }
            }
          }

          const inlineStyle = getAttr(el, "style");
          if (inlineStyle?.trim()) {
            cssChunks.push({
              filePath: mainFile.resolvedPath,
              baseLine: line,
              cssText: inlineStyle,
            });
          }

          if (tag === "img") {
            if (!hasAttr(el, "alt")) {
              issues.push({
                rule: "missing-img-alt",
                severity: "error",
                filePath: mainFile.resolvedPath,
                line,
                ...(column !== undefined ? { column } : {}),
                message: '<img> 缺少 alt 属性（装饰性图片请显式使用 alt=""）',
              });
            }
            const src = getAttr(el, "src");
            if (src !== undefined && !isRemoteOrDataUri(src)) {
              const ok = await verifyLocalAssetExists(
                scopeHandle,
                baseDir,
                src,
              );
              if (!ok) {
                issues.push({
                  rule: "broken-image-src",
                  severity: "error",
                  filePath: mainFile.resolvedPath,
                  line,
                  ...(column !== undefined ? { column } : {}),
                  message: `图片资源路径不存在或超出授权目录：${src}`,
                });
              }
            }
          }

          if (tag === "button") {
            const visible = extractVisibleText(el);
            if (!visible && !hasLabelChild(el)) {
              issues.push({
                rule: "empty-interactive-button",
                severity: "error",
                filePath: mainFile.resolvedPath,
                line,
                ...(column !== undefined ? { column } : {}),
                message:
                  "<button> 为空交互按钮，缺少可读文本或 aria-label/title 标注",
              });
            }
          }

          if (tag === "a" && hasAttr(el, "href")) {
            const href = (getAttr(el, "href") ?? "").trim();
            const visible = extractVisibleText(el);
            if (!visible && !hasLabelChild(el)) {
              issues.push({
                rule: "missing-control-label",
                severity: "error",
                filePath: mainFile.resolvedPath,
                line,
                ...(column !== undefined ? { column } : {}),
                message: "<a> 链接缺少可读文本或 aria-label/title 无障碍说明",
              });
            }
            if (href === "#" || /^javascript:\s*void\(0\)/i.test(href)) {
              issues.push({
                rule: "empty-interactive-button",
                severity: "warning",
                filePath: mainFile.resolvedPath,
                line,
                ...(column !== undefined ? { column } : {}),
                message: `链接使用了空占位地址 (${href})，请替换为真实路由或显式交互按钮`,
              });
            }
          }

          if (
            getAttr(el, "role") === "button" &&
            tag !== "button" &&
            !extractVisibleText(el) &&
            !hasLabelChild(el)
          ) {
            issues.push({
              rule: "empty-interactive-button",
              severity: "error",
              filePath: mainFile.resolvedPath,
              line,
              ...(column !== undefined ? { column } : {}),
              message: 'role="button" 元素缺少可读文本或 aria-label/title 标注',
            });
          }

          if (tag === "input" || tag === "select" || tag === "textarea") {
            const inputType = (getAttr(el, "type") ?? "text").toLowerCase();
            if (
              tag === "input" &&
              (inputType === "hidden" ||
                inputType === "submit" ||
                inputType === "button" ||
                inputType === "reset")
            ) {
              continue;
            }
            const id = getAttr(el, "id")?.trim();
            const hasAssociatedLabel =
              inLabel ||
              (id !== undefined && id.length > 0 && labelForIds.has(id));
            if (!hasAssociatedLabel && !hasLabelChild(el)) {
              issues.push({
                rule: "missing-control-label",
                severity: "warning",
                filePath: mainFile.resolvedPath,
                line,
                ...(column !== undefined ? { column } : {}),
                message: `<${tag}> 表单控件缺少关联 <label> 或 aria-label 属性`,
              });
            }
          }
        }

        if (!hasViewportWithDeviceWidth) {
          issues.push({
            rule: "missing-viewport-meta",
            severity: "error",
            filePath: mainFile.resolvedPath,
            line: headLine,
            message:
              '缺少响应式视口声明：请在 <head> 添加 <meta name="viewport" content="width=device-width, initial-scale=1.0">',
          });
        }
      }

      const { defined } = collectCssVariables(cssChunks);
      await analyzeCssChunks({
        scopeHandle,
        chunks: cssChunks,
        definedVars: defined,
        issues,
      });

      issues.sort(
        (a, b) =>
          a.filePath.localeCompare(b.filePath) ||
          a.line - b.line ||
          a.rule.localeCompare(b.rule),
      );

      let errors = 0;
      let warnings = 0;
      let infos = 0;
      for (const issue of issues) {
        if (issue.severity === "error") errors += 1;
        else if (issue.severity === "warning") warnings += 1;
        else infos += 1;
      }

      return {
        filePath: mainFile.resolvedPath,
        passed: errors === 0,
        checkedFiles,
        summary: { errors, warnings, infos },
        issues,
      };
    },
  };
}
