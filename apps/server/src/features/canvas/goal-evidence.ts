import { createHash } from "node:crypto";
import { z } from "zod";
import type { GoalToolEvidenceValidator } from "../goals/consumer.js";
import type { CanvasService } from "./canvas-service.js";
import type { CanvasDocumentAccess } from "./document-access.js";

const version = z.string().regex(/^[a-f0-9]{64}$/u);
const nodeReceiptEntry = z.object({ id: z.string().min(1), version });
const creationReceipt = z.object({
  success: z.literal(true),
  applied: z.number().int().positive(),
  canvasId: z.uuid(),
  revision: version,
  createdNodes: z.array(nodeReceiptEntry).min(1),
});

/** 对完整持久化节点对象计算规范化 SHA-256 指纹。 */
export function canvasElementVersion(node: Record<string, unknown>): string {
  const normalized = JSON.stringify(node, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  return createHash("sha256").update(normalized).digest("hex");
}

function receipt(outputText: string) {
  try {
    return creationReceipt.safeParse(JSON.parse(outputText));
  } catch {
    return null;
  }
}

/** 校验目标节点仍真实存在于最新画布快照中且内容版本未漂移。 */
export function createCanvasGoalToolEvidenceValidator(deps: {
  canvas: Pick<CanvasService, "readCanvasContent">;
  access: Pick<CanvasDocumentAccess, "authorize">;
}): GoalToolEvidenceValidator {
  return {
    accepts: (outputText) => receipt(outputText)?.success === true,
    async validate(context, evidence) {
      const parsed = receipt(evidence.detail ?? "");
      if (!parsed?.success)
        throw new Error("画布成果缺少版本证明，请重新核验。");
      const proof = parsed.data;
      const items = proof.createdNodes;
      const authorize = () =>
        deps.access.authorize(context, proof.canvasId, "read");
      const guard = async () => {
        await authorize();
      };
      context.signal?.throwIfAborted();
      const actor = await authorize();
      const content = await deps.canvas.readCanvasContent(
        actor,
        proof.canvasId,
        guard,
      );
      await authorize();
      context.signal?.throwIfAborted();
      for (const created of items) {
        const current = content.nodes.find((node) => node.id === created.id);
        if (
          !current ||
          current.hidden ||
          canvasElementVersion(current as Record<string, unknown>) !==
            created.version
        ) {
          throw new Error("画布成果已删除或变化，请重新核验。");
        }
      }
    },
  };
}
