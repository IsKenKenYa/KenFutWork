"use client";

import type {
  ExecutionMode,
  ManagementTarget,
  WorkbenchMode,
  WorkbenchModes,
} from "@kenfutwork/shared";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadingScreen } from "@/components/loading-screen";
import { InstantWorkbenchShell } from "@/components/workbench/instant-workbench-shell";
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
  readWorkbenchBootSnapshot,
  type WorkbenchBootSnapshot,
  writeWorkbenchBootSnapshot,
} from "@/lib/workbench-boot-snapshot";
import {
  registerWorkSaveHandler,
  type WorkSaveRequest,
  type WorkSaveResult,
} from "@/lib/workbench-host-bridge";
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

const DEFAULT_MODES: WorkbenchModes = ["code", "design"];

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
  // 壳层应用挂载前由极速交互外壳（有本地脱敏快照时）或唯一加载屏盖住。
  const [shellMounted, setShellMounted] = useState(false);
  const [bootSnapshot, setBootSnapshot] =
    useState<WorkbenchBootSnapshot | null>(null);
  const [earlyDraftPrompt, setEarlyDraftPrompt] = useState("");
  const [earlyDraftQueued, setEarlyDraftQueued] = useState(false);
  const [handoffTaskRequest, setHandoffTaskRequest] = useState<{
    id: number;
    prompt: string;
    executionMode: ExecutionMode;
  } | null>(null);
  const earlyDraftRef = useRef("");
  earlyDraftRef.current = earlyDraftPrompt;
  const handoffSeqRef = useRef(10_000);

  // 在浏览器首帧绘制前同步读出本地脱敏启动快照，避免 SSR 水合不一致且首帧零闪烁。
  useLayoutEffect(() => {
    setBootSnapshot(readWorkbenchBootSnapshot());
  }, []);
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
  const { resolvedTheme, setTheme } = useTheme();
  const setThemeRef = useRef(setTheme);
  setThemeRef.current = setTheme;

  useEffect(() => {
    if (resolvedTheme !== "dark" && resolvedTheme !== "light") return;
    const zcodeTheme = resolvedTheme === "dark" ? "zai-dark" : "zai-light";
    localStorage.setItem("zcode-theme", zcodeTheme);
    applyTheme(zcodeTheme);
    window.dispatchEvent(
      new CustomEvent<Theme>(THEME_PREFERENCE_EVENT, { detail: zcodeTheme }),
    );
  }, [resolvedTheme]);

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
  const availableModesRef = useRef(availableModes);
  availableModesRef.current = availableModes;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const handleWorkspacesLoaded = useCallback(
    (
      workspaces: ReadonlyArray<{ id: string; name: string; kind?: string }>,
    ) => {
      writeWorkbenchBootSnapshot({
        activeMode: modeRef.current ?? "code",
        availableModes: availableModesRef.current,
        workspaces,
      });
    },
    [],
  );

  const handleMounted = useCallback(() => {
    const typed = earlyDraftRef.current.trim();
    if (typed.length > 0) {
      handoffSeqRef.current += 1;
      setHandoffTaskRequest({
        id: handoffSeqRef.current,
        prompt: typed,
        executionMode: "agent",
      });
      setEarlyDraftPrompt("");
      setEarlyDraftQueued(false);
    }
    setShellMounted(true);
    onShellMountedRef.current?.();
  }, []);

  const effectiveNewTaskRequest = newTaskRequest ?? handoffTaskRequest;

  return (
    <>
      <CodeWorkbenchHost
        apiBase={apiBase}
        user={hostUser}
        availableModes={availableModes}
        active={active}
        {...(mode !== undefined ? { mode } : {})}
        {...(canvasId ? { canvasId } : {})}
        {...(effectiveNewTaskRequest
          ? { newTaskRequest: effectiveNewTaskRequest }
          : {})}
        {...(onOpenManagement ? { onOpenManagement } : {})}
        {...(onHostClientChange ? { onClientChange: onHostClientChange } : {})}
        onWorkspacesLoaded={handleWorkspacesLoaded}
        onOpenPluginPanel={handleOpenPluginPanel}
        inlineCanvasEditor={InlineCanvasWorkspaceEditor}
        onMounted={handleMounted}
      />
      {!shellMounted ? (
        bootSnapshot ? (
          <InstantWorkbenchShell
            snapshot={bootSnapshot}
            draftPrompt={earlyDraftPrompt}
            queuedSubmit={earlyDraftQueued}
            onDraftChange={setEarlyDraftPrompt}
            onQueueSubmit={() => setEarlyDraftQueued(true)}
          />
        ) : (
          <LoadingScreen />
        )
      ) : null}
      {panelError ? (
        <p
          role="alert"
          className="fixed bottom-14 right-3 text-sm text-destructive"
        >
          {panelError}
        </p>
      ) : null}
      <PluginPanelOverlay
        panel={activePanel}
        active={active}
        onClose={() => {
          panelRequest.current++;
          setActivePanel(null);
        }}
      />
    </>
  );
}
