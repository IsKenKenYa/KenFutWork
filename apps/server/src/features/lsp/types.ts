import type { ExecutionScopeHandle } from "../execution/scope-service.js";

/**
 * LSP 代码智能能力缝的词汇表：Service Definition（本文件）、Provider
 * （`service.ts` + `providers.ts`）与 Consumer（`plugin.ts` / `tool.ts`）。
 *
 * 位置与范围遵循 LSP 协议：行与字符都从 0 开始、按 UTF-16 代码单元计数；
 * 模型可见的一基计数只由工具层转换。这里不暴露 JSON-RPC、进程控制或文档
 * 同步接口，只给出语义查询与结果形状。
 */

/** 外部插件注册额外语言服务器的能力 key（值为 `LspServerProvider`）。 */
export const LSP_LANGUAGE_PROVIDER_CAPABILITY = "lsp-language-provider";

/** LSP 服务本身在能力注册表中的 key（值为 `LspService`）。 */
export const LSP_SERVICE_CAPABILITY = "lsp-service";

/** 本插件的 stdio 服务贡献者 id。 */
export const LSP_STDIO_SERVICE_ID = "stdio";

export type LspErrorCode =
  | "invalid_provider"
  | "unsupported_language"
  | "server_missing"
  | "unsupported_operation"
  | "invalid_position"
  | "invalid_query"
  | "document_too_large"
  | "document_unreadable"
  | "request_timeout"
  | "server_error"
  | "server_exited"
  | "spawn_failed"
  | "transport"
  | "protocol_error"
  | "closed";

/** 代码智能失败：消息直接可读，工具层原样交给模型。 */
export class LspError extends Error {
  constructor(
    readonly code: LspErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LspError";
  }
}

/** 一条候选语言服务器启动配置；按顺序探测，先命中先使用。 */
export interface LspServerCommand {
  /** 可执行名称（默认查 PATH；`preferWorkspaceBin` 为真时，PATH 找不到后再回退工作目录 node_modules/.bin）或绝对路径。 */
  command: string;
  args: readonly string[];
  /** 缺失时展示的中文安装方法。 */
  installHint: string;
  /** 是否允许在 PATH 找不到时回退项目内安装的程序；只对 npm 安装实现的服务器开启，只读 Task 不启用。 */
  preferWorkspaceBin?: boolean;
  /** 仅传给该语言服务器的额外环境变量。 */
  env?: Readonly<Record<string, string>>;
}

/**
 * 语言服务器注册项。内置四种在 `providers.ts`；外部插件经
 * `ctx.capabilities.register(LSP_LANGUAGE_PROVIDER_CAPABILITY, ...)` 增加。
 */
export interface LspServerProvider {
  /** 稳定 id（能力注册表内唯一）。 */
  id: string;
  /**
   * 服务器进程的语言分组：同一 Task 主目录与同一 languageId 共用一个进程。
   * 同一服务器覆盖多种文件语言时（TypeScript / JavaScript）只填一个分组值。
   */
  languageId: string;
  /** 中文显示名，用于缺失提示。 */
  displayName: string;
  /** 小写带前导点的扩展名 → `didOpen` 时使用的 LSP languageId。 */
  extensionToLanguage: Readonly<Record<string, string>>;
  commands: readonly LspServerCommand[];
  /** 原样传给 `initialize` 的 initializationOptions。 */
  initializationOptions?: unknown;
}

/** 零基 UTF-16 位置，与 LSP 协议一致。 */
export interface LspPosition {
  line: number;
  character: number;
}

/** 零基 UTF-16 半开区间 `[start, end)`。 */
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** 一处已解析位置：目标文档 URI 与其中范围。 */
export interface LspLocation {
  uri: string;
  range: LspRange;
}

/** 规范化后的悬停文档；位置没有内容时返回 null。 */
export interface LspHoverResult {
  contents: string;
  range?: LspRange;
}

/** 文档符号或工作区符号的一条结果。 */
export interface LspSymbol {
  name: string;
  /** LSP SymbolKind 数值。 */
  kind: number;
  /** SymbolKind 的可读名称。 */
  kindName: string;
  containerName?: string;
  /** 符号的选择范围（`DocumentSymbol.selectionRange` 或 `SymbolInformation.location`）。 */
  location: LspLocation;
}

/** 一条编译诊断。 */
export interface LspDiagnostic {
  uri: string;
  range: LspRange;
  /** LSP DiagnosticSeverity：1 错误、2 警告、3 信息、4 提示；0 表示服务器未分级。 */
  severity: number;
  severityName: string;
  message: string;
  source?: string;
  code?: string;
}

/** 诊断查询结果：`pending` 表示等待窗口内没有收到本次同步对应的新推送。 */
export interface LspDiagnosticsResult {
  diagnostics: LspDiagnostic[];
  pending: boolean;
}

/** 以真实 Task 执行句柄定位文件；路径校验只走 `scopeHandle.resolvePath`。 */
export interface LspFileTarget {
  scopeHandle: ExecutionScopeHandle;
  /** 相对 Task 主目录的路径或授权目录内的绝对路径。 */
  filePath: string;
  /** 是否允许执行工作区内的语言服务器二进制；plan / 只读模式必须为 false。 */
  allowWorkspaceBin?: boolean;
}

/** 以 Task 主目录为工作区，不绑定单个文件。 */
export interface LspWorkspaceTarget {
  scopeHandle: ExecutionScopeHandle;
  /** 是否允许执行工作区内的语言服务器二进制；plan / 只读模式必须为 false。 */
  allowWorkspaceBin?: boolean;
}

/**
 * LSP 代码智能 Service Definition：只读语义查询与生命周期关闭。
 * Provider 负责进程、握手、文档同步与结果规范化；Consumer 不接触协议细节。
 */
export interface LspService {
  /** 定义跳转；返回空数组表示没有结果。 */
  definition(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspLocation[]>;
  /** 引用查询（始终包含声明位置）。 */
  references(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspLocation[]>;
  /** 类型文档；位置没有内容时返回 null。 */
  hover(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspHoverResult | null>;
  /** 当前文件的符号树，子符号带 containerName 扁平化返回。 */
  documentSymbols(
    target: LspFileTarget,
    signal?: AbortSignal,
  ): Promise<LspSymbol[]>;
  /** 工作区符号搜索；复用该主目录已启动的服务器，没有则选择首个可用服务器。 */
  workspaceSymbols(
    target: LspWorkspaceTarget,
    query: string,
    signal?: AbortSignal,
  ): Promise<LspSymbol[]>;
  /** 最近一次文本诊断推送；`pending` 为真时内容可能不是最新。 */
  diagnostics(
    target: LspFileTarget,
    signal?: AbortSignal,
  ): Promise<LspDiagnosticsResult>;
  /** 关闭全部语言服务器；插件卸载与进程退出时调用。 */
  close(): Promise<void>;
}
