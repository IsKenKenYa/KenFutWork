import {
  type LspDiagnostic,
  LspError,
  type LspHoverResult,
  type LspLocation,
  type LspRange,
  type LspSymbol,
} from "./types.js";

/**
 * 纯协议翻译层：把语言服务器返回的未知 wire 数据规范化为能力缝的
 * 结果类型。这里不做 I/O、不持有进程状态，结构异常的响应直接抛
 * `LspError`，避免把不可信字段传给模型。
 */

/** 本客户端读取的 `ServerCapabilities` 子集；其余字段忽略。 */
export interface ServerCapabilities {
  positionEncoding?: unknown;
  definitionProvider?: unknown;
  referencesProvider?: unknown;
  hoverProvider?: unknown;
  documentSymbolProvider?: unknown;
  workspaceSymbolProvider?: unknown;
}

export function initializeCapabilities(result: unknown): ServerCapabilities {
  if (result === null || typeof result !== "object")
    throw protocolError("语言服务器 initialize 结果不是对象。");
  const capabilities = (result as Record<string, unknown>).capabilities;
  if (capabilities === null || typeof capabilities !== "object")
    throw protocolError("语言服务器 initialize 结果没有 capabilities 对象。");
  return capabilities as ServerCapabilities;
}

/** 位置编码必须是 UTF-16；其他编码会让行列坐标失效。 */
export function negotiatePositionEncoding(encoding: unknown): void {
  if (encoding === undefined || encoding === "utf-16") return;
  throw new LspError(
    "unsupported_operation",
    `语言服务器要求不支持的字符位置编码 ${String(encoding)}；本客户端只支持 utf-16。`,
  );
}

/** capability 为 true 或选项对象都表示支持；false/缺失表示不支持。 */
export function supportsCapability(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "boolean") return value;
  return true;
}

export function normalizeLocations(payload: unknown): LspLocation[] {
  if (payload === undefined)
    throw protocolError("语言服务器导航结果缺少 result。");
  if (payload === null) return [];
  const elements = Array.isArray(payload) ? payload : [payload];
  return elements.map((element) => {
    if (element === null || typeof element !== "object")
      throw protocolError("语言服务器导航结果包含非对象条目。");
    const record = element as Record<string, unknown>;
    if (
      typeof record.targetUri === "string" &&
      isRange(record.targetSelectionRange)
    ) {
      const link = record as {
        targetUri: string;
        targetSelectionRange: LspRange;
      };
      return { uri: link.targetUri, range: toRange(link.targetSelectionRange) };
    }
    if (typeof record.uri === "string" && isRange(record.range)) {
      return { uri: record.uri, range: toRange(record.range as LspRange) };
    }
    throw protocolError(
      "语言服务器导航结果既不是 Location 也不是 LocationLink。",
    );
  });
}

export function normalizeHover(payload: unknown): LspHoverResult | null {
  if (payload === undefined)
    throw protocolError("语言服务器的悬停结果缺少 result。");
  if (payload === null) return null;
  if (typeof payload !== "object")
    throw protocolError("语言服务器的悬停结果不是对象。");
  const record = payload as Record<string, unknown>;
  const contents = renderHoverContents(record.contents);
  if (contents === "") return null;
  if (record.range === undefined) return { contents };
  if (!isRange(record.range))
    throw protocolError("语言服务器的悬停结果包含无效范围。");
  return { contents, range: toRange(record.range as LspRange) };
}

function renderHoverContents(contents: unknown): string {
  if (contents === undefined || contents === null)
    throw protocolError("语言服务器的悬停结果没有 contents。");
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents))
    return contents.map((value) => renderMarkedString(value)).join("\n\n");
  if (typeof contents !== "object")
    throw protocolError("语言服务器的悬停 contents 形状无法识别。");
  const record = contents as Record<string, unknown>;
  if (
    (record.kind === "markdown" || record.kind === "plaintext") &&
    typeof record.value === "string"
  )
    return record.value;
  if (typeof record.language === "string" && typeof record.value === "string")
    return renderMarkedString(record);
  throw protocolError("语言服务器的悬停 contents 形状无法识别。");
}

function renderMarkedString(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>).language === "string" &&
    typeof (value as Record<string, unknown>).value === "string"
  ) {
    const record = value as { language: string; value: string };
    return `\`\`\`${record.language}\n${record.value}\n\`\`\``;
  }
  throw protocolError("语言服务器的悬停 MarkedString 形状无法识别。");
}

/**
 * 同时规范化 `DocumentSymbol[]`（层级符号）与 `SymbolInformation[]`
 * （扁平符号）。层级符号的子项带父符号名作为 containerName。
 */
export function normalizeSymbols(
  payload: unknown,
  documentUri?: string,
): LspSymbol[] {
  if (payload === undefined || payload === null) return [];
  if (!Array.isArray(payload))
    throw protocolError("语言服务器的符号结果不是数组。");
  const symbols: LspSymbol[] = [];
  for (const element of payload) {
    if (element === null || typeof element !== "object")
      throw protocolError("语言服务器的符号结果包含非对象条目。");
    const record = element as Record<string, unknown>;
    if (typeof record.name !== "string")
      throw protocolError("语言服务器的符号结果缺少 name。");
    const kind = symbolKind(record.kind);
    if (isRange(record.selectionRange)) {
      if (!documentUri)
        throw protocolError(
          "语言服务器的工作区符号返回了缺少文档位置的层级符号。",
        );
      addDocumentSymbol(
        symbols,
        {
          name: record.name,
          kind,
          selectionRange: record.selectionRange as LspRange,
          ...(Array.isArray(record.children)
            ? { children: record.children }
            : {}),
        },
        undefined,
        documentUri,
      );
      continue;
    }
    const location = record.location;
    if (location === null || typeof location !== "object")
      throw protocolError("语言服务器的符号结果缺少 location。");
    const located = location as Record<string, unknown>;
    if (typeof located.uri !== "string")
      throw protocolError("语言服务器的符号 location 缺少 uri。");
    const range = isRange(located.range)
      ? toRange(located.range as LspRange)
      : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    symbols.push({
      name: record.name,
      kind,
      kindName: symbolKindName(kind),
      ...(typeof record.containerName === "string"
        ? { containerName: record.containerName }
        : {}),
      location: { uri: located.uri, range },
    });
  }
  return symbols;
}

function addDocumentSymbol(
  output: LspSymbol[],
  symbol: {
    name: string;
    kind: number;
    selectionRange: LspRange;
    children?: unknown[];
  },
  containerName: string | undefined,
  documentUri: string,
): void {
  output.push({
    name: symbol.name,
    kind: symbol.kind,
    kindName: symbolKindName(symbol.kind),
    ...(containerName ? { containerName } : {}),
    location: { uri: documentUri, range: toRange(symbol.selectionRange) },
  });
  const children = symbol.children ?? [];
  for (const child of children) {
    if (child === null || typeof child !== "object")
      throw protocolError("语言服务器文档符号的子项不是对象。");
    const record = child as Record<string, unknown>;
    if (typeof record.name !== "string" || !isRange(record.selectionRange))
      throw protocolError("语言服务器文档符号的子项缺少 name 或范围。");
    addDocumentSymbol(
      output,
      {
        name: record.name,
        kind: symbolKind(record.kind),
        selectionRange: record.selectionRange as LspRange,
        ...(Array.isArray(record.children)
          ? { children: record.children }
          : {}),
      },
      symbol.name,
      documentUri,
    );
  }
}

export function normalizeDiagnostics(
  uri: string,
  diagnostics: readonly unknown[],
): LspDiagnostic[] {
  return diagnostics.map((element) => {
    if (element === null || typeof element !== "object")
      throw protocolError("语言服务器的诊断结果包含非对象条目。");
    const record = element as Record<string, unknown>;
    if (typeof record.message !== "string")
      throw protocolError("语言服务器的诊断结果缺少 message。");
    if (!isRange(record.range))
      throw protocolError("语言服务器的诊断结果包含无效范围。");
    const severity =
      typeof record.severity === "number" &&
      Number.isInteger(record.severity) &&
      record.severity >= 1 &&
      record.severity <= 4
        ? record.severity
        : 0;
    return {
      uri,
      range: toRange(record.range as LspRange),
      severity,
      severityName: diagnosticSeverityName(severity),
      message: record.message,
      ...(typeof record.source === "string" ? { source: record.source } : {}),
      ...(typeof record.code === "string" || typeof record.code === "number"
        ? { code: String(record.code) }
        : {}),
    };
  });
}

function symbolKind(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: "File",
  2: "Module",
  3: "Namespace",
  4: "Package",
  5: "Class",
  6: "Method",
  7: "Property",
  8: "Field",
  9: "Constructor",
  10: "Enum",
  11: "Interface",
  12: "Function",
  13: "Variable",
  14: "Constant",
  15: "String",
  16: "Number",
  17: "Boolean",
  18: "Array",
  19: "Object",
  20: "Key",
  21: "Null",
  22: "EnumMember",
  23: "Struct",
  24: "Event",
  25: "Operator",
  26: "TypeParameter",
};

export function symbolKindName(kind: number): string {
  return SYMBOL_KIND_NAMES[kind] ?? "Unknown";
}

export function diagnosticSeverityName(severity: number): string {
  switch (severity) {
    case 1:
      return "错误";
    case 2:
      return "警告";
    case 3:
      return "信息";
    case 4:
      return "提示";
    default:
      return "未分级";
  }
}

function toRange(range: LspRange): LspRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function isRange(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const range = value as Record<string, unknown>;
  return isPosition(range.start) && isPosition(range.end);
}

function isPosition(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const position = value as Record<string, unknown>;
  return isCoordinate(position.line) && isCoordinate(position.character);
}

function isCoordinate(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function protocolError(message: string): LspError {
  return new LspError("protocol_error", message);
}
