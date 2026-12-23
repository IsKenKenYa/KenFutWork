import type { BrowserViewportSize } from "./browser-use/command-metadata.js";
import type {
  CuaAccessibilitySettingsResult,
  OpenCuaPermissionOnboardingOptions,
  PrepareCuaHelperPermissionDragResult,
} from "./cuaAccessibilitySettings.js";
import type {
  LoadCliMcpFromUserDirectoryRequest,
  LoadCliMcpFromUserDirectoryResult,
  MigrateLegacyCommonMcpRequest,
  MigrateLegacyCommonMcpResult,
  SaveCliMcpToUserDirectoryRequest,
} from "./mcp.js";
import type { OAuthStateRegistration } from "./oauth.js";
import type { AppSettings, Locale } from "./protocol.js";
/* eslint-disable max-lines -- 跨端 platform contract 集中声明 renderer 能力；OAuth 与 browser lifecycle 必须保持 desktop/web 类型合同，本 MR 不拆分平台边界。 */
import type {
  DockerConnectOptions,
  RemoteTarget,
  SSHConnectOptions,
  WSLConnectOptions,
} from "./remoteTarget.js";
import type {
  RendererActionTraceBatchV1,
  RendererActionTraceConfigV1,
} from "./rendererActionTrace.js";
import type {
  ArmsCustomEventPayload,
  RendererTelemetryEventPayload,
} from "./telemetry.js";
import type {
  PostUpdateReleaseNotesPayload,
  UpdateCheckResultPayload,
  UpdateStatePayload,
} from "./update.js";
import type { RendererHeapSample } from "./validation.js";
import type { ConversationWorkContext } from "./zcode-protocol-v4/work-context.js";

export type {
  PostUpdateReleaseNotesPayload,
  UpdateCheckResultPayload,
  UpdateStatePayload,
} from "./update.js";

export interface TaskNotificationPayload {
  taskId: string;
  status:
    | "completed"
    | "failed"
    | "permission_request"
    | "elicitation_request"
    | "feedback_update";
  requestId?: string;
  title: string;
  body: string;
}

/** Main 将一次能够定位真实 tab 的 browser-use 操作投递给其 origin renderer。 */
export interface BrowserViewOperationPayload {
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  tabId: string;
  browserId: string;
  browserGeneration: number;
  /** 当前模型命令会打开、激活或改变 Browser 布局，renderer 应重建 resize observation baseline。 */
  resetsResizeBaseline?: boolean;
}

export type BrowserTabResidencyState =
  | "live-visible"
  | "live-background"
  | "suspend-pending"
  | "suspended"
  | "restoring";

/** 仅用于创建尚未提交首个 navigation entry 的 residency restore guest。 */
export const BROWSER_VIEW_RESTORE_BOOTSTRAP_URL =
  "zcode-browser-restore://pending";

/** Renderer 上报 tab shell 的展示事实；windowId 必须由 main 绑定可信 IPC sender。 */
export interface BrowserViewResidencyReportPayload {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  selected: boolean;
  visible: boolean;
  currentTask: boolean;
  loading: boolean;
  restoreUrl?: string | null;
  title?: string | null;
  faviconUrl?: string | null;
}

export interface BrowserViewResidencyTransitionPayload {
  tabId: string;
  workspaceKey: string;
  remoteSessionId: string | undefined;
  sessionId: string;
  browserId: string;
  browserGeneration: number;
  generation: number;
  residency: Extract<
    BrowserTabResidencyState,
    "live-visible" | "live-background" | "suspended" | "restoring"
  >;
}

export interface BrowserViewCloseTabRequest {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
}

export const LOCAL_MEDIA_PREVIEW_SCHEME = "zcode-media";

export function buildLocalMediaPreviewUrl(path: string): string {
  const url = new URL(`${LOCAL_MEDIA_PREVIEW_SCHEME}://local/preview`);
  url.searchParams.set("path", path);
  return url.toString();
}

/**
 * main→renderer 的关闭通知。
 *
 * 旧 payload 只有 tabId，renderer 只能在“当前活跃 workspace”的 side pane 状态里查找；
 * 用户已切到别的 workspace 时通知会被静默丢弃，原 workspace 的持久化状态里留下关不掉的幽灵 tab。
 * 带上 owner scope 后，renderer 可以直接定位到对应 workspace 的 side pane 内存删除该 tab。
 * scope 字段可缺省：recovery-orphan 等内部路径只有 tabId，renderer 此时退回“仅当前 workspace”语义。
 */
export interface BrowserViewCloseTabNotification {
  tabId: string;
  workspaceKey?: string;
  remoteSessionId?: string;
  sessionId?: string;
  reason?: "recovery-orphan";
}

/** 跨重启先恢复 logical shell；renderer 初始不得一次 mount 全部 guest。 */
export interface BrowserViewRestoredTabShell {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  browserId: string;
  browserGeneration: number;
  origin: "agent" | "user";
  restoreUrl: string | null;
  title: string | null;
  faviconUrl: string | null;
  openedAt: number;
  lastSelectedAt: number | null;
}

export interface BrowserViewRestoreTabsRequest {
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId?: string;
}

/** Main 将 Agent viewport 变更定向投递给目标 tab 的 origin renderer。 */
export interface BrowserViewViewportChangedPayload
  extends BrowserViewOperationPayload {
  viewport: BrowserViewportSize | null;
}

// 旧默认预算 1500ms 在慢机器或后台窗口中不足以等待连续稳定帧；main 与 renderer
// 共用这个默认值，并由 prepare payload 传递实际覆盖值，避免两端 deadline 再次漂移。
export const BROWSER_SCREENSHOT_SURFACE_PREPARE_TIMEOUT_MS = 3_000;

/** 截图/录制握手对 renderer 预览比例的瞬时要求；缺失时沿用用户当前预览。 */
export type BrowserViewSurfaceScaleMode = "current" | "unscaled";

/** Main 请求 owner renderer 在截图前准备后台 guest 合成表面。 */
export interface BrowserViewScreenshotSurfacePreparePayload
  extends BrowserViewOperationPayload {
  requestId: string;
  webContentsId: number;
  viewport: BrowserViewportSize;
  /** 自然 viewport 不使用 metrics 的 guest 布局补偿；缺失时保持原仿真行为（含录制）。 */
  viewportMode?: "natural" | "emulated";
  /** `unscaled` 只在 lease 生命周期内强制真实 100% surface，不写回用户的 Fit/固定比例。 */
  surfaceScaleMode?: BrowserViewSurfaceScaleMode;
  /** Main 当前实际使用的 prepare 超时；旧 payload 缺失时 renderer 回退到共享默认值。 */
  timeoutMs?: number;
}

/** Owner renderer 确认目标 guest 的逻辑 viewport 与原生预览 surface 比例均已稳定。 */
export interface BrowserViewScreenshotSurfaceReadyPayload
  extends BrowserViewScreenshotSurfacePreparePayload {
  surfaceScale: number;
}

/** Main 通知 owner renderer 释放临时后台截图合成表面。 */
export type BrowserViewScreenshotSurfaceReleasePayload = Omit<
  BrowserViewScreenshotSurfacePreparePayload,
  "viewport" | "viewportMode" | "surfaceScaleMode" | "timeoutMs"
>;

export type BrowserGuestAttachRejectReason =
  | "not-found"
  | "destroyed"
  | "not-webview"
  | "closed"
  | "window-mismatch"
  | "workspace-mismatch"
  | "session-mismatch"
  | "remote-session-mismatch"
  | "residency-suspended"
  | "residency-generation-mismatch";

/** Renderer 上报 guest 后 main 返回的绑定结果；拒绝不能再被伪装成无返回的 ready timeout。 */
export type BrowserGuestAttachResult =
  | { ok: true; guestGeneration: number }
  | {
      ok: false;
      reason: BrowserGuestAttachRejectReason;
      recoveryRequested: boolean;
    };

/** 已安装的编辑器/终端信息 */
export interface EditorInfo {
  /** 编辑器标识 (e.g. "vscode", "zed", "terminal") */
  id: string;
  /** 显示名 */
  name: string;
  /** 图标 base64 data URL */
  iconDataUrl: string;
}

export interface ApplicationIconInfo {
  iconDataUrl: string;
}

export type ApplicationIconLocator =
  | { kind: "darwin-bundle-id"; value: string }
  | { kind: "windows-executable-path"; value: string }
  | { kind: "windows-aumid"; value: string };

export interface ApplicationIconRequest {
  locators: ApplicationIconLocator[];
}

export type OpenInEditorRemoteTarget =
  | Pick<
      SSHConnectOptions,
      "kind" | "host" | "port" | "username" | "sshConfigAlias"
    >
  | Pick<WSLConnectOptions, "kind" | "distro" | "user">
  | Pick<DockerConnectOptions, "kind" | "container">;

export interface OpenInEditorOptions {
  remoteTarget?: OpenInEditorRemoteTarget;
  workspaceIdentity?: string;
  pathKind?: "file" | "directory";
}

export interface CreateTempTextAttachmentRequest {
  text: string;
  filename?: string;
}

export interface CreateTempTextAttachmentResult {
  filename: string;
  localPath: string;
  mimeType: "text/plain";
  sizeBytes: number;
}

export type SaveFileRequest =
  | {
      data: ArrayBuffer;
      sourceUrl?: never;
      suggestedName: string;
    }
  | {
      data?: never;
      sourceUrl: string;
      suggestedName: string;
    };

export interface SaveFileResult {
  canceled?: boolean;
  error?: string;
  path?: string;
  success: boolean;
}

export interface PrintPageToPdfResult {
  success: boolean;
  /** PDF 字节；success 时存在 */
  data?: ArrayBuffer;
  /** "print_in_progress" | "print_failed" */
  error?: string;
}

export function createOpenInEditorRemoteTarget(
  target: RemoteTarget,
): OpenInEditorRemoteTarget {
  switch (target.kind) {
    case "ssh":
      // openInEditor 只需要构造 VS Code Remote-SSH URI 的连接标识，
      // 不应该把 password/privateKeyPassphrase 等凭据字段继续穿过 renderer/preload/main IPC。
      return {
        kind: "ssh",
        host: target.host,
        port: target.port,
        username: target.username,
        ...(target.sshConfigAlias?.trim()
          ? { sshConfigAlias: target.sshConfigAlias.trim() }
          : {}),
      };
    case "wsl": {
      const user = target.user?.trim();
      return {
        kind: "wsl",
        distro: target.distro,
        ...(user ? { user } : {}),
      };
    }
    case "docker":
      return {
        kind: "docker",
        container: target.container,
      };
  }
}

export interface WSLDistro {
  name: string;
  isDefault: boolean;
  state: string;
  version: 1 | 2 | null;
}

export interface DockerContainerInfo {
  id: string;
  image: string;
  name: string;
  state: string;
  status: string;
}

export interface SSHConfigAliasOption {
  alias: string;
  host?: string;
  port?: number;
  username?: string;
  privateKeyPath?: string;
  source?: string;
}

export interface ZCodeStdioTapDevState {
  enabled: boolean;
  visible: boolean;
  logDir: string;
  statePath: string;
}

export type DesktopTitleBarTheme = "light" | "dark" | "system";

export interface WindowScreenshotResult {
  dataBase64: string;
  filename: string;
  contentType: string;
  size: number;
}

export type ChromeBrowserDataImportError =
  | "chrome_profile_not_found"
  | "chrome_profile_ambiguous"
  | "chrome_executable_not_found"
  | "chrome_cookie_access_denied"
  | "chrome_cookie_elevation_required"
  | "chrome_cookie_elevation_cancelled"
  | "chrome_cookie_helper_verification_failed"
  | "chrome_cookie_app_bound_decryption_failed"
  | "chrome_cookie_protection_unsupported"
  | "chrome_profile_locked"
  | "chrome_local_storage_import_failed"
  | "chrome_import_not_supported"
  | "chrome_browser_data_import_unavailable"
  | "chrome_data_import_failed"
  | "chrome_default_profile_not_found";

export interface ChromeBrowserDataImportOptions {
  /** Windows App-Bound Cookie 只能在本次显式确认后触发 UAC；不得持久化为全局授权。 */
  allowElevatedChromeDecryption?: boolean;
}

/** Chrome 浏览器数据导入只返回数量和状态；Cookie/LocalStorage 值和解密材料不得跨进程。 */
export interface ChromeBrowserDataImportResult {
  success: boolean;
  cookies: {
    imported: number;
    skipped: number;
    failed: number;
  };
  localStorage: {
    originsImported: number;
    entriesImported: number;
    originsSkipped: number;
    originsFailed: number;
    error?: ChromeBrowserDataImportError;
  };
  /** 部分成功时保留可操作问题；不得包含 Profile 绝对路径或站点数据。 */
  issues?: ChromeBrowserDataImportError[];
  error?: ChromeBrowserDataImportError;
}

export interface EmbeddedBrowserDataClearResult {
  success: boolean;
  error?: string;
}

export interface WindowControlsOverlayMetrics {
  leftPaddingPx?: number;
  rightPaddingPx?: number;
  titleBarHeightPx?: number;
}

export interface WindowControlsOverlayReadyPayload {
  zoomLevel: number;
  metrics: WindowControlsOverlayMetrics;
}

export interface DesktopZoomState {
  zoomLevel: number;
}

export interface DesktopWindowChromeState {
  isMaximized: boolean;
  /** 本机 macOS 主版本；非 macOS 或无法解析时为 null。 */
  macOSMajorVersion?: number | null;
  supportsNativeRoundedCorners: boolean;
}

export interface RemoteServiceSession {
  sessionId: string;
}

export interface RemoteConnectionRuntimeLog {
  label: string;
  requestId?: string;
  sessionId?: string;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
  timestamp: string;
}

export interface RemoteSessionClosedEvent {
  sessionId: string;
  reason: "host-exit";
  exitCode: number | null;
  signal: string | null;
}

export interface EmbeddedBrowserOpenUrlRequest {
  url: string;
  disposition:
    | "default"
    | "foreground-tab"
    | "background-tab"
    | "new-window"
    | "other";
  /** 触发 popup 的 browser-use tab 归属；旧版事件缺失时由 renderer 按当前 scope 兼容处理。 */
  workspaceKey?: string;
  remoteSessionId?: string;
  sessionId?: string;
  browserId?: string;
  browserGeneration?: number;
  sourceTabId?: string;
}

export interface BotRemoteWorkspaceReconnectedEvent {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity: string;
  target: RemoteTarget;
}

export interface ConnectRemoteRequest {
  target: RemoteTarget;
  requestId?: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  connectTrigger?: import("./remoteUsageTelemetry.js").RemoteWorkspaceConnectTrigger;
}

export interface CancelPendingRemoteConnectionRequest {
  requestId?: string;
}

export interface BindRemoteWorkspaceSessionContextRequest {
  remoteSessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

export const DesktopCommandIds = {
  NewTask: "newTask",
  OpenWorkspace: "openWorkspace",
  CloseActiveContext: "closeActiveContext",
  CloseWindow: "closeWindow",
  MinimizeWindow: "minimizeWindow",
  ToggleMaximizeWindow: "toggleMaximizeWindow",
  ToggleFullScreen: "toggleFullScreen",
  ResetWindowSize: "resetWindowSize",
  ResetZoom: "resetZoom",
  ZoomIn: "zoomIn",
  ZoomOut: "zoomOut",
  ShowAbout: "showAbout",
  OpenChangelog: "openChangelog",
  CheckForUpdates: "checkForUpdates",
  RelaunchApp: "relaunchApp",
  OpenFeedback: "openFeedback",
  OpenCommunity: "openCommunity",
  ExportLogs: "exportLogs",
  ToggleDevTools: "toggleDevTools",
  OpenResourceManager: "openResourceManager",
  ToggleZCodeStdioTapDevProxy: "toggleZCodeStdioTapDevProxy",
  SetZCodeEndpointProduction: "setZCodeEndpointProduction",
  SetZCodeEndpointTest: "setZCodeEndpointTest",
  SetZCodeEndpointCustom: "setZCodeEndpointCustom",
  ResetZCodeEndpoint: "resetZCodeEndpoint",
  ClearAllData: "clearAllData",
  ClearCodingPlanWebviewStorage: "clearCodingPlanWebviewStorage",
  GetCuaOsSupport: "getCuaOsSupport",
} as const;

export type DesktopCommandId =
  (typeof DesktopCommandIds)[keyof typeof DesktopCommandIds];

/**
 * CUA Helper 的操作系统支持态（macOS 版本门槛判定结果，主进程经
 * GetCuaOsSupport 下发给 renderer）。
 * - supported：满足门槛（含非版本因素，如解析失败时按宽松处理）。
 * - macos-below-minimum：macOS 低于承诺地板（Helper LSMinimumSystemVersion 12.0），
 *   低版本上 Helper 会被 LaunchServices -10825 拒启，表象是授权反复无响应。
 * - not-applicable：非 darwin 平台，无 macOS 版本门槛概念。
 */
export type CuaOsSupport =
  | { kind: "supported" }
  | { kind: "macos-below-minimum"; minimumMacOs: string; currentMacOs: string }
  | { kind: "not-applicable" };

/**
 * 平台操作接口 —— 替代直接访问 window.zcode
 *
 * 定义需要宿主环境（Electron main / Web server）参与的操作。
 * Desktop 和 Web 各自提供不同的实现，UI 层通过此接口统一消费。
 *
 * 设计原则：只放"必须穿越进程边界且不适合做成 RPC service"的操作，
 * 比如 native dialog、窗口生命周期控制等。
 * 业务服务（文件、终端、凭据等）走 IServiceAccessor 的 RPC 通道。
 */
export interface HostPluginSidebarEntry {
  id: string;
  pluginId: string;
  entryId: string;
  title: string;
  icon: string | null;
}

export type HostWorkbenchMode = "code" | "design" | "flow" | "work";
export interface HostWorkbenchNavigation {
  getSnapshot(): {
    mode: HostWorkbenchMode;
    availableModes: readonly HostWorkbenchMode[];
    documentTarget?: { resourceType: "canvas"; documentId: string };
  };
  subscribe(listener: () => void): () => void;
  open(mode: HostWorkbenchMode): void;
  /** 壳内主区视图变化后回写当前模式（模式 pills 的 active 态以此为准）。 */
  setActiveMode(mode: HostWorkbenchMode): void;
}

/** 技能市场源摘要（官方 npm / skills.sh 或用户添加的自定义清单）。 */
export interface HostSkillMarketplaceSource {
  id: string;
  name: string;
  kind: "official" | "builtin" | "custom";
  url: string | null;
  state: "ready" | "failed";
  count: number;
  message: string | null;
}

/** 技能市场条目（宿主返回的只读摘要）。 */
export interface HostSkillMarketplaceItem {
  packageName: string;
  name: string;
  description: string;
  author: string;
  version: string;
  keywords: readonly string[];
  homepage?: string;
  repository?: string;
  license?: string;
  installUrl?: string;
  sourceId?: string;
  sourceName?: string;
}

export interface HostSkillMarketplaceSearchResult {
  skills: readonly HostSkillMarketplaceItem[];
  total: number;
  sources?: readonly HostSkillMarketplaceSource[];
}

/** 已暂存的技能导入来源：git 仓库快照或 zip 压缩包。 */
export interface HostSkillImportSource {
  id: string;
  kind: "git" | "zip";
  label: string;
}

/** Claude Code 官方市场里的一个 MCP 服务（随插件分发）。 */
export interface HostMcpMarketplaceServer {
  /** `<插件名>:<服务名>`，添加时按它取回定义。 */
  id: string;
  serverName: string;
  /** 添加时建议的名称（只留字母数字与 - _）。 */
  suggestedName: string;
  plugin: string;
  pluginTitle: string;
  description: string;
  author: string | null;
  category: string | null;
  homepage: string | null;
  kind: "stdio" | "http";
  /** 来源市场源标识（official 或自定义源 id）。 */
  sourceId?: string;
  /** 来源市场展示名。 */
  sourceName?: string;
  /** 启动命令与参数，或远程地址。 */
  summary: string;
  /** 添加时要填的变量（`${VAR}`、`${VAR:-默认值}`、`user_config.*`）。 */
  inputs: ReadonlyArray<{
    name: string;
    label: string;
    description: string | null;
    required: boolean;
    /** 按密码框输入（插件标记 sensitive 或变量名像密钥）。 */
    secret: boolean;
    default: string | null;
  }>;
  /** 能否一键添加。 */
  addable: boolean;
  /** 不能添加的原因，仅 addable=false 时有值，直接展示。 */
  unsupportedReason: string | null;
}

/** 官方 MCP 注册表条目（registry.modelcontextprotocol.io）。 */
export interface HostMcpRegistryServer {
  name: string;
  description: string;
  version: string;
  repositoryUrl: string | null;
  kind: "stdio" | "http";
  installable: boolean;
  unsupportedReason: string | null;
  suggestedCommand: string | null;
  suggestedArgs: readonly string[];
  suggestedUrl: string | null;
  suggestedName: string;
}

/** MCP 市场源摘要（官方 Claude Code 市场、官方注册表或自定义 JSON 清单）。 */
export interface HostMcpMarketplaceSource {
  id: string;
  name: string;
  kind: "official" | "builtin" | "custom";
  url: string | null;
  state: "loading" | "ready" | "failed";
  count: number;
  message: string | null;
}

/** 市场读取快照：首次读取时逐条增长，读完整体替换并缓存。 */
export interface HostMarketSourceValidateResult {
  url: string;
  name: string | null;
  description: string | null;
  count: number;
  kind: string | null;
}

export interface HostMcpMarketplaceSnapshot {
  marketplace: { name: string; owner: string } | null;
  /** loading：首次读取进行中（servers 是已读到的部分）；ready：有完整结果；failed：读不到且无旧结果。 */
  state: "loading" | "ready" | "failed";
  /** 后台正在重读，此时 servers 是上一次的完整结果。 */
  refreshing: boolean;
  checked: number;
  total: number;
  unreadable: number;
  completedAt: number | null;
  servers: readonly HostMcpMarketplaceServer[];
  /** 各市场源状态与条目统计（官方 + 自定义源）。 */
  sources?: readonly HostMcpMarketplaceSource[];
  message: string | null;
}

export interface IPlatformService {
  /** 宿主模式导航；运行和原会话仍留在各自文档。 */
  workbenchNavigation?: HostWorkbenchNavigation;
  /** 在提交时读取宿主的资源上下文；不改变Task或正在执行的Run。 */
  getConversationWorkContext?: (workspace: {
    workspacePath: string;
    workspaceIdentity?: string;
  }) => ConversationWorkContext;
  /** 宿主独立管理文档；未声明的平台保留原窗口导航。 */
  openSettingsDocument?: () => void;
  openPluginStoreDocument?: (target: {
    pluginId?: string;
    intent?: "add-marketplace";
    returnScopeKey?: string;
  }) => void;
  /** 实例管理文档不控制工作区模式；模式由宿主导航持有。 */
  supportsInterfaceModeSettings?: boolean;
  /** 宿主原市场接线状态；来源安装与市场源管理是独立能力。 */
  pluginManagementCapabilities?: {
    sourceInstall: boolean;
    marketplaceSources: boolean;
    instanceScope?: boolean;
  };
  /** 宿主接通的插件市场源校验入口；与 MCP/技能市场源弹窗共用「校验」动作。 */
  pluginMarketSourceValidate?: (input: {
    url: string;
  }) => Promise<HostMarketSourceValidateResult>;
  /** 宿主接通的插件 ZIP 来源：上传到服务端解压后按门禁检查/安装；未声明时不出现入口。 */
  pluginSourceZip?: {
    inspect(input: { file: File }): Promise<unknown>;
    install(input: { file: File }): Promise<unknown>;
  };
  /** 外部Agent扫描/同步的实际支持态；不将安装包伪装文件目录。 */
  supportsExternalAgentSettingsSync?: boolean;
  /** 宿主已接通的原设置能力；不将数据库记录视为目录或符号链接。 */
  skillsSettingsCapabilities?: { databaseRecords: boolean };
  /**
   * 宿主接通的技能市场；未声明的平台不出现市场入口。
   * install 返回本次结果：`added` 是新装上，`alreadyInstalled` 是此前已装过同一个包；
   * 其余失败以异常形式返回，异常的 message 可直接展示。
   */
  skillMarketplace?: {
    search(input: {
      query: string;
      page: number;
      limit: number;
      /** 指定市场源 id（如 "official" / "custom:0"）；缺省或 "all" 查全部。 */
      source?: string;
      /** 传 true 时跳过自定义市场源缓存。 */
      refresh?: boolean;
    }): Promise<HostSkillMarketplaceSearchResult>;
    install(input: {
      packageName: string;
      installUrl?: string;
    }): Promise<{ status: "added" | "alreadyInstalled" }>;
    marketSources?: {
      list(): Promise<string[]>;
      listNames?: () => Promise<Record<string, string>>;
      validate?: (input: {
        url: string;
      }) => Promise<HostMarketSourceValidateResult>;
      add(input: { url: string; name?: string }): Promise<string[]>;
      remove(input: { url: string }): Promise<string[]>;
    };
  };
  /**
   * 宿主接通的技能导入来源（git 仓库 / zip 包暂存）；未声明的平台不出现对应入口。
   * 暂存成功后重新扫描即可看到来源里的技能；release 释放一个来源，
   * 来源不存在或已释放返回 false，其余失败以异常形式返回。
   */
  skillImportSources?: {
    stageGit(input: { url: string }): Promise<HostSkillImportSource>;
    stageZip(input: { file: File }): Promise<HostSkillImportSource>;
    release(input: { id: string }): Promise<boolean>;
  };
  /**
   * 宿主接通的 MCP 市场（官方注册表检索 + 内置精选目录）；未声明的平台不出现入口。
   * add 对同名 server 已存在时返回 alreadyInstalled，其余失败以异常形式返回。
   */
  mcpMarketplace?: {
    /** 读取 Claude Code 官方市场的 MCP 服务快照；首次调用在后台开始读。 */
    read(input?: { refresh?: boolean }): Promise<HostMcpMarketplaceSnapshot>;
    /** 按市场条目添加：values 是变量名到填写值的映射。 */
    add(input: {
      id: string;
      name: string;
      values: Record<string, string>;
    }): Promise<{ status: "added" | "alreadyInstalled" }>;
    /** 检索官方 MCP Registry（registry.modelcontextprotocol.io）。 */
    searchRegistry?: (input: {
      query: string;
      limit?: number;
      refresh?: boolean;
    }) => Promise<{ servers: readonly HostMcpRegistryServer[]; count: number }>;
    /** 将官方 MCP Registry 条目直接写入实例 MCP 列表。 */
    addRegistryServer?: (input: {
      name: string;
      kind: "stdio" | "http";
      command?: string;
      args?: readonly string[];
      url?: string;
    }) => Promise<{ status: "added" | "alreadyInstalled" }>;
    marketSources?: {
      list(): Promise<string[]>;
      listNames?: () => Promise<Record<string, string>>;
      validate?: (input: {
        url: string;
      }) => Promise<HostMarketSourceValidateResult>;
      add(input: { url: string; name?: string }): Promise<string[]>;
      remove(input: { url: string }): Promise<string[]>;
    };
  };
  mcpSettingsCapabilities?: {
    databaseRecords: boolean;
    projectScope: boolean;
    oauth: boolean;
    httpHeaders: boolean;
    serverParameters: boolean;
    sse: boolean;
  };
  /** 宿主的插件入口；库存仍由既有插件服务持有，面板由宿主打开。 */
  pluginSidebar?: {
    read(): Promise<HostPluginSidebarEntry[]>;
    subscribe(handler: () => void): () => void;
    open(entry: HostPluginSidebarEntry): void;
  };
  /** 宿主声明的包资源经现有认证取回；结果是当前文档拥有的图片引用。 */
  resolvePluginIcon?(resource: string): Promise<string | undefined>;
  /** 宿主是否提供 ZCode 云账户/套餐服务；未声明时保持原平台行为。 */
  supportsCloudAccounts?: boolean;

  /** 宿主已接通的可选能力；未声明时保持原平台行为。 */
  supportsAutomations?: boolean;
  supportsEmbeddedBrowser?: boolean;
  supportsComputerUse?: boolean;
  supportsRemoteWorkspaces?: boolean;
  supportsUserOnboarding?: boolean;
  supportsSettingsImport?: boolean;
  supportsAppRuntimePreferences?: boolean;
  /** 宿主的轻量元信息读面；缺省保留原 session snapshot 读取。 */
  sessionMetadataSource?: "session" | "task-index";

  /** 当前平台的文件选择框是否能返回 agent 可访问的本地绝对路径 */
  canSelectFilePath?: boolean;

  /** 打开系统目录选择框，返回选中路径或 null */
  selectDirectory(): Promise<string | null>;

  /** 打开系统多目录选择框，返回 Host 可访问的本地路径；取消返回空数组，Web 不提供 */
  selectDirectories?(): Promise<string[]>;

  /** 打开系统文件选择框，返回选中文件路径或 null */
  selectFile(): Promise<string | null>;

  /** 打开系统多文件选择框，返回选中的文件路径；取消时返回空数组 */
  selectFiles?(): Promise<string[]>;

  /** 使用宿主原生另存为对话框写入文件；普通 Web 端不实现 */
  saveFile?(payload: SaveFileRequest): Promise<SaveFileResult>;

  /**
   * 用 Chromium 打印引擎把当前 webContents 的 print 媒体版面输出为 PDF（矢量文本）。
   * 页面尺寸由 renderer 注入的 @page CSS 决定（preferCSSPageSize）；仅 Desktop 实现。
   */
  printPageToPdf?(): Promise<PrintPageToPdfResult>;

  /**
   * 从浏览器 File 对象解析宿主本地路径；只有 Desktop preload 能安全实现。
   * Web/手机端返回 null，避免 UI 层依赖 Electron 的非标准 File.path。
   */
  getPathForFile?(file: unknown): string | null;

  /** 把 Agent 已授权的 Desktop 本地视频路径转换为可供媒体元素读取的宿主 URL。 */
  createLocalMediaPreviewUrl?(path: string): string;

  /**
   * 在宿主 ~/.zcode 临时目录创建文本附件文件。
   * 手机远控必须通过 shared-host/platform proxy 写到桌面宿主，避免大文本进入 prompt payload。
   */
  createTempTextAttachment?(
    payload: CreateTempTextAttachmentRequest,
  ): Promise<CreateTempTextAttachmentResult>;

  /** 订阅当前窗口内远程连接过程日志，返回 disposer */
  onRemoteConnectionLog(
    handler: (entry: RemoteConnectionRuntimeLog) => void,
  ): () => void;

  /** 订阅远程 workspace session 关闭事件，返回 disposer */
  onRemoteSessionClosed(
    handler: (event: RemoteSessionClosedEvent) => void,
  ): () => void;

  /** 订阅 Bot 触发的远程 workspace 重连成功事件，返回 disposer */
  onBotRemoteWorkspaceReconnected(
    handler: (event: BotRemoteWorkspaceReconnectedEvent) => void,
  ): () => void;

  /** 检查目录是否已在其他窗口打开；如果是则激活该窗口并切到对应 tab */
  activateOrSetWorkspace(path: string): Promise<{
    activated: boolean;
    workspacePath?: string;
    workspaceIdentity?: string;
  }>;
  /** 宿主在新建Task前解析当前默认目录；既有Task身份不参与重绑。 */
  resolveNewTaskWorkspace?(target: {
    workspacePath: string;
    workspaceIdentity?: string;
    taskId?: string;
  }): Promise<{ workspacePath: string; workspaceIdentity?: string }>;

  /** 建立远程连接（Desktop: 在当前窗口创建远程 session；Web: HTTP API） */
  connectRemote(
    options: RemoteTarget,
    requestId?: string,
    context?: {
      workspacePath: string;
      workspaceIdentity?: string;
      connectTrigger?: import("./remoteUsageTelemetry.js").RemoteWorkspaceConnectTrigger;
    },
  ): Promise<{ success: boolean; error?: string; sessionId?: string }>;

  /** 取消当前窗口尚未建立完成的远程连接（可选：Web 平台可忽略） */
  cancelPendingRemoteConnection?(requestId?: string): Promise<void>;

  /** 将 canonical workspace 身份绑定到已创建的远程 logical session。 */
  bindRemoteWorkspaceSessionContext?(
    context: BindRemoteWorkspaceSessionContextRequest,
  ): Promise<void>;

  /** 释放当前窗口里已创建的远程 session */
  disposeRemoteSession(sessionId: string): Promise<void>;

  /** 检查本机 Docker daemon 是否可用 */
  isDockerAvailable(): Promise<boolean>;

  /** 列出本机可用的 WSL 发行版 */
  listWSLDistros(): Promise<WSLDistro[]>;

  /** 列出当前可连接的 Docker 容器 */
  listDockerContainers(): Promise<DockerContainerInfo[]>;

  /** 列出当前机器 SSH config 中可用于快速填表的 alias */
  listSSHConfigAliases(): Promise<SSHConfigAliasOption[]>;

  /** 读取宿主环境中的原生 MCP 用户目录配置；手机远控通过已连接桌面 host 转发。 */
  loadMcpFromUserDirectory?(
    payload?: LoadCliMcpFromUserDirectoryRequest,
  ): Promise<LoadCliMcpFromUserDirectoryResult>;

  /** 写入宿主环境中的原生 MCP 用户目录配置；普通 Web 没有宿主时返回 unsupported。 */
  saveMcpToUserDirectory?(
    payload: SaveCliMcpToUserDirectoryRequest,
  ): Promise<{ success: boolean; error?: string }>;

  /** 迁移旧版 Common MCP 配置；仅宿主环境可执行，手机远控通过 desktop attachment 转发。 */
  migrateLegacyCommonMcp?(
    payload?: MigrateLegacyCommonMcpRequest,
  ): Promise<MigrateLegacyCommonMcpResult>;

  /** 打开外部 URL（用于 OAuth 跳转浏览器） */
  openExternal(url: string): void;

  /** 按系统应用标识读取真实 App 图标；非 Desktop 平台可不实现。 */
  getApplicationIcon?(
    request: string | ApplicationIconRequest,
  ): Promise<ApplicationIconInfo | null>;

  /** 打开反馈入口，由平台自行解析最终地址 */
  openFeedback(): Promise<void>;

  /** 订阅 main 进程打开内置反馈对话框事件（Desktop） */
  onOpenFeedbackDialog?(handler: () => void): () => void;

  /** 订阅 main 进程打开我的工单面板事件（Desktop） */
  onOpenTicketsPanel?(handler: () => void): () => void;

  /** 打开用户社群入口，由平台自行解析当前语言对应渠道 */
  openCommunity(): Promise<void>;

  /** 查询当前语言下是否存在可用的用户社群入口 */
  canOpenCommunity(locale: Locale): Promise<boolean>;

  /** 在系统文件管理器中打开指定路径 */
  openInFileManager(
    path: string,
  ): Promise<{ success: boolean; error?: string }>;

  /** 使用系统默认应用打开本地文件；普通 Web 平台返回 unsupported。 */
  openExternalFile?(
    path: string,
  ): Promise<{ success: boolean; error?: string }>;

  /** 打开 ZCode Computer Use 的完整权限引导。Desktop only。 */
  openCuaPermissionOnboarding?(
    options?: OpenCuaPermissionOnboardingOptions,
  ): Promise<CuaAccessibilitySettingsResult>;
  /** 取消本 renderer 以 operationId 发起的 onboarding participant。Desktop only。 */
  cancelCuaPermissionOnboarding?(operationId: string): void;
  /**
   * 预热并缓存已验证的 Helper 路径 + 指纹，使随后的 dragstart 能同步 startDrag。
   * 必须在拖拽浮窗挂载时调用：Electron 原生拖拽要求在 dragstart 事件链路里同步调用
   * startDrag，等不了 install/verify 这类异步 I/O（否则错过 OS 拖拽手势窗口）。Desktop only。
   */
  prepareCuaHelperPermissionDrag?(): Promise<PrepareCuaHelperPermissionDragResult>;
  /** 从权限浮窗把 Helper.app 拖进 macOS 权限列表。Desktop only。 */
  startCuaHelperPermissionDrag?(): void;

  /** 上报 OAuth state 给 main process，用于 deep link 路由 */
  registerOAuthState(payload: OAuthStateRegistration): void;

  /**
   * 注册 OAuth deep link 回调监听
   * @returns disposer 函数，调用后只移除当前回调
   */
  onOAuthCallback(callback: (url: string) => void): () => void;

  /**
   * 注册支付 deep link 回调监听
   * @returns disposer 函数，调用后只移除当前回调
   */
  onPaymentCallback(callback: (url: string) => void): () => void;

  /** 注册 `zcode://share/import?code=...` 导入意图。 */
  onShareImport?(
    callback: (payload: { shareCode: string }) => void,
  ): () => void;

  /** 通知 main process renderer 已就绪，触发缓存的冷启动 deep link 转发 */
  notifyRendererReady(): void;

  /** 触发任务状态对应的系统通知，由宿主环境决定是否真正展示 */
  showTaskNotification(payload: TaskNotificationPayload): void;

  /** 通过宿主环境统一上报 UI 侧 telemetry 事件 */
  reportTelemetryEvent(payload: RendererTelemetryEventPayload): Promise<void>;

  /** 通过宿主环境上报 ARMS 自定义事件；Web 端当前为空实现 */
  reportArmsCustomEvent(payload: ArmsCustomEventPayload): Promise<void>;

  /** 读取 Desktop Renderer 用户操作 Trace 的当前灰度配置；Web/手机不实现。 */
  getRendererActionTraceConfig?(): Promise<RendererActionTraceConfigV1>;
  /** 订阅 Main 推送的 Renderer 用户操作 Trace 配置；Web/手机不实现。 */
  onRendererActionTraceConfigChanged?(
    callback: (config: RendererActionTraceConfigV1) => void,
  ): () => void;
  /** Renderer → Main：发送已结束的 ui_action batch；严格旁路、fire-and-forget。 */
  reportRendererActionTraceBatch?(batch: RendererActionTraceBatchV1): void;
  reportLocalTtftBatch?(batch: import("./localTtft.js").LocalTtftBatch): void;

  /**
   * Renderer → Main：主窗口 renderer 每 60 秒的 heap 读数，进 `renderer_main` 角色事件。单向 send、fire-and-forget；
   * Web 端与手机远控没有桥，不实现即 no-op。
   */
  reportRendererHeapSample?(sample: RendererHeapSample): void;

  /** 同步当前窗口所有 tab 的 workspace 路径到 main 进程（用于跨窗口去重） */
  syncWindowTabs(paths: string[]): void;

  /** 同步当前窗口的未读 task 数给宿主环境，用于 Dock / 任务栏徽标聚合 */
  syncWindowUnreadCount(count: number): void;
  /** 当前窗口 active task 变化；Main 只在该窗口前台时发布全局 PiP focus。 */
  syncActiveTaskSession(sessionId: string | null): void;

  /** 同步需要 main 进程即时感知的应用设置；Web fallback 可忽略 */
  syncAppSettings?(patch: Partial<AppSettings>): void;

  /** 快捷键设置页录制态开关；桌面端 main 据此暂时摘除可配置菜单 accelerator，Web 可忽略 */
  setShortcutRecordingActive?(active: boolean): void;

  /** 注册 main 进程要求聚焦某个 workspace tab 的回调，返回 disposer */
  onFocusTab(handler: (path: string) => void): () => void;

  /** 注册 main 进程触发新建 tab 的回调，返回 disposer */
  onNewTab(handler: () => void): () => void;

  /** 注册 main 进程请求关闭当前上下文的回调，返回 disposer */
  onCloseActiveContextRequest?(handler: () => void): () => void;

  /** 注册内置浏览器 webview 请求打开新页面的回调，返回 disposer */
  onOpenBrowserUrl?(
    handler: (request: EmbeddedBrowserOpenUrlRequest) => void,
  ): () => void;
  /** 注册 agent 首次 browser 命令建好受控 view 的回调（自动开 browser-use tab），返回 disposer */
  onBrowserViewReady?(
    handler: (payload: {
      workspaceKey: string;
      remoteSessionId?: string;
      sessionId: string;
      tabId: string;
      browserId: string;
      browserGeneration: number;
    }) => void,
  ): () => void;

  /** browser-use 命中真实 tab 时刷新标签页操作状态，返回 disposer。 */
  onBrowserViewOperation?(
    handler: (payload: BrowserViewOperationPayload) => void,
  ): () => void;

  /** browser visibility capability：显式显示/隐藏当前 IAB browser-use pane。 */
  onBrowserViewVisibility?(
    handler: (payload: {
      visible: boolean;
      workspaceKey: string;
      remoteSessionId: string | undefined;
      sessionId: string;
      tabId?: string;
      browserId: string;
      browserGeneration: number;
    }) => void,
  ): () => void;

  /** Agent setViewportSize 与 renderer 自由尺寸的单 tab 同步事件。 */
  onBrowserViewViewportChanged?(
    handler: (payload: BrowserViewViewportChangedPayload) => void,
  ): () => void;

  /** 注册 main 截图前准备后台 guest 合成表面的回调，返回 disposer。 */
  onBrowserViewScreenshotSurfacePrepare?(
    handler: (payload: BrowserViewScreenshotSurfacePreparePayload) => void,
  ): () => void;

  /** 注册 main 截图完成后释放后台 guest 合成表面的回调，返回 disposer。 */
  onBrowserViewScreenshotSurfaceRelease?(
    handler: (payload: BrowserViewScreenshotSurfaceReleasePayload) => void,
  ): () => void;

  /** 上报目标 guest 已在连续动画帧中稳定的截图合成表面。 */
  browserViewScreenshotSurfaceReady?(
    payload: BrowserViewScreenshotSurfaceReadyPayload,
  ): void;

  onBrowserViewCloseTab?(
    handler: (payload: BrowserViewCloseTabNotification) => void,
  ): () => void;

  /** main 请求 renderer 卸载 guest、保留 logical shell。 */
  onBrowserViewSuspend?(
    handler: (payload: BrowserViewResidencyTransitionPayload) => void,
  ): () => void;

  /** main 请求 renderer 为 suspended shell 重新挂载 guest。 */
  onBrowserViewRestore?(
    handler: (payload: BrowserViewResidencyTransitionPayload) => void,
  ): () => void;

  /** 注册 main 进程触发新建任务的回调，返回 disposer */
  onNewTask(handler: () => void): () => void;

  /** 注册 main 进程触发打开工作区的回调，返回 disposer */
  onOpenWorkspace(handler: () => void): () => void;

  /** 注册 main 进程通过 deep link 直接打开本地工作区目录的回调，返回 disposer */
  onOpenWorkspacePath?(handler: (path: string) => void): () => void;

  /** 注册窗口全屏状态变化回调，返回 disposer */
  onWindowFullscreenChanged(
    handler: (isFullscreen: boolean) => void,
  ): () => void;

  /** 读取当前桌面窗口最大化状态与系统原生圆角能力 */
  getDesktopWindowChromeState?(): Promise<DesktopWindowChromeState>;

  /** 注册桌面窗口最大化状态与系统原生圆角能力变化回调 */
  onDesktopWindowChromeStateChanged?(
    handler: (state: DesktopWindowChromeState) => void,
  ): () => void;

  /** 同步读取当前原生窗口控制区安全边距，用于首屏启动态初始化 */
  getWindowControlsOverlayMetrics?(): WindowControlsOverlayMetrics | null;

  /** 注册原生窗口控制区安全边距变化回调，返回 disposer */
  onWindowControlsOverlayChanged?(
    handler: (metrics: WindowControlsOverlayMetrics) => void,
  ): () => void;

  /** 同步读取当前桌面窗口页面缩放档位；Web fallback 可返回默认 0 */
  getDesktopZoomLevel?(): Promise<DesktopZoomState>;

  /** 注册当前桌面窗口页面缩放档位变化回调，返回 disposer */
  onDesktopZoomLevelChanged?(
    handler: (state: DesktopZoomState) => void,
  ): () => void;

  /** 注册用户点击系统通知后跳转到对应任务的回调，返回 disposer */
  onTaskNotificationClick(handler: (taskId: string) => void): () => void;

  /** 导出日志：打包 ~/.zcode/v2 及外部 agent 日志为 zip 并在系统文件浏览器中显示 */
  exportLogs(): Promise<{ success: boolean; path?: string; error?: string }>;

  /** 截取当前窗口，用于错误反馈携带现场画面；Web fallback 可返回 null */
  captureWindowScreenshot?(): Promise<WindowScreenshotResult | null>;

  /** `<webview>` guest 上报；active=true 表示 agent 无 tabId 命令优先读取当前可见页。 */
  browserViewAttachGuest?(payload: {
    key: string;
    webContentsId: number;
    active?: boolean;
    workspaceKey?: string;
    remoteSessionId?: string;
    /** human browser tab 的对话归属；缺失时 main 必须保持不可认领，避免跨对话泄漏。 */
    sessionId?: string;
    residencyGeneration?: number;
  }): Promise<BrowserGuestAttachResult>;

  /** 重建 `<webview>` 前让 main 精确断开旧 guest 的 CDP；false 时不得销毁旧节点。 */
  browserViewDetachGuest?(payload: {
    key: string;
    webContentsId: number;
  }): Promise<boolean>;

  /** 用户显式关闭 Browser tab；与 budget suspend 使用不同 IPC authority。 */
  browserViewCloseTab?(payload: BrowserViewCloseTabRequest): Promise<void>;

  /** 上报 selected/visible/loading 与恢复元数据。 */
  browserViewReportResidency?(
    payload: BrowserViewResidencyReportPayload,
  ): Promise<void>;

  /** renderer 已按指定 generation 卸载 guest。 */
  browserViewSuspendReady?(payload: {
    tabId: string;
    generation: number;
  }): Promise<void>;

  /** 用户选中 suspended tab 时请求 main single-flight 恢复。 */
  browserViewEnsureResident?(
    payload: BrowserViewCloseTabRequest,
  ): Promise<void>;

  /** workspace/task 启动时读取持久化 logical shells。 */
  browserViewRestoreTabs?(
    payload: BrowserViewRestoreTabsRequest,
  ): Promise<BrowserViewRestoredTabShell[]>;

  /** Renderer 自由尺寸回写 main；null 表示恢复宿主自然 viewport。 */
  browserViewUpdateViewport?(payload: {
    tabId: string;
    viewport: BrowserViewportSize | null;
  }): Promise<void>;

  /** 从自动发现的本机 Chrome Profile 一次性导入 Cookie 与 LocalStorage。 */
  importChromeBrowserData?(
    options?: ChromeBrowserDataImportOptions,
  ): Promise<ChromeBrowserDataImportResult>;

  /**
   * 宿主是否**真的**支持导入 Chrome 登录数据。缺省/false 时设置页不展示导入入口，
   * 避免按钮存在但按下只会失败（Web 宿主与本项目当前形态都是 false）。
   */
  supportsChromeBrowserDataImport?: boolean;

  /** 清理内置浏览器持久化分区；cache 模式保留认证数据，all 模式清理全部站点数据。 */
  clearEmbeddedBrowserData?(
    mode: "cache" | "all",
  ): Promise<EmbeddedBrowserDataClearResult>;

  /** 宿主是否能真的清理内置浏览器数据；缺省/false 时设置页保持禁用并说明仅桌面可用。 */
  supportsEmbeddedBrowserDataClear?: boolean;

  /** 注册新版本已下载完毕的回调，参数为新版本号，返回 disposer */
  onUpdateReady(callback: (version: string) => void): () => void;

  /** 注册"手动检查更新"结果的回调（用于 toast 反馈），返回 disposer */
  onUpdateCheckResult(
    callback: (payload: UpdateCheckResultPayload) => void,
  ): () => void;

  /** 注册自动更新持续状态变化的回调，返回 disposer */
  onUpdateStateChanged?(
    callback: (payload: UpdateStatePayload) => void,
  ): () => void;

  /** 主动读取当前自动更新状态，用于菜单打开时补偿异步事件丢失 */
  getUpdateState?(): Promise<UpdateStatePayload>;

  /** 用户在更新弹窗中确认开始下载当前已发现版本 */
  downloadUpdate(): Promise<void>;

  /** 用户在更新弹窗中取消当前下载中的更新 */
  cancelUpdateDownload(): Promise<void>;

  /** 打开桌面端独立更新窗口；非桌面端可不实现并回退到内嵌弹窗 */
  openUpdateStatusWindow?(): Promise<void>;

  /** 读取桌面端自动更新偏好；非桌面端可返回默认值 */
  getAutoUpdatePreferences?(): Promise<{
    autoDownloadAndInstallUpdates: boolean;
  }>;

  /** 写入“以后自动下载并安装更新”偏好；非桌面端可 no-op */
  setAutoDownloadAndInstallUpdates?(enabled: boolean): Promise<void>;

  /** 用户跳过当前已发现版本；main 进程负责按当前通道持久化 */
  skipUpdateVersion(version: string): Promise<void>;

  /** 查询桌面端当前正在运行的会话数量；非桌面端可返回 0 */
  getDesktopSessionActivity?(): Promise<{
    runningAgentSessionCount: number;
  }>;

  /** 开发环境 stdio tap proxy 开关状态；非桌面平台可不实现 */
  getZCodeStdioTapDevState?(): Promise<ZCodeStdioTapDevState>;

  /** 是否为本地开发运行形态；桌面端用 !app.isPackaged 注入，Web 端可省略。 */
  isLocalDevelopmentRuntime?: boolean;

  /** 设置文件由桌面菜单命令更新后的通知，renderer 用于刷新 settings snapshot。 */
  onSettingsChanged?(callback: () => void): () => void;

  /** 桌面主进程解析后的应用语言变化；独立轻量窗口没有 settingService 时使用。 */
  onApplicationLocaleChanged?(callback: (locale: Locale) => void): () => void;

  /** 宿主系统语言；桌面端由 main 进程读取，Web 端可回退到 navigator.language。 */
  getSystemLocale?(): Promise<Locale>;

  /** 注册更新完成后的版本说明，返回 disposer */
  onPostUpdateReleaseNotes(
    callback: (payload: PostUpdateReleaseNotesPayload) => void,
  ): () => void;

  /** 标记当前版本说明已读，允许 main 进程清理持久化状态 */
  acknowledgePostUpdateReleaseNotes(version: string): Promise<void>;

  /** 用户确认重启安装更新 */
  quitAndInstallUpdate(): Promise<void>;

  /** 获取系统中已安装的编辑器/终端列表（含图标） */
  getInstalledEditors(): Promise<EditorInfo[]>;

  /** 用指定编辑器打开路径 */
  openInEditor(
    editorId: string,
    path: string,
    options?: OpenInEditorOptions,
  ): Promise<{ success: boolean; error?: string }>;

  /** 执行桌面窗口级命令（标题栏菜单、缩放、窗口控制等）。
   *  返回值直通 main 进程 handler 的 return（大多数命令无返回值；
   *  GetCuaOsSupport 返回 CuaOsSupport），因此放宽为 unknown。 */
  executeDesktopCommand(command: DesktopCommandId): Promise<unknown>;

  /** 同步应用菜单语言，驱动 main 进程重建原生菜单 */
  setApplicationLocale(locale: Locale): Promise<void>;

  /** 同步桌面标题栏亮/暗色，驱动原生窗口控制按钮配色 */
  setTitleBarTheme(theme: DesktopTitleBarTheme): Promise<void>;

  /** 获取当前设备的稳定标识符
   *
   * - 桌面端：基于 userData 路径的 SHA-256，始终稳定且唯一
   * - 手机端（Web 远程控制）：物理属性指纹（browserPlatform | screen.width | screen.height | colorDepth），
   *   抗浏览器/网络/语言/时区变化，换手机才会变
   */
  getDeviceId(): string;
}
