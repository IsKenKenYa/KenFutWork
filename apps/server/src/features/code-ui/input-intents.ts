import type {
  ExecutionMode,
  zcodeUiProtocol as protocol,
  SandboxMode,
} from "@kenfutwork/shared";
import type { ToolContributionSnapshot } from "../../kernel/types.js";
import type { ModelInvocationSnapshot } from "../../providers/types.js";

/** Durable canonical input; credentials and attachment bytes remain outside persisted state. */
export interface CodeAdmittedInput {
  intent: protocol.ConversationInputIntent;
  runId: string;
  /** 接纳时冻结的执行方式；run 启动按它注入引导与工具策略。 */
  executionMode?: ExecutionMode;
  /** 受信任服务端宿主（如定时任务）注入的自动化归属标识，供权限引擎切换至 automationTier。 */
  automationId?: string;
  modelInvocation: ModelInvocationSnapshot;
  frozenContributions?: ToolContributionSnapshot;
  /** 本次用户输入待消费的物理权限选择；历史重试不得重新签发。 */
  pendingScopeSelection?: SandboxMode;
  scopeGeneration: number;
  branchGeneration: number;
  status: "queued" | "reserved" | "active" | "settled" | "discarded";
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

export const codeInputKey = (
  input: Pick<protocol.ConversationInputIntent, "clientId" | "sourceCommandId">,
): string => JSON.stringify([input.clientId, input.sourceCommandId]);

export const codeGuideMessageId = (input: CodeAdmittedInput): string =>
  `guide:${codeInputKey(input.intent)}`;
