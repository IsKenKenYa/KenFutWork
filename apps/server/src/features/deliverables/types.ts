import type { ExecutionScopeHandle } from "../execution/scope-service.js";

/** `present_deliverable` 工具入参。 */
export interface PresentDeliverableInput {
  filePath: string;
  title?: string | undefined;
  summary?: string | undefined;
}

/** 交付物卡片元信息（供模型回执与前端结构化呈现）。 */
export interface DeliverableMetadata {
  kind: "deliverable";
  filePath: string;
  fileName: string;
  title: string;
  summary?: string | undefined;
  sizeBytes: number;
  mimeType: string;
  sha256Prefix: string;
  extension: string;
  presentedAt: string;
}

/** 交付物呈现服务定义（能力缝：接口 + 实现 + 工具消费方）。 */
export interface DeliverablesService {
  presentDeliverable(
    scopeHandle: ExecutionScopeHandle | undefined,
    input: PresentDeliverableInput,
    signal?: AbortSignal | undefined,
  ): Promise<DeliverableMetadata>;
}
