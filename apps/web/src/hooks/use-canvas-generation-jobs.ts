"use client";

import type { CanvasStoreApi, NodeOutputItem } from "@kenfut/canvas";
import type {
  BackgroundJob,
  GenerationOutput,
  WsJobStatus,
} from "@kenfutwork/shared";
import { useEffect, useRef } from "react";
import { cancelBackgroundJob, fetchJob } from "../lib/server-api";

const TERMINAL_JOB_STATUSES = new Set([
  "succeeded",
  "failed",
  "dead_letter",
  "canceled",
]);

function normalizeOutputs(job: BackgroundJob): GenerationOutput[] {
  if (!job.result) return [];
  const list: GenerationOutput[] = [];
  if (Array.isArray(job.result.outputs)) {
    for (const item of job.result.outputs) {
      if (item && typeof item.signed_url === "string") {
        list.push(item);
      }
    }
  }
  if (
    list.length === 0 &&
    typeof job.result.signed_url === "string" &&
    typeof job.result.asset_id === "string"
  ) {
    list.push({
      asset_id: job.result.asset_id,
      object_path:
        typeof job.result.object_path === "string"
          ? job.result.object_path
          : job.result.asset_id,
      signed_url: job.result.signed_url,
      mime_type:
        typeof job.result.mime_type === "string"
          ? job.result.mime_type
          : job.job_type === "video_generation"
            ? "video/mp4"
            : "image/png",
    });
  }
  return list;
}

/** 将服务端后台任务结果映射为节点标准输出映射表。 */
export function mapBackgroundJobToNodeOutputs(
  jobs: BackgroundJob[],
  defaultModality?: "image" | "video",
): Record<string, NodeOutputItem> {
  const result: Record<string, NodeOutputItem> = {};
  let index = 0;
  for (const job of jobs) {
    const kind =
      job.job_type === "video_generation" || defaultModality === "video"
        ? "video"
        : "image";
    const items = normalizeOutputs(job);
    for (const item of items) {
      const baseKey = kind === "video" ? "video" : "image";
      const key = index === 0 ? baseKey : `${baseKey}_${index}`;
      result[key] = {
        id: item.asset_id,
        kind,
        url: item.signed_url,
        mimeType: item.mime_type,
        assetId: item.asset_id,
        metadata: {
          storageRef: item.object_path,
          ...(item.width !== undefined ? { width: item.width } : {}),
          ...(item.height !== undefined ? { height: item.height } : {}),
          ...(item.duration_seconds !== undefined
            ? { durationSeconds: item.duration_seconds }
            : {}),
        },
        createdAt: job.completed_at ?? job.updated_at,
      };
      index += 1;
    }
  }
  return result;
}

/** 跟踪画布中处于运行/排队状态的节点后台任务（含刷新恢复）。 */
export function useCanvasGenerationJobs(options: {
  store: CanvasStoreApi | null;
  canvasId: string;
  projectId: string;
  accessToken: string | null;
  activeAwaitedJobIds?: ReadonlySet<string> | undefined;
  onJobStatus?: ((cb: (status: WsJobStatus) => void) => () => void) | undefined;
  refresh: () => Promise<void>;
}) {
  const current = useRef(options);
  current.current = options;
  const { store, canvasId, projectId, onJobStatus } = options;

  useEffect(() => {
    if (!store) return;
    const completed = new Set<string>();
    const canceled = new Set<string>();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let scanning = false;

    async function reconcileJob(nodeId: string, jobId: string) {
      if (controller.signal.aborted) return;
      if (current.current.activeAwaitedJobIds?.has(jobId)) return;
      if (completed.has(jobId)) return;

      const node = store
        ?.getState()
        .document.nodes.find((entry) => entry.id === nodeId);
      if (!node || node.data.activeJobId !== jobId) return;

      try {
        const { job } = await fetchJob(current.current.accessToken, jobId);
        if (controller.signal.aborted) return;

        if (
          (job.canvas_id && job.canvas_id !== canvasId) ||
          (job.project_id && job.project_id !== projectId)
        ) {
          completed.add(jobId);
          store?.getState().dispatch({
            type: "updateNode",
            nodeId,
            patch: { status: "failed", error: "任务归属与当前画布不一致" },
          });
          return;
        }

        if (
          node.data.cancelRequested === true &&
          !TERMINAL_JOB_STATUSES.has(job.status) &&
          !canceled.has(jobId)
        ) {
          try {
            await cancelBackgroundJob(current.current.accessToken, jobId);
            canceled.add(jobId);
          } catch {
            // 取消请求失败时保持轮询
          }
          return;
        }

        if (!TERMINAL_JOB_STATUSES.has(job.status)) {
          if (job.status === "running" && node.data.status !== "running") {
            store?.getState().dispatch({
              type: "updateNode",
              nodeId,
              patch: { status: "running" },
            });
          }
          return;
        }

        completed.add(jobId);
        if (job.status === "succeeded") {
          const outputs = mapBackgroundJobToNodeOutputs([job]);
          const prompt =
            typeof node.data.params?.prompt === "string"
              ? node.data.params.prompt
              : undefined;
          store?.getState().dispatch({
            type: "setNodeOutput",
            nodeId,
            status: "succeeded",
            error: null,
            outputs,
            ...(Object.keys(outputs).length > 0
              ? {
                  appendHistory: {
                    id: jobId,
                    createdAt: job.completed_at ?? new Date().toISOString(),
                    ...(prompt ? { prompt } : {}),
                    outputs,
                  },
                }
              : {}),
          });
          await current.current.refresh();
          return;
        }

        if (job.status === "canceled") {
          store?.getState().dispatch({
            type: "updateNode",
            nodeId,
            patch: { status: "idle", error: null },
          });
          return;
        }

        store?.getState().dispatch({
          type: "updateNode",
          nodeId,
          patch: {
            status: "failed",
            error: job.error_message ?? "生成任务失败",
          },
        });
      } catch {
        // 单次轮询失败不中断后续状态同步
      }
    }

    async function scan() {
      if (scanning || controller.signal.aborted) return;
      scanning = true;
      try {
        const nodes = store?.getState().document.nodes ?? [];
        await Promise.all(
          nodes.map(async (node) => {
            const jobId = node.data.activeJobId;
            if (
              typeof jobId !== "string" ||
              !jobId ||
              (node.data.status !== "running" &&
                node.data.status !== "queued") ||
              current.current.activeAwaitedJobIds?.has(jobId) ||
              completed.has(jobId)
            ) {
              return;
            }
            await reconcileJob(node.id, jobId);
          }),
        );
      } finally {
        scanning = false;
        if (!controller.signal.aborted) {
          timer = setTimeout(() => {
            void scan();
          }, 2500);
        }
      }
    }

    const unsubscribeWs = onJobStatus?.((wsStatus) => {
      if (current.current.activeAwaitedJobIds?.has(wsStatus.jobId)) return;
      const nodes = store.getState().document.nodes;
      const target = nodes.find(
        (node) => node.data.activeJobId === wsStatus.jobId,
      );
      if (!target) return;
      if (TERMINAL_JOB_STATUSES.has(wsStatus.status)) {
        void reconcileJob(target.id, wsStatus.jobId);
      } else if (
        wsStatus.status === "running" &&
        target.data.status !== "running"
      ) {
        store.getState().dispatch({
          type: "updateNode",
          nodeId: target.id,
          patch: { status: "running" },
        });
      }
    });

    void scan();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
      unsubscribeWs?.();
    };
  }, [store, canvasId, projectId, onJobStatus]);
}
