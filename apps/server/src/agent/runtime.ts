import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { ModelCallPurpose } from "@kenfutwork/shared";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type ExecutionMode,
  type HookEvent,
  type ImageAttachment,
  type ImageGenerationPreference,
  type InstanceSettings,
  type MessageMention,
  type zcodeUiProtocol as protocol,
  type RunCancellationReason,
  type RunCancelResponse,
  type RunCreateRequest,
  type RunCreateResponse,
  type RunStopReason,
  resolveContextWindow,
  resolveGovernanceNumber,
  type StreamEvent,
  type VideoGenerationPreference,
} from "@kenfutwork/shared";
import type { ServerEnv } from "../config/env.js";
import type { AgentRunMetadataService } from "../features/agent-runs/agent-run-service.js";
import type {
  AgentTurnBoundary,
  AgentTurnBoundaryPhase,
} from "../features/agent-runs/types.js";
import type { BlobStore } from "../features/blob/types.js";
import type { CanvasService } from "../features/canvas/canvas-service.js";
import type { CanvasRepository } from "../features/canvas/repository.js";
import { buildCanvasSummaryForContext } from "../features/canvas/tools/inspect-canvas.js";
import type { TurnBoundaryCapture } from "../features/checkpoints/checkpoint-service.js";
import type { FileLimits } from "../features/code-tools/file-types.js";
import type {
  CodeProjectContext,
  CodeProjectContextLimits,
} from "../features/code-tools/project-instructions-types.js";
import type { TrustedCodeInput } from "../features/code-ui/attachments/input-types.js";
import { codeInputContent } from "../features/code-ui/attachments/model-input.js";
import { compileCodeUiModelExecution } from "../features/code-ui/model-execution-options.js";
import { createContextHistoryArchiveAuthority } from "../features/context-history/service.js";
import type { ContextHistoryArchiveBindings } from "../features/context-history/types.js";
import type { ExecutionScopeHandle } from "../features/execution/scope-service.js";
import { readAcceptedMediaJob } from "../features/generation/media-job-wait.js";
// 第一方引擎通过运行时注册的 backend 工具执行命令。
import type {
  SubmitImageJobFn,
  SubmitVideoJobFn,
} from "../features/generation/tool-types.js";
import type { JobService } from "../features/jobs/job-service.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../features/local-instance/types.js";
import { resolveModelInputCapabilities } from "../features/model-providers/input-capabilities.js";
import {
  type ModelCatalogService,
  parseInstanceSpecifier,
  toInstanceSpecifier,
} from "../features/model-providers/model-catalog-service.js";
import { estimateModelCostUsd } from "../features/model-providers/model-cost.js";
import type { ModelProviderService } from "../features/model-providers/model-provider-service.js";
import type { PluginAgentContribution } from "../features/plugins/plugin-contributions.js";
import type { PluginHookRunResult } from "../features/plugins/plugin-hooks.js";
import type {
  ProcessLimits,
  ProcessSandbox,
} from "../features/process-sandbox/types.js";
import { resolveRunCommandPrompt } from "../features/settings/command-input.js";
import { hooksFor, runHooks } from "../features/settings/hooks.js";
import { createScopedHookCommand } from "../features/settings/scoped-hook-command.js";
import type { SettingsService } from "../features/settings/settings-service.js";
import { formatUserRulesFragment } from "../features/settings/user-rules.js";
import type {
  TaskWorkContext,
  TaskWorkManager,
} from "../features/task-work/types.js";
import type { RunUsageAccumulator } from "../features/usage/run-usage-accumulator.js";
import type {
  AvailableModel,
  AvailableVideoModel,
} from "../generation/types.js";
import { OwnedToolInterruption } from "../kernel/owned-tool-interruption.js";
import { promptExecutionContext } from "../kernel/prompt-execution.js";
import { publicToolArguments } from "../kernel/tool-arguments.js";
import type {
  PreStepPayload,
  PromptCompositionContext,
  SystemPromptRegistry,
  ToolContributionSnapshot,
  ToolExecutionContext,
  ToolRegistry,
} from "../kernel/types.js";
import type { LlmClient } from "../providers/llm/types.js";
import type { ModelInvocationSnapshot } from "../providers/types.js";
import {
  ClientFacingRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import type { ConnectionManager } from "../ws/connection-manager.js";
import { createPipelineLogger } from "../ws/logger.js";
import {
  type CompactionPlan,
  type CompactionRetention,
  resolveCompactionPlan,
  resolveInputTokenLimit,
} from "./auto-compact.js";
import { createAgentBackend } from "./backends/index.js";
import { createDesignBackendTools } from "./backends/tools.js";
import { streamCompactOperation } from "./compact-operation.js";
import type {
  AgentContextBranchCloneInput,
  AgentContextBranchService,
  AgentContextBranchTargetInput,
} from "./context-history.js";
import { decodeEngineArchiveUri } from "./engine/context-reference.js";
import type { AgentEventStore } from "./engine/event-store.js";
import {
  bindFirstPartyToolReceipts,
  createFirstPartyAgentProvider,
} from "./engine/provider.js";
import type { EngineAgentIdentity } from "./engine/subagents.js";
import type { ModelCallUsage } from "./model-call-usage.js";
import {
  createRunModelControl,
  getModelExecutionFacts,
  resolveInstanceModelExecution,
} from "./model-execution.js";
import { createRunModelRequestPort } from "./model-request.js";
import {
  type AgentPersistenceService,
  createAgentPersistenceService,
} from "./persistence/index.js";
import { measureTools } from "./prompt-composition.js";
import {
  type AgentProviderContext,
  type AgentProviderMessage,
  type AgentProviderSession,
  type AgentRuntimeProvider,
  consumeAgentProviderStream,
  openAgentProviderSession,
  resolveHarnessId,
} from "./provider-contract.js";
import { createAgentProviderTools } from "./provider-tools.js";
import type {
  AgentRunExtension,
  AgentRunExtensionContext,
  AgentRunModelControl,
} from "./run-extension.js";
import { withBoundWorkDir } from "./sandbox-dir.js";
import {
  resolveSubagentDefinitions,
  subagentDefinitionFromPluginAgent,
} from "./subagent-definitions.js";
import {
  createToolDenialTracker,
  type ToolDenialRecord,
} from "./tool-denial.js";
import { projectKernelToolExecution } from "./tool-event-projection.js";
import { createToolExecutionReceipts } from "./tool-execution-receipts.js";
import type { ToolGate, ToolGateHooks } from "./tool-gate.js";
import {
  createToolResultOffloadWriter,
  type ToolResultOffloadWriter,
} from "./tool-result-offload-writer.js";
import {
  type AgentTurnBoundaryFacts,
  captureAgentTurnBoundaryFacts,
} from "./turn-boundaries.js";
import type {
  InstanceSkillEntry,
  InstanceSkillsByInstanceLoader,
  InstanceSkillsLoader,
} from "./workspace-skills.js";
/**
 * Build the text portion of a user message, appending <input_images> XML
 * tags when attachments are present so the LLM can reference them by assetId.
 */
/**
 * run → agent preset（DEC-2 会话级能力集），**模式能力分离的口径源头**：
 * - 共享宿主在接纳时冻结工作方式；Task scope 仅持有文件授权；
 * - 旧 Code 无工作快照时保持原 Task 绑定；无 Task 的独立测试保留旧兜底。
 */
export function resolvePresetForRun(run: {
  canvasId?: string | undefined;
  preset?: "design" | "code" | undefined;
  scopeHandle?: Pick<ExecutionScopeHandle, "preset"> | undefined;
  workContext?: protocol.ConversationWorkContext | undefined;
}): "design" | "code" {
  if (run.workContext) return run.workContext.preset;
  if (run.scopeHandle) return run.scopeHandle.preset;
  return run.preset ?? (run.canvasId ? "design" : "code");
}

/** 用户自定义智能体的工具白名单/黑名单：缺省不限制，显式声明才收窄。 */
export function toolAllowedForRun(
  run: {
    toolAllowlist?: readonly string[] | undefined;
    toolDenylist?: readonly string[] | undefined;
  },
  toolName: string,
): boolean {
  if (run.toolAllowlist && !run.toolAllowlist.includes(toolName)) return false;
  if (run.toolDenylist?.includes(toolName)) return false;
  return true;
}

/**
 * 首轮消息的画布状态摘要（`<canvas_state>`）：**仅 design 注入**。
 *
 * Code 的持久 Task 与画布分离；画布摘要只供 Design 使用。仓储缺席或画布解析失败
 * 一律返回 null（非关键：design 下 agent 仍可手动 inspect_canvas）。
 */
export async function resolveCanvasStateForRun(
  run: {
    canvasId?: string | undefined;
    actor?: LocalActor | undefined;
    preset?: "design" | "code" | undefined;
  },
  deps: {
    canvasService?: Pick<CanvasService, "readCanvasContent">;
  },
): Promise<string | null> {
  if (
    resolvePresetForRun(run) !== "design" ||
    !run.canvasId ||
    !run.actor ||
    !deps.canvasService
  ) {
    return null;
  }
  try {
    const content = await deps.canvasService.readCanvasContent(
      run.actor,
      run.canvasId,
    );
    if (content?.nodes) {
      return buildCanvasSummaryForContext(content.nodes);
    }
    return null;
  } catch {
    // Non-critical — agent can still call inspect_canvas manually
    return null;
  }
}

export function buildUserMessage(
  prompt: string,
  attachments: ImageAttachment[],
  imageGenerationPreference?: ImageGenerationPreference,
  mentions: MessageMention[] = [],
  videoGenerationPreference?: VideoGenerationPreference,
  canvasSummary?: string | null,
  instanceSkillSource?: "database",
): { text: string } {
  const xmlBlocks: string[] = [];

  // Canvas state context (auto-injected, not user-provided)
  if (canvasSummary) {
    xmlBlocks.push(`<canvas_state>\n${canvasSummary}\n</canvas_state>`);
  }

  const inputImagesXml = buildInputImagesXml(attachments);
  if (inputImagesXml) xmlBlocks.push(inputImagesXml);

  const imageGenerationPreferenceXml = buildImageGenerationPreferenceXml(
    imageGenerationPreference,
  );
  if (imageGenerationPreferenceXml)
    xmlBlocks.push(imageGenerationPreferenceXml);

  const videoGenerationPreferenceXml = buildVideoGenerationPreferenceXml(
    videoGenerationPreference,
  );
  if (videoGenerationPreferenceXml)
    xmlBlocks.push(videoGenerationPreferenceXml);

  const mentionXmlBlocks = buildMentionXmlBlocks(mentions, instanceSkillSource);
  xmlBlocks.push(...mentionXmlBlocks);

  if (!xmlBlocks.length) return { text: prompt };
  return { text: `${prompt}\n\n${xmlBlocks.join("\n\n")}` };
}

function buildInputImagesXml(attachments: ImageAttachment[]): string | null {
  if (attachments.length === 0) return null;

  const imageXml = attachments
    .map((attachment, i) => {
      const nameAttr = attachment.name
        ? ` name="${escapeXmlAttribute(attachment.name)}"`
        : "";
      return `<image index="${i + 1}" asset_id="${escapeXmlAttribute(attachment.assetId)}" mime_type="${escapeXmlAttribute(attachment.mimeType)}"${nameAttr} />`;
    })
    .join("\n  ");

  return `<input_images count="${attachments.length}">\n  ${imageXml}\n</input_images>`;
}

function buildImageGenerationPreferenceXml(
  imageGenerationPreference?: ImageGenerationPreference,
): string | null {
  if (
    imageGenerationPreference?.mode !== "manual" ||
    imageGenerationPreference.models.length === 0
  ) {
    return null;
  }

  const modelXml = imageGenerationPreference.models
    .map(
      (model, i) =>
        `<preferred_model index="${i + 1}" id="${escapeXmlAttribute(model)}" />`,
    )
    .join("\n  ");

  return `<human_image_generation_preference mode="manual" count="${imageGenerationPreference.models.length}">\n  ${modelXml}\n</human_image_generation_preference>`;
}

function buildVideoGenerationPreferenceXml(
  videoGenerationPreference?: VideoGenerationPreference,
): string | null {
  if (
    videoGenerationPreference?.mode !== "manual" ||
    videoGenerationPreference.models.length === 0
  ) {
    return null;
  }

  const modelXml = videoGenerationPreference.models
    .map(
      (model, i) =>
        `<preferred_model index="${i + 1}" id="${escapeXmlAttribute(model)}" />`,
    )
    .join("\n  ");

  return `<human_video_generation_preference mode="manual" count="${videoGenerationPreference.models.length}">\n  ${modelXml}\n</human_video_generation_preference>`;
}

function buildMentionXmlBlocks(
  mentions: MessageMention[],
  instanceSkillSource?: "database",
): string[] {
  const xmlBlocks: string[] = [];

  const mentionedModels = mentions.filter(
    (
      mention,
    ): mention is Extract<MessageMention, { mentionType: "image-model" }> =>
      mention.mentionType === "image-model",
  );
  if (mentionedModels.length > 0) {
    const modelXml = mentionedModels
      .map(
        (mention, i) =>
          `<model index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" display_name="${escapeXmlAttribute(mention.label)}" />`,
      )
      .join("\n  ");

    xmlBlocks.push(
      `<human_image_model_mentions count="${mentionedModels.length}">\n  ${modelXml}\n</human_image_model_mentions>`,
    );
  }

  const mentionedBrandKitAssets = mentions.filter(
    (
      mention,
    ): mention is Extract<MessageMention, { mentionType: "brand-kit-asset" }> =>
      mention.mentionType === "brand-kit-asset",
  );
  if (mentionedBrandKitAssets.length > 0) {
    const assetXml = mentionedBrandKitAssets
      .map((mention, i) => {
        const textContentAttr =
          mention.textContent != null
            ? ` text_content="${escapeXmlAttribute(mention.textContent)}"`
            : "";
        const fileUrlAttr =
          mention.fileUrl != null
            ? ` file_url="${escapeXmlAttribute(mention.fileUrl)}"`
            : "";
        return `<brand_kit_asset index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" type="${escapeXmlAttribute(mention.assetType)}" display_name="${escapeXmlAttribute(mention.label)}"${textContentAttr}${fileUrlAttr} />`;
      })
      .join("\n  ");

    xmlBlocks.push(
      `<human_brand_kit_mentions count="${mentionedBrandKitAssets.length}">\n  ${assetXml}\n</human_brand_kit_mentions>`,
    );
  }

  // Skill mentions — tell the agent to read and follow the mentioned skill
  const mentionedSkills = mentions.filter(
    (mention): mention is Extract<MessageMention, { mentionType: "skill" }> =>
      mention.mentionType === "skill",
  );
  if (mentionedSkills.length > 0) {
    const skillXml = mentionedSkills
      .map((mention, i) => {
        const readInstruction =
          instanceSkillSource === "database"
            ? `Call use_skill with name ${JSON.stringify(mention.slug)} for the installed skill instructions. Attached resources use use_skill resource_path; this DB installation is not a Native Read filesystem path.`
            : `Read \`/workspace-skills/${mention.slug}/SKILL.md\` for full instructions and follow them.`;
        return `<skill index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" name="${escapeXmlAttribute(mention.label)}" slug="${escapeXmlAttribute(mention.slug)}">\nThe user explicitly requested this skill. ${readInstruction}\n</skill>`;
      })
      .join("\n  ");
    xmlBlocks.push(
      `<human_skill_mentions count="${mentionedSkills.length}">\n  ${skillXml}\n</human_skill_mentions>`,
    );
  }

  return xmlBlocks;
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Build a lookup map from assetId to base64 data URI.
 * Stored in configurable so tools can resolve assetId references.
 */
export function buildAttachmentDataMap(
  downloaded: Array<{ assetId: string; mimeType: string; base64: string }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const d of downloaded) {
    map[d.assetId] = `data:${d.mimeType};base64,${d.base64}`;
  }
  return map;
}

type RuntimeRunStatus =
  | "accepted"
  | "canceled"
  | "completed"
  | "failed"
  | "running";

type RuntimeRunRecord = RunCreateRequest & {
  /** 持久目标属主确认的运行来源，普通请求不能提供。 */
  goalId?: string;
  /** 接纳时冻结的执行方式；pre-step 引导与工具策略按它判定。 */
  executionMode?: ExecutionMode;
  workContext?: protocol.ConversationWorkContext | undefined;
  frozenContributions?: ToolContributionSnapshot;
  acceptedCancellation?: Promise<void>;
  permissionChanges?: Set<Promise<unknown>>;
  branchGeneration?: number | undefined;
  turnBoundaryWrites?: Partial<
    Record<
      AgentTurnBoundaryPhase,
      { boundary: AgentTurnBoundary; persisted: boolean }
    >
  >;
  inputIdentity?: { clientId: string; sourceCommandId: string };
  /** 会话级目标 Agent 标识（优先于实例默认 defaultHarnessId）。 */
  harnessId?: string;
  /** 群聊发言者标识（写入外部驱动事件 sender）。 */
  sender?: import("@kenfutwork/shared").MessageSender;
  inputOrigin?: "userInput" | "backgroundResult" | "controlOperation";
  operation?: { kind: "compact" };
  codeInputs?: TrustedCodeInput[];
  projectToolInput?: (
    name: string,
    args: Record<string, unknown>,
  ) => Record<string, unknown>;
  modelInvocation?: ModelInvocationSnapshot;
  approvalCeiling?: import("../features/permissions/approval-types.js").CodeApprovalMode;
  delegationDepth?: number;
  roleInstructions?: string;
  /** 子智能体（用户自定义）的工具白名单/黑名单；缺省不限制。 */
  toolAllowlist?: readonly string[];
  toolDenylist?: readonly string[];
  /** 自定义智能体显式关闭实例级默认 AGENTS.md 注入。 */
  omitInstanceInstructions?: boolean;
  eventSink?: (event: StreamEvent) => Promise<void>;
  /** 可信持久宿主在自身事务内结算账本，客户端请求不能选择所有权。 */
  terminalPersistence: "runtime" | "host";
  /** Code 的可信 Task 工作域；目录与角色授权由服务端解析，不能由请求伪造。 */
  scopeHandle?: ExecutionScopeHandle;
  actor: LocalActor;
  consumed: boolean;
  controller: AbortController;
  stopReason?: RunCancellationReason;
  publishedToolFacts: WeakSet<StreamEvent>;
  modelOverride?: string;
  runId: string;
  /** Design 的显式画布沙箱；Code 工作域完全由 scopeHandle 持有。 */
  sandboxScopeId?: string;
  status: RuntimeRunStatus;
  threadId?: string;
  /** 用量归属元数据（DEC-6），模型解析后填入；turn-stopping 结算时消费。 */
  usageMeta?: {
    provider: string;
    model: string;
    providerInstanceId?: string;
  };
};

type CreateAgentRuntimeOptions = {
  codeProjectContextLoader?: (
    scope: ExecutionScopeHandle,
    limits: CodeProjectContextLimits,
    signal?: AbortSignal,
  ) => Promise<CodeProjectContext>;
  resolveCodeApprovalMode?: (
    scope: ExecutionScopeHandle,
    actor: LocalActor,
    runId: string,
  ) => Promise<{
    mode: import("../features/permissions/approval-types.js").CodeApprovalMode;
    activeCeiling?:
      | import("../features/permissions/approval-types.js").CodeApprovalMode
      | undefined;
    baseMode?: import("../features/permissions/approval-types.js").CodeApprovalMode;
    planEnabled?: boolean | undefined;
    planningEpoch?: number | undefined;
    scopeGeneration: number;
    branchGeneration: number;
  }>;
  processSandbox?: ProcessSandbox;
  taskWork?: TaskWorkManager;
  resolveTaskWorkContext?: (
    actor: LocalActor,
    scopeHandle: ExecutionScopeHandle,
    runId: string,
  ) => Promise<TaskWorkContext>;
  runExtensions?: () => readonly AgentRunExtension[];
  agentPersistenceService?: AgentPersistenceService;
  contextBranchProvider?: AgentContextBranchService;
  runtimeProvider?: AgentRuntimeProvider;
  /** 默认选用的 Harness 驱动标识；未指定时走内置第一方驱动。 */
  defaultHarnessId?: string;
  /** 可插拔 Harness 驱动解析器：由插件扩展点提供，按 harnessId 返回外部或自定义 Harness 驱动。 */
  resolveHarnessProvider?: (
    harnessId?: string,
  ) => AgentRuntimeProvider | undefined;
  agentRunMetadataService?: AgentRunMetadataService;
  /** 画布数据访问（实例作用域）：run 启动时读画布摘要、解析 brandKitId。 */
  canvasRepository?: CanvasRepository;
  /** 画布写入（canvas 插件提供）：生成物落画布经此，运行时不再直连存储 SDK。 */
  canvasService?: CanvasService;
  /** 工作区技能加载（skills/canvas 聚合的数据访问提供）：运行时不再直连 SDK。 */
  instanceSkillsLoader?: InstanceSkillsLoader;
  /** Code技能按可信Task工作区读取，不通过Canvas或虚拟Store路径。 */
  instanceSkillsByInstanceLoader?: InstanceSkillsByInstanceLoader;
  /**
   * 画布 → 项目绑定的本机工作目录（`projects.work_dir`，判定见
   * features/projects/work-dir.ts）。命中时覆盖 `env.canvasWorkDirs`：
   * 用户在界面上绑定的目录优先于运维的环境变量映射。
   */
  projectWorkDirLoader?: (
    instanceId: string,
    canvasId: string,
  ) => Promise<string | null>;
  connectionManager?: ConnectionManager;
  /** 对象存储（blob 缝）：生成物落盘与 URL（M3.1 起不再直连 Supabase Storage）。 */
  blob: BlobStore;
  env: ServerEnv;
  eventDelayMs?: number;
  jobService?: JobService;
  model?: LlmClient;
  /** BYOK：实例 specifier（<instanceId>:<model>）经此解析为协议适配器模型。 */
  modelProviders?: Pick<ModelProviderService, "resolveCredentials"> &
    Partial<Pick<ModelProviderService, "listInstances">>;
  /** 模型目录（run 起始期校验「实例:模型」是否存在；缺省跳过校验）。 */
  modelCatalog?:
    | Pick<ModelCatalogService, "validateSpecifier" | "listCatalog">
    | undefined;
  /** 实例设置（读「用户规则」拼进系统提示词；缺省不注入）。 */
  settingsService?: Pick<SettingsService, "getInstanceSettings"> | undefined;
  /** 插件贡献的斜杠命令（只读；与实例命令合并，实例同名优先）。 */
  pluginCommands?: () => Promise<
    ReadonlyArray<{ name: string; description: string; prompt: string }>
  >;
  /**
   * 插件命令的代码处理器（Pi `registerCommand` 的 handler）：`/name 参数` 派发时
   * 真实执行；返回文本作为本轮模型输入，返回 null 时改用声明提示词。
   */
  pluginCommandExecutor?: (input: {
    name: string;
    args: string;
    runId: string;
    threadId?: string | undefined;
    instanceId?: string | undefined;
    signal?: AbortSignal | undefined;
  }) => Promise<string | null>;
  /** 插件贡献的子代理定义（Claude Code `agents/*.md`；派发时与内置定义合并）。 */
  pluginAgentDefinitions?: () => Promise<readonly PluginAgentContribution[]>;
  /** 插件 SessionStart 钩子（run 起始期执行，additionalContext 注入系统提示）。 */
  pluginHookRunner?: (input: { cwd: string; signal?: AbortSignal }) => Promise<{
    contexts: string[];
    results: PluginHookRunResult[];
  }>;
  /**
   * 插件轮次收尾钩子（Claude Code `Stop`）：turn-stopping 前执行，结果只记录。
   * 子代理轮次由调用方按 delegationDepth 跳过。
   */
  pluginStopHookRunner?: (input: {
    cwd: string;
    runId: string;
    delegationDepth: number;
  }) => Promise<{ results: PluginHookRunResult[] }>;
  /** agent 链路用量累积器（turn-stopping 结算，DEC-6）。 */
  runUsage?: RunUsageAccumulator;
  /** 内核统一工具注册表：按 run 的 preset 过滤后桥接进模型工具列表（§4.5）。 */
  tools?: ToolRegistry;
  contextHistoryArchives?: ContextHistoryArchiveBindings;
  /** 内核系统提示段注册表：run 起始期组装品牌、skills、规则与插件指导。 */
  systemPromptRegistry?: SystemPromptRegistry;
  /** 事件缝（DEC-1）：turn 收尾时发射 turn-stopping，插件据此结算。 */
  emitTurnStopping?: (payload: { runId: string }) => Promise<void>;
  /**
   * 事件缝（DEC-1）：turn 开始时发射 pre-step（waterfall），插件可改写/拒绝模型输入。
   * 返回改写后的 input（无监听器时原样返回）。
   */
  emitPreStep?: (
    payload: PreStepPayload & {
      input: string;
      runId: string;
    },
  ) => Promise<{ input: unknown }>;
  /**
   * Task使用逐调用审批；非Task按可信目标身份选择权限场景。
   */
  toolGateFor?: (
    threadId: string,
    scoped?: boolean,
    goalId?: string,
    executionMode?: ExecutionMode,
  ) => ToolGate | undefined;
  /**
   * 工具返回内容注入防护（AI 安全防护）是否开启。
   *
   * 由 agent-runs 插件接权限策略（`policy.aiSafety.injectionGuard`）。缺省不传 =
   * 关闭，与改造前一致（不声明开关就等于没有这条防护）。
   */
  toolContentGuardFor?: () => boolean;
  /**
   * 检查点钩子（checkpoints 缝，可选依赖）：轮次开始/结束时打影子 git 快照。
   * runtime 只负责在正确时机调用（beforeTurn 在流启动前、afterTurn 在收尾 finally，
   * 成功/失败/取消都走到）并兜住异常——hook 失败绝不影响 run 终态与收尾流程。
   */
  checkpointHooks?: {
    beforeTurn(ctx: {
      scope: ExecutionScopeHandle;
      actor: LocalActor;
      runId: string;
    }): Promise<TurnBoundaryCapture | undefined>;
    afterTurn(ctx: {
      scope: ExecutionScopeHandle;
      actor: LocalActor;
      runId: string;
    }): Promise<TurnBoundaryCapture | undefined>;
  };
  now?: () => string;
  runIdFactory?: () => string;
  localInstance: LocalInstanceService;
};

/**
 * 插件钩子的归一化事件名 → 运行事件公开口径。
 * 插件侧按上游生态分 turn/tool 的起点与收尾；这里映射到既有 `run.hook` 事件枚举，
 * 不新增公开事件类型（客户端按现有枚举渲染）。
 */
function pluginHookEventName(
  event: PluginHookRunResult["event"],
): "tool-start" | "tool-end" | "turn-start" | "turn-end" {
  switch (event) {
    case "tool-pre":
      return "tool-start";
    case "tool-post":
      return "tool-end";
    case "turn-stop":
      return "turn-end";
    case "turn-start":
      return "turn-start";
  }
}

function copyRunInput(input: RunCreateRequest): RunCreateRequest {
  return {
    sessionId: input.sessionId,
    conversationId: input.conversationId,
    prompt: input.prompt,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.canvasId ? { canvasId: input.canvasId } : {}),
    ...(input.attachments ? { attachments: input.attachments } : {}),
    ...(input.imageGenerationPreference
      ? { imageGenerationPreference: input.imageGenerationPreference }
      : {}),
    ...(input.videoGenerationPreference
      ? { videoGenerationPreference: input.videoGenerationPreference }
      : {}),
    ...(input.mentions ? { mentions: input.mentions } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.preset ? { preset: input.preset } : {}),
    ...(input.agentRef ? { agentRef: input.agentRef } : {}),
    ...(input.agentMentions ? { agentMentions: input.agentMentions } : {}),
  };
}

function inputMessageIdFor(run: RuntimeRunRecord): string {
  return run.inputIdentity
    ? JSON.stringify([
        "code-input",
        run.scopeHandle?.describe().taskId ?? run.sessionId,
        run.inputOrigin ?? "userInput",
        run.inputIdentity.clientId,
        run.inputIdentity.sourceCommandId,
      ])
    : JSON.stringify(["run-input", run.runId, run.inputOrigin ?? "userInput"]);
}

const unstartedTurnFacts: AgentTurnBoundaryFacts = {
  context: { status: "unavailable", reason: "turn_not_started" },
  files: { status: "unavailable", reason: "turn_not_started" },
};

export type AgentRunService = ReturnType<typeof createAgentRunService>;

/**
 * run → 后台任务注册表（DEC-15）：cancelRun 据此连带取消全部后台子代理/长命令。
 * WeakMap：注册表随 run 对象生灭，run 结束后不额外持引用。
 */

export function createAgentRunService(options: CreateAgentRuntimeOptions) {
  const completions = new Map<
    string,
    { promise: Promise<void>; finish: () => void; settled: boolean }
  >();
  const now = options.now ?? (() => new Date().toISOString());
  const runs = new Map<string, RuntimeRunRecord>();
  const runIdFactory = options.runIdFactory ?? (() => randomUUID());

  // 菜单接收命令结果。审批答复和新调用等同一轮的更新结束，再读取已生效的权限。
  async function waitForPermissionChange(runId: string) {
    const pending = runs.get(runId)?.permissionChanges;
    if (pending?.size) await Promise.allSettled(pending);
  }

  const persistBoundary = async (
    run: RuntimeRunRecord,
    phase: AgentTurnBoundaryPhase,
    facts: AgentTurnBoundaryFacts,
  ) => {
    if (
      run.scopeHandle?.role !== "main" ||
      !run.threadId ||
      !options.agentRunMetadataService?.recordTurnBoundary
    )
      return;
    run.turnBoundaryWrites ??= {};
    const writes = run.turnBoundaryWrites;
    const scope = run.scopeHandle.describe();
    writes[phase] ??= {
      persisted: false,
      boundary: {
        instanceId: scope.instanceId,
        projectId: scope.projectId,
        taskId: scope.taskId,
        taskKind: run.scopeHandle.preset,
        runId: run.runId,
        threadId: run.threadId,
        phase,
        scopeGeneration: scope.generation,
        branchGeneration: run.branchGeneration ?? null,
        inputIdentity: run.inputIdentity ? { ...run.inputIdentity } : null,
        inputOrigin: run.inputOrigin ?? "userInput",
        inputMessageId: run.operation ? null : inputMessageIdFor(run),
        ...(run.operation ? { operation: { ...run.operation } } : {}),
        ...structuredClone(facts),
      },
    };
    const write = writes[phase];
    if (write.persisted) return;
    try {
      await options.agentRunMetadataService.recordTurnBoundary(write.boundary);
      write.persisted = true;
    } catch {
      console.warn(
        `[turn-boundary] ${phase}持久边界保存失败，历史控制不可用。`,
      );
    }
  };

  const settleAcceptedCancellation = (
    run: RuntimeRunRecord,
  ): Promise<void> | undefined => {
    if (run.consumed) return;
    run.status = "canceled";
    run.acceptedCancellation ??= (async () => {
      await persistBoundary(run, "pre", unstartedTurnFacts);
      await persistBoundary(run, "post", unstartedTurnFacts);
      try {
        await updatePersistedRunStatus(
          options.agentRunMetadataService,
          run,
          "canceled",
          {
            completedAt: now(),
            stopReason: run.stopReason ?? "user_cancelled",
          },
        );
      } catch {
        console.warn("[agent-runtime] 未启动Run的取消元数据保存失败。");
      }
      completions.get(run.runId)?.finish();
    })();
    return run.acceptedCancellation;
  };

  // pre-step将指导改写交给事件监听器，无监听器时原样返回。
  const applyPreStep = async (
    input: string,
    run: RuntimeRunRecord,
  ): Promise<string> => {
    if (!options.emitPreStep) {
      return input;
    }
    const scope = run.scopeHandle?.describe();
    const result = await options.emitPreStep({
      input,
      runId: run.runId,
      preset: resolvePresetForRun(run),
      ...(run.executionMode ? { executionMode: run.executionMode } : {}),
      ...(run.threadId ? { threadId: run.threadId } : {}),
      ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      ...(scope ? { instanceId: scope.instanceId, taskId: scope.taskId } : {}),
    });
    return typeof result.input === "string" ? result.input : input;
  };

  const persistenceService =
    options.agentPersistenceService ?? createAgentPersistenceService({});

  const service = {
    ...(options.defaultHarnessId
      ? { defaultHarnessId: options.defaultHarnessId }
      : {}),
    async getContextBranchPreparation(
      targetThreadId: string,
      instanceId?: string,
    ) {
      if (!options.contextBranchProvider?.preparation)
        throw new Error("当前Agent未装配持久原生准备查询能力。");
      return options.contextBranchProvider.preparation(
        targetThreadId,
        instanceId,
      );
    },
    canCloneContextBranches(): boolean {
      return options.contextBranchProvider !== undefined;
    },
    canCloneContextHistoryBranches(): boolean {
      return options.contextBranchProvider?.cloneHistory !== undefined;
    },
    async cloneContextHistoryBranch(
      input: import("./context-history.js").AgentContextBranchHistoryCloneInput,
    ) {
      if (!options.contextBranchProvider?.cloneHistory)
        throw new Error("当前Agent未装配独立历史边界映射能力。");
      return options.contextBranchProvider.cloneHistory(input);
    },
    async cloneContextBranch(input: AgentContextBranchCloneInput) {
      if (!options.contextBranchProvider)
        throw new Error("当前Agent未装配上下文分支能力。");
      return options.contextBranchProvider.clone(input);
    },
    async discardContextBranch(input: AgentContextBranchTargetInput) {
      if (!options.contextBranchProvider)
        throw new Error("当前Agent未装配上下文分支能力。");
      await options.contextBranchProvider.discard(input);
    },
    async releaseContextBranch(
      input: AgentContextBranchTargetInput,
    ): Promise<void> {
      if (!options.contextBranchProvider)
        throw new Error("当前Agent未装配上下文分支能力。");
      await options.contextBranchProvider.release(input);
    },
    cancelRun(
      runId: string,
      reason: RunCancellationReason = "user_cancelled",
    ): RunCancelResponse | null {
      const run = runs.get(runId);
      if (!run) {
        return null;
      }

      if (!run.controller.signal.aborted) {
        run.stopReason ??= reason;
        run.controller.abort(run.stopReason);
      }
      // 后台任务连带取消（DEC-15）：abort 回调联动各子代理/长命令的中止信号

      run.status = "canceled";
      void settleAcceptedCancellation(run);
      return {
        runId,
        status: "canceled",
      };
    },

    createRun(
      input: RunCreateRequest,
      runOptions?: {
        /** 已鉴权的原输入身份；retry须回指原client/sourceCommand，不能用新runId代替。 */
        inputIdentity?: { clientId: string; sourceCommandId: string };
        inputOrigin?: "userInput" | "backgroundResult" | "controlOperation";
        /** 仅由持久目标属主确认，不从公开Run请求读取。 */
        goalId?: string;
        /** 接纳时冻结的执行方式；缺省由 pre-step/工具门读回线程持久值。 */
        executionMode?: ExecutionMode;
        operation?: { kind: "compact" };
        /** 持久命令已铸造的运行身份；恢复/去重不得再次生成另一轮 run。 */
        runId?: string;
        actor?: LocalActor;
        model?: string;
        modelInvocation?: ModelInvocationSnapshot;
        codeInputs?: TrustedCodeInput[];
        scopeHandle?: ExecutionScopeHandle;
        workContext?: protocol.ConversationWorkContext;
        frozenContributions?: ToolContributionSnapshot;
        /** 沙箱目录名用的 id（画布 UUID）；缺省回落到 canvasId。 */
        sandboxScopeId?: string;
        threadId?: string;
        eventSink?: (event: StreamEvent) => Promise<void>;
        terminalPersistence?: "host";
        delegationDepth?: number;
        roleInstructions?: string;
        /** 子智能体（用户自定义）的工具白名单/黑名单；缺省不限制。 */
        toolAllowlist?: readonly string[];
        toolDenylist?: readonly string[];
        /** 自定义智能体显式关闭实例级默认 AGENTS.md 注入。 */
        omitInstanceInstructions?: boolean;
        approvalCeiling?: import("../features/permissions/approval-types.js").CodeApprovalMode;
        /** 会话级或群聊派发指定的 Harness 驱动 / `<providerId>:<agentId>` 标识。 */
        harnessId?: string;
        /** 群聊发言者身份，写入产出的消息流事件。 */
        sender?: import("@kenfutwork/shared").MessageSender;
      },
    ): RunCreateResponse {
      if (!runOptions?.actor) throw new Error("运行缺少可信的本地实例身份。");
      if (
        runOptions.terminalPersistence === "host" &&
        (!runOptions.scopeHandle || !runOptions.eventSink)
      )
        throw new Error("宿主结算缺少真实任务或持久事件入口。");
      const actor: LocalActor = Object.freeze({
        instanceId: runOptions.actor.instanceId,
        accessClientId: runOptions.actor.accessClientId,
      });
      // 新工作由传输/命令准入把关；已受理队列、子代理和后台结果在维护期间继续收尾。
      if (
        runOptions.scopeHandle &&
        runOptions.scopeHandle.describe().instanceId !== actor.instanceId
      )
        throw new Error("运行身份与 Task 执行作用域不属于同一本地实例。");
      const runId = runOptions?.runId ?? runIdFactory();
      const runInput = copyRunInput(input);
      let finish!: () => void;
      const completion = {
        promise: new Promise<void>((resolve) => {
          finish = resolve;
        }),
        finish: () => {
          completion.settled = true;
          finish();
        },
        settled: false,
      };
      completions.set(runId, completion);

      runs.set(runId, {
        ...runInput,
        ...(runOptions?.operation
          ? { operation: { ...runOptions.operation } }
          : {}),
        ...(runOptions?.inputIdentity
          ? { inputIdentity: { ...runOptions.inputIdentity } }
          : {}),
        ...(runOptions?.inputOrigin
          ? { inputOrigin: runOptions.inputOrigin }
          : {}),
        actor,
        terminalPersistence: runOptions.terminalPersistence ?? "runtime",
        consumed: false,
        controller: new AbortController(),
        publishedToolFacts: new WeakSet<StreamEvent>(),
        ...(runOptions?.model ? { modelOverride: runOptions.model } : {}),
        ...(runOptions?.modelInvocation
          ? { modelInvocation: structuredClone(runOptions.modelInvocation) }
          : {}),
        ...(runOptions?.codeInputs
          ? { codeInputs: structuredClone(runOptions.codeInputs) }
          : {}),
        ...(runOptions?.scopeHandle
          ? { scopeHandle: runOptions.scopeHandle }
          : {}),
        ...(runOptions?.workContext
          ? { workContext: structuredClone(runOptions.workContext) }
          : {}),
        ...(runOptions?.frozenContributions
          ? {
              frozenContributions: structuredClone(
                runOptions.frozenContributions,
              ),
            }
          : {}),
        ...(runOptions?.sandboxScopeId
          ? { sandboxScopeId: runOptions.sandboxScopeId }
          : {}),
        ...(runOptions?.threadId ? { threadId: runOptions.threadId } : {}),
        ...(runOptions?.goalId ? { goalId: runOptions.goalId } : {}),
        ...(runOptions?.executionMode
          ? { executionMode: runOptions.executionMode }
          : {}),
        ...(runOptions?.eventSink ? { eventSink: runOptions.eventSink } : {}),
        ...(runOptions?.delegationDepth !== undefined
          ? { delegationDepth: runOptions.delegationDepth }
          : {}),
        ...(runOptions?.harnessId || input.agentRef
          ? { harnessId: (runOptions?.harnessId ?? input.agentRef)!.trim() }
          : {}),
        ...(runOptions?.sender ? { sender: runOptions.sender } : {}),
        ...(runOptions?.roleInstructions
          ? { roleInstructions: runOptions.roleInstructions }
          : {}),
        ...(runOptions?.toolAllowlist
          ? { toolAllowlist: [...runOptions.toolAllowlist] }
          : {}),
        ...(runOptions?.toolDenylist
          ? { toolDenylist: [...runOptions.toolDenylist] }
          : {}),
        ...(runOptions?.omitInstanceInstructions
          ? { omitInstanceInstructions: true }
          : {}),
        ...(runOptions?.approvalCeiling
          ? { approvalCeiling: runOptions.approvalCeiling }
          : {}),
        runId,
        status: "accepted",
      });

      return {
        conversationId: input.conversationId,
        runId,
        sessionId: input.sessionId,
        status: "accepted",
      };
    },

    hasRun(runId: string) {
      return runs.has(runId);
    },
    waitForPermissionChange,
    async applyPermissionChange<T>(
      runId: string | null,
      change: Promise<T>,
    ): Promise<T> {
      const run = runId && runs.get(runId);
      if (!run) return change;
      run.permissionChanges ??= new Set();
      run.permissionChanges.add(change);
      try {
        return await change;
      } finally {
        run.permissionChanges.delete(change);
      }
    },
    getRunIdentity(runId: string) {
      const run = runs.get(runId);
      if (!run) return null;
      return {
        instanceId: run.actor.instanceId,
        ...(run.scopeHandle
          ? { taskId: run.scopeHandle.describe().taskId }
          : {}),
        preset: resolvePresetForRun(run),
      };
    },

    activeRunCount(): number {
      return [...runs.values()].filter(
        (run) => !completions.get(run.runId)?.settled,
      ).length;
    },

    hasActiveRunForTask(taskId: string): boolean {
      return [...runs.values()].some(
        (run) =>
          run.scopeHandle?.describe().taskId === taskId &&
          !completions.get(run.runId)?.settled,
      );
    },
    async cancelRunAndWait(runId: string): Promise<void> {
      const run = runs.get(runId);
      if (!run) return;
      run.stopReason ??= "user_cancelled";
      run.controller.abort(run.stopReason);
      const completion = completions.get(runId);
      await settleAcceptedCancellation(run);
      await completion?.promise;
    },
    async cancelTaskRuns(taskId: string): Promise<void> {
      const waits: Promise<void>[] = [];
      for (const run of runs.values()) {
        if (run.scopeHandle?.describe().taskId !== taskId) continue;
        run.stopReason ??= "task_stopped";
        run.controller.abort(run.stopReason);
        const completion = completions.get(run.runId);
        const accepted = settleAcceptedCancellation(run);
        if (accepted) waits.push(accepted);
        if (completion) waits.push(completion.promise);
      }
      await Promise.all(waits);
    },

    async cancelRunsForConversation(conversationId: string): Promise<void> {
      const waits: Promise<void>[] = [];
      for (const run of runs.values()) {
        if (
          run.conversationId !== conversationId &&
          run.sessionId !== conversationId
        )
          continue;
        run.stopReason ??= "user_cancelled";
        run.controller.abort(run.stopReason);
        const completion = completions.get(run.runId);
        const accepted = settleAcceptedCancellation(run);
        if (accepted) waits.push(accepted);
        if (completion) waits.push(completion.promise);
      }
      await Promise.all(waits);
    },

    async stopAllRuns(
      reason: RunCancellationReason = "host_shutdown",
    ): Promise<void> {
      const waits: Promise<void>[] = [];
      for (const run of runs.values()) {
        if (completions.get(run.runId)?.settled) continue;
        run.stopReason ??= reason;
        run.controller.abort(run.stopReason);
        const accepted = settleAcceptedCancellation(run);
        if (accepted) waits.push(accepted);
        const completion = completions.get(run.runId);
        if (completion) waits.push(completion.promise);
      }
      await Promise.all(waits);
    },

    /**
     * 该画布是否还有在途 run（accepted/running）：恢复路由的守卫用——run 还在
     * 写工作目录时不允许回滚，否则恢复会把正在产出的文件冲掉。
     * 画布命中两分支：run.canvasId（客户端发来的作用域）或 sandboxScopeId
     * （服务端解析出的沙箱画布，见 createRun 的 runOptions）。
     */
    hasActiveRunForCanvas(canvasId: string): boolean {
      for (const run of runs.values()) {
        if (run.status !== "accepted" && run.status !== "running") {
          continue;
        }
        if (run.canvasId === canvasId || run.sandboxScopeId === canvasId) {
          return true;
        }
      }
      return false;
    },

    async *streamRun(runId: string): AsyncGenerator<StreamEvent> {
      const run = runs.get(runId);
      if (!run) {
        throw new Error(`Run not found: ${runId}`);
      }

      if (run.controller.signal.aborted) {
        await run.acceptedCancellation;
        run.status = "canceled";
        yield {
          type: "run.canceled",
          runId,
          timestamp: now(),
          stopReason: run.stopReason ?? "user_cancelled",
        };
        return;
      }

      run.status = "running";

      const rlog = createPipelineLogger("runtime", { runId });

      try {
        await options.localInstance.resolve(run.actor);
        await updatePersistedRunStatus(
          options.agentRunMetadataService,
          run,
          "running",
        );
      } catch (error) {
        const failedEvent = toFailedEvent(runId, now, error);
        run.status = "failed";
        yield failedEvent;
        return;
      }

      let eventStore: AgentEventStore;
      const persistence = persistenceService;
      try {
        eventStore = await persistence.eventStoreFor(run.actor.instanceId);
        // 续跑前先读取会话树的活跃分支指针，确保新消息与事件写入用户切换后的目标分支。
        if (
          run.threadId &&
          (!run.scopeHandle || run.scopeHandle.role === "main") &&
          eventStore.resolveActiveBranchId
        ) {
          const activeBranchId = await eventStore.resolveActiveBranchId(
            run.threadId,
          );
          if (activeBranchId && activeBranchId !== run.threadId) {
            // 若已装配运行元数据服务，先原子同步 chat_sessions / agent_runs 的线程指针，
            // 确保后续 turn boundary 落库一致；若目标分支仍绑定另一独立活跃会话则不写回。
            const rebound = options.agentRunMetadataService?.rebindRunThread
              ? await options.agentRunMetadataService.rebindRunThread({
                  instanceId: run.actor.instanceId,
                  runId: run.runId,
                  sessionId: run.sessionId,
                  expectedThreadId: run.threadId,
                  targetThreadId: activeBranchId,
                })
              : true;
            if (rebound) {
              run.threadId = activeBranchId;
            }
          }
        }
        rlog.lap("persistence_init", { threadId: run.threadId ?? null });
      } catch (error) {
        const failedEvent = toSessionPersistenceFailedEvent(runId, now, error);
        run.status = "failed";
        await updatePersistedRunFailure(
          options.agentRunMetadataService,
          run,
          failedEvent,
        );
        yield failedEvent;
        return;
      }

      // Build submitImageJob / submitVideoJob closures for async jobs via PGMQ
      let submitImageJob: SubmitImageJobFn | undefined;
      let submitVideoJob: SubmitVideoJobFn | undefined;
      if (options.jobService) {
        const jobSvc = options.jobService;
        const actor = run.actor;
        const canvasId = run.canvasId;
        const sessionId = run.sessionId;
        const runId = run.runId;
        const cancelMediaWait = async (jobId: string) => {
          if (run.stopReason !== "host_shutdown")
            await jobSvc.cancelJob(actor, jobId).catch(() => {});
          throw new OwnedToolInterruption();
        };
        const readMediaWait = async (jobId: string) => {
          if (run.controller.signal.aborted) await cancelMediaWait(jobId);
          const read = await readAcceptedMediaJob(jobSvc, jobId);
          if (run.controller.signal.aborted) await cancelMediaWait(jobId);
          return read;
        };
        const generationOrigin = () => {
          const scope = run.scopeHandle?.describe();
          if (!scope) return run.projectId ? { projectId: run.projectId } : {};
          if (typeof run.branchGeneration !== "number")
            throw new Error("本轮Task授权信息缺失，请重新开启会话。");
          return {
            runId,
            projectId: scope.projectId,
            expectedScopeGeneration: scope.generation,
            expectedBranchGeneration: run.branchGeneration,
          };
        };

        submitImageJob = async (input) => {
          const targetCanvasId = input.canvasId ?? canvasId;
          const jobT0 = Date.now();
          const jobLap = (label: string, extra?: Record<string, unknown>) => {
            console.log(
              `[submitImageJob] ${label} +${Date.now() - jobT0}ms`,
              extra ? JSON.stringify(extra) : "",
            );
          };

          await options.localInstance.resolve(actor);
          const selected = parseInstanceSpecifier(input.model);
          if (!selected) throw new Error("请从本地供应商目录选择图像模型。");

          const job = await jobSvc.createJob(actor, {
            ...generationOrigin(),
            ...(targetCanvasId ? { canvasId: targetCanvasId } : {}),
            ...(sessionId ? { sessionId } : {}),
            jobType: "image_generation",
            payload: {
              prompt: input.prompt,
              title: input.title,
              model: selected.model,
              provider_instance_id: selected.instanceId,
              aspect_ratio: input.aspectRatio,
              ...(input.quality ? { quality: input.quality } : {}),
              ...(input.outputFormat
                ? { output_format: input.outputFormat }
                : {}),
              ...(input.inputImages ? { input_images: input.inputImages } : {}),
              ...(input.generatorId ? { generator_id: input.generatorId } : {}),
              ...(input.placementX != null && input.placementY != null
                ? {
                    placement: {
                      x: input.placementX,
                      y: input.placementY,
                      width: input.placementWidth ?? 512,
                      height: input.placementHeight ?? 512,
                    },
                  }
                : {}),
            },
          });

          jobLap("job_created", {
            jobId: job.id,
            sessionId,
            runId,
          });

          // Poll until terminal state
          // Worker image VT=120s, but Replicate calls can take 100s+ plus queue delay.
          const POLL_INTERVAL = 2000;
          const MAX_WAIT = 240_000; // 4 minutes
          const start = Date.now();
          let pollCount = 0;

          while (Date.now() - start < MAX_WAIT) {
            await delay(POLL_INTERVAL);
            pollCount++;

            const read = await readMediaWait(job.id);
            if ("issue" in read) {
              jobLap("job_poll_done", { pollCount, status: read.issue.kind });
              return { jobId: job.id, issue: read.issue };
            }
            const current = read.job;

            if (current.status === "succeeded" && current.result) {
              const result = current.result as {
                element_id?: string;
                signed_url?: string;
                object_path?: string;
                asset_id?: string;
                width?: number;
                height?: number;
                mime_type?: string;
              };
              jobLap("job_poll_done", { pollCount, status: "succeeded" });

              // The worker publishes once against the frozen document target.
              const elementId = result.element_id;
              if (targetCanvasId && elementId) {
                options.connectionManager?.pushToCanvas(targetCanvasId, {
                  type: "canvas.sync",
                  runId,
                  timestamp: new Date().toISOString(),
                });
              }

              return {
                jobId: job.id,
                ...(result.asset_id ? { assetId: result.asset_id } : {}),
                ...(elementId != null ? { elementId } : {}),
                imageUrl: result.signed_url ?? "",
                ...(typeof result.width === "number"
                  ? { width: result.width }
                  : {}),
                ...(typeof result.height === "number"
                  ? { height: result.height }
                  : {}),
                mimeType: result.mime_type ?? "image/png",
              };
            }
          }

          jobLap("job_poll_done", { pollCount, status: "timeout" });
          return {
            jobId: job.id,
            issue: { kind: "waiting" },
          };
        };

        submitVideoJob = async (input) => {
          const targetCanvasId = input.canvasId ?? canvasId;
          const jobT0 = Date.now();
          const jobLap = (label: string, extra?: Record<string, unknown>) => {
            console.log(
              `[submitVideoJob] ${label} +${Date.now() - jobT0}ms`,
              extra ? JSON.stringify(extra) : "",
            );
          };

          await options.localInstance.resolve(actor);
          const selected = parseInstanceSpecifier(input.model);
          if (!selected) throw new Error("请从本地供应商目录选择视频模型。");

          const job = await jobSvc.createJob(actor, {
            ...generationOrigin(),
            ...(targetCanvasId ? { canvasId: targetCanvasId } : {}),
            ...(sessionId ? { sessionId } : {}),
            jobType: "video_generation",
            payload: {
              prompt: input.prompt,
              ...(input.title ? { title: input.title } : {}),
              model: selected.model,
              provider_instance_id: selected.instanceId,
              ...(input.duration != null ? { duration: input.duration } : {}),
              ...(input.resolution ? { resolution: input.resolution } : {}),
              ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
              ...(input.inputImages ? { input_images: input.inputImages } : {}),
              ...(input.inputVideo ? { input_video: input.inputVideo } : {}),
              ...(input.enableAudio != null
                ? { enable_audio: input.enableAudio }
                : {}),
              ...(input.generatorId ? { generator_id: input.generatorId } : {}),
              ...(input.placementX != null && input.placementY != null
                ? {
                    placement: {
                      x: input.placementX,
                      y: input.placementY,
                      width: input.placementWidth ?? 640,
                      height: input.placementHeight ?? 360,
                    },
                  }
                : {}),
            },
          });

          jobLap("job_created", {
            jobId: job.id,
            sessionId,
            runId,
          });

          // Poll until terminal state — video generation is slower.
          // Google Vertex Veo can take 300-500s; 600s gives enough headroom
          // to avoid poll timeout while worker is still processing.
          const POLL_INTERVAL = 3000;
          const MAX_WAIT = 600_000; // 10 minutes
          const start = Date.now();
          let pollCount = 0;

          while (Date.now() - start < MAX_WAIT) {
            await delay(POLL_INTERVAL);
            pollCount++;

            const read = await readMediaWait(job.id);
            if ("issue" in read) {
              jobLap("job_poll_done", { pollCount, status: read.issue.kind });
              return { jobId: job.id, issue: read.issue };
            }
            const current = read.job;

            if (current.status === "succeeded" && current.result) {
              const result = current.result as {
                element_id?: string;
                signed_url?: string;
                duration_seconds?: number;
                asset_id?: string;
                width?: number;
                height?: number;
                mime_type?: string;
              };
              jobLap("job_poll_done", { pollCount, status: "succeeded" });

              const elementId = result.element_id;
              if (targetCanvasId && elementId) {
                options.connectionManager?.pushToCanvas(targetCanvasId, {
                  type: "canvas.sync",
                  runId,
                  timestamp: new Date().toISOString(),
                });
              }

              return {
                jobId: job.id,
                ...(elementId != null ? { elementId } : {}),
                videoUrl: result.signed_url ?? "",
                ...(result.asset_id ? { assetId: result.asset_id } : {}),
                ...(typeof result.width === "number"
                  ? { width: result.width }
                  : {}),
                ...(typeof result.height === "number"
                  ? { height: result.height }
                  : {}),
                mimeType: result.mime_type ?? "video/mp4",
                ...(result.duration_seconds != null
                  ? { durationSeconds: result.duration_seconds }
                  : {}),
              };
            }
          }

          jobLap("job_poll_done", { pollCount, status: "timeout" });
          return {
            jobId: job.id,
            issue: { kind: "waiting" },
          };
        };
      }

      // Code uses the trusted Task workspace; only Design stages a Store route.
      let instanceSkills: InstanceSkillEntry[] = [];
      try {
        if (run.scopeHandle) {
          const { instanceSkillsByInstanceLoader } = options;
          if (instanceSkillsByInstanceLoader) {
            instanceSkills = await instanceSkillsByInstanceLoader(
              run.actor.instanceId,
              run.scopeHandle.describe().projectId,
            );
            rlog.lap("workspace_skills_loaded", {
              count: instanceSkills.length,
            });
          }
        } else if (run.canvasId && options.instanceSkillsLoader) {
          const { instanceSkillsLoader } = options;
          instanceSkills = await instanceSkillsLoader(
            run.actor.instanceId,
            run.canvasId,
          );
          rlog.lap("workspace_skills_loaded", {
            count: instanceSkills.length,
          });
        }
      } catch (err) {
        // Non-fatal: agent runs without workspace skills
        console.warn("[runtime] Failed to load workspace skills:", err);
      }

      // Create backend — production uses StateBackend (no local shell).
      const backendCanvasId = run.scopeHandle
        ? undefined
        : (run.sandboxScopeId ?? run.canvasId);
      // Design 项目可绑定本机目录；Code 直接使用可信 Task 的 scopeHandle。
      // 读不到就照旧回沙箱目录——绑定是增强，不是 run 的前置条件。
      const boundWorkDir =
        backendCanvasId && options.projectWorkDirLoader
          ? await options
              .projectWorkDirLoader(run.actor.instanceId, backendCanvasId)
              .catch(() => null)
          : null;
      const scopedBackend = run.scopeHandle;
      const backendResult = scopedBackend
        ? {
            factory: () => scopedBackend.backend,
            sandboxDir: scopedBackend.describe().rootDirectory,
            ephemeral: false,
          }
        : createAgentBackend(
            withBoundWorkDir(options.env, backendCanvasId, boundWorkDir),
            backendCanvasId,
            { hasInstanceSkills: instanceSkills.length > 0 },
          );

      /**
       * 自动压缩的两个运行期值，声明在**装配块之外**：触发线在装配期算（要读模型目录与设置），
       * 事件检测在流式适配期用（同一个口径）——两个块是兄弟，必须看到同一份。
       */
      let autoCompactEnabled = true;
      let compactionRetention: CompactionRetention = {
        compactKeepMessages: AGENT_GOVERNANCE_DEFAULTS.compactKeepMessages,
        compactFallbackKeepMessages:
          AGENT_GOVERNANCE_DEFAULTS.compactFallbackKeepMessages,
      };
      let codeInputLimits: FileLimits = AGENT_GOVERNANCE_DEFAULTS;
      let executionPrompt = run.prompt;
      let modelCapabilities = { image: false, pdf: false };
      let autoCompact: CompactionPlan | undefined;
      let manualCompactPlan: CompactionPlan | undefined;
      /** 用户钩子（R5-2）：回合起止与工具起止都跑；都是旁路。 */
      let hookCommands: Record<HookEvent, string[]> = {
        "turn-start": [],
        "turn-end": [],
        "tool-start": [],
        "tool-end": [],
        "tool-failed": [],
      };
      let hookShell: InstanceSettings["terminalShell"] | undefined;
      let processLimits: ProcessLimits = {
        maxOutputBytes: AGENT_GOVERNANCE_DEFAULTS.processMaxOutputBytes,
        previewMaxChars: AGENT_GOVERNANCE_DEFAULTS.processPreviewMaxChars,
        yieldMs: AGENT_GOVERNANCE_DEFAULTS.processYieldMs,
        killGraceMs: AGENT_GOVERNANCE_DEFAULTS.processKillGraceMs,
      };
      /** 后台任务并发上限（DEC-15/18）：治理设置读侧已钳回护栏。 */
      let settingsForRun: InstanceSettings | null = null;
      let governanceConcurrency: number =
        AGENT_GOVERNANCE_DEFAULTS.subagentMaxConcurrency;
      /** LLM 请求级重试（DEC-18）：治理设置读侧已钳回护栏。 */
      let governanceLlmRetry: { maxAttempts: number; infinite: boolean } = {
        maxAttempts: AGENT_GOVERNANCE_DEFAULTS.llmRequestMaxRetries,
        infinite: AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry,
      };
      /** Code 长命令超时（DEC-18）。 */
      let governanceExecuteTimeoutMs: number =
        AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs;
      let governanceStreamIdleTimeoutMs: number =
        options.env.agentGovernance?.agentStreamIdleTimeoutMs ??
        AGENT_GOVERNANCE_DEFAULTS.agentStreamIdleTimeoutMs;
      /** 发给模型时保留的最近图片张数（DEC-18）。 */
      let contextKeepRecentImages: number =
        AGENT_GOVERNANCE_DEFAULTS.contextKeepRecentImages;
      /** 超大工具输出外置的阈值与单文件上限（DEC-18）。 */
      let governanceToolResultOffload: {
        maxChars: number;
        maxBytes: number;
      } = {
        maxChars: AGENT_GOVERNANCE_DEFAULTS.toolResultOffloadMaxChars,
        maxBytes: AGENT_GOVERNANCE_DEFAULTS.toolResultOffloadMaxBytes,
      };
      let toolResultOffloadBinding:
        | { writer: ToolResultOffloadWriter; maxChars: number }
        | undefined;
      /** 旧工具结果折叠：只改请求副本，最近若干条保留原文（DEC-18）。 */
      let governanceToolResultPrune: {
        thresholdChars: number;
        keepRecentResults: number;
      } = {
        thresholdChars: AGENT_GOVERNANCE_DEFAULTS.toolResultPruneThresholdChars,
        keepRecentResults: AGENT_GOVERNANCE_DEFAULTS.toolResultPruneKeepRecent,
      };
      /** 统一后台任务注册表（DEC-15）：设置读取后创建；取消/收尾经它连带清理。 */
      let taskWorkContext: TaskWorkContext | undefined;
      let leaveForeground: (() => Promise<void>) | undefined;
      let agent: AgentProviderSession | undefined;
      let releaseHistory: (() => void) | undefined;
      let toolReceipts:
        | ReturnType<typeof createToolExecutionReceipts>
        | undefined;
      const publishedToolFacts = run.publishedToolFacts;
      let providerContext: AgentProviderContext;
      const attachmentDataMap: Record<string, string> = {};
      /** 捕获被跳过的原因每个 Run 只报一次，避免逐轮刷屏。 */
      let captureSkipReported = false;
      const captureBoundary = async (phase: AgentTurnBoundaryPhase) => {
        if (run.scopeHandle?.role !== "main") {
          // 这条早退同样是静默的：非 main 角色（子代理/worker）不产检查点属于设计，
          // 但「主 Run 的 scopeHandle 角色不是 main」就是装配错误，外部只会看到
          // checkpoints 恒空。所以第一次遇到时把角色与 Run 说出来。
          if (!captureSkipReported) {
            captureSkipReported = true;
            console.warn(
              `[turn-boundary] 跳过文件边界捕获：scopeHandle 角色是 ${run.scopeHandle?.role ?? "（无 scopeHandle）"} 而非 main，run=${runId}`,
            );
          }
          return;
        }
        const scope = run.scopeHandle;
        const actor = taskWorkContext?.actor;
        const hook =
          phase === "pre"
            ? options.checkpointHooks?.beforeTurn
            : options.checkpointHooks?.afterTurn;
        // 缺 hook 或缺 actor 时 captureFiles 是 undefined，边界会被记成
        // not_supported——不抛错、不打日志，表现就是「checkpoints 永远空」。
        // 打包态冒烟曾卡在这里 300s 无任何线索，所以这条必须说出来（每个 Run 只说一次）。
        if ((!hook || !actor) && !captureSkipReported) {
          captureSkipReported = true;
          console.warn(
            `[turn-boundary] 文件边界捕获被跳过：${!hook ? "checkpointHooks 未装配" : "TaskWork actor 缺失"}——本 Run 不会产出 shadow checkpoint`,
          );
        }
        const facts = await captureAgentTurnBoundaryFacts({
          contextHistory: agent?.contextHistory,
          threadId: run.threadId,
          captureFiles:
            hook && actor ? () => hook({ scope, actor, runId }) : undefined,
        });
        await persistBoundary(run, phase, facts);
      };

      /**
       * 钩子执行器：按事件取命令，逐条跑，结果逐条发 `run.hook`。
       *
       * 回合结束点在收尾阶段执行，此时控制器可能已被停止；不把停止信号接进去，
       * 否则「取消也要跑」的终点钩子会被立刻打断。工具与回合起点仍随本轮停止。
       */
      const runHookEvent = async function* (
        event: HookEvent,
      ): AsyncGenerator<StreamEvent> {
        const commands = hookCommands[event];
        if (commands.length === 0 || !backendResult.sandboxDir) return;
        for (const hook of await runHooks({
          event,
          commands,
          cwd: backendResult.sandboxDir,
          timeoutMs: governanceExecuteTimeoutMs,
          previewMaxChars: processLimits.previewMaxChars,
          ...(run.scopeHandle
            ? {
                runCommand: options.processSandbox
                  ? createScopedHookCommand({
                      sandbox: options.processSandbox,
                      scope: run.scopeHandle,
                      runId,
                      event,
                      limits: processLimits,
                      ...(event === "turn-end"
                        ? {}
                        : { signal: run.controller.signal }),
                    })
                  : async () => {
                      throw new Error("Code 钩子执行器不可用，拒绝裸跑。");
                    },
              }
            : {}),
          ...(hookShell ? { shell: hookShell } : {}),
        })) {
          yield {
            type: "run.hook" as const,
            runId,
            ...hook,
            timestamp: now(),
          };
        }
      };

      try {
        /** 被拒工具调用的记账（含连续拒绝计数）；门存在时才有值。 */
        let denialTracker:
          | ReturnType<typeof createToolDenialTracker>
          | undefined;
        let requestedHarnessId: string | undefined;
        let pluggedProvider: AgentRuntimeProvider | undefined;
        try {
          let deferredModelError: unknown;
          let resolvedModel = options.model;
          if (
            run.modelOverride &&
            options.modelProviders &&
            parseInstanceSpecifier(run.modelOverride)
          ) {
            try {
              const execution = await resolveInstanceModelExecution({
                actor: run.actor,
                specifier: run.modelOverride,
                invocation: run.modelInvocation,
                providers: options.modelProviders,
                catalog: options.modelCatalog,
                headers: { sessionId: run.sessionId, threadId: run.threadId },
              });
              resolvedModel = execution.model;
              run.usageMeta = {
                provider: execution.owner.provider,
                model: execution.owner.model,
                ...(execution.owner.providerInstanceId
                  ? { providerInstanceId: execution.owner.providerInstanceId }
                  : {}),
              };
              modelCapabilities = execution.capabilities;
            } catch (modelError) {
              // 待确认最终 Harness 驱动后再决定是否抛出：外部 CLI 原生登录不依赖宿主 BYOK 凭据。
              deferredModelError = modelError;
            }
          } else if (resolvedModel) {
            run.usageMeta = {
              provider: resolvedModel.protocol,
              model: resolvedModel.model,
            };
          }
          // Build persistImage closure over the blob seam. 上传发生在真正生成图片时。
          let persistImage:
            | ((url: string, mime: string, prompt: string) => Promise<string>)
            | undefined;
          const blob = options.blob;
          if (blob) {
            persistImage = async (sourceUrl, mimeType, prompt) => {
              const response = await fetch(sourceUrl);
              if (!response.ok)
                throw new Error(`Download failed: ${response.status}`);
              const buffer = Buffer.from(await response.arrayBuffer());
              const ext = mimeType === "image/webp" ? "webp" : "png";
              const slug = prompt
                .slice(0, 40)
                .replace(/[^a-zA-Z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
              const fileName = `gen-${slug}-${Date.now()}.${ext}`;

              const { instanceId } = await options.localInstance.resolve(
                run.actor,
              );
              const objectPath = `${instanceId}/${Date.now()}-${fileName}`;

              const assetBucket = blob.bucket("project-assets");
              await assetBucket.upload(objectPath, buffer, {
                contentType: mimeType,
                upsert: false,
              });

              // 公开性由存储侧回答（实测 project-assets 可能非公开）
              return assetBucket.resolveUrl(objectPath);
            };
          }

          // Resolve brand kit ID from canvas to project (single JOIN, workspace-scoped)
          let brandKitId: string | null = run.workContext?.brandKitId ?? null;
          if (!run.workContext && run.canvasId && options.canvasRepository) {
            const canvasWorkspace = await options.localInstance
              ?.resolve(run.actor)
              .catch(() => null);
            if (canvasWorkspace) {
              brandKitId = await options.canvasRepository
                .findProjectBrandKitId(canvasWorkspace.instanceId, run.canvasId)
                .catch(() => null);
            }
          }

          rlog.lap("brand_kit_resolved");

          // Pre-write workspace skill SKILL.md files AND associated files
          // (scripts/, references/, assets/) into the Store so the agent can
          // read_file them via the /workspace-skills/ route.
          const store = persistence.kvStore;
          if (
            !run.scopeHandle &&
            instanceSkills.length > 0 &&
            store &&
            run.canvasId
          ) {
            const storeNamespace = [
              "projects",
              run.canvasId,
              "workspace-skills",
            ];
            const now_ = new Date().toISOString();

            const writeOps: Promise<void>[] = [];
            for (const skill of instanceSkills) {
              // Write SKILL.md
              writeOps.push(
                store.put(storeNamespace, `/${skill.name}/SKILL.md`, {
                  content: skill.content.split("\n"),
                  created_at: now_,
                  modified_at: now_,
                }),
              );
              // Write associated files (scripts/, references/, assets/)
              for (const file of skill.files) {
                writeOps.push(
                  store.put(storeNamespace, `/${skill.name}/${file.path}`, {
                    content: file.content.split("\n"),
                    created_at: now_,
                    modified_at: now_,
                  }),
                );
              }
            }

            await Promise.all(writeOps);
            const totalFiles = instanceSkills.reduce(
              (sum, s) => sum + s.files.length,
              0,
            );
            rlog.lap("workspace_skills_stored", {
              count: instanceSkills.length,
              files: totalFiles,
            });
          }

          const preset = resolvePresetForRun(run);

          // Task权限由作用域和逐调用审批持有；执行方式硬约束与线程权限在此合流。
          const baseToolGate =
            run.threadId && options.toolGateFor
              ? options.toolGateFor(
                  run.threadId,
                  !!run.scopeHandle,
                  run.goalId,
                  run.executionMode,
                )
              : undefined;
          // 自定义智能体的工具清单再叠一层：模型清单已过滤，这里兜住线程历史里
          // 复述旧工具名的调用，拒绝理由对模型可读。
          const toolGate =
            run.toolAllowlist || run.toolDenylist
              ? (toolName: string, detail?: { subagentReadOnly?: boolean }) =>
                  !toolAllowedForRun(run, toolName)
                    ? ({
                        allowed: false,
                        reason: `该智能体未配置工具 ${toolName}。`,
                      } as const)
                    : (baseToolGate?.(toolName, detail) ?? { allowed: true })
              : baseToolGate;
          // 被拒调用的可见性与有界失败：门只做判定，记账与中止由运行时负责
          // （只有它拿得到 runId/时间戳/abort 控制器）
          denialTracker = toolGate ? createToolDenialTracker() : undefined;
          const toolGateHooks: ToolGateHooks | undefined = denialTracker
            ? {
                onAllowed: (toolName) => denialTracker?.recordAllowed(toolName),
                onDenied: (entry) => {
                  denialTracker?.recordDenied(entry);
                  // 达上限立即中止：模型「只发工具调用」的回合不产生任何适配器事件，
                  // 光靠事件循环里的检查会漏（实测替身连调 5 次仍停在 running）
                  if (denialTracker?.fatalReason()) {
                    run.controller.abort();
                  }
                },
              }
            : undefined;

          // 工具使用可信运行的稳定实例归属，客户端身份不会改变资源所有者。
          const { instanceId: toolInstanceId } =
            await options.localInstance.resolve(run.actor);

          /**
           * 用户规则（设置 → 规则与记忆）拼进系统提示词：这是那段 UI 的**真实消费方**
           * （此前只写 localStorage，服务端没人读）。读失败不阻断 run（规则是增强，不是前置）。
           */
          let userRulesFragment: string[] = [];
          let pluginHookContext: string[] = [];
          let codeProjectContext: CodeProjectContext | undefined;
          if (toolInstanceId && options.settingsService) {
            const instanceSettings = await options.settingsService
              .getInstanceSettings(run.actor, toolInstanceId)
              .catch(() => null);
            settingsForRun = instanceSettings;
            if (instanceSettings) codeInputLimits = instanceSettings;
            if (
              run.inputOrigin !== "backgroundResult" &&
              run.inputOrigin !== "controlOperation" &&
              (run.delegationDepth ?? 0) === 0
            ) {
              const instanceCommands = instanceSettings?.commands ?? [];
              const effectivePluginCommands = (
                options.pluginCommands
                  ? await options.pluginCommands().catch(() => [])
                  : []
              ).filter(
                (command) =>
                  !instanceCommands.some(
                    (instance) =>
                      instance.name.toLowerCase() ===
                      command.name.toLowerCase(),
                  ),
              );
              executionPrompt = await resolveRunCommandPrompt({
                input: run.prompt,
                instanceCommands,
                pluginCommands: effectivePluginCommands,
                ...(options.pluginCommandExecutor
                  ? {
                      executePluginCommand: (request) =>
                        options.pluginCommandExecutor?.({
                          name: request.name,
                          args: request.args,
                          runId,
                          ...(run.threadId ? { threadId: run.threadId } : {}),
                          ...(toolInstanceId
                            ? { instanceId: toolInstanceId }
                            : {}),
                          signal: run.controller.signal,
                        }) ?? Promise.resolve(null),
                    }
                  : {}),
              });
            }
            userRulesFragment = formatUserRulesFragment({
              userRules: instanceSettings?.userRules,
              ruleEntries: instanceSettings?.ruleEntries,
            });
            if (run.scopeHandle && options.codeProjectContextLoader) {
              if (!instanceSettings)
                throw new Error("Code 项目规则加载缺少治理设置。");
              codeProjectContext = await options.codeProjectContextLoader(
                run.scopeHandle,
                {
                  maxTextBytes: instanceSettings.codeReadMaxBytes,
                  maxEntries: instanceSettings.codeSearchMaxResults,
                },
                run.controller.signal,
              );
            }
            // 同一个设置对象顺带读压缩开关（少一次库往返）
            autoCompactEnabled = instanceSettings?.autoCompactEnabled ?? true;
            if (instanceSettings)
              compactionRetention = {
                compactKeepMessages: instanceSettings.compactKeepMessages,
                compactFallbackKeepMessages:
                  instanceSettings.compactFallbackKeepMessages,
              };
            // 钩子也从这个对象读（同一趟）：按事件各取一份，回合起点在装配前跑
            hookCommands = {
              "turn-start": hooksFor(instanceSettings?.hooks, "turn-start"),
              "turn-end": hooksFor(instanceSettings?.hooks, "turn-end"),
              "tool-start": hooksFor(instanceSettings?.hooks, "tool-start"),
              "tool-end": hooksFor(instanceSettings?.hooks, "tool-end"),
              "tool-failed": hooksFor(instanceSettings?.hooks, "tool-failed"),
            };
            hookShell = instanceSettings?.terminalShell;
            if (instanceSettings)
              processLimits = {
                maxOutputBytes: instanceSettings.processMaxOutputBytes,
                previewMaxChars: instanceSettings.processPreviewMaxChars,
                yieldMs: instanceSettings.processYieldMs,
                killGraceMs: instanceSettings.processKillGraceMs,
              };
            // 后台任务并发上限（DEC-15/18）：治理设置读侧已钳回护栏
            governanceConcurrency =
              instanceSettings?.subagentMaxConcurrency ??
              AGENT_GOVERNANCE_DEFAULTS.subagentMaxConcurrency;
            governanceLlmRetry = {
              maxAttempts:
                instanceSettings?.llmRequestMaxRetries ??
                AGENT_GOVERNANCE_DEFAULTS.llmRequestMaxRetries,
              infinite:
                instanceSettings?.llmInfiniteRetry ??
                AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry,
            };
            governanceExecuteTimeoutMs =
              instanceSettings?.executeTimeoutMs ??
              AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs;
            governanceStreamIdleTimeoutMs =
              instanceSettings?.agentStreamIdleTimeoutMs ??
              governanceStreamIdleTimeoutMs;
            contextKeepRecentImages =
              instanceSettings?.contextKeepRecentImages ??
              AGENT_GOVERNANCE_DEFAULTS.contextKeepRecentImages;
            governanceToolResultOffload = {
              maxChars:
                instanceSettings?.toolResultOffloadMaxChars ??
                AGENT_GOVERNANCE_DEFAULTS.toolResultOffloadMaxChars,
              maxBytes:
                instanceSettings?.toolResultOffloadMaxBytes ??
                AGENT_GOVERNANCE_DEFAULTS.toolResultOffloadMaxBytes,
            };
            governanceToolResultPrune = {
              thresholdChars:
                instanceSettings?.toolResultPruneThresholdChars ??
                AGENT_GOVERNANCE_DEFAULTS.toolResultPruneThresholdChars,
              keepRecentResults:
                instanceSettings?.toolResultPruneKeepRecent ??
                AGENT_GOVERNANCE_DEFAULTS.toolResultPruneKeepRecent,
            };
          }

          requestedHarnessId = resolveHarnessId(
            run.harnessId?.trim() || run.agentRef,
            options.defaultHarnessId,
            settingsForRun?.defaultHarnessId?.trim() || undefined,
          );
          pluggedProvider = options.runtimeProvider
            ? undefined
            : options.resolveHarnessProvider?.(requestedHarnessId);
          if (
            !options.runtimeProvider &&
            requestedHarnessId &&
            requestedHarnessId !== "first-party" &&
            !pluggedProvider
          )
            throw new ClientFacingRunError(
              "当前智能体不可用，请检查本机智能体插件或改选其他智能体。",
            );
          if (
            deferredModelError !== undefined &&
            !options.runtimeProvider &&
            !pluggedProvider
          ) {
            throw deferredModelError;
          }

          // 统一后台任务注册表（DEC-15）：每 run 一个（状态随 run 生命周期，
          // 纯内存——run 结束即无意义）；并发上限来自治理设置
          if (run.scopeHandle) {
            if (!options.taskWork || !options.resolveTaskWorkContext)
              throw new Error("Code Task 后台工作与前台执行协调器未装配。");
            taskWorkContext = await options.resolveTaskWorkContext(
              run.actor,
              run.scopeHandle,
              runId,
            );
            const offloadHandle = run.scopeHandle;
            taskWorkContext = {
              ...taskWorkContext,
              // 前台工具和下一次模型请求读取同一份已核验的任务权限。
              get scope() {
                return offloadHandle.describe();
              },
              signal: run.controller.signal,
            };
            run.branchGeneration = taskWorkContext.branchGeneration;
            const offloadScope = offloadHandle.describe();
            // 只读 Task 保留原工具输出。允许写入时，写盘仍须复查执行作用域。
            if (offloadScope.sandboxMode !== "read-only") {
              toolResultOffloadBinding = {
                writer: createToolResultOffloadWriter({
                  taskId: offloadScope.taskId,
                  runId,
                  maxBytes: governanceToolResultOffload.maxBytes,
                  guard: async () => {
                    await offloadHandle.resolvePath(".", "read");
                  },
                  resolvePath: (relativePath) =>
                    offloadHandle.resolvePath(relativePath, "write"),
                }),
                maxChars: governanceToolResultOffload.maxChars,
              };
            }
            if (run.scopeHandle.role === "main")
              leaveForeground =
                await options.taskWork.enterForeground(taskWorkContext);
            else {
              // 子代理不跑用户钩子：钩子属于用户可见的回合与工具节点。
              for (const hookEvent of Object.keys(
                hookCommands,
              ) as HookEvent[]) {
                hookCommands[hookEvent] = [];
              }
            }
          }

          yield* runHookEvent("turn-start");

          // 插件 SessionStart 钩子：规则经 stdout 的 additionalContext 回灌系统提示，
          // 与用户钩子同一生命周期（失败不阻断），但不与实例钩子的命令混用。
          if (
            options.pluginHookRunner &&
            backendResult.sandboxDir &&
            run.inputOrigin !== "backgroundResult" &&
            run.inputOrigin !== "controlOperation" &&
            (run.delegationDepth ?? 0) === 0
          ) {
            const outcome = await options
              .pluginHookRunner({
                cwd: backendResult.sandboxDir,
                signal: run.controller.signal,
              })
              .catch((error: unknown) => {
                console.warn(
                  "[plugins] SessionStart 钩子执行失败：",
                  error instanceof Error ? error.message : String(error),
                );
                return { contexts: [], results: [] };
              });
            pluginHookContext = outcome.contexts;
            for (const result of outcome.results) {
              // 只带公开事件字段：decision/reason 属于钩子内部判定，不进客户端事件。
              yield {
                type: "run.hook" as const,
                runId,
                command: result.command,
                exitCode: result.exitCode,
                timedOut: result.timedOut,
                output: result.output,
                durationMs: result.durationMs,
                // 插件钩子的事件名归一化到运行事件的公开口径（turn/tool 的起点与收尾）。
                event: pluginHookEventName(result.event),
                timestamp: now(),
              };
            }
          }

          /**
           * 模型实例元数据一次解析，两个消费方：
           * - 压缩触发线用 contextWindow / maxOutputTokens（autoCompact 开时）；
           * - maxOutputTokens 转发上游（ChatOpenAI maxTokens）——reasoning 模型在
           *   上游默认 max_tokens 下可能把输出预算烧在思考上（空回复）。
           */
          // 模型实例元数据一次解析，两个消费方：
          // - 压缩触发线（autoCompact 开、或手动 compact 操作）用 contextWindow / maxOutputTokens；
          // - maxOutputTokens **不分场景**转发上游（ChatOpenAI maxTokens）——reasoning 模型在
          //   上游默认 max_tokens 下可能把输出预算烧在思考上（空回复）。
          const specifier =
            typeof run.modelOverride === "string"
              ? run.modelOverride
              : (options.model?.model ?? "");
          let declaredWindow: number | null = null;
          let declaredMaxOutput: number | null = null;
          if (specifier && options.modelCatalog) {
            const entries = await options.modelCatalog
              .listCatalog(run.actor)
              .catch(() => []);
            const entry = entries.find(
              (candidate) => toInstanceSpecifier(candidate) === specifier,
            );
            declaredWindow = entry?.model.contextWindow ?? null;
            declaredMaxOutput = entry?.model.maxOutputTokens ?? null;
          }
          const wireMaxOutput = resolvedModel
            ? (getModelExecutionFacts(resolvedModel)?.effectiveOutputTokens ??
              null)
            : declaredMaxOutput;
          const contextWindow =
            run.modelInvocation?.contextWindow !== undefined
              ? run.modelInvocation.contextWindow
              : resolveContextWindow(declaredWindow, specifier);
          const contextBudget = {
            inputTokenLimit: resolveInputTokenLimit({
              contextWindow,
              maxOutputTokens: wireMaxOutput,
            }),
          };
          if (autoCompactEnabled || run.operation?.kind === "compact") {
            const plan = resolveCompactionPlan({
              retention: compactionRetention,
              contextWindow,
              maxOutputTokens: wireMaxOutput,
            });
            /**
             * 逃生口：窗口认不出的模型想自己定阈值、或要**真机验证压缩真的会发生**时，
             * 用 `KENFUTWORK_AUTO_COMPACT_TRIGGER_TOKENS` 直接指定（整数 token）。
             * 覆盖值只改阈值，保留条数与来源口径不变。
             */
            const override = Number(
              options.env.autoCompactTriggerTokens ?? Number.NaN,
            );
            autoCompact =
              Number.isFinite(override) && override > 0
                ? {
                    ...plan,
                    trigger: {
                      type: "tokens",
                      value: Math.min(plan.trigger.value, Math.floor(override)),
                    },
                  }
                : plan;
            manualCompactPlan = autoCompact;
            if (!autoCompactEnabled) autoCompact = undefined;
            console.log(
              `[agent] 自动压缩触发线 ${plan.trigger.value} tokens（来源 ${plan.source}，保留目标 ${plan.keep.value} 条）`,
            );
          }

          // BYOK：工作区实例模型清单——生成工具（generate_image/generate_video）
          // 的 schema 枚举与模型校验来源；无实例时空清单（工具如实报未配置）。
          let availableImageModels: AvailableModel[] = [];
          let availableVideoModels: AvailableVideoModel[] = [];
          if (options.modelCatalog) {
            try {
              const catalogActor = run.actor;
              const entries =
                await options.modelCatalog.listCatalog(catalogActor);
              const selection = parseInstanceSpecifier(
                run.modelOverride ?? run.model ?? "",
              );
              const selected =
                selection &&
                entries.find(
                  (entry) =>
                    entry.provider.instanceId === selection.instanceId &&
                    entry.id === selection.model,
                );
              if (selected && !run.modelInvocation)
                modelCapabilities = resolveModelInputCapabilities(
                  selected.model,
                  selected.hints,
                );
              const toListItem = (entry: (typeof entries)[number]) => ({
                id: `${entry.provider.instanceId}:${entry.id}`,
                displayName: entry.name,
                description: `${entry.name}（实例：${entry.provider.name}）`,
                provider: entry.provider.name,
              });
              availableImageModels = entries
                .filter(
                  (e) =>
                    e.capability === "image" || e.capability === "image-edit",
                )
                .map(toListItem);
              availableVideoModels = entries
                .filter((e) => e.capability === "video")
                .map((entry) => {
                  const declared = entry.model.videoGeneration;
                  return {
                    ...toListItem(entry),
                    ...(declared
                      ? { videoGeneration: structuredClone(declared) }
                      : {}),
                    capabilities: {
                      ...(declared?.referenceImages !== undefined
                        ? { imageToVideo: declared.referenceImages > 0 }
                        : {}),
                      ...(declared?.audio !== undefined
                        ? { audio: declared.audio }
                        : {}),
                    },
                    limits: {},
                  };
                });
            } catch (catalogError) {
              console.warn(
                "[runtime] 实例模型清单拉取失败（生成工具将报告未配置）:",
                catalogError,
              );
            }
          }

          // §4.5 统一工具注册表：静态 list(preset) + 动态 per-run 解析（backend/
          // 沙箱/模型目录/job 闭包在此就绪），合并桥接进模型工具列表；execute 经
          // 注册表 guarded 路径派发（tool-pre-execute 拦截在注册表侧生效）
          const kernelToolRegistry = options.tools;
          let codeApproval: ToolExecutionContext["codeApproval"];
          if (run.scopeHandle) {
            const handle = run.scopeHandle;
            const resolver = options.resolveCodeApprovalMode;
            if (!resolver) throw new Error("Code Task 权限模式解析器未装配。");
            const resolve = async () => {
              await waitForPermissionChange(runId);
              return resolver(handle, run.actor, runId);
            };
            const current = await resolve();
            codeApproval = {
              ceiling: run.approvalCeiling ?? current.baseMode ?? current.mode,
              resolve,
            };
          }
          const receiptIdentity = {
            runId,
            sessionId: run.sessionId,
            conversationId: run.conversationId,
          };
          const executionReceipts = createToolExecutionReceipts({
            runId,
            ...(run.scopeHandle ? { scopeHandle: run.scopeHandle } : {}),
            project: (fact) =>
              projectKernelToolExecution(fact, receiptIdentity),
            publish: async (event) => {
              if (
                completions.get(runId)?.settled ||
                (event.type === "tool.started" && run.status !== "running")
              )
                throw new Error("工具事实所属Run已结束。");
              if (run.eventSink) {
                await run.eventSink(event);
                publishedToolFacts.add(event);
              }
            },
          });
          toolReceipts = executionReceipts;
          const runToolContext: ToolExecutionContext = {
            userAttachmentMap: attachmentDataMap,
            ...(run.goalId ? { goalId: run.goalId } : {}),
            ...(run.executionMode ? { executionMode: run.executionMode } : {}),
            ...(run.frozenContributions
              ? {
                  frozenContributions: structuredClone(run.frozenContributions),
                }
              : {}),
            ...(run.workContext
              ? { workContext: structuredClone(run.workContext) }
              : {}),
            observeToolExecution: executionReceipts.observe,
            ...(run.eventSink
              ? {
                  publishToolEvent: async (
                    event: Extract<
                      StreamEvent,
                      { type: "tool.started" | "tool.completed" }
                    >,
                  ) => {
                    if (completions.get(runId)?.settled)
                      throw new Error("工具事件所属Run已结束。");
                    if (event.runId !== runId)
                      throw new Error("工具事件不能跨Run发布。");
                    if (event.type === "tool.started")
                      run.controller.signal.throwIfAborted();
                    const visible =
                      event.type === "tool.started" && event.input
                        ? {
                            ...event,
                            input:
                              run.projectToolInput?.(
                                event.toolName,
                                event.input,
                              ) ?? event.input,
                          }
                        : event;
                    await run.eventSink?.(visible);
                  },
                }
              : {}),
            sessionId: run.sessionId,
            modelSpecifier: run.modelOverride ?? run.model,
            delegationDepth: run.delegationDepth ?? 0,
            ...(codeApproval ? { codeApproval } : {}),
            runId,
            signal: run.controller.signal,
            ...(run.scopeHandle ? { scopeHandle: run.scopeHandle } : {}),
            ...(taskWorkContext ? { taskWorkContext } : {}),
            ...(run.canvasId ? { canvasId: run.canvasId } : {}),
            ...(run.threadId ? { threadId: run.threadId } : {}),
            actor: run.actor,
            instanceId: toolInstanceId,
          };
          if (
            run.scopeHandle &&
            run.threadId &&
            options.contextHistoryArchives
          ) {
            const authorize =
              createContextHistoryArchiveAuthority(runToolContext);
            releaseHistory = options.contextHistoryArchives.bind(
              runToolContext,
              async ({
                uri,
                offset = 0,
                limit = AGENT_GOVERNANCE_DEFAULTS.codeReadPageCharacters,
                signal,
              }) => {
                const ref = decodeEngineArchiveUri(uri);
                await authorize(ref.threadId, signal);
                const messages = await eventStore.readMessages(ref.threadId, {
                  headEventId: ref.headEventId,
                });
                await authorize(ref.threadId, signal);
                const text = JSON.stringify(messages);
                if (
                  !Number.isSafeInteger(offset) ||
                  offset < 0 ||
                  offset > text.length ||
                  !Number.isSafeInteger(limit) ||
                  limit <= 0
                )
                  throw new Error("历史分页范围无效。");
                const end = Math.min(offset + limit, text.length);
                return {
                  text: text.slice(offset, end),
                  totalCodeUnits: text.length,
                  nextOffset: end < text.length ? end : null,
                };
              },
            );
          }
          const toolResolutionContext = {
            ...(run.frozenContributions
              ? {
                  frozenContributions: structuredClone(run.frozenContributions),
                }
              : {}),
            ...(run.workContext
              ? { workContext: structuredClone(run.workContext) }
              : {}),
            actor: run.actor,
            sessionId: run.sessionId,
            modelSpecifier: run.modelOverride ?? run.model,
            delegationDepth: run.delegationDepth ?? 0,
            preset,
            modelCapabilities,
            backendFactory: backendResult.factory,
            ...(run.scopeHandle ? { scopeHandle: run.scopeHandle } : {}),
            ...(taskWorkContext ? { taskWorkContext } : {}),
            ...(backendResult.sandboxDir
              ? { sandboxDir: backendResult.sandboxDir }
              : {}),
            ...(persistence.kvStore ? { store: persistence.kvStore } : {}),
            ...(persistImage ? { persistImage } : {}),
            ...(submitImageJob ? { submitImageJob } : {}),
            ...(submitVideoJob ? { submitVideoJob } : {}),
            ...(availableImageModels.length ? { availableImageModels } : {}),
            ...(availableVideoModels.length ? { availableVideoModels } : {}),
          };
          const kernelToolDefinitions = kernelToolRegistry
            ? kernelToolRegistry
                .resolveRunTools(toolResolutionContext)
                .filter((tool) => toolAllowedForRun(run, tool.name))
                .map((tool) => ({
                  ...tool,
                  execute: (
                    args: Record<string, unknown>,
                    execCtx: ToolExecutionContext,
                  ) =>
                    kernelToolRegistry.executeDefinition(tool, args, execCtx),
                }))
            : [];
          // 保存已经曝光工具的公开投影，卸载后的迟到deny事件也不能泄露原参数。
          const argumentProjectors = new Map(
            kernelToolDefinitions
              .filter((tool) => tool.projectArguments)
              .map((tool) => [
                tool.name,
                { projectArguments: tool.projectArguments },
              ]),
          );
          run.projectToolInput = (name, args) => {
            try {
              const current = kernelToolRegistry
                ?.resolveRunTools(toolResolutionContext)
                .find(
                  (tool) =>
                    tool.name === name && toolAllowedForRun(run, tool.name),
                );
              if (current?.projectArguments)
                argumentProjectors.set(name, {
                  projectArguments: current.projectArguments,
                });
            } catch {
              /* 已曝光的投影仍用于迟到公开事件；不改变真实执行结果。 */
            }
            return publicToolArguments(argumentProjectors.get(name), args);
          };

          const promptCompositionContext: PromptCompositionContext = {
            execution: promptExecutionContext(runToolContext),
            preset,
            ...(run.roleInstructions
              ? { roleInstructions: run.roleInstructions }
              : {}),
            ...(brandKitId ? { brandKitId } : {}),
            instanceId: toolInstanceId,
            instanceSkills: [
              ...instanceSkills,
              ...(codeProjectContext?.skills ?? []),
            ],
            ...(codeProjectContext
              ? {
                  projectInstructions: codeProjectContext.instructions,
                  projectContextIssues: codeProjectContext.issues,
                  projectContextTruncated: codeProjectContext.truncated,
                }
              : {}),
            ...(userRulesFragment.length > 0 ? { userRulesFragment } : {}),
            ...(pluginHookContext.length > 0 ? { pluginHookContext } : {}),
            ...(run.omitInstanceInstructions
              ? { omitInstanceInstructions: true }
              : {}),
          };
          const activeHarnessProvider =
            options.runtimeProvider ?? pluggedProvider;
          const externalNativeTools =
            activeHarnessProvider?.capabilities?.nativeTools === true;
          const initialPolicy = await codeApproval?.resolve();
          if (externalNativeTools) {
            promptCompositionContext.externalNativeTools = true;
          }
          if (run.scopeHandle) {
            promptCompositionContext.scopeHandle = run.scopeHandle;
            promptCompositionContext.executionScope =
              run.scopeHandle.describe();
            promptCompositionContext.executionRole = run.scopeHandle.role;
            promptCompositionContext.approvalMode = initialPolicy?.mode;
            promptCompositionContext.approvalCeiling = codeApproval?.ceiling;
            promptCompositionContext.planEnabled = initialPolicy?.planEnabled;
          }

          let modelControl: AgentRunModelControl | undefined;
          if (resolvedModel && options.modelProviders) {
            const providers = options.modelProviders;
            modelControl = createRunModelControl({
              initialModel: resolvedModel,
              initialInvocation: run.modelInvocation,
              resolve: (invocation) =>
                resolveInstanceModelExecution({
                  actor: run.actor,
                  specifier: `${invocation.providerId}:${invocation.modelId}`,
                  invocation,
                  providers,
                  catalog: options.modelCatalog,
                  headers: { sessionId: run.sessionId, threadId: run.threadId },
                }),
              async validate() {
                run.controller.signal.throwIfAborted();
                const policy = await codeApproval?.resolve();
                if (run.scopeHandle) {
                  await run.scopeHandle.resolvePath(".", "read");
                  const scope = run.scopeHandle.describe();
                  if (
                    policy?.scopeGeneration !== scope.generation ||
                    policy.branchGeneration !==
                      taskWorkContext?.branchGeneration
                  )
                    throw new Error("模型切换所属Task或分支授权已失效。");
                }
                run.controller.signal.throwIfAborted();
              },
              async apply(execution, invocation) {
                const specifier = `${invocation.providerId}:${invocation.modelId}`;
                const entries = await options.modelCatalog?.listCatalog(
                  run.actor,
                );
                const entry = entries?.find(
                  (candidate) => toInstanceSpecifier(candidate) === specifier,
                );
                const nextContextWindow =
                  invocation.contextWindow !== undefined
                    ? invocation.contextWindow
                    : resolveContextWindow(
                        entry?.model.contextWindow,
                        specifier,
                      );
                contextBudget.inputTokenLimit = resolveInputTokenLimit({
                  contextWindow: nextContextWindow,
                  maxOutputTokens: execution.effectiveOutputTokens,
                });
                if (autoCompact) {
                  const plan = resolveCompactionPlan({
                    retention: compactionRetention,
                    contextWindow: nextContextWindow,
                    maxOutputTokens: execution.effectiveOutputTokens,
                  });
                  const override = Number(
                    options.env.autoCompactTriggerTokens ?? Number.NaN,
                  );
                  if (Number.isFinite(override) && override > 0)
                    plan.trigger.value = Math.min(
                      plan.trigger.value,
                      Math.floor(override),
                    );
                  // SDK持有trigger/keep引用；更新同一对象，不留下A的压缩阈值。
                  Object.assign(autoCompact.trigger, plan.trigger);
                  Object.assign(autoCompact.keep, plan.keep);
                  autoCompact.source = plan.source;
                }
                run.controller.signal.throwIfAborted();
                // 原Run/canonical起点不改；未来文件/子任务沿当前实际模型。
                Object.assign(modelCapabilities, execution.capabilities);
                runToolContext.modelSpecifier = specifier;
                toolResolutionContext.modelSpecifier = specifier;
              },
            });
          }

          const runExtensions =
            options
              .runExtensions?.()
              .filter(
                (extension) =>
                  extension.preset === preset || extension.preset === "shared",
              ) ?? [];
          const extensionContext: AgentRunExtensionContext | undefined =
            kernelToolRegistry
              ? {
                  ...(modelControl ? { modelControl } : {}),
                  registry: kernelToolRegistry,
                  resolution: toolResolutionContext,
                  execution: runToolContext,
                  ...(options.systemPromptRegistry
                    ? {
                        prompt: {
                          registry: options.systemPromptRegistry,
                          composition: promptCompositionContext,
                        },
                      }
                    : {}),
                }
              : undefined;
          const resolveInvocation = async (
            invocation: ModelInvocationSnapshot,
          ) => {
            if (!modelControl) throw new Error("未装配冻结模型切换能力。");
            modelControl.selectInvocation(invocation);
            return modelControl.resolveCurrent();
          };
          const extensions = (
            identity?: EngineAgentIdentity,
            purpose: ModelCallPurpose = "agent",
          ) =>
            extensionContext
              ? runExtensions.flatMap((extension) => {
                  const entry = extension.createEngineExtension?.(
                    identity ?? {},
                    extensionContext,
                    { resolveInvocation, purpose },
                  );
                  return entry ? [entry] : [];
                })
              : [];
          const eventSink = run.eventSink;
          if (options.modelProviders && options.runUsage && eventSink) {
            runToolContext.requestModel = createRunModelRequestPort({
              llmRetry: governanceLlmRetry,
              actor: run.actor,
              runId,
              sessionId: run.sessionId,
              threadId: run.threadId,
              signal: run.controller.signal,
              providers: options.modelProviders,
              catalog: options.modelCatalog,
              usage: options.runUsage,
              now,
              createRequestPlugins: (purpose) =>
                extensions(undefined, purpose).map((entry) => entry.plugin),
              assertCurrent: () => {
                if (completions.get(runId)?.settled)
                  throw new Error("模型请求所属Run已结束。");
              },
              publish: async (event) => {
                if (completions.get(runId)?.settled)
                  throw new Error("模型请求所属Run已结束。");
                await eventSink(event);
              },
            });
          }
          const systemPrompt = options.systemPromptRegistry
            ? await options.systemPromptRegistry.compose(
                promptCompositionContext,
              )
            : "";
          const governanceMaxTurns = resolveGovernanceNumber(
            "agentMaxTurns",
            settingsForRun?.agentMaxTurns,
            options.env.agentGovernance,
          );
          const resolvedModelFacts = resolvedModel
            ? getModelExecutionFacts(resolvedModel)
            : undefined;
          const modelRoute = resolvedModel
            ? {
                model: resolvedModel.model,
                protocol: resolvedModel.protocol,
                ...(resolvedModelFacts?.owner?.provider
                  ? { provider: resolvedModelFacts.owner.provider }
                  : {}),
                ...(resolvedModelFacts?.owner?.providerInstanceId
                  ? {
                      providerInstanceId:
                        resolvedModelFacts.owner.providerInstanceId,
                    }
                  : {}),
                ...(resolvedModelFacts?.owner?.contextWindowTokens
                  ? {
                      contextWindow:
                        resolvedModelFacts.owner.contextWindowTokens,
                    }
                  : {}),
              }
            : undefined;
          const harnessThreadId = run.threadId;
          const scopeSnapshot = run.scopeHandle?.describe();
          const workingDirectory =
            scopeSnapshot?.rootDirectory ?? backendResult.sandboxDir;
          const additionalDirectories =
            scopeSnapshot?.additionalDirectories.map((entry) => ({
              path: entry.path,
              access: entry.access,
            }));
          const effectivePlanEnabled =
            initialPolicy?.planEnabled === true ||
            initialPolicy?.mode === "plan" ||
            run.executionMode === "plan";
          const hostRegisteredToolNames = kernelToolRegistry
            ? new Set<string>([
                ...kernelToolRegistry.list().map((tool) => tool.name),
                ...kernelToolRegistry
                  .resolveRunTools(toolResolutionContext)
                  .map((tool) => tool.name),
              ])
            : undefined;
          providerContext = {
            systemPrompt,
            instanceId: run.actor.instanceId,
            ...(run.threadId ? { threadId: run.threadId } : {}),
            preset,
            runId,
            sessionId: run.sessionId,
            conversationId: run.conversationId,
            ...(requestedHarnessId ? { harnessId: requestedHarnessId } : {}),
            ...(run.sender ? { sender: run.sender } : {}),
            ...(workingDirectory ? { workingDirectory } : {}),
            ...(additionalDirectories?.length ? { additionalDirectories } : {}),
            ...(scopeSnapshot?.sandboxMode
              ? { sandboxMode: scopeSnapshot.sandboxMode }
              : {}),
            ...(initialPolicy?.mode
              ? { approvalMode: initialPolicy.mode }
              : {}),
            planEnabled: effectivePlanEnabled,
            ...(externalNativeTools ? { externalNativeTools: true } : {}),
            ...(hostRegisteredToolNames ? { hostRegisteredToolNames } : {}),
            ...(modelRoute ? { modelRoute } : {}),
            limits: {
              maxTurns: governanceMaxTurns,
              streamIdleTimeoutMs: governanceStreamIdleTimeoutMs,
              autoCompactEnabled: settingsForRun?.autoCompactEnabled !== false,
              executeTimeoutMs: governanceExecuteTimeoutMs,
            },
            ...(harnessThreadId
              ? {
                  context: {
                    async append(message) {
                      if (message.role === "toolResult") {
                        if (!message.toolCallId || !message.name)
                          throw new Error("工具结果缺少真实调用身份。");
                        await eventStore.append(harnessThreadId, {
                          type: "tool_result",
                          payload: {
                            role: "toolResult",
                            toolCallId: message.toolCallId,
                            name: message.name,
                            content: message.content as never,
                            ...(message.isError ? { isError: true } : {}),
                          },
                        });
                        return;
                      }
                      if (message.role === "user") {
                        await eventStore.append(harnessThreadId, {
                          type: "user_message",
                          payload: {
                            role: "user",
                            content: message.content as never,
                          },
                        });
                        return;
                      }
                      await eventStore.append(harnessThreadId, {
                        type: "assistant_message",
                        payload: {
                          role: "assistant",
                          content: message.content as never,
                        },
                      });
                    },
                    async readMessages() {
                      const messages =
                        await eventStore.readMessages(harnessThreadId);
                      return messages.map((message) => ({
                        role: message.role,
                        content: message.content as never,
                        ...(message.role === "toolResult"
                          ? {
                              toolCallId: message.toolCallId,
                              name: message.name,
                              ...(message.isError ? { isError: true } : {}),
                            }
                          : {}),
                      }));
                    },
                  },
                }
              : {}),
            tools: kernelToolRegistry
              ? createAgentProviderTools(
                  kernelToolRegistry,
                  toolResolutionContext,
                  runToolContext,
                  (name, definition) => {
                    if (!toolAllowedForRun(run, name)) return false;
                    // 自带原生工具的外部 CLI 保留自身文件与命令工具，仅通过工具桥暴露宿主领域能力；
                    // 若调用方通过 toolAllowlist 显式点名则保留。
                    if (
                      externalNativeTools &&
                      definition?.layer === "primitive" &&
                      !run.toolAllowlist?.includes(name)
                    ) {
                      return false;
                    }
                    return true;
                  },
                  (name, args, toolCallId) => {
                    const verdict = toolGate?.(name, undefined, args);
                    if (verdict && !verdict.allowed) {
                      toolGateHooks?.onDenied({
                        toolName: name,
                        toolCallId,
                        reason: verdict.reason,
                        input: args,
                      });
                      throw new Error(verdict.reason);
                    }
                    toolGateHooks?.onAllowed?.(name);
                  },
                )
              : {
                  catalog: [],
                  execute: async () => {
                    throw new Error("当前运行缺少工具执行服务。");
                  },
                },
            now,
            ...(options.runUsage
              ? {
                  onUsage: (usage: ModelCallUsage) => {
                    const owner = usage.owner ?? run.usageMeta;
                    // 供应商没回传成本时用随包目录估算；未知模型保持缺省。
                    const costUsd = owner?.model
                      ? estimateModelCostUsd(owner.model, usage, owner.provider)
                      : undefined;
                    return options.runUsage?.update(runId, usage.modelCallId, {
                      ...(costUsd === undefined ? {} : { costUsd }),
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens,
                      provider: owner?.provider ?? "builtin",
                      model: owner?.model ?? "unknown",
                      ...(usage.cachedInputTokens === undefined
                        ? {}
                        : { cachedInputTokens: usage.cachedInputTokens }),
                      ...(owner?.providerInstanceId
                        ? { providerInstanceId: owner.providerInstanceId }
                        : {}),
                      ...(usage.durationMs !== undefined &&
                      usage.durationMs > 0 &&
                      usage.outputTokens > 0
                        ? {
                            durationMs: usage.durationMs,
                            speedOutputTokens: usage.outputTokens,
                          }
                        : {}),
                      instanceId: run.actor.instanceId,
                      accessClientId: run.actor.accessClientId,
                    });
                  },
                }
              : {}),
            ...(autoCompact ? { autoCompact } : {}),
            signal: run.controller.signal,
            idleTimeoutMs: governanceStreamIdleTimeoutMs,
            abortRun: () => run.controller.abort(),
          };
          const provider =
            options.runtimeProvider ??
            pluggedProvider ??
            createFirstPartyAgentProvider(async () => {
              if (!resolvedModel)
                throw new ClientFacingRunError(
                  "请先配置并选择供应商与模型，再启动运行。",
                );
              // 插件子代理与内置定义合并；同名不覆盖内置定义（内置定义带模式与门禁语义）。
              const pluginAgents = options.pluginAgentDefinitions
                ? await options.pluginAgentDefinitions().catch(() => [])
                : [];
              const builtinDefinitions = resolveSubagentDefinitions(preset);
              const builtinNames = new Set(
                builtinDefinitions.map((definition) => definition.name),
              );
              const definitions =
                pluginAgents.length > 0
                  ? [
                      ...builtinDefinitions,
                      ...pluginAgents
                        .filter((agent) => !builtinNames.has(agent.name))
                        .map(subagentDefinitionFromPluginAgent),
                    ]
                  : undefined;
              const subagentBudgets = new WeakMap<
                LlmClient,
                {
                  contextWindow: number | null;
                  inputTokenLimit: number | null;
                }
              >();
              return {
                eventStore,
                ...(definitions ? { definitions } : {}),
                instanceId: run.actor.instanceId,
                threadId: run.threadId ?? runId,
                preset,
                llm: resolvedModel,
                modelUsageOwner: (model) =>
                  getModelExecutionFacts(model)?.owner ?? {
                    provider: model.protocol,
                    model: model.model,
                  },
                retry: {
                  llmRequestMaxRetries: governanceLlmRetry.maxAttempts,
                  llmInfiniteRetry: governanceLlmRetry.infinite,
                },
                toolContentGuard: options.toolContentGuardFor?.() ?? false,
                pruning: {
                  toolResultPruneThresholdChars:
                    governanceToolResultPrune.thresholdChars,
                  toolResultPruneKeepRecent:
                    governanceToolResultPrune.keepRecentResults,
                  contextKeepRecentImages,
                },
                ...(manualCompactPlan ? { manualCompactPlan } : {}),
                ...(toolResultOffloadBinding
                  ? {
                      writer: toolResultOffloadBinding.writer,
                      offloadMaxChars: toolResultOffloadBinding.maxChars,
                    }
                  : {}),
                extensions,
                scoped: !!run.scopeHandle,
                subagentMaxConcurrency: governanceConcurrency,
                maxTurns: resolveGovernanceNumber(
                  "agentMaxTurns",
                  settingsForRun?.agentMaxTurns,
                  options.env.agentGovernance,
                ),
                subagentMaxContinuations:
                  settingsForRun?.subagentMaxContinuations ??
                  AGENT_GOVERNANCE_DEFAULTS.subagentMaxContinuations,
                ...(taskWorkContext &&
                options.taskWork &&
                run.scopeHandle?.role === "main"
                  ? {
                      taskWork: {
                        manager: options.taskWork,
                        context: taskWorkContext,
                      },
                    }
                  : {}),
                executeTimeoutMs: governanceExecuteTimeoutMs,
                autoCompactEnabled,
                inputTokenLimit: (llm) => {
                  if (llm && subagentBudgets.has(llm)) {
                    return subagentBudgets.get(llm)?.inputTokenLimit ?? null;
                  }
                  return contextBudget.inputTokenLimit;
                },
                modelContextWindow: (llm) =>
                  subagentBudgets.get(llm)?.contextWindow ?? null,
                ...(settingsForRun
                  ? {
                      subagentModelOverrides:
                        settingsForRun.subagentModelOverrides,
                      subagentMaxDepth: settingsForRun.subagentMaxDepth,
                      oscillation: {
                        oscillationWarnThreshold:
                          settingsForRun.oscillationWarnThreshold,
                        oscillationStopThreshold:
                          settingsForRun.oscillationStopThreshold,
                      },
                    }
                  : {}),
                ...(!run.scopeHandle
                  ? {
                      backendTools: createDesignBackendTools(
                        backendResult.factory({ store: persistence.kvStore }),
                      ).filter((tool) => toolAllowedForRun(run, tool.name)),
                    }
                  : {}),
                resolveModel: async (route) => {
                  if (!options.modelProviders)
                    throw new Error("子代理未配置 BYOK 模型供应商。");
                  const selected = route.model ?? runToolContext.modelSpecifier;
                  if (!selected) throw new Error("子代理未配置模型。");
                  let invocation: ModelInvocationSnapshot | undefined;
                  if (route.reasoningLevel !== undefined) {
                    const parsed = parseInstanceSpecifier(selected);
                    if (
                      !parsed ||
                      !options.modelProviders.listInstances ||
                      !options.modelCatalog
                    )
                      throw new Error("子代理思考档位缺少可信模型目录。");
                    invocation = compileCodeUiModelExecution({
                      instances: await options.modelProviders.listInstances(
                        run.actor,
                      ),
                      catalog: await options.modelCatalog.listCatalog(
                        run.actor,
                      ),
                      selection: {
                        providerId: parsed.instanceId,
                        modelId: parsed.model,
                        options: { reasoningLevel: route.reasoningLevel },
                      },
                    });
                  }
                  const resolved = await resolveInstanceModelExecution({
                    actor: run.actor,
                    specifier: selected,
                    invocation,
                    providers: options.modelProviders,
                    catalog: options.modelCatalog,
                    headers: {
                      sessionId: run.sessionId,
                      threadId: run.threadId,
                    },
                  });
                  const entries = await options.modelCatalog?.listCatalog(
                    run.actor,
                  );
                  const entry = entries?.find(
                    (candidate) => toInstanceSpecifier(candidate) === selected,
                  );
                  const contextWindow =
                    invocation?.contextWindow !== undefined
                      ? invocation.contextWindow
                      : resolveContextWindow(
                          entry?.model.contextWindow,
                          selected,
                        );
                  subagentBudgets.set(resolved.model, {
                    contextWindow,
                    inputTokenLimit: resolveInputTokenLimit({
                      contextWindow,
                      maxOutputTokens: resolved.effectiveOutputTokens,
                    }),
                  });
                  return resolved.model;
                },
              };
            });
          agent = await openAgentProviderSession(
            bindFirstPartyToolReceipts(
              provider,
              executionReceipts.observeNative,
              async (name, args, definition) => {
                if (!toolAllowedForRun(run, name))
                  throw new Error(`该智能体未配置工具 ${name}。`);
                const policyName = definition
                  ? name === "task_background"
                    ? "subagent_background"
                    : "subagent_task"
                  : name;
                const verdict = baseToolGate?.(
                  policyName,
                  definition
                    ? { subagentReadOnly: definition.readOnly }
                    : undefined,
                  args,
                );
                if (verdict && !verdict.allowed)
                  throw new Error(verdict.reason);
                if (
                  (name === "execute_background" ||
                    definition?.readOnly === false) &&
                  (await codeApproval?.resolve())?.planEnabled
                )
                  throw new Error("请退出计划模式后再执行此工具。");
              },
            ),
            providerContext,
            toolReceipts?.gate,
          );
          if (!agent) {
            const event: StreamEvent = {
              type: "run.canceled",
              runId,
              timestamp: now(),
              stopReason: run.stopReason ?? "user_cancelled",
            };
            run.status = "canceled";
            await syncPersistedRunFromEvent(
              options.agentRunMetadataService,
              run,
              event,
              now,
            );
            yield event;
            return;
          }
          providerContext.toolComposition = measureTools(
            providerContext.tools.catalog,
          );
          rlog.lap("agent_factory_done");
        } catch (error) {
          const failedEvent = toFailedEvent(runId, now, error);
          run.status = "failed";
          await updatePersistedRunFailure(
            options.agentRunMetadataService,
            run,
            failedEvent,
          );
          yield failedEvent;
          return;
        }

        if (run.operation?.kind === "compact") {
          await captureBoundary("pre");
          try {
            if (!run.threadId || !agent.contextHistory || !manualCompactPlan)
              throw new Error("当前Harness未提供手动上下文压缩能力。");
            for await (const event of streamCompactOperation({
              history: agent.contextHistory,
              threadId: run.threadId,
              runId,
              sessionId: run.sessionId,
              conversationId: run.conversationId,
              plan: manualCompactPlan,
              signal: run.controller.signal,
              now,
              onUsage: (usage) => {
                return options.runUsage?.update(runId, usage.modelCallId, {
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  ...(usage.cachedInputTokens === undefined
                    ? {}
                    : { cachedInputTokens: usage.cachedInputTokens }),
                  provider: run.usageMeta?.provider ?? "builtin",
                  model: run.usageMeta?.model ?? "unknown",
                  ...(run.usageMeta?.providerInstanceId
                    ? { providerInstanceId: run.usageMeta.providerInstanceId }
                    : {}),
                  instanceId: run.actor.instanceId,
                  accessClientId: run.actor.accessClientId,
                });
              },
            })) {
              if (event.type === "run.completed") {
                run.status = "completed";
                await syncPersistedRunFromEvent(
                  options.agentRunMetadataService,
                  run,
                  event,
                  now,
                );
              }
              yield event;
            }
          } catch (error) {
            const event: StreamEvent = run.controller.signal.aborted
              ? { type: "run.canceled", runId, timestamp: now() }
              : toFailedEvent(runId, now, error);
            run.status = event.type === "run.canceled" ? "canceled" : "failed";
            await syncPersistedRunFromEvent(
              options.agentRunMetadataService,
              run,
              event,
              now,
            );
            yield event;
          }
          return;
        }

        let stream: AsyncIterable<StreamEvent>;
        try {
          // Auto-inject canvas state summary so the agent has immediate awareness
          // of what's on the canvas without needing to call inspect_canvas first.
          // 门控在 resolveCanvasStateForRun：design 才注入（Code 会话无画布）。
          const canvasSummary = await resolveCanvasStateForRun(run, {
            ...(options.canvasService
              ? { canvasService: options.canvasService }
              : {}),
          });

          // 附件在下载与提示词构建两处消费：收窄成局部 const（缺省空数组，分支内不再判空）
          const attachments = run.attachments ?? [];
          const hasAttachments = attachments.length > 0;
          const userMessageId = inputMessageIdFor(run);
          let userMessage: AgentProviderMessage;

          if (run.codeInputs?.length) {
            if (!run.scopeHandle)
              throw new Error("Code附件输入缺少可信Task工作域。");
            let { text: enrichedPrompt } = buildUserMessage(
              executionPrompt,
              [],
              run.imageGenerationPreference,
              run.mentions,
              run.videoGenerationPreference,
              canvasSummary,
              "database",
            );
            enrichedPrompt = await applyPreStep(enrichedPrompt, run);
            const content = await codeInputContent(
              run.codeInputs,
              codeInputLimits,
              agent.attachmentCapabilities ?? modelCapabilities,
              run.controller.signal,
            );
            userMessage = {
              id: userMessageId,
              content: [{ type: "text", text: enrichedPrompt }, ...content],
            };
          } else if (hasAttachments) {
            if (run.scopeHandle)
              throw new Error(
                "Code附件必须经所属Task的附件提交接口解析，不能传任意图片URL。",
              );
            // Download images and build parallel data structures:
            // 1. imageBlocks: base64 content parts for LLM vision
            // 2. downloaded: assetId → base64 mapping for tool resolution
            const downloaded: Array<{
              assetId: string;
              mimeType: string;
              base64: string;
            }> = [];
            const imageBlocks = await Promise.all(
              attachments.map(async (a) => {
                try {
                  let b64: string;
                  let mime: string;

                  // Handle data URIs directly (canvas-ref images) — no fetch needed
                  const dataUriMatch = a.url.match(
                    /^data:([^;]+);base64,(.+)$/,
                  );
                  const inlineMime = dataUriMatch?.[1];
                  const inlineBase64 = dataUriMatch?.[2];
                  if (inlineMime && inlineBase64) {
                    mime = inlineMime;
                    b64 = inlineBase64;
                  } else {
                    const res = await fetch(a.url);
                    const buf = Buffer.from(await res.arrayBuffer());
                    mime =
                      a.mimeType ||
                      res.headers.get("content-type") ||
                      "image/png";
                    b64 = buf.toString("base64");
                  }

                  downloaded.push({
                    assetId: a.assetId,
                    mimeType: mime,
                    base64: b64,
                  });
                  // Use standard LangChain image_url format — works with both
                  // Google Gemini and OpenAI adapters. The Anthropic-style
                  // { type: "image", source_type: "base64" } format is NOT
                  // recognized by @langchain/google-genai and gets serialized
                  // as raw text, blowing past the token limit.
                  return {
                    type: "image_url" as const,
                    image_url: `data:${mime};base64,${b64}`,
                  };
                } catch {
                  return {
                    type: "image_url" as const,
                    image_url: a.url,
                  };
                }
              }),
            );

            // Build XML text tags for LLM to reference by assetId
            let { text: enrichedPrompt } = buildUserMessage(
              executionPrompt,
              attachments,
              run.imageGenerationPreference,
              run.mentions,
              run.videoGenerationPreference,
              canvasSummary,
              run.scopeHandle ? "database" : undefined,
            );
            enrichedPrompt = await applyPreStep(enrichedPrompt, run);

            // Build assetId → data URI map for tool-level resolution
            Object.assign(
              attachmentDataMap,
              buildAttachmentDataMap(downloaded),
            );

            userMessage = {
              id: userMessageId,
              content: [
                { type: "text" as const, text: enrichedPrompt },
                ...imageBlocks,
              ],
            };
          } else {
            let { text: enrichedPrompt } = buildUserMessage(
              executionPrompt,
              [],
              run.imageGenerationPreference,
              run.mentions,
              run.videoGenerationPreference,
              canvasSummary,
              run.scopeHandle ? "database" : undefined,
            );
            enrichedPrompt = await applyPreStep(enrichedPrompt, run);
            userMessage = {
              id: userMessageId,
              content: enrichedPrompt,
            };
          }

          // 产品消息进入Provider之前捕获真实context与有效文件版本，并绑定本run的pre。
          await captureBoundary("pre");

          // 首轮流在这里创建（含 prestep/hooks 前置）；后台任务续轮的流在
          // 下方消费循环里重建（DEC-15 轮末闸门）
          rlog.lap("stream_call_start");
          stream = consumeAgentProviderStream(
            agent,
            { messages: [userMessage] },
            providerContext,
            toolReceipts?.gate,
          );
          rlog.lap("stream_call_returned");
        } catch (error) {
          const failedEvent = toFailedEvent(runId, now, error);
          run.status = "failed";
          await updatePersistedRunFailure(
            options.agentRunMetadataService,
            run,
            failedEvent,
          );
          yield failedEvent;
          return;
        }

        // 终态事件哨兵：正常路径适配器必发 run.completed / run.canceled / run.failed；
        // 异常路径可能静默结束，收尾必须补失败事件。
        {
          let sawTerminalEvent = false;
          try {
            for await (const event of stream) {
              // 被拒的工具调用先合成 tool.* 事件下发（否则界面上「谁被拦了、为什么」
              // 完全没有记录——门在中间件里直接回了 ToolMessage，不产生任何工具事件）
              for (const denied of denialTracker?.drain() ?? []) {
                for (const synthetic of denialEvents(denied, runId, now())) {
                  yield synthetic;
                }
              }
              // 有界失败：同一工具连续被拒达上限就中止本轮，不再让它空转
              const fatalDenial = denialTracker?.fatalReason() ?? null;
              if (fatalDenial) {
                run.controller.abort();
                run.status = "failed";
                const failedEvent: FailedRunEvent = {
                  error: { code: "run_failed", message: fatalDenial },
                  runId,
                  timestamp: now(),
                  type: "run.failed",
                };
                await updatePersistedRunFailure(
                  options.agentRunMetadataService,
                  run,
                  failedEvent,
                ).catch((persistErr) =>
                  console.error(
                    "[agent-runtime] Failed to persist tool-denial abort:",
                    persistErr,
                  ),
                );
                yield failedEvent;
                return;
              }
              run.status = mapEventToStatus(event);
              if (isTerminalEvent(event)) {
                sawTerminalEvent = true;
              }
              // 工具连续拒绝引起的主动中止保留可读失败原因。
              if (
                event.type === "run.canceled" &&
                denialTracker?.fatalReason()
              ) {
                const message =
                  denialTracker.fatalReason() ?? "工具连续被拒，已中止本轮。";
                const failedEvent: FailedRunEvent = {
                  error: { code: "run_failed", message },
                  runId,
                  timestamp: now(),
                  type: "run.failed",
                };
                run.status = "failed";
                await updatePersistedRunFailure(
                  options.agentRunMetadataService,
                  run,
                  failedEvent,
                ).catch((persistErr) =>
                  console.error(
                    "[agent-runtime] Failed to persist tool-denial abort:",
                    persistErr,
                  ),
                );
                yield failedEvent;
                return;
              }
              try {
                await syncPersistedRunFromEvent(
                  options.agentRunMetadataService,
                  run,
                  event,
                  now,
                );
              } catch (error) {
                const failedEvent = toFailedEvent(runId, now, error);
                run.status = "failed";
                yield failedEvent;
                return;
              }
              yield event;

              // 工具钩子：用户配在单个工具调用的开始、结束或失败上。
              // 失败按权威终态分派，缺失终态的完成事件算正常结束。
              if (event.type === "tool.started") {
                yield* runHookEvent("tool-start");
              } else if (event.type === "tool.completed") {
                yield* runHookEvent(
                  event.status === "error" ? "tool-failed" : "tool-end",
                );
              }

              if (!isTerminalEvent(event) && options.eventDelayMs) {
                try {
                  await delay(options.eventDelayMs, undefined, {
                    signal: run.controller.signal,
                  });
                } catch {
                  run.status = "canceled";
                  yield {
                    runId,
                    timestamp: now(),
                    type: "run.canceled",
                  };
                  return;
                }
              }
            }
          } catch (streamError) {
            // Catch DB / checkpoint errors that bubble up from the LangGraph stream
            // (e.g. Supabase circuit-breaker, connection pool exhaustion).
            // Instead of crashing the process, yield a clean failure event.
            const failedEvent = toFailedEvent(runId, now, streamError);
            run.status = "failed";
            await updatePersistedRunFailure(
              options.agentRunMetadataService,
              run,
              failedEvent,
            ).catch((persistErr) =>
              console.error(
                "[agent-runtime] Failed to persist run failure:",
                persistErr,
              ),
            );
            yield failedEvent;
            return;
          }

          if (!sawTerminalEvent && run.status === "running") {
            // 统一持久化失败终态，可读原因由 message 承载。
            const message = "运行被中止且未产生结束事件（无终态事件）。";
            const failedEvent: FailedRunEvent = {
              error: { code: "run_failed", message },
              runId,
              timestamp: now(),
              type: "run.failed",
            };
            run.status = "failed";
            await updatePersistedRunFailure(
              options.agentRunMetadataService,
              run,
              failedEvent,
            ).catch((persistErr) =>
              console.error(
                "[agent-runtime] Failed to persist silent-abort run failure:",
                persistErr,
              ),
            );
            yield failedEvent;
            return;
          }
        }
      } finally {
        agent?.release?.();
        releaseHistory?.();
        // 插件 Stop 钩子先于 turn-stopping：上游语义是「轮次结束」，不是「结算后」。
        if (options.pluginStopHookRunner && backendResult.sandboxDir) {
          try {
            await options.pluginStopHookRunner({
              cwd: backendResult.sandboxDir,
              runId,
              delegationDepth: run.delegationDepth ?? 0,
            });
          } catch (stopHookError) {
            console.warn(
              "[agent-runtime] plugin Stop hooks failed:",
              stopHookError,
            );
          }
        }
        // DEC-1：turn 收尾（成功/失败/取消）发射 turn-stopping，用量等插件据此结算
        if (options.emitTurnStopping) {
          try {
            await options.emitTurnStopping({ runId });
          } catch (emitError) {
            console.warn(
              "[agent-runtime] turn-stopping listeners failed:",
              emitError,
            );
          }
        }
        // 仅临时沙箱随 run 清理（dev per-run 目录）；prod 的工作区按画布持久，
        // 清掉它等于删用户项目文件（文件系统统一后 /workspace 即此目录）
        /**
         * 用户钩子（R5-2）的**终点**：本轮收尾（成功/失败/取消都算）时在项目工作目录里跑。
         * 放在 finally 里是为了「取消/失败也跑得到」——用户配的是「每轮结束」而不是「成功结束」。
         * 事件在此之后才发（客户端按 runId 收，不依赖终态先后）。
         */
        if (hookCommands["turn-end"].length > 0 && backendResult.sandboxDir) {
          try {
            yield* runHookEvent("turn-end");
          } catch (hookError) {
            // 钩子是旁路：这里再兜一层，绝不让它把收尾流程带崩
            console.warn("[agent-runtime] turn-end hooks failed:", hookError);
          }
        }
        // 用户turn-end hooks结束后、释放前台资源前保存post；失败/取消仍走finally。
        await captureBoundary("post");
        if (backendResult.sandboxDir && backendResult.ephemeral) {
          rm(backendResult.sandboxDir, { recursive: true, force: true }).catch(
            (err) => console.warn("[sandbox] cleanup failed:", err.message),
          );
        }
        await leaveForeground?.();
      }
    },
  };
  const execute = service.streamRun.bind(service);
  service.streamRun = async function* (
    runId: string,
  ): AsyncGenerator<StreamEvent> {
    const run = runs.get(runId);
    if (run?.consumed) return;
    // 在第一个await之前原子认领消费者；no-op重订阅不得完成活动Run或写其边界。
    if (run) run.consumed = true;
    let terminal: StreamEvent | undefined;
    try {
      const stream = execute(runId);
      for await (const event of stream) {
        if (isTerminalEvent(event)) {
          // 模型结束仍有真实turn-end/post捕获/前台释放；公共完成不能早于它们。
          terminal =
            event.type === "run.completed"
              ? { ...event, stopReason: event.stopReason ?? "completed" }
              : event.type === "run.canceled"
                ? {
                    ...event,
                    stopReason:
                      event.stopReason ?? run?.stopReason ?? "user_cancelled",
                  }
                : event;
          continue;
        }
        const currentRun = runs.get(runId);
        const visible =
          event.type === "tool.started" && event.input
            ? {
                ...event,
                input:
                  currentRun?.projectToolInput?.(event.toolName, event.input) ??
                  event.input,
              }
            : event;
        if (!run?.publishedToolFacts.has(event))
          await currentRun?.eventSink?.(visible);
        yield visible;
      }
      if (terminal) {
        await run?.eventSink?.(terminal);
        yield terminal;
      }
    } catch (error) {
      // 在关闭上游iterator之前中止工具signal，禁止丢失持久投影后继续写文件。
      run?.controller.abort("持久事件投影失败");
      throw error;
    } finally {
      if (run) {
        // 启动前失败/取消也保留partial事实；不在finally把当前目录伪装为pre。
        await persistBoundary(run, "pre", unstartedTurnFacts);
        await persistBoundary(run, "post", unstartedTurnFacts);
      }
      completions.get(runId)?.finish();
    }
    // 结束事件已经发布。调用方接续队列前，等本轮已发起的权限选择写入排队消息。
    if (terminal?.type === "run.completed")
      await waitForPermissionChange(runId);
  };
  return service;
}

/**
 * 把一次被拒的工具调用合成成 `tool.started` + `tool.completed` 事件。
 *
 * 形状与真实工具事件一致（客户端 `applyToolEvent` 直接可用），差别只在结果：
 * `output.denied === true` 且 summary 是拒绝原因——界面因此能显示「被拦」而不只是
 * 模型的转述。
 */
function denialEvents(
  denied: ToolDenialRecord,
  runId: string,
  timestamp: string,
): StreamEvent[] {
  return [
    {
      ...(denied.input ? { input: denied.input } : {}),
      runId,
      timestamp,
      toolCallId: denied.toolCallId,
      toolName: denied.toolName,
      type: "tool.started",
    },
    {
      output: {
        denied: true,
        reason: denied.reason,
        count: denied.count,
      },
      outputSummary: `工具被拒绝（第 ${denied.count} 次）：${denied.reason}`,
      runId,
      timestamp,
      toolCallId: denied.toolCallId,
      toolName: denied.toolName,
      type: "tool.completed",
    },
  ] as StreamEvent[];
}

function isTerminalEvent(event: StreamEvent) {
  return (
    event.type === "run.canceled" ||
    event.type === "run.completed" ||
    event.type === "run.failed"
  );
}

function mapEventToStatus(event: StreamEvent): RuntimeRunStatus {
  switch (event.type) {
    case "run.canceled":
      return "canceled";
    case "run.completed":
      return "completed";
    case "run.failed":
      return "failed";
    default:
      return "running";
  }
}

type FailedRunEvent = Extract<StreamEvent, { type: "run.failed" }>;

function toFailedEvent(
  runId: string,
  now: () => string,
  error: unknown,
): FailedRunEvent {
  return {
    error: {
      code: "run_failed",
      message: sanitizeErrorForClient(error, runId),
    },
    runId,
    timestamp: now(),
    type: "run.failed",
  };
}

function toSessionPersistenceFailedEvent(
  runId: string,
  now: () => string,
  cause: unknown,
): FailedRunEvent {
  return toFailedEvent(
    runId,
    now,
    Object.assign(
      new Error("无法读取会话数据，请确认本机服务正常后重试。", { cause }),
      { exposeToClient: true },
    ),
  );
}

async function updatePersistedRunStatus(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  status: "running" | "completed" | "canceled",
  options?: {
    completedAt?: string;
    stopReason?: RunStopReason;
  },
) {
  if (run.terminalPersistence === "host") return;
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    ...(options?.completedAt ? { completedAt: options.completedAt } : {}),
    ...(options?.stopReason ? { stopReason: options.stopReason } : {}),
    runId: run.runId,
    status,
  });
}

async function updatePersistedRunFailure(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  failure: FailedRunEvent,
) {
  if (run.terminalPersistence === "host") return;
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    completedAt: failure.timestamp,
    errorCode: failure.error.code,
    errorMessage: failure.error.message,
    runId: run.runId,
    status: "failed",
  });
}

async function syncPersistedRunFromEvent(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  event: StreamEvent,
  now: () => string,
) {
  if (event.type === "run.completed") {
    await updatePersistedRunStatus(agentRunMetadataService, run, "completed", {
      completedAt: now(),
      stopReason: event.stopReason ?? "completed",
    });
    return;
  }

  if (event.type === "run.failed") {
    await updatePersistedRunFailure(agentRunMetadataService, run, event);
    return;
  }

  /**
   * 用户取消也要落终态。此前漏了这一支（只认 completed/failed），实测后果：点「停止本轮」
   * 后流确实停了（`stream_done`），但行永远停在 `running`——只能等下次进程启动的孤儿对账
   * 收敛成 `failed`，那一轮明明是用户主动取消却被记成失败。
   */
  if (event.type === "run.canceled") {
    await updatePersistedRunStatus(agentRunMetadataService, run, "canceled", {
      completedAt: now(),
      stopReason: event.stopReason ?? run.stopReason ?? "user_cancelled",
    });
  }
}
