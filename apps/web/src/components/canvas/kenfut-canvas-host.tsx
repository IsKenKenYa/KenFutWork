"use client";

import "@kenfut/canvas/styles.css";

import {
  type CanvasGlassChromeRenderer,
  type CanvasNode,
  type CanvasSelectProps,
  type CanvasSelectRenderer,
  type CanvasStoreApi,
  canvasThemeTokensToCssVars,
  createCanvasStore,
  createNodeRegistry,
  executeCanvasTool,
  KenFutCanvas,
  registerBuiltinNodes,
} from "@kenfut/canvas";
import type { CanvasContent } from "@kenfutwork/shared";
import {
  Clapperboard,
  Film,
  LayoutGrid,
  Library,
  List,
  Palette,
} from "lucide-react";
import {
  type ComponentProps,
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  Badge,
  ButtonGroup,
  ButtonGroupItem,
  ButtonGroupSeparator,
  LiquidGlassSurfaceOverlay,
  SegmentedControl,
  type SegmentedControlOption,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Surface,
  useLiquidGlassRuntime,
} from "@/components/ui";
import { useCanvasGenerationJobs } from "../../hooks/use-canvas-generation-jobs";
import type { WebSocketHandle } from "../../hooks/use-websocket";
import type { CanvasSelectedElement } from "../../lib/canvas-editor-bridge";
import { fetchMediaProcessCapabilities } from "../../lib/server-api";
import {
  notifyActiveCanvasNodeForChat,
  setActiveCanvasNodeForChat,
} from "../workbench/zcode/host/canvasChatBridge";
import {
  CanvasAssetLibrary,
  countCanvasMediaAssets,
} from "./canvas-asset-library";
import { CanvasListView } from "./canvas-list-view";
import { CanvasStoryboardStudio } from "./canvas-storyboard-studio";
import { CanvasStyleLockPanel } from "./canvas-style-lock";
import {
  CanvasTimelineEditor,
  type MediaProcessStatus,
} from "./canvas-timeline-editor";
import {
  type KenFutCanvasHostActions,
  PREVIS3D_NODE_TYPE,
  useKenFutCanvasActions,
} from "./kenfut-canvas-actions";
import {
  type CreateKenFutCanvasHostAdapterOptions,
  createKenFutCanvasHostAdapter,
  encodeNodeAssetId,
  normalizeCanvasDocument,
} from "./kenfut-canvas-adapter";
import type { TrackedGenerationSubmission } from "./kenfut-canvas-generation";
import { useKenFutCanvasPersistence } from "./kenfut-canvas-persistence";
import { registerKenFutCanvasRpcHandlers } from "./kenfut-canvas-rpc";
import {
  renderDocumentScreenshot,
  resolveAbsoluteNodePosition,
} from "./kenfut-canvas-screenshot";
import {
  KenFutCanvasToolbar,
  useKenFutCanvasTheme,
} from "./kenfut-canvas-toolbar";

export type {
  CanvasSelectedElement,
  CreateKenFutCanvasHostAdapterOptions,
  KenFutCanvasHostActions,
};
export {
  createKenFutCanvasHostAdapter,
  encodeNodeAssetId,
  renderDocumentScreenshot,
};

export type CanvasViewMode = "canvas" | "list" | "timeline";

const VIEW_MODE_OPTIONS: Array<SegmentedControlOption<CanvasViewMode>> = [
  {
    value: "canvas",
    label: "画布",
    icon: <LayoutGrid className="h-3.5 w-3.5" />,
  },
  {
    value: "list",
    label: "列表",
    icon: <List className="h-3.5 w-3.5" />,
  },
  {
    value: "timeline",
    label: "剪辑",
    icon: <Film className="h-3.5 w-3.5" />,
  },
];

export interface KenFutCanvasHostProps {
  canvasId: string;
  projectId: string;
  revision: string;
  accessToken: string | null;
  initialContent: CanvasContent;
  remoteSnapshot: { revision: string; content: CanvasContent } | null;
  onRemoteSnapshotHandled: (revision: string) => void;
  onRevisionChanged: (revision: string) => void;
  onPrepareAssetOperation: (prepare: () => Promise<string | null>) => void;
  onStoreReady?: ((store: CanvasStoreApi | null) => void) | undefined;
  onHostActionsReady?:
    | ((actions: KenFutCanvasHostActions | null) => void)
    | undefined;
  onSelectionIdsChange?: ((nodeIds: string[]) => void) | undefined;
  onSendToChat?: ((node: CanvasNode) => void) | undefined;
  ws: WebSocketHandle;
  onSelectionChange?: ((elements: CanvasSelectedElement[]) => void) | undefined;
  sessionId?: string | undefined;
  brandKitId?: string | null | undefined;
  /** 可选顶部工具栏中段插槽：传入时将视图切换与辅助面板组挂载到宿主统一顶栏，消除窄屏重叠。 */
  toolbarContainer?: HTMLElement | null | undefined;
  /** 宿主统一顶栏高度（px），用于动态让位节点悬浮条与提示条。 */
  topClearancePx?: number | undefined;
}

/**
 * 画布节点宿主下拉选择器：
 * - 将弹层宽度收敛在紧凑区间，避免节点随 React Flow 高倍缩放时把 `--radix-select-trigger-width` 撑成数百像素宽条；
 * - 展开态监听画布视口缩放/平移与捏合滚轮并立即收起，避免缩小时浮层滞留在旧缩放尺寸与旧坐标。
 */
function CanvasHostSelect({
  store,
  id,
  ariaLabel,
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  className,
}: CanvasSelectProps & { store: CanvasStoreApi }) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const [open, setOpen] = useState(false);

  const normalizedOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{
      value: string;
      label: string;
      disabled?: boolean | undefined;
    }> = [];
    for (const opt of options) {
      if (seen.has(opt.value)) continue;
      seen.add(opt.value);
      list.push(opt);
    }
    if (value !== "" && !seen.has(value)) {
      list.unshift({ value, label: value });
    }
    return list;
  }, [options, value]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const initialViewport = store.getState().document.viewport;
    const unsubscribe = store.subscribe((state) => {
      const next = state.document.viewport;
      if (
        next.x !== initialViewport.x ||
        next.y !== initialViewport.y ||
        next.zoom !== initialViewport.zoom
      ) {
        setOpen(false);
      }
    });
    const onWheel = (event: WheelEvent) => {
      const rawTarget = event.target;
      const targetEl =
        rawTarget instanceof Element
          ? rawTarget
          : rawTarget instanceof Node
            ? rawTarget.parentElement
            : null;
      if (!event.ctrlKey && targetEl?.closest('[data-slot="select-content"]')) {
        return;
      }
      setOpen(false);
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    return () => {
      unsubscribe();
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [open, store]);

  return (
    <Select
      open={open}
      onOpenChange={(nextOpen) => {
        if (disabled && nextOpen) return;
        setOpen(nextOpen);
      }}
      value={value}
      onValueChange={onValueChange}
      items={normalizedOptions}
      {...(disabled !== undefined ? { disabled } : {})}
    >
      <SelectTrigger
        id={id}
        variant="ghost"
        aria-label={ariaLabel}
        chevronClassName="inline-flex items-center kfc-select__chevron"
        className={
          className
            ? `kfc-select kfc-select--trigger nodrag nopan [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:flex-1 [&_[data-slot=select-value]]:truncate [&_[data-slot=select-value]]:text-left ${className}`
            : "kfc-select kfc-select--trigger nodrag nopan [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:flex-1 [&_[data-slot=select-value]]:truncate [&_[data-slot=select-value]]:text-left"
        }
      >
        <SelectValue placeholder={placeholder ?? "请选择"} />
      </SelectTrigger>
      <SelectContent
        className={
          liquidGlassActive
            ? "z-[120] max-h-[min(16rem,var(--radix-select-content-available-height))] w-max min-w-[clamp(8.5rem,var(--radix-select-trigger-width),13rem)] max-w-[min(16rem,calc(100vw-2rem))] rounded-2xl p-1 text-xs"
            : "z-[120] max-h-[min(16rem,var(--radix-select-content-available-height))] w-max min-w-[clamp(8.5rem,var(--radix-select-trigger-width),13rem)] max-w-[min(16rem,calc(100vw-2rem))] p-1 text-xs"
        }
      >
        {normalizedOptions.length === 0 ? (
          <div className="px-2.5 py-2 text-center text-xs text-[var(--kf-fg-muted)]">
            暂无可选项
          </div>
        ) : (
          normalizedOptions.map((opt) => (
            <SelectItem
              key={opt.value}
              value={opt.value}
              className={
                liquidGlassActive
                  ? "rounded-xl py-1 pr-7 pl-2.5 text-xs"
                  : "py-1 pr-7 pl-2.5 text-xs"
              }
              {...(opt.disabled !== undefined
                ? { disabled: opt.disabled }
                : {})}
            >
              {opt.label}
            </SelectItem>
          ))
        )}
      </SelectContent>
    </Select>
  );
}

/**
 * KenFutWork 统一画布宿主：集成节点引擎、Previs3D 懒注册、
 * CAS 持久化、离线草稿恢复与多模态异步任务跟踪。
 */
export function KenFutCanvasHost(props: KenFutCanvasHostProps) {
  const {
    canvasId,
    projectId,
    revision,
    accessToken,
    initialContent,
    remoteSnapshot,
    onRemoteSnapshotHandled,
    onRevisionChanged,
    onPrepareAssetOperation,
    onStoreReady,
    onHostActionsReady,
    onSelectionIdsChange,
    onSendToChat,
    ws,
    onSelectionChange,
    sessionId,
    brandKitId,
    toolbarContainer,
    topClearancePx,
  } = props;

  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const containerRef = useRef<HTMLElement>(null);
  const [
    canvasTheme,
    setCanvasTheme,
    followWorkbench,
    setFollowWorkbench,
    hostTheme,
  ] = useKenFutCanvasTheme();
  const [viewMode, setViewMode] = useState<CanvasViewMode>("canvas");
  const [timelineVisited, setTimelineVisited] = useState(false);
  const [assetLibraryOpen, setAssetLibraryOpen] = useState(false);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [storyboardVisited, setStoryboardVisited] = useState(false);
  const [styleLockOpen, setStyleLockOpen] = useState(false);
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const onRevisionChangedRef = useRef(onRevisionChanged);
  onRevisionChangedRef.current = onRevisionChanged;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onSelectionIdsChangeRef = useRef(onSelectionIdsChange);
  onSelectionIdsChangeRef.current = onSelectionIdsChange;

  const activeAwaitedJobIdsRef = useRef(new Set<string>());
  const trackedSubmissionsRef = useRef(
    new Map<string, TrackedGenerationSubmission>(),
  );
  const selectedNodeIdsRef = useRef<string[]>([]);
  const activeSingleChatNodeIdRef = useRef<string | null>(null);
  const [previsNodeCard, setPrevisNodeCard] = useState<
    ComponentProps<typeof KenFutCanvas>["nodeTypes"] | undefined
  >(undefined);
  const previsLoadedRef = useRef(false);
  const previsPromiseRef = useRef<Promise<void> | null>(null);
  const [mediaProcessStatus, setMediaProcessStatus] =
    useState<MediaProcessStatus>("checking");
  const mediaProcessAvailable = mediaProcessStatus === "available";

  const registry = useMemo(
    () => registerBuiltinNodes(createNodeRegistry()),
    [],
  );

  const normalizedInitial = useMemo(
    () => normalizeCanvasDocument(initialContent, canvasId),
    [canvasId, initialContent],
  );

  const store = useMemo(
    () =>
      createCanvasStore({
        initialDocument: normalizedInitial,
        registry,
      }),
    [normalizedInitial, registry],
  );
  const canvasNodes = useStore(store, (state) => state.document.nodes);
  const styleLock = useStore(store, (state) => state.document.styleLock);
  const mediaAssetCount = useMemo(
    () => countCanvasMediaAssets(canvasNodes),
    [canvasNodes],
  );

  useEffect(() => {
    onStoreReady?.(store);
    return () => {
      onStoreReady?.(null);
    };
  }, [onStoreReady, store]);

  const ensurePrevis3D = useCallback(async () => {
    if (previsLoadedRef.current) return;
    if (!previsPromiseRef.current) {
      previsPromiseRef.current = import("@kenfut/canvas-previs3d")
        .then((mod) => {
          mod.registerPrevis3DNode(registry, { override: true });
          previsLoadedRef.current = true;
          setPrevisNodeCard({ [PREVIS3D_NODE_TYPE]: mod.Previs3DNodeCard });
        })
        .catch(() => {
          previsPromiseRef.current = null;
        });
    }
    await previsPromiseRef.current;
  }, [registry]);

  useEffect(() => {
    const hasPrevis = store
      .getState()
      .document.nodes.some((node) => node.type === PREVIS3D_NODE_TYPE);
    // 仅在文档已有 3D 预演节点时加载 Three.js（新建或远端同步 3D 节点时各自调用 ensurePrevis3D），避免纯 2D 画布预载 600KB+ 3D 运行时。
    if (hasPrevis) {
      void ensurePrevis3D();
    }
  }, [ensurePrevis3D, store]);

  const checkMediaProcess = useCallback(async () => {
    setMediaProcessStatus("checking");
    const result = await fetchMediaProcessCapabilities(accessToken).catch(
      () => null,
    );
    if (accessTokenRef.current !== accessToken) return;
    setMediaProcessStatus(
      !result ? "failed" : result.available ? "available" : "missing",
    );
  }, [accessToken]);

  useEffect(() => {
    void checkMediaProcess();
  }, [checkMediaProcess]);

  const {
    guardError,
    retrySave,
    getCurrentRevision,
    performSave,
    syncToExpectedRevision,
  } = useKenFutCanvasPersistence({
    canvasId,
    projectId,
    revision,
    normalizedInitial,
    remoteSnapshot,
    store,
    accessTokenRef,
    onRevisionChangedRef,
    onRemoteSnapshotHandled,
    onPrepareAssetOperation,
    ensurePrevis3D,
  });

  const buildHostAdapter = useCallback(
    (scope?: {
      sessionId?: string | undefined;
      rpcGrantId?: string | undefined;
    }) =>
      createKenFutCanvasHostAdapter({
        canvasId,
        projectId,
        accessToken,
        getRevision: getCurrentRevision,
        onRevisionChanged: (nextRevision) => {
          onRevisionChangedRef.current(nextRevision);
        },
        getDocument: () => store.getState().document,
        brandKitId,
        onJobStatus: ws.onJobStatus,
        activeAwaitedJobIds: activeAwaitedJobIdsRef.current,
        trackedSubmissions: trackedSubmissionsRef.current,
        sessionId: scope?.sessionId,
        rpcGrantId: scope?.rpcGrantId,
        mediaProcessEnabled: mediaProcessAvailable,
        saveDocumentOverride: async (_id, doc) => {
          await performSave(doc);
        },
      }),
    [
      accessToken,
      brandKitId,
      canvasId,
      getCurrentRevision,
      mediaProcessAvailable,
      performSave,
      projectId,
      store,
      ws.onJobStatus,
    ],
  );

  const adapter = useMemo(
    () => buildHostAdapter({ sessionId }),
    [buildHostAdapter, sessionId],
  );

  const createScopedAdapter = useCallback(
    (scope: { taskId?: string | undefined; rpcGrantId?: string | undefined }) =>
      buildHostAdapter({
        sessionId: scope.taskId ?? sessionId,
        rpcGrantId: scope.rpcGrantId,
      }),
    [buildHostAdapter, sessionId],
  );

  useCanvasGenerationJobs({
    store,
    canvasId,
    projectId,
    accessToken,
    activeAwaitedJobIds: activeAwaitedJobIdsRef.current,
    onJobStatus: ws.onJobStatus,
    refresh: async () => {},
  });

  // 注册画布截图与节点工具 RPC。
  useEffect(() => {
    return registerKenFutCanvasRpcHandlers({
      ws,
      store,
      registry,
      adapter,
      getSelectedNodeIds: () => selectedNodeIdsRef.current,
      getContainerSize: () => {
        const rect = containerRef.current?.getBoundingClientRect();
        return rect ? { width: rect.width, height: rect.height } : undefined;
      },
      ensurePrevis3D,
      syncToRevision: syncToExpectedRevision,
      createScopedAdapter,
    });
  }, [
    adapter,
    createScopedAdapter,
    ensurePrevis3D,
    registry,
    store,
    syncToExpectedRevision,
    ws,
  ]);

  const {
    addCanvasNode,
    fitView,
    autoLayout,
    handleSelectionChange,
    handleDrop,
  } = useKenFutCanvasActions({
    canvasId,
    store,
    registry,
    adapter,
    containerRef,
    selectedNodeIdsRef,
    onSelectionIdsChangeRef,
    onSelectionChangeRef,
    onHostActionsReady,
    ensurePrevis3D,
  });

  const handleCanvasSelectionChange = useCallback(
    (selection: { nodeIds: string[]; edgeIds: string[] }) => {
      handleSelectionChange(selection);
      if (selection.nodeIds.length === 1) {
        const singleId = selection.nodeIds[0] ?? null;
        activeSingleChatNodeIdRef.current = singleId;
        setActiveCanvasNodeForChat(
          canvasId,
          singleId
            ? () =>
                store
                  .getState()
                  .document.nodes.find((node) => node.id === singleId) ?? null
            : null,
        );
      } else {
        activeSingleChatNodeIdRef.current = null;
        setActiveCanvasNodeForChat(canvasId, null);
      }
    },
    [canvasId, handleSelectionChange, store],
  );

  useEffect(() => {
    const unsubscribe = store.subscribe((state, prevState) => {
      if (state.document.nodes === prevState.document.nodes) return;
      const singleId = activeSingleChatNodeIdRef.current;
      if (!singleId) return;
      const nextNode = state.document.nodes.find(
        (node) => node.id === singleId,
      );
      if (!nextNode) {
        activeSingleChatNodeIdRef.current = null;
        setActiveCanvasNodeForChat(canvasId, null);
        return;
      }
      const prevNode = prevState.document.nodes.find(
        (node) => node.id === singleId,
      );
      if (prevNode?.data.label !== nextNode.data.label) {
        notifyActiveCanvasNodeForChat(canvasId);
      }
    });
    return () => {
      unsubscribe();
      activeSingleChatNodeIdRef.current = null;
      setActiveCanvasNodeForChat(canvasId, null);
    };
  }, [canvasId, store]);

  useEffect(() => {
    if (viewMode === "timeline") {
      setTimelineVisited(true);
    }
  }, [viewMode]);

  useEffect(() => {
    if (storyboardOpen) {
      setStoryboardVisited(true);
    }
  }, [storyboardOpen]);

  const handleLocateNode = useCallback(
    (nodeId: string) => {
      setViewMode("canvas");
      const state = store.getState();
      state.setFocusedNode(nodeId);
      const target = state.document.nodes.find((node) => node.id === nodeId);
      if (!target) return;
      const nodePos = resolveAbsoluteNodePosition(state.document.nodes, target);
      const nodeW = target.size?.width ?? 280;
      const nodeH = target.size?.height ?? 180;
      const rect = containerRef.current?.getBoundingClientRect();
      const viewW = rect?.width || 1200;
      const viewH = rect?.height || 760;
      const zoom = state.document.viewport.zoom || 1;
      state.setViewport({
        x: viewW / 2 - (nodePos.x + nodeW / 2) * zoom,
        y: viewH / 2 - (nodePos.y + nodeH / 2) * zoom,
        zoom,
      });
    },
    [store],
  );

  const handleBatchGenerate = useCallback(
    async (
      nodeIds: string[],
    ): Promise<{ succeeded: number; failed: number }> => {
      if (nodeIds.length === 0) return { succeeded: 0, failed: 0 };
      try {
        await performSave(store.getState().document);
      } catch {
        return { succeeded: 0, failed: nodeIds.length };
      }
      let succeeded = 0;
      let failed = 0;
      for (const nodeId of nodeIds) {
        const currentDoc = store.getState().document;
        const targetNode = currentDoc.nodes.find((item) => item.id === nodeId);
        // 实时复查节点状态，避免删除或已入队/运行中节点被重复提交计费。
        if (
          !targetNode ||
          targetNode.data.status === "running" ||
          targetNode.data.status === "queued"
        ) {
          continue;
        }
        if (targetNode.type === "video-gen") {
          const refEdges = currentDoc.edges.filter(
            (edge) =>
              edge.target === targetNode.id && edge.targetHandle === "refs",
          );
          const hasUnreadyKeyframe = refEdges.some((edge) => {
            const upstream = currentDoc.nodes.find(
              (item) => item.id === edge.source,
            );
            if (
              !upstream ||
              (upstream.type !== "image-gen" && upstream.type !== "image")
            ) {
              return false;
            }
            const hasImage = Boolean(
              upstream.data.outputs?.image?.url?.trim() ||
                (typeof upstream.data.url === "string" &&
                  upstream.data.url.trim()),
            );
            return !hasImage;
          });
          if (hasUnreadyKeyframe) {
            failed += 1;
            continue;
          }
        }
        try {
          const response = await executeCanvasTool(
            store,
            registry,
            {
              tool: "invoke_node_tool",
              nodeId,
              toolName: "generate",
              // 批量提交仅入队并由异步订阅/轮询收敛终态，避免串行阻塞队列。
              args: { enqueueOnly: true },
            },
            adapter,
          );
          if (response.ok) {
            succeeded += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
      return { succeeded, failed };
    },
    [adapter, performSave, registry, store],
  );

  const shouldMountTimeline = timelineVisited || viewMode === "timeline";

  const resolvedCanvasTheme = followWorkbench
    ? (hostTheme.basePreset ?? canvasTheme)
    : canvasTheme;
  const enableCanvasGlass = liquidGlassActive && followWorkbench;

  const staticCanvasChromeOptics = useMemo(
    () => Object.freeze({ cursorLight: false, mirror: 0 }),
    [],
  );

  const renderGlassChrome = useMemo<CanvasGlassChromeRenderer | undefined>(
    () =>
      enableCanvasGlass
        ? (opts) => {
            const swell = opts?.swell ?? false;
            return (
              <LiquidGlassSurfaceOverlay
                surface={opts?.surface ?? "hybrid"}
                floating={opts?.floating ?? true}
                swell={swell}
                pull={opts?.pull ?? false}
                {...(!swell ? { optics: staticCanvasChromeOptics } : {})}
                {...(opts?.flash !== undefined ? { flash: opts.flash } : {})}
                {...(opts?.restHeight !== undefined
                  ? { restHeight: opts.restHeight }
                  : {})}
              />
            );
          }
        : undefined,
    [enableCanvasGlass, staticCanvasChromeOptics],
  );

  // 跟随工作台主题时由 @kenfutwork/ui Select 接管画布节点内选择器（液态玻璃下弹层使用原版 GlassCard，
  // 触发器保持 ghost 轻量化避免在 React Flow 缩放视口内嵌套 WebGL2 画布）；独立画布预设时回落至画布自带主题浮层。
  const renderCanvasSelect = useMemo<CanvasSelectRenderer | undefined>(
    () =>
      followWorkbench
        ? (selectProps) => <CanvasHostSelect store={store} {...selectProps} />
        : undefined,
    [followWorkbench, store],
  );

  const floatingBarTopPx = Math.max(56, (topClearancePx ?? 36) + 20);
  const hostCanvasLayoutStyle = useMemo(
    () =>
      ({
        ...(followWorkbench
          ? canvasThemeTokensToCssVars(hostTheme.tokens)
          : {}),
        "--kfc-floating-bar-top": `${floatingBarTopPx}px`,
        "--kfc-notice-top": `${floatingBarTopPx + 48}px`,
        "--kfc-inspector-dock-bottom": "64px",
      }) as CSSProperties,
    [floatingBarTopPx, followWorkbench, hostTheme.tokens],
  );

  const toolbarItems = (
    <>
      <SegmentedControl<CanvasViewMode>
        ariaLabel="工作区视图切换"
        size="sm"
        value={viewMode}
        onValueChange={(mode) => {
          setViewMode(mode);
          if (
            mode === "timeline" &&
            (mediaProcessStatus === "failed" ||
              mediaProcessStatus === "missing")
          ) {
            void checkMediaProcess();
          }
        }}
        options={VIEW_MODE_OPTIONS}
        {...(liquidGlassActive
          ? {}
          : {
              className:
                "h-8 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0.5 text-foreground shadow-[var(--kfc-shadow-float)] [&_[data-slot=segmented-control-item]]:h-7 [&_[data-slot=segmented-control-item]]:rounded-[var(--kfc-chrome-radius,var(--kfc-radius))]",
            })}
      />
      <ButtonGroup
        size="sm"
        aria-label="画布工具面板"
        className={
          liquidGlassActive
            ? "h-9 shrink-0"
            : "h-8 shrink-0 gap-0.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0.5 text-foreground shadow-[var(--kfc-shadow-float)]"
        }
      >
        <ButtonGroupItem
          aria-pressed={assetLibraryOpen}
          data-testid="toggle-asset-library"
          onClick={() =>
            setAssetLibraryOpen((prev) => {
              const next = !prev;
              if (next) {
                setStoryboardOpen(false);
                setStyleLockOpen(false);
              }
              return next;
            })
          }
          className={
            assetLibraryOpen
              ? liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 rounded-full bg-[var(--kf-primary)] px-2.5 text-xs font-medium text-[var(--kf-primary-fg)]"
                : "h-7 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              : liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                : "h-7 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          }
        >
          <Library className="h-3.5 w-3.5" />
          <span>资产库</span>
          <Badge
            variant={assetLibraryOpen ? "outline" : "secondary"}
            size="sm"
            className={
              liquidGlassActive
                ? "rounded-full"
                : "rounded-[var(--kfc-chrome-radius,var(--kfc-radius))]"
            }
          >
            {mediaAssetCount}
          </Badge>
        </ButtonGroupItem>
        <ButtonGroupSeparator />
        <ButtonGroupItem
          aria-pressed={storyboardOpen}
          data-testid="toggle-storyboard-studio"
          onClick={() =>
            setStoryboardOpen((prev) => {
              const next = !prev;
              if (next) {
                setAssetLibraryOpen(false);
                setStyleLockOpen(false);
              }
              return next;
            })
          }
          className={
            storyboardOpen
              ? liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 rounded-full bg-[var(--kf-primary)] px-2.5 text-xs font-medium text-[var(--kf-primary-fg)]"
                : "h-7 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              : liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                : "h-7 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          }
        >
          <Clapperboard className="h-3.5 w-3.5" />
          <span>分镜工坊</span>
        </ButtonGroupItem>
        <ButtonGroupSeparator />
        <ButtonGroupItem
          aria-pressed={styleLockOpen}
          data-testid="toggle-style-lock"
          onClick={() =>
            setStyleLockOpen((prev) => {
              const next = !prev;
              if (next) {
                setAssetLibraryOpen(false);
                setStoryboardOpen(false);
              }
              return next;
            })
          }
          className={
            styleLockOpen
              ? liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 whitespace-nowrap rounded-full bg-[var(--kf-primary)] px-2.5 text-xs font-medium text-[var(--kf-primary-fg)]"
                : "h-7 shrink-0 gap-1.5 whitespace-nowrap rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              : liquidGlassActive
                ? "h-7 shrink-0 gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                : "h-7 shrink-0 gap-1.5 whitespace-nowrap rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          }
        >
          <Palette className="h-3.5 w-3.5" />
          <span>画风</span>
          {styleLock && (
            <>
              <span
                aria-hidden="true"
                data-testid="style-lock-active-indicator"
                className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              />
              <span className="sr-only">已锁定</span>
            </>
          )}
        </ButtonGroupItem>
      </ButtonGroup>
    </>
  );

  return (
    <section
      ref={containerRef}
      aria-label="画布工作区"
      data-testid="kenfut-canvas-host"
      data-kf-zone="canvas"
      data-workspace-canvas-surface="true"
      data-kfc-theme={resolvedCanvasTheme}
      data-kfc-follow-workbench={followWorkbench ? "true" : undefined}
      data-kfc-host-linked={followWorkbench ? "true" : undefined}
      data-kfc-surface={followWorkbench ? hostTheme.surface : undefined}
      style={hostCanvasLayoutStyle}
      className="relative h-full w-full overflow-hidden bg-background text-foreground"
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        void handleDrop(event);
      }}
    >
      {toolbarContainer ? (
        createPortal(toolbarItems, toolbarContainer)
      ) : (
        <div
          data-testid="canvas-view-toolbar"
          className="absolute top-2.5 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-2"
        >
          {toolbarItems}
        </div>
      )}

      <CanvasAssetLibrary
        store={store}
        adapter={adapter}
        open={assetLibraryOpen}
        onClose={() => setAssetLibraryOpen(false)}
        onLocateNode={handleLocateNode}
        onSendToChat={onSendToChat}
      />

      <CanvasStyleLockPanel
        store={store}
        open={styleLockOpen}
        onClose={() => setStyleLockOpen(false)}
      />

      {(storyboardVisited || storyboardOpen) && (
        <CanvasStoryboardStudio
          store={store}
          adapter={adapter}
          open={storyboardOpen}
          onClose={() => setStoryboardOpen(false)}
          onApplied={(groupId) => {
            setStoryboardOpen(false);
            handleLocateNode(groupId);
          }}
        />
      )}

      {/* 切换视图时保持 KenFutCanvas 挂载与尺寸，避免丢失 React Flow 视口和内部状态。 */}
      <div
        aria-hidden={viewMode !== "canvas"}
        className={
          viewMode === "canvas"
            ? "h-full w-full"
            : "invisible pointer-events-none absolute inset-0 h-full w-full"
        }
      >
        <KenFutCanvas
          store={store}
          registry={registry}
          adapter={adapter}
          theme={canvasTheme}
          hostTheme={hostTheme}
          followHostTheme={followWorkbench}
          onFollowHostThemeChange={(follow) => {
            if (follow) setFollowWorkbench(true);
          }}
          onThemeChange={setCanvasTheme}
          onAddNode={(type, position) => void addCanvasNode(type, position)}
          {...(renderGlassChrome ? { renderGlassChrome } : {})}
          {...(renderCanvasSelect ? { renderSelect: renderCanvasSelect } : {})}
          {...(onSendToChat ? { onSendToChat } : {})}
          {...(previsNodeCard ? { nodeTypes: previsNodeCard } : {})}
          onSelectionChange={handleCanvasSelectionChange}
        >
          <KenFutCanvasToolbar
            onAddNode={(type) => void addCanvasNode(type)}
            onAutoLayout={autoLayout}
            onUndo={() => store.getState().undo()}
            onRedo={() => store.getState().redo()}
          />
        </KenFutCanvas>
      </div>

      {viewMode === "list" && (
        <div
          data-workspace-canvas-surface="true"
          className="absolute inset-0 z-10 overflow-hidden bg-background"
        >
          <CanvasListView
            store={store}
            registry={registry}
            onAddNode={(type) => void addCanvasNode(type)}
            onLocateNode={handleLocateNode}
            onSendToChat={onSendToChat}
            onBatchGenerate={handleBatchGenerate}
          />
        </div>
      )}

      {shouldMountTimeline && (
        <div
          hidden={viewMode !== "timeline"}
          aria-hidden={viewMode !== "timeline"}
          data-workspace-canvas-surface="true"
          className={
            viewMode === "timeline"
              ? "absolute inset-0 z-10 overflow-hidden bg-background"
              : "hidden"
          }
        >
          <CanvasTimelineEditor
            store={store}
            adapter={adapter}
            mediaProcessStatus={mediaProcessStatus}
            onLocateNode={handleLocateNode}
            isActive={viewMode === "timeline"}
          />
        </div>
      )}

      {guardError && (
        <Surface
          asChild
          variant="elevated"
          padding="none"
          className="absolute bottom-16 left-1/2 z-30 -translate-x-1/2 rounded-md px-3 py-1.5 text-xs text-destructive"
        >
          <p role="alert">
            {guardError}
            {retrySave && (
              <button
                type="button"
                className="ml-3 font-medium underline underline-offset-2"
                onClick={retrySave}
              >
                重新保存
              </button>
            )}
          </p>
        </Surface>
      )}
    </section>
  );
}
