import type { ConversationWorkContext } from "@zcode/shared/zcode-protocol-v4";
import { resolveExecutionState, type ModelSelection } from "@zcode/shared";
import { submissionModeSchema, type SubmissionMode } from "@zcode/shared/zcode-protocol-v4";
import type { ModelSelectionView } from "@zcode/services";
import { validateModelSelectionOptions } from "@zcode/provider";

export interface ComposerSubmissionConfig {
  harnessId?: string;
  modelSelection?: ModelSelection;
  mode: SubmissionMode;
  planEnabled: boolean;
  workContext?: ConversationWorkContext;
}

/** 在点击提交的瞬间，把 Composer 意图冻结成本次 Submission 的执行配置。 */
export function createComposerSubmissionConfig(
  composer:
    | { mode?: string; planEnabled?: boolean; modelSelection?: ModelSelection; workContext?: ConversationWorkContext }
    | null
    | undefined,
  view: ModelSelectionView | null,
  harnessId?: string,
): ComposerSubmissionConfig | null {
  // 只读子会话和未挂载 Composer 的 SessionPane 不提供草稿；这类场景没有可提交配置，
  // 不能因为渲染提交门禁而读取 undefined 并让整个会话区域崩溃。
  if (!composer) {
    return null;
  }
  const selection = composer.modelSelection;
  const mode = submissionModeSchema.safeParse(composer.mode);
  const model =
    selection &&
    view?.providers
      .find((provider) => provider.providerId === selection.providerId)
      ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!mode.success) return null;
  const modelSelection =
    selection && model && validateModelSelectionOptions(model, selection).ok
      ? Object.freeze({
          providerId: selection.providerId,
          modelId: selection.modelId,
          options: Object.freeze({ reasoningLevel: selection.options!.reasoningLevel! }),
        })
      : undefined;
  if (!modelSelection && (!harnessId || harnessId === "first-party")) return null;
  // 不读取 Session 或显示别名；复制所有选择叶子，防止 await 后用户切模改变本次请求。
  return Object.freeze({
    ...(harnessId ? { harnessId } : {}),
    ...(composer.workContext ? { workContext: structuredClone(composer.workContext) } : {}),
    mode: mode.data === "plan" ? "build" : mode.data,
    planEnabled: resolveExecutionState(composer).planEnabled,
    ...(modelSelection ? { modelSelection } : {}),
  });
}
