import "@kenfut/canvas/styles.css";
import "../../src/app/globals.css";

import {
  type CanvasStoreApi,
  computeDagreLayout,
  createCanvasStore,
  createDemoCanvasDocument,
  createDemoNodeRegistry,
  findOpenPosition,
  KenFutCanvas,
} from "@kenfut/canvas";
import { createEmptyCanvasDocument } from "@kenfutwork/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { KenFutCanvasHost } from "../../src/components/canvas/kenfut-canvas-host";
import { KenFutCanvasToolbar } from "../../src/components/canvas/kenfut-canvas-toolbar";
import type { WebSocketHandle } from "../../src/hooks/use-websocket";

declare global {
  interface Window {
    __canvasE2E?: {
      ready: boolean;
      getViewport: () => { x: number; y: number; zoom: number };
      getCounts: () => { nodes: number; edges: number };
      getNodePositions: () => Array<{ id: string; x: number; y: number }>;
      setTheme: (theme: "light" | "dark") => void;
    };
  }
}

function StandaloneHarness() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [{ registry, store }] = useState<{
    registry: ReturnType<typeof createDemoNodeRegistry>;
    store: CanvasStoreApi;
  }>(() => {
    const reg = createDemoNodeRegistry();
    const st = createCanvasStore({
      registry: reg,
      initialDocument: createDemoCanvasDocument(),
    });
    return { registry: reg, store: st };
  });

  useEffect(() => {
    window.__canvasE2E = {
      ready: true,
      getViewport: () => store.getState().document.viewport,
      getCounts: () => {
        const doc = store.getState().document;
        return { nodes: doc.nodes.length, edges: doc.edges.length };
      },
      getNodePositions: () =>
        store
          .getState()
          .document.nodes.map((node) => ({ id: node.id, ...node.position })),
      setTheme: (nextTheme) => setTheme(nextTheme),
    };
  }, [store]);

  const addNode = useCallback(
    (type: string) => {
      const doc = store.getState().document;
      const def = registry.getNodeType(type);
      const size = def?.defaultSize ?? { width: 280, height: 220 };
      const position = findOpenPosition(doc, size);
      const id = `${type}-e2e-${Date.now().toString(36)}`;
      store.getState().dispatch({
        type: "addNode",
        node: {
          id,
          type,
          position,
          size,
          data: {
            ...(def?.defaultData ? structuredClone(def.defaultData) : {}),
            label: def?.label ?? type,
            status: "idle",
          },
        },
      });
      store.getState().setFocusedNode(id);
    },
    [registry, store],
  );

  const autoLayout = useCallback(() => {
    const doc = store.getState().document;
    const updates = computeDagreLayout(doc);
    if (updates.length > 0) {
      store.getState().dispatch({ type: "moveNodes", updates });
    }
  }, [store]);

  return (
    <div
      data-kfc-theme={theme}
      className={theme === "dark" ? "dark" : undefined}
      style={{
        position: "relative",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
      }}
    >
      <KenFutCanvas store={store} registry={registry}>
        <KenFutCanvasToolbar
          registry={registry}
          onAddNode={addNode}
          onAutoLayout={autoLayout}
          onUndo={() => store.getState().undo()}
          onRedo={() => store.getState().redo()}
        />
      </KenFutCanvas>
    </div>
  );
}

function installHostFetchStub() {
  const originalFetch = window.fetch.bind(window);
  let revCounter = 1;
  window.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const pathname = new URL(url, window.location.origin).pathname;
    if (pathname === "/api/media-process/capabilities") {
      return Response.json({
        available: false,
        ffmpegPath: null,
        ffprobePath: null,
        reason: "e2e",
      });
    }
    if (pathname === "/api/models") {
      return Response.json({ models: [] });
    }
    if (pathname === "/api/media-drivers") {
      return Response.json({ drivers: [] });
    }
    if (pathname === "/api/canvases/canvas-e2e" && init?.method === "PATCH") {
      revCounter += 1;
      const body =
        typeof init.body === "string" ? JSON.parse(init.body) : { content: {} };
      return Response.json({
        canvas: {
          id: "canvas-e2e",
          projectId: "proj-e2e",
          name: "未命名画布",
          revision: `rev-${revCounter}`,
          content: body.content,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
    }
    if (pathname.startsWith("/api/")) {
      return Response.json({});
    }
    return originalFetch(input, init);
  };
}

function HostHarness() {
  const [revision, setRevision] = useState("rev-1");
  const [store, setStore] = useState<CanvasStoreApi | null>(null);
  const [initialContent] = useState(() => {
    installHostFetchStub();
    return createEmptyCanvasDocument({ id: "canvas-e2e", title: "未命名画布" });
  });

  const ws = useMemo<WebSocketHandle>(
    () => ({
      connected: true,
      startRun: () => {},
      cancelRun: () => {},
      onEvent: () => () => {},
      onDocumentUpdated: () => () => {},
      onJobStatus: () => () => {},
      onTerminal: () => () => {},
      resumeCanvas: () => {},
      resumeTask: () => {},
      startTerminal: () => {},
      sendTerminalInput: () => {},
      resizeTerminal: () => {},
      stopTerminal: () => {},
      reconnectNow: () => {},
      registerRPC: () => () => {},
    }),
    [],
  );

  useEffect(() => {
    if (!store) return;
    window.__canvasE2E = {
      ready: true,
      getViewport: () => store.getState().document.viewport,
      getCounts: () => {
        const doc = store.getState().document;
        return { nodes: doc.nodes.length, edges: doc.edges.length };
      },
      getNodePositions: () =>
        store
          .getState()
          .document.nodes.map((node) => ({ id: node.id, ...node.position })),
      setTheme: () => {},
    };
  }, [store]);

  return (
    <div
      data-kfc-theme="light"
      style={{
        position: "relative",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
      }}
    >
      <KenFutCanvasHost
        canvasId="canvas-e2e"
        projectId="proj-e2e"
        revision={revision}
        accessToken={null}
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={() => {}}
        onRevisionChanged={setRevision}
        onPrepareAssetOperation={() => {}}
        onStoreReady={setStore}
        ws={ws}
      />
    </div>
  );
}

const mode = new URLSearchParams(window.location.search).get("mode");
const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    mode === "host" ? <HostHarness /> : <StandaloneHarness />,
  );
}
