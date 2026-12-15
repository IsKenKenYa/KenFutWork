import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import type { DocumentPaneRendererProps } from "./DocumentPane";

/**
 * 数据库三态承载面与壳层之间的低耦合事件通道（DEC-27 / DB-4）：
 * - `DATABASE_PLACEMENT_EVENT`：工作台工具栏切换形态（modal / modal-max / side-pane / main-full / closed）通知壳层；
 * - `DATABASE_SHELL_SYNC_EVENT`：壳层关闭右侧 Tab 或用户切走主区视图时反向通知数据库 Store 收口状态。
 */
export const DATABASE_PLACEMENT_EVENT = "kenfutwork:database-placement";
export const DATABASE_SHELL_SYNC_EVENT = "kenfutwork:database-shell-sync";

export type DatabaseSurfaceMode = "side-pane" | "main-full";

export interface DatabaseSurfaceRendererProps {
  surfaceMode: DatabaseSurfaceMode;
}

const DatabaseSurfaceRendererContext =
  createContext<ComponentType<DatabaseSurfaceRendererProps> | null>(null);

export function DatabaseSurfaceRendererProvider({
  component,
  children,
}: {
  component: ComponentType<DatabaseSurfaceRendererProps> | null;
  children: ReactNode;
}) {
  return (
    <DatabaseSurfaceRendererContext.Provider value={component}>
      {children}
    </DatabaseSurfaceRendererContext.Provider>
  );
}

/** 形态 2：右侧内容面板（画布位置 DocumentPane），与左侧 AI 对话并排。 */
export function DatabaseDocumentPaneView({
  isVisible,
}: DocumentPaneRendererProps) {
  const Renderer = useContext(DatabaseSurfaceRendererContext);
  if (!isVisible) return null;
  if (!Renderer) {
    return (
      <div
        role="alert"
        className="flex h-full items-center justify-center text-xs text-muted-foreground"
      >
        数据库工作台组件未注册
      </div>
    );
  }
  return <Renderer surfaceMode="side-pane" />;
}

/** 形态 3：占满整个右侧主区（类 Work 模式组件，挂在 WorkspaceShellLayout 内嵌面）。 */
export function HostDatabaseSurface({ active = true }: { active?: boolean }) {
  const Renderer = useContext(DatabaseSurfaceRendererContext);
  if (!active || !Renderer) return null;
  return (
    <div
      className="h-full min-h-0 w-full bg-background"
      data-testid="database-main-surface-host"
    >
      <Renderer surfaceMode="main-full" />
    </div>
  );
}
