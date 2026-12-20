import type {
  CanvasMaskFormat,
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
  maskFormat?: CanvasMaskFormat;
  mediaDriverId?: string;
  driverParameters?: Record<string, unknown>;
  enqueueOnly?: boolean;
  store: CanvasStoreApi;
  adapter?: KenFutCanvasHostAdapter;
  resolvedInputs: ResolvedNodeInputs;
}

function isCurrentActiveJob(
  store: CanvasStoreApi,
  nodeId: string,
  jobId: string,
): boolean {
  const currentNode = store
    .getState()
    .document.nodes.find((item) => item.id === nodeId);
  if (!currentNode) return false;
  return currentNode.data.activeJobId === jobId;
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
  // 写入终态前复核节点仍存在且当前 activeJobId 未被后续任务覆盖。
  if (!isCurrentActiveJob(store, nodeId, jobId)) {
    return {};
  }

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

/**
 * 展开提示词中指向文本参考输入的 `{{ref N}}`，并在上游 `prompt` 文本未重复出现时前置合并。
 */
export function resolvePromptWithTextRefs(
  prompt: string,
  refs: ResolvedNodeInputs["references"],
  upstreamPrompt?: string,
): string {
  const refByIndex = new Map(refs.map((ref) => [ref.refIndex, ref]));
  const expanded = prompt.replace(
    /\{\{\s*ref\s+(\d+)\s*\}\}/gi,
    (match, rawIndex: string) => {
      const ref = refByIndex.get(Number(rawIndex));
      return ref?.output?.kind === "text" && ref.output.text
        ? ref.output.text
        : match;
    },
  );
  const trimmedUpstream = upstreamPrompt?.trim();
  if (!trimmedUpstream) return expanded;
  if (!expanded.trim()) return trimmedUpstream;
  if (expanded.includes(trimmedUpstream)) return expanded;
  return `${trimmedUpstream}\n${expanded}`;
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
      "driverParameters" in input
        ? input.driverParameters
        : params?.driverParameters &&
            typeof params.driverParameters === "object" &&
            !Array.isArray(params.driverParameters)
          ? (params.driverParameters as Record<string, unknown>)
          : undefined;

    const hasMaskPortInput = resolvedInputs.references.some(
      (ref) => ref.targetHandle === "mask" && ref.output?.url === maskUrl,
    );
    const maskFormat: CanvasMaskFormat | undefined = maskUrl
      ? (input.maskFormat ??
        (params?.maskFormat === "canvas-strokes" ||
        params?.maskFormat === "openai-alpha"
          ? params.maskFormat
          : hasMaskPortInput
            ? "canvas-strokes"
            : undefined))
      : undefined;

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
      ...(maskFormat ? { maskFormat } : {}),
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
      let polling = false;
      let pendingRefresh = false;
      let unsubscribe: (() => void) | undefined;

      // 仅将 subscribeGeneration 作为唤醒信号，始终经 getGenerationStatus 拉取完整批次产物。
      const pollFullStatus = async () => {
        if (settled) return;
        if (polling) {
          pendingRefresh = true;
          return;
        }
        polling = true;
        try {
          if (!isCurrentActiveJob(store, node.id, jobId)) {
            settled = true;
            unsubscribe?.();
            return;
          }
          const fullStatus =
            await adapter.generation.getGenerationStatus(jobId);
          if (
            settled ||
            (fullStatus.status !== "succeeded" &&
              fullStatus.status !== "failed" &&
              fullStatus.status !== "cancelled")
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
            jobStatus: fullStatus,
          });
        } catch {
          // 后台单次拉取失败不打断运行态，保留订阅唤醒机会。
        } finally {
          polling = false;
          if (pendingRefresh && !settled) {
            pendingRefresh = false;
            void pollFullStatus();
          }
        }
      };

      if (adapter.generation.subscribeGeneration) {
        unsubscribe = adapter.generation.subscribeGeneration(jobId, (event) => {
          if (settled) return;
          if (
            event.status === "succeeded" ||
            event.status === "failed" ||
            event.status === "cancelled"
          ) {
            void pollFullStatus();
          }
        });
      }
      void pollFullStatus();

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
