"use client";

import type { CanvasStoreApi, NodeOutputItem } from "@kenfut/canvas";
import type { CanvasNodeAssetSummary } from "@kenfutwork/shared";
import { memo, useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { triggerDownload } from "@/lib/download";
import {
  ApiApplicationError,
  inspectProjectFile,
  listCanvasNodeAssets,
  moveCanvasAsset,
  relinkProjectFile,
} from "@/lib/server-api";

export type CanvasFilesPanelProps = {
  canvasId: string;
  prepareCanvasAssetOperation: () => Promise<string | null>;
  store: CanvasStoreApi | null;
  selectedNodeIds?: readonly string[];
  active: boolean;
  accessToken: string | null;
  onCanvasSync: () => Promise<void>;
  onRestoreAssets: () => Promise<void>;
};

const DownloadIcon = ({ className }: { className?: string }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="currentColor"
    fillOpacity={0.9}
    className={className}
  >
    <path d="M3 17.25v-2.5a.75.75 0 0 1 1.5 0v2.5a2.25 2.25 0 0 0 2.25 2.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-2.5a.75.75 0 0 1 1.5 0v2.5A3.75 3.75 0 0 1 17.25 21H6.75A3.75 3.75 0 0 1 3 17.25m8.25-13.5a.75.75 0 0 1 1.5 0v9.44l2.22-2.22a.75.75 0 1 1 1.06 1.06l-3.5 3.5a.75.75 0 0 1-1.06 0l-3.5-3.5a.75.75 0 1 1 1.06-1.06l2.22 2.22z" />
  </svg>
);

type MediaFileEntry = {
  id: string;
  name: string;
  url: string;
  kind: "image" | "video" | "audio";
};

type RegisteredAsset = {
  assetId: string;
  path: string;
  version: string;
  status: "checking" | "available" | "missing" | "moved" | "error";
  assetError?: string;
  serverPath?: string;
  error?: string;
};

function readOutputAssetMeta(item: NodeOutputItem): {
  assetId: string;
  relativePath: string;
  version: string;
  assetError?: string;
} | null {
  const meta = item.metadata;
  if (!meta) return null;
  const assetId = typeof meta.assetId === "string" ? meta.assetId : "";
  const relativePath =
    typeof meta.relativePath === "string" ? meta.relativePath : "";
  const version = typeof meta.version === "string" ? meta.version : "";
  if (!assetId || !relativePath || !version) return null;
  const assetError =
    typeof meta.assetError === "string" ? meta.assetError : undefined;
  return {
    assetId,
    relativePath,
    version,
    ...(assetError ? { assetError } : {}),
  };
}

const FileRow = memo(function FileRow({
  file,
  onDownload,
}: {
  file: MediaFileEntry;
  onDownload: (file: MediaFileEntry) => void;
}) {
  const handleDownload = useCallback(
    () => onDownload(file),
    [onDownload, file],
  );

  return (
    <div
      className="group flex items-center gap-3 rounded-lg px-2 py-1 transition-colors hover:bg-muted"
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 56px" }}
    >
      <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg shadow-subtle">
        {file.url && file.kind === "image" ? (
          // biome-ignore lint/performance/noImgElement: 运行时 URL（data:/blob:/签名），尺寸未知，静态导出下 next/image 不能用
          <img
            alt={file.name}
            className="h-full w-full object-cover"
            draggable={false}
            src={file.url}
            loading="lazy"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-muted text-xs text-muted-foreground">
            {file.kind.toUpperCase()}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 overflow-hidden text-sm leading-[22px] text-foreground">
        <div className="overflow-hidden text-ellipsis whitespace-nowrap">
          {file.name}
        </div>
      </div>
      <Button
        bare
        type="button"
        onClick={handleDownload}
        className="flex h-4 w-4 shrink-0 items-center justify-center text-foreground transition-colors hover:text-muted-foreground"
        title="下载"
        aria-label={`下载 ${file.name}`}
      >
        <DownloadIcon className="h-4 w-4" />
      </Button>
    </div>
  );
});

export function CanvasFilesPanel({
  canvasId,
  prepareCanvasAssetOperation,
  store,
  selectedNodeIds,
  active,
  accessToken,
  onCanvasSync,
  onRestoreAssets,
}: CanvasFilesPanelProps) {
  const { error: toastError } = useToast();
  const [mediaFiles, setMediaFiles] = useState<MediaFileEntry[]>([]);
  const [nodeAssets, setNodeAssets] = useState<CanvasNodeAssetSummary[]>([]);
  const [assets, setAssets] = useState<RegisteredAsset[]>([]);
  const [targetPaths, setTargetPaths] = useState<Record<string, string>>({});
  const [busyAsset, setBusyAsset] = useState<string | null>(null);
  const [restoringAssets, setRestoringAssets] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const selectedNodeId = selectedNodeIds?.[0] ?? null;

  const refreshFiles = useCallback(() => {
    if (!store) return;
    const nodes = store.getState().document.nodes;
    const media: MediaFileEntry[] = [];
    const registered: RegisteredAsset[] = [];
    const seenAssets = new Set<string>();
    const seenMedia = new Set<string>();
    let idx = 0;

    for (const node of nodes) {
      if (node.hidden) continue;
      const outputs = node.data.outputs ?? {};
      for (const [key, item] of Object.entries(outputs)) {
        const meta = readOutputAssetMeta(item);
        if (meta && !seenAssets.has(meta.assetId)) {
          seenAssets.add(meta.assetId);
          registered.push({
            assetId: meta.assetId,
            path: meta.relativePath,
            version: meta.version,
            status: "checking",
            ...(meta.assetError ? { assetError: meta.assetError } : {}),
          });
        }
        if (
          item.url &&
          (item.kind === "image" ||
            item.kind === "video" ||
            item.kind === "audio") &&
          !seenMedia.has(`${node.id}:${key}`)
        ) {
          seenMedia.add(`${node.id}:${key}`);
          idx += 1;
          const label =
            item.label ??
            (typeof node.data.label === "string" && node.data.label
              ? node.data.label
              : `素材 ${idx}`);
          media.push({
            id: `${node.id}:${key}`,
            name: label,
            url: item.url,
            kind: item.kind,
          });
        }
      }
    }

    setMediaFiles(media.reverse());
    setAssets(registered);
  }, [store]);

  const assetRefs = assets.map(({ assetId, path, version, assetError }) => ({
    assetId,
    path,
    version,
    ...(assetError ? { assetError } : {}),
  }));
  const assetRefsKey = JSON.stringify(assetRefs);

  useEffect(() => {
    const refs = JSON.parse(assetRefsKey) as typeof assetRefs;
    if (!active || refs.length === 0) return;
    let cancelled = false;
    Promise.all(
      refs.map(async (asset) => {
        try {
          const location = await inspectProjectFile(accessToken, asset.assetId);
          const changed =
            location.relativePath !== asset.path ||
            location.version !== asset.version;
          return {
            ...asset,
            status:
              changed || asset.assetError
                ? ("moved" as const)
                : ("available" as const),
            ...(changed ? { serverPath: location.relativePath } : {}),
          };
        } catch (error) {
          if (
            error instanceof ApiApplicationError &&
            ["file_missing", "not_found"].includes(error.code)
          ) {
            return { ...asset, status: "missing" as const };
          }
          return {
            ...asset,
            status: "error" as const,
            error: error instanceof Error ? error.message : "素材状态查询失败",
          };
        }
      }),
    ).then((results) => {
      if (!cancelled) setAssets(results);
    });
    return () => {
      cancelled = true;
    };
  }, [accessToken, active, assetRefsKey]);

  useEffect(() => {
    if (!active || !selectedNodeId) {
      setNodeAssets([]);
      return;
    }
    let cancelled = false;
    void listCanvasNodeAssets(accessToken, canvasId, selectedNodeId)
      .then((res) => {
        if (!cancelled) setNodeAssets(res.assets);
      })
      .catch(() => {
        if (!cancelled) setNodeAssets([]);
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, active, canvasId, selectedNodeId]);

  useEffect(() => {
    if (!active || !store) return;
    refreshFiles();
    const timer = { current: null as ReturnType<typeof setTimeout> | null };
    const unsubscribe = store.subscribe((state, prevState) => {
      if (state.document === prevState.document) return;
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        refreshFiles();
      }, 200);
    });
    return () => {
      if (timer.current) clearTimeout(timer.current);
      unsubscribe();
    };
  }, [active, refreshFiles, store]);

  const handleDownload = useCallback(async (file: MediaFileEntry) => {
    if (!file.url) return;
    const blob = await (await fetch(file.url)).blob();
    const ext =
      file.kind === "video" ? "mp4" : file.kind === "audio" ? "mp3" : "png";
    await triggerDownload(`${file.name}.${ext}`, blob);
  }, []);

  const handleRestoreAssets = useCallback(async () => {
    setRestoringAssets(true);
    setRestoreError(null);
    try {
      await onRestoreAssets();
    } catch (error) {
      setRestoreError(
        error instanceof Error ? error.message : "素材索引恢复失败",
      );
    } finally {
      setRestoringAssets(false);
    }
  }, [onRestoreAssets]);

  const mutateAsset = useCallback(
    async (asset: RegisteredAsset, relink: boolean) => {
      const relativePath = targetPaths[asset.assetId]?.trim();
      if (!relativePath) return;
      setBusyAsset(asset.assetId);
      try {
        const request = {
          relativePath,
          expectedRelativePath: asset.path,
          expectedVersion: asset.version,
        };
        if (relink) {
          await relinkProjectFile(accessToken, asset.assetId, {
            ...request,
            fileVersion: asset.version,
          });
        } else {
          const expectedRevision = await prepareCanvasAssetOperation();
          if (!expectedRevision) {
            throw new Error("画布保存失败未移动");
          }
          await moveCanvasAsset(accessToken, canvasId, asset.assetId, {
            ...request,
            expectedRevision,
          });
        }
        await onCanvasSync();
      } catch (err) {
        toastError(err instanceof Error ? err.message : "素材操作失败");
      } finally {
        setBusyAsset(null);
      }
    },
    [
      accessToken,
      canvasId,
      onCanvasSync,
      prepareCanvasAssetOperation,
      targetPaths,
      toastError,
    ],
  );

  if (!active) return null;

  return (
    <div
      role="none"
      className="flex-1 overflow-y-auto px-2 pb-4"
      style={{ contain: "layout style" }}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {assets.length > 0 && (
        <div className="mb-3 flex flex-col gap-2 border-b border-border px-2 pb-3">
          <div className="text-xs font-medium text-muted-foreground">
            已登记素材
          </div>
          {assets.some(
            (asset) => asset.status === "moved" || asset.assetError,
          ) ? (
            <div className="rounded-md border border-border p-2 text-xs">
              <span>素材索引需恢复</span>
              <Button
                bare
                type="button"
                disabled={restoringAssets}
                onClick={() => void handleRestoreAssets()}
                className="ml-2 rounded border border-border px-2 py-1"
              >
                恢复素材索引
              </Button>
              {restoreError ? (
                <div role="alert" className="mt-1 text-destructive">
                  {restoreError}
                </div>
              ) : null}
            </div>
          ) : null}
          {assets.map((asset) => (
            <div
              key={asset.assetId}
              className="flex flex-col gap-1 rounded-md bg-muted/40 p-2 text-xs"
            >
              <div className="truncate" title={asset.path}>
                {asset.path}
                {asset.serverPath ? ` → ${asset.serverPath}` : ""}
                {asset.assetError ? ` · ${asset.assetError}` : ""}
                {asset.status === "missing"
                  ? " · 文件缺失"
                  : asset.status === "checking"
                    ? " · 检查中"
                    : ""}
              </div>
              {asset.error && (
                <div role="alert" className="text-destructive">
                  {asset.error}
                </div>
              )}
              <input
                aria-label={`素材目标路径 ${asset.assetId}`}
                className="h-7 rounded border border-border bg-background px-2"
                value={targetPaths[asset.assetId] ?? ""}
                placeholder="目标相对路径"
                onChange={(event) =>
                  setTargetPaths((paths) => ({
                    ...paths,
                    [asset.assetId]: event.target.value,
                  }))
                }
              />
              <div className="flex gap-2">
                <Button
                  bare
                  type="button"
                  disabled={!!busyAsset || asset.status !== "available"}
                  onClick={() => void mutateAsset(asset, false)}
                >
                  移动
                </Button>
                <Button
                  bare
                  type="button"
                  disabled={!!busyAsset || asset.status !== "missing"}
                  onClick={() => void mutateAsset(asset, true)}
                >
                  重新关联
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {nodeAssets.length > 0 && (
        <div className="mb-3 flex flex-col gap-1 border-b border-border px-2 pb-3">
          <div className="text-xs font-medium text-muted-foreground">
            节点资产记录
          </div>
          {nodeAssets.map((asset) => (
            <div
              key={asset.assetName}
              className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2 py-1 text-xs"
            >
              <span className="truncate">{asset.assetName}</span>
              <a
                href={asset.url}
                download={asset.assetName}
                className="shrink-0 text-primary hover:underline"
              >
                下载
              </a>
            </div>
          ))}
        </div>
      )}
      {mediaFiles.length === 0 ? (
        <p className="px-2 py-8 text-center text-sm text-muted-foreground">
          暂无生成文件
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {mediaFiles.map((file) => (
            <FileRow key={file.id} file={file} onDownload={handleDownload} />
          ))}
          <p className="py-2 text-center text-sm text-muted-foreground">
            到底了
          </p>
        </div>
      )}
    </div>
  );
}
