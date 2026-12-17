import type {
  CanvasModality,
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
  store: CanvasStoreApi;
  adapter?: KenFutCanvasHostAdapter;
  resolvedInputs: ResolvedNodeInputs;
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
      typeof params?.mediaDriverId === "string"
        ? params.mediaDriverId
        : undefined;
    const driverParameters =
      params?.driverParameters &&
      typeof params.driverParameters === "object" &&
      !Array.isArray(params.driverParameters)
        ? (params.driverParameters as Record<string, unknown>)
        : undefined;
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
      references: resolvedInputs.references.map((ref) => ({
        kind: ref.output?.kind ?? "any",
        order: ref.order,
        ...(ref.output?.url ? { url: ref.output.url } : {}),
        ...(ref.output?.text ? { text: ref.output.text } : {}),
        ...(ref.output?.assetId ? { assetId: ref.output.assetId } : {}),
      })),
    });

    store.getState().dispatch({
      type: "updateNode",
      nodeId: node.id,
      patch: { data: { activeJobId: jobId } },
    });

    const jobStatus = await adapter.generation.getGenerationStatus(jobId);
    if (jobStatus.status === "failed") {
      store.getState().dispatch({
        type: "updateNode",
        nodeId: node.id,
        patch: {
          status: "failed",
          error: jobStatus.error ?? "生成失败",
        },
      });
      return { jobId, status: "failed", outputs: {} };
    }

    if (jobStatus.status === "cancelled") {
      store.getState().dispatch({
        type: "updateNode",
        nodeId: node.id,
        patch: { status: "idle" },
      });
      return { jobId, status: "cancelled", outputs: {} };
    }

    const outputs = jobStatus.outputs ?? {};
    store.getState().dispatch({
      type: "setNodeOutput",
      nodeId: node.id,
      status: "succeeded",
      error: null,
      outputs,
      appendHistory: {
        id: jobId,
        createdAt: new Date().toISOString(),
        prompt,
        ...(params ? { params } : {}),
        outputs,
      },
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
