import type { ExecutionMode, ManagementTarget } from "@kenfutwork/shared";

/** 同页 Work 编辑器保存请求（替代跨 iframe kenfutwork:work-save）。 */
export interface WorkSaveRequest {
  saveId: string;
  fileName: string;
  mimeType?: string;
  bytes: ArrayBuffer;
  projectId?: string;
  assetId?: string;
  relativePath?: string;
}

/** 同页 Work 编辑器保存回执（替代跨 iframe kenfutwork:work-save-result）。 */
export interface WorkSaveResult {
  saveId: string;
  ok: boolean;
  error: string | null;
  path: string | null;
  relativePath?: string;
}

export type WorkSaveHandler = (
  request: WorkSaveRequest,
) => Promise<WorkSaveResult>;

export type OpenPluginPanelHandler = (
  pluginId: string,
  entryId: string,
) => void;

export type OpenManagementHandler = (target: ManagementTarget) => void;

export type ManagementNewTaskHandler = (
  prompt: string,
  executionMode: ExecutionMode,
) => void;

export const CODE_THEME_CHANGE_EVENT = "kenfutwork:code-theme-change";
export const PLUGIN_INVENTORY_CHANGED_EVENT_NAME =
  "kenfutwork:plugin-inventory-changed";
export const LOCAL_ACCESS_LOST_EVENT_NAME = "kenfutwork:local-access-lost";

let workSaveHandler: WorkSaveHandler | null = null;
let openPluginPanelHandler: OpenPluginPanelHandler | null = null;
let openManagementHandler: OpenManagementHandler | null = null;

/** 注册同页 Work 保存处理器；返回注销函数。 */
export function registerWorkSaveHandler(handler: WorkSaveHandler): () => void {
  workSaveHandler = handler;
  return () => {
    if (workSaveHandler === handler) workSaveHandler = null;
  };
}

/** 判断同页 Work 保存处理器是否已挂载。 */
export function hasWorkSaveHandler(): boolean {
  return workSaveHandler !== null;
}

/** 通过同页处理器直接交付 Work 保存请求。 */
export async function requestWorkSave(
  request: WorkSaveRequest,
): Promise<WorkSaveResult> {
  if (!workSaveHandler) {
    throw new Error("工作台保存处理器尚未就绪");
  }
  return workSaveHandler(request);
}

/** 注册同页插件面板打开处理器；返回注销函数。 */
export function registerOpenPluginPanelHandler(
  handler: OpenPluginPanelHandler,
): () => void {
  openPluginPanelHandler = handler;
  return () => {
    if (openPluginPanelHandler === handler) openPluginPanelHandler = null;
  };
}

/** 请求打开侧栏插件面板：优先走同页注册回调。 */
export function dispatchOpenPluginPanel(
  pluginId: string,
  entryId: string,
): boolean {
  if (!openPluginPanelHandler) return false;
  openPluginPanelHandler(pluginId, entryId);
  return true;
}

/** 注册同页管理文档打开处理器；返回注销函数。 */
export function registerOpenManagementHandler(
  handler: OpenManagementHandler,
): () => void {
  openManagementHandler = handler;
  return () => {
    if (openManagementHandler === handler) openManagementHandler = null;
  };
}

/** 请求打开管理文档：优先走同页注册回调。 */
export function dispatchOpenManagement(target: ManagementTarget): boolean {
  if (!openManagementHandler) return false;
  openManagementHandler(target);
  return true;
}

/** 通知宿主本地接入凭据失效（401）。 */
export function notifyCodeAccessLost(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LOCAL_ACCESS_LOST_EVENT_NAME));
}

/**
 * 广播插件库存变更事件。
 * `sourceClientId` 标识发起变更的宿主客户端实例，同页其他客户端仍需收到并刷新库存，
 * 只有发出方自身跳过二次重放。
 */
export function notifyHostPluginInventoryChanged(
  sourceClientId?: string,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ sourceClientId?: string }>(
      PLUGIN_INVENTORY_CHANGED_EVENT_NAME,
      { detail: sourceClientId ? { sourceClientId } : {} },
    ),
  );
}

export function getPluginInventoryChangeSourceClientId(
  event: Event,
): string | undefined {
  if (!(event instanceof CustomEvent)) return undefined;
  const detail = event.detail as { sourceClientId?: unknown } | undefined;
  return typeof detail?.sourceClientId === "string"
    ? detail.sourceClientId
    : undefined;
}
