"use client";

import type { CanvasStoreApi } from "@kenfut/canvas";
import type { CanvasContent } from "@kenfutwork/shared";
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCanvasDrafts } from "../../hooks/use-canvas-drafts";
import { recoverCanvasDrafts } from "../../lib/canvas-draft-recovery";
import { shouldRefuseEmptySave } from "../../lib/canvas-save-guard";
import {
  createCanvasSaveSession,
  initialCanvasFileReferences,
  isCanvasRevisionConflict,
} from "../../lib/canvas-save-session";
import {
  canvasSceneKey,
  createCanvasSceneState,
} from "../../lib/canvas-scene-state";
import { fetchCanvas, saveCanvas } from "../../lib/server-api";
import { normalizeCanvasDocument } from "./kenfut-canvas-adapter";

const PREVIS3D_NODE_TYPE = "previs3d";
const DRAFT_DEBOUNCE_MS = 180;
const SAVE_DEBOUNCE_AFTER_DRAFT_MS = 620;

/** 递归精确比较 JSON 兼容值（快路径优先 ===，忽略值为 undefined 的对象键）。 */
function areValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!areValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (!Object.hasOwn(objA, key) || objA[key] === undefined) continue;
    countA += 1;
    if (!Object.hasOwn(objB, key) || !areValuesEqual(objA[key], objB[key])) {
      return false;
    }
  }
  let countB = 0;
  for (const key in objB) {
    if (!Object.hasOwn(objB, key) || objB[key] === undefined) continue;
    countB += 1;
  }
  return countA === countB;
}

/** 精确比较画布持久化内容（忽略 viewport 与节点 selected），零序列化且无哈希碰撞。 */
function areCanvasDocumentsContentEqual(
  a: CanvasContent,
  b: CanvasContent,
): boolean {
  if (a === b) return true;
  if (a.title !== b.title) return false;
  if (!areValuesEqual(a.styleLock, b.styleLock)) return false;
  if (a.edges.length !== b.edges.length) return false;
  if (a.nodes.length !== b.nodes.length) return false;

  for (let i = 0; i < a.edges.length; i += 1) {
    const edgeA = a.edges[i];
    const edgeB = b.edges[i];
    if (edgeA === edgeB) continue;
    if (!edgeA || !edgeB || !areValuesEqual(edgeA, edgeB)) return false;
  }

  for (let i = 0; i < a.nodes.length; i += 1) {
    const nodeA = a.nodes[i];
    const nodeB = b.nodes[i];
    if (nodeA === nodeB) continue;
    if (!nodeA || !nodeB) return false;
    if (
      nodeA.id !== nodeB.id ||
      nodeA.type !== nodeB.type ||
      !areValuesEqual(nodeA.position, nodeB.position) ||
      !areValuesEqual(nodeA.size, nodeB.size) ||
      nodeA.parentId !== nodeB.parentId ||
      nodeA.extent !== nodeB.extent ||
      nodeA.zIndex !== nodeB.zIndex ||
      nodeA.hidden !== nodeB.hidden ||
      !areValuesEqual(nodeA.data, nodeB.data)
    ) {
      return false;
    }
  }

  return true;
}

export interface UseKenFutCanvasPersistenceOptions {
  canvasId: string;
  projectId: string;
  revision: string;
  normalizedInitial: CanvasContent;
  remoteSnapshot: { revision: string; content: CanvasContent } | null;
  store: CanvasStoreApi;
  accessTokenRef: MutableRefObject<string | null>;
  onRevisionChangedRef: MutableRefObject<(revision: string) => void>;
  onRemoteSnapshotHandled: (revision: string) => void;
  onPrepareAssetOperation: (prepare: () => Promise<string | null>) => void;
  ensurePrevis3D: () => Promise<void>;
}

export interface UseKenFutCanvasPersistenceResult {
  guardError: string | null;
  retrySave: (() => void) | null;
  getCurrentRevision: () => string;
  performSave: (doc: CanvasContent) => Promise<void>;
  syncToExpectedRevision: (expectedRevision: string) => Promise<void>;
}

/**
 * 管理画布 CAS 持久化、IndexedDB 离线草稿恢复、远端快照三方合并与离开页面保活保存。
 */
export function useKenFutCanvasPersistence(
  options: UseKenFutCanvasPersistenceOptions,
): UseKenFutCanvasPersistenceResult {
  const {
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
  } = options;

  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const [guardError, setGuardError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<"failed" | "conflict" | null>(
    null,
  );

  const drafts = useCanvasDrafts(projectId, canvasId);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  const sceneStateRef = useRef<ReturnType<
    typeof createCanvasSceneState
  > | null>(null);
  if (!sceneStateRef.current) {
    sceneStateRef.current = createCanvasSceneState({
      revision,
      content: normalizedInitial,
    });
  }
  const sceneState = sceneStateRef.current;

  const saveSessionRef = useRef<ReturnType<
    typeof createCanvasSaveSession
  > | null>(null);
  if (!saveSessionRef.current) {
    saveSessionRef.current = createCanvasSaveSession({
      revision,
      fileReferences: initialCanvasFileReferences(normalizedInitial),
      content: normalizedInitial,
    });
  }
  const saveSession = saveSessionRef.current;

  const lastObservedDocRef = useRef<CanvasContent>(store.getState().document);
  const lastObservedKeyRef = useRef<string | null>(null);
  if (lastObservedKeyRef.current === null) {
    lastObservedKeyRef.current = canvasSceneKey(normalizedInitial);
  }
  const draftDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingDraftDocRef = useRef<CanvasContent | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredAppliedRef = useRef(false);

  const cancelDraftDebounce = useCallback(() => {
    if (draftDebounceTimerRef.current) {
      clearTimeout(draftDebounceTimerRef.current);
      draftDebounceTimerRef.current = null;
    }
    pendingDraftDocRef.current = null;
  }, []);

  const canSaveDocument = useCallback(
    (doc: CanvasContent) => {
      // 首次保存前撤销节点也要更新已经写入的本地草稿。
      const refused = shouldRefuseEmptySave({
        incomingCount: doc.nodes.length,
        deletedCount:
          sceneState.confirmedNodeCount ||
          lastObservedDocRef.current.nodes.length,
      });
      setGuardError(refused ? "已阻止清空整张画布" : null);
      return !refused;
    },
    [sceneState],
  );

  const sendSave = useCallback(
    async (
      payload: CanvasContent,
      expectedRevision: string | null,
      ...options: [options?: { keepalive: boolean }]
    ) => {
      try {
        const saved = await saveCanvas(
          accessTokenRef.current,
          canvasId,
          payload,
          expectedRevision,
          ...options,
        );
        setSaveError(null);
        return saved;
      } catch (error) {
        setSaveError(isCanvasRevisionConflict(error) ? "conflict" : "failed");
        throw error;
      }
    },
    [accessTokenRef, canvasId],
  );

  const performSave = useCallback(
    async (doc: CanvasContent) => {
      cancelDraftDebounce();
      if (!canSaveDocument(doc)) return;

      const snapshot = sceneState.captureSave(doc);
      lastObservedKeyRef.current = snapshot.key;
      lastObservedDocRef.current = doc;
      const receipt = draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline,
        },
        submitted: saveSession.revision
          ? { revision: saveSession.revision, sceneKey: snapshot.key }
          : null,
      });

      const result = await saveSession.save(doc, sendSave);
      sceneState.acknowledgeSave(snapshot, result.revision);
      revisionRef.current = result.revision;
      onRevisionChangedRef.current(result.revision);
      await receipt.acknowledge(result);
    },
    [
      cancelDraftDebounce,
      canSaveDocument,
      onRevisionChangedRef,
      saveSession,
      sceneState,
      sendSave,
    ],
  );

  const queueSceneSave = useCallback(
    (delayMs = 800) => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (!sceneState.isDirty && saveSession.isIdle) return;
        void performSave(store.getState().document).catch(() => {});
      }, delayMs);
    },
    [performSave, saveSession, sceneState, store],
  );

  const processObservedDoc = useCallback(
    (doc: CanvasContent, options?: { scheduleSave?: boolean }) => {
      if (areCanvasDocumentsContentEqual(doc, lastObservedDocRef.current)) {
        return;
      }
      const nextKey = canvasSceneKey(doc);
      if (nextKey === lastObservedKeyRef.current) {
        lastObservedDocRef.current = doc;
        return;
      }
      if (!canSaveDocument(doc)) return;
      lastObservedDocRef.current = doc;
      lastObservedKeyRef.current = nextKey;
      sceneState.observe(doc);
      if (!sceneState.isDirty) {
        setSaveError((error) => (error === "failed" ? null : error));
      }
      draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline,
        },
        submitted: null,
      });
      if (options?.scheduleSave !== false) {
        // 与 180ms 草稿合并衔接，保持从最后一次编辑起算的总防抖时间约为 800ms。
        queueSceneSave(SAVE_DEBOUNCE_AFTER_DRAFT_MS);
      }
    },
    [canSaveDocument, queueSceneSave, saveSession, sceneState],
  );

  const flushPendingDraft = useCallback(
    (options?: { scheduleSave?: boolean }) => {
      const pendingDoc = pendingDraftDocRef.current;
      if (draftDebounceTimerRef.current) {
        clearTimeout(draftDebounceTimerRef.current);
        draftDebounceTimerRef.current = null;
      }
      if (!pendingDoc) return;
      pendingDraftDocRef.current = null;
      processObservedDoc(pendingDoc, options);
    },
    [processObservedDoc],
  );

  const flushPendingSave = useCallback(async () => {
    flushPendingDraft({ scheduleSave: false });
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (sceneState.isDirty) {
      await performSave(store.getState().document);
    }
    await saveSession.waitForIdle();
  }, [flushPendingDraft, performSave, saveSession, sceneState, store]);

  // 订阅 store 变更：跳过纯视口更新，真实内容变更经 180ms 合并后写入本地草稿并防抖触发 CAS 保存。
  useEffect(() => {
    const unsubscribe = store.subscribe((state, prevState) => {
      if (state.document === prevState.document) return;
      const doc = state.document;
      const prevDoc = prevState.document;
      if (
        doc.nodes === prevDoc.nodes &&
        doc.edges === prevDoc.edges &&
        doc.title === prevDoc.title &&
        doc.styleLock === prevDoc.styleLock
      ) {
        return;
      }

      pendingDraftDocRef.current = doc;
      if (draftDebounceTimerRef.current) {
        clearTimeout(draftDebounceTimerRef.current);
      }
      draftDebounceTimerRef.current = setTimeout(() => {
        draftDebounceTimerRef.current = null;
        const nextDoc = pendingDraftDocRef.current;
        pendingDraftDocRef.current = null;
        if (nextDoc) processObservedDoc(nextDoc);
      }, DRAFT_DEBOUNCE_MS);
    });
    return () => {
      unsubscribe();
      flushPendingDraft({ scheduleSave: false });
    };
  }, [flushPendingDraft, processObservedDoc, store]);

  // 恢复未确认的离线草稿（三方合并）。
  useEffect(() => {
    if (!drafts.loaded || restoredAppliedRef.current) return;
    restoredAppliedRef.current = true;
    if (drafts.drafts.length === 0) return;

    const merged = recoverCanvasDrafts(
      store.getState().document,
      drafts.drafts,
    );
    if (!merged) {
      setGuardError("离线草稿冲突请检查");
      return;
    }

    const currentKey = canvasSceneKey(store.getState().document);
    if (canvasSceneKey(merged) === currentKey) {
      void drafts.confirmRestored(drafts.drafts);
      return;
    }

    drafts.restored(drafts.drafts);
    const normalized = normalizeCanvasDocument(merged, canvasId);
    lastObservedKeyRef.current = canvasSceneKey(normalized);
    lastObservedDocRef.current = normalized;
    store.getState().loadDocument(normalized, { resetHistory: false });
    lastObservedDocRef.current = store.getState().document;
    void performSave(normalized)
      .then(() => drafts.confirmRestored(drafts.drafts))
      .catch(() => {});
  }, [canvasId, drafts, performSave, store]);

  const applyRemoteSnapshotContent = useCallback(
    (
      snapshot: { revision: string; content: CanvasContent },
      notifyHandled: boolean,
    ): boolean => {
      const endRemote = saveSession.beginRemoteSnapshot();
      try {
        const normalizedRemote = normalizeCanvasDocument(
          snapshot.content,
          canvasId,
        );
        if (
          normalizedRemote.nodes.some(
            (node) => node.type === PREVIS3D_NODE_TYPE,
          )
        ) {
          void ensurePrevis3D();
        }
        const localDoc = store.getState().document;
        const reconciled = sceneState.reconcileRemote(
          localDoc,
          normalizedRemote,
        );
        if (!reconciled) {
          setGuardError("远端更新存在冲突");
          if (notifyHandled) onRemoteSnapshotHandled(snapshot.revision);
          return false;
        }

        // 接纳新版本前记下本地撤销，防止重新打开时恢复旧草稿。
        flushPendingDraft({ scheduleSave: false });
        const accepted = saveSession.acceptRemoteSnapshot({
          revision: snapshot.revision,
          fileReferences: initialCanvasFileReferences(reconciled.remote),
          content: reconciled.remote,
        });
        if (accepted) {
          sceneState.acceptRemote(reconciled.remote, snapshot.revision);
          sceneState.observe(reconciled.merged);
          revisionRef.current = snapshot.revision;
          onRevisionChangedRef.current(snapshot.revision);
        }

        const nextDoc: CanvasContent = {
          ...reconciled.merged,
          viewport: localDoc.viewport,
        };
        const nextKey = canvasSceneKey(nextDoc);
        lastObservedKeyRef.current = nextKey;
        lastObservedDocRef.current = nextDoc;
        store.getState().loadDocument(nextDoc, { resetHistory: false });
        lastObservedDocRef.current = store.getState().document;
        if (notifyHandled) onRemoteSnapshotHandled(snapshot.revision);

        if (nextKey !== canvasSceneKey(reconciled.remote)) {
          // 远端合并后的本地未保存修改立即落盘草稿，基线取远端快照以免重载恢复时被当作已保存基线抵消。
          draftsRef.current.write(
            {
              content: nextDoc,
              base: {
                revision: saveSession.revision ?? revisionRef.current,
                content: reconciled.remote,
              },
              submitted: null,
            },
            !accepted,
          );
          queueSceneSave();
        }
        return true;
      } finally {
        endRemote();
      }
    },
    [
      canvasId,
      ensurePrevis3D,
      flushPendingDraft,
      onRemoteSnapshotHandled,
      onRevisionChangedRef,
      queueSceneSave,
      saveSession,
      sceneState,
      store,
    ],
  );

  // 应用服务端推送的远端快照（三方合并保护本地未保存节点）。
  useEffect(() => {
    if (!remoteSnapshot) return;
    applyRemoteSnapshotContent(remoteSnapshot, true);
  }, [applyRemoteSnapshotContent, remoteSnapshot]);

  const syncToExpectedRevision = useCallback(
    async (expectedRevision: string): Promise<void> => {
      const currentRevision = saveSession.revision ?? revisionRef.current;
      if (!expectedRevision || currentRevision === expectedRevision) return;
      const { canvas } = await fetchCanvas(accessTokenRef.current, canvasId);
      if (canvas.revision !== expectedRevision) {
        throw new Error("画布版本已变更，取消触发以免基于旧状态执行");
      }
      if (
        canvas.content.nodes.some((node) => node.type === PREVIS3D_NODE_TYPE)
      ) {
        await ensurePrevis3D();
      }
      const applied = applyRemoteSnapshotContent(
        { revision: canvas.revision, content: canvas.content },
        false,
      );
      if (!applied) {
        throw new Error("画布版本已变更，取消触发以免基于旧状态执行");
      }
    },
    [
      accessTokenRef,
      applyRemoteSnapshotContent,
      canvasId,
      ensurePrevis3D,
      saveSession,
    ],
  );

  useEffect(() => {
    onPrepareAssetOperation(async () => {
      await flushPendingSave();
      return saveSession.revision;
    });
  }, [flushPendingSave, onPrepareAssetOperation, saveSession]);

  // 注册浏览器关闭/隐藏时的 keepalive 刷新与 Cmd/Ctrl+S 立即保存。
  useEffect(() => {
    const flushKeepalive = () => {
      flushPendingDraft({ scheduleSave: false });
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (!sceneState.isDirty) return;
      const doc = store.getState().document;
      saveSession.saveKeepalive(doc, (payload, expectedRevision) =>
        sendSave(payload, expectedRevision, { keepalive: true }),
      );
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushKeepalive();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushPendingSave().catch(() => {});
      }
    };
    window.addEventListener("beforeunload", flushKeepalive);
    window.addEventListener("pagehide", flushKeepalive);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      window.removeEventListener("beforeunload", flushKeepalive);
      window.removeEventListener("pagehide", flushKeepalive);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    flushPendingDraft,
    flushPendingSave,
    saveSession,
    sceneState,
    sendSave,
    store,
  ]);

  return {
    guardError:
      guardError ??
      (saveError === "conflict"
        ? "画布版本冲突请刷新"
        : saveError === "failed"
          ? "画布保存失败"
          : drafts.error),
    retrySave:
      !guardError && saveError === "failed"
        ? () => void flushPendingSave().catch(() => {})
        : null,
    getCurrentRevision: useCallback(
      () => saveSession.revision ?? revisionRef.current,
      [saveSession],
    ),
    performSave,
    syncToExpectedRevision,
  };
}
