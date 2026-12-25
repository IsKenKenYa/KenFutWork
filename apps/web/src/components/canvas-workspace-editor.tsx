"use client";

import {
  type CanvasNode,
  type CanvasStoreApi,
  canvasThemeTokensToCssVars,
} from "@kenfut/canvas";
import type {
  CanvasContent,
  CanvasDetail,
  CanvasDocumentUpdatedMessage,
} from "@kenfutwork/shared";
import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import { FolderSync, PanelsTopLeft } from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  ButtonGroup,
  ButtonGroupItem,
  GlassGroup,
  useLiquidGlassRuntime,
} from "@/components/ui";
import { PluginPanelButtons } from "@/lib/plugin-panels";
import { useWebSocket } from "../hooks/use-websocket";
import {
  canvasWorkbenchUrl,
  createCanvasRefreshCoordinator,
  installCanvasEditorBridge,
} from "../lib/canvas-editor-bridge";
import {
  ApiAccessError,
  ApiApplicationError,
  fetchCanvas,
  fetchProject,
  restoreCanvasAssets,
  syncProjectFolderCanvases,
} from "../lib/server-api";
import { BrandKitModal } from "./brand-kit-modal";
import { BrandKitSelector } from "./brand-kit-selector";
import {
  type CanvasSelectedElement,
  KenFutCanvasHost,
  type KenFutCanvasHostActions,
} from "./canvas/kenfut-canvas-host";
import { useKenFutCanvasTheme } from "./canvas/kenfut-canvas-toolbar";
import { CanvasInspector } from "./canvas-inspector";
import { CanvasLogoMenu } from "./canvas-logo-menu";
import { EditableCanvasName } from "./editable-canvas-name";
import { LoadingScreen } from "./loading-screen";
import type { InlineCanvasEditorProps } from "./workbench/zcode/host/CanvasDocumentView";
import { dispatchCanvasNodeToChat } from "./workbench/zcode/host/canvasChatBridge";
import { CANVAS_DOCUMENT_UPDATED_EVENT } from "./workbench/zcode/host/canvasDocumentNavigation";
import { installHostWorkspaceActivity } from "./workbench/zcode/host/workspaceActivity";

/**
 * 同页内联模式下的项目元数据短缓存（项目名 + 品牌套件 id）：
 * 同一项目内切换画布或新开第二个画布标签时跳过重复 `GET /api/projects/:id` 往返。
 */
const INLINE_PROJECT_META_TTL_MS = 30_000;
const inlineProjectMetaCache = new Map<
  string,
  {
    name: string;
    brandKitId: string | null;
    expiresAt: number;
    fetchRef: typeof globalThis.fetch;
  }
>();

export interface CanvasWorkspaceEditorProps {
  canvasId: string | null;
  editorMode: boolean;
  /** 独立路由 `/canvas` 在非编辑态时跳转回 `/workbench` 的回调。 */
  onRedirectToWorkbench?: (url: string) => void;
  /** 同页内联挂进工作台时传入；省略则走独立 `/canvas` 页面的父框 postMessage 桥。 */
  inlineHost?: InlineCanvasEditorProps;
}

export function CanvasWorkspaceEditor({
  canvasId,
  editorMode,
  onRedirectToWorkbench,
  inlineHost,
}: CanvasWorkspaceEditorProps) {
  const isInline = Boolean(inlineHost);
  const isVisible = inlineHost ? inlineHost.isVisible : true;
  const inlineHostRef = useRef(inlineHost);
  inlineHostRef.current = inlineHost;
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const [canvasTheme, , followWorkbench, , hostTheme] = useKenFutCanvasTheme();
  const [topBarElement, setTopBarElement] = useState<HTMLDivElement | null>(
    null,
  );
  const [centerToolbarSlot, setCenterToolbarSlot] =
    useState<HTMLDivElement | null>(null);
  const [trailingToolbarSlot, setTrailingToolbarSlot] =
    useState<HTMLDivElement | null>(null);
  const [topClearancePx, setTopClearancePx] = useState(36);

  useEffect(() => {
    if (!topBarElement) return;
    const syncHeight = () => {
      const next = Math.round(topBarElement.getBoundingClientRect().height);
      if (next > 0) {
        setTopClearancePx((prev) => (prev === next ? prev : next));
      }
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(topBarElement);
    return () => ro.disconnect();
  }, [topBarElement]);

  const resolvedCanvasTheme = followWorkbench
    ? (hostTheme.basePreset ?? canvasTheme)
    : canvasTheme;
  const hostCanvasThemeStyle = useMemo<CSSProperties>(
    () =>
      ({
        ...(followWorkbench
          ? canvasThemeTokensToCssVars(hostTheme.tokens)
          : {}),
        "--kfc-host-floating-bar-top": `${Math.max(56, topClearancePx + 20)}px`,
      }) as CSSProperties,
    [followWorkbench, hostTheme.tokens, topClearancePx],
  );

  useEffect(() => {
    if (isInline) return;
    return installHostWorkspaceActivity(window.parent);
  }, [isInline]);

  const [canvasData, setCanvasData] = useState<{
    id: string;
    name: string;
    projectId: string;
    revision: string;
    content: CanvasContent;
  } | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] = useState<{
    revision: string;
    content: CanvasContent;
  } | null>(null);
  const [canvasRevision, setCanvasRevision] = useState<string | null>(null);
  const canvasRevisionRef = useRef(canvasRevision);
  const prepareCanvasAssetOperationRef = useRef<{
    canvasId: string;
    prepare: () => Promise<string | null>;
  } | null>(null);
  const prepareCanvasAssetOperation = useCallback(async () => {
    const registered = prepareCanvasAssetOperationRef.current;
    if (!registered || activeCanvasIdRef.current !== registered.canvasId)
      return null;
    const revision = await registered.prepare();
    return activeCanvasIdRef.current === registered.canvasId ? revision : null;
  }, []);
  const registerCanvasAssetOperation = useCallback(
    (prepare: () => Promise<string | null>) => {
      if (canvasData)
        prepareCanvasAssetOperationRef.current = {
          canvasId: canvasData.id,
          prepare,
        };
    },
    [canvasData],
  );
  const [error, setError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncingFolder, setSyncingFolder] = useState(false);
  const [folderSyncFeedback, setFolderSyncFeedback] = useState<string | null>(
    null,
  );
  const folderSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [standaloneTaskId, setStandaloneTaskId] = useState<string | null>(null);
  const activeTaskId = inlineHost ? inlineHost.activeTaskId : standaloneTaskId;
  const [brandKitId, setBrandKitId] = useState<string | null>(null);
  const [brandKitOpen, setBrandKitOpen] = useState(false);
  const [projectName, setProjectName] = useState("未命名项目");
  const selectedCanvasElementsRef = useRef<CanvasSelectedElement[]>([]);
  const bridgeRef = useRef<ReturnType<typeof installCanvasEditorBridge> | null>(
    null,
  );
  const remoteSyncWaitersRef = useRef(new Map<string, () => void>());
  const activeCanvasIdRef = useRef(canvasId);
  activeCanvasIdRef.current = canvasData?.id === canvasId ? canvasId : null;
  const [canvasStore, setCanvasStore] = useState<CanvasStoreApi | null>(null);
  const [hostActions, setHostActions] =
    useState<KenFutCanvasHostActions | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const accessToken = null;
  // 画布截图 RPC 仍由真实编辑器提供；会话运行与消息由共享宿主持有。
  const ws = useWebSocket({ documentScope: canvasId ?? undefined });

  const publishDocumentUpdated = useCallback(
    (message: CanvasDocumentUpdatedMessage) => {
      if (inlineHostRef.current) {
        inlineHostRef.current.onDocumentUpdated(message);
      } else {
        bridgeRef.current?.publishDocumentUpdated(message);
      }
    },
    [],
  );

  const publishContext = useCallback(
    (elements: CanvasSelectedElement[], nextBrandKitId: string | null) => {
      if (inlineHostRef.current) {
        inlineHostRef.current.onContextChange({
          selectedCanvasElements: elements,
          brandKitId: nextBrandKitId,
        });
      } else {
        bridgeRef.current?.publishContext(elements, nextBrandKitId);
      }
    },
    [],
  );

  // 同页隐藏标签重新切回可见时触发容器尺寸重算，避免画布视口偏移。
  useEffect(() => {
    if (!isInline || !isVisible) return;
    const frameId = requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    return () => cancelAnimationFrame(frameId);
  }, [isInline, isVisible]);

  const handleRevisionChanged = useCallback((revision: string) => {
    canvasRevisionRef.current = revision;
    setCanvasRevision(revision);
  }, []);
  const handleEditorRevisionChanged = useCallback(
    (revision: string) => {
      if (!canvasData || activeCanvasIdRef.current !== canvasData.id) return;
      handleRevisionChanged(revision);
    },
    [canvasData, handleRevisionChanged],
  );
  const handleRemoteSnapshotHandled = useCallback(
    (revision: string) => {
      if (!canvasData || activeCanvasIdRef.current !== canvasData.id) return;
      setRemoteSnapshot((snapshot) =>
        snapshot?.revision === revision ? null : snapshot,
      );
      remoteSyncWaitersRef.current.get(revision)?.();
      remoteSyncWaitersRef.current.delete(revision);
    },
    [canvasData],
  );
  const markCanvasDeleted = useCallback(
    (id: string, projectId: string) => {
      if (activeCanvasIdRef.current !== id) return;
      publishDocumentUpdated({
        type: "canvas.document.updated",
        canvasId: id,
        projectId,
        deleted: true,
      });
      activeCanvasIdRef.current = null;
      for (const resolve of remoteSyncWaitersRef.current.values()) resolve();
      remoteSyncWaitersRef.current.clear();
      setRemoteSnapshot(null);
      setCanvasData(null);
      setError("画布已删除，请选择其他画布");
    },
    [publishDocumentUpdated],
  );
  const refreshCanvas = useCallback(async () => {
    if (!canvasData || activeCanvasIdRef.current !== canvasData.id) return;
    let canvas: Awaited<ReturnType<typeof fetchCanvas>>["canvas"];
    try {
      ({ canvas } = await fetchCanvas(accessToken, canvasData.id));
    } catch (err) {
      if (
        err instanceof ApiApplicationError &&
        err.code === "canvas_not_found"
      ) {
        markCanvasDeleted(canvasData.id, canvasData.projectId);
        return;
      }
      throw err;
    }
    if (activeCanvasIdRef.current !== canvasData.id) return;
    if (canvas.projectId !== canvasData.projectId)
      throw new Error("画布所属项目已变更，请重新打开");
    if (canvas.revision === canvasRevisionRef.current) return;
    await new Promise<void>((resolve) => {
      remoteSyncWaitersRef.current.set(canvas.revision, resolve);
      setRemoteSnapshot({
        revision: canvas.revision,
        content: {
          ...createEmptyCanvasDocument({ id: canvas.id }),
          ...canvas.content,
        },
      });
    });
  }, [canvasData, markCanvasDeleted]);
  const refreshCanvasRef = useRef(refreshCanvas);
  refreshCanvasRef.current = refreshCanvas;
  const refreshCoordinatorRef = useRef<ReturnType<
    typeof createCanvasRefreshCoordinator
  > | null>(null);
  useEffect(() => {
    activeCanvasIdRef.current = canvasId;
    const coordinator = createCanvasRefreshCoordinator(() => {
      if (activeCanvasIdRef.current !== canvasId) return Promise.resolve();
      return refreshCanvasRef.current();
    });
    refreshCoordinatorRef.current = coordinator;
    return () => {
      coordinator.dispose();
      if (refreshCoordinatorRef.current === coordinator)
        refreshCoordinatorRef.current = null;
      if (activeCanvasIdRef.current === canvasId)
        activeCanvasIdRef.current = null;
      for (const resolve of remoteSyncWaitersRef.current.values()) resolve();
      remoteSyncWaitersRef.current.clear();
    };
  }, [canvasId]);
  const handleCanvasSync = useCallback(async () => {
    setSyncError(null);
    try {
      await refreshCoordinatorRef.current?.refresh();
    } catch (err) {
      setSyncError("画布同步失败，请重试");
      throw err;
    }
  }, []);
  useEffect(() => {
    if (!editorMode || !canvasData || !ws.connected) return;
    const targetId = canvasData.id;
    let active = true;
    const refresh = () => {
      if (active && activeCanvasIdRef.current === targetId)
        void handleCanvasSync().catch(() => {});
    };
    // 先监听再恢复订阅；ACK之后用文件事实补放，不接纳任何旧Task运行或媒体插入。
    const release = ws.onEvent((event) => {
      if (event.type === "canvas.sync") refresh();
    });
    const releaseDocuments = ws.onDocumentUpdated((message) => {
      if (
        !active ||
        activeCanvasIdRef.current !== targetId ||
        message.canvasId !== targetId ||
        message.projectId !== canvasData.projectId
      )
        return;
      if (message.deleted) {
        markCanvasDeleted(targetId, canvasData.projectId);
      } else {
        publishDocumentUpdated(message);
        refresh();
      }
    });
    ws.resumeCanvas(targetId, (ack) => {
      if (!active || activeCanvasIdRef.current !== targetId) return;
      if (
        ack.payload.status !== "rejected" &&
        ack.payload.canvasId === targetId
      ) {
        // 服务端在恢复确认里携带当前权威修订号且与已加载快照一致时，跳过重复全量拉取。
        if (
          typeof ack.payload.revision === "string" &&
          ack.payload.revision.length > 0 &&
          ack.payload.revision === canvasRevisionRef.current
        ) {
          return;
        }
        refresh();
      } else setSyncError("画布订阅失败，请重新打开");
    });
    return () => {
      active = false;
      release();
      releaseDocuments();
    };
  }, [
    canvasData,
    editorMode,
    handleCanvasSync,
    markCanvasDeleted,
    publishDocumentUpdated,
    ws.connected,
    ws.onEvent,
    ws.onDocumentUpdated,
    ws.resumeCanvas,
  ]);
  const handleRestoreCanvasAssets = useCallback(async () => {
    if (!canvasData) throw new Error("画布尚未加载，请稍后重试");
    const revision = await prepareCanvasAssetOperation();
    if (!revision) throw new Error("画布保存失败，未恢复素材");
    await restoreCanvasAssets(accessToken, canvasData.id, revision);
    await handleCanvasSync();
  }, [canvasData, handleCanvasSync, prepareCanvasAssetOperation]);
  useEffect(() => {
    return () => {
      if (folderSyncTimerRef.current) clearTimeout(folderSyncTimerRef.current);
    };
  }, []);
  const handleSyncFolderCanvases = useCallback(async () => {
    if (!canvasData || syncingFolder) return;
    setSyncingFolder(true);
    setSyncError(null);
    setFolderSyncFeedback(null);
    if (folderSyncTimerRef.current) clearTimeout(folderSyncTimerRef.current);
    try {
      const result = await syncProjectFolderCanvases(
        accessToken,
        canvasData.projectId,
      );
      if (result.syncedCount > 0) {
        setFolderSyncFeedback(`已同步 ${result.syncedCount} 个本地画布`);
        window.dispatchEvent(
          new CustomEvent(CANVAS_DOCUMENT_UPDATED_EVENT, {
            detail: {
              projectId: canvasData.projectId,
              canvasId: result.discoveredIds[0] ?? canvasData.id,
            },
          }),
        );
      } else {
        setFolderSyncFeedback("本地目录已是最新");
      }
      folderSyncTimerRef.current = setTimeout(() => {
        setFolderSyncFeedback(null);
      }, 4000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : "扫描本地画布失败");
    } finally {
      setSyncingFolder(false);
    }
  }, [canvasData, syncingFolder]);

  // 独立 `/canvas` 页面维持 postMessage 桥；同页内联模式直接注册内存回调。
  useEffect(() => {
    if (!editorMode || !canvasData) return;
    if (isInline) {
      inlineHostRef.current?.onRegisterPrepare(prepareCanvasAssetOperation);
      return () => {
        inlineHostRef.current?.onRegisterPrepare(null);
      };
    }
    const bridge = installCanvasEditorBridge({
      target: { canvasId: canvasData.id, projectId: canvasData.projectId },
      parent: window.parent,
      origin: window.location.origin,
      events: window,
      onRefresh: () => {
        void handleCanvasSync().catch(() => {});
      },
      onSessionChange: setStandaloneTaskId,
      onPrepare: prepareCanvasAssetOperation,
    });
    bridgeRef.current = bridge;
    return () => {
      bridge.dispose();
      if (bridgeRef.current === bridge) bridgeRef.current = null;
    };
  }, [
    canvasData,
    editorMode,
    handleCanvasSync,
    isInline,
    prepareCanvasAssetOperation,
  ]);

  useEffect(() => {
    if (!canvasData) return;
    publishContext(selectedCanvasElementsRef.current, brandKitId);
  }, [brandKitId, canvasData, publishContext]);

  const handleSelectionChange = useCallback(
    (elements: CanvasSelectedElement[]) => {
      selectedCanvasElementsRef.current = elements;
      publishContext(elements, brandKitId);
    },
    [brandKitId, publishContext],
  );
  const handleSendNodeToChat = useCallback((node: CanvasNode) => {
    dispatchCanvasNodeToChat(node);
  }, []);
  const handleBrandKitChange = useCallback(
    (nextId: string | null) => {
      setBrandKitId(nextId);
      if (isInline && canvasData) {
        const cached = inlineProjectMetaCache.get(canvasData.projectId);
        if (cached) {
          inlineProjectMetaCache.set(canvasData.projectId, {
            ...cached,
            brandKitId: nextId,
          });
        }
      }
    },
    [canvasData, isInline],
  );
  const handleNewCanvas = useCallback(() => {
    if (inlineHostRef.current) {
      inlineHostRef.current.onCreateCanvas();
    } else {
      bridgeRef.current?.requestCreateCanvas();
    }
  }, []);
  const handleDeleteCanvas = useCallback(() => {
    if (inlineHostRef.current) {
      inlineHostRef.current.onDeleteCanvas();
    } else {
      bridgeRef.current?.requestDeleteCanvas();
    }
  }, []);
  /**
   * 改名落在画布自己：更新本地文档，并走已有的「文档已更新」通道通知宿主，
   * 让标签标题与侧栏画布列表跟着换——宿主按列表里的 name 同步标题，不另立协议。
   */
  const handleCanvasRenamed = useCallback(
    (renamed: CanvasDetail) => {
      setCanvasData((current) =>
        current && current.id === renamed.id
          ? { ...current, name: renamed.name, revision: renamed.revision }
          : current,
      );
      publishDocumentUpdated({
        type: "canvas.document.updated",
        canvasId: renamed.id,
        projectId: renamed.projectId,
        deleted: false,
        revision: renamed.revision,
      });
    },
    [publishDocumentUpdated],
  );

  const inlineProjectId = inlineHost?.projectId ?? null;
  const redirectRef = useRef(onRedirectToWorkbench);
  redirectRef.current = onRedirectToWorkbench;

  useEffect(() => {
    let cancelled = false;
    if (!canvasId) {
      if (!editorMode) redirectRef.current?.(canvasWorkbenchUrl());
      else {
        setError("请从项目中打开画布");
        setPageLoading(false);
      }
      return;
    }
    setPageLoading(true);
    setError(null);
    setSyncError(null);
    setCanvasData(null);
    setRemoteSnapshot(null);
    setStandaloneTaskId(null);
    prepareCanvasAssetOperationRef.current = null;
    selectedCanvasElementsRef.current = [];

    // 同页内联模式已知 projectId：命中短缓存立即回填，未命中则与 fetchCanvas 并行发出。
    let parallelProjectPromise: Promise<{
      name: string;
      brandKitId: string | null;
    } | null> | null = null;
    if (isInline && inlineProjectId) {
      const cached = inlineProjectMetaCache.get(inlineProjectId);
      if (
        cached &&
        cached.fetchRef === globalThis.fetch &&
        cached.expiresAt > Date.now()
      ) {
        setBrandKitId(cached.brandKitId);
        setProjectName(cached.name);
        parallelProjectPromise = Promise.resolve({
          name: cached.name,
          brandKitId: cached.brandKitId,
        });
      } else {
        setBrandKitId(null);
        const fetchRef = globalThis.fetch;
        parallelProjectPromise = fetchProject(accessToken, inlineProjectId)
          .then(({ project }) => {
            const meta = {
              name: project.name ?? "未命名项目",
              brandKitId: project.brand_kit_id,
            };
            inlineProjectMetaCache.set(inlineProjectId, {
              ...meta,
              expiresAt: Date.now() + INLINE_PROJECT_META_TTL_MS,
              fetchRef,
            });
            return meta;
          })
          .catch((err) => {
            if (!cancelled)
              console.warn("Failed to fetch project for brand kit:", err);
            return null;
          });
      }
    } else {
      setBrandKitId(null);
    }

    fetchCanvas(accessToken, canvasId)
      .then(async ({ canvas }) => {
        if (cancelled) return;
        if (!editorMode) {
          redirectRef.current?.(
            canvasWorkbenchUrl({
              canvasId: canvas.id,
              projectId: canvas.projectId,
            }),
          );
          return;
        }
        setCanvasData({
          ...canvas,
          content: {
            ...createEmptyCanvasDocument({ id: canvas.id }),
            ...canvas.content,
          },
        });
        handleRevisionChanged(canvas.revision);
        setPageLoading(false);
        if (parallelProjectPromise && canvas.projectId === inlineProjectId) {
          const meta = await parallelProjectPromise;
          if (!cancelled && meta) {
            setBrandKitId(meta.brandKitId);
            setProjectName(meta.name);
          }
          return;
        }
        try {
          const { project } = await fetchProject(accessToken, canvas.projectId);
          if (cancelled) return;
          const nextName = project.name ?? "未命名项目";
          setBrandKitId(project.brand_kit_id);
          setProjectName(nextName);
          if (isInline) {
            inlineProjectMetaCache.set(canvas.projectId, {
              name: nextName,
              brandKitId: project.brand_kit_id,
              expiresAt: Date.now() + INLINE_PROJECT_META_TTL_MS,
              fetchRef: globalThis.fetch,
            });
          }
        } catch (err) {
          if (!cancelled)
            console.warn("Failed to fetch project for brand kit:", err);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof ApiAccessError
            ? "无法打开画布，请检查本机访问权限"
            : err instanceof ApiApplicationError &&
                err.code === "canvas_file_missing"
              ? "画布文件缺失"
              : "画布加载失败",
        );
        setPageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canvasId, editorMode, handleRevisionChanged, inlineProjectId, isInline]);

  if (error)
    return (
      <div
        data-workspace-canvas-surface={isInline ? "true" : undefined}
        className={
          isInline
            ? "flex h-full min-h-0 items-center justify-center bg-background"
            : "flex min-h-screen items-center justify-center"
        }
      >
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      </div>
    );
  if (!editorMode || pageLoading) {
    return isInline ? (
      <div
        data-workspace-canvas-surface="true"
        className="min-h-0 h-full w-full flex-1 bg-background"
      />
    ) : (
      <LoadingScreen />
    );
  }
  if (!canvasData) return null;

  return (
    <div
      data-workspace-canvas-surface="true"
      data-kfc-theme={resolvedCanvasTheme}
      data-kfc-follow-workbench={followWorkbench ? "true" : undefined}
      data-kfc-host-linked={followWorkbench ? "true" : undefined}
      data-kfc-surface={followWorkbench ? hostTheme.surface : undefined}
      style={hostCanvasThemeStyle}
      className={
        isInline
          ? "@container/canvas-header relative flex h-full w-full min-h-0 overflow-hidden bg-background text-foreground"
          : "@container/canvas-header relative flex h-screen w-screen overflow-hidden bg-background text-foreground"
      }
    >
      <div
        ref={setTopBarElement}
        data-testid="canvas-top-bar"
        className="pointer-events-none absolute inset-x-3 top-2.5 z-20 flex flex-wrap items-center justify-between gap-2"
      >
        <div className="pointer-events-auto order-1 flex min-w-0 max-w-full shrink items-center gap-2">
          {liquidGlassActive ? (
            <>
              <CanvasLogoMenu
                accessToken={accessToken}
                canvasId={canvasData.id}
                onCanvasSync={handleCanvasSync}
                prepareCanvas={prepareCanvasAssetOperation}
                onNewCanvas={handleNewCanvas}
                onDeleteCanvas={handleDeleteCanvas}
                projectName={projectName}
                hostActions={hostActions}
              />
              <GlassGroup
                aria-label="画布名称"
                className="h-9 min-w-0 shrink px-1"
              >
                <EditableCanvasName
                  accessToken={accessToken}
                  canvas={canvasData}
                  onRenamed={handleCanvasRenamed}
                />
              </GlassGroup>
            </>
          ) : (
            <GlassGroup
              aria-label="画布文档"
              className="h-8 min-w-0 shrink gap-0.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0.5 shadow-[var(--kfc-shadow-float)]"
            >
              <CanvasLogoMenu
                accessToken={accessToken}
                canvasId={canvasData.id}
                onCanvasSync={handleCanvasSync}
                prepareCanvas={prepareCanvasAssetOperation}
                onNewCanvas={handleNewCanvas}
                onDeleteCanvas={handleDeleteCanvas}
                projectName={projectName}
                hostActions={hostActions}
                grouped
              />
              <EditableCanvasName
                accessToken={accessToken}
                canvas={canvasData}
                onRenamed={handleCanvasRenamed}
              />
            </GlassGroup>
          )}
          <BrandKitSelector
            accessToken={accessToken}
            projectId={canvasData.projectId}
            currentBrandKitId={brandKitId}
            onBrandKitChange={handleBrandKitChange}
            onManage={() => setBrandKitOpen(true)}
          />
          <PluginPanelButtons
            mode="design"
            accessToken={accessToken}
            slot="canvas"
            renderButton={(panel, open) => (
              <Button
                key={panel.id}
                type="button"
                variant="outline"
                size="sm"
                onClick={open}
                title={`插件 ${panel.pluginId} 提供的面板`}
                className={
                  liquidGlassActive
                    ? "h-9 shrink-0 gap-1.5 rounded-full px-3 text-xs text-foreground"
                    : "h-8 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-2.5 text-xs text-muted-foreground shadow-[var(--kfc-shadow-float)] hover:bg-accent hover:text-foreground"
                }
              >
                <PanelsTopLeft className="h-3.5 w-3.5" />
                {panel.title}
              </Button>
            )}
          />
          <ButtonGroup
            size="sm"
            aria-label="同步本地画布"
            className={
              liquidGlassActive
                ? "h-9 shrink-0"
                : "h-8 shrink-0 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0 text-muted-foreground shadow-[var(--kfc-shadow-float)]"
            }
          >
            <ButtonGroupItem
              reveal="扫描本地画布"
              data-testid="sync-folder-canvases"
              disabled={syncingFolder}
              onClick={() => void handleSyncFolderCanvases()}
              title="扫描项目 .kenfutwork/canvases 目录并同步新画布"
              aria-label="扫描本地画布"
              className={
                liquidGlassActive
                  ? "h-7 min-w-7 text-foreground"
                  : "size-8 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
              }
            >
              <FolderSync
                className={
                  syncingFolder ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"
                }
              />
            </ButtonGroupItem>
          </ButtonGroup>
          {folderSyncFeedback && (
            <span
              role="status"
              className={
                liquidGlassActive
                  ? "flex h-9 shrink-0 items-center rounded-full border border-border/60 bg-card/80 px-3 text-xs text-foreground backdrop-blur-md"
                  : "flex h-8 shrink-0 items-center rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-2.5 text-xs text-foreground shadow-[var(--kfc-shadow-float)]"
              }
            >
              {folderSyncFeedback}
            </span>
          )}
        </div>
        <div
          ref={setCenterToolbarSlot}
          data-testid="canvas-top-bar-center"
          className="pointer-events-auto order-3 flex w-full min-w-0 flex-wrap items-center gap-2 @[960px]/canvas-header:order-2 @[960px]/canvas-header:w-auto @[960px]/canvas-header:justify-center"
        />
        <div
          ref={setTrailingToolbarSlot}
          data-testid="canvas-top-bar-trailing"
          className="pointer-events-auto order-2 ml-auto flex shrink-0 items-center gap-2 @[960px]/canvas-header:order-3 @[960px]/canvas-header:ml-0"
        />
      </div>
      <div className="relative min-w-0 flex-1 overflow-hidden">
        <KenFutCanvasHost
          key={canvasData.id}
          canvasId={canvasData.id}
          projectId={canvasData.projectId}
          revision={canvasRevision ?? canvasData.revision}
          accessToken={accessToken}
          initialContent={canvasData.content}
          remoteSnapshot={remoteSnapshot}
          onRemoteSnapshotHandled={handleRemoteSnapshotHandled}
          onRevisionChanged={handleEditorRevisionChanged}
          onPrepareAssetOperation={registerCanvasAssetOperation}
          onStoreReady={setCanvasStore}
          onHostActionsReady={setHostActions}
          onSelectionIdsChange={setSelectedNodeIds}
          onSendToChat={handleSendNodeToChat}
          ws={ws}
          onSelectionChange={handleSelectionChange}
          sessionId={activeTaskId ?? undefined}
          brandKitId={brandKitId}
          toolbarContainer={centerToolbarSlot}
          topClearancePx={topClearancePx}
        />
        <CanvasInspector
          canvasId={canvasData.id}
          prepareCanvasAssetOperation={prepareCanvasAssetOperation}
          store={canvasStore}
          selectedNodeIds={selectedNodeIds}
          accessToken={accessToken}
          onCanvasSync={handleCanvasSync}
          onRestoreAssets={handleRestoreCanvasAssets}
          triggerContainer={trailingToolbarSlot}
        />
        {syncError && (
          <p
            role="alert"
            className="absolute bottom-3 left-3 z-20 rounded-md bg-card px-3 py-2 text-sm text-destructive"
          >
            {syncError}
          </p>
        )}
      </div>
      <BrandKitModal
        open={brandKitOpen}
        onClose={() => setBrandKitOpen(false)}
      />
    </div>
  );
}

/** 供工作台同页挂载的创作画布适配器（直接替代 `/canvas` iframe）。 */
export function InlineCanvasWorkspaceEditor(props: InlineCanvasEditorProps) {
  return (
    <CanvasWorkspaceEditor
      canvasId={props.canvasId}
      editorMode={true}
      inlineHost={props}
    />
  );
}
