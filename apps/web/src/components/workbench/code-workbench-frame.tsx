"use client";

import type {
  ExecutionMode,
  ManagementTarget,
  WorkbenchMode,
  WorkbenchModes,
} from "@kenfutwork/shared";
import { ThemeComponentsContext, useThemeComponents } from "@kenfutwork/ui";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DatabaseWorkbenchModal } from "@/components/database/DatabaseWorkbenchHosts";
import {
  DATABASE_SEND_TO_AI_EVENT,
  DATABASE_SHELL_SYNC_EVENT,
  type DatabasePlacement,
  useDatabaseWorkbenchStore,
} from "@/components/database/database-store";
import { LoadingScreen } from "@/components/loading-screen";
import {
  applyTheme,
  CODE_THEME_CHANGE_EVENT,
  isTheme,
  normalizeThemePreference,
  THEME_PREFERENCE_EVENT,
  type Theme,
} from "@/components/workbench/zcode/useTheme";
import { triggerDownload } from "@/lib/download";
import { getServerBaseUrl } from "@/lib/env";
import { toNextTheme } from "@/lib/instance-theme";
import { useLocalInstance } from "@/lib/local-instance-context";
import {
  type PluginPanelEntry,
  PluginPanelOverlay,
  usePluginPanels,
} from "@/lib/plugin-panels";
import { saveWorkDocument } from "@/lib/server-api";
import {
  registerWorkSaveHandler,
  type WorkSaveRequest,
  type WorkSaveResult,
} from "@/lib/workbench-host-bridge";
import { dispatchHostNewTask } from "./zcode/host/hostNewTask";
import type { CodeHttpChannelClient } from "./zcode/host/httpChannelClient";

const CodeWorkbenchHost = dynamic(
  () =>
    import("./zcode/host/CodeWorkbenchHost").then(
      (module) => module.CodeWorkbenchHost,
    ),
  { ssr: false },
);

// 创作模式画布按需懒加载到同页 React 树中，避免挂载第二套 `/canvas` iframe 与 React 实例，
// 同时不影响 Code 模式冷启动首屏 JS 体积。
const InlineCanvasWorkspaceEditor = dynamic(
  () =>
    import("@/components/canvas-workspace-editor").then(
      (module) => module.InlineCanvasWorkspaceEditor,
    ),
  { ssr: false },
);

// 数据库工作台右侧面板与主区视图按需懒加载，不增加工作台首屏体积。
const InlineDatabaseSurface = dynamic(
  () =>
    import("@/components/database/DatabaseWorkbenchHosts").then(
      (module) => module.DatabaseSurfaceHost,
    ),
  { ssr: false },
);

const DEFAULT_MODES: WorkbenchModes = ["code", "design"];

// 设置页覆盖工作台时优先更新可见控件。返回工作台时立即使用当前主题。
function WorkbenchTheme({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const theme = useThemeComponents();
  const deferred = useDeferredValue(theme);
  return (
    <ThemeComponentsContext value={active ? theme : deferred}>
      {children}
    </ThemeComponentsContext>
  );
}

/** 同页挂载 Code 工作台宿主，取消跨 iframe 边界。 */
export function CodeWorkbenchFrame({
  mode,
  active = true,
  onOpenManagement,
  onHostClientChange,
  onShellMounted,
  availableModes = DEFAULT_MODES,
  canvasId,
  newTaskRequest,
}: {
  /** 当前工作台模式（深链解析结果）；融合后 Design/Flow 是壳内视图，由这里推给壳。 */
  mode?: WorkbenchMode;
  active?: boolean;
  onOpenManagement?: (target: ManagementTarget) => void;
  /** 将主工作台已连接的宿主通道共享给同页管理文档，免建第二条 SSE 长连接。 */
  onHostClientChange?: (client: CodeHttpChannelClient | null) => void;
  /** 主工作台完成首帧渲染后通知外层，用于安排设置页等非首屏模块的空闲预热。 */
  onShellMounted?: () => void;
  availableModes?: WorkbenchModes;
  canvasId?: string;
  /** 管理文档转来的新任务意图；id 变化时推送一次（壳负责建草稿）。 */
  newTaskRequest?: { id: number; prompt: string; executionMode: ExecutionMode };
}) {
  // 本地实例的主人即当前用户（DEC-20 免账户）：侧栏底部显示用户而不是「连接使用」。
  const { instance: localInstance } = useLocalInstance();
  const [activePanel, setActivePanel] = useState<PluginPanelEntry | null>(null);
  // 壳层应用挂载前由这一屏盖住：启动链路自始至终只有一张加载屏，
  // 不再在加载期间露出任何半成品界面。
  const [shellMounted, setShellMounted] = useState(false);
  // 侧栏插件按父页当前主区模式过滤（work 视图沿用 code 作用域；shared 恒可见）。
  const pluginMode =
    mode === "design" || mode === "flow" ? mode : ("code" as const);
  const {
    panels,
    refresh: refreshPanels,
    error: panelError,
  } = usePluginPanels(null, "sidebar", pluginMode);

  // 壳层挂了或信号丢了，都不能把用户永久关在加载屏后面：到点放行，露出壳层自己的状态。
  // 15s 是一次性兜底常量（非运行可调治理项），远大于本机冷启动实测耗时。
  useEffect(() => {
    if (shellMounted) return;
    const timer = setTimeout(() => setShellMounted(true), 15_000);
    return () => clearTimeout(timer);
  }, [shellMounted]);

  const panelRequest = useRef(0);
  useEffect(
    () => () => {
      panelRequest.current++;
    },
    [],
  );
  useEffect(() => {
    setActivePanel((current) =>
      current
        ? (panels.find((panel) => panel.id === current.id) ?? null)
        : null,
    );
  }, [panels]);

  const workSaves = useRef(new Map<string, Promise<WorkSaveResult>>());
  useEffect(() => {
    return registerWorkSaveHandler((request: WorkSaveRequest) => {
      const existing = workSaves.current.get(request.saveId);
      if (existing) return existing;
      const delivery = (async (): Promise<WorkSaveResult> => {
        let error: string | null = null;
        let path: string | null = null;
        let savedRelativePath: string | undefined;
        try {
          if (request.projectId && request.assetId && request.relativePath) {
            // 绑定了项目目录：保存到项目主目录，失败就说原因，不偷偷退回下载目录。
            const saved = await saveWorkDocument(null, {
              projectId: request.projectId,
              assetId: request.assetId,
              relativePath: request.relativePath,
              mimeType: request.mimeType ?? "application/octet-stream",
              bytes: request.bytes,
            });
            savedRelativePath = saved.relativePath;
          } else {
            path =
              (await triggerDownload(
                request.fileName,
                new Blob([request.bytes], {
                  type: request.mimeType ?? "application/octet-stream",
                }),
                { browserFallback: false },
              )) ?? null;
          }
        } catch (cause) {
          error = cause instanceof Error ? cause.message : String(cause);
        }
        return {
          saveId: request.saveId,
          ok: !error,
          error,
          path,
          ...(savedRelativePath !== undefined
            ? { relativePath: savedRelativePath }
            : {}),
        };
      })();
      workSaves.current.set(request.saveId, delivery);
      return delivery;
    });
  }, []);

  const handleOpenPluginPanel = useCallback(
    (pluginId: string, entryId: string) => {
      if (!active) return;
      // 数据库插件走原生三态 React 工作台（弹窗/全屏 ↔ 右侧画布位 ↔ 占满右侧主区），不套 iframe 壳。
      if (
        entryId === "database-sidebar" ||
        pluginId === "kenfutwork-database"
      ) {
        setActivePanel(null);
        useDatabaseWorkbenchStore.getState().openFromSidebar();
        return;
      }
      const current = ++panelRequest.current;
      // 聚焦的并发读可使本次读取过期；仅补读库存，不重复写入。
      void refreshPanels()
        .then((entries) =>
          current === panelRequest.current
            ? (entries ?? refreshPanels())
            : null,
        )
        .then((entries) => {
          if (current !== panelRequest.current) return;
          setActivePanel(
            entries?.find(
              (entry) =>
                entry.pluginId === pluginId && entry.entryId === entryId,
            ) ?? null,
          );
        });
    },
    [active, refreshPanels],
  );

  // 同页外观主题同步：next-themes 解析结果直接同步到 Code UI 主题系统，
  // 壳内切换也直接回写 next-themes。
  const { theme: nextTheme, resolvedTheme, setTheme } = useTheme();
  const setThemeRef = useRef(setTheme);
  setThemeRef.current = setTheme;

  useEffect(() => {
    if (resolvedTheme !== "dark" && resolvedTheme !== "light") return;
    const zcodePreference: Theme =
      nextTheme === "system"
        ? "system"
        : resolvedTheme === "dark"
          ? "zai-dark"
          : "zai-light";
    localStorage.setItem("zcode-theme", zcodePreference);
    applyTheme(zcodePreference);
    window.dispatchEvent(
      new CustomEvent<Theme>(THEME_PREFERENCE_EVENT, {
        detail: zcodePreference,
      }),
    );
  }, [nextTheme, resolvedTheme]);

  useEffect(() => {
    const handleCodeThemeChange = (event: Event) => {
      const candidate = (event as CustomEvent<Theme>).detail;
      if (typeof candidate !== "string" || !isTheme(candidate)) return;
      const normalized = normalizeThemePreference(candidate);
      if (
        normalized === "zai-dark" ||
        normalized === "zai-light" ||
        normalized === "system"
      ) {
        setThemeRef.current(toNextTheme(normalized));
      }
    };
    window.addEventListener(CODE_THEME_CHANGE_EVENT, handleCodeThemeChange);
    return () => {
      window.removeEventListener(
        CODE_THEME_CHANGE_EVENT,
        handleCodeThemeChange,
      );
      document.documentElement.classList.remove(
        "theme-zai-light",
        "theme-zai-dark",
      );
    };
  }, []);

  // 壳层关闭右侧数据库 Tab 或用户切走主区视图时反向同步数据库 Store 状态。
  useEffect(() => {
    const onShellSync = (event: Event) => {
      const detail = (event as CustomEvent<{ placement?: DatabasePlacement }>)
        .detail;
      if (!detail?.placement) return;
      useDatabaseWorkbenchStore
        .getState()
        .syncPlacementFromShell(detail.placement);
    };
    const onSendToAi = (event: Event) => {
      const prompt = (event as CustomEvent<{ prompt?: string }>).detail?.prompt;
      if (!prompt?.trim()) return;
      const store = useDatabaseWorkbenchStore.getState();
      if (store.placement !== "side-pane") {
        // 发给 AI 时自动停靠到右侧面板（画布位置），让用户同时看见左侧 AI 对话与右侧数据库。
        store.setPlacement("side-pane");
      }
      dispatchHostNewTask({ prompt, executionMode: "agent" });
    };
    window.addEventListener(DATABASE_SHELL_SYNC_EVENT, onShellSync);
    window.addEventListener(DATABASE_SEND_TO_AI_EVENT, onSendToAi);
    return () => {
      window.removeEventListener(DATABASE_SHELL_SYNC_EVENT, onShellSync);
      window.removeEventListener(DATABASE_SEND_TO_AI_EVENT, onSendToAi);
    };
  }, []);

  const apiBase = useMemo(() => {
    const origin =
      typeof window !== "undefined"
        ? window.location.origin
        : "http://127.0.0.1:3000";
    return new URL(getServerBaseUrl() || origin, origin)
      .toString()
      .replace(/\/$/, "");
  }, []);

  const hostUser = useMemo(
    () =>
      localInstance
        ? {
            id: localInstance.instanceId,
            username: "local",
            displayName: "本地用户",
          }
        : null,
    [localInstance],
  );

  const onShellMountedRef = useRef(onShellMounted);
  onShellMountedRef.current = onShellMounted;

  const handleMounted = useCallback(() => {
    setShellMounted(true);
    onShellMountedRef.current?.();
  }, []);

  return (
    <WorkbenchTheme active={active}>
      <CodeWorkbenchHost
        apiBase={apiBase}
        user={hostUser}
        availableModes={availableModes}
        active={active}
        {...(mode !== undefined ? { mode } : {})}
        {...(canvasId ? { canvasId } : {})}
        {...(newTaskRequest ? { newTaskRequest } : {})}
        {...(onOpenManagement ? { onOpenManagement } : {})}
        {...(onHostClientChange ? { onClientChange: onHostClientChange } : {})}
        onOpenPluginPanel={handleOpenPluginPanel}
        inlineCanvasEditor={InlineCanvasWorkspaceEditor}
        inlineDatabaseSurface={InlineDatabaseSurface}
        onMounted={handleMounted}
      />
      {!shellMounted ? <LoadingScreen /> : null}
      {panelError ? (
        <p
          role="alert"
          className="fixed bottom-14 right-3 text-sm text-destructive"
        >
          {panelError}
        </p>
      ) : null}
      {activePanel && (
        <PluginPanelOverlay
          panel={activePanel}
          active={active}
          onClose={() => {
            panelRequest.current++;
            setActivePanel(null);
          }}
        />
      )}
      <DatabaseWorkbenchModal active={active} />
    </WorkbenchTheme>
  );
}
