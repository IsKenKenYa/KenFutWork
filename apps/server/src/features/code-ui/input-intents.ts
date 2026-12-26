import type {
  ExecutionMode,
  zcodeUiProtocol as protocol,
  SandboxMode,
} from "@kenfutwork/shared";
import type { ToolContributionSnapshot } from "../../kernel/types.js";
import type { ModelInvocationSnapshot } from "../../providers/types.js";
import type { CodeApprovalMode } from "../permissions/approval-types.js";
import { narrowCodeApprovalMode } from "../permissions/code-policy.js";

/** Durable canonical input; credentials and attachment bytes remain outside persisted state. */
export interface CodeAdmittedInput {
  intent: protocol.ConversationInputIntent;
  runId: string;
  /** 消息接收时选定的智能体，后续默认设置只影响新消息。 */
  harnessId: string;
  /** 接纳时冻结的执行方式；run 启动按它注入引导与工具策略。 */
  executionMode?: ExecutionMode;
  /** 受信任服务端宿主（如定时任务）注入的自动化归属标识，供权限引擎切换至 automationTier。 */
  automationId?: string;
  modelInvocation?: ModelInvocationSnapshot | undefined;
  frozenContributions?: ToolContributionSnapshot;
  /** 本次用户输入待消费的物理权限选择；历史重试不得重新签发。 */
  pendingScopeSelection?: SandboxMode;
  scopeGeneration: number;
  branchGeneration: number;
  status: "queued" | "reserved" | "active" | "settled" | "discarded";
  /** 此条消息入队或最近一次编辑时的会话版本。 */
  queueItemRevision?: number;
  autoDrainAtAdmission?: boolean;
  previousRunId?: string;
  /** 历史操作保留原输入归属；重试与编辑不混用语义，不改变新command/run幂等身份。 */
  historyOf?: {
    action: "editUserQuery" | "retryTurn";
    rootSourceCommandId: string;
    sourceTurnId: string;
    sourceRunId?: string;
  };
}

/** 已绑定的外部智能体从自己的驱动设置读取模型。 */
export function usesAgentModel(agentRef: string | null | undefined) {
  return Boolean(agentRef && agentRef !== "first-party");
}

export const codeInputKey = (
  input: Pick<protocol.ConversationInputIntent, "clientId" | "sourceCommandId">,
): string => JSON.stringify([input.clientId, input.sourceCommandId]);

export const codeGuideMessageId = (input: CodeAdmittedInput): string =>
  `guide:${codeInputKey(input.intent)}`;

/** 只承接同一分支内的用户授权变更，排队时未选权限的消息不能继承后来的完全访问。 */
export function advanceInputScopes(
  inputs: CodeAdmittedInput[],
  previous: Pick<CodeAdmittedInput, "scopeGeneration" | "branchGeneration">,
  generation: number,
  previousMode: SandboxMode,
  selection?: {
    mode: CodeApprovalMode;
    queue: protocol.ConversationSnapshot["queue"];
  },
) {
  const { scopeGeneration, branchGeneration } = previous;
  for (const input of inputs) {
    if (
      input.scopeGeneration !== scopeGeneration ||
      input.branchGeneration !== branchGeneration ||
      (input.status !== "active" && input.status !== "queued")
    )
      continue;
    input.scopeGeneration = generation;
    if (input.status !== "queued") continue;
    if (scopeGeneration !== generation && previousMode !== "danger-full-access")
      input.pendingScopeSelection ??= previousMode;
    // 收紧权限也约束已排队的输入，出队时不能重新签发旧的完全访问。
    if (selection?.mode !== "build" && selection?.mode !== "edit") continue;
    if (input.pendingScopeSelection === "danger-full-access")
      input.pendingScopeSelection = "workspace-write";
    if (!input.intent.mode) continue;
    input.intent.mode = narrowCodeApprovalMode(
      input.intent.mode,
      selection.mode,
    );
    const item = selection.queue.items.find(
      (entry) => entry.queueItemId === input.intent.queueItemId,
    );
    if (item) item.mode = input.intent.mode;
  }
}
