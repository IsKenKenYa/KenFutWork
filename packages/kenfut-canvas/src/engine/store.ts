import { type Draft, produce } from "immer";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { NodeRegistry } from "../registry/types.js";
import {
  type CanvasCommand,
  type CanvasDocument,
  type CanvasViewport,
  canvasCommandSchema,
  canvasDocumentSchema,
  createEmptyCanvasDocument,
} from "../schema/index.js";
import { CanvasCommandError } from "./errors.js";
import {
  applyConnectEdge,
  applyDisconnectEdge,
  applyReorderIncomingEdges,
} from "./store-edge-ops.js";
import { applyGroupNodes, applyUngroupNodes } from "./store-group-ops.js";
import {
  applyAddNode,
  applyArrangeNodes,
  applyDeleteNodes,
  applyMoveNodes,
  applyResizeNode,
  applySelectNodeHistory,
  applySetNodeOutput,
  applyUpdateNode,
} from "./store-node-ops.js";

export interface CanvasStoreOptions {
  initialDocument?: CanvasDocument;
  registry?: NodeRegistry;
  maxHistory?: number;
}

export interface CanvasStoreState {
  document: CanvasDocument;
  focusedNodeId: string | null;
  past: CanvasDocument[];
  future: CanvasDocument[];
  maxHistory: number;
  dispatch: (command: CanvasCommand) => CanvasDocument;
  dispatchBatch: (commands: CanvasCommand[]) => CanvasDocument;
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
  setViewport: (viewport: CanvasViewport) => void;
  setFocusedNode: (nodeId: string | null) => void;
  loadDocument: (
    doc: CanvasDocument,
    options?: { resetHistory?: boolean },
  ) => void;
  resetHistory: () => void;
}

export type CanvasStoreApi = StoreApi<CanvasStoreState>;

function applySetStyleLock(
  draft: Draft<CanvasDocument>,
  command: Extract<CanvasCommand, { type: "setStyleLock" }>,
): boolean {
  if (command.styleLock === null) {
    if (draft.styleLock === undefined) return false;
    delete draft.styleLock;
    return true;
  }
  const prev = draft.styleLock;
  const next = command.styleLock;
  if (
    prev &&
    prev.stylePrompt === next.stylePrompt &&
    prev.negativePrompt === next.negativePrompt &&
    prev.aspectRatio === next.aspectRatio &&
    prev.referenceNodeId === next.referenceNodeId &&
    prev.presetName === next.presetName
  ) {
    return false;
  }
  draft.styleLock = structuredClone(next);
  return true;
}

function applyCommand(
  draft: Draft<CanvasDocument>,
  rawCommand: CanvasCommand,
  registry?: NodeRegistry,
): boolean {
  const parsed = canvasCommandSchema.safeParse(rawCommand);
  if (!parsed.success) {
    throw new CanvasCommandError(
      "INVALID_COMMAND",
      `Invalid canvas command: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  const command = parsed.data;

  switch (command.type) {
    case "addNode":
      return applyAddNode(draft, command);
    case "updateNode":
      return applyUpdateNode(draft, command);
    case "moveNodes":
      return applyMoveNodes(draft, command);
    case "resizeNode":
      return applyResizeNode(draft, command);
    case "deleteNodes":
      return applyDeleteNodes(draft, command);
    case "connectEdge":
      return applyConnectEdge(draft, command, registry);
    case "disconnectEdge":
      return applyDisconnectEdge(draft, command);
    case "reorderIncomingEdges":
      return applyReorderIncomingEdges(draft, command);
    case "groupNodes":
      return applyGroupNodes(draft, command);
    case "ungroupNodes":
      return applyUngroupNodes(draft, command);
    case "arrangeNodes":
      return applyArrangeNodes(draft, command);
    case "setNodeOutput":
      return applySetNodeOutput(draft, command);
    case "selectNodeHistory":
      return applySelectNodeHistory(draft, command);
    case "setStyleLock":
      return applySetStyleLock(draft, command);
  }
}

function retainValidFocusedNodeId(
  doc: CanvasDocument,
  focusedNodeId: string | null,
): string | null {
  if (!focusedNodeId) return null;
  return doc.nodes.some((node) => node.id === focusedNodeId)
    ? focusedNodeId
    : null;
}

export function createCanvasStore(
  options: CanvasStoreOptions = {},
): CanvasStoreApi {
  const initialDocument = options.initialDocument
    ? canvasDocumentSchema.parse(options.initialDocument)
    : createEmptyCanvasDocument();
  const maxHistory = Math.max(1, options.maxHistory ?? 100);

  return createStore<CanvasStoreState>((set, get) => ({
    document: initialDocument,
    focusedNodeId: null,
    past: [],
    future: [],
    maxHistory,

    dispatch(command) {
      return get().dispatchBatch([command]);
    },

    dispatchBatch(commands) {
      if (commands.length === 0) return get().document;
      const prevDoc = get().document;
      let anyChanged = false;
      const nextDoc = produce(prevDoc, (draft) => {
        for (const cmd of commands) {
          if (applyCommand(draft, cmd, options.registry)) {
            anyChanged = true;
          }
        }
      });

      if (!anyChanged) {
        return prevDoc;
      }

      set((state) => {
        const nextPast = [...state.past, prevDoc];
        if (nextPast.length > state.maxHistory) {
          nextPast.shift();
        }
        return {
          document: nextDoc,
          focusedNodeId: retainValidFocusedNodeId(nextDoc, state.focusedNodeId),
          past: nextPast,
          future: [],
        };
      });
      return nextDoc;
    },

    undo() {
      const { past, document, future, focusedNodeId } = get();
      if (past.length === 0) return false;
      const previous = past[past.length - 1];
      if (!previous) return false;
      set({
        document: previous,
        focusedNodeId: retainValidFocusedNodeId(previous, focusedNodeId),
        past: past.slice(0, -1),
        future: [document, ...future],
      });
      return true;
    },

    redo() {
      const { past, document, future, focusedNodeId } = get();
      if (future.length === 0) return false;
      const next = future[0];
      if (!next) return false;
      set({
        document: next,
        focusedNodeId: retainValidFocusedNodeId(next, focusedNodeId),
        past: [...past, document],
        future: future.slice(1),
      });
      return true;
    },

    canUndo() {
      return get().past.length > 0;
    },

    canRedo() {
      return get().future.length > 0;
    },

    setViewport(viewport) {
      const current = get().document.viewport;
      if (
        current.x === viewport.x &&
        current.y === viewport.y &&
        current.zoom === viewport.zoom
      ) {
        return;
      }
      set((state) => ({
        document: produce(state.document, (draft) => {
          draft.viewport = { ...viewport };
        }),
      }));
    },

    setFocusedNode(nodeId) {
      const nextFocused =
        nodeId !== null &&
        get().document.nodes.some((node) => node.id === nodeId)
          ? nodeId
          : null;
      if (get().focusedNodeId === nextFocused) {
        return;
      }
      set({ focusedNodeId: nextFocused });
    },

    loadDocument(doc, loadOptions) {
      const parsed = canvasDocumentSchema.parse(doc);
      if (loadOptions?.resetHistory ?? true) {
        set({
          document: parsed,
          focusedNodeId: null,
          past: [],
          future: [],
        });
      } else {
        set((state) => ({
          document: parsed,
          focusedNodeId: retainValidFocusedNodeId(parsed, state.focusedNodeId),
          past: [...state.past, state.document].slice(-state.maxHistory),
          future: [],
        }));
      }
    },

    resetHistory() {
      set({ past: [], future: [] });
    },
  }));
}
