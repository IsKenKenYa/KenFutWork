import type { CanvasNode, CanvasNodeOutputItem } from "@kenfutwork/shared";

function sanitizeOutputReference(
  output: CanvasNodeOutputItem,
): Record<string, unknown> {
  const meta = output.metadata ?? {};
  const assetId =
    typeof output.assetId === "string"
      ? output.assetId
      : typeof meta.assetId === "string"
        ? meta.assetId
        : undefined;
  const relativePath =
    typeof meta.relativePath === "string" ? meta.relativePath : undefined;
  const assetVersion =
    typeof meta.version === "string" ? meta.version : undefined;

  return {
    id: output.id,
    kind: output.kind,
    ...(output.mimeType ? { mimeType: output.mimeType } : {}),
    ...(output.label ? { label: output.label } : {}),
    ...(assetId ? { assetId } : {}),
    ...(relativePath ? { relativePath } : {}),
    ...(assetVersion ? { assetVersion } : {}),
  };
}

/** 持久选区仅保留节点结构、参数与真实素材引用，排除 data URI、下载 URL 与运行时私有状态。 */
export function selectedCanvasElement(
  node: CanvasNode | Record<string, unknown>,
): Record<string, unknown> {
  const typed = node as Partial<CanvasNode>;
  const data = (typed.data ?? {}) as Record<string, unknown>;
  const outputs = data.outputs as
    | Record<string, CanvasNodeOutputItem>
    | undefined;
  const sanitizedOutputs = outputs
    ? Object.fromEntries(
        Object.entries(outputs).map(([key, item]) => [
          key,
          sanitizeOutputReference(item),
        ]),
      )
    : undefined;

  const params =
    data.params && typeof data.params === "object"
      ? (data.params as Record<string, unknown>)
      : undefined;

  return {
    ...(typeof typed.id === "string" ? { id: typed.id } : {}),
    ...(typeof typed.type === "string" ? { type: typed.type } : {}),
    ...(typed.position ? { position: typed.position } : {}),
    ...(typed.size ? { size: typed.size } : {}),
    ...(typeof typed.parentId === "string" ? { parentId: typed.parentId } : {}),
    data: {
      ...(typeof data.label === "string" ? { label: data.label } : {}),
      ...(typeof data.status === "string" ? { status: data.status } : {}),
      ...(params ? { params: structuredClone(params) } : {}),
      ...(sanitizedOutputs ? { outputs: sanitizedOutputs } : {}),
    },
  };
}
