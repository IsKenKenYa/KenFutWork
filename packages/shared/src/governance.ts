import { z } from "zod";

/**
 * agent 治理可调数值的唯一默认值/护栏属主（DEC-17/DEC-18，用户拍板：桌面 BYOK，
 * key 不是我们提供的，一切限额必须用户可调）。
 *
 * 口径（AGENTS.md「运行时 tunables」硬约束）：一切运行时可调数值，代码里只允许
 * 出现这里的 DEFAULTS 与区间护栏（shared 的 `instanceSettingsSchema` 直接引用
 * 本模块常量，禁止另写一份字面量）；覆盖入口只有两个——`instance_settings` 表
 * （设置页）与 env 兜底（`resolveGovernanceEnvOverrides`）。表里的越界值
 * （手改/旧数据）在读侧钳回护栏，不报错也不放行。
 */

export const AGENT_GOVERNANCE_DEFAULTS = {
  /** 已知窗口时，摘要后近期原始消息的保留目标；不是实际保留数。 */
  compactKeepMessages: 20,
  /** 窗口未知时的保留目标，自动与显式维护共用。 */
  compactFallbackKeepMessages: 6,
  /** 发给模型时保留的最近图片张数；更早的图片换成文字占位，0 表示全部卸载。 */
  contextKeepRecentImages: 2,
  /** 工具结果超过该字符数时外置到工作目录文件，模型只收到一段说明。 */
  toolResultOffloadMaxChars: 32_000,
  /** 单个外置文件最多写入的字节数；超出只保留前缀并在说明里标注。 */
  toolResultOffloadMaxBytes: 33_554_432,
  /** 较早的工具结果超过该字符数时折叠成摘要占位；较新的原文保持不动。 */
  toolResultPruneThresholdChars: 8_000,
  /** 每次模型请求保留原文的最近工具结果条数；更早的才按阈值折叠。 */
  toolResultPruneKeepRecent: 6,
  /** 工具卡终态输出超过该字节数时保留头尾，余下按 truncated.ref 取回。 */
  toolOutputPreviewBytes: 8_192,
  /** 未被索引引用的记忆正文闲置超过该天数才进入回收区。 */
  memoryOrphanRetentionDays: 30,
  /** 回收区文件保留天数，过期后才永久删除。 */
  memoryRecoverableWindowDays: 30,
  /** 记忆整理（重复合并/孤立回收/过期清理）的周期扫描间隔，单位毫秒。 */
  memoryMaintenanceIntervalMs: 3_600_000,
  /** 子代理派生深度上限：1 = 子代理不得再派生（禁孙代理）。 */
  subagentMaxDepth: 1,
  /** 后台任务（子代理/长命令）同时运行上限。 */
  subagentMaxConcurrency: 4,
  /** 轮末闸门续轮上限：防挂死后台任务导致无限续轮（DEC-15/18）。 */
  subagentMaxContinuations: 50,
  /** LLM 请求级重试上限（含首次；0 = 不重试）。 */
  llmRequestMaxRetries: 10,
  /** LLM 请求无限重试（用户显式开启，治持续 429 的不稳定上游）。 */
  llmInfiniteRetry: false,
  /** Code 模式 execute 命令超时（毫秒）。 */
  executeTimeoutMs: 120_000,
  /** 仅计真实模型请求无事件时间；工具执行和人审等待不计，0关闭。 */
  agentStreamIdleTimeoutMs: 180_000,
  /**
   * 流式 delta 合批刷新间隔（毫秒）。模型 token 事件先拼进缓冲，按该节奏落库并推送
   * 快照帧；间隔越大服务端事务与前端整帧渲染越少，过大则输出显得迟滞。
   */
  agentStreamFlushIntervalMs: 80,
  /** Code 宿主通知通道断线后的重连间隔（毫秒）。 */
  codeUiReconnectDelayMs: 1_000,
  /** Task 自动归档的周期扫描间隔；只影响发现旧 Task 的时延。 */
  taskAutoArchiveScanIntervalMs: 3_600_000,
  /** 插件声明卡片最多展示的键值行数；超出按顺序截掉。 */
  pluginCardMaxFields: 8,
  /** 插件声明卡片单个值的字符上限；超出截断并保留开头。 */
  pluginCardFieldValueMaxChars: 120,
  /** 插件 ZIP 上传与解压后的字节预算；同时约束压缩包与解压总量。 */
  pluginZipMaxBytes: 20_971_520,
  /** MCP 页面的单页与私有结果缓存容量，单位字节。 */
  mcpAppMaxBytes: 16_777_216,
  /** Harness 持久化正文外置阈值，单位字节。 */
  harnessContentOffloadBytes: 65_536,
  harnessCaptureFullState: false,
  /** 单次运行的模型主循环调用次数上限。 */
  agentMaxTurns: 50,
  oscillationWarnThreshold: 3,
  oscillationStopThreshold: 4,
  /** 根 Task 持有内容的容量告警阈值，单位字节。 */
  harnessSessionWarnBytes: 104_857_600,
  harnessOrphanGraceMs: 86_400_000,
  harnessGcBatchSize: 256,
  harnessGcIntervalMs: 3_600_000,
  /** MCP 缓存的结果条数与同时打开的页面数量。 */
  mcpAppMaxPages: 128,
  /** 本机浏览器一次性连接入口有效期（5 分钟，仍严格一次性消费）。 */
  localAccessTicketTtlMs: 300_000,
  /** 浏览器接入会话期限；不涉及官方账户登录。 */
  localAccessSessionMaxAgeMs: 2_592_000_000,
  /** 数据目录迁移等待本机工作结束时的状态复核间隔。 */
  localDataMigrationPollMs: 250,
  /** launcher等待本机服务冷启动的总预算；接通前只能使用env兜底。 */
  localServiceStartupTimeoutMs: 120_000,
  /** 冷启动健康复核间隔，同时约束单次健康请求的等待。 */
  localServiceStartupPollMs: 1_000,
  /** 画布导出布局与素材的tar总量预算。 */
  canvasExportMaxBytes: 268_435_456,
  /** 文件读取/编辑的单文件预算；分页展示不改变观察版本。 */
  codeReadMaxBytes: 1_048_576,
  codeReadPageCharacters: 8_000,
  codeSearchMaxResults: 1_000,
  codeSearchMaxBytes: 1_048_576,
  codePatchMaxBytes: 1_048_576,
  /** 导入媒体供应商 TypeScript 文件的字节预算。 */
  mediaDriverMaxSourceBytes: 1_048_576,
  codePdfMaxPages: 10,
  codePdfRenderScale: 1,
  /** Code 附件：宿主协商分块预算，已提交私有内容随 Task 生命周期保留。 */
  codeAttachmentMaxBytes: 20_971_520,
  codeAttachmentChunkMaxBytes: 524_288,
  codeAttachmentMaxChunks: 64,
  codeAttachmentMaxConcurrent: 16,
  codeAttachmentStagedMaxBytes: 67_108_864,
  codeAttachmentUploadTtlMs: 300_000,
  codeAttachmentMaxPerInput: 8,
  codeAttachmentMaxRetries: 1,
  codeAttachmentRetryDelayMs: 500,
  /** 进程采集与模型预览独立；yield 不是进程 deadline。 */
  processMaxOutputBytes: 67_108_864,
  processPreviewMaxChars: 8_000,
  processYieldMs: 1_000,
  processKillGraceMs: 2_000,
  /** Codemode 一次性脚本源码的字节上限（超出请拆成多批脚本）。 */
  codemodeMaxScriptBytes: 262_144,
  /** 每个人类连接同时打开的真实终端上限。 */
  terminalMaxSessions: 4,
  sandboxProbeTimeoutMs: 5_000,
  /** Flow 网关控制面单次请求的等待预算；网关或其库卡住时宿主不能无限挂起。 */
  flowGatewayControlTimeoutMs: 10_000,
  /**
   * Dify 容器拉起后的初始化重试与单请求预算。
   * 全新卷首次冷启动要跑数据库迁移 + api 就绪；本机实测 gunicorn 监听前约 5 分 20 秒，
   * 90×2s=180s 仍会在 api 尚未监听时耗尽，误报 `fetch failed` 并把安装态置为 error。
   * 300×2s=600s 覆盖慢盘冷启动，用户仍可通过实例设置调小/调大。
   */
  flowEngineBootstrapAttempts: 300,
  flowEngineBootstrapRetryMs: 2_000,
  flowEngineBootstrapRequestTimeoutMs: 10_000,
  /** Computer Use：单个桌面动作（点击/输入/截屏）超时（毫秒）。 */
  computerUseActionTimeoutMs: 10_000,
  /** Computer Use：观察树文本预算（字节），超限按优先级裁剪。 */
  computerUseObserveMaxBytes: 32_768,
  /** Computer Use：截图内联 base64 预算（字节），超限只回文字摘要。 */
  computerUseScreenshotMaxBytes: 262_144,
  /** Computer Use：单个 run 内动作数上限（防失控连点）。 */
  computerUseMaxActionsPerRun: 200,
  /** Computer Use：控制租约会话时长上限（毫秒）。 */
  computerUseSessionMaxMs: 1_800_000,
  /** AX树深度、单节点子项、标题/值和语义动作列表预算。 */
  computerUseAxMaxDepth: 8,
  computerUseAxMaxChildren: 120,
  computerUseAxTitleMaxChars: 200,
  computerUseAxValueMaxChars: 300,
  computerUseAxMaxActions: 12,
  /** 输入事件间隔；原生控件需要追踪down/up，0仅适用于明确可处理即时输入的目标。 */
  computerUseInputDelayMs: 100,
  /** MCP HTTP的SSE心跳间隔；0关闭，默认与官方SDK一致。 */
  computerUseMcpKeepAliveMs: 15_000,
  /** SAG2 知识库：每轮自动检索注入（KB-2 默认开启；关闭时侧栏常驻提示）。 */
  knowledgeAutoInject: true,
  /** SAG2 知识库：纯本地匹配档（-F）；显式开启才降级，默认不自动切（KB-4）。 */
  knowledgeLocalMatch: false,
  /** SAG2 知识库：单次检索结果条数（上游 -m，KB-7 默认 5）。 */
  knowledgeMaxResults: 5,
  /** SAG2 知识库：相关性门槛——命中数低于它则不注入（CLI JSON 无证据分，KB-2）。 */
  knowledgeMinHits: 1,
  /** SAG2 知识库：单次检索超时（毫秒；语义检索经 Jev 云侧，留足余量）。 */
  knowledgeSearchTimeoutMs: 30_000,
  /** SAG2 知识库：同时进行的自动检索上限（超出本轮跳过，不排队拖慢对话）。 */
  knowledgeMaxConcurrentSearches: 2,
  /** SAG2 知识库：每轮证据块的字符预算（超出裁剪并标记）。 */
  knowledgeEvidenceMaxChars: 6_000,
  /** SAG2 知识库：检索缓存有效期（毫秒，0 = 不缓存）。 */
  knowledgeCacheTtlMs: 300_000,
  /** SAG2 知识库：knowledge_read 单文件读取预算（字节）。 */
  knowledgeReadMaxBytes: 1_048_576,
  /** SAG2 知识库：目录/状态命令超时（service 冷启动实测可超过 30s）。 */
  knowledgeListTimeoutMs: 120_000,
  /** SAG2 知识库：目录/状态命令有限重试次数（0 = 不重试）。 */
  knowledgeListRetries: 1,
  /** SAG2 知识库：注册根前的 `check` 短预算（冷启动超时即按未知覆盖继续 add）。 */
  knowledgeCheckTimeoutMs: 8_000,
  /** SAG2 知识库：`add` 首次建库预算（要拉起 service 并索引）。 */
  knowledgeAddTimeoutMs: 120_000,
  /** 技能导入：拉取 git 仓库或写入 zip 包的总等待预算（毫秒）。 */
  skillImportSourceTimeoutMs: 120_000,
  /** 技能导入：单个来源解压落盘的字节预算（zip 解压后与 git 仓库快照同一口径）。 */
  skillImportSourceMaxBytes: 20_971_520,
  /** 技能导入：单个来源的文件与目录条目数上限。 */
  skillImportSourceMaxEntries: 10_000,
  /** 技能导入：暂存来源的保留时长（毫秒），到期删除暂存目录。 */
  skillImportStagingTtlMs: 1_800_000,
  /** 技能导入：同一实例同时保留的暂存来源数上限，超出时删除最早暂存的来源。 */
  skillImportStagedMaxSources: 8,
  /** 技能导入：在 git 仓库或 zip 包里查找技能目录的层数上限（含最外层目录）。 */
  skillImportScanDepth: 5,
  /** MCP 市场：读取市场清单与插件定义文件时，单个请求的等待预算（毫秒）。 */
  mcpMarketplaceFetchTimeoutMs: 15_000,
  /** MCP 市场：单个文件（市场清单、`.mcp.json`、`plugin.json`）的字节上限。 */
  mcpMarketplaceReadMaxBytes: 2_097_152,
  /** MCP 市场：读取结果视为新鲜的时长（毫秒），到期后先给旧结果再在后台重读。 */
  mcpMarketplaceCacheTtlMs: 21_600_000,
  /** MCP 市场：同时读取的插件数上限。 */
  mcpMarketplaceFetchConcurrency: 12,
  /** 媒体处理：单次 FFmpeg/FFprobe 执行超时（毫秒）。 */
  mediaProcessTimeoutMs: 120_000,
  /** 媒体处理：镜头切分抽帧上限。 */
  mediaProcessMaxFrames: 500,
  /** 媒体处理：单次拼接片段数量上限。 */
  mediaProcessMaxClips: 50,
  /** 媒体驱动：沙箱方法单次执行超时（毫秒）。 */
  mediaDriverExecutionTimeoutMs: 120_000,
  /** 媒体驱动：宿主代理单次 HTTP 请求超时（毫秒）。 */
  mediaDriverRequestTimeoutMs: 30_000,
  /** 媒体驱动：单次方法执行最多发起的代理请求数。 */
  mediaDriverMaxRequests: 32,
  /** 媒体驱动：宿主代理 HTTP 响应体字节上限。 */
  mediaDriverMaxResponseBytes: 33_554_432,
  /** ComfyUI：单次请求超时（毫秒）。 */
  comfyuiRequestTimeoutMs: 30_000,
  /** ComfyUI：输出文件下载字节上限。 */
  comfyuiMaxOutputBytes: 134_217_728,
  /** 画布节点资产：单文件上传字节上限。 */
  canvasNodeAssetMaxBytes: 20_971_520,
  /** 本机 CLI Agent 驱动：子进程启动与握手超时（毫秒）。 */
  cliDriverStartupTimeoutMs: 20_000,
  /** 本机 CLI Agent 驱动：可执行文件与登录态探测缓存时长（毫秒，0 = 不缓存）。 */
  cliDriverProbeCacheTtlMs: 30_000,
  /** Run 级回环 MCP 工具桥：单次宿主工具调用超时（毫秒）。 */
  hostMcpBridgeTimeoutMs: 120_000,
  /** 多 Agent 群聊：单个群聊同时运行的成员 Agent 并发上限。 */
  groupChatMaxActiveMembers: 4,
} as const;

export type AgentGovernanceValue = keyof typeof AGENT_GOVERNANCE_DEFAULTS;

/** 新工作域数值落同一设置表 JSON 对象，避免每项重复增加列与存取分支。 */
export const RUNTIME_GOVERNANCE_KEYS = [
  "agentStreamIdleTimeoutMs",
  "agentStreamFlushIntervalMs",
  "compactKeepMessages",
  "compactFallbackKeepMessages",
  "contextKeepRecentImages",
  "toolResultOffloadMaxChars",
  "toolResultOffloadMaxBytes",
  "toolResultPruneThresholdChars",
  "toolResultPruneKeepRecent",
  "toolOutputPreviewBytes",
  "memoryOrphanRetentionDays",
  "memoryRecoverableWindowDays",
  "memoryMaintenanceIntervalMs",
  "codeUiReconnectDelayMs",
  "taskAutoArchiveScanIntervalMs",
  "pluginCardMaxFields",
  "pluginCardFieldValueMaxChars",
  "pluginZipMaxBytes",
  "mcpAppMaxBytes",
  "harnessContentOffloadBytes",
  "agentMaxTurns",
  "oscillationWarnThreshold",
  "oscillationStopThreshold",
  "harnessSessionWarnBytes",
  "harnessOrphanGraceMs",
  "harnessGcBatchSize",
  "harnessGcIntervalMs",
  "mcpAppMaxPages",
  "localAccessTicketTtlMs",
  "localAccessSessionMaxAgeMs",
  "localDataMigrationPollMs",
  "localServiceStartupTimeoutMs",
  "localServiceStartupPollMs",
  "canvasExportMaxBytes",
  "codeReadMaxBytes",
  "codeReadPageCharacters",
  "codeSearchMaxResults",
  "codeSearchMaxBytes",
  "codePatchMaxBytes",
  "mediaDriverMaxSourceBytes",
  "processMaxOutputBytes",
  "processPreviewMaxChars",
  "processYieldMs",
  "processKillGraceMs",
  "codemodeMaxScriptBytes",
  "sandboxProbeTimeoutMs",
  "flowGatewayControlTimeoutMs",
  "flowEngineBootstrapAttempts",
  "flowEngineBootstrapRetryMs",
  "flowEngineBootstrapRequestTimeoutMs",
  "codePdfMaxPages",
  "codePdfRenderScale",
  "codeAttachmentMaxBytes",
  "codeAttachmentChunkMaxBytes",
  "codeAttachmentMaxChunks",
  "codeAttachmentMaxConcurrent",
  "codeAttachmentStagedMaxBytes",
  "codeAttachmentUploadTtlMs",
  "codeAttachmentMaxPerInput",
  "codeAttachmentMaxRetries",
  "codeAttachmentRetryDelayMs",
  "terminalMaxSessions",
  "computerUseAxMaxDepth",
  "computerUseAxMaxChildren",
  "computerUseAxTitleMaxChars",
  "computerUseAxValueMaxChars",
  "computerUseAxMaxActions",
  "computerUseInputDelayMs",
  "computerUseMcpKeepAliveMs",
  "knowledgeMaxResults",
  "knowledgeMinHits",
  "knowledgeSearchTimeoutMs",
  "knowledgeMaxConcurrentSearches",
  "knowledgeEvidenceMaxChars",
  "knowledgeCacheTtlMs",
  "knowledgeReadMaxBytes",
  "knowledgeListTimeoutMs",
  "knowledgeListRetries",
  "knowledgeCheckTimeoutMs",
  "knowledgeAddTimeoutMs",
  "skillImportSourceTimeoutMs",
  "skillImportSourceMaxBytes",
  "skillImportSourceMaxEntries",
  "skillImportStagingTtlMs",
  "skillImportStagedMaxSources",
  "skillImportScanDepth",
  "mcpMarketplaceFetchTimeoutMs",
  "mcpMarketplaceReadMaxBytes",
  "mcpMarketplaceCacheTtlMs",
  "mcpMarketplaceFetchConcurrency",
  "mediaProcessTimeoutMs",
  "mediaProcessMaxFrames",
  "mediaProcessMaxClips",
  "mediaDriverExecutionTimeoutMs",
  "mediaDriverRequestTimeoutMs",
  "mediaDriverMaxRequests",
  "mediaDriverMaxResponseBytes",
  "comfyuiRequestTimeoutMs",
  "comfyuiMaxOutputBytes",
  "canvasNodeAssetMaxBytes",
  "cliDriverStartupTimeoutMs",
  "cliDriverProbeCacheTtlMs",
  "hostMcpBridgeTimeoutMs",
  "groupChatMaxActiveMembers",
] as const;
export type RuntimeGovernanceKey = (typeof RUNTIME_GOVERNANCE_KEYS)[number];

/** 布尔治理键：与数值键同落 `runtime_governance` jsonb，读侧各自钳回。 */
export const RUNTIME_GOVERNANCE_BOOL_KEYS = [
  "harnessCaptureFullState",
  "knowledgeAutoInject",
  "knowledgeLocalMatch",
] as const;
export type RuntimeGovernanceBoolKey =
  (typeof RUNTIME_GOVERNANCE_BOOL_KEYS)[number];

/** 覆盖值形态（env / 调用方传参）：键可缺、值可显式 undefined（exactOptionalPropertyTypes）。 */
export type AgentGovernanceOverrides = {
  compactKeepMessages?: number | undefined;
  compactFallbackKeepMessages?: number | undefined;
  contextKeepRecentImages?: number | undefined;
  toolResultOffloadMaxChars?: number | undefined;
  toolResultOffloadMaxBytes?: number | undefined;
  toolResultPruneThresholdChars?: number | undefined;
  toolResultPruneKeepRecent?: number | undefined;
  toolOutputPreviewBytes?: number | undefined;
  memoryOrphanRetentionDays?: number | undefined;
  memoryRecoverableWindowDays?: number | undefined;
  memoryMaintenanceIntervalMs?: number | undefined;
  subagentMaxDepth?: number | undefined;
  subagentMaxConcurrency?: number | undefined;
  llmRequestMaxRetries?: number | undefined;
  llmInfiniteRetry?: boolean | undefined;
  executeTimeoutMs?: number | undefined;
  agentStreamIdleTimeoutMs?: number | undefined;
  agentStreamFlushIntervalMs?: number | undefined;
  codeUiReconnectDelayMs?: number | undefined;
  taskAutoArchiveScanIntervalMs?: number | undefined;
  pluginCardMaxFields?: number | undefined;
  pluginCardFieldValueMaxChars?: number | undefined;
  pluginZipMaxBytes?: number | undefined;
  mcpAppMaxBytes?: number | undefined;
  harnessContentOffloadBytes?: number | undefined;
  harnessCaptureFullState?: boolean | undefined;
  agentMaxTurns?: number | undefined;
  oscillationWarnThreshold?: number | undefined;
  oscillationStopThreshold?: number | undefined;
  harnessSessionWarnBytes?: number | undefined;
  harnessOrphanGraceMs?: number | undefined;
  harnessGcBatchSize?: number | undefined;
  harnessGcIntervalMs?: number | undefined;
  mcpAppMaxPages?: number | undefined;
  localAccessTicketTtlMs?: number | undefined;
  localAccessSessionMaxAgeMs?: number | undefined;
  localDataMigrationPollMs?: number | undefined;
  localServiceStartupTimeoutMs?: number | undefined;
  localServiceStartupPollMs?: number | undefined;
  canvasExportMaxBytes?: number | undefined;
  codeReadMaxBytes?: number | undefined;
  codeReadPageCharacters?: number | undefined;
  codeSearchMaxResults?: number | undefined;
  codeSearchMaxBytes?: number | undefined;
  codePatchMaxBytes?: number | undefined;
  mediaDriverMaxSourceBytes?: number | undefined;
  codePdfMaxPages?: number | undefined;
  codePdfRenderScale?: number | undefined;
  codeAttachmentMaxBytes?: number | undefined;
  codeAttachmentChunkMaxBytes?: number | undefined;
  cliDriverStartupTimeoutMs?: number | undefined;
  cliDriverProbeCacheTtlMs?: number | undefined;
  hostMcpBridgeTimeoutMs?: number | undefined;
  groupChatMaxActiveMembers?: number | undefined;
  codeAttachmentMaxChunks?: number | undefined;
  codeAttachmentMaxConcurrent?: number | undefined;
  codeAttachmentStagedMaxBytes?: number | undefined;
  codeAttachmentUploadTtlMs?: number | undefined;
  codeAttachmentMaxPerInput?: number | undefined;
  codeAttachmentMaxRetries?: number | undefined;
  codeAttachmentRetryDelayMs?: number | undefined;
  processMaxOutputBytes?: number | undefined;
  processPreviewMaxChars?: number | undefined;
  processYieldMs?: number | undefined;
  processKillGraceMs?: number | undefined;
  codemodeMaxScriptBytes?: number | undefined;
  terminalMaxSessions?: number | undefined;
  sandboxProbeTimeoutMs?: number | undefined;
  flowGatewayControlTimeoutMs?: number | undefined;
  flowEngineBootstrapAttempts?: number | undefined;
  flowEngineBootstrapRetryMs?: number | undefined;
  flowEngineBootstrapRequestTimeoutMs?: number | undefined;
  subagentMaxContinuations?: number | undefined;
  computerUseActionTimeoutMs?: number | undefined;
  computerUseObserveMaxBytes?: number | undefined;
  computerUseScreenshotMaxBytes?: number | undefined;
  computerUseMaxActionsPerRun?: number | undefined;
  computerUseSessionMaxMs?: number | undefined;
  computerUseAxMaxDepth?: number | undefined;
  computerUseAxMaxChildren?: number | undefined;
  computerUseAxTitleMaxChars?: number | undefined;
  computerUseAxValueMaxChars?: number | undefined;
  computerUseAxMaxActions?: number | undefined;
  computerUseInputDelayMs?: number | undefined;
  computerUseMcpKeepAliveMs?: number | undefined;
  knowledgeAutoInject?: boolean | undefined;
  knowledgeLocalMatch?: boolean | undefined;
  knowledgeMaxResults?: number | undefined;
  knowledgeMinHits?: number | undefined;
  knowledgeSearchTimeoutMs?: number | undefined;
  knowledgeMaxConcurrentSearches?: number | undefined;
  knowledgeEvidenceMaxChars?: number | undefined;
  knowledgeCacheTtlMs?: number | undefined;
  knowledgeReadMaxBytes?: number | undefined;
  knowledgeListTimeoutMs?: number | undefined;
  knowledgeListRetries?: number | undefined;
  knowledgeCheckTimeoutMs?: number | undefined;
  knowledgeAddTimeoutMs?: number | undefined;
  skillImportSourceTimeoutMs?: number | undefined;
  skillImportSourceMaxBytes?: number | undefined;
  skillImportSourceMaxEntries?: number | undefined;
  skillImportStagingTtlMs?: number | undefined;
  skillImportStagedMaxSources?: number | undefined;
  skillImportScanDepth?: number | undefined;
  mcpMarketplaceFetchTimeoutMs?: number | undefined;
  mcpMarketplaceReadMaxBytes?: number | undefined;
  mcpMarketplaceCacheTtlMs?: number | undefined;
  mcpMarketplaceFetchConcurrency?: number | undefined;
  mediaProcessTimeoutMs?: number | undefined;
  mediaProcessMaxFrames?: number | undefined;
  mediaProcessMaxClips?: number | undefined;
  mediaDriverExecutionTimeoutMs?: number | undefined;
  mediaDriverRequestTimeoutMs?: number | undefined;
  mediaDriverMaxRequests?: number | undefined;
  mediaDriverMaxResponseBytes?: number | undefined;
  comfyuiRequestTimeoutMs?: number | undefined;
  comfyuiMaxOutputBytes?: number | undefined;
  canvasNodeAssetMaxBytes?: number | undefined;
};

const clampInt = (value: number, min: number, max: number): number =>
  Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.floor(value)))
    : min;

export const clampSubagentMaxDepth = (value: number): number =>
  clampInt(value, 1, 4);

export const clampSubagentMaxConcurrency = (value: number): number =>
  clampInt(value, 1, 16);

export const clampSubagentMaxContinuations = (value: number): number =>
  clampInt(value, 1, 200);

export const clampLlmRequestMaxRetries = (value: number): number =>
  clampInt(value, 0, 100);

export const clampExecuteTimeoutMs = (value: number): number =>
  clampInt(value, 5_000, 1_800_000);

export const clampCodeUiReconnectDelayMs = (value: number): number =>
  clampInt(
    value,
    AGENT_GOVERNANCE_LIMITS.codeUiReconnectDelayMs.min,
    AGENT_GOVERNANCE_LIMITS.codeUiReconnectDelayMs.max,
  );

export const clampComputerUseActionTimeoutMs = (value: number): number =>
  clampInt(value, 1_000, 120_000);

export const clampComputerUseObserveMaxBytes = (value: number): number =>
  clampInt(value, 4_096, 262_144);

export const clampComputerUseScreenshotMaxBytes = (value: number): number =>
  clampInt(value, 16_384, 2_097_152);

export const clampComputerUseMaxActionsPerRun = (value: number): number =>
  clampInt(value, 1, 2_000);

export const clampComputerUseSessionMaxMs = (value: number): number =>
  clampInt(value, 60_000, 86_400_000);

export const coerceLlmInfiniteRetry = (value: unknown): boolean =>
  value === true;

/** 供 `instanceSettingsSchema` 直接引用的区间护栏（与 clamp 同区间）。 */
export const AGENT_GOVERNANCE_LIMITS = {
  compactKeepMessages: { min: 1, max: 10_000 },
  compactFallbackKeepMessages: { min: 1, max: 10_000 },
  contextKeepRecentImages: { min: 0, max: 20 },
  toolResultOffloadMaxChars: { min: 1_024, max: 1_048_576 },
  toolResultOffloadMaxBytes: { min: 1_024, max: 1_073_741_824 },
  toolResultPruneThresholdChars: { min: 512, max: 1_048_576 },
  toolResultPruneKeepRecent: { min: 1, max: 100 },
  toolOutputPreviewBytes: { min: 1_024, max: 1_048_576 },
  memoryOrphanRetentionDays: { min: 1, max: 3_650 },
  memoryRecoverableWindowDays: { min: 1, max: 3_650 },
  memoryMaintenanceIntervalMs: { min: 60_000, max: 86_400_000 },
  subagentMaxDepth: { min: 1, max: 4 },
  subagentMaxConcurrency: { min: 1, max: 16 },
  llmRequestMaxRetries: { min: 0, max: 100 },
  executeTimeoutMs: { min: 5_000, max: 1_800_000 },
  // setTimeout的有符号32位上限；0显式关闭模型无输出计时。
  agentStreamIdleTimeoutMs: { min: 0, max: 2_147_483_647 },
  agentStreamFlushIntervalMs: { min: 20, max: 500 },
  codeUiReconnectDelayMs: { min: 100, max: 60_000 },
  taskAutoArchiveScanIntervalMs: { min: 10_000, max: 86_400_000 },
  pluginCardMaxFields: { min: 1, max: 20 },
  pluginCardFieldValueMaxChars: { min: 16, max: 2_000 },
  pluginZipMaxBytes: { min: 1_048_576, max: 1_073_741_824 },
  mcpAppMaxBytes: { min: 1_024, max: 1_073_741_824 },
  harnessContentOffloadBytes: { min: 1_024, max: 1_048_576 },
  agentMaxTurns: { min: 1, max: 500 },
  oscillationWarnThreshold: { min: 2, max: 20 },
  oscillationStopThreshold: { min: 3, max: 25 },
  harnessSessionWarnBytes: { min: 1_048_576, max: 1_099_511_627_776 },
  harnessOrphanGraceMs: { min: 60_000, max: 604_800_000 },
  harnessGcBatchSize: { min: 1, max: 4_096 },
  harnessGcIntervalMs: { min: 60_000, max: 86_400_000 },
  mcpAppMaxPages: { min: 1, max: 10_000 },
  localAccessTicketTtlMs: { min: 1_000, max: 3_600_000 },
  localAccessSessionMaxAgeMs: { min: 60_000, max: 31_536_000_000 },
  localDataMigrationPollMs: { min: 10, max: 60_000 },
  localServiceStartupTimeoutMs: { min: 100, max: 1_800_000 },
  localServiceStartupPollMs: { min: 10, max: 60_000 },
  canvasExportMaxBytes: { min: 1_024, max: 1_073_741_824 },
  codeReadMaxBytes: { min: 1_024, max: 67_108_864 },
  codeReadPageCharacters: { min: 128, max: 1_048_576 },
  codeSearchMaxResults: { min: 1, max: 100_000 },
  codeSearchMaxBytes: { min: 1_024, max: 67_108_864 },
  codePatchMaxBytes: { min: 1_024, max: 67_108_864 },
  mediaDriverMaxSourceBytes: { min: 1_024, max: 67_108_864 },
  codePdfMaxPages: { min: 1, max: 1_000 },
  codePdfRenderScale: { min: 0.25, max: 4 },
  // 私有附件驻内存 staging 最多 1GiB；单块还受固定 1MiB wire frame 物理护栏约束。
  codeAttachmentMaxBytes: { min: 0, max: 1_073_741_824 },
  codeAttachmentChunkMaxBytes: { min: 1, max: 1_048_576 },
  codeAttachmentMaxChunks: { min: 1, max: 4_096 },
  codeAttachmentMaxConcurrent: { min: 1, max: 64 },
  codeAttachmentStagedMaxBytes: { min: 0, max: 1_073_741_824 },
  codeAttachmentUploadTtlMs: { min: 1_000, max: 86_400_000 },
  codeAttachmentMaxPerInput: { min: 0, max: 128 },
  codeAttachmentMaxRetries: { min: 0, max: 100 },
  codeAttachmentRetryDelayMs: { min: 0, max: 60_000 },
  processMaxOutputBytes: { min: 1_024, max: 1_073_741_824 },
  processPreviewMaxChars: { min: 128, max: 1_048_576 },
  processYieldMs: { min: 1, max: 60_000 },
  processKillGraceMs: { min: 100, max: 30_000 },
  codemodeMaxScriptBytes: { min: 4_096, max: 4_194_304 },
  terminalMaxSessions: { min: 1, max: 100 },
  sandboxProbeTimeoutMs: { min: 100, max: 60_000 },
  flowGatewayControlTimeoutMs: { min: 1_000, max: 120_000 },
  flowEngineBootstrapAttempts: { min: 1, max: 600 },
  flowEngineBootstrapRetryMs: { min: 0, max: 30_000 },
  flowEngineBootstrapRequestTimeoutMs: { min: 1_000, max: 120_000 },
  subagentMaxContinuations: { min: 1, max: 200 },
  computerUseActionTimeoutMs: { min: 1_000, max: 120_000 },
  computerUseObserveMaxBytes: { min: 4_096, max: 262_144 },
  computerUseScreenshotMaxBytes: { min: 16_384, max: 2_097_152 },
  computerUseMaxActionsPerRun: { min: 1, max: 2_000 },
  computerUseSessionMaxMs: { min: 60_000, max: 86_400_000 },
  computerUseAxMaxDepth: { min: 1, max: 128 },
  computerUseAxMaxChildren: { min: 1, max: 100_000 },
  computerUseAxTitleMaxChars: { min: 0, max: 1_048_576 },
  computerUseAxValueMaxChars: { min: 0, max: 1_048_576 },
  computerUseAxMaxActions: { min: 1, max: 100_000 },
  computerUseInputDelayMs: { min: 0, max: 60_000 },
  computerUseMcpKeepAliveMs: { min: 0, max: 86_400_000 },
  knowledgeMaxResults: { min: 1, max: 100 },
  knowledgeMinHits: { min: 1, max: 100 },
  knowledgeSearchTimeoutMs: { min: 1_000, max: 300_000 },
  knowledgeMaxConcurrentSearches: { min: 1, max: 8 },
  knowledgeEvidenceMaxChars: { min: 256, max: 64_000 },
  knowledgeCacheTtlMs: { min: 0, max: 3_600_000 },
  knowledgeReadMaxBytes: { min: 1_024, max: 67_108_864 },
  knowledgeListTimeoutMs: { min: 5_000, max: 600_000 },
  knowledgeListRetries: { min: 0, max: 5 },
  knowledgeCheckTimeoutMs: { min: 1_000, max: 120_000 },
  knowledgeAddTimeoutMs: { min: 5_000, max: 600_000 },
  skillImportSourceTimeoutMs: { min: 5_000, max: 600_000 },
  skillImportSourceMaxBytes: { min: 1_048_576, max: 1_073_741_824 },
  skillImportSourceMaxEntries: { min: 100, max: 100_000 },
  skillImportStagingTtlMs: { min: 60_000, max: 86_400_000 },
  skillImportStagedMaxSources: { min: 1, max: 64 },
  skillImportScanDepth: { min: 1, max: 10 },
  mcpMarketplaceFetchTimeoutMs: { min: 1_000, max: 120_000 },
  mcpMarketplaceReadMaxBytes: { min: 262_144, max: 16_777_216 },
  mcpMarketplaceCacheTtlMs: { min: 60_000, max: 604_800_000 },
  mcpMarketplaceFetchConcurrency: { min: 1, max: 32 },
  mediaProcessTimeoutMs: { min: 5_000, max: 600_000 },
  mediaProcessMaxFrames: { min: 1, max: 5_000 },
  mediaProcessMaxClips: { min: 1, max: 500 },
  mediaDriverExecutionTimeoutMs: { min: 5_000, max: 600_000 },
  mediaDriverRequestTimeoutMs: { min: 1_000, max: 120_000 },
  mediaDriverMaxRequests: { min: 1, max: 1_000 },
  mediaDriverMaxResponseBytes: { min: 65_536, max: 268_435_456 },
  comfyuiRequestTimeoutMs: { min: 1_000, max: 300_000 },
  comfyuiMaxOutputBytes: { min: 1_048_576, max: 1_073_741_824 },
  canvasNodeAssetMaxBytes: { min: 1_024, max: 104_857_600 },
  cliDriverStartupTimeoutMs: { min: 3_000, max: 120_000 },
  cliDriverProbeCacheTtlMs: { min: 0, max: 300_000 },
  hostMcpBridgeTimeoutMs: { min: 5_000, max: 600_000 },
  groupChatMaxActiveMembers: { min: 1, max: 16 },
} as const;

/**
 * env 兜底解析：`KENFUTWORK_<大写字段名>`。数值只认可整数字符串；布尔认
 * `true/1/yes/on` 与 `false/0/no/off`（对齐 kimi `KIMI_CODE_INFINITE_RETRY` 口径）。
 * 非法值**忽略**（不抛错、不编值）——env 是兜底不是接口，写错了落表值/默认值。
 * 只输出有定义的键：调用方的 `??` 链与「有无覆盖」判定都不必滤 undefined。
 */
export function resolveGovernanceEnvOverrides(
  source: Record<string, string | undefined>,
): AgentGovernanceOverrides {
  const parseStrictInt = (raw: string | undefined): number | undefined => {
    if (raw === undefined || !/^[+-]?\d+$/u.test(raw.trim())) return undefined;
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  };
  const truthy = new Set(["true", "1", "yes", "on"]);
  const falsy = new Set(["false", "0", "no", "off"]);
  const parseBool = (raw: string | undefined): boolean | undefined => {
    if (raw === undefined) return undefined;
    const normalized = raw.trim().toLowerCase();
    if (truthy.has(normalized)) return true;
    if (falsy.has(normalized)) return false;
    return undefined;
  };

  const overrides: AgentGovernanceOverrides = {
    compactKeepMessages: parseStrictInt(
      source.KENFUTWORK_COMPACT_KEEP_MESSAGES,
    ),
    compactFallbackKeepMessages: parseStrictInt(
      source.KENFUTWORK_COMPACT_FALLBACK_KEEP_MESSAGES,
    ),
    contextKeepRecentImages: parseStrictInt(
      source.KENFUTWORK_CONTEXT_KEEP_RECENT_IMAGES,
    ),
    toolResultOffloadMaxChars: parseStrictInt(
      source.KENFUTWORK_TOOL_RESULT_OFFLOAD_MAX_CHARS,
    ),
    toolResultOffloadMaxBytes: parseStrictInt(
      source.KENFUTWORK_TOOL_RESULT_OFFLOAD_MAX_BYTES,
    ),
    toolResultPruneThresholdChars: parseStrictInt(
      source.KENFUTWORK_TOOL_RESULT_PRUNE_THRESHOLD_CHARS,
    ),
    toolResultPruneKeepRecent: parseStrictInt(
      source.KENFUTWORK_TOOL_RESULT_PRUNE_KEEP_RECENT,
    ),
    toolOutputPreviewBytes: parseStrictInt(
      source.KENFUTWORK_TOOL_OUTPUT_PREVIEW_BYTES,
    ),
    memoryOrphanRetentionDays: parseStrictInt(
      source.KENFUTWORK_MEMORY_ORPHAN_RETENTION_DAYS,
    ),
    memoryRecoverableWindowDays: parseStrictInt(
      source.KENFUTWORK_MEMORY_RECOVERABLE_WINDOW_DAYS,
    ),
    memoryMaintenanceIntervalMs: parseStrictInt(
      source.KENFUTWORK_MEMORY_MAINTENANCE_INTERVAL_MS,
    ),
    localDataMigrationPollMs: parseStrictInt(
      source.KENFUTWORK_LOCAL_DATA_MIGRATION_POLL_MS,
    ),
    localServiceStartupTimeoutMs: parseStrictInt(
      source.KENFUTWORK_LOCAL_SERVICE_STARTUP_TIMEOUT_MS,
    ),
    localServiceStartupPollMs: parseStrictInt(
      source.KENFUTWORK_LOCAL_SERVICE_STARTUP_POLL_MS,
    ),
    localAccessTicketTtlMs: parseStrictInt(
      source.KENFUTWORK_LOCAL_ACCESS_TICKET_TTL_MS,
    ),
    localAccessSessionMaxAgeMs: parseStrictInt(
      source.KENFUTWORK_LOCAL_ACCESS_SESSION_MAX_AGE_MS,
    ),
    subagentMaxDepth: parseStrictInt(source.KENFUTWORK_SUBAGENT_MAX_DEPTH),
    subagentMaxConcurrency: parseStrictInt(
      source.KENFUTWORK_SUBAGENT_MAX_CONCURRENCY,
    ),
    llmRequestMaxRetries: parseStrictInt(
      source.KENFUTWORK_LLM_REQUEST_MAX_RETRIES,
    ),
    llmInfiniteRetry: parseBool(source.KENFUTWORK_LLM_INFINITE_RETRY),
    executeTimeoutMs: parseStrictInt(source.KENFUTWORK_EXECUTE_TIMEOUT_MS),
    agentStreamIdleTimeoutMs: (() => {
      const value = parseStrictInt(
        source.KENFUTWORK_AGENT_STREAM_IDLE_TIMEOUT_MS,
      );
      return value !== undefined && value >= 0 ? value : undefined;
    })(),
    agentStreamFlushIntervalMs: parseStrictInt(
      source.KENFUTWORK_AGENT_STREAM_FLUSH_INTERVAL_MS,
    ),
    codeUiReconnectDelayMs:
      /^[+-]?\d+$/u.test(
        source.KENFUTWORK_CODE_UI_RECONNECT_DELAY_MS?.trim() ?? "",
      ) &&
      Number.isSafeInteger(Number(source.KENFUTWORK_CODE_UI_RECONNECT_DELAY_MS))
        ? Number(source.KENFUTWORK_CODE_UI_RECONNECT_DELAY_MS)
        : undefined,
    taskAutoArchiveScanIntervalMs: parseStrictInt(
      source.KENFUTWORK_TASK_AUTO_ARCHIVE_SCAN_INTERVAL_MS,
    ),
    pluginCardMaxFields: parseStrictInt(
      source.KENFUTWORK_PLUGIN_CARD_MAX_FIELDS,
    ),
    pluginCardFieldValueMaxChars: parseStrictInt(
      source.KENFUTWORK_PLUGIN_CARD_FIELD_VALUE_MAX_CHARS,
    ),
    pluginZipMaxBytes: parseStrictInt(source.KENFUTWORK_PLUGIN_ZIP_MAX_BYTES),
    mcpAppMaxBytes: parseStrictInt(source.KENFUTWORK_MCP_APP_MAX_BYTES),
    harnessCaptureFullState: parseBool(
      source.KENFUTWORK_HARNESS_CAPTURE_FULL_STATE,
    ),
    agentMaxTurns: parseStrictInt(source.KENFUTWORK_AGENT_MAX_TURNS),
    oscillationWarnThreshold: parseStrictInt(
      source.KENFUTWORK_OSCILLATION_WARN_THRESHOLD,
    ),
    oscillationStopThreshold: parseStrictInt(
      source.KENFUTWORK_OSCILLATION_STOP_THRESHOLD,
    ),
    harnessContentOffloadBytes: parseStrictInt(
      source.KENFUTWORK_HARNESS_CONTENT_OFFLOAD_BYTES,
    ),
    harnessSessionWarnBytes: parseStrictInt(
      source.KENFUTWORK_HARNESS_SESSION_WARN_BYTES,
    ),
    harnessOrphanGraceMs: parseStrictInt(
      source.KENFUTWORK_HARNESS_ORPHAN_GRACE_MS,
    ),
    harnessGcBatchSize: parseStrictInt(source.KENFUTWORK_HARNESS_GC_BATCH_SIZE),
    harnessGcIntervalMs: parseStrictInt(
      source.KENFUTWORK_HARNESS_GC_INTERVAL_MS,
    ),
    mcpAppMaxPages: parseStrictInt(source.KENFUTWORK_MCP_APP_MAX_PAGES),
    canvasExportMaxBytes: (() => {
      const value = parseStrictInt(source.KENFUTWORK_CANVAS_EXPORT_MAX_BYTES);
      return value !== undefined && value > 0 ? value : undefined;
    })(),
    codeReadMaxBytes: parseStrictInt(source.KENFUTWORK_CODE_READ_MAX_BYTES),
    codeReadPageCharacters: parseStrictInt(
      source.KENFUTWORK_CODE_READ_PAGE_CHARACTERS,
    ),
    codeSearchMaxResults: parseStrictInt(
      source.KENFUTWORK_CODE_SEARCH_MAX_RESULTS,
    ),
    codeSearchMaxBytes: parseStrictInt(source.KENFUTWORK_CODE_SEARCH_MAX_BYTES),
    codePatchMaxBytes: parseStrictInt(source.KENFUTWORK_CODE_PATCH_MAX_BYTES),
    mediaDriverMaxSourceBytes: parseStrictInt(
      source.KENFUTWORK_MEDIA_DRIVER_MAX_SOURCE_BYTES,
    ),
    codePdfMaxPages: parseStrictInt(source.KENFUTWORK_CODE_PDF_MAX_PAGES),
    codePdfRenderScale:
      source.KENFUTWORK_CODE_PDF_RENDER_SCALE?.trim() &&
      Number.isFinite(Number(source.KENFUTWORK_CODE_PDF_RENDER_SCALE))
        ? Number(source.KENFUTWORK_CODE_PDF_RENDER_SCALE)
        : undefined,
    codeAttachmentMaxBytes: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_MAX_BYTES,
    ),
    codeAttachmentChunkMaxBytes: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_CHUNK_MAX_BYTES,
    ),
    codeAttachmentMaxChunks: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_MAX_CHUNKS,
    ),
    codeAttachmentMaxConcurrent: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_MAX_CONCURRENT,
    ),
    codeAttachmentStagedMaxBytes: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_STAGED_MAX_BYTES,
    ),
    codeAttachmentUploadTtlMs: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_UPLOAD_TTL_MS,
    ),
    codeAttachmentMaxPerInput: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_MAX_PER_INPUT,
    ),
    codeAttachmentMaxRetries: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_MAX_RETRIES,
    ),
    codeAttachmentRetryDelayMs: parseStrictInt(
      source.KENFUTWORK_CODE_ATTACHMENT_RETRY_DELAY_MS,
    ),
    processMaxOutputBytes: parseStrictInt(
      source.KENFUTWORK_PROCESS_MAX_OUTPUT_BYTES,
    ),
    processPreviewMaxChars: parseStrictInt(
      source.KENFUTWORK_PROCESS_PREVIEW_MAX_CHARS,
    ),
    processYieldMs: parseStrictInt(source.KENFUTWORK_PROCESS_YIELD_MS),
    processKillGraceMs: parseStrictInt(source.KENFUTWORK_PROCESS_KILL_GRACE_MS),
    codemodeMaxScriptBytes: parseStrictInt(
      source.KENFUTWORK_CODEMODE_MAX_SCRIPT_BYTES,
    ),
    terminalMaxSessions: parseStrictInt(
      source.KENFUTWORK_TERMINAL_MAX_SESSIONS,
    ),
    sandboxProbeTimeoutMs: parseStrictInt(
      source.KENFUTWORK_SANDBOX_PROBE_TIMEOUT_MS,
    ),
    flowGatewayControlTimeoutMs: parseStrictInt(
      source.KENFUTWORK_FLOW_GATEWAY_CONTROL_TIMEOUT_MS,
    ),
    flowEngineBootstrapAttempts: parseStrictInt(
      source.KENFUTWORK_FLOW_ENGINE_BOOTSTRAP_ATTEMPTS,
    ),
    flowEngineBootstrapRetryMs: parseStrictInt(
      source.KENFUTWORK_FLOW_ENGINE_BOOTSTRAP_RETRY_MS,
    ),
    flowEngineBootstrapRequestTimeoutMs: parseStrictInt(
      source.KENFUTWORK_FLOW_ENGINE_BOOTSTRAP_REQUEST_TIMEOUT_MS,
    ),
    subagentMaxContinuations: parseStrictInt(
      source.KENFUTWORK_SUBAGENT_MAX_CONTINUATIONS,
    ),
    computerUseActionTimeoutMs: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_ACTION_TIMEOUT_MS,
    ),
    computerUseObserveMaxBytes: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_OBSERVE_MAX_BYTES,
    ),
    computerUseScreenshotMaxBytes: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_SCREENSHOT_MAX_BYTES,
    ),
    computerUseMaxActionsPerRun: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_MAX_ACTIONS_PER_RUN,
    ),
    computerUseSessionMaxMs: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_SESSION_MAX_MS,
    ),
    computerUseAxMaxDepth: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_AX_MAX_DEPTH,
    ),
    computerUseAxMaxChildren: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_AX_MAX_CHILDREN,
    ),
    computerUseAxTitleMaxChars: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_AX_TITLE_MAX_CHARS,
    ),
    computerUseAxValueMaxChars: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_AX_VALUE_MAX_CHARS,
    ),
    computerUseAxMaxActions: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_AX_MAX_ACTIONS,
    ),
    computerUseInputDelayMs: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_INPUT_DELAY_MS,
    ),
    computerUseMcpKeepAliveMs: parseStrictInt(
      source.KENFUTWORK_COMPUTER_USE_MCP_KEEP_ALIVE_MS,
    ),
    knowledgeAutoInject: parseBool(source.KENFUTWORK_KNOWLEDGE_AUTO_INJECT),
    knowledgeLocalMatch: parseBool(source.KENFUTWORK_KNOWLEDGE_LOCAL_MATCH),
    knowledgeMaxResults: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_MAX_RESULTS,
    ),
    knowledgeMinHits: parseStrictInt(source.KENFUTWORK_KNOWLEDGE_MIN_HITS),
    knowledgeSearchTimeoutMs: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_SEARCH_TIMEOUT_MS,
    ),
    knowledgeMaxConcurrentSearches: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_MAX_CONCURRENT_SEARCHES,
    ),
    knowledgeEvidenceMaxChars: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_EVIDENCE_MAX_CHARS,
    ),
    knowledgeCacheTtlMs: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_CACHE_TTL_MS,
    ),
    knowledgeReadMaxBytes: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_READ_MAX_BYTES,
    ),
    knowledgeListTimeoutMs: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_LIST_TIMEOUT_MS,
    ),
    knowledgeListRetries: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_LIST_RETRIES,
    ),
    knowledgeCheckTimeoutMs: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_CHECK_TIMEOUT_MS,
    ),
    knowledgeAddTimeoutMs: parseStrictInt(
      source.KENFUTWORK_KNOWLEDGE_ADD_TIMEOUT_MS,
    ),
    skillImportSourceTimeoutMs: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_SOURCE_TIMEOUT_MS,
    ),
    skillImportSourceMaxBytes: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_SOURCE_MAX_BYTES,
    ),
    skillImportSourceMaxEntries: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_SOURCE_MAX_ENTRIES,
    ),
    skillImportStagingTtlMs: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_STAGING_TTL_MS,
    ),
    skillImportStagedMaxSources: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_STAGED_MAX_SOURCES,
    ),
    skillImportScanDepth: parseStrictInt(
      source.KENFUTWORK_SKILL_IMPORT_SCAN_DEPTH,
    ),
    mcpMarketplaceFetchTimeoutMs: parseStrictInt(
      source.KENFUTWORK_MCP_MARKETPLACE_FETCH_TIMEOUT_MS,
    ),
    mcpMarketplaceReadMaxBytes: parseStrictInt(
      source.KENFUTWORK_MCP_MARKETPLACE_READ_MAX_BYTES,
    ),
    mcpMarketplaceCacheTtlMs: parseStrictInt(
      source.KENFUTWORK_MCP_MARKETPLACE_CACHE_TTL_MS,
    ),
    mcpMarketplaceFetchConcurrency: parseStrictInt(
      source.KENFUTWORK_MCP_MARKETPLACE_FETCH_CONCURRENCY,
    ),
    mediaProcessTimeoutMs: parseStrictInt(
      source.KENFUTWORK_MEDIA_PROCESS_TIMEOUT_MS,
    ),
    mediaProcessMaxFrames: parseStrictInt(
      source.KENFUTWORK_MEDIA_PROCESS_MAX_FRAMES,
    ),
    mediaProcessMaxClips: parseStrictInt(
      source.KENFUTWORK_MEDIA_PROCESS_MAX_CLIPS,
    ),
    mediaDriverExecutionTimeoutMs: parseStrictInt(
      source.KENFUTWORK_MEDIA_DRIVER_EXECUTION_TIMEOUT_MS,
    ),
    mediaDriverRequestTimeoutMs: parseStrictInt(
      source.KENFUTWORK_MEDIA_DRIVER_REQUEST_TIMEOUT_MS,
    ),
    mediaDriverMaxRequests: parseStrictInt(
      source.KENFUTWORK_MEDIA_DRIVER_MAX_REQUESTS,
    ),
    mediaDriverMaxResponseBytes: parseStrictInt(
      source.KENFUTWORK_MEDIA_DRIVER_MAX_RESPONSE_BYTES,
    ),
    comfyuiRequestTimeoutMs: parseStrictInt(
      source.KENFUTWORK_COMFYUI_REQUEST_TIMEOUT_MS,
    ),
    comfyuiMaxOutputBytes: parseStrictInt(
      source.KENFUTWORK_COMFYUI_MAX_OUTPUT_BYTES,
    ),
    canvasNodeAssetMaxBytes: parseStrictInt(
      source.KENFUTWORK_CANVAS_NODE_ASSET_MAX_BYTES,
    ),
    cliDriverStartupTimeoutMs: parseStrictInt(
      source.KENFUTWORK_CLI_DRIVER_STARTUP_TIMEOUT_MS,
    ),
    cliDriverProbeCacheTtlMs: parseStrictInt(
      source.KENFUTWORK_CLI_DRIVER_PROBE_CACHE_TTL_MS,
    ),
    hostMcpBridgeTimeoutMs: parseStrictInt(
      source.KENFUTWORK_HOST_MCP_BRIDGE_TIMEOUT_MS,
    ),
    groupChatMaxActiveMembers: parseStrictInt(
      source.KENFUTWORK_GROUP_CHAT_MAX_ACTIVE_MEMBERS,
    ),
  };
  return Object.fromEntries(
    Object.entries(overrides).filter(([, v]) => v !== undefined),
  ) as AgentGovernanceOverrides;
}

export function isValidOscillationThresholds(
  warn: number,
  stop: number,
): boolean {
  return warn < stop;
}

export function normalizeOscillationThresholds(warn: number, stop: number) {
  return {
    oscillationWarnThreshold: warn,
    oscillationStopThreshold: Math.max(stop, warn + 1),
  };
}

/** 治理字段在设置响应中的解析方式：DEFAULTS 打底并使用统一区间护栏。 */
export function governanceSetting<
  K extends keyof typeof AGENT_GOVERNANCE_LIMITS,
>(key: K) {
  const limits = AGENT_GOVERNANCE_LIMITS[key];
  const value = key === "codePdfRenderScale" ? z.number() : z.number().int();
  return value
    .min(limits.min)
    .max(limits.max)
    .default(AGENT_GOVERNANCE_DEFAULTS[key]);
}

export function governanceBoolSetting<
  K extends "llmInfiniteRetry" | RuntimeGovernanceBoolKey,
>(key: K) {
  return z.boolean().default(AGENT_GOVERNANCE_DEFAULTS[key]);
}

/** 布尔治理读取档：库 ?? env ?? 默认（与 resolveGovernanceNumber 同一优先级）。 */
export function resolveGovernanceBool<K extends RuntimeGovernanceBoolKey>(
  key: K,
  stored: boolean | null | undefined,
  overrides: AgentGovernanceOverrides = {},
): boolean {
  return (stored ?? overrides[key] ?? AGENT_GOVERNANCE_DEFAULTS[key]) === true;
}

/** 运行时读取档：库 ?? env ?? 默认，只在本属主统一钳回护栏。 */
export function resolveGovernanceNumber<
  K extends keyof typeof AGENT_GOVERNANCE_LIMITS,
>(
  key: K,
  stored: number | null | undefined,
  overrides: AgentGovernanceOverrides = {},
): number {
  const { min, max } = AGENT_GOVERNANCE_LIMITS[key];
  const value = stored ?? overrides[key] ?? AGENT_GOVERNANCE_DEFAULTS[key];
  if (key === "codePdfRenderScale")
    return Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : AGENT_GOVERNANCE_DEFAULTS[key];
  return clampInt(value, min, max);
}

export type AgentGovernanceNumericKey =
  | "subagentMaxDepth"
  | "subagentMaxConcurrency"
  | "llmRequestMaxRetries"
  | "executeTimeoutMs"
  | "agentStreamIdleTimeoutMs"
  | "subagentMaxContinuations"
  | "compactKeepMessages"
  | "compactFallbackKeepMessages"
  | "canvasExportMaxBytes"
  | "harnessContentOffloadBytes"
  | "harnessSessionWarnBytes"
  | "harnessOrphanGraceMs"
  | "harnessGcBatchSize"
  | "harnessGcIntervalMs"
  | "oscillationWarnThreshold"
  | "oscillationStopThreshold"
  | "agentMaxTurns"
  | "taskAutoArchiveScanIntervalMs";

export type AgentGovernanceSettings = Record<
  AgentGovernanceNumericKey,
  number
> & {
  llmInfiniteRetry: boolean;
  harnessCaptureFullState: boolean;
};

export type AgentGovernanceInputs = Record<AgentGovernanceNumericKey, string>;

export const AGENT_GOVERNANCE_FIELDS = [
  { key: "subagentMaxDepth", label: "子任务嵌套层级上限" },
  { key: "subagentMaxConcurrency", label: "后台任务并发上限" },
  { key: "llmRequestMaxRetries", label: "模型请求重试次数" },
  { key: "executeTimeoutMs", label: "命令超时（毫秒）" },
  { key: "agentStreamIdleTimeoutMs", label: "模型流无输出超时（毫秒）" },
  { key: "subagentMaxContinuations", label: "后台任务等待轮数上限" },
  { key: "compactKeepMessages", label: "上下文压缩保留消息数（已知窗口）" },
  {
    key: "compactFallbackKeepMessages",
    label: "上下文压缩保留消息数（未知窗口）",
  },
  { key: "canvasExportMaxBytes", label: "画布导出上限（字节）" },
  { key: "harnessContentOffloadBytes", label: "长文本自动存盘阈值（字节）" },
  { key: "harnessSessionWarnBytes", label: "会话容量告警（字节）" },
  { key: "harnessOrphanGraceMs", label: "废弃缓存保留时间（毫秒）" },
  { key: "harnessGcBatchSize", label: "单次清理上限" },
  { key: "harnessGcIntervalMs", label: "清理扫描间隔（毫秒）" },
  { key: "oscillationWarnThreshold", label: "死循环提示次数" },
  { key: "oscillationStopThreshold", label: "死循环自动停止次数" },
  { key: "agentMaxTurns", label: "单次运行轮次上限" },
  { key: "taskAutoArchiveScanIntervalMs", label: "自动归档扫描间隔（毫秒）" },
] as const satisfies readonly {
  key: AgentGovernanceNumericKey;
  label: string;
}[];

function isValidGovernanceNumber(
  key: AgentGovernanceNumericKey,
  value: number,
): boolean {
  const { min, max } = AGENT_GOVERNANCE_LIMITS[key];
  return Number.isInteger(value) && value >= min && value <= max;
}

/** 只选择真实响应的治理值，不把未返回的字段补成本地默认。 */
export function selectAgentGovernanceSettings(
  settings: AgentGovernanceSettings,
): AgentGovernanceSettings {
  if (
    !settings ||
    typeof settings.llmInfiniteRetry !== "boolean" ||
    typeof settings.harnessCaptureFullState !== "boolean" ||
    !AGENT_GOVERNANCE_FIELDS.every(({ key }) =>
      isValidGovernanceNumber(key, settings[key]),
    )
  )
    throw new Error("实例治理设置响应不完整，请重新加载。");
  return {
    ...Object.fromEntries(
      AGENT_GOVERNANCE_FIELDS.map(({ key }) => [key, settings[key]]),
    ),
    llmInfiniteRetry: settings.llmInfiniteRetry,
    harnessCaptureFullState: settings.harnessCaptureFullState,
  } as AgentGovernanceSettings;
}

export function governanceInputValues(
  settings: AgentGovernanceSettings,
): AgentGovernanceInputs {
  return Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [key, String(settings[key])]),
  ) as AgentGovernanceInputs;
}

export function validateAgentGovernanceInputs(
  inputs: AgentGovernanceInputs,
): string | null {
  const numbers = Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
      key,
      inputs[key].trim() ? Number(inputs[key]) : Number.NaN,
    ]),
  ) as Record<AgentGovernanceNumericKey, number>;
  for (const field of AGENT_GOVERNANCE_FIELDS) {
    if (!isValidGovernanceNumber(field.key, numbers[field.key])) {
      const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
      return `${field.label}需为 ${min}–${max} 整数`;
    }
  }
  if (
    !isValidOscillationThresholds(
      numbers.oscillationWarnThreshold,
      numbers.oscillationStopThreshold,
    )
  )
    return "死循环提示次数须小于自动停止次数";
  return null;
}

export function parseAgentGovernanceInputs(
  inputs: AgentGovernanceInputs,
  llmInfiniteRetry: boolean,
  harnessCaptureFullState = false,
): AgentGovernanceSettings | null {
  const numbers = Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
      key,
      inputs[key].trim() ? Number(inputs[key]) : Number.NaN,
    ]),
  ) as Record<AgentGovernanceNumericKey, number>;
  if (
    !AGENT_GOVERNANCE_FIELDS.every(({ key }) =>
      isValidGovernanceNumber(key, numbers[key]),
    )
  )
    return null;
  if (
    !isValidOscillationThresholds(
      numbers.oscillationWarnThreshold,
      numbers.oscillationStopThreshold,
    )
  )
    return null;
  return { ...numbers, llmInfiniteRetry, harnessCaptureFullState };
}

/**
 * Agent 自主调整运行与 Harness 参数的动态策略：
 * - `approve_global`（默认）：改动全局实例设置前触发用户审批确认；
 * - `auto_safe_range`：在 `AGENT_GOVERNANCE_LIMITS` 安全区间内免审批直接写入，记录修改历史并支持一键还原；
 * - `read_only`：仅允许 Agent 读取参数并给出建议，禁止直接写入。
 */
export const agentSettingsTuningPolicySchema = z.enum([
  "approve_global",
  "auto_safe_range",
  "read_only",
]);
export type AgentSettingsTuningPolicy = z.infer<
  typeof agentSettingsTuningPolicySchema
>;
export const AGENT_SETTINGS_TUNING_POLICY_DEFAULT: AgentSettingsTuningPolicy =
  "approve_global";

export const AGENT_SETTINGS_TUNING_POLICIES = [
  {
    id: "approve_global",
    label: "全局改动需审批",
    description: "Agent 改动全局参数前弹窗确认",
  },
  {
    id: "auto_safe_range",
    label: "安全区间内免审批",
    description: "安全范围内直接生效并可一键还原",
  },
  {
    id: "read_only",
    label: "仅允许读取",
    description: "Agent 仅可读取参数并给出建议",
  },
] as const satisfies readonly {
  id: AgentSettingsTuningPolicy;
  label: string;
  description: string;
}[];

export const agentGovernancePresetIdSchema = z.enum([
  "balanced",
  "deep-coding",
  "multi-agent",
  "economy",
  "resilient",
]);
export type AgentGovernancePresetId = z.infer<
  typeof agentGovernancePresetIdSchema
>;

export interface AgentGovernancePreset {
  readonly id: AgentGovernancePresetId;
  readonly label: string;
  readonly summary: string;
  readonly overrides: Partial<AgentGovernanceSettings>;
}

/** 面向不同能力方向的推荐运行预设（前端设置页与 Agent 自调工具共用单源）。 */
export const AGENT_GOVERNANCE_PRESETS: readonly AgentGovernancePreset[] = [
  {
    id: "balanced",
    label: "日常均衡（默认）",
    summary: "适合日常问答与常规修改",
    overrides: {},
  },
  {
    id: "deep-coding",
    label: "深度编码 / 长任务",
    summary: "提高轮次与超时上限 适合大重构",
    overrides: {
      agentMaxTurns: 150,
      executeTimeoutMs: 300_000,
      agentStreamIdleTimeoutMs: 300_000,
      subagentMaxContinuations: 100,
      compactKeepMessages: 30,
      compactFallbackKeepMessages: 10,
      llmRequestMaxRetries: 12,
      llmInfiniteRetry: false,
    },
  },
  {
    id: "multi-agent",
    label: "多代理并行",
    summary: "开放两层嵌套与高并发 适合并行调研",
    overrides: {
      subagentMaxDepth: 2,
      subagentMaxConcurrency: 8,
      subagentMaxContinuations: 100,
      agentMaxTurns: 100,
      executeTimeoutMs: 180_000,
      compactKeepMessages: 24,
    },
  },
  {
    id: "economy",
    label: "省 Token 轻量",
    summary: "收紧轮次与上下文保留 降低调用成本",
    overrides: {
      agentMaxTurns: 25,
      subagentMaxDepth: 1,
      subagentMaxConcurrency: 2,
      subagentMaxContinuations: 20,
      compactKeepMessages: 10,
      compactFallbackKeepMessages: 4,
      llmRequestMaxRetries: 5,
      llmInfiniteRetry: false,
    },
  },
  {
    id: "resilient",
    label: "弱网 / 抗限流",
    summary: "开启无限重试并延长流空闲超时",
    overrides: {
      llmInfiniteRetry: true,
      llmRequestMaxRetries: 20,
      agentStreamIdleTimeoutMs: 300_000,
      executeTimeoutMs: 180_000,
      agentMaxTurns: 80,
    },
  },
] as const;

export function buildPresetGovernanceSettings(
  presetId: AgentGovernancePresetId,
): AgentGovernanceSettings {
  const preset = AGENT_GOVERNANCE_PRESETS.find((item) => item.id === presetId);
  const base = Object.fromEntries(
    AGENT_GOVERNANCE_FIELDS.map(({ key }) => [
      key,
      AGENT_GOVERNANCE_DEFAULTS[key],
    ]),
  ) as Record<AgentGovernanceNumericKey, number>;
  return {
    ...base,
    llmInfiniteRetry: AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry,
    harnessCaptureFullState: AGENT_GOVERNANCE_DEFAULTS.harnessCaptureFullState,
    ...(preset?.overrides ?? {}),
  };
}

export function matchAgentGovernancePreset(
  settings: AgentGovernanceSettings,
): AgentGovernancePresetId | "custom" {
  for (const preset of AGENT_GOVERNANCE_PRESETS) {
    const target = buildPresetGovernanceSettings(preset.id);
    const sameNumbers = AGENT_GOVERNANCE_FIELDS.every(
      ({ key }) => settings[key] === target[key],
    );
    if (
      sameNumbers &&
      settings.llmInfiniteRetry === target.llmInfiniteRetry &&
      settings.harnessCaptureFullState === target.harnessCaptureFullState
    ) {
      return preset.id;
    }
  }
  return "custom";
}
