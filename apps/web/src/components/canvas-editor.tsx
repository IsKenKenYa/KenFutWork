"use client";

import { serverFetch } from "@/lib/local-access";

import "@excalidraw/excalidraw/index.css";

import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { CaptureUpdateActionType } from "@excalidraw/excalidraw/store";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";
import type { CanvasContent } from "@kenfutwork/shared";
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCanvasDrafts } from "../hooks/use-canvas-drafts";
import type { WebSocketHandle } from "../hooks/use-websocket";
import { recoverCanvasDrafts } from "../lib/canvas-draft-recovery";
import { isVideoUrl } from "../lib/canvas-elements";
import { normalizeCanvasElements } from "../lib/canvas-normalize";
import { shouldRefuseEmptySave } from "../lib/canvas-save-guard";
import {
  createCanvasSaveSession,
  initialCanvasFileReferences,
} from "../lib/canvas-save-session";
import {
  canvasDocumentSettings,
  canvasSceneKey,
  createCanvasSceneState,
} from "../lib/canvas-scene-state";
import { resolveCanvasSnapshotFiles } from "../lib/canvas-snapshot-files";
import { triggerDownload } from "../lib/download";
import { saveCanvas, uploadThumbnail } from "../lib/server-api";
import { FastCanvasPreview } from "./canvas/fast-canvas-preview";
import type { FastCanvasViewport } from "./canvas/fast-canvas-renderer";
import { VideoCanvasElement } from "./canvas/video-canvas-element";
import { CanvasStatsPanel } from "./canvas-stats-panel";
import { ErrorBoundary } from "./error-boundary";

const loadExcalidraw = () => import("@excalidraw/excalidraw");

/** 允许外层在空闲期预取 Excalidraw 动态包，消除首次切画布的脚本下载等待。 */
export function preloadExcalidraw(): void {
  void loadExcalidraw();
}

const Excalidraw = dynamic(
  () => loadExcalidraw().then((mod) => mod.Excalidraw),
  { ssr: false },
);

export type CanvasSelectedElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  fileId?: string;
  dataUrl?: string;
  /** Supabase storage public URL -- prefer over dataUrl for message attachments */
  storageUrl?: string;
};

/** 手动保存的结果：成功 / 没内容可存 / 真的失败——三者文案不同，别把空画布说成失败。 */
type SaveOutcome = "saved" | "empty" | "error";

type CanvasEditorProps = {
  canvasId: string;
  projectId: string;
  revision: string;
  accessToken: string | null;
  initialContent: CanvasContent;
  remoteSnapshot?: { revision: string; content: CanvasContent } | null;
  onRemoteSnapshotHandled?: (revision: string) => void;
  onRevisionChanged?: (revision: string) => void;
  onPrepareAssetOperation?: (prepare: () => Promise<string | null>) => void;
  onApiReady?: (api: ExcalidrawImperativeAPI) => void;
  /** 画布内覆盖层（渲染在 Excalidraw 内部：位于画布之上、其浮层之下）。 */
  overlay?: React.ReactNode;
  ws?: WebSocketHandle;
  onSelectionChange?: (elements: CanvasSelectedElement[]) => void;
};

const SAVE_DEBOUNCE_MS = 1500;
const THUMBNAIL_DEBOUNCE_MS = 10_000;
const THUMBNAIL_MAX_SIZE = 400;

export function CanvasEditor(props: CanvasEditorProps) {
  return (
    <CanvasEditorSession
      key={JSON.stringify([props.projectId, props.canvasId])}
      {...props}
    />
  );
}

function CanvasEditorSession({
  canvasId,
  projectId,
  revision,
  accessToken,
  initialContent,
  remoteSnapshot,
  onRemoteSnapshotHandled,
  onRevisionChanged,
  onPrepareAssetOperation,
  onApiReady,
  overlay,
  ws,
  onSelectionChange,
}: CanvasEditorProps) {
  const { resolvedTheme } = useTheme();
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const thumbnailTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const saveSessionRef = useRef<{
    canvasId: string;
    session: ReturnType<typeof createCanvasSaveSession>;
    scene: ReturnType<typeof createCanvasSceneState>;
  } | null>(null);
  let activeSaveSession = saveSessionRef.current;
  if (!activeSaveSession || activeSaveSession.canvasId !== canvasId) {
    activeSaveSession = {
      canvasId,
      session: createCanvasSaveSession({
        revision,
        fileReferences: initialCanvasFileReferences(initialContent.files),
        files: initialContent.files,
      }),
      scene: createCanvasSceneState({ revision, content: initialContent }),
    };
    saveSessionRef.current = activeSaveSession;
  }
  const canvasSaveSession = activeSaveSession.session;
  const canvasSceneState = activeSaveSession.scene;
  const drafts = useCanvasDrafts(projectId, canvasId);
  const [draftConflict, setDraftConflict] = useState(false);
  const [saveConflict, setSaveConflict] = useState<{
    session: ReturnType<typeof createCanvasSaveSession>;
    message: string;
  } | null>(null);
  const [excalidrawApi, setExcalidrawApi] =
    useState<ExcalidrawImperativeAPI | null>(null);
  const [excalidrawPainted, setExcalidrawPainted] = useState(false);
  const [previewBlobs, setPreviewBlobs] = useState<ReadonlyMap<string, Blob>>(
    () => new Map(),
  );
  const previewViewportRef = useRef<FastCanvasViewport | null>(null);
  const previewInteractedRef = useRef(false);
  const previewHandedOffRef = useRef(false);
  const prevSelectedIdsRef = useRef<string>("");
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  // Tracks whether the one-time normalization pass has already run
  const normalizedRef = useRef(false);

  const writeDraft = useCallback(
    (
      content: CanvasContent,
      submitted: { revision: string; sceneKey: string } | null = null,
    ) => {
      const baseline = canvasSceneState.baseline;
      const files = canvasSaveSession.knownFiles;
      return drafts.write({
        content,
        base: {
          revision: canvasSaveSession.revision ?? revision,
          content: {
            ...baseline.confirmed,
            elements: [...baseline.confirmed.elements],
            files,
          },
          localContent: {
            ...baseline.local,
            elements: [...baseline.local.elements],
            files,
          },
        },
        submitted,
      });
    },
    [canvasSaveSession, canvasSceneState, drafts.write, revision],
  );
  const sendCanvasSave = useCallback(
    (content: CanvasContent, expectedRevision: string | null) => {
      const draft = writeDraft(content, {
        revision: expectedRevision ?? revision,
        sceneKey: canvasSceneKey(content),
      });
      return saveCanvas(
        accessTokenRef.current,
        canvasId,
        content,
        expectedRevision,
      ).then((result) => {
        void draft.acknowledge(result);
        return result;
      });
    },
    [canvasId, revision, writeDraft],
  );
  const sendCanvasKeepalive = useCallback(
    (content: CanvasContent, expectedRevision: string | null) => {
      const snapshot = structuredClone(content);
      const savedScene = canvasSceneState.captureSave(snapshot);
      const draft = writeDraft(snapshot, {
        revision: expectedRevision ?? revision,
        sceneKey: savedScene.key,
      });
      return saveCanvas(
        accessTokenRef.current,
        canvasId,
        snapshot,
        expectedRevision,
        {
          keepalive: true,
        },
      ).then((result) => {
        canvasSceneState.acknowledgeSave(savedScene, result.revision);
        void draft.acknowledge(result);
        return result;
      });
    },
    [canvasId, canvasSceneState, revision, writeDraft],
  );
  const onSaveConflict = useCallback(
    (error: Error) =>
      setSaveConflict({ session: canvasSaveSession, message: error.message }),
    [canvasSaveSession],
  );
  const saveCanvasContent = useCallback(
    (content: CanvasContent) => {
      let snapshot = structuredClone(content);
      const deferred = canvasSaveSession.isAcceptingRemote;
      let savedScene = deferred ? null : canvasSceneState.captureSave(snapshot);
      const latestContent = () => {
        if (saveSessionRef.current?.session !== canvasSaveSession)
          throw new Error("画布已切换，未保存旧操作");
        const latest = buildSavePayloadRef.current();
        if (!latest) throw new Error("画布尚未就绪，请稍后保存");
        snapshot = structuredClone(latest);
        savedScene = canvasSceneState.captureSave(snapshot);
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        pendingSaveRef.current = snapshot;
        return snapshot;
      };
      return canvasSaveSession
        .save(
          deferred ? latestContent : snapshot,
          sendCanvasSave,
          onSaveConflict,
        )
        .then((result) => {
          if (savedScene)
            canvasSceneState.acknowledgeSave(savedScene, result.revision);
          if (pendingSaveRef.current === snapshot)
            pendingSaveRef.current = null;
          onRevisionChanged?.(canvasSaveSession.revision ?? result.revision);
          return result;
        });
    },
    [
      canvasSaveSession,
      canvasSceneState,
      onRevisionChanged,
      onSaveConflict,
      sendCanvasSave,
    ],
  );

  // Guard: prevent auto-save until Excalidraw has fully hydrated with initial data.
  // Without this, a page reload can fire onChange with empty elements before
  // initialData is applied, causing a FULL REPLACE that wipes existing content.
  const hydratedRef = useRef(false);
  const [isHydrated, setIsHydrated] = useState(false);

  // Track pending save payload so we can flush on tab close / unmount
  const pendingSaveRef = useRef<{
    elements: Record<string, unknown>[];
    appState: Record<string, unknown>;
    files: Record<string, Record<string, unknown>>;
  } | null>(null);

  // Ref to hold initialContent.files for storageUrl lookup in handleChange
  // without adding the full initialContent to the dependency array.
  const initialFilesRef = useRef(initialContent.files);

  const buildKnownFiles = useCallback(
    (live: BinaryFiles) => {
      const files: Record<string, Record<string, unknown>> = {};
      const ids = new Set([
        ...Object.keys(canvasSaveSession.knownFiles),
        ...Object.keys(initialFilesRef.current),
        ...Object.keys(live),
      ]);
      for (const id of ids) {
        const known =
          canvasSaveSession.knownFiles[id] ?? initialFilesRef.current[id] ?? {};
        const file = live[id];
        files[id] = {
          ...known,
          ...(file
            ? {
                id: file.id,
                dataURL: file.dataURL,
                mimeType: file.mimeType,
                created: file.created,
              }
            : {}),
          ...(canvasSaveSession.fileReferences[id]
            ? { storageRef: canvasSaveSession.fileReferences[id] }
            : {}),
        };
      }
      return files;
    },
    [canvasSaveSession],
  );

  // Separate inline files (ready) from storage URLs (need async fetch)
  const { inlineFiles, pendingUrls } = useMemo(() => {
    const inline: Record<string, Record<string, unknown>> = {};
    const pending: Array<{
      fileId: string;
      url: string;
      meta: Record<string, unknown>;
    }> = [];
    for (const [fileId, fileData] of Object.entries(initialContent.files)) {
      if (typeof fileData.storageUrl === "string" && fileData.storageUrl) {
        pending.push({ fileId, url: fileData.storageUrl, meta: fileData });
      } else {
        inline[fileId] = fileData;
      }
    }
    return { inlineFiles: inline, pendingUrls: pending };
  }, [initialContent.files]);
  const [initialFilesHydrated, setInitialFilesHydrated] = useState(
    () => pendingUrls.length === 0,
  );
  const [prefetchedFiles, setPrefetchedFiles] = useState<{
    pendingRef: typeof pendingUrls;
    files: BinaryFileData[];
    done: boolean;
  }>(() => ({
    pendingRef: pendingUrls,
    files: [],
    done: pendingUrls.length === 0,
  }));

  // 立即并行预取云端/本地存储图片，不再等待 Excalidraw 动态包下载挂载完成，消除图片串行瀑布。
  useEffect(() => {
    if (pendingUrls.length === 0) {
      setPrefetchedFiles({ pendingRef: pendingUrls, files: [], done: true });
      setInitialFilesHydrated(true);
      return;
    }
    let cancelled = false;
    setPrefetchedFiles({ pendingRef: pendingUrls, files: [], done: false });
    setInitialFilesHydrated(false);

    async function resolveFiles() {
      const resolved: Record<string, BinaryFileData> = {};
      await Promise.all(
        pendingUrls.map(async ({ fileId, url, meta }) => {
          try {
            const resp = await serverFetch(url);
            if (!resp.ok) {
              console.warn(
                `[canvas-editor] Failed to fetch file ${fileId}: ${resp.status}`,
              );
              return;
            }
            const blob = await resp.blob();
            // 原始二进制响应到达即推送给极速原生首帧壳零拷贝 createImageBitmap 解码，
            // 不等 Excalidraw 所需的 FileReader Base64 转换。
            if (!cancelled) {
              setPreviewBlobs((current) => {
                const next = new Map(current);
                next.set(fileId, blob);
                return next;
              });
            }
            const reader = new FileReader();
            const dataURL = await new Promise<string>((resolve, reject) => {
              reader.onload = () => resolve(reader.result as string);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
            // id/mimeType/dataURL 在 Excalidraw 类型里是品牌字符串，这里的数据源是服务端
            // 文件元数据、真实 blob 与 FileReader 产物，字符串本身就是该品牌想约束的东西，
            // 故在边界处断言。
            resolved[fileId] = {
              id: (typeof meta.id === "string"
                ? meta.id
                : fileId) as BinaryFileData["id"],
              mimeType: (typeof meta.mimeType === "string"
                ? meta.mimeType
                : blob.type) as BinaryFileData["mimeType"],
              created:
                typeof meta.created === "number" ? meta.created : Date.now(),
              dataURL: dataURL as BinaryFileData["dataURL"],
            };
          } catch (err) {
            console.warn(
              `[canvas-editor] Failed to resolve file ${fileId}:`,
              err,
            );
          }
        }),
      );
      if (!cancelled) {
        setPrefetchedFiles({
          pendingRef: pendingUrls,
          files: Object.values(resolved),
          done: true,
        });
      }
    }

    void resolveFiles();
    return () => {
      cancelled = true;
    };
  }, [pendingUrls]);

  // Excalidraw 实例与预取素材均就绪后立即批量注入一次。
  useEffect(() => {
    if (
      !excalidrawApi ||
      !prefetchedFiles.done ||
      prefetchedFiles.pendingRef !== pendingUrls
    ) {
      return;
    }
    if (prefetchedFiles.files.length > 0) {
      excalidrawApi.addFiles(prefetchedFiles.files);
      console.log(
        `[canvas-editor] Resolved ${prefetchedFiles.files.length} storage files`,
      );
    }
    setInitialFilesHydrated(true);
  }, [excalidrawApi, pendingUrls, prefetchedFiles]);

  const handledRemoteRevisionRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !remoteSnapshot ||
      !excalidrawApi ||
      !isHydrated ||
      !initialFilesHydrated
    )
      return;
    if (handledRemoteRevisionRef.current === remoteSnapshot.revision) return;

    let cancelled = false;
    const releaseRemote = canvasSaveSession.beginRemoteSnapshot();
    const finishRemote = () => {
      handledRemoteRevisionRef.current = remoteSnapshot.revision;
      onRemoteSnapshotHandled?.(remoteSnapshot.revision);
    };
    const preserveDraft = () =>
      canvasSaveSession.conflict(
        "画布已在其他位置更新，当前草稿已保留。请复制草稿后重新加载。",
        onSaveConflict,
      );
    const adopt = async () => {
      await canvasSaveSession.waitForIdle();
      if (cancelled) return;
      if (canvasSceneState.hasKnownRevision(remoteSnapshot.revision)) {
        finishRemote();
        return;
      }
      const localVersion = canvasSceneState.version;
      const localRevision = canvasSaveSession.revision;
      const content = remoteSnapshot.content;
      const reconcile = () =>
        canvasSceneState.reconcileRemote(
          {
            elements: excalidrawApi.getSceneElementsIncludingDeleted(),
            appState: canvasDocumentSettings(excalidrawApi.getAppState()),
          },
          content,
        );
      let reconciliation = reconcile();
      if (!reconciliation) {
        preserveDraft();
        finishRemote();
        return;
      }
      const resolved = await resolveCanvasSnapshotFiles(content.files);
      if (cancelled) return;
      if (
        canvasSaveSession.revision !== localRevision ||
        !canvasSaveSession.isIdle
      ) {
        preserveDraft();
        finishRemote();
        return;
      }
      if (canvasSceneState.version !== localVersion) {
        reconciliation = reconcile();
        if (!reconciliation) {
          preserveDraft();
          finishRemote();
          return;
        }
      }
      const files = { ...canvasSaveSession.knownFiles, ...content.files };
      if (
        !canvasSaveSession.acceptRemoteSnapshot({
          revision: remoteSnapshot.revision,
          fileReferences: {
            ...canvasSaveSession.fileReferences,
            ...initialCanvasFileReferences(files),
          },
          files,
        })
      ) {
        preserveDraft();
        finishRemote();
        return;
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      pendingSaveRef.current = null;
      initialFilesRef.current = files;
      onRevisionChanged?.(remoteSnapshot.revision);
      canvasSceneState.acceptRemote(
        reconciliation.remote,
        remoteSnapshot.revision,
        content,
      );
      const currentAppState = excalidrawApi.getAppState();
      const appState = {
        viewBackgroundColor:
          typeof reconciliation.merged.appState.viewBackgroundColor === "string"
            ? reconciliation.merged.appState.viewBackgroundColor
            : currentAppState.viewBackgroundColor,
        gridModeEnabled:
          typeof reconciliation.merged.appState.gridModeEnabled === "boolean"
            ? reconciliation.merged.appState.gridModeEnabled
            : currentAppState.gridModeEnabled,
      };
      if (resolved.length) excalidrawApi.addFiles(resolved);
      excalidrawApi.updateScene({
        elements: reconciliation.merged
          .elements as unknown as readonly ExcalidrawElement[],
        appState,
        captureUpdate: "NEVER",
      });
      finishRemote();
    };
    adopt()
      .catch(() => {
        if (cancelled) return;
        canvasSaveSession.conflict(
          "远端画布文件加载失败，当前草稿已保留。请复制草稿后重新加载。",
          onSaveConflict,
        );
        handledRemoteRevisionRef.current = remoteSnapshot.revision;
        onRemoteSnapshotHandled?.(remoteSnapshot.revision);
      })
      .finally(releaseRemote);
    return () => {
      cancelled = true;
      releaseRemote();
    };
  }, [
    canvasSaveSession,
    canvasSceneState,
    excalidrawApi,
    initialFilesHydrated,
    isHydrated,
    onRevisionChanged,
    onRemoteSnapshotHandled,
    onSaveConflict,
    remoteSnapshot,
  ]);

  const handleExcalidrawApi = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      setExcalidrawApi(api);
      onApiReady?.(api);
    },
    [onApiReady],
  );

  const queueSceneSave = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      // --- 1. Debounced save ---
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);

      // Mark that a save is pending. The full payload is built lazily inside
      // the timeout to avoid constructing the files map on every drag frame.
      pendingSaveRef.current = { elements: [], appState: {}, files: {} };
      writeDraft({
        elements: elements.map((element) => ({ ...element })),
        appState: canvasDocumentSettings(appState),
        files: excalidrawApi
          ? buildKnownFiles(excalidrawApi.getFiles())
          : { ...initialFilesRef.current },
      });

      saveTimerRef.current = setTimeout(() => {
        // Build the full payload only when the debounce fires
        const files = excalidrawApi
          ? buildKnownFiles(excalidrawApi.getFiles())
          : { ...initialFilesRef.current };
        const content = {
          elements: elements.filter((el) => !el.isDeleted),
          appState: canvasDocumentSettings(appState),
          files,
        };

        if (
          shouldRefuseEmptySave({
            incomingCount: content.elements.length,
            deletedCount: elements.filter((element) => element.isDeleted)
              .length,
          })
        ) {
          console.warn("[canvas-editor] 跳过空场景保存（空内容不写库）");
          pendingSaveRef.current = null;
          return;
        }
        pendingSaveRef.current = content;

        saveCanvasContent(content)
          .then(() => {
            if (pendingSaveRef.current === content) {
              pendingSaveRef.current = null;
            }
          })
          .catch((err) => console.error("[canvas-editor] save failed:", err));
      }, SAVE_DEBOUNCE_MS);
    },
    [buildKnownFiles, excalidrawApi, saveCanvasContent, writeDraft],
  );

  const queueThumbnail = useCallback(() => {
    // --- 2. Debounced thumbnail (runs much less frequently than save) ---
    if (thumbnailTimerRef.current) clearTimeout(thumbnailTimerRef.current);
    thumbnailTimerRef.current = setTimeout(async () => {
      if (!excalidrawApi) return;
      try {
        const { exportToBlob } = await import("@excalidraw/excalidraw");
        const sceneElements = excalidrawApi.getSceneElements();
        const sceneFiles = excalidrawApi.getFiles();
        if (!sceneElements.length) return;

        const blob = await exportToBlob({
          elements: sceneElements,
          appState: { exportBackground: true },
          files: sceneFiles,
          mimeType: "image/webp",
          quality: 0.8,
          maxWidthOrHeight: THUMBNAIL_MAX_SIZE,
        });

        console.log(
          "[canvas-editor] uploading thumbnail, blob size:",
          blob.size,
        );
        await uploadThumbnail(accessTokenRef.current, projectId, blob);
        console.log("[canvas-editor] thumbnail uploaded OK");
      } catch (err) {
        console.warn(
          "[canvas-editor] thumbnail generation/upload failed:",
          err,
        );
      }
    }, THUMBNAIL_DEBOUNCE_MS);
  }, [excalidrawApi, projectId]);

  const publishSelection = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      // --- 3. Selection change detection ---
      // Cheap string comparison avoids unnecessary downstream re-renders.
      const selectedIds = appState.selectedElementIds
        ? Object.keys(appState.selectedElementIds)
            .filter((id) => appState.selectedElementIds[id])
            .sort()
            .join(",")
        : "";

      const selectionKey = JSON.stringify([
        selectedIds,
        canvasSceneState.version,
      ]);
      if (selectionKey !== prevSelectedIdsRef.current) {
        prevSelectedIdsRef.current = selectionKey;
        if (onSelectionChangeRef.current) {
          if (!selectedIds) {
            onSelectionChangeRef.current([]);
          } else {
            const idSet = new Set(selectedIds.split(","));
            const selFiles: BinaryFiles = excalidrawApi?.getFiles() ?? {};
            const selected: CanvasSelectedElement[] = elements
              .filter((el) => idSet.has(el.id) && !el.isDeleted)
              .map((el) => {
                const base: CanvasSelectedElement = {
                  id: el.id,
                  type: el.type,
                  x: el.x ?? 0,
                  y: el.y ?? 0,
                  width: el.width ?? 0,
                  height: el.height ?? 0,
                };
                if (el.type === "text" && el.text) {
                  base.text = el.text;
                }
                if (el.type === "image" && el.fileId) {
                  base.fileId = el.fileId;
                  const file = selFiles[el.fileId];
                  if (file?.dataURL) {
                    base.dataUrl = file.dataURL;
                  }
                  // Prefer storage URL over base64 dataUrl for message attachments.
                  // Sources: 1) element customData (model-generated images)
                  //          2) initial canvas content files (server-resolved URLs)
                  const sUrl =
                    el.customData?.storageUrl ??
                    initialFilesRef.current[el.fileId]?.storageUrl;
                  if (typeof sUrl === "string" && sUrl) {
                    base.storageUrl = sUrl;
                  }
                }
                return base;
              });
            onSelectionChangeRef.current(selected);
          }
        }
      }
    },
    [canvasSceneState, excalidrawApi],
  );

  const handleChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      // 远端基线已先确认；onChange仍记录合并后保留的本地改动。
      if (!hydratedRef.current) return;
      const sceneChanged = canvasSceneState.observe({
        elements,
        appState: canvasDocumentSettings(appState),
      });
      if (sceneChanged) {
        queueSceneSave(elements, appState);
        queueThumbnail();
      }
      publishSelection(elements, appState);
    },
    [canvasSceneState, publishSelection, queueSceneSave, queueThumbnail],
  );

  const handlePreviewViewportChange = useCallback(
    (viewport: FastCanvasViewport, interacted: boolean) => {
      previewViewportRef.current = viewport;
      if (interacted) {
        previewInteractedRef.current = true;
      }
    },
    [],
  );

  // Excalidraw 挂载并注入初始素材后，同步用户在极速预览层做过的平移/缩放，
  // 并在下一渲染帧单帧撤下预览层，保证首帧到可编辑态切换零闪烁。
  useEffect(() => {
    if (!excalidrawApi || !initialFilesHydrated || excalidrawPainted) return;
    if (
      !previewHandedOffRef.current &&
      previewInteractedRef.current &&
      previewViewportRef.current
    ) {
      previewHandedOffRef.current = true;
      const vp = previewViewportRef.current;
      excalidrawApi.updateScene({
        appState: {
          scrollX: vp.scrollX,
          scrollY: vp.scrollY,
          zoom: { value: vp.zoom as AppState["zoom"]["value"] },
        },
        captureUpdate: "NEVER" as CaptureUpdateActionType,
      });
    }
    const frameId = requestAnimationFrame(() => {
      setExcalidrawPainted(true);
    });
    return () => cancelAnimationFrame(frameId);
  }, [excalidrawApi, excalidrawPainted, initialFilesHydrated]);

  // 先确认服务端快照的 hydrated 表示，再接纳本地稿，初始化空帧不能成为保存。
  useEffect(() => {
    if (!excalidrawApi || normalizedRef.current || !drafts.loaded) return;
    const timerHandle = setTimeout(() => {
      normalizedRef.current = true;
      const initialScene = {
        elements: excalidrawApi.getSceneElements(),
        appState: canvasDocumentSettings(excalidrawApi.getAppState()),
      };
      canvasSceneState.hydrate(initialScene);
      const recovered = recoverCanvasDrafts(initialContent, drafts.drafts);
      if (!recovered) setDraftConflict(true);
      const content = recovered ?? initialContent;
      // 任何一份冲突均不接纳之前的部分结果，所有原稿仍可单独导出。
      const restored = !!recovered && drafts.drafts.length > 0;
      const requiresFence =
        restored &&
        drafts.drafts.some(
          (draft) =>
            draft.submitted?.revision === canvasSaveSession.revision &&
            draft.submitted.sceneKey !== canvasSceneKey(draft.content),
        );
      if (restored) {
        drafts.restored(drafts.drafts);
        initialFilesRef.current = content.files;
        const inline = Object.values(content.files).filter(
          (file) =>
            typeof file.dataURL === "string" &&
            file.dataURL.startsWith("data:"),
        );
        if (inline.length)
          excalidrawApi.addFiles(inline as unknown as BinaryFileData[]);
      }
      const elements = (
        restored ? content.elements : initialScene.elements
      ).map((element) => ({ ...element }));
      const { changed } = normalizeCanvasElements(elements);
      hydratedRef.current = true;
      setIsHydrated(true);
      if (changed || restored) {
        const settings = restored
          ? canvasDocumentSettings(content.appState)
          : initialScene.appState;
        const currentAppState = excalidrawApi.getAppState();
        const appState = {
          viewBackgroundColor:
            typeof settings.viewBackgroundColor === "string"
              ? settings.viewBackgroundColor
              : currentAppState.viewBackgroundColor,
          gridModeEnabled:
            typeof settings.gridModeEnabled === "boolean"
              ? settings.gridModeEnabled
              : currentAppState.gridModeEnabled,
        };
        excalidrawApi.updateScene({
          elements: elements as unknown as readonly ExcalidrawElement[],
          appState,
          captureUpdate: "NONE" as CaptureUpdateActionType,
        });
        // updateScene 的 onChange 可延迟到下一帧；恢复完成即写本地日志。
        handleChange(
          elements as unknown as readonly ExcalidrawElement[],
          excalidrawApi.getAppState(),
        );
        if (requiresFence && !canvasSceneState.isDirty)
          queueSceneSave(
            elements as unknown as readonly ExcalidrawElement[],
            excalidrawApi.getAppState(),
          );
        else if (restored && !canvasSceneState.isDirty)
          // 当前远端快照已覆盖全部恢复意图，无需再写服务器；仅确认原稿 token。
          void drafts.confirmRestored(drafts.drafts);
      }
    }, 0);
    return () => clearTimeout(timerHandle);
  }, [
    canvasSceneState,
    canvasSaveSession,
    drafts.drafts,
    drafts.confirmRestored,
    drafts.loaded,
    drafts.restored,
    excalidrawApi,
    handleChange,
    initialContent,
    queueSceneSave,
  ]);

  // Register screenshot RPC handler so the server can request canvas captures
  useEffect(() => {
    if (!ws || !excalidrawApi) return;

    const cleanup = ws.registerRPC("canvas.screenshot", async (params) => {
      const {
        mode,
        region,
        max_dimension = 1024,
      } = params as {
        mode: string;
        region?: { x: number; y: number; width: number; height: number };
        max_dimension?: number;
      };

      const allElements = excalidrawApi
        .getSceneElements()
        .filter((e) => !e.isDeleted);
      const appState = excalidrawApi.getAppState();
      const files = excalidrawApi.getFiles();

      let elements = allElements;

      if (mode === "region" && region) {
        elements = allElements.filter((el) => {
          const ex = el.x;
          const ey = el.y;
          const ew = el.width;
          const eh = el.height;
          return !(
            ex + ew < region.x ||
            ex > region.x + region.width ||
            ey + eh < region.y ||
            ey > region.y + region.height
          );
        });
      } else if (mode === "viewport") {
        const zoom = appState.zoom?.value ?? 1;
        const sx = -appState.scrollX;
        const sy = -appState.scrollY;
        const vw = appState.width / zoom;
        const vh = appState.height / zoom;
        elements = allElements.filter((el) => {
          const ex = el.x;
          const ey = el.y;
          const ew = el.width;
          const eh = el.height;
          return !(
            ex + ew < sx ||
            ex > sx + vw ||
            ey + eh < sy ||
            ey > sy + vh
          );
        });
      }

      const { exportToBlob } = await import("@excalidraw/excalidraw");
      const blob = await exportToBlob({
        elements,
        appState: { ...appState, exportBackground: true },
        files,
        maxWidthOrHeight: max_dimension,
        mimeType: "image/png",
      });

      // Convert blob to base64 data URL directly (no upload needed --
      // the image is passed inline to the model for visual understanding)
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () =>
          reject(new Error("Failed to convert screenshot to data URL"));
        reader.readAsDataURL(blob);
      });

      const bmp = await createImageBitmap(blob);
      const width = bmp.width;
      const height = bmp.height;
      bmp.close();

      return { url: dataUrl, width, height };
    });

    return cleanup;
  }, [ws, excalidrawApi]);

  // Build a full save payload from current Excalidraw state.
  // Used by both beforeunload and unmount to flush pending changes.
  const buildSavePayload = useCallback(() => {
    if (!excalidrawApi) return null;
    // Never flush before hydration — Excalidraw may not have loaded elements yet
    if (!hydratedRef.current) return null;
    try {
      const sceneElements = excalidrawApi.getSceneElementsIncludingDeleted();
      const rawFiles = excalidrawApi.getFiles();
      const appState = excalidrawApi.getAppState();

      // 与防抖自动保存共用同一判定（canvas-save-guard），两条路径不再各写一份。
      const liveCount = sceneElements.filter((el) => !el.isDeleted).length;
      if (
        shouldRefuseEmptySave({
          incomingCount: liveCount,
          deletedCount: sceneElements.length - liveCount,
        })
      ) {
        console.warn("[canvas-editor] skipping save: 空场景不写库");
        return null;
      }
      const files = buildKnownFiles(rawFiles);
      return {
        elements: sceneElements.filter((el) => !el.isDeleted),
        appState: canvasDocumentSettings(appState),
        files,
      };
    } catch (err) {
      console.warn(
        "[canvas-editor] failed to build save payload on flush:",
        err,
      );
      return null;
    }
  }, [buildKnownFiles, excalidrawApi]);

  /**
   * 立即保存（Ctrl/Cmd+S 与右键菜单「保存画布」共用）。
   *
   * 自动保存是防抖的（1.5s），手动保存要的是「按下去就落库」：先取消挂起的防抖任务，
   * 再从 Excalidraw 当前状态取一份完整 payload 写库。没有显式删除的空场景不写，
   * 且**空场景不算失败**——提示语区分「已保存 / 画布为空无需保存 / 保存失败」。
   */
  const saveNow = useCallback(async (): Promise<SaveOutcome> => {
    if (!excalidrawApi || !hydratedRef.current) return "empty";
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const payload = buildSavePayloadRef.current();
    // 空场景无处可存（见 canvas-save-guard）——这是「没内容」，不是「失败」
    if (!payload) return "empty";
    pendingSaveRef.current = payload;
    try {
      await saveCanvasContent(payload);
      if (pendingSaveRef.current === payload) pendingSaveRef.current = null;
      return "saved";
    } catch (err) {
      console.error("[canvas-editor] 手动保存失败:", err);
      return "error";
    }
  }, [excalidrawApi, saveCanvasContent]);

  const saveNowRef = useRef(saveNow);
  saveNowRef.current = saveNow;

  const prepareAssetOperation = useCallback(async () => {
    const outcome = await saveNowRef.current();
    if (
      outcome === "error" ||
      !hydratedRef.current ||
      canvasSceneState.isDirty ||
      !canvasSaveSession.isIdle
    )
      return null;
    const currentRevision = canvasSaveSession.revision;
    if (!currentRevision) return null;
    onRevisionChanged?.(currentRevision);
    return currentRevision;
  }, [canvasSaveSession, canvasSceneState, onRevisionChanged]);

  useEffect(() => {
    onPrepareAssetOperation?.(prepareAssetOperation);
    return () => onPrepareAssetOperation?.(async () => null);
  }, [onPrepareAssetOperation, prepareAssetOperation]);

  /** 保存反馈：右下角短暂显示「已保存 / 画布为空无需保存 / 保存失败」。 */
  const [saveHint, setSaveHint] = useState<SaveOutcome | null>(null);

  /**
   * Ctrl/Cmd+S → 立即保存到服务端。
   *
   * **必须在捕获阶段截住并 stopImmediatePropagation**：Excalidraw 自己把原生 Ctrl+S 绑给了
   * `saveToActiveFile`（导出到文件），只在冒泡阶段 preventDefault 挡不住它——用户实测按
   * Ctrl+S 弹出的是「保存 .excalidraw 文件」对话框（文件名 `无标题-<时间戳>.excalidraw`），
   * 我们的服务端保存虽然也跑了，但用户看到的是那个对话框。捕获阶段在 window 上先拿到事件并
   * 阻断传播，Excalidraw 的处理器就再也收不到。
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void saveNowRef.current().then((outcome) => setSaveHint(outcome));
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  // 保存提示 2 秒后自动消失
  useEffect(() => {
    if (!saveHint) return;
    const t = window.setTimeout(() => setSaveHint(null), 2000);
    return () => window.clearTimeout(t);
  }, [saveHint]);

  /**
   * 右键菜单补一项「保存画布 Ctrl+S」。
   *
   * Excalidraw 0.18 的画布右键菜单没有保存（它天然没有「存到服务端」的概念），也没有
   * 自定义菜单项的口子（无 renderCustomContextMenu），故用 MutationObserver 在菜单挂载
   * 时把这一项追加进去——与本项目既有的「用 CSS 覆写菜单文案」是同一类做法：只补一项、
   * 点击后自己收起菜单；上游改版导致注入失败时，最坏情况只是这一项不出现。
   */
  useEffect(() => {
    const inject = () => {
      const menu = document.querySelector<HTMLElement>(".context-menu");
      if (!menu || menu.querySelector("[data-kfw-save]")) return;
      const item = document.createElement("li");
      item.className = "context-menu-item";
      item.setAttribute("data-kfw-save", "");
      item.setAttribute("data-testid", "kfwSave");
      item.innerHTML =
        '<div class="context-menu-item__label">保存画布</div>' +
        '<span class="context-menu-item__shortcut">Ctrl+S</span>';
      item.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void saveNowRef.current().then((outcome) => setSaveHint(outcome));
        // 自己收起菜单：向画布派发一次 pointerdown（走 Excalidraw 的「点击外部关闭」）
        document.querySelector("canvas")?.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      menu.appendChild(item);
    };
    const observer = new MutationObserver(inject);
    observer.observe(document.body, { childList: true, subtree: true });
    inject();
    return () => observer.disconnect();
  }, []);

  // Keep buildSavePayload accessible without stale closures
  const buildSavePayloadRef = useRef(buildSavePayload);
  buildSavePayloadRef.current = buildSavePayload;

  // Flush pending save on page close (beforeunload) and component unmount
  useEffect(() => {
    const flushBeforeUnload = () => {
      if (!pendingSaveRef.current) return;

      // Build the real payload since pendingSaveRef may hold a placeholder
      const payload = buildSavePayloadRef.current();
      if (!payload) return;

      // Use fetch with keepalive to ensure the request survives page teardown.
      // keepalive requests are limited to 64 KiB total in-flight per page; for
      // canvases with very large embedded files this may exceed the limit, but
      // it's the best-effort approach -- sendBeacon has the same constraint.
      try {
        if (canvasSaveSession.saveKeepalive(payload, sendCanvasKeepalive))
          pendingSaveRef.current = null;
      } catch {
        // Best-effort -- nothing we can do if it fails during page teardown
      }
    };

    window.addEventListener("beforeunload", flushBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", flushBeforeUnload);

      // Cancel pending debounce timers
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (thumbnailTimerRef.current) clearTimeout(thumbnailTimerRef.current);

      // Flush pending save on component unmount (e.g. SPA navigation)
      if (pendingSaveRef.current) {
        const payload = buildSavePayloadRef.current();
        if (payload) {
          saveCanvasContent(payload).catch(console.error);
        }
        pendingSaveRef.current = null;
      }
    };
  }, [canvasSaveSession, saveCanvasContent, sendCanvasKeepalive]);

  // Render custom embeddable content for video elements on canvas.
  // Excalidraw calls this for every embeddable element; we intercept video URLs
  // and render an inline player, falling back to default for everything else.
  const renderEmbeddable: NonNullable<ExcalidrawProps["renderEmbeddable"]> =
    useCallback((element, _appState) => {
      const link = element.link;
      if (
        typeof link === "string" &&
        (element.customData?.isVideo === true || isVideoUrl(link))
      ) {
        return (
          <VideoCanvasElement
            src={link}
            width={element.width ?? 640}
            height={element.height ?? 360}
          />
        );
      }
      // Return null to let Excalidraw handle non-video embeddables with default behavior
      return null;
    }, []);

  // Allow any URL as a valid embeddable so our video links are accepted
  const validateEmbeddable = useCallback(() => true, []);

  const exportDraft = async (content: CanvasContent, name: string) => {
    try {
      await triggerDownload(
        `${name}.excalidraw`,
        new Blob(
          [
            JSON.stringify({
              type: "excalidraw",
              version: 2,
              source: "KenFutWork",
              ...content,
            }),
          ],
          { type: "application/json" },
        ),
      );
    } catch {
      setSaveHint("error");
    }
  };

  return (
    <ErrorBoundary
      onError={(err) => console.error("[canvas-editor] render crashed:", err)}
    >
      <div className="h-full w-full relative" aria-busy={!isHydrated}>
        {saveConflict?.session === canvasSaveSession && (
          <div
            role="alert"
            className="absolute left-1/2 top-4 z-40 max-w-[min(90vw,48rem)] -translate-x-1/2 rounded-md border border-destructive/40 bg-card px-3 py-2 text-xs text-destructive shadow-card"
          >
            {saveConflict.message}
            <button
              type="button"
              className="ml-3 underline"
              onClick={() => {
                const content = buildSavePayloadRef.current();
                if (content) void exportDraft(content, "画布草稿");
              }}
            >
              导出草稿
            </button>
          </div>
        )}
        {draftConflict && (
          <div
            role="alert"
            className="absolute bottom-16 left-4 z-40 rounded-md border border-destructive/40 bg-card px-3 py-2 text-xs"
          >
            本地草稿存在冲突
            {drafts.drafts.map((draft, index) => (
              <button
                key={draft.token}
                type="button"
                className="ml-3 underline"
                onClick={() =>
                  void exportDraft(draft.content, `画布草稿-${index + 1}`)
                }
              >
                导出草稿 {index + 1}
              </button>
            ))}
          </div>
        )}
        {drafts.error && (
          <div
            role="status"
            className="absolute bottom-4 left-4 z-40 rounded-md border border-border bg-card px-3 py-2 text-xs"
          >
            {drafts.error}
          </div>
        )}
        {/* 提示放顶部居中（用户要求）：底部居中会被绘图工具条压住，角落又容易被忽略 */}
        {saveHint && saveConflict?.session !== canvasSaveSession && (
          <div
            role="status"
            className="pointer-events-none absolute left-1/2 top-4 z-40 -translate-x-1/2 rounded-md border border-border bg-card px-3 py-1 text-xs text-foreground shadow-card"
          >
            {saveHint === "saved"
              ? "已保存"
              : saveHint === "empty"
                ? "画布为空，无需保存"
                : "保存失败，请重试"}
          </div>
        )}
        {!excalidrawPainted && (
          <FastCanvasPreview
            initialContent={initialContent}
            theme={resolvedTheme === "dark" ? "dark" : "light"}
            preloadedBlobs={previewBlobs}
            onViewportChange={handlePreviewViewportChange}
          />
        )}
        <Excalidraw
          // 原生 UI 语言：不指定则默认英文（右键菜单 / 缩放 / 帮助 等全英文）
          langCode="zh-CN"
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          viewModeEnabled={!isHydrated}
          initialData={{
            // 服务端契约把画布内容存成不透明 JSON（Record<string, unknown>），
            // 进画布时才按 Excalidraw 场景类型收窄；形状由写端（本组件）保证。
            elements: initialContent.elements as unknown as NonNullable<
              ExcalidrawInitialDataState["elements"]
            >,
            appState: initialContent.appState as unknown as NonNullable<
              ExcalidrawInitialDataState["appState"]
            >,
            files: inlineFiles as unknown as NonNullable<
              ExcalidrawInitialDataState["files"]
            >,
          }}
          onChange={handleChange}
          excalidrawAPI={handleExcalidrawApi}
          renderCustomStats={(elements, appState) => (
            <CanvasStatsPanel
              elements={elements}
              appState={appState}
              excalidrawApi={excalidrawApi}
            />
          )}
          renderEmbeddable={renderEmbeddable}
          validateEmbeddable={validateEmbeddable}
        >
          {/* 画布内覆盖层：放在 Excalidraw 内部，使其右键菜单/弹层自然盖在它之上
              （此前是外部 z-20 兄弟节点，会压住菜单——用户反馈「像菜单透明」） */}
          {overlay}
        </Excalidraw>
      </div>
    </ErrorBoundary>
  );
}
