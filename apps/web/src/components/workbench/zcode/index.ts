export { App } from "./App";
export { AppErrorBoundary, ScopedErrorBoundary } from "./ErrorBoundary";
export type { ScopedErrorBoundaryVariant } from "./ErrorBoundary";
export { Button, buttonVariants } from "./components/ui/button";
export { DesktopWindowFrame } from "./DesktopWindowFrame";
export {
  AssistantCodeCommentFeatureProvider,
  useAssistantCodeCommentFeatureEnabled,
} from "./AssistantCodeCommentFeatureProvider";
export { Root } from "./Root";
export { UpdateStatusWindowRoot } from "./UpdateStatusWindowRoot";
export { ConfirmDialogHost } from "./ConfirmDialog";
export { Terminal } from "./Terminal";
export { GitGraphPane } from "./git-graph/GitGraphPane";
export { layoutGitGraph } from "./git-graph/layout";
export type {
  GitGraphCommit,
  GitGraphLayout,
  GitGraphLayoutEdge,
  GitGraphLayoutOptions,
  GitGraphLayoutRow,
  GitGraphRef,
  GitGraphRefKind,
} from "./git-graph/layout";
export { SSHDialog, RemoteConnectionDialog } from "./SSHDialog";
export { useTheme } from "./useTheme";
export type { Theme } from "./useTheme";
export { useTestActions } from "./test-actions";
export type { TestActions } from "./test-actions";
export { StoreProvider, useZCodeStore } from "./store/StoreProvider";
export type { ZCodeState } from "./store/index";
export {
  bindRemoteWorkspacePath,
  getRemoteWorkspaceSession,
  registerBaseWorkspaceServices,
  registerRemoteWorkspaceSession,
  unbindRemoteWorkspacePath,
  unregisterRemoteWorkspaceSession,
  useRemoteWorkspaceSessionStore,
} from "./store/remoteWorkspaceSessionStore";
export {
  REMOTE_WORKSPACE_DISCONNECTED_ERROR_CODE,
  createRemoteWorkspaceDisconnectedError,
} from "./lib/remoteWorkspaceServiceError";

// Hooks —— 统一的服务和平台操作访问层
export {
  ServiceProvider,
  useServices,
  useWorkspaceServices,
  PlatformProvider,
  usePlatform,
  useSelectDirectory,
  useConnectRemote,
  useReaddir,
  useSystemInfo,
  useIntranetProbe,
  useTerminal,
  useSettings,
  useRecentProjects,
  useConfirmDialog,
  useCredentials,
  useAuthToken,
  useGitRepository,
  useGitActions,
} from "./hooks/index";

export { ZCodeIntlProvider, useZCodeIntl, LocaleSwitcher } from "./i18n/index";
export { ResourceManagerApp } from "./resource-manager/ResourceManagerApp";
export type {
  ResourceManagerAppProps,
  ResourceManagerTab,
} from "./resource-manager/ResourceManagerApp";
export type { IntlInstance } from "./i18n/index";
export {
  FileDisplayInline,
  createFileDisplayDom,
  getFileDisplayPath,
  resolveFileDisplayDescriptor,
  setDefaultFileDisplayBasePath,
} from "./lib/fileDisplay";
export type { FileDisplayDescriptor, FileDisplayOptions } from "./lib/fileDisplay";
export { playTaskNotificationSound } from "./lib/taskNotificationSound";
export {
  applyUiFontSizePx,
  loadUiFontSizePx,
  subscribeToUiFontSizeStorageChanges,
} from "./lib/uiFontSize";
export { reportUiLaunchToInput } from "./lib/uiPerfArmsTelemetry";
export {
  RendererUserActionTelemetry,
  runUserAction,
  runUserActionAsync,
  setUserActionTelemetry,
  startUserAction,
} from "./lib/userActionTelemetry";
export {
  CORE_USER_ACTION_FEATURES,
  SETTINGS_USER_ACTION_FEATURES,
  USER_ACTION_CATALOG,
} from "./lib/userActionTraceCatalog";
export { setReactErrorArmsReporter } from "./lib/reactErrorArmsTelemetry";
export { recordArmsCustomEventForE2E } from "./lib/armsCustomEventObservability";
export { generateMobileDeviceFingerprint, setStreamClientId } from "./lib/streamClientId";
export { GlobalDatabaseStartupLoading } from "./root/GlobalDatabaseStartupLoading";

export { LocalTtftObserver, setLocalTtftObserver } from "@zui/v4/telemetry/localTtftObserver.js";
