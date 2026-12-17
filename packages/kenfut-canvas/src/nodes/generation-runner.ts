import type {
  CanvasModality,
  GenerationJobStatus,
  KenFutCanvasHostAdapter,
} from "../adapter/types.js";
import type { ResolvedNodeInputs } from "../engine/flow.js";
import type { CanvasStoreApi } from "../engine/store.js";
import type { CanvasNode } from "../schema/index.js";

export interface RunGenerationParams {
  node: CanvasNode;
  modality: CanvasModality;
  modelId: string;
  prompt: string;
  params?: Record<string, unknown>;
  maskUrl?: string;
  mediaDriverId?: string;
  driverParameters?: Record<string, unknown>;
  enqueueOnly?: boolean;
  store: CanvasStoreApi;
  adapter?: KenFutCanvasHostAdapter;
  resolvedInputs: ResolvedNodeInputs;
}

function finalizeNodeGenerationJob(params: {
  store: CanvasStoreApi;
  nodeId: string;
  jobId: string;
  prompt: string;
  nodeParams?: Record<string, unknown>;
  jobStatus: GenerationJobStatus;
}): Record<string, unknown> {
  const { store, nodeId, jobId, prompt, nodeParams, jobStatus } = params;
  if (jobStatus.status === "failed") {
    store.getState().dispatch({
      type: "updateNode",
      nodeId,
      patch: {
        status: "failed",
        error: jobStatus.error ?? "生成失败",
      },
    });
    return {};
  }

  if (jobStatus.status === "cancelled") {
    store.getState().dispatch({
      type: "updateNode",
      nodeId,
      patch: { status: "idle" },
    });
    return {};
  }

  const outputs = jobStatus.outputs ?? {};
  store.getState().dispatch({
    type: "setNodeOutput",
    nodeId,
    status: "succeeded",
    error: null,
    outputs,
    appendHistory: {
      id: jobId,
      createdAt: new Date().toISOString(),
      prompt,
      ...(nodeParams ? { params: nodeParams } : {}),
      outputs,
    },
  });
  return outputs;
}

export async function runNodeGeneration(input: RunGenerationParams): Promise<{
  jobId: string;
  status: string;
  outputs: Record<string, unknown>;
}> {
  const {
    node,
    modality,
    modelId,
    prompt,
    params,
    maskUrl,
    enqueueOnly,
    store,
    adapter,
    resolvedInputs,
  } = input;
  if (!adapter) {
    throw new Error("未配置宿主适配器");
  }

  store.getState().dispatch({
    type: "updateNode",
    nodeId: node.id,
    patch: { status: "running", error: null },
  });

  try {
    const mediaDriverId =
      input.mediaDriverId ??
      (typeof params?.mediaDriverId === "string"
        ? params.mediaDriverId
        : undefined);
    const driverParameters =
      input.driverParameters ??
      (params?.driverParameters &&
      typeof params.driverParameters === "object" &&
      !Array.isArray(params.driverParameters)
        ? (params.driverParameters as Record<string, unknown>)
        : undefined);

    // 过滤独立蒙版端口，避免同一蒙版既进参考图列表又进 maskUrl。
    const references = resolvedInputs.references
      .filter((ref) => ref.targetHandle !== "mask")
      .map((ref) => ({
        kind: ref.output?.kind ?? "any",
        order: ref.order,
        ...(ref.output?.url ? { url: ref.output.url } : {}),
        ...(ref.output?.text ? { text: ref.output.text } : {}),
        ...(ref.output?.assetId ? { assetId: ref.output.assetId } : {}),
      }));

    const { jobId } = await adapter.generation.submitGeneration({
      canvasId: store.getState().document.id ?? "canvas",
      nodeId: node.id,
      modality,
      modelId,
      prompt,
      ...(params ? { params } : {}),
      ...(maskUrl ? { maskUrl } : {}),
      ...(mediaDriverId ? { mediaDriverId } : {}),
      ...(driverParameters ? { driverParameters } : {}),
      references,
    });

    store.getState().dispatch({
      type: "updateNode",
      nodeId: node.id,
      patch: { status: "running", data: { activeJobId: jobId } },
    });

    if (enqueueOnly) {
      let settled = false;
      let unsubscribe: (() => void) | undefined;
      const applyTerminalStatus = (status: GenerationJobStatus) => {
        if (
          settled ||
          (status.status !== "succeeded" &&
            status.status !== "failed" &&
            status.status !== "cancelled")
        ) {
          return;
        }
        settled = true;
        unsubscribe?.();
        finalizeNodeGenerationJob({
          store,
          nodeId: node.id,
          jobId,
          prompt,
          ...(params ? { nodeParams: params } : {}),
          jobStatus: status,
        });
      };

      if (adapter.generation.subscribeGeneration) {
        unsubscribe = adapter.generation.subscribeGeneration(
          jobId,
          applyTerminalStatus,
        );
      }
      void adapter.generation
        .getGenerationStatus(jobId)
        .then(applyTerminalStatus)
        .catch(() => {});

      return { jobId, status: "running", outputs: {} };
    }

    const jobStatus = await adapter.generation.getGenerationStatus(jobId);
    const outputs = finalizeNodeGenerationJob({
      store,
      nodeId: node.id,
      jobId,
      prompt,
      ...(params ? { nodeParams: params } : {}),
      jobStatus,
    });
    return { jobId, status: jobStatus.status, outputs };
  } catch (error) {
    const message = error instanceof Error ? error.message : "生成异常";
    store.getState().dispatch({
      type: "updateNode",
      nodeId: node.id,
      patch: { status: "failed", error: message },
    });
    throw error;
  }
}
