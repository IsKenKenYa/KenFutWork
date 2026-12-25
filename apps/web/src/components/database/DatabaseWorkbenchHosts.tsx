"use client";

import { Dialog, DialogContent, DialogTitle } from "@kenfutwork/ui";
import { Loader2 } from "lucide-react";
import { lazy, Suspense } from "react";
import { useDatabaseWorkbenchStore } from "./database-store";

// 重型数据库 IDE（CodeMirror 6 / sql-formatter / TanStack Table）仅在用户打开数据库时按需懒加载，
// 确保 /workbench 冷启动首屏 JS 体积增加 0 KB。
const LazyDatabaseWorkbench = lazy(() =>
  import("./DatabaseWorkbench").then((module) => ({
    default: module.DatabaseWorkbench,
  })),
);

function DatabaseWorkbenchFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center gap-2 bg-background text-xs text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      正在加载数据库工作台...
    </div>
  );
}

const DATABASE_NESTED_POPUP_SELECTOR =
  '[data-slot="select-content"][data-state="open"], [role="listbox"], [data-testid="database-action-dialog"], [data-testid="database-audit-detail-dialog"], [data-testid="database-ddl-preview-dialog"], [data-testid="database-grid-preview-dialog"], [data-testid="database-grid-inspect-dialog"], [data-testid="database-tree-context-menu"], [data-testid="database-toolbar-overflow-menu"], [data-testid="database-cell-inline-input"]';

/**
 * 形态 1：侧边栏悬浮弹窗 / 全屏弹窗（同米家、知识库弹窗风格，挂在 CodeWorkbenchFrame 顶层）。
 */
export function DatabaseWorkbenchModal({
  active = true,
}: {
  active?: boolean;
}) {
  const placement = useDatabaseWorkbenchStore((s) => s.placement);
  const closeWorkbench = useDatabaseWorkbenchStore((s) => s.closeWorkbench);

  const visible =
    active && (placement === "modal" || placement === "modal-max");

  const isMax = placement === "modal-max";

  return (
    <Dialog
      open={visible}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeWorkbench();
      }}
    >
      <DialogContent
        size="xl"
        showCloseButton={false}
        aria-label="数据库工作台"
        aria-describedby={undefined}
        data-testid="database-workbench-modal"
        overlayProps={{ className: "z-[65] bg-black/40 backdrop-blur-[1px]" }}
        onEscapeKeyDown={(event) => {
          if (document.querySelector(DATABASE_NESTED_POPUP_SELECTOR)) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (document.querySelector(DATABASE_NESTED_POPUP_SELECTOR)) {
            event.preventDefault();
          }
        }}
        className={`z-[65] flex gap-0 overflow-hidden bg-background p-0 shadow-2xl ${
          isMax
            ? "h-dvh max-h-dvh w-screen max-w-none rounded-none border-0 sm:max-w-none"
            : "h-[86vh] max-h-[86vh] w-[92vw] max-w-[1320px] rounded-2xl border-border/80 sm:max-w-[1320px]"
        }`}
      >
        <DialogTitle className="sr-only">数据库工作台</DialogTitle>
        <Suspense fallback={<DatabaseWorkbenchFallback />}>
          <LazyDatabaseWorkbench surfaceMode={isMax ? "modal-max" : "modal"} />
        </Suspense>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 形态 2（右侧画布槽位 side-pane）与形态 3（右侧全主区 main-full）的注入承载组件。
 */
export function DatabaseSurfaceHost({
  surfaceMode,
}: {
  surfaceMode: "side-pane" | "main-full";
}) {
  return (
    <div
      data-workspace-pane-surface="true"
      className="h-full min-h-0 w-full bg-background"
      data-testid={
        surfaceMode === "side-pane"
          ? "database-side-pane-host"
          : "database-main-surface-host"
      }
    >
      <Suspense fallback={<DatabaseWorkbenchFallback />}>
        <LazyDatabaseWorkbench surfaceMode={surfaceMode} />
      </Suspense>
    </div>
  );
}
