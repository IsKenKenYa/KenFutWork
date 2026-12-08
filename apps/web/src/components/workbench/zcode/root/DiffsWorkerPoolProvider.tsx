import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  WorkerPoolContext,
  useWorkerPool,
  type WorkerInitializationRenderOptions,
} from "@pierre/diffs/react";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import { createDiffsWorkerHighlighterOptions } from "@zui/lib/diffsHighlighterEngine.js";
import { logger } from "@zui/logger.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@zui/store/index.js";
import { useZCodeStore } from "@zui/store/StoreProvider.js";

// 局部启动调度参数（非治理项）：延迟到首屏交互完成后的空闲窗口再初始化语法高亮 Worker，避免冷启动抢占主线程与连接槽。
const IDLE_INIT_TIMEOUT_MS = 1_500;
const FALLBACK_INIT_DELAY_MS = 800;

let activePoolConsumers = 0;

function createDiffsWorker(): Worker {
  return new Worker(new URL("../workers/diffs.worker.ts", import.meta.url), {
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

  const poolSize = useMemo(() => resolveWorkerPoolSize(), []);
  const canUseWorkerPool = typeof window !== "undefined" && typeof Worker !== "undefined";
  const [poolManager, setPoolManager] = useState<WorkerPoolManager | undefined>(undefined);

  useEffect(() => {
    if (!canUseWorkerPool) {
      return;
    }

    let cancelled = false;
    let acquired = false;
    let terminateSingleton: (() => void) | null = null;
    const initPool = () => {
      if (cancelled) return;
      void import("@pierre/diffs/worker")
        .then((mod) => {
          if (cancelled) return;
          const manager = mod.getOrCreateWorkerPoolSingleton({
            poolOptions: {
              workerFactory: createDiffsWorker,
              poolSize,
            },
            highlighterOptions,
          });
          terminateSingleton = mod.terminateWorkerPoolSingleton;
          activePoolConsumers += 1;
          acquired = true;
          setPoolManager(manager);
        })
        .catch((error: unknown) => {
          logger.warn("[DiffsWorkerPoolProvider] 延迟初始化高亮 Worker 失败", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    };

    const win = window as Window & {
      requestIdleCallback?: (
        callback: IdleRequestCallback,
        options?: IdleRequestOptions,
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    let idleHandle: number | undefined;
    let timerHandle: ReturnType<typeof setTimeout> | undefined;
    if (typeof win.requestIdleCallback === "function") {
      idleHandle = win.requestIdleCallback(initPool, {
        timeout: IDLE_INIT_TIMEOUT_MS,
      });
    } else {
      timerHandle = setTimeout(initPool, FALLBACK_INIT_DELAY_MS);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== undefined && typeof win.cancelIdleCallback === "function") {
        win.cancelIdleCallback(idleHandle);
      }
      if (timerHandle !== undefined) {
        clearTimeout(timerHandle);
      }
      if (acquired) {
        activePoolConsumers = Math.max(0, activePoolConsumers - 1);
        if (activePoolConsumers === 0) {
          terminateSingleton?.();
        }
      }
    };
  }, [canUseWorkerPool, poolSize]);

  return (
    <WorkerPoolContext.Provider value={poolManager}>
      <WorkerRenderOptionsSync highlighterOptions={highlighterOptions} />
      {children}
    </WorkerPoolContext.Provider>
  );
}
