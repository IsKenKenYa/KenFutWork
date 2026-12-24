# 本机多 Agent 接入规划（吸收 OpenMausBot 驱动层）

> 状态：2026-12-23 第五版定稿，用户已拍板全部范围与交互决策，可进入 M0 源码核查并按 M1–M5 顺序实施。
>
> 目标：完整吸收开源项目 `milind-soni/OpenMausBot`（Apache License 2.0 核心部分，严格排除 `enterprise/`）中的全部本机 Agent 驱动与协议转换逻辑，不保留独立 OpenMausBot 桌面端或 MCP 插件。统一接进 KenFutWork 的 `AgentRuntimeProvider` 体系，实现接入本机多种 Agent、按对话选择 Agent、多 Agent 群聊（管理员显式分派 + 输入框 `@成员名` 唤起）、侧栏混排群聊与普通对话并显示不同图标，以及通过宿主回环 MCP 工具桥让各外部 Agent 会话完整调用 KenFutWork 的 Skill、其他 MCP、插件、画布等全部宿主能力。

## 1. 已拍板产品目标

1. **驱动范围与 OpenMausBot 一致**：完整适配 OpenMausBot 核心 `server/drivers/` 里的全部本机 Agent 驱动（具体清单以 M0 拉取目标 commit 源码核查为准，涵盖 Claude Code、Codex、OpenCode、Grok CLI、Cursor、Hermes 及通用出站 ACP CLI 等），与内置引擎和现有 Pi RPC 统一展示；未安装或不可用的驱动隐藏或标注原因，不展示空壳。
2. **仅吸收核心驱动代码**：不保留 OpenMausBot 桌面端依赖，也不保留 `plugins/mausbot/` MCP 控制插件。
3. **按对话选择 Agent**：主输入框与新建会话入口可选任意可用 Agent，选择结果绑定到该单条会话，不修改全局 `defaultHarnessId`。
4. **群聊、管理员显式分派与 `@成员名` 唤起**：
   - 支持创建包含多个 Agent 的群聊并指定 1 位管理员 Agent，支持内置引擎与各类本机 CLI Agent 混编。
   - 管理员调用派发工具时显式指定目标成员 `agentRef`，立刻启动对应成员子会话执行并关联任务板。
   - 用户在群聊输入框输入 `@成员名`（支持单人或多人）时，宿主直接唤起对应成员运行；未带 `@` 时默认交给管理员 Agent 处理并统筹分派。
5. **对话列表与图标区分**：侧栏同一对话列表按更新时间混排普通对话与群聊；不同 Agent 的普通对话显示对应图标；群聊展示独立群聊标识、管理员图标与成员数量角标，在视觉和文案上明确区分既有的「Task 折叠分组」（`packages/shared/src/code-task-groups.ts`）。
6. **按能力动态整合工具（L1 原生保留 + L2 宿主桥接）**：
   - 自带原生编码工具的外部 CLI（`capabilities.nativeTools === true`，如 Claude Code、Codex、OpenCode、DeepSeek Harness 等）：保留其原生文件读写、搜索、编辑与终端命令能力（工作目录绑定真实 Task 主目录，原生权限模式随会话只读/计划/写档位联动），通过回环 MCP 工具桥**仅注入 KenFutWork 宿主领域与协作能力**（画布工具与多模态截图、受控数据库防火墙工具、知识库、CAD/插件工具、Skill、其他已连 MCP、项目记忆、Goal、`ask_user_question`、`agent-teams` 任务板/消息板与群聊派发 `dispatch_group_member`），避免与原厂 L1 编码工具重叠冲突，同时系统提示词切换为精简宿主协作说明。
   - 极简内核型引擎（`capabilities.nativeTools === false`，如内置第一方引擎、Pi RPC）：由 KenFutWork 统一供给 L1 + L2 全部工具与完整模式提示词。
   - 外部原生工具调用以 `source: "external-native"` 透传前端展示（不触发内核回执误杀，亦不允许冒充宿主工具）；经工具桥回流执行的宿主工具维持严格内核回执与五档审批。
   - 支持按会话保存外部原生会话句柄（如 `--resume`、`thread/resume`、`session/load`）以吃满原厂 Prompt Cache；目录、认证模式变更或历史分支回退时自动失效重开。
7. **认证与模型双模式可选**：每个驱动均支持用户在「原生登录模式（默认）」与「宿主供应商注入模式（可选）」之间按需切换。

## 2. 核心架构：吸收驱动层 + 宿主回环 MCP 工具桥

本设计由 KenFutWork 宿主直接启动和管理各家本机 CLI 子进程。

```mermaid
flowchart LR
  UI["侧栏与主输入框 (支持 @成员名)"] --> Run["agentRuns (绑定真实 Task 与 executionScopes)"]
  Run --> Registry["Harness 驱动注册表 (AGENT_HARNESS_PROVIDER_CAPABILITY)"]
  Registry --> BuiltIn["内置引擎 first-party"]
  Registry --> Pi["Pi RPC (pi-rpc.ts)"]
  Registry --> Drivers["吸收自 OpenMausBot 的全部本机 CLI 驱动"]
  Drivers --> Sandbox["processSandbox (受控子进程 + 可选目录/域名白名单 + 退出确认)"]
  Sandbox --> CLI["本机 CLI 子进程 (保留原生工具)"]
  CLI -->|"stream-json / JSON-RPC / ACP 输出"| Drivers
  Drivers -->|"统一 StreamEvent (含发言者身份)"| UI
  CLI -->|"Streamable HTTP MCP 工具桥 (127.0.0.1 + 一次性密钥)"| Bridge["Run 级回环 MCP 工具桥"]
  Bridge -->|"AgentProviderTools.execute"| Tools["宿主统一工具注册表 (Skill / MCP / 插件 / 画布 / Goal / 记忆 / agent-teams / task)"]
```

### 2.1 吸收范围与开源许可合规

- **唯一吸收来源**：`milind-soni/OpenMausBot` 核心 Apache License 2.0 下的 `server/drivers/` 及必要的纯协议解析辅助模块；严禁复制或参考 `enterprise/` 商业专有目录。
- **只吸收驱动逻辑**：仅吸收「CLI 探测、登录状态检查、启动参数拼装、MCP 配置注入、供应商参数注入、原生输出流（`stream-json` / JSON-RPC / ACP）解析为统一事件、中断与清理」这些逻辑，归一为 KenFutWork 自有 TypeScript 模块（放入 `apps/server/src/agent/harness/`）。不引入对方 Electron 壳、独立 HTTP 服务、第二套会话表或第二套审批界面；构建与运行不依赖外部整份上游仓库。
- **法定义务**：合入代码的同一 PR 须在 `legal/THIRD-PARTY-NOTICES.md` 登记上游仓库、固定 commit SHA、Apache-2.0 许可、版权人与商业版可用性；保留上游版权声明与 `LICENSE` / `NOTICE` 文本；每个经修改的吸收文件头部注明已修改；不冒用上游商标。
- **仓库参考现状说明**：本仓 `references/` 目录下目前仅 `zcode`（50 项）非空，其余 19 个目录（`pi`、`codex`、`deepseek-harness`、`dsh-context`、`kimi-code`、`octop` 等）均为空目录。本设计依据本仓现有实现（`apps/server/src/agent/harness/pi-rpc.ts`、`apps/server/src/features/agent-teams/`、`zcode`）与 OpenMausBot 公开架构说明；M0 阶段拉取目标 commit 的 Apache-2.0 源码（排除 `enterprise/`）逐文件核查并记入 `docs/日志.md`。

### 2.2 Run 级回环 MCP 工具桥

- **统一复用先例**：抽出 `apps/server/src/agent/harness/pi-rpc.ts` 里已验证的「`127.0.0.1` 随机端口 + 一次性密钥 + `AgentProviderTools.execute` 转发」模式，建立通用模块 `apps/server/src/agent/harness/host-mcp-bridge.ts`，供 Pi RPC 和全部本机 CLI 驱动共用。
- **传输协议**：优先暴露单次 Run 生命周期的 Streamable HTTP MCP 端点（必要时按 CLI 要求提供 stdio 代理脚本转发到同一回环端口与密钥），把当前 Run 经 `toolAllowedForRun` 与权限闸门解析后的完整 `AgentProviderTools.catalog` 注入目标 CLI。
- **宿主工具完整覆盖**：
  - **Skill**：系统提示词目录与 `use_skill` 工具（经只读资源标识 `kenfutwork-skill:` / `kenfutwork-plugin-skill:` 读取数据库内容，不签发宿主机路径）。
  - **其他 MCP**：宿主级与 Task 级已连接的其他 MCP 服务工具。
  - **插件**：已启用插件注册的工具、提示段与钩子。
  - **画布**：Design 模式下的画布状态摘要、`inspect_canvas`、`manipulate_canvas`、截图与选区工具。
  - **协作与治理**：`GetGoal`、`VerifyGoal`、`ask_user_question`、项目记忆、`agent-teams` 任务板/消息板工具，以及群聊主会话的 `task` / `task_background` 成员派发工具。
- **工具执行路径说明**：
  - `ToolDefinition.layer` 区分 `primitive`（基础文件/搜索/命令/内置子任务）与 `host`（缺省，宿主领域与协作能力）。对 `nativeTools: true` 的外部驱动默认仅暴露 `host` 层工具（显式配置 `toolAllowlist` 时按白名单放行）；对 `nativeTools: false` 的引擎暴露完整目录。
  - 所有经 `host-mcp-bridge.ts` 注入的宿主工具一律回到 `AgentProviderTools.execute`，绑定真实 `Task`、`LocalActor`、`scopeGeneration`、`branchGeneration`、五档审批判定和工具回执（`tool.started` / `tool.completed`），同时触发插件工具钩子，并支持文本与多模态图像块（MCP `image`）透传。
  - 各 CLI 自身自带的本地文件读写、终端命令等原生工具按真实 Task `workingDirectory` 与会话权限档位运行，其原生工具观测事件以 `source: "external-native"` 透传给界面；命中宿主工具桥的调用跳过驱动侧重复发射，由宿主内核单源发出。
  - 若 `host-mcp-bridge.ts` 启动或注入失败，宿主直接返回可读错误并拒绝启动该次运行，不静默降级为缺失宿主工具的会话。

### 2.3 运行时能力一致对照矩阵

| 能力项 | 接入方式 | 差异处理与验证要求 |
| --- | --- | --- |
| Skill / MCP / 插件 / 画布 / 记忆 / Goal / 提问 | Run 级回环 MCP 工具桥 → `AgentProviderTools.execute` | M5 逐驱动实测通过；工具桥失败直接报错 |
| CLI 自带文件与命令工具 | 保持各 CLI 原生工具开启 | 经受控进程边界运行；驱动原生审批事件按上游能力转发到界面 |
| 流式输出与思考段 | 子进程 stdout 事件流实时翻译为 `StreamEvent`（`message.delta` / `thinking.delta`） | 某 CLI 若仅支持按段输出则按段转发，不伪造逐字效果 |
| 系统提示词与用户规则 | 由 `systemPromptRegistry` 组装后通过 CLI 系统提示词参数或首轮指令注入 | 逐驱动验证品牌、项目规则、Skill 目录与插件提示段生效 |
| 插件钩子（`PreToolUse` / `PostToolUse` / `Stop`） | 宿主工具桥执行前后与回合收尾统一触发 | 宿主工具调用钩子与内置引擎一致 |
| 会话上下文、压缩与分支 | 声明 `capabilities.context: "host"`，由宿主 `HarnessContextPort` 保存事件真相；新开或恢复时传入宿主历史 | 原生会话压缩仅在该驱动显式支持时开启，否则由宿主统一管理 |
| 中断与进程清理 | 经 `processSandbox` 停止受控进程并确认进程范围清空后再关闭工具桥 | 遵循既有 `stop_unconfirmed` 规则，不留孤儿进程 |
| token 用量统计 | 从各驱动事件流解析 `inputTokens` / `outputTokens` / `cachedInputTokens` 回传 `onUsage` | 某 CLI 未回传精确 token 时留空并标注「上游未提供」，不编造估值 |

## 3. 认证、供应商配置与进程沙箱

### 3.1 认证与模型双模式（可选配置）

用户可在驱动设置中为每个本机 CLI 选择以下两种模式之一（切换仅影响后续新发起的 Run）：

1. **原生登录模式（默认）**：
   - 直接复用该 CLI 在本机已完成的账号登录与默认模型（无需重复填写 API Key）。
   - 若本机尚未登录，探测结果返回可读提示及登录指引，不伪造可用状态。
2. **宿主供应商注入模式（可选）**：
   - 用户从 KenFutWork 既有 `modelProviders` / BYOK 设置中选择一个供应商实例与模型。
   - 启动 CLI 子进程时，由对应驱动把地址、模型名和凭据按该 CLI 支持的参数或环境变量注入；凭据遵循 `DEC-7` 边界，不进入日志、工具参数、持久化事件或普通 HTTP 响应。
   - 若目标 CLI 不支持某种注入协议，在设置页与启动校验阶段直接给出可读原因。

### 3.2 `processSandbox` 扩展与跨平台边界

当前 `apps/server/src/features/process-sandbox/types.ts` 默认不继承服务端 `process.env`，会把 `HOME` / `USERPROFILE` / `APPDATA` / `LOCALAPPDATA` 重定向到沙箱目录，且默认网络规则为空列表。为让本机 CLI 正常运行，需在 `processSandbox` 中新增仅限可信驱动注册时声明的显式放行项：

- **回环工具桥放行**：允许访问 `host-mcp-bridge.ts` 本次绑定的 `127.0.0.1:<随机端口>`。
- **原生登录目录白名单（仅原生登录模式）**：按目标 CLI 显式声明真实用户主目录下的对应登录配置目录（例如各自的凭证与配置文件目录），允许读取以及必要的令牌刷新写入，不放开整个用户主目录。
- **模型 API 域名放行**：原生登录模式按该 CLI 官方 API 域名放行；宿主供应商注入模式按用户所选供应商实例的基地址域名放行（仍受既有云元数据与域名安全策略校验）。
- **跨平台启动**：全部 CLI 子进程均经 `processSandbox` 启动，禁止在业务代码中裸调 `child_process.spawn`（Windows 核验 `.cmd` / `.exe` 路径与作业对象完整退出；macOS/Linux 核验路径与环境隔离）。
- **最小环境变量**：仅向子进程透传必要系统运行变量与本次驱动显式声明的环境变量，不批量透传服务端全部 `process.env`。

## 4. 通用宿主扩展与模块职责

### 4.1 模块目录规划

```text
apps/server/src/agent/harness/
├── host-mcp-bridge.ts       // 通用 Run 级回环 MCP 工具桥（Pi RPC 与全部 CLI 驱动共用）
├── pi-rpc.ts                // 既有 Pi RPC 驱动（改为复用 host-mcp-bridge.ts）
├── cli-detection.ts         // 本机 CLI 可执行文件与登录态探测（含缓存）
├── cli-driver-registry.ts   // 驱动清单、认证模式配置与图标类型元信息
└── drivers/                 // 从 OpenMausBot Apache-2.0 server/drivers/ 完整吸收的全部驱动
    └── ...                  // 文件划分与数量以 M0 核查 OpenMausBot 目标 commit 后保持一致
```

### 4.2 通用扩展点与跨端协议

1. **`provider-contract.ts` 与 `agent-runs`**：
   - `RegisteredHarnessProvider` 增加可选字段：`iconKind`（标准图标分类）、`authModes`（支持的认证模式）、`listAgents({ actor })`（返回可用 Agent 清单，含 `agentRef`、`displayName`、`providerId`、`iconKind`、`capabilities`、`authMode`、`unavailableReason`）。
   - 解析器支持 `<providerId>:<agentId>` 复合标识，精确匹配或归到对应驱动；未知标识继续报错。
   - `/api/instance/harness-providers` 按可信 `LocalActor` 返回可用 Agent 清单；单个驱动探测失败只记录告警并标明不可用原因，不阻断内置引擎与其他驱动。
2. **事件协议与投影（补齐发言者身份）**：
   - `packages/shared/src/events.ts` 中的 `message.delta`（及关联消息事件）增加可选发言者字段 `sender`：`{ agentRef, displayName, iconKind }`；单人内置对话可省略，群聊消息必须携带。
   - `code_ui_events` 投影同步保存并透出 `sender`，供前端消息流逐条展示发言 Agent 身份与图标。
3. **派发工具扩展（支撑管理员显式指定）**：
   - `apps/server/src/agent/subagent-definitions.ts` 与 `apps/server/src/agent/runtime.ts` 中的 `task` / `task_background` 工具增加可选字段 `agentRef`（与 `teamTaskId` 关联任务板记录）。
   - 当会话为群聊且管理员指定 `agentRef` 时，校验该 `agentRef` 属于当前群聊 `group_members`，然后立刻启动对应驱动的子会话执行任务并把输出汇总回群聊消息流。
4. **同步权威表与接口文档**：
   - 新增或调整的 `ctx` key 与扩展能力名，在实施 PR 中同步登记到 `docs/方案设计/改造计划.md` §4.2（单源权威表），不往 `app.ts` / `worker.ts` 堆积手工装配。
   - 同步更新 `packages/shared/src/harness-contracts.ts`、`packages/shared/src/events.ts`、`apps/server/src/openapi/registry.ts`、`docs/api/openapi.json`（`pnpm api:spec`）与 Apifox。
5. **区分入站与出站 ACP**：
   - 现有 `apps/server/src/features/acp/` 保持「外部编辑器（Zed / JetBrains）接入 KenFutWork」的入站定位；从 OpenMausBot 吸收的出站 ACP CLI 驱动属于 `apps/server/src/agent/harness/drivers/`。

## 5. 数据库前向迁移与治理参数

### 5.1 `code_ui_sessions` 前向 SQL 迁移

在 `docker/pg/migrations/` 新增 UTC 时间戳前向迁移（禁止修改历史迁移，须通过历史 SHA-256、空库全量重放与二次 no-op 验证）：

- **M1 前置核验**：先检查当前完整 schema 中 `code_ui_sessions.canvas_id` 是否仍为 `NOT NULL`；若仍为非空，同一前向迁移中改为可空，确保群聊与普通 Code 会话无需强制创建画布。
- **新增列与约束**：
  - `conversation_kind text NOT NULL DEFAULT 'single'`，检查约束 `IN ('single', 'group')`；
  - `agent_ref text NULL`：普通对话绑定的 Agent 标识（如 `first-party`、`codex:default`、`claude-code:default`）；历史记录为空时按 `first-party` 展示；
  - `group_admin_agent_ref text NULL`：群聊管理员 Agent 标识；检查约束要求未删除且 `conversation_kind = 'group'` 时非空、`conversation_kind = 'single'` 时为空；
  - `group_members jsonb NOT NULL DEFAULT '[]'::jsonb`：群聊成员列表（含 `agentRef`、`displayName`、`iconKind`、`role`），加 `jsonb_typeof(group_members) = 'array'` 约束；
- **索引**：新增 `(instance_id, conversation_kind, updated_at DESC)` 索引支撑侧栏混排按时间排序；新增 `(instance_id, agent_ref)` 局部索引（`WHERE agent_ref IS NOT NULL AND deleted_at IS NULL`）。
- **兼容规则**：保留 `instance_settings.defaultHarnessId` 作为新建空白会话的默认候选，禁止再用它覆盖或代替已有会话的 `agent_ref`。
- **删除墓碑规则**：遵循 `code_ui_sessions` 既有墓碑约束，删除会话或群聊时清空 `state`、派发元信息、`agent_ref`、`group_admin_agent_ref` 并把 `group_members` 置为 `'[]'::jsonb`，仅保留不透明 ID 与时间；同时级联清理 `agent_team_tasks`、`agent_team_messages` 与子会话记录，拒绝迟到消息复活已删群聊。

### 5.2 运行时可调数值（`DEC-18`）

以下参数优先复用 `packages/shared/src/governance.ts` 既有项，新增项统一登记进 `AGENT_GOVERNANCE_DEFAULTS` 与 `AGENT_GOVERNANCE_LIMITS`（业务代码禁止写固定数字字面量）：

- **直接复用既有项**：`executeTimeoutMs`、`agentStreamIdleTimeoutMs`、`agentMaxTurns`、`subagentMaxConcurrency`、`processYieldMs`、`processKillGraceMs`。
- **新增建议项**（默认值与区间在 M1 写入 `governance.ts` 并在设置页可调）：
  - `cliDriverStartupTimeoutMs`：CLI 子进程启动与协议握手超时（建议默认 `20_000`，区间 `3_000`–`120_000`）；
  - `cliDriverProbeCacheTtlMs`：本机 CLI 可用性与登录态探测结果缓存时长（建议默认 `30_000`，区间 `0`–`300_000`）；
  - `hostMcpBridgeTimeoutMs`：回环 MCP 工具桥单次工具调用超时（建议默认 `120_000`，区间 `5_000`–`600_000`）；
  - `groupChatMaxActiveMembers`：单个群聊同时运行的成员 Agent 并发上限（建议默认 `4`，区间 `1`–`16`）。

## 6. 群聊、管理员显式分派与 `@成员名` 唤起

直接复用仓库既有的 `apps/server/src/features/agent-teams/`（Postgres 表 `agent_team_tasks` 与 `agent_team_messages`，按 `(instance_id, root_task_id)` 隔离），不另建第二套任务板与消息板。

1. **会话结构**：
   - 每个群聊是 KenFutWork 内的一个根会话（`conversation_kind = 'group'`），绑定唯一真实 Task 与 `root_task_id`。
   - 成员允许混编：内置引擎 + 任意已探测可用的本机 CLI Agent + Pi RPC。
   - 成员 Agent 以子会话身份执行（复用 `code_ui_sessions.parent_session_id` / `root_session_id`），每个成员均通过同一个 `host-mcp-bridge.ts` 调用宿主工具，其目录与命令权限范围继承根 Task 的 `executionScopes`。
2. **两条触发路径**：
   - **管理员显式分派**：未带 `@` 的用户消息默认发给管理员 Agent；管理员使用 `team_task_create` / `team_task_update` 维护任务板（含依赖与 `write_paths` 冲突提醒），并显式调用 `task` / `task_background`（传入 `agentRef` 与可选 `teamTaskId`）立刻拉起目标成员执行，完成后把结果写入 `team_message_send` 并回到群聊汇总。
   - **用户输入 `@成员名` 直接唤起**：群聊输入框输入 `@` 弹出当前群聊成员候选列表；提交消息时携带结构化 `mentions: agentRef[]`（后端校验全部属于当前群聊成员），宿主跳过管理员转发，直接按并发上限并行或排队拉起被 `@` 的成员运行；每个成员的回复独立携带 `sender` 信息呈现在群聊消息流里。
3. **消息顺序、幂等与停止**：
   - 用户发送消息由宿主生成稳定业务幂等键（作用域为 `(instance_id, root_task_id)`）；同键同参数重放返回原结果，同键不同参数返回 409 冲突；删除后的迟到请求直接拒绝。
   - 同一群聊同时运行的成员数量不超过 `groupChatMaxActiveMembers`。
   - 点击停止时，同时取消管理员与该群聊下全部在途成员的 Run，等待各进程范围与回环工具桥释放完毕后再报告已停止。

## 7. 前端交互、图标与模式不变量

1. **会话级 Agent 选择与切换**：
   - 新建空白会话时在主输入框显示可用 Agent 选择器（仅列出内置引擎与本机实际可用的驱动；只有一个内置引擎时不渲染冗余选择器）。
   - **已发消息的普通对话禁止静默切换 Agent**：用户尝试切换时提供「新建对话」或「从当前节点创建分支」（将宿主事件存储的历史作为只读上下文传入新会话），避免上下文错乱。
   - **驱动失效处理**：若会话绑定的本机 CLI 被卸载或退出登录，历史对话保留为只读并显示原 Agent 名称、图标及「本机 Agent 不可用」提示，尝试继续发送时给出可读原因与处理指引，不静默切回内置引擎。
2. **设置页认证与模型切换**：
   - 在驱动设置行提供每个 CLI 的认证模式切换（原生登录 / 宿主供应商注入）；选择「宿主供应商注入」时才展示供应商与模型选择器。
3. **群聊创建与 `@成员名` 补全**：
   - 侧栏新建入口提供「新建对话」「新建群聊」；创建群聊时勾选参与成员并指定 1 位管理员。
   - 群聊输入框支持 `@` 触发成员候选下拉（含图标与名称），选中后以清晰标签呈现并在提交时传递结构化 `mentions`。
4. **侧栏列表区分与图标规则**：
   - 普通对话与群聊在同一对话列表按更新时间排序。
   - 明确区分「多 Agent 群聊」（独立群聊标识、管理员图标加成员数量角标）与既有的「Task 折叠分组」（文件夹容器）。
   - 内置标准图标映射表按 `iconKind` 渲染，覆盖从 OpenMausBot `server/drivers/` 吸收的全部驱动类型及 `first-party`、`pi`、`acp`；未命中时使用通用机器人图形。消息流内每条回复独立展示发言 Agent 的名称与图标。
5. **Design 模式不变量**：
   - Design 模式下同样允许选择已可用的本机 CLI Agent；右侧画布保持挂载，发送、切换、审批、恢复或 `@成员` 均不得抢占画布焦点；画布状态摘要与 `inspect_canvas` / `manipulate_canvas` / 截图工具通过 `host-mcp-bridge.ts` 提供。
6. **界面文案门禁**：
   - 所有新增标签与报错文案遵守 `apps/web/test/settings-copy-guard.test.ts` 与 `settings-rows-structure.test.tsx`，短语直接表达操作、原因与处理方法。

## 8. 实施里程碑与验证门禁

### M0：OpenMausBot 上游源码核查与可行性实测
- 选定 `milind-soni/OpenMausBot` 的具体 commit SHA，确认排除 `enterprise/` 目录后的 Apache-2.0 文件范围，导出 `server/drivers/` 的完整驱动清单（确保本规划驱动范围与上游保持一致）。
- 登记 `legal/THIRD-PARTY-NOTICES.md` 与版权声明草案。
- 逐驱动核验 Windows/macOS/Linux 下：① 可执行文件与登录态探测方式；② 原生登录目录路径与模型 API 域名清单；③ 宿主供应商与模型注入方式（参数与环境变量）；④ 挂载 `host-mcp-bridge.ts`（Streamable HTTP 或 stdio 代理）的实际方式；⑤ 输出流格式（逐字流式、思考段、原生审批事件、token 用量）；⑥ 取消后子进程树能否完整退出。

### M1：通用宿主底座、沙箱与数据迁移
- 抽出 `apps/server/src/agent/harness/host-mcp-bridge.ts`，将 `pi-rpc.ts` 改为复用该模块并回归测试通过。
- 扩展 `processSandbox` 支持受控回环工具桥放行、按驱动白名单的登录配置目录放行与目标 API 域名放行。
- 扩展 `provider-contract.ts`（`iconKind`、`authModes`、`listAgents`、复合 `agentRef` 解析）、`packages/shared/src/events.ts`（`sender`）、`packages/shared/src/harness-contracts.ts`、`/api/instance/harness-providers` 与 `apps/server/src/openapi/registry.ts`（同步 `pnpm api:spec` 与 Apifox）。
- 核验并执行 `code_ui_sessions` 前向 SQL 迁移（含 `canvas_id` 可空检查、约束、索引与删除清空规则），在 `packages/shared/src/governance.ts` 登记第 5.2 节治理项，在 `docs/方案设计/改造计划.md` §4.2 登记新增能力键。

### M2：完整吸收 OpenMausBot 全部本机 CLI 驱动
- 将 M0 核查后的全部 OpenMausBot Apache-2.0 驱动归一进 `apps/server/src/agent/harness/drivers/`，逐文件注明修改说明并完成 `THIRD-PARTY-NOTICES.md` 最终登记。
- 接入 `cli-detection.ts`、原生登录/宿主供应商注入双模式、原生工具保留与回环工具桥注入、卸载/未登录只读提示处理。
- 补齐各驱动单测与默认跳过的真实集成测试（`*.integration.test.ts`）。

### M3：群聊编排（显式分派 + `@成员名`）
- 扩展 `task` / `task_background` 支持 `agentRef` 与 `teamTaskId`（校验成员归属当前群聊）。
- 复用 `agent-teams` 接通管理员显式派发、输入框 `mentions` 直接唤起、并发上限、稳定幂等 `sendId`、全群停止释放与删除墓碑保护。

### M4：前端工作台
- 实现主输入框会话级 Agent 选择器、已发消息防静默切换（新建/分支）、设置页双认证模式切换、群聊创建入口、`@成员名` 补全与标签、侧栏普通对话/群聊混排与全部驱动图标规则、以及与「Task 折叠分组」的区分展示。
- 验证 Design 模式下外部 CLI 会话调用画布工具且不抢占画布焦点。

### M5：全仓门禁与能力一致性验收
- **能力一致性验收**：在各已接入本机 CLI 会话内实测调用 `use_skill`、其他已连接 MCP、插件工具、画布工具（Design 模式）、项目记忆、`GetGoal`/`VerifyGoal`、`ask_user_question`，验证 CLI 原生工具正常工作、双认证模式切换、流式输出、中断清理，以及群聊混编（管理员显式分派 + `@成员名` 直唤）。
- **异常与边界验收**：未安装/未登录隐藏或提示、运行中卸载 CLI 后历史保持只读、工具桥启动失败直接报错不降级、已发消息切换触发新建或分支、群聊并发同键重放与 409 参数冲突、删除后迟到消息不复活记录、日志与普通事件不含供应商 Key 与登录令牌。
- **全仓门禁**：`pnpm typecheck --force`、`pnpm lint`、`pnpm test`、`pnpm test:docs`、`pnpm test:env`、`pnpm api:spec`、`pnpm build`；数据库迁移通过空库全量重放与二次 no-op 校验；在 `docs/日志.md` 追加实施回执。
