"use client";

import "@kenfut/canvas/styles.css";

import {
  type CanvasStoreApi,
  createCanvasStore,
  createNodeRegistry,
  KenFutCanvas,
  registerBuiltinNodes,
} from "@kenfut/canvas";
import type { CanvasContent } from "@kenfutwork/shared";
import { useTheme } from "next-themes";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCanvasGenerationJobs } from "../../hooks/use-canvas-generation-jobs";
import type { WebSocketHandle } from "../../hooks/use-websocket";
import type { CanvasSelectedElement } from "../../lib/canvas-editor-bridge";
import { fetchMediaProcessCapabilities } from "../../lib/server-api";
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
import { renderDocumentScreenshot } from "./kenfut-canvas-screenshot";
import { KenFutCanvasToolbar } from "./kenfut-canvas-toolbar";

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
  ws: WebSocketHandle;
  onSelectionChange?: ((elements: CanvasSelectedElement[]) => void) | undefined;
  sessionId?: string | undefined;
  brandKitId?: string | null | undefined;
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
    ws,
    onSelectionChange,
    sessionId,
    brandKitId,
  } = props;

  const containerRef = useRef<HTMLElement>(null);
  const { resolvedTheme } = useTheme();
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
  const [previsNodeCard, setPrevisNodeCard] = useState<
    ComponentProps<typeof KenFutCanvas>["nodeTypes"] | undefined
  >(undefined);
  const previsLoadedRef = useRef(false);
  const previsPromiseRef = useRef<Promise<void> | null>(null);
  const [mediaProcessAvailable, setMediaProcessAvailable] = useState(false);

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
    if (hasPrevis) {
      void ensurePrevis3D();
      return;
    }
    if (typeof window === "undefined") return;
    const idleApi = window as unknown as {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === "function") {
      const id = idleApi.requestIdleCallback(() => {
        void ensurePrevis3D();
      });
      return () => idleApi.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(() => {
      void ensurePrevis3D();
    }, 50);
    return () => clearTimeout(timer);
  }, [ensurePrevis3D, store]);

  useEffect(() => {
    let active = true;
    void fetchMediaProcessCapabilities(accessToken)
      .then((res) => {
        if (active) setMediaProcessAvailable(res.available);
      })
      .catch(() => {
        if (active) setMediaProcessAvailable(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken]);

  const {
    guardError,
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

  return (
    <section
      ref={containerRef}
      aria-label="画布工作区"
      data-testid="kenfut-canvas-host"
      data-kfc-theme={resolvedTheme === "light" ? "light" : "dark"}
      className="relative h-full w-full overflow-hidden bg-background"
      onDragOver={(event) => {
        if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        void handleDrop(event);
      }}
    >
      <KenFutCanvas
        store={store}
        registry={registry}
        adapter={adapter}
        {...(previsNodeCard ? { nodeTypes: previsNodeCard } : {})}
        onSelectionChange={handleSelectionChange}
      >
        <KenFutCanvasToolbar
          registry={registry}
          onAddNode={(type) => void addCanvasNode(type)}
          onAutoLayout={autoLayout}
          onUndo={() => store.getState().undo()}
          onRedo={() => store.getState().redo()}
        />
      </KenFutCanvas>
      {guardError && (
        <p
          role="alert"
          className="absolute bottom-16 left-1/2 z-30 -translate-x-1/2 rounded-md bg-card px-3 py-1.5 text-xs text-destructive shadow"
        >
          {guardError}
        </p>
      )}
    </section>
  );
}
