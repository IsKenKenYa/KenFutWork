import { createContext, type ReactNode, useContext, useEffect, useMemo } from "react";
import {
  WorkerPoolContextProvider,
  useWorkerPool,
  type WorkerInitializationRenderOptions,
} from "@pierre/diffs/react";
import { createDiffsWorkerHighlighterOptions } from "@zui/lib/diffsHighlighterEngine.js";
import { logger } from "@zui/logger.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@zui/store/index.js";
import { useZCodeStore } from "@zui/store/StoreProvider.js";

const HighlighterOptionsContext = createContext<WorkerInitializationRenderOptions | null>(null);

function createDiffsWorker(): Worker {
  // 直接用包提供的 Worker 入口，Turbopack 会移除只包含副作用导入的中间模块。
  return new Worker(new URL("@pierre/diffs/worker/worker.js", import.meta.url), {
    type: "module",
    name: "zcode-diffs-worker",
  });
}

function resolveWorkerPoolSize(): number {
  if (typeof navigator === "undefined") {
    return 1;
  }

  const hardwareConcurrency = navigator.hardwareConcurrency;
  if (!Number.isFinite(hardwareConcurrency) || hardwareConcurrency <= 0) {
    return 1;
  }

  // 常态差异对比最多并发 1-2 个面板，封顶 2 个 Worker 可减少一半 WASM 解析与常驻内存开销。
  return Math.max(1, Math.min(2, Math.floor(hardwareConcurrency / 2)));
}

function WorkerRenderOptionsSync({
  highlighterOptions,
}: {
  highlighterOptions: WorkerInitializationRenderOptions;
}) {
  const workerPool = useWorkerPool();

  useEffect(() => {
    if (!workerPool) {
      return;
    }

    void workerPool
      .setRenderOptions({
        theme: highlighterOptions.theme,
        lineDiffType: highlighterOptions.lineDiffType,
        maxLineDiffLength: highlighterOptions.maxLineDiffLength,
        tokenizeMaxLineLength: highlighterOptions.tokenizeMaxLineLength,
        useTokenTransformer: highlighterOptions.useTokenTransformer,
      })
      .catch((error: unknown) => {
        logger.warn("[DiffsWorkerPoolProvider] 同步渲染参数失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, [highlighterOptions, workerPool]);

  return null;
}

export function DiffsWorkerPoolProvider({ children }: { children: ReactNode }) {
  const codePreviewSettings = useZCodeStore(
    (state) => state.codePreviewSettings ?? DEFAULT_CODE_PREVIEW_SETTINGS,
  );

  const highlighterOptions = useMemo<WorkerInitializationRenderOptions>(
    () =>
      createDiffsWorkerHighlighterOptions({
        lightTheme: codePreviewSettings.lightTheme,
        darkTheme: codePreviewSettings.darkTheme,
      }),
    [codePreviewSettings.darkTheme, codePreviewSettings.lightTheme],
  );

  return (
    <HighlighterOptionsContext.Provider value={highlighterOptions}>
      {children}
    </HighlighterOptionsContext.Provider>
  );
}

// 只在代码或差异视图中使用，最后一个视图关闭后由 @pierre/diffs 释放共享 Worker。
export function DiffsWorkerPool({ children }: { children: ReactNode }) {
  const highlighterOptions = useContext(HighlighterOptionsContext);
  if (!highlighterOptions || typeof Worker === "undefined") {
    return <>{children}</>;
  }

  return (
    <WorkerPoolContextProvider
      poolOptions={{ workerFactory: createDiffsWorker, poolSize: resolveWorkerPoolSize() }}
      highlighterOptions={highlighterOptions}
    >
      <WorkerRenderOptionsSync highlighterOptions={highlighterOptions} />
      {children}
    </WorkerPoolContextProvider>
  );
}
