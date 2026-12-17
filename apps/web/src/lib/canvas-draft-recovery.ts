import type { CanvasContent } from "@kenfutwork/shared";
import type { CanvasDraft } from "./canvas-draft-store";
import {
  canvasSceneFromKey,
  canvasSceneKey,
  reconcileCanvasScene,
} from "./canvas-scene-state";

/** 保留所有客户端的原稿；只有能共同三方合并的结果才可接纳。 */
export function recoverCanvasDrafts(
  remote: CanvasContent,
  drafts: CanvasDraft[],
): CanvasContent | null {
  let content = remote;
  for (const draft of drafts) {
    let base = draft.base.content;
    let localBase = draft.base.localContent;
    if (draft.submitted) {
      try {
        const submitted = canvasSceneFromKey(draft.submitted.sceneKey);
        const applied = reconcileCanvasScene({
          base,
          localBase: localBase ?? base,
          local: submitted,
          remote: content,
        });
        if (!applied) return null;
        // 服务端已接纳请求但客户端未收到 ACK 时，以已提交场景作为基线恢复。
        if (canvasSceneKey(applied.merged) === canvasSceneKey(applied.remote)) {
          base = submitted;
          localBase = base;
        }
      } catch {
        return null;
      }
    }
    const result = reconcileCanvasScene({
      base,
      localBase: localBase ?? base,
      local: draft.content,
      remote: content,
    });
    if (!result) return null;
    content = result.merged;
  }
  return content;
}
