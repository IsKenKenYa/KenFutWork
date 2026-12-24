import { conversationWorkContextSchema } from "@zcode/shared/zcode-protocol-v4";
import { z } from "zod";

import {
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
} from "./appearance-contracts.js";
import { toolArtifactSchema } from "./artifacts.js";
import { brandKitAssetTypeSchema } from "./brand-kit-contracts.js";
import {
  type CanvasContent,
  type CanvasDocument,
  canvasContentSchema,
  canvasDocumentSchema,
  createEmptyCanvasDocument,
} from "./canvas-contracts.js";

export {
  type CanvasDocument,
  canvasContentSchema,
  canvasDocumentSchema,
  createEmptyCanvasDocument,
};

import { additionalDirectorySchema } from "./execution-contracts.js";
import {
  AGENT_SETTINGS_TUNING_POLICY_DEFAULT,
  agentSettingsTuningPolicySchema,
  governanceBoolSetting,
  governanceSetting,
  isValidOscillationThresholds,
} from "./governance.js";
import { cliDriverPreferenceSchema } from "./harness-contracts.js";
import { modelDefaultsSchema } from "./model-policy.js";

export const identifierSchema = z.string().min(1);
export const timestampSchema = z.iso.datetime({ offset: true });

export const sessionIdSchema = identifierSchema;
export const conversationIdSchema = identifierSchema;
export const runIdSchema = identifierSchema;
export const messageIdSchema = identifierSchema;
export const toolCallIdSchema = identifierSchema;
export const instanceIdSchema = identifierSchema;
export const projectIdSchema = identifierSchema;
export const canvasIdSchema = identifierSchema;

export const runStatusSchema = z.enum([
  "accepted",
  "running",
  "completed",
  "failed",
]);

export const imageAttachmentSchema = z.object({
  assetId: z.string().min(1),
  url: z.url(),
  mimeType: z.string().min(1),
  name: z.string().min(1).optional(),
});

export const imageModelMentionSchema = z.object({
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionSchema = z.object({
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.url().nullable().optional(),
});

export const skillMentionSchema = z.object({
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const messageMentionSchema = z.discriminatedUnion("mentionType", [
  imageModelMentionSchema,
  brandKitAssetMentionSchema,
  skillMentionSchema,
]);

export const imageGenerationPreferenceSchema = z.object({
  mode: z.enum(["auto", "manual"]),
  models: z.array(z.string().min(1)),
});

export const videoGenerationPreferenceSchema = z.object({
  mode: z.enum(["auto", "manual"]),
  models: z.array(z.string().min(1)),
});

export const runCreateRequestSchema = z
  .object({
    sessionId: sessionIdSchema,
    conversationId: conversationIdSchema,
    /** Code 的持久 Task/Project 声明；服务端核对归属，不从 Canvas 推导工作目录。 */
    projectId: projectIdSchema.optional(),
    taskId: sessionIdSchema.optional(),
    prompt: z.string(),
    inputId: identifierSchema.optional(),
    scopeGeneration: z.number().int().nonnegative().safe().optional(),
    branchGeneration: z.number().int().positive().safe().optional(),
    workContext: conversationWorkContextSchema.optional(),
    canvasId: canvasIdSchema.optional(),
    attachments: z.array(imageAttachmentSchema).optional(),
    imageGenerationPreference: imageGenerationPreferenceSchema.optional(),
    videoGenerationPreference: videoGenerationPreferenceSchema.optional(),
    mentions: z.array(messageMentionSchema).optional(),
    model: z.string().optional(),
    /**
     * 本次输入请求的工作方式；由统一Task宿主核验项目启用列表并冻结到Run。
     * 画布是资源引用，preset不改变Task固定目录、文件授权或当前Run。
     */
    preset: z.enum(["design", "code"]).optional(),
    /** 会话级目标 Agent 标识（如 `first-party`、`opencode:default`）；缺省按会话既有 `agent_ref`。 */
    agentRef: z.string().trim().min(1).max(160).optional(),
    /** 群聊消息显式 `@成员` 列表：非空时宿主直接唤起对应成员运行。 */
    agentMentions: z
      .array(z.string().trim().min(1).max(160))
      .max(16)
      .optional(),
  })
  .strict();

export const runCreateResponseSchema = z.object({
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  conversationId: conversationIdSchema,
  status: z.literal("accepted"),
});

export const canvasSummarySchema = z.object({
  id: canvasIdSchema,
  name: z.string().min(1),
  isPrimary: z.boolean(),
  /** 内容只存项目文件指针时，标记权威文件已不在磁盘上。 */
  fileMissing: z.boolean().optional(),
});

/** kind 表达项目默认工作方式；enabledModes 表达显式启用的工作方式。 */
export const projectKindSchema = z.enum(["design", "code", "flow", "work"]);
export type ProjectKind = z.infer<typeof projectKindSchema>;

export const projectModesSchema = z
  .array(projectKindSchema)
  .min(1)
  .max(4)
  .refine((modes) => new Set(modes).size === modes.length, "工作方式不能重复")
  .refine(
    (modes) => !modes.includes("flow") || modes.length === 1,
    "Flow 项目保持独立",
  );

const projectSummaryFields = {
  id: projectIdSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  description: z.string().nullable(),
  /** 项目固定主目录；Canvas 定位与 Task 执行快照必须与其一致。 */
  workDir: z.string().min(1).nullable().optional(),
  additionalDirectories: z.array(additionalDirectorySchema).default([]),
  thumbnailUrl: z.string().nullable().optional(),
  instanceId: instanceIdSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  enabledModes: projectModesSchema,
};

export const projectSummarySchema = z
  .discriminatedUnion("kind", [
    z.object({
      ...projectSummaryFields,
      kind: z.literal("code"),
      workDir: z.string().min(1),
      primaryCanvas: canvasSummarySchema.optional(),
    }),
    z.object({
      ...projectSummaryFields,
      kind: z.literal("design"),
      primaryCanvas: canvasSummarySchema.optional(),
    }),
    z.object({
      ...projectSummaryFields,
      kind: z.literal("work"),
      workDir: z.string().min(1),
      primaryCanvas: canvasSummarySchema.optional(),
    }),
    z.object({
      ...projectSummaryFields,
      kind: z.literal("flow"),
      primaryCanvas: canvasSummarySchema,
    }),
  ])
  .refine((project) => project.enabledModes.includes(project.kind), {
    message: "默认工作方式必须已启用",
    path: ["enabledModes"],
  });

export const canvasDetailSchema = z.object({
  id: canvasIdSchema,
  name: z.string().min(1),
  projectId: projectIdSchema,
  content: canvasContentSchema,
  revision: z.string().regex(/^[a-f0-9]{64}$/u),
});

/**
 * 右栏「终端」用的 shell（`auto` = 按平台取默认：Windows → cmd，POSIX → sh）。
 *
 * **封闭集合**：服务端只认这些 id，写错在写入时就被拦下；本机有没有某个 shell 由服务端
 * 探测（换台机器可能没有 PowerShell 7），设置的默认值落回平台默认而不是报错。
 */
export const terminalShellSchema = z.enum([
  "auto",
  "cmd",
  "powershell",
  "pwsh",
  "git-bash",
  "bash",
  "sh",
]);

export type TerminalShellId = z.infer<typeof terminalShellSchema>;

/**
 * Code run 终态自动 git 提交的默认开关（G3/Q8）：默认开。
 * 唯一属主——schema 的 `.default` 与服务端读侧兜底都引用本常量，禁止另写字面量。
 */
export const CODE_AUTO_COMMIT_ENABLED_DEFAULT = true;

/**
 * 用户钩子的触发点。新增一项必须同步事件契约、服务端执行点、设置页与时间线标签。
 *
 * 触发点由宿主在回合与工具调用节点上发出，模型无法触发（钩子不进工具注册表）。
 */
export const HOOK_EVENTS = [
  "turn-start",
  "turn-end",
  "tool-start",
  "tool-end",
  "tool-failed",
] as const;

export const hookEventSchema = z.enum(HOOK_EVENTS);

export type HookEvent = (typeof HOOK_EVENTS)[number];

export const themePreferenceSchema = z.enum([
  "system",
  "zai-light",
  "zai-dark",
]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;

export const instanceSettingsSchema = z
  .object({
    /** 实例外观；父页读取后同步到 Code 壳与启动缓存。 */
    theme: themePreferenceSchema.default("system"),
    /** KenFut DesignSystem 五维外观与布局配置（服务端唯一真相源）。 */
    appearance: appearanceSettingsSchema.default(DEFAULT_APPEARANCE_SETTINGS),
    modelDefaults: modelDefaultsSchema.optional(),
    /** 未配置默认模型时为真实空值，局部设置保存不要求先选模型。 */
    defaultModel: z.string(),
    /** 终端默认 shell（用户口径：「可以在设置里配置默认的」）。 */
    terminalShell: terminalShellSchema.default("auto"),
    /**
     * Code run 终态自动 git 提交（G3/Q8）：每轮 run 进入终态时把 Task 工作目录的全部
     * 变更 `add -A` + commit（提交信息按变更统计生成，不调 LLM）。非仓库与干净工作区
     * 静默跳过（不自动 init）；失败不阻塞 run 终态。
     */
    codeAutoCommitEnabled: z
      .boolean()
      .default(CODE_AUTO_COMMIT_ENABLED_DEFAULT),
    /**
     * R4-3「索引存储库以实现即时搜索」（索引文件是本机缓存，不进库表）。
     * 关掉时右栏「文件目录」的搜索**如实拒绝并指路**，不是回空列表。
     */
    codeIndexEnabled: z.boolean().default(false),
    /**
     * R4-3「索引新文件夹」：搜到还没有索引的工作目录时**自动建一份**，
     * 目录文件数达到 50,000 就不自动建（如实说明并指路「手动重建」）。
     * 只在 {@link codeIndexEnabled} 开着时起作用——两行开关对应参考图的真实行为。
     */
    codeIndexAutoNewFolder: z.boolean().default(true),
    /**
     * 用户规则（设置 → 规则与记忆）：**每轮 run 都会拼进系统提示词**（服务端有消费方）。
     * 此前只存在浏览器 localStorage，页面文案承诺了「附加到每次请求」却没人读。
     */
    userRules: z.string().max(20_000).default(""),
    /** 逐条规则（短句，最多 100 条）。 */
    ruleEntries: z.array(z.string().min(1).max(2_000)).max(100).default([]),
    /**
     * 用户钩子（设置 →「钩子」）：每一轮 run 的起点 / 终点在**项目工作目录**里跑一条命令。
     *
     * 三条口径：① 只有用户能配置，**模型无法新增或触发**（不进工具注册表、不受工具门管）；
     * ② 执行身份与目录同终端/agent；③ 失败**不阻断**本轮，输出与退出码如实进转录。
     */
    hooks: z
      .array(
        z.object({
          /** 钩子点：回合开始 / 回合结束，或单个工具调用的开始 / 结束 / 失败。 */
          event: hookEventSchema,
          command: z.string().trim().min(1).max(2_000),
        }),
      )
      .max(10)
      .default([]),
    /**
     * 自定义斜杠命令（设置 →「命令」）：输入框里 `/name 参数` 触发，提交前展开成 prompt。
     *
     * 名字限字母数字与连字符（避免与内置 `/` 行为/路径冲突），最多 50 条。
     */
    commands: z
      .array(
        z.object({
          name: z
            .string()
            .trim()
            .min(1)
            .max(32)
            .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/, {
              message: "命令名只能用字母、数字与连字符，且以字母或数字开头。",
            }),
          /** 说明（在设置页与输入框提示里显示）。 */
          description: z.string().trim().max(200).default(""),
          /** 原ZCode模板：$ARGUMENTS为完整参数，$1/$2为位置参数；无占位符时追加参数。 */
          prompt: z.string().trim().min(1).max(4_000),
        }),
      )
      .max(50)
      .default([]),
    /**
     * 用户添加的 MCP 市场清单地址（JSON：`{ name?, mcpServers: {...} }`）。
     * 官方 Claude 市场仍内置读取；列表最多 20 条，保存前只接受 http(s) URL。
     */
    mcpMarketSources: z
      .array(
        z.url().refine((value) => /^https?:\/\//u.test(value), {
          message: "市场地址必须是 http(s) 地址。",
        }),
      )
      .max(20)
      .default([]),
    /**
     * 用户添加的技能市场清单地址（JSON：`{ name?, skills: [{ name, description?, url }] }`）。
     * 内置 npm 技能市场保持可用；列表最多 20 条。
     */
    skillMarketSources: z
      .array(
        z.url().refine((value) => /^https?:\/\//u.test(value), {
          message: "市场地址必须是 http(s) 地址。",
        }),
      )
      .max(20)
      .default([]),
    /**
     * 用户添加的外部插件市场源清单地址（Claude Code / Pi / DSH JSON 清单）。
     * 官方内置插件目录保持可用；环境变量配置的源只读不可删；列表最多 20 条。
     */
    pluginMarketSources: z
      .array(
        z.url().refine((value) => /^https?:\/\//u.test(value), {
          message: "市场地址必须是 http(s) 地址。",
        }),
      )
      .max(20)
      .default([]),
    /**
     * 用户为自定义市场源指定的显示名称（URL → 名称，插件/MCP/技能三处共用）。
     * 缺省时回退到清单自带 name 或 URL hostname；最多保留 60 条。
     */
    marketSourceNames: z
      .record(z.string().min(1).max(2_048), z.string().trim().min(1).max(120))
      .default({}),
    /**
     * 上下文自动压缩：超阈值时把较早的消息摘要掉（阈值 = 窗口 − 预留输出，摘要用本轮模型，
     * 用户转录不变、原文 offload 到工作区 /conversation_history/）。关掉时中间件不挂。
     */
    autoCompactEnabled: z.boolean().default(true),
    /**
     * 实例级 Harness 驱动选择：缺省使用第一方内置引擎；可选值来自运行时注册的
     * `RegisteredHarnessProvider` 清单。切换只影响后续 Run，不改变当前 Run。
     */
    defaultHarnessId: z.string().trim().min(1).max(100).default("first-party"),
    /** Agent 自主调整运行与 Harness 参数的策略。 */
    agentSettingsTuningPolicy: agentSettingsTuningPolicySchema.default(
      AGENT_SETTINGS_TUNING_POLICY_DEFAULT,
    ),
    /** 摘要后近期原始消息的保留目标；工具配对和溢出恢复可能调整实际数量。 */
    compactKeepMessages: governanceSetting("compactKeepMessages"),
    /** 窗口未知时的保留目标；自动与手动维护共用，独立于自动压缩开关。 */
    compactFallbackKeepMessages: governanceSetting(
      "compactFallbackKeepMessages",
    ),
    /** 发给模型时保留的最近图片张数；更早的图片换成文字占位，0 表示全部卸载。 */
    contextKeepRecentImages: governanceSetting("contextKeepRecentImages"),
    /** 工具结果超过该字符数时外置为工作目录文件，模型只收到一段说明。 */
    toolResultOffloadMaxChars: governanceSetting("toolResultOffloadMaxChars"),
    /** 单个外置文件最多写入的字节数。 */
    toolResultOffloadMaxBytes: governanceSetting("toolResultOffloadMaxBytes"),
    /** 较早工具结果折叠为摘要占位的字符阈值（最近若干条不受影响）。 */
    toolResultPruneThresholdChars: governanceSetting(
      "toolResultPruneThresholdChars",
    ),
    /** 每次模型请求保留原文的最近工具结果条数。 */
    toolResultPruneKeepRecent: governanceSetting("toolResultPruneKeepRecent"),
    /** 工具卡终态输出保留头尾的字节上限；超出部分按 truncated.ref 分页取回。 */
    toolOutputPreviewBytes: governanceSetting("toolOutputPreviewBytes"),
    /** 未被索引引用的记忆正文闲置多少天后进入回收区。 */
    memoryOrphanRetentionDays: governanceSetting("memoryOrphanRetentionDays"),
    /** 回收区保留天数，过期后才永久删除。 */
    memoryRecoverableWindowDays: governanceSetting(
      "memoryRecoverableWindowDays",
    ),
    /** 记忆整理周期扫描间隔（毫秒）。 */
    memoryMaintenanceIntervalMs: governanceSetting(
      "memoryMaintenanceIntervalMs",
    ),
    /**
     * run 失败自动重试上限（含首次尝试；0 = 不重试）。
     * 缺省 10；服务端对「已执行工具」的轮次一律不重试（副作用安全），见 agent/run-retry.ts。
     */
    agentMaxRetries: z.number().int().min(0).max(50).default(10),
    /**
     * agent 治理可调数值（DEC-17/DEC-18）：以下五项的唯一字面量属主是 shared
     * `governance.ts`（`AGENT_GOVERNANCE_DEFAULTS`），覆盖入口 = workspace_settings
     * （本 schema 的设置页 PATCH）+ env 兜底；服务端读侧另有 clamp 护栏。
     */
    /** 子代理派生深度上限：1 = 子代理不得再派生（禁孙代理）。 */
    subagentMaxDepth: governanceSetting("subagentMaxDepth"),
    /** 后台任务（子代理/长命令）同时运行上限。 */
    subagentMaxConcurrency: governanceSetting("subagentMaxConcurrency"),
    /** 轮末闸门续轮上限：防挂死后台任务导致无限续轮。 */
    subagentMaxContinuations: governanceSetting("subagentMaxContinuations"),
    /** LLM 请求级重试上限（含首次；0 = 不重试；治上游 429/5xx 抖动）。 */
    llmRequestMaxRetries: governanceSetting("llmRequestMaxRetries"),
    /** LLM 请求无限重试（用户显式开启；持续 429 的不稳定上游场景）。 */
    llmInfiniteRetry: governanceBoolSetting("llmInfiniteRetry"),
    /** Code 模式 execute 命令超时（毫秒；下限 5s 上限 30min）。 */
    executeTimeoutMs: governanceSetting("executeTimeoutMs"),
    /** 模型请求无输出上限；工具与人审等待分别治理，0关闭。 */
    agentStreamIdleTimeoutMs: governanceSetting("agentStreamIdleTimeoutMs"),
    /** 流式 delta 合批刷新间隔；决定落库事务与快照帧的推送节奏。 */
    agentStreamFlushIntervalMs: governanceSetting("agentStreamFlushIntervalMs"),
    /** Code 宿主通知通道重连间隔；与执行超时分别治理。 */
    codeUiReconnectDelayMs: governanceSetting("codeUiReconnectDelayMs"),
    /** Task 自动归档的周期扫描间隔；只影响发现旧 Task 的时延。 */
    taskAutoArchiveScanIntervalMs: governanceSetting(
      "taskAutoArchiveScanIntervalMs",
    ),
    /** 插件声明卡片最多展示的键值行数。 */
    pluginCardMaxFields: governanceSetting("pluginCardMaxFields"),
    /** 插件声明卡片单个值的字符上限。 */
    pluginCardFieldValueMaxChars: governanceSetting(
      "pluginCardFieldValueMaxChars",
    ),
    /** MCP 单页与私有结果缓存的容量限制。 */
    mcpAppMaxBytes: governanceSetting("mcpAppMaxBytes"),
    harnessContentOffloadBytes: governanceSetting("harnessContentOffloadBytes"),
    harnessCaptureFullState: governanceBoolSetting("harnessCaptureFullState"),
    agentMaxTurns: governanceSetting("agentMaxTurns"),
    oscillationWarnThreshold: governanceSetting("oscillationWarnThreshold"),
    oscillationStopThreshold: governanceSetting("oscillationStopThreshold"),
    subagentModelOverrides: z
      .record(
        z.string().min(1).max(64),
        z.object({
          model: z.string().min(1).max(200).optional(),
          reasoningLevel: z.string().min(1).max(32).optional(),
        }),
      )
      .default({}),
    harnessSessionWarnBytes: governanceSetting("harnessSessionWarnBytes"),
    harnessOrphanGraceMs: governanceSetting("harnessOrphanGraceMs"),
    harnessGcBatchSize: governanceSetting("harnessGcBatchSize"),
    harnessGcIntervalMs: governanceSetting("harnessGcIntervalMs"),
    /** MCP 缓存条数及同时打开的页面数量限制。 */
    mcpAppMaxPages: governanceSetting("mcpAppMaxPages"),
    localAccessTicketTtlMs: governanceSetting("localAccessTicketTtlMs"),
    localAccessSessionMaxAgeMs: governanceSetting("localAccessSessionMaxAgeMs"),
    localDataMigrationPollMs: governanceSetting("localDataMigrationPollMs"),
    /** launcher冷启动接通前不能读取库设置，只采用env兜底或默认值。 */
    localServiceStartupTimeoutMs: governanceSetting(
      "localServiceStartupTimeoutMs",
    ),
    localServiceStartupPollMs: governanceSetting("localServiceStartupPollMs"),
    canvasExportMaxBytes: governanceSetting("canvasExportMaxBytes"),
    codeReadMaxBytes: governanceSetting("codeReadMaxBytes"),
    codeReadPageCharacters: governanceSetting("codeReadPageCharacters"),
    codeSearchMaxResults: governanceSetting("codeSearchMaxResults"),
    codeSearchMaxBytes: governanceSetting("codeSearchMaxBytes"),
    codePatchMaxBytes: governanceSetting("codePatchMaxBytes"),
    mediaDriverMaxSourceBytes: governanceSetting("mediaDriverMaxSourceBytes"),
    codePdfMaxPages: governanceSetting("codePdfMaxPages"),
    codePdfRenderScale: governanceSetting("codePdfRenderScale"),
    codeAttachmentMaxBytes: governanceSetting("codeAttachmentMaxBytes"),
    codeAttachmentChunkMaxBytes: governanceSetting(
      "codeAttachmentChunkMaxBytes",
    ),
    codeAttachmentMaxChunks: governanceSetting("codeAttachmentMaxChunks"),
    codeAttachmentMaxConcurrent: governanceSetting(
      "codeAttachmentMaxConcurrent",
    ),
    codeAttachmentStagedMaxBytes: governanceSetting(
      "codeAttachmentStagedMaxBytes",
    ),
    codeAttachmentUploadTtlMs: governanceSetting("codeAttachmentUploadTtlMs"),
    codeAttachmentMaxPerInput: governanceSetting("codeAttachmentMaxPerInput"),
    codeAttachmentMaxRetries: governanceSetting("codeAttachmentMaxRetries"),
    codeAttachmentRetryDelayMs: governanceSetting("codeAttachmentRetryDelayMs"),
    processMaxOutputBytes: governanceSetting("processMaxOutputBytes"),
    processPreviewMaxChars: governanceSetting("processPreviewMaxChars"),
    processYieldMs: governanceSetting("processYieldMs"),
    processKillGraceMs: governanceSetting("processKillGraceMs"),
    /** Codemode 一次性脚本源码字节上限。 */
    codemodeMaxScriptBytes: governanceSetting("codemodeMaxScriptBytes"),
    terminalMaxSessions: governanceSetting("terminalMaxSessions"),
    sandboxProbeTimeoutMs: governanceSetting("sandboxProbeTimeoutMs"),
    /** Flow 网关控制面单次请求的等待预算（毫秒）。 */
    flowGatewayControlTimeoutMs: governanceSetting(
      "flowGatewayControlTimeoutMs",
    ),
    flowEngineBootstrapAttempts: governanceSetting(
      "flowEngineBootstrapAttempts",
    ),
    flowEngineBootstrapRetryMs: governanceSetting("flowEngineBootstrapRetryMs"),
    flowEngineBootstrapRequestTimeoutMs: governanceSetting(
      "flowEngineBootstrapRequestTimeoutMs",
    ),
    /** Computer Use：单个桌面动作超时（毫秒）。 */
    computerUseActionTimeoutMs: governanceSetting("computerUseActionTimeoutMs"),
    /** Computer Use：观察树文本预算（字节），超限按优先级裁剪。 */
    computerUseObserveMaxBytes: governanceSetting("computerUseObserveMaxBytes"),
    /** Computer Use：截图内联 base64 预算（字节），超限只回文字摘要。 */
    computerUseScreenshotMaxBytes: governanceSetting(
      "computerUseScreenshotMaxBytes",
    ),
    /** Computer Use：单个 run 内动作数上限（防失控连点）。 */
    computerUseMaxActionsPerRun: governanceSetting(
      "computerUseMaxActionsPerRun",
    ),
    /** Computer Use：控制租约会话时长上限（毫秒）。 */
    computerUseSessionMaxMs: governanceSetting("computerUseSessionMaxMs"),
    computerUseAxMaxDepth: governanceSetting("computerUseAxMaxDepth"),
    computerUseAxMaxChildren: governanceSetting("computerUseAxMaxChildren"),
    computerUseAxTitleMaxChars: governanceSetting("computerUseAxTitleMaxChars"),
    computerUseAxValueMaxChars: governanceSetting("computerUseAxValueMaxChars"),
    computerUseAxMaxActions: governanceSetting("computerUseAxMaxActions"),
    computerUseInputDelayMs: governanceSetting("computerUseInputDelayMs"),
    computerUseMcpKeepAliveMs: governanceSetting("computerUseMcpKeepAliveMs"),
    /** SAG2 知识库（KB-2/KB-4/KB-7）：默认值与护栏唯一属主是 governance.ts。 */
    knowledgeAutoInject: governanceBoolSetting("knowledgeAutoInject"),
    knowledgeLocalMatch: governanceBoolSetting("knowledgeLocalMatch"),
    knowledgeMaxResults: governanceSetting("knowledgeMaxResults"),
    knowledgeMinHits: governanceSetting("knowledgeMinHits"),
    knowledgeSearchTimeoutMs: governanceSetting("knowledgeSearchTimeoutMs"),
    knowledgeMaxConcurrentSearches: governanceSetting(
      "knowledgeMaxConcurrentSearches",
    ),
    knowledgeEvidenceMaxChars: governanceSetting("knowledgeEvidenceMaxChars"),
    knowledgeCacheTtlMs: governanceSetting("knowledgeCacheTtlMs"),
    knowledgeReadMaxBytes: governanceSetting("knowledgeReadMaxBytes"),
    /** 目录/状态命令在 service 冷启动时可能超过默认 runner 超时。 */
    knowledgeListTimeoutMs: governanceSetting("knowledgeListTimeoutMs"),
    knowledgeListRetries: governanceSetting("knowledgeListRetries"),
    knowledgeCheckTimeoutMs: governanceSetting("knowledgeCheckTimeoutMs"),
    knowledgeAddTimeoutMs: governanceSetting("knowledgeAddTimeoutMs"),
    /** 技能导入：来源拉取预算、落盘预算与暂存保留，默认值与护栏的唯一属主是 governance.ts。 */
    skillImportSourceTimeoutMs: governanceSetting("skillImportSourceTimeoutMs"),
    skillImportSourceMaxBytes: governanceSetting("skillImportSourceMaxBytes"),
    skillImportSourceMaxEntries: governanceSetting(
      "skillImportSourceMaxEntries",
    ),
    skillImportStagingTtlMs: governanceSetting("skillImportStagingTtlMs"),
    skillImportStagedMaxSources: governanceSetting(
      "skillImportStagedMaxSources",
    ),
    skillImportScanDepth: governanceSetting("skillImportScanDepth"),
    /** 插件 ZIP 上传与解压后的字节预算；默认值与护栏唯一属主是 governance.ts。 */
    pluginZipMaxBytes: governanceSetting("pluginZipMaxBytes"),
    /** MCP 市场：读取预算、缓存时长与并发，默认值与护栏的唯一属主是 governance.ts。 */
    mcpMarketplaceFetchTimeoutMs: governanceSetting(
      "mcpMarketplaceFetchTimeoutMs",
    ),
    mcpMarketplaceReadMaxBytes: governanceSetting("mcpMarketplaceReadMaxBytes"),
    mcpMarketplaceCacheTtlMs: governanceSetting("mcpMarketplaceCacheTtlMs"),
    mcpMarketplaceFetchConcurrency: governanceSetting(
      "mcpMarketplaceFetchConcurrency",
    ),
    /** 媒体处理：执行超时与镜头/片段数量上限。 */
    mediaProcessTimeoutMs: governanceSetting("mediaProcessTimeoutMs"),
    mediaProcessMaxFrames: governanceSetting("mediaProcessMaxFrames"),
    mediaProcessMaxClips: governanceSetting("mediaProcessMaxClips"),
    /** 媒体驱动：沙箱执行超时、代理请求超时、请求数与响应体积上限。 */
    mediaDriverExecutionTimeoutMs: governanceSetting(
      "mediaDriverExecutionTimeoutMs",
    ),
    mediaDriverRequestTimeoutMs: governanceSetting(
      "mediaDriverRequestTimeoutMs",
    ),
    mediaDriverMaxRequests: governanceSetting("mediaDriverMaxRequests"),
    mediaDriverMaxResponseBytes: governanceSetting(
      "mediaDriverMaxResponseBytes",
    ),
    /** ComfyUI：请求超时与输出下载字节上限。 */
    comfyuiRequestTimeoutMs: governanceSetting("comfyuiRequestTimeoutMs"),
    comfyuiMaxOutputBytes: governanceSetting("comfyuiMaxOutputBytes"),
    /** 画布节点资产：单文件字节上限。 */
    canvasNodeAssetMaxBytes: governanceSetting("canvasNodeAssetMaxBytes"),
    /** 本机 CLI Agent 驱动与群聊治理数值：默认值与护栏唯一属主是 governance.ts。 */
    cliDriverStartupTimeoutMs: governanceSetting("cliDriverStartupTimeoutMs"),
    cliDriverProbeCacheTtlMs: governanceSetting("cliDriverProbeCacheTtlMs"),
    hostMcpBridgeTimeoutMs: governanceSetting("hostMcpBridgeTimeoutMs"),
    groupChatMaxActiveMembers: governanceSetting("groupChatMaxActiveMembers"),
    /** 每个本机 CLI 驱动的认证与模型偏好（原生登录 / 宿主供应商注入）。 */
    cliDriverPreferences: z
      .record(z.string().min(1).max(100), cliDriverPreferenceSchema)
      .default({}),
  })
  .refine(
    (settings) =>
      isValidOscillationThresholds(
        settings.oscillationWarnThreshold,
        settings.oscillationStopThreshold,
      ),
    {
      path: ["oscillationStopThreshold"],
      message:
        "oscillationStopThreshold must be greater than oscillationWarnThreshold",
    },
  );

export const modelInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().min(1),
  /** 标识用户供应商实例（BYOK，§5）；内置目录无实例时缺省。 */
  providerInstanceId: z.string().min(1).optional(),
  /** 实例显示名（BYOK 分组头用）；内置目录缺省。 */
  providerName: z.string().min(1).optional(),
  /** 支持图像输入（前端「视觉」徽标）。 */
  vision: z.boolean().optional(),
  /** 上下文窗口 token 数（前端量级徽标）。 */
  contextWindow: z.number().int().positive().optional(),
  /** 单次回复最大输出 token 数（上下文条「预留输出」段的来源，见 provider-contracts）。 */
  maxOutputTokens: z.number().int().positive().optional(),
  /** 思考档位声明（实例模型行的 reasoningEfforts；缺席 = 全档位可选）。 */
  reasoningEfforts: z.array(z.string().min(1)).optional(),
});

export const chatSessionIdSchema = identifierSchema;

export const chatToolActivitySchema = z.object({
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(["running", "completed"]),
  input: z.record(z.string(), z.unknown()).optional(),
  output: z.record(z.string(), z.unknown()).optional(),
  outputSummary: z.string().optional(),
  artifacts: z.array(toolArtifactSchema).optional(),
});

export const chatSessionSummarySchema = z.object({
  id: chatSessionIdSchema,
  taskId: chatSessionIdSchema.optional(),
  title: z.string(),
  updatedAt: timestampSchema,
  projectId: projectIdSchema,
  mode: projectKindSchema,
});

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  /** 该段正文第一个字到达的时刻（ISO；服务端组装时打点，轨迹时间轴用）。 */
  at: timestampSchema.optional(),
});

export const thinkingBlockSchema = z.object({
  type: z.literal("thinking"),
  thinking: z.string(),
  /** 该段思考第一个字到达的时刻（ISO）。 */
  at: timestampSchema.optional(),
});

export const toolBlockSchema = z.object({
  type: z.literal("tool"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(["running", "completed"]),
  input: z.record(z.string(), z.unknown()).optional(),
  output: z.record(z.string(), z.unknown()).optional(),
  outputSummary: z.string().optional(),
  artifacts: z.array(toolArtifactSchema).optional(),
  /**
   * 归属的 run（一次请求）：对话历史落库后刷新，界面据此回答「这次调用属于哪轮
   * 对话」并按轮折叠/分账本。旧数据无此字段（可选向前兼容）。
   */
  runId: z.string().min(1).optional(),
  /** 起止时刻（ISO）：轨迹账本的时间列与耗时列的数据源；旧数据无此字段。 */
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
  /** 子代理归因（DEC-19）：该调用发生在哪个具名子代理里；主 agent 调用缺省。 */
  agentName: z.string().min(1).optional(),
  /** 派发调用 id：渲染层据此把子代理内部工具路由进子代理视图，不进主对话。 */
  agentCallId: z.string().min(1).optional(),
});

/**
 * 后台任务通知块（DEC-15）：后台子代理 / 长命令的终态通知在转录里的落库形态。
 * 与 `task.notification` 流事件同源（服务端同一份事实写两处：事件管实时、块管回放），
 * 渲染为静默通知行，不是 assistant 正文也不是工具行。
 */
export const taskNotificationBlockSchema = z.object({
  type: z.literal("task_notification"),
  taskId: z.string().min(1).max(128),
  kind: z.enum(["subagent", "command"]),
  label: z.string().min(1).max(2_000),
  status: z.enum(["completed", "failed", "canceled"]),
  summary: z.string().min(1).max(8_000),
  nextStep: z.string().max(2_000).optional(),
  /** 派发调用 id：后台子代理结算时据此关掉目录条目。 */
  agentCallId: z.string().min(1).optional(),
  /** 通知产生时刻（ISO）。 */
  at: timestampSchema.optional(),
});

export const imageBlockSchema = z.object({
  type: z.literal("image"),
  assetId: z.string().min(1),
  url: z.url(),
  mimeType: z.string().min(1),
  source: z.enum(["upload", "canvas-ref"]),
  name: z.string().min(1).optional(),
});

export const imageModelMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("image-model"),
  id: z.string().min(1),
  label: z.string().min(1),
});

export const brandKitAssetMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("brand-kit-asset"),
  id: z.string().min(1),
  label: z.string().min(1),
  assetType: brandKitAssetTypeSchema,
  textContent: z.string().nullable().optional(),
  fileUrl: z.url().nullable().optional(),
});

export const skillMentionBlockSchema = z.object({
  type: z.literal("mention"),
  mentionType: z.literal("skill"),
  id: z.string().min(1),
  label: z.string().min(1),
  slug: z.string().min(1),
});

export const mentionBlockSchema = z.union([
  imageModelMentionBlockSchema,
  brandKitAssetMentionBlockSchema,
  skillMentionBlockSchema,
]);

export const contentBlockSchema = z.union([
  textBlockSchema,
  thinkingBlockSchema,
  toolBlockSchema,
  imageBlockSchema,
  mentionBlockSchema,
  taskNotificationBlockSchema,
]);

export const chatMessageSchema = z.object({
  id: identifierSchema,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  toolActivities: z.array(chatToolActivitySchema).nullable().optional(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
  createdAt: timestampSchema,
});

export const chatMessageCreateRequestSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  toolActivities: z.array(chatToolActivitySchema).nullable().optional(),
  contentBlocks: z.array(contentBlockSchema).nullable().optional(),
});

export const assetBucketSchema = z.enum(["project-assets", "user-avatars"]);

export const assetObjectSchema = z.object({
  id: identifierSchema,
  bucket: assetBucketSchema,
  objectPath: z.string().min(1),
  mimeType: z.string().min(1).nullable(),
  byteSize: z.number().int().nonnegative().nullable(),
  instanceId: instanceIdSchema,
  projectId: projectIdSchema.nullable(),
  createdAt: timestampSchema,
});

export type AssetBucket = z.infer<typeof assetBucketSchema>;
export type AssetObject = z.infer<typeof assetObjectSchema>;

export type TextBlock = z.infer<typeof textBlockSchema>;
export type ThinkingBlock = z.infer<typeof thinkingBlockSchema>;
export type ToolBlock = z.infer<typeof toolBlockSchema>;
export type ImageBlock = z.infer<typeof imageBlockSchema>;
export type MessageMention = z.infer<typeof messageMentionSchema>;
export type MentionBlock = z.infer<typeof mentionBlockSchema>;
export type ImageAttachment = z.infer<typeof imageAttachmentSchema>;
export type ImageGenerationPreference = z.infer<
  typeof imageGenerationPreferenceSchema
>;
export type VideoGenerationPreference = z.infer<
  typeof videoGenerationPreferenceSchema
>;
export type ContentBlock = z.infer<typeof contentBlockSchema>;
export type ChatSessionSummary = z.infer<typeof chatSessionSummarySchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatMessageCreateRequest = z.infer<
  typeof chatMessageCreateRequestSchema
>;
export type ChatToolActivity = z.infer<typeof chatToolActivitySchema>;
export const harnessStorageMetricsQuerySchema = z.object({
  rootTaskId: z.uuid().optional(),
});

const harnessContentMetricsSchema = z.object({
  objectCount: z.number().int().nonnegative(),
  objectBytes: z.number().int().nonnegative(),
  nodeCount: z.number().int().nonnegative(),
  nodeLogicalBytes: z.number().int().nonnegative(),
});

export const harnessStorageMetricsResponseSchema = z.object({
  instance: harnessContentMetricsSchema,
  pgRelations: z.array(
    z.object({
      relation: z.string(),
      physicalBytes: z.number().int().nonnegative(),
    }),
  ),
  task: harnessContentMetricsSchema
    .extend({
      rootTaskId: z.uuid(),
      inlineBytes: z.number().int().nonnegative(),
      logicalBytes: z.number().int().nonnegative(),
      warnBytes: z.number().int().positive(),
      overWarning: z.boolean(),
    })
    .optional(),
});

export const marketSourceValidateRequestSchema = z
  .object({
    url: z.url().refine((value) => /^https?:\/\//u.test(value), {
      message: "市场地址必须是 http(s) 地址。",
    }),
  })
  .strict();

export const marketSourceValidateResponseSchema = z
  .object({
    url: z.string(),
    name: z.string().nullable(),
    description: z.string().nullable(),
    count: z.number().int().min(0),
    kind: z.string().nullable(),
  })
  .strict();

export type MarketSourceValidateRequest = z.infer<
  typeof marketSourceValidateRequestSchema
>;
export type MarketSourceValidateResponse = z.infer<
  typeof marketSourceValidateResponseSchema
>;

export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export type RunCreateRequest = z.infer<typeof runCreateRequestSchema>;
export type RunCreateResponse = z.infer<typeof runCreateResponseSchema>;
export type CanvasSummary = z.infer<typeof canvasSummarySchema>;
export type ProjectSummary = z.infer<typeof projectSummarySchema>;
export type { CanvasContent };
export type CanvasDetail = z.infer<typeof canvasDetailSchema>;
