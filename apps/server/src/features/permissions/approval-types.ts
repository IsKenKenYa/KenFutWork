import type {
  CommandPayloadMap,
  PendingInteraction,
  PermissionRequestPayload,
} from "@zcode/shared/zcode-protocol-v4";
import type { ModelRequestPort } from "../../agent/model-request.js";
import type { ExecutionRole } from "../execution/scope-service.js";
import type { ApprovalReviewKind } from "./approval-review-context.js";

/** Task-local V4 modes; never implemented by changing the instance tier. */
export type CodeApprovalMode =
  CommandPayloadMap["switchCollaborationMode"]["mode"];

/** 可信工具属主声明的Task控制效果；不属于文件/命令访问授权。 */
export type CodePlanControl = "enter" | "exit";

export interface ApprovalIdentity {
  instanceId: string;
  taskId: string;
  runId: string;
  toolCallId: string;
  agentId: string;
  role: ExecutionRole;
  scopeGeneration: number;
  branchGeneration: number;
  /** 规划批准绑定的可信episode；普通工具不携带。 */
  planningEpoch?: number | undefined;
}

export interface ApprovalHostContext {
  userRequest: string;
  remainingTokens: number | null;
  requirementsVersion: string;
}

/** Kept current until the broker's final one-time claim. */
export interface ApprovalReviewGrant {
  decision: "allow";
  signal: AbortSignal;
  validate(): Promise<boolean>;
  release(): void;
}
export type ApprovalReviewer = (
  input: PermissionInvocation,
  signal: AbortSignal,
) => Promise<ApprovalReviewGrant | "manual">;

/** All fields except args originate from the trusted host/tool owner. */
export interface PermissionInvocation extends ApprovalIdentity {
  /**
   * 权限档是「自动审查」时由权限插件置位（默认只从策略侧传入，不来自模型或工具参数）。
   * 审查模型未单独配置时，审查服务据此回退当前会话模型；旧的安全防护开关路径不置位。
   */
  autoReviewTier?: boolean | undefined;
  preset: "code" | "design";
  threadId?: string | undefined;
  /** 自动化任务（目标/循环）的持久身份；权限插件据此按 `automationTier` 判审查档。 */
  goalId?: string | undefined;
  mode: CodeApprovalMode;
  /** 此次调用发起时的权限上限，等待审批期间保持不变。 */
  approvalCeiling: CodeApprovalMode;
  toolName: string;
  /** Parsed by the actual tool schema before either admission gate. */
  args: Record<string, unknown>;
  /** 可信工具属主提供的公开投影；指纹与审批claim仍绑定args。 */
  displayArgs?: Record<string, unknown> | undefined;
  access: "read" | "write" | "execute" | undefined;
  planControl?: CodePlanControl | undefined;
  /** Trusted proof of a readonly filesystem AND denied network. */
  readonlyExecution?: boolean | undefined;
  /** 仅当宿主语义分类器确认 Bash 命令严格只读无副作用时置 true（与 readonlyExecution 隔离）。 */
  readonlyCommandSafe?: boolean | undefined;
  /** Trusted tool-owner declaration; unknown tools always retain human approval. */
  reviewKind?: ApprovalReviewKind | undefined;
  /** Private host evidence and tool-free Run usage port; never part of public events. */
  reviewContext?:
    | {
        actor: import("../local-instance/types.js").LocalActor;
        readContext(): Promise<ApprovalHostContext | null>;
        scope: import("@kenfutwork/shared").CodeExecutionScope;
        maxCharacters: number;
        requestModel: ModelRequestPort;
        /** 本次 Run 冻结的当前会话模型；自动审查档未配独立审查模型时优先用它。 */
        modelSpecifier?: string | undefined;
      }
    | undefined;
  summary?: string | undefined;
  display?: PermissionRequestPayload["display"] | undefined;
  signal?: AbortSignal | undefined;
}

export interface BoundApprovalRequest {
  identity: Readonly<ApprovalIdentity>;
  parameterFingerprint: string;
  interaction: PendingInteraction;
}

export type ApprovalEvent = BoundApprovalRequest &
  (
    | { type: "requested" }
    | { type: "resolved"; decision: "allow" | "deny" }
    | { type: "cancelled"; reason: string }
  );

export interface ApprovalResolution {
  interactionId: string;
  answer: CommandPayloadMap["resolveInteraction"]["answer"];
  /** Current facts resolved by the authenticated host, never from answer. */
  binding: Pick<
    ApprovalIdentity,
    | "instanceId"
    | "taskId"
    | "runId"
    | "scopeGeneration"
    | "branchGeneration"
    | "planningEpoch"
  >;
}

export type ApprovalResolutionResult =
  | { status: "resolved"; decision: "allow" | "deny" }
  | { status: "alreadyResolved"; reasonCode: "proto.alreadyResolved" }
  | {
      status: "rejected";
      reasonCode:
        | "approval.invalidBinding"
        | "approval.invalidAnswer"
        | "approval.notFound";
    };

export type ApprovalCancellation = Partial<
  Pick<
    ApprovalIdentity,
    "runId" | "agentId" | "toolCallId" | "scopeGeneration" | "branchGeneration"
  >
> &
  Pick<ApprovalIdentity, "instanceId" | "taskId">;

export interface CodeApprovalService {
  /** Asynchronous reviewer/configuration proof immediately before the final execution gates. */
  revalidate(
    invocation: PermissionInvocation,
    scopeGeneration?: number,
  ): Promise<import("./permission-service.js").PermissionDecision>;
  /** Wait for this actual invocation's human answer. Does not consume grant. */
  admit(
    invocation: PermissionInvocation,
  ): Promise<import("./permission-service.js").PermissionDecision>;
  /** Pure verification for upstream gates; never consumes an approval. */
  peek(
    invocation: PermissionInvocation,
  ): import("./permission-service.js").PermissionDecision;
  /** Final execution gate; consumes this invocation once, including auto grants. */
  claim(
    invocation: PermissionInvocation,
  ): import("./permission-service.js").PermissionDecision;
  resolve(input: ApprovalResolution): Promise<ApprovalResolutionResult>;
  /** 只读绑定含已结算请求；宿主核归属后才可使用迟到回执。 */
  find(
    instanceId: string,
    taskId: string,
    interactionId: string,
  ): BoundApprovalRequest | undefined;
  listPending(instanceId: string, taskId: string): BoundApprovalRequest[];
  /** 用户在本轮开启完全访问时，原请求仍等待同一次人工答复。 */
  retainPending(
    owner: Pick<
      ApprovalIdentity,
      "instanceId" | "taskId" | "branchGeneration" | "scopeGeneration"
    > & { activeRuns: ReadonlyMap<string, string> },
    nextGeneration: number,
  ): void;
  cancel(identity: ApprovalCancellation, reason: string): Promise<void>;
  onEvent(listener: (event: ApprovalEvent) => void | Promise<void>): () => void;
}
