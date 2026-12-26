import { type CanvasStoreApi, createCanvasStore } from "@kenfut/canvas";
import {
  type CanvasContent,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { KenFutCanvasHost } from "../src/components/canvas/kenfut-canvas-host";
import {
  type UseKenFutCanvasPersistenceOptions,
  useKenFutCanvasPersistence,
} from "../src/components/canvas/kenfut-canvas-persistence";
import type { WebSocketHandle } from "../src/hooks/use-websocket";
import { recoverCanvasDrafts } from "../src/lib/canvas-draft-recovery";
import { createCanvasDraftStore } from "../src/lib/canvas-draft-store";
import { canvasSceneKey } from "../src/lib/canvas-scene-state";

const mocks = vi.hoisted(() => ({
  saveCanvas: vi.fn(),
  fetchMediaProcessCapabilities: vi.fn(),
  rpcHandlers: new Map<
    string,
    (params: Record<string, unknown>) => Promise<Record<string, unknown>>
  >(),
}));

vi.mock("@/lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/server-api")>();
  return {
    ...actual,
    saveCanvas: mocks.saveCanvas,
    fetchMediaProcessCapabilities: mocks.fetchMediaProcessCapabilities,
  };
});

function createWsStub(): WebSocketHandle {
  return {
    connected: true,
    startRun: vi.fn(),
    cancelRun: vi.fn(),
    onEvent: () => () => {},
    onDocumentUpdated: () => () => {},
    onJobStatus: () => () => {},
    onTerminal: () => () => {},
    resumeCanvas: vi.fn(),
    resumeTask: vi.fn(),
    startTerminal: vi.fn(),
    sendTerminalInput: vi.fn(),
    resizeTerminal: vi.fn(),
    stopTerminal: vi.fn(),
    reconnectNow: vi.fn(),
    registerRPC(method, handler) {
      mocks.rpcHandlers.set(method, handler);
      return () => {
        mocks.rpcHandlers.delete(method);
      };
    },
  };
}

function makeDoc(nodes: CanvasContent["nodes"] = []): CanvasContent {
  return {
    ...createEmptyCanvasDocument({ id: "canvas-sync-1", title: "同步画布" }),
    nodes,
  };
}

function openEmptyCanvas() {
  const base = makeDoc();
  const store = createCanvasStore({ initialDocument: base });
  const options: UseKenFutCanvasPersistenceOptions = {
    canvasId: "canvas-sync-1",
    projectId: "proj-1",
    revision: "rev-1",
    normalizedInitial: base,
    remoteSnapshot: null,
    store,
    accessTokenRef: { current: null },
    onRevisionChangedRef: { current: () => {} },
    onRemoteSnapshotHandled: () => {},
    onPrepareAssetOperation: () => {},
    ensurePrevis3D: async () => {},
  };
  const view = renderHook(useKenFutCanvasPersistence, {
    initialProps: options,
  });
  const addFirstNode = () => {
    store.getState().dispatch({
      type: "addNode",
      node: {
        id: "local",
        type: "text",
        position: { x: 0, y: 0 },
        data: { label: "本地新增" },
      },
    });
  };
  return { view, options, store, base, addFirstNode };
}

describe("KenFutCanvasHost sync, recovery, guard & screenshot RPC", () => {
  let factory: IDBFactory;

  beforeEach(() => {
    factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    mocks.saveCanvas.mockReset().mockResolvedValue({
      ok: true,
      revision: "rev-2",
      fileReferences: {},
    });
    mocks.fetchMediaProcessCapabilities.mockReset().mockResolvedValue({
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
      reason: null,
    });
    mocks.rpcHandlers.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("recovers offline IndexedDB draft on mount and saves merged content", async () => {
    const base = makeDoc([
      {
        id: "node-base",
        type: "text",
        position: { x: 0, y: 0 },
        data: { label: "基线节点" },
      },
    ]);
    const localDraftDoc = makeDoc([
      ...base.nodes,
      {
        id: "node-draft",
        type: "text",
        position: { x: 120, y: 0 },
        data: { label: "离线草稿节点" },
      },
    ]);

    const draftStore = createCanvasDraftStore({ indexedDB: factory });
    await draftStore.write(
      { projectId: "proj-1", canvasId: "canvas-sync-1", clientId: "tab-old" },
      {
        generation: 1,
        content: localDraftDoc,
        base: { revision: "rev-1", content: base },
        submitted: {
          revision: "rev-1",
          sceneKey: canvasSceneKey(localDraftDoc),
        },
      },
    );
    await draftStore.close();

    let mountedStore: CanvasStoreApi | null = null;
    const onRevisionChanged = vi.fn();

    render(
      <KenFutCanvasHost
        canvasId="canvas-sync-1"
        projectId="proj-1"
        revision="rev-1"
        accessToken="token-1"
        initialContent={base}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={onRevisionChanged}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={createWsStub()}
      />,
    );

    await waitFor(() =>
      expect(mountedStore?.getState().document.nodes.map((n) => n.id)).toEqual([
        "node-base",
        "node-draft",
      ]),
    );
    await waitFor(() => expect(mocks.saveCanvas).toHaveBeenCalledOnce());
    expect(onRevisionChanged).toHaveBeenCalledWith("rev-2");
  });

  it("reconciles remote snapshot while preserving local unsaved node and viewport", async () => {
    const base = makeDoc([
      {
        id: "node-1",
        type: "text",
        position: { x: 0, y: 0 },
        data: { label: "原节点" },
      },
    ]);
    let mountedStore: CanvasStoreApi | null = null;
    const setMountedStore = (next: CanvasStoreApi | null) => {
      mountedStore = next;
    };
    const onRemoteSnapshotHandled = vi.fn();
    const onRevisionChanged = vi.fn();

    const view = render(
      <KenFutCanvasHost
        canvasId="canvas-sync-1"
        projectId="proj-1"
        revision="rev-1"
        accessToken="token-1"
        initialContent={base}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={onRemoteSnapshotHandled}
        onRevisionChanged={onRevisionChanged}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={setMountedStore}
        ws={createWsStub()}
      />,
    );

    await waitFor(() => expect(mountedStore).not.toBeNull());
    const activeStore = mountedStore as CanvasStoreApi | null;
    if (!activeStore) throw new Error("missing mountedStore");

    act(() => {
      activeStore.getState().setViewport({ x: 55, y: 88, zoom: 1.2 });
      activeStore.getState().dispatch({
        type: "addNode",
        node: {
          id: "node-local",
          type: "text",
          position: { x: 100, y: 0 },
          data: { label: "本地新增" },
        },
      });
    });

    const remoteDoc = makeDoc([
      ...base.nodes,
      {
        id: "node-remote",
        type: "image",
        position: { x: 240, y: 0 },
        data: { label: "远端产物" },
      },
    ]);

    view.rerender(
      <KenFutCanvasHost
        canvasId="canvas-sync-1"
        projectId="proj-1"
        revision="rev-1"
        accessToken="token-1"
        initialContent={base}
        remoteSnapshot={{ revision: "rev-remote", content: remoteDoc }}
        onRemoteSnapshotHandled={onRemoteSnapshotHandled}
        onRevisionChanged={onRevisionChanged}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={setMountedStore}
        ws={createWsStub()}
      />,
    );

    await waitFor(() =>
      expect(onRemoteSnapshotHandled).toHaveBeenCalledWith("rev-remote"),
    );
    expect(activeStore.getState().document.viewport).toEqual({
      x: 55,
      y: 88,
      zoom: 1.2,
    });
    expect(activeStore.getState().document.nodes.map((n) => n.id)).toEqual([
      "node-1",
      "node-local",
      "node-remote",
    ]);
  });

  it("连续两次远端更新都保留本地尚未保存的首个节点", () => {
    const { view, options, store, addFirstNode } = openEmptyCanvas();
    act(addFirstNode);
    const remote = makeDoc();
    for (const id of ["remote-1", "remote-2"]) {
      remote.nodes.push({
        id,
        type: "text",
        position: { x: 200 * (remote.nodes.length + 1), y: 0 },
        data: { label: id },
      });
      view.rerender({
        ...options,
        remoteSnapshot: { revision: id, content: makeDoc([...remote.nodes]) },
      });
    }
    expect(store.getState().document.nodes.map((node) => node.id)).toEqual([
      "local",
      "remote-1",
      "remote-2",
    ]);
  });

  it.each([
    "直接撤销",
    "先同步空画布",
    "撤销后收到新节点",
    "连续撤销节点和画风",
  ])("首次自动保存前撤销首个节点，重开时保留正确内容（%s）", async (step) => {
    const { view, options, store, base, addFirstNode } = openEmptyCanvas();
    const drafts = createCanvasDraftStore();
    onTestFinished(() => drafts.close());
    if (step === "先同步空画布") {
      view.rerender({
        ...options,
        remoteSnapshot: { revision: "rev-2", content: base },
      });
    }
    act(() => {
      if (step === "连续撤销节点和画风") {
        store.getState().dispatch({
          type: "setStyleLock",
          styleLock: { stylePrompt: "水彩" },
        });
      }
      addFirstNode();
    });
    await waitFor(async () => {
      const [draft] = await drafts.list(options);
      expect(draft?.content.nodes.map((node) => node.id)).toEqual(["local"]);
    });
    act(() => {
      store.getState().undo();
      if (step === "连续撤销节点和画风") store.getState().undo();
    });
    expect(store.getState().document.nodes).toEqual([]);
    const remote = makeDoc();
    if (step === "撤销后收到新节点") {
      remote.nodes.push({
        id: "remote",
        type: "text",
        position: { x: 200, y: 0 },
        data: { label: "远端新增" },
      });
      view.rerender({
        ...options,
        remoteSnapshot: { revision: "rev-2", content: remote },
      });
    }
    view.unmount();
    await waitFor(async () => {
      const restored = recoverCanvasDrafts(remote, await drafts.list(options));
      expect(restored?.nodes).toEqual(remote.nodes);
      expect(restored?.styleLock).toBeUndefined();
    });
  });

  it("allows explicit node deletion down to zero nodes and saves via Cmd+S", async () => {
    const base = makeDoc([
      {
        id: "node-1",
        type: "text",
        position: { x: 0, y: 0 },
        data: { label: "保留节点" },
      },
    ]);
    let mountedStore: CanvasStoreApi | null = null;
    const setMountedStore = (next: CanvasStoreApi | null) => {
      mountedStore = next;
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-sync-1"
        projectId="proj-1"
        revision="rev-1"
        accessToken="token-1"
        initialContent={base}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={setMountedStore}
        ws={createWsStub()}
      />,
    );

    await waitFor(() => expect(mountedStore).not.toBeNull());
    const activeStore = mountedStore as CanvasStoreApi | null;
    if (!activeStore) throw new Error("missing mountedStore");

    act(() => {
      activeStore.getState().dispatch({
        type: "deleteNodes",
        nodeIds: ["node-1"],
      });
    });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", metaKey: true }),
      );
    });

    await waitFor(() => expect(mocks.saveCanvas).toHaveBeenCalledOnce());
    expect(mocks.saveCanvas).toHaveBeenCalledWith(
      "token-1",
      "canvas-sync-1",
      expect.objectContaining({ nodes: [] }),
      "rev-1",
    );
  });

  it("handles canvas.screenshot RPC without Excalidraw", async () => {
    const doc = makeDoc([
      {
        id: "node-shot",
        type: "text",
        position: { x: 40, y: 60 },
        size: { width: 240, height: 140 },
        data: { label: "分镜脚本", params: { text: "海边日落" } },
      },
    ]);
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataUrl = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    })) as never;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(
      () => "data:image/png;base64,SCREENSHOT_OK",
    );

    try {
      render(
        <KenFutCanvasHost
          canvasId="canvas-sync-1"
          projectId="proj-1"
          revision="rev-1"
          accessToken="token-1"
          initialContent={doc}
          remoteSnapshot={null}
          onRemoteSnapshotHandled={vi.fn()}
          onRevisionChanged={vi.fn()}
          onPrepareAssetOperation={vi.fn()}
          ws={createWsStub()}
        />,
      );

      const handler = mocks.rpcHandlers.get("canvas.screenshot");
      expect(handler).toBeDefined();
      if (!handler) return;
      const result = await handler({ mode: "full", max_dimension: 512 });
      expect(result).toMatchObject({
        url: "data:image/png;base64,SCREENSHOT_OK",
      });
      expect(typeof result.width).toBe("number");
      expect(typeof result.height).toBe("number");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataUrl;
    }
  });
});
