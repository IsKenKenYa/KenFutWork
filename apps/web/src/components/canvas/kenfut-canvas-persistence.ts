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
} from "../../lib/canvas-save-session";
import {
  canvasSceneKey,
  createCanvasSceneState,
} from "../../lib/canvas-scene-state";
import { fetchCanvas, saveCanvas } from "../../lib/server-api";
import { normalizeCanvasDocument } from "./kenfut-canvas-adapter";

const PREVIS3D_NODE_TYPE = "previs3d";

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

  const lastObservedKeyRef = useRef(canvasSceneKey(normalizedInitial));
  const suppressSaveKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredAppliedRef = useRef(false);

  const performSave = useCallback(
    async (doc: CanvasContent) => {
      const deletedCount = Math.max(
        0,
        sceneState.confirmedNodeCount - doc.nodes.length,
      );
      if (
        shouldRefuseEmptySave({
          incomingCount: doc.nodes.length,
          deletedCount,
        })
      ) {
        setGuardError("已阻止清空整张画布");
        return;
      }
      setGuardError(null);

      const snapshot = sceneState.captureSave(doc);
      const receipt = draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline.confirmed,
          localContent: sceneState.baseline.local,
        },
        submitted: saveSession.revision
          ? { revision: saveSession.revision, sceneKey: snapshot.key }
          : null,
      });

      const result = await saveSession.save(
        doc,
        (payload, expectedRevision) =>
          saveCanvas(
            accessTokenRef.current,
            canvasId,
            payload,
            expectedRevision,
          ),
        () => {
          setGuardError("画布版本冲突请刷新");
        },
      );
      sceneState.acknowledgeSave(snapshot, result.revision);
      revisionRef.current = result.revision;
      onRevisionChangedRef.current(result.revision);
      await receipt.acknowledge(result);
    },
    [accessTokenRef, canvasId, onRevisionChangedRef, saveSession, sceneState],
  );

  const flushPendingSave = useCallback(async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (sceneState.isDirty) {
      await performSave(store.getState().document);
    }
    await saveSession.waitForIdle();
  }, [performSave, saveSession, sceneState, store]);

  const queueSceneSave = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void performSave(store.getState().document).catch(() => {});
    }, 800);
  }, [performSave, store]);

  // 订阅 store 变更：写入本地草稿并防抖触发 CAS 保存。
  useEffect(() => {
    const unsubscribe = store.subscribe((state, prevState) => {
      if (state.document === prevState.document) return;
      const doc = state.document;
      const nextKey = canvasSceneKey(doc);
      if (nextKey === lastObservedKeyRef.current) return;
      lastObservedKeyRef.current = nextKey;

      if (suppressSaveKeyRef.current === nextKey) {
        suppressSaveKeyRef.current = null;
        return;
      }

      const deletedCount = Math.max(
        0,
        sceneState.confirmedNodeCount - doc.nodes.length,
      );
      if (
        shouldRefuseEmptySave({
          incomingCount: doc.nodes.length,
          deletedCount,
        })
      ) {
        setGuardError("已阻止清空整张画布");
        return;
      }
      setGuardError(null);

      sceneState.observe(doc);
      draftsRef.current.write({
        content: doc,
        base: {
          revision: saveSession.revision ?? revisionRef.current,
          content: sceneState.baseline.confirmed,
          localContent: sceneState.baseline.local,
        },
        submitted: null,
      });
      queueSceneSave();
    });
    return unsubscribe;
  }, [queueSceneSave, saveSession, sceneState, store]);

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
    suppressSaveKeyRef.current = canvasSceneKey(normalized);
    lastObservedKeyRef.current = suppressSaveKeyRef.current;
    store.getState().loadDocument(normalized, { resetHistory: false });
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

        const accepted = saveSession.acceptRemoteSnapshot({
          revision: snapshot.revision,
          fileReferences: initialCanvasFileReferences(reconciled.remote),
          content: reconciled.remote,
        });
        if (accepted) {
          sceneState.acceptRemote(
            reconciled.merged,
            snapshot.revision,
            reconciled.remote,
          );
          revisionRef.current = snapshot.revision;
          onRevisionChangedRef.current(snapshot.revision);
        }

        const nextDoc: CanvasContent = {
          ...reconciled.merged,
          viewport: localDoc.viewport,
        };
        const nextKey = canvasSceneKey(nextDoc);
        suppressSaveKeyRef.current = nextKey;
        lastObservedKeyRef.current = nextKey;
        store.getState().loadDocument(nextDoc, { resetHistory: false });
        if (notifyHandled) onRemoteSnapshotHandled(snapshot.revision);

        if (nextKey !== canvasSceneKey(reconciled.remote)) {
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
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (!sceneState.isDirty) return;
      const doc = store.getState().document;
      saveSession.saveKeepalive(doc, (payload, expectedRevision) =>
        saveCanvas(
          accessTokenRef.current,
          canvasId,
          payload,
          expectedRevision,
          { keepalive: true },
        ),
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
    accessTokenRef,
    canvasId,
    flushPendingSave,
    saveSession,
    sceneState,
    store,
  ]);

  return {
    guardError,
    getCurrentRevision: useCallback(
      () => saveSession.revision ?? revisionRef.current,
      [saveSession],
    ),
    performSave,
    syncToExpectedRevision,
  };
}
