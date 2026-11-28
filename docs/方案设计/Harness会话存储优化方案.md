# Harness 会话存储优化方案

状态：待审查的实施规格。日期：2026-11-28。源码核查基准：`252340b7` 及当日工作区。容量数据引用 [Harness 会话存储与 200 MB 修复计划](../调研/Harness会话存储与200MB修复计划.md) 的 2026-11-17 本机调查，此处采用本次确认的容量策略。各项性能数字均为拟实施的验收目标，尚未进行新实现的测试。

## 1. 目标与完成条件

继续使用 `embedded-postgres` PostgreSQL 17 和 LangGraph `PostgresSaver`，保留每个 superstep 同步确认持久化的行为。优化对象包括 Code/Design 共用的 Task 原生会话、子代理、恢复点、中间产物、截图和历史归档。用户在模型中看到的消息、工具结果、恢复位置及历史操作保持原有语义。

完成条件如下。

- 相同图片及相同大内容在同一实例内只保存一份实际正文。不同会话、子代理和分支可共享存储，同一实例内的 Task 读取授权仍独立。
- 消息新增或修改只产生新增内容及必要的索引和序列变更。保持全部有效恢复点，正常追加场景的持久化正文写入量随新增消息增长。
- `put`、`putWrites` 确认成功后，立即终止进程并重启也能恢复。保留未完成的工具调用、中断、审批、上下文压缩、历史分页、分支和回退所需数据。
- Task 删除立即撤销访问及执行权限，并最终移除仅被该 Task 使用的原生恢复点和附件。仍然可达的分支、归档、恢复准备操作受到保护。
- 旧数据转换后逐恢复点核验等价性，完成实际磁盘回收。失败时能够从一致的备份恢复。
- 容量治理以重复写入消除、外置阈值、容量告警和孤儿清理为主。会话可持续增长，独有的合法内容完整保存。正常多轮带图会话以几十 MiB 级别为设计目标，实际大小取决于独有内容和历史规模。

## 2. 当前实现与问题范围

### 2.1 已测数据

| 指标 | 本机调查结果 |
| --- | ---: |
| 单个异常会话 Run / 恢复点 / 截图 | 7 / 865 / 32 |
| `langgraph.checkpoint_blobs` 关系总占用 | 4.30 GiB |
| `langgraph.checkpoint_writes` 关系总占用 | 2.87 GiB |
| 两表合计 | 7.17 GiB |
| 两表可见记录的字段体积 | 约 6.91 GiB |
| `messages`、`__pregel_tasks` 中匹配的 PNG | 22,818 次 |
| 原始 PNG 唯一内容 | 18 张，共 3,080,389 B（2.94 MiB） |
| 重复原始 PNG | 4,122,616,304 B（3.84 GiB） |
| 单张图片最大出现次数 | 5,214 |

32 次截图是工具调用次数，18 张图片是已调查字段中的唯一 PNG 数。两者口径不同。重复原始 PNG 字节属于逻辑数据统计，实际可释放空间还受到 Base64 编码、TOAST 压缩、页、索引和旧行版本影响。原调查还记录了约 60 MiB 的 Code UI 数据与约 688 MiB 的实例 WAL，需要分别计量。

### 2.2 当前代码核查

| 模块 | 当前行为及影响 |
| --- | --- |
| `apps/server/src/agent/persistence/index.ts`、`supabase-checkpointer.ts` | `AgentPersistenceService` 延迟初始化，向运行时返回 `BaseCheckpointSaver` 和 `BaseStore`。数据库组装实际创建带独立连接池的 `PostgresSaver`，使用 `langgraph` schema。无数据库配置的内存实现继续用于原有场景。 |
| `apps/server/node_modules/@langchain/langgraph-checkpoint-postgres/dist/index.js`、`sql.js` | 当前安装版本 1.0.5。`put` 只为 `newVersions` 写通道，但每次保存整个变化后的通道值。`putWrites` 另开事务保存中间值。普通写入遇到同键保留原值，特定控制通道支持覆盖。`getTuple` 和 `list` 通过 `channel_versions` 查通道值并读取 pending writes。`(thread_id, checkpoint_ns, channel, version)` 是通道版本身份。 |
| `native-checkpoint-durability.ts` | `stream`、`streamEvents` 强制 `durability: "sync"`，下一步等待存储确认。 |
| `features/computer-use/tools.ts`、`agent/kernel-tools-bridge.ts` | `projectResult` 把图片 Base64 放入 `modelContent`，同时产生 `canonicalOutput` 和 `display`；工具桥接以 `modelContent` 作为模型结果，原始产物也可能进入 ToolMessage artifact。 |
| `features/computer-use/snapshot-archive.ts` | 仅在图片超过 UI 协议内联条件时归档。所谓 `digest` 实际由 `runId`、`toolCallId` 和媒体位置计算，写到 `computer-use-snapshots/<instanceId>/<taskId>/<digest>.png`，允许覆盖。替换部分 UI 和 canonicalOutput 后仍原样返回 modelContent。读取检查 Task 未删除。 |
| `features/blob/types.ts`、`namespace.ts`、`providers/local-fs.ts` | `BlobStore` 是对象存储入口，支持命名空间分派。本地 Provider 的普通 `upload` 使用 `writeFile`，缺少内容寻址对象所需的原子发布和同步写盘保证，需增加专用实现。 |
| `native-context-history.ts`、`native-context-archive.ts`、`native-checkpoint-archive.ts`、`native-manual-compaction.ts` | 历史通过 graph `getState` 读取准确 checkpoint。归档 URI 指向原生 checkpoint，压缩前会比对完整消息 `toDict()`；读取归档前后均需再检查授权，分页长度使用现有 UTF-16 code units 语义。压缩、手动 updateState 后原文仍有引用价值。 |
| `native-context-branch.ts`、`native-context-resources.ts` | 从选中 root checkpoint 沿 `parentConfig` 读取完整祖先链，逐份 `put` 并复制 pending writes，重绑定资源引用及历史边界。准备租约在 `BaseStore` 的 `native-context-preparations` 命名空间保存，失败时调用 `deleteThread` 清理私有目标。当前进程内集合不能承担跨进程协调。 |
| `features/code-ui/service.ts`、`repository.ts`、`history-edit.ts`、`task-archive-operations.ts` | 删除及归档先关闭执行资源。`beginCloseTask` 提升 scope/branch generation 并进入 revoking，删除清除 UI state、events、outputs，并保留部分会话与指令行。历史编辑可更换 `chat_sessions.thread_id`，因此只检查当前 thread 不能找到全部保留的历史。 |
| `features/chat/thread-service.ts`、`repository.ts` | 通过实例、会话、项目查询 thread 绑定。现有 `findSessionThread` 查询自身没有 `code_ui_sessions.deleted_at` 条件，需要在统一原生访问边界补全撤销约束。 |
| `features/code-ui/task-delete.integration.test.ts` | 当前真实集成测试明确要求删除后直接 `native.checkpointer.getTuple` 仍读到原 checkpoint。这一预期需要随删除规格修改。 |
| `docker/pg/migrations/20260324000007_agent_thread_persistence.sql` | 三张 LangGraph 恢复表、store 和 SDK 迁移账本已有 SQL 定义；checkpoint 主键为 `(thread_id, checkpoint_ns, checkpoint_id)`，writes 还包含 task_id、idx。现有表按 thread 寻址，缺少统一的实例和存活引用关系。 |
| `packages/shared/src/governance.ts`、`contracts.ts`、`features/settings/settings-service.ts` | 已有数值默认值、有效区间、环境变量解析和设置服务机制。`toolResultOffloadMaxBytes` 和 `computerUseScreenshotMaxBytes` 控制其他环节，不能代替存储外置与会话容量治理。 |

此次核查使用现有源码和依赖，没有读取实际会话正文。当前工作区已有上下文请求字符统计等迁移改动，实施时以届时已确认的迁移账本及最终 schema 为准。

### 2.3 增长原因

设一个会话保存 K 个持续追加的消息版本，每次增加一条平均正文大小为 S 的消息，则现有 `messages` 通道累计保存量约为 `S × K × (K+1) / 2`，即 O(K²)。单个大图片留在消息列表中时，后续每个版本又包含它，`putWrites` 及 `__pregel_tasks` 中的中间值还可能包含同一正文。同步 durability 确认的是状态已提交，存储内容可以通过稳定引用共享。

其他持久化面也需纳入核查。包括 UI state/events/outputs、工具结果 offload、Task 附件、`langgraph.store`、运行元数据和上下文请求记录。独立的用户项目文件、可重新生成的缓存和系统 WAL 分别统计。现有界面投影仍为 UI 权威来源，原生 checkpoint 仍为执行上下文权威来源。

## 3. 架构选型

当前锁定的 LangGraph JS 为 1.4.16、`@langchain/langgraph-checkpoint` 为 1.1.5、PostgresSaver 为 1.0.5。LangChain 默认 `AgentState` 使用 `MessagesValue`，本机安装的 LangGraph 已导出 `MessagesDeltaValue`。

| 方案 | 优点 | 条件与代价 | 决定 |
| --- | --- | --- | --- |
| 仅包装 PostgresSaver，并把大对象换成引用 | 不改变 Graph 状态与恢复协议，能立刻消除大媒体重复字节；容易兼容旧值 | 每个消息列表仍会产生全部引用及小文本的副本，持久化增长仍有 O(K²) 成分 | 作为统一存储入口 |
| 改为 `MessagesDeltaValue` | LangGraph 记录每步增量，可利用原生 reducer 恢复 | Deep Agents/LangChain 的主代理和子代理默认消息状态需要全面接入新 channel；现有写入、压缩与 `updateState` 语义需重新验证。当前 `BaseCheckpointSaver.getDeltaChannelHistory` 逐个 `getTuple` 沿祖先查询，深历史恢复可能出现大量 SQL 往返。跨旧状态迁移、分支与保留基线的风险较大。其他通道和媒体仍需另行去重 | 本轮继续使用现有消息状态 |
| 独立消息版本与共享的不可变消息序列 | 每条消息正文单独保存，checkpoint 只引用序列；追加、更改和跨分支复用都有确定的存储行为，任意恢复点直接定位根序列 | 需要版本化编码、持久序列索引、引用回收和完整 SDK 兼容测试。若只用 `message_id` 作为正文主键，历史会被覆盖；若每版仍写整张 ID 清单，引用本身仍会放大 | **选定，与 PostgresSaver 包装及大对象外置合并实施** |

最终采用 PostgresSaver 外层编码和解码、实例内内容寻址对象库、独立不可变消息版本及持久序列索引。继续使用 PostgreSQL 原表管理 checkpoint 身份、channel version、metadata 和 writes，原有 SDK 的 superstep 机制继续运行。运行时解码后的结果仍为原生 LangChain 消息及 LangGraph 状态。

```mermaid
flowchart TD
    T[真实 Task / Run / 子代理身份] --> S[AgentPersistenceService]
    G[LangGraph 消息与中间状态] --> S
    S --> E[版本化存储编码器]
    E --> P[PostgresSaver]
    P --> C[原生 checkpoint 与 writes 轻量引用]
    E --> N[Postgres 不可变消息版本及序列节点]
    N --> B[实例私有 SHA-256 Blob]
    U[Computer Use 快照及 UI 历史] --> N
    C --> N
    R[恢复 / 模型输入 / 历史 / 分支] --> S
    D[Task 删除及历史引用] --> H[持久引用与回收服务]
    H --> C
    H --> N
    H --> B
```

## 4. 统一大对象与引用设计

### 4.1 存储数据结构

以下为拟新增内部 SQL 表的逻辑名称及字段。最终 DDL 随对应 Phase 的前向迁移提交。所有内容及关系键包含 `instance_id`，通过复合外键防止串用其他实例的数据。实例物理删除时级联清除归属、墓碑和引用，文件清理由实例删除操作持有独占回收权限完成。

| 表（建议放在 `langgraph` 内部 schema） | 主键及主要字段 | 用途 |
| --- | --- | --- |
| `content_objects` | `(instance_id, sha256)`，`byte_length`、`storage_codec`、`stored_length`、`created_at` | 实际正文摘要及文件状态。SHA-256 对原始字节计算，压缩后仍用原摘要。 |
| `value_nodes` | `(instance_id, node_hash)`，`format_version`、`kind`、`payload`、`logical_bytes` | 小型不可变值、消息版本、序列节点、结构化值根。`payload` 使用有明确类型的内部编码。 |
| `value_node_edges` | `(instance_id, parent_hash, slot)`，`child_hash` 或 `object_sha256` | 节点对子节点或正文的有序关系；父、子均受外键约束。`slot` 表示数组索引或字段位置。 |
| `thread_owners` | 全局唯一 `thread_id`，`instance_id`、原始根 Task ID、存储状态、授权代际 | 把 SDK 的全局 thread 身份映射为唯一实例归属；持久保存历史 thread 和准备目标，当前 chat 绑定只是其中一种引用。 |
| `checkpoint_storage_roots` | 实例、原生物理行类型及完整主键、位置，`node_hash` | 将 `checkpoint_blobs`、`checkpoint_writes` 及需要外置的 checkpoint/metadata 字段作为内容图的根。实际行新增、覆盖和删除时同步更新。 |
| `thread_references` | 实例、引用类型、来源稳定 ID、`thread_id`、namespace、可选精确 checkpoint ID | 活跃/归档 Task、历史边界、原文归档、准备租约、独立导出任务的保留来源。整条 thread 引用可保护所有 namespace。 |
| `snapshot_references` | `(instance_id, root_task_id, snapshot_id)`，`object_sha256`、`mime_type`、`byte_length` | 受 Task 授权的媒体读取别名。可保留已有 64 位十六进制 digest URL 身份。 |
| `storage_cleanup_jobs` | 实例、删除操作 ID 或对象键，状态、最后一次失败类别 | 已撤销但尚未完成清理的工作，恢复进程可继续，完成后清除临时记录。 |

`node_hash` 对格式版本、节点类型和确定性编码字节计算 SHA-256，消息的正文版本由内容决定，消息 ID、toolCallId 及消息角色只是被保存的字段。对于同 ID 修改正文，写入新的不可变版本，已有恢复点继续使用原版本。相同摘要命中时校验编码种类、长度及字节一致性，遇到不一致报错。

### 4.2 内容编码和 SDK 适配

在 `agent/persistence/` 内增加 `BaseCheckpointSaver` 适配器及版本化编码器。沿用 `features/agent-runs/plugin.ts` 注册的 `agentPersistence` 服务，注入现有 `blob`、`persistence`、`settings` 和真实 Task/thread 归属服务。若需要共享内部内容服务，按《改造计划》§4.2 登记新增服务 key，由现有插件消费者使用。`app.ts` 和 `worker.ts` 继续通过插件装配。

适配器实现 `put`、`putWrites`、`getTuple`、`list`、`deleteThread`（仅受控的内部清理入口）、`getNextVersion`、继承的 `get` 及 `getDeltaChannelHistory` 行为，保持 SDK 类型和返回结构。`getNextVersion` 委托给实际 PostgresSaver；现有 DeltaSnapshot 等非默认通道仍使用原生语义。资源关闭时按现有 `dispose` 顺序关闭两个服务与连接池。

持久格式约定如下。

- 对变更的 channel value 以及每个 pending write 创建一个版本化根。建议使用专用 `SerializerProtocol` 类型标识，例如 `kfw-value-v1`，载荷只含根节点 ID（32 字节摘要）。在包装器 `put` 中把需保存的 `channel_values` 转成内部编码根，`putWrites` 按实际写入单项转换，正常小型标量可以沿用原生类型；SDK 的 `empty` 类型和缺失通道严格区分。
- 内部根使用受服务端控制的不可构造标记，由适配器传给 serializer。实际读出的 `type` 决定解码方式，普通用户 JSON 中相似字段按原值保存。未知版本、坏摘要、缺失对象及损坏的数据直接形成可读的持久化错误。
- 使用当前 `JsonPlusSerializer`（或 `BaseCheckpointSaver.serde`）的 `dumpsTyped`、`loadsTyped` 作为原生类型编码基础。按消息、工具结果、结构化值等独立单元编码。对于原生 JSON 编码，使用标准 JSON parser 解析后，在有类型的内部结构树中提取大内容，解码时先完整重建原生编码再调用 `loadsTyped`。非 JSON 类型作为不透明的原生序列化字节保存，可按摘要外置，禁止自行解释序列化格式。
- 保留消息的全部序列化字段。覆盖 `HumanMessage`、`AIMessage`、`ToolMessage`、工具参数、未完成的调用、artifact、额外字段、`Send`、`DeltaSnapshot`、二进制、Map/Set、空值及 undefined 等当前 SDK 支持的类型。根节点记录原生 serializer type，内部 reference slot 保存恢复方式、mime、编码版本和原长度。
- SDK 的 `_dumpCheckpoint` 会保留 `channel_values` 之外的 checkpoint JSON，`_dumpMetadata` 会把序列化结果当作 JSON 解析，因此专用二进制类型只能用于通道和 writes。对 checkpoint 顶层的历史 `pending_sends` 等扩展值，以及 metadata 中的大字段，使用包装器产生的版本化 JSON envelope。始终保留 `v`、`id`、`ts`、`channel_versions`、`versions_seen`、父身份和 SDK 读取必需字段。为新写入的 metadata 统一使用明确的 inline 或 ref 表示，在 `checkpoints` 增加由 trigger 维护的存储格式列（旧行默认为原生格式），新 payload 中的普通对象即使包含相似字段也按正文处理。包装器依据实际物理行的格式列解码顶层与 metadata。`list` 按身份和 before 分批选择候选键，inline metadata 可直接比较内层 JSON，ref metadata 完整还原后按 PostgreSQL `jsonb @>` 语义过滤，最后应用 limit。全局维护列表使用服务端专用入口和 `(checkpoint_id, thread_id, checkpoint_ns)` 排序进行有限批量读取，同 ID 的跨线程结果完整覆盖。
- `getTuple`、`list` 对新根还原 channel values、pending writes 和相关顶层数据，照常返回 `CheckpointTuple`。通过包装器为 SDK 的读操作绑定服务端验证的实例与读取范围（异步调用作用域隔离），自定义 `SerializerProtocol.loadsTyped` 在 SDK 内遇到 `kfw-value-v1` 即还原原生值，其他类型委托原 serializer。这样旧 `v < 4` 的 `_migratePendingSends` 能先解码单项写入，再按原生方式组装临时发送列表；这一读时序列化不创建持久节点。用原始物理行迁移旧数据，保留该 SDK 处理路径。`getDeltaChannelHistory` 使用适配器自己的 `getTuple`，继承父链语义，不能绕开授权和解码。

实际 checkpoint 物理行中仍保存对应 ID、channel version、parent、控制信息和根引用。禁止通过只保存消息 DTO 来替代 Agent 状态。业务逻辑无需识别存储引用，恢复 `getTuple` 时按需要还原该恢复点依赖的值，必要时一次批量读取全部子节点。读历史及预览时优先选择所需范围，模型拿到的仍是当前供应商原本接收的完整 ToolMessage 和图片内容。模型输入组装继续使用现有工具桥和 deepagents 路径。

### 4.3 正文提取规则

| 内容 | 实际存储 | 恢复方式 |
| --- | --- | --- |
| 已知协议的 Base64 图片、Data URL 图片/其他内联媒体 | 解码后的原始二进制，按 SHA-256 去重；所有可识别的图片均外置，包含小截图 | 记录原协议字段、mime 和编码形式；恢复为原 `data`、`source_type` 或 Data URL。合法的非标准 Base64 拼写（换行、填充差异等）需要保留其表示信息；不能等价重建时把原编码文本独立去重保存。 |
| 大文本（消息、工具参数、输出、artifact 内各字段） | 无损原始字符串编码，按字节摘要保存 | 按原 JavaScript 字符串还原，保证 Unicode、孤立代理字符及换行不变；编码格式明确 UTF-8 无损或 UTF-16LE。 |
| 大 JSON、消息附带的大结果、二进制对象 | 对可解析的结构先处理内部媒体和重复字段，再独立存储剩余原生编码；对不透明类型直接保存原生序列化字节 | 还原原生数据类型、字段和值，校验长度与摘要。 |
| 小文本、小型结构化字段 | 随不可变消息节点或值节点保存 | 直接重建。 |

识别媒体使用协议的明确结构（如 `{type: "image", source_type: "base64", mime_type, data}`、MCP image block、CU structuredContent.image、Data URL），不通过任意长字符串猜测所有 Base64。对象按原始字节跨来源去重，MIME 及字段形状在引用位置保存。大文本阈值经设置服务提供，按原始字节计算，所有内容均无损保存。压缩可用于确实节省空间的正文，不能重编码 PNG 或改变原始内容。

### 4.4 文件发布与崩溃一致性

通过 `BlobStore` 增加私有内容寻址命名空间，例如 `harness-content/<instanceId>/objects/<sha256>`，物理路径由服务端生成。复用 `BlobNamespaceProvider` 与 local-fs，新增专用的原子创建接口（完整的 `createIfAbsent` 语义、已存在校验、持久删除），避免改变所有现有桶的上传行为。

1. 校验调用方归属和当前代际，取得存储操作锁（§6.2），计算原始字节长度和哈希。现存内容经可信登记校验，迁移、首次发现及完整校验读取时验证实际字节。相同摘要命中不再执行文件上传。
2. 新内容先写同文件系统内的独占临时文件，校验摘要，`fsync` 文件。以不覆盖已有内容的原子文件发布操作（本地可用同目录硬链接发布临时文件）创建最终对象，再同步父目录。并发创建遇到现有最终文件时检查一致性，随后移除临时文件。发布失败报告原错误，引用不得提交。
3. 对象文件发布成功后，在 PostgreSQL 事务中插入 `content_objects` 与不可变节点、边，提交后才能调用实际 PostgresSaver。每个持久化操作的 staging 与委托事务之间持有实例共享回收锁；文件及节点已持久保存，尚未产生可见 checkpoint 引用的内容允许被后续清理。
4. 实际 PostgresSaver 事务写入物理行时，SQL trigger 同事务增删 `checkpoint_storage_roots` 并校验根节点归属和存在性。普通 `DO NOTHING` 冲突不改变引用，控制 writes 的允许覆盖更新按新旧实际行切换引用。metadata/顶层 JSON envelope 使用明确字段提取根。派生的引用表可从真实行核对，根节点本身由外键保护。
5. SDK 的 `put` 或 `putWrites` 完成提交后才确认成功。保留 sync durability。提交响应丢失后，用稳定身份检查数据库内实际值并重放，不重复写正文。相同操作产生不同普通值时明确报告冲突，SDK 允许更新的特殊 writes 以当前授权代际和合法状态更新，采用其原有 idx 映射及批量冲突策略。
6. 文件已成功发布而 PG 提交失败时仅留下未被引用的数据。进程终止释放数据库连接及锁，回收器按可达性和配置的孤儿等待时间清理。文件不存在或摘要不符时拒绝相关 checkpoint 读取/确认；禁止返回截断结果或空图片。

上述方案使用 SDK 自己的事务写入接口。额外的 staging、根引用和授权关系通过标准 Postgres 事务、锁和 SQL 约束衔接，无需修改 SDK 的私有方法，PG 与本地文件发布之间的顺序保证已确认记录可恢复。

## 5. 消息增量与恢复

### 5.1 持久序列

独立保存每条消息的不可变版本，由根节点引用有序消息序列。序列采用持久化平衡树（path-copying tree）。叶节点指向消息版本哈希，内部节点记录两个有序子节点、元素数、高度。使用不可变的 `split`、`concat`、`replaceRange` 操作维护平衡。树结构格式固定；每次只写变更路径上的节点，旧节点永久保持原值，其他恢复点可共享。按每条消息建立叶节点即可，禁止为每个恢复点复制整张消息引用表。

实现接口建议如下，均为内部服务。

| 接口 | 行为 |
| --- | --- |
| `encodeValue(scope, value, previousRoot?)` | 返回版本化值根；对于消息数组，根据父版本共享未修改的序列节点。 |
| `putMessageVersion(scope, message)` | 对完整 SDK 编码去重并返回不可变消息版本 ID。 |
| `updateMessageSequence(previousRoot, nextMessages)` | 确定新增、删除、替换、重排的准确位置，生成共享节点的新根；操作结果严格等于实际 channel value。 |
| `readValue(scope, root)` | 批量取得引用图，完整恢复原生值。 |
| `readMessageVersions(scope, root, start, count)` | 按序列元素数定位区间，保持顺序；用于能使用消息分页的历史读取及内部核验。 |

消息 ID 用于定位已存在消息及判断 reducer 对应的操作，是否重用版本以完整内容为准。必须支持无 ID 的值、重复 ID、内容相同而 ID 不同、工具结果补全、消息删除及 `REMOVE_ALL_MESSAGES`、摘要替换、人工状态更新、重排。新序列等于父版本时直接复用根。前缀追加复制树的右侧路径，单项修改复制对应路径，压缩删除前缀与插入摘要使用区间操作；整段覆盖或无可共享版本时从当前有序值构建，仍复用已经存在的消息正文。分支只需复用源树根或生成确实发生资源重绑定的消息版本。

其他频繁变化且含有消息的通道（如 `__pregel_tasks` 内的 Send 参数和 writes）使用同一个消息版本和序列编码器。对非消息数组或对象先处理其中的可识别结构，再按完整值及字段内容寻址。这样模型图片、canonicalOutput 和多个恢复状态可以引用同一实际正文。普通 writes 中的中间值仍单独拥有 SDK 正常身份和顺序。

### 5.2 如何避免重复序列化与写入

`put` 已提供 `newVersions`，从配置中获取准确父 checkpoint 及其通道版本根。只查询与本次变更有关的根，按 namespace 和父身份定位，禁止使用「当前 thread 最新」猜测父版本。恢复、分支或冷启动可由数据库索引重建根映射。

SDK 仍会交给 Checkpointer 一个已展开的消息列表。适配器按元素识别版本，新增/修改消息单独做原生序列化；利用持久化根和序列树共享以前的编码内容。普通追加路径还需要消除正文字节的重复编码，采用以下方式。

1. 在 `deep-agent.ts` 的 Graph 创建边界接入与 `MessagesValue` 等价的 `ReducedValue`，内部直接调用 SDK `addMessages`（即 `messagesStateReducer`）。当前安装的 LangChain `createAgentState` 会优先采用传入的 `stateSchema` 字段，Deep Agents 向 `createAgent` 传递此配置。归并、分配消息 ID 和删除行为全部由原 reducer 完成，状态类型仍是原生消息数组。
2. 在 reducer 处理完 ID 后，对普通文本、图片、工具结果所在的消息形成不可变的状态版本。复用原生序列化方法及深层不可变数据，只将已证明所有可序列化字段稳定的消息版本登记为可复用。版本归属由服务端记录在 Run 范围的弱引用缓存；从 PG 恢复的完整消息可直接附上已核验的版本。不能只对数组外层调用 `Object.freeze` 就认定消息内容不变。包含无法保证不可变的数据类型时逐项原生编码、摘要匹配，保留其完整类型语义。
3. 核对主代理、实际子代理 Graph、模型调用及 middleware 的消息处理。需要改变已归并消息的路径采用新消息或工作副本，借助原有 reducer 提交更新；不能无声修改已经登记的不可变版本。覆盖自动/手动压缩、历史克隆、`updateState` 和 pending writes。对来自未知或可变对象的输入按内容重新编码，绝不以 ID 或对象引用直接复用。该接线属于 Phase 2 的正常追加 CPU 验收范围。
4. `put` 读取有序的消息版本 ID，利用父根定位共享区间。常规逐条追加只需要对新增消息做原生正文编码、对旧元素确认版本 ID，索引路径写入后提交轻量根。冷启动或任意替换场景按实际消息列表重建对应版本，已存在的持久化正文仍不重复写入。

追加 K 条消息时，正文的实际持久化为 O(K)，序列索引增加 O(K log K) 个固定大小节点，checkpoint 根引用为 O(K)。累计正文编码在不可变版本的常规追加路径也随新增正文增长。单次追加不会再次序列化整张消息数组作为 PG 大字段，也不会上传相同图片。当前 Graph 仍需提供完整的消息列表，因此遍历元素、原生 reducer 和模型消费完整上下文的 CPU/RAM 开销仍取决于当前消息长度。应分别测量版本识别、正文序列化、实际写入和模型调用开销。对于未知可变输入的极端情况，保证存储去重与语义完整；完整重新核验的 CPU 时间可能随消息长度增长。

### 5.3 恢复、历史和分支

- **恢复**。按原生 `thread_id`、namespace、checkpoint_id 及 channel version 读取根。使用单个查询或批量查询递归取得所需的节点、消息版本和正文。每个最新恢复点直接关联自己的消息序列，无需为常规恢复逐个重放所有祖先。返回 LangGraph 的 `CheckpointTuple` 后继续由 SDK 处理 pending writes 和 interrupt。不能把失败后的工具执行重新当成首次执行。
- **上下文压缩**。保留摘要状态、`native-manual-compaction.ts` 调用 updateState 的实际 checkpoint 与原文归档绑定。压缩前归档检查仍比较完整原生消息，`native-checkpoint-archive.ts` 绑定快速核验可复用版本摘要，但以原有等价规则为准。压缩仅改变新序列，旧序列与原文仍可读取。
- **归档读取**。`native-context-archive.ts` 维持现有精确引用和两次授权检查。其 JSON 字符串分页按既有 UTF-16 offset/limit 语义输出，第一步保持逐字相等，可由消息级编码拼接和流式计数避免为小页持有整份历史。优化分页之前必须证明计数和原 JSON.stringify 一致。
- **分支克隆与回退**。继续由 `native-context-branch.ts` 读取、验证和复制祖先链及 pending writes，并在 `native-context-resources.ts` 应用真实业务的资源重绑定。适配器可以从来源物理记录直接复用确认不变的根，发生重绑定的值逐个重新编码。保留 checkpoint ID、namespace、parent、channel_versions、versions_seen、pending taskId 与顺序。目标 thread 获得独立的原生物理行及引用持有关系，不能继续借用源 Task 的访问权限。第一阶段先保证现有 `writeBranch` 路径去重，Phase 2 增加有分页的祖先遍历及复用根能力，避免分支操作反复展开并持有完整累计历史。继承的 SDK 增量通道若存在，仍保留完整父链并委托其恢复语义。
- **分支发布**。使用现有 `code_history_preparations`（`20261006180000_code_history_preparations.sql`）及 native 准备租约的稳定操作身份。准备提交前持有源和私有目标的引用，成功发布时在更新 Task state、chat thread 绑定及 ACK 的同一事务登记目标的正式引用，再释放准备持有。失败清理只针对该次私有目标。原 thread 是否仍需保留取决于历史边界、归档等真实持有方。不能从当前 thread 绑定推断旧 thread 已无人使用。

## 6. 归属、幂等与 Task 生命周期

### 6.1 授权与稳定身份

Run 在入场时已确定真实 Task、instanceId、threadId 和执行代际。`AgentRunService` 在传给 LangGraph 前绑定内部存储授权上下文，子图 namespace、子代理和恢复操作沿用服务端检查后的归属。该授权上下文不能由客户端提供或写到供模型调用的工具参数中。`ThreadService`、`owned-history.ts`、实际 Task 执行作用域以及准备记录共同提供身份。存储层不根据路径或从用户可控的 thread 字符串推测归属。

| 操作 | 稳定键与作用域 | 重放与冲突 |
| --- | --- | --- |
| 保存通道版本 | 实例 + thread + ns + channel + version（SDK 生成） | 同键同值复用，同键不同值报错；保留 SDK 空通道语义。 |
| 保存 checkpoint | 实例 + thread + ns + checkpoint ID | parent、已提交不可变版本与参数指纹一致时重放。SDK 对同 checkpoint 的合法 metadata/state 更新按现有语义和授权代际执行。 |
| 保存 writes | 实例 + thread + ns + checkpoint ID + SDK taskId + idx | 普通值同键同指纹才算重放；控制通道按 `WRITES_IDX_MAP` 和 SDK 批次规则允许的新状态更新。 |
| 截图别名 | 实例 + 根 Task + runId + toolCallId + 媒体位置生成的稳定 snapshotId | 同调用同内容返回已有引用，不同内容同键冲突。正文另按 SHA-256 去重。 |
| 克隆/发布分支 | 实例 + 当前 Task 的已有历史操作 ID + 目标 thread ID | 同源、边界及资源绑定指纹可继续准备；冲突拒绝。 |
| 删除 Task | 实例 + 根 Task ID，使用现有删除生命周期/命令标识 | 只允许缩减该 Task 的权限与引用；重复返回已有删除状态，迟到 Run 或分支不得重新认领。 |

参数指纹使用规范化内部值编码，业务幂等键不包含用户正文、文件路径、内容摘要或敏感数据。正文摘要仅用于内容寻址与一致性验证。操作重放确认成功的前提是持久记录仍属于有效授权的 Task 或同一次准备；撤销后不允许再次读取或写入旧正文。`put` 的 SDK `ON CONFLICT DO NOTHING` 与 writes 的特殊覆盖规则在包装器内显式校验，不能把吞掉冲突误当作成功。

### 6.2 跨进程协调

采用 PostgreSQL 现有事务能力与 advisory lock，避免只依赖进程内集合。所有 API、Worker、分支准备、迁移和清理使用同一种锁键生成和获取顺序。锁键根据实例及真实资源 ID 生成，有固定格式，哈希冲突只造成等待。持锁与 I/O 批次使用设置服务的运行限额。

1. 实例级回收锁：常规读、写、引用新增/转移使用共享锁，GC 使用独占锁。需要跨 Blob I/O 与 SDK 自有事务的操作通过独立的控制连接持有 session advisory lock，连接异常关闭自动释放。锁持有连接池与 SDK 执行池独立，限制并发，避免用光同一个连接池后等待自己。应用终止、异常处理都在 finally 释放锁或销毁连接。
2. Task/Thread 锁：在实例锁之后，按固定顺序获取涉及的根 Task 与 thread 锁。写入者在真实 Task 锁内复查 `scope_generation`、`branch_generation`、执行状态、thread 存储状态及准备所有权，先 staging 再提交实际 saver。创建/更换 thread、分支发布和授权代际改变使用同一锁顺序。删除开始时获得同一 Task 锁，更新授权与 revoking 后释放，再等待活动执行退出，避免持锁等待 Run 结束。终态记录如有需要，使用明确的关闭操作授权，不能恢复普通 Run 写入。
3. 普通读持共享回收锁及受信任的 thread 引用，I/O 完成后复查授权和代际再返回。长列表与分页分批处理，读请求在撤销后不得继续输出旧内容。已经交付到调用方的数据无法收回，后续读取立即按新状态验证。
4. 根引用变更由 saver 实际事务中的 trigger 与业务发布事务产生。GC 独占实例锁后查看已提交根及所有业务持有方，可以确定没有尚在进行的引用发布。删除物理 thread 的维护操作先核对授权撤销与无存活引用，随后使用受控 `deleteThread` 调用；新旧调用方都不能绕过归属边界直接使用原始 saver。裸 SDK 连接仅由适配器持有。

数据库提供最终唯一键、外键与事务保证。测试必须覆盖两个独立服务实例以及真实连接断开。涉及多个 Task 的准备按 ID 顺序获取锁；远程模型请求、工具执行时不长期持有存储锁。

### 6.3 Computer Use 快照统一

保留 `CuSnapshotArchive.project/read` 及现有 `/api/computer-use/snapshots?taskId=...&digest=...` 入口。将 `digest` 明确定义为访问别名，实际正文哈希由解码后的 PNG 字节确定。

1. `snapshot-archive.ts` 对 CU 返回的所有有效截图登记 `snapshot_references` 和共享内容对象，包括原先能够内联的小截图。`runId + toolCallId + position` 只生成稳定别名，文件由实例私有内容命名空间存储。
2. `display.media` 统一使用现有 `artifactUri` 表示。立即返回模型或 MCP 调用方的图片沿用原协议，不改变 `modelContent` 的实际内容；随后持久化编码识别相同正文哈希，省去二次文件写入。`canonicalOutput` 按现有归档语义可使用 URL 和描述，但原始 PNG 通过真实引用完整保存。`structuredContent.image` 和同结果其他内联字段共享对象。
3. `read` 在 `instanceId + Task ID + snapshotId` 下查别名，复查 Task 存活、归档/分支授权，依据已记录长度和现有输出治理读取内容。`content_objects` 中 SHA-256 不单独赋予访问权限。通用 `/api/blobs` 对这一内部命名空间禁止直接读取或生成公开/签名访问 URL，只有受控 CU 服务和原生持久化服务可使用。沿用当前用户可理解的媒体读取错误。
4. 分支重绑定 UI URI 时建立目标 Task 的独立别名（引用同一正文），目标分支的历史中只出现目标授权的 URI。导出若为自包含文件，完整写出正文并独立计入导出体积；进行中的导出持有效读引用，完成后不必长期占有原 checkpoint。
5. 转换已有 run/tool 摘要归档时保留旧 URL，与原 file path 建立一一映射，将实际 PNG 算哈希后登记。小图内联及历史事件、native artifact 里的原始媒体进行无损转换。迁移时逐项读取旧 URI，验证返回字节完全相等。

项目已有 `tool-result-offload.ts` 及 Code UI output history。要保持其文件回退等业务行为，不能直接移除模型引用的原文。对本应用管理的大工具输出统一调用内容库、保留现有 locator 或路径语义；用户要求在真实工作目录生成的文件仍由 Task 文件机制管理。历史分支重绑定仍使用已有 `native-context-resources.ts`，只将应用存储副本去重。检查 `langgraph.store` 及上下文请求记录，若含原生消息正文，接入相同内容编码与根关系，保留其 namespace、TTL、分页和搜索语义；只存索引、计数和业务元数据的记录保持原格式。该核查属于 Phase 3 的交付范围。

### 6.4 删除、归档与孤儿回收

Task 归档是保留数据的列表状态，关闭活动 Run 后继续拥有历史、截图和全部有效恢复点。恢复归档时重新授予当前执行代际。删除 Task 才释放其拥有的引用，原生 thread 的状态和内容可达性由持久化关系决定。

**删除过程**

1. 校验实例、真实根 Task 和项目归属。调用既有 `beginCloseTask`，提升 scope/branch generation 并设置 revoking，阻止新的 Run、分支发布、截图写入和普通 checkpoint 写入。
2. 沿用 `beforeCloseTask` 关闭 Run、子代理、后台工作、审批、附件和工具资源；检查使用旧代际的持久化操作已经完成或被撤销。失败时保留可见的关闭失败状态和可重试身份，继续禁止旧操作。
3. 在 `repository.delete` 的数据事务中写入根 Task 及必要子 Task 的删除墓碑，清除 UI、输出、附件、敏感状态和本 Task 的 thread/snapshot 引用关系，登记待清理 thread 的稳定任务。用明确的 `thread_references` 查存活分支、原文归档、恢复边界、准备租约，释放该 Task 的独占引用；保留实际仍被其他对象引用的 thread，且将原 Task 的读取与写入身份永久撤销。
4. 删除成功的用户可见条件为权限撤销、业务记录清除及回收工作已经持久登记。文件物理释放可以随后的回收批次完成；待清理字节与失败原因可通过已有维护状态或容量统计查询。通常情况下在本次删除调用完成前进行有界清理，较大 thread 可继续后台处理。只要回来重放，删除不会再次生成或恢复资源。
5. 清理器独占获取实例回收锁，确认目标已经撤销、无业务/准备引用后，通过适配器受控 `deleteThread` 删除 thread 下全部 namespace 的原生 checkpoints、blobs 和 writes，连同根引用触发器及该 thread 持有的 Store 资源。若 thread 尚被另一有效归档引用，保留其记录，等最后一个引用释放后再清理。应用维护的 `agent_runs`、分支操作历史、上下文请求和输出索引按实际归属清除正文，保留合法的无内容运行统计。

**最小墓碑**

保留 `(instance_id, task_id, root_task_id, revoked_generation, deleted_at)` 和必要的稳定删除操作 ID。已撤销原生 thread 只保留 `thread_id`、实例、撤销代际及关闭状态，用于阻止旧配置写入；原生 checkpoint 及文件内容身份在清理完成后释放。Task ID 和 thread ID 永不重新分配。墓碑保留至该实例被物理删除，或已经证明任何旧引用永久失效且服务端仍拒绝未注册 ID。现有 `code_ui_sessions` 及 `code_ui_commands` 的墓碑实现保留必要的幂等事实，采用前向迁移移除不再需要的项目目录、关联内容、标题或其他识别信息，禁止把文件名、URL、内容 SHA-256、参数指纹等放入墓碑。若现有非空外键要求保留项目，使用独立最小墓碑关系并将旧行的查询和重复删除语义迁至该关系；在同一 PR 完成所有消费者迁移。

**可达性与清理算法**

- 权威来源为持久根和节点边，不维护易受异常影响的独立可写引用计数。引用关系本身带索引，可从有效根获得准确持有数，用于显示及快速判断。引用更新必须与真实物理行提交、Task 发布或删除同步。
- 首层确定哪些 thread 仍被活跃/归档 Task、子代理、有效历史、归档及准备操作持有。普通原生恢复点在有效 thread 内全部保留，不按时间或只保留最后一个 checkpoint 清理。无存活引用的旧 thread 先撤销再整个移除。仍存在某个精确 checkpoint 引用时，保守保留该 thread 的恢复链及 namespace；Phase 4 不尝试局部裁剪有效祖先。
- 第二层以仍存在的 checkpoint 物理行根、pending writes（包括已持久化但 checkpoint 尚未确认的写入）、snapshot 别名、输出/Store 根等为起点，使用 PG 递归查询或批量遍历求节点可达闭包。删除无根的序列节点、消息版本及它们的边，保留所有仍拥有边的内容对象。分支拥有自身的物理根，源 Task 删除后共享正文继续有效。
- 对未引用的内容对象登记清理状态，再删除文件、同步父目录并完成元数据删除。文件删除和 DB marker 都可幂等继续。操作持实例独占回收锁；新写入等待清理完成后可重新创建同摘要对象，不能引用待删除文件。若进程在两者之间终止，下次读写按该状态重新核对并完成清理。
- 扫描命名空间内未登记的已发布文件和未完成的临时文件，确认从文件最后变更或操作登记起超过配置的孤儿等待时间、无有效持有及 staging 后再移除。历史迁移的未归属数据必须先经过身份核对，不能把解析失败或未知来源当成孤儿。实例删除后逐对象完成永久清除。
- 定时清理通过已有后台任务/插件执行机制注册。删除、启动恢复及用户显式维护可触发同一个清理器，状态持久化。同一批次有可调上限，达到上限后提交再继续，避免长期阻塞所有读写。重复重放、进程中止和磁盘故障均有对应验收。

**修改既有集成测试的预期**

`task-delete.integration.test.ts` 现有 `retained?.checkpoint.id === before.checkpoint.id` 的判断改为：真实删除后普通读取/恢复、旧截图 URL 和迟到写入立即拒绝；完成清理后，独占 thread 的三张原生关系及属于它的根引用为零，数据库通过维护查询核验。其他 Task 的读取、运行和项目文件保留。新增独立分支、共享图片和归档持有方测试，源 Task 删除后目标仍能完整读取，直到最后持有方删除才回收正文。保留现有并发关闭及重复删除测试，加入删除后迟到 checkpoint/writes、响应丢失与重启恢复清理测试。

## 7. 容量治理与观测

建议在现有 `AGENT_GOVERNANCE_DEFAULTS`、`AGENT_GOVERNANCE_LIMITS` 及 `AgentGovernanceOverrides` 增加以下可调字段，字段名为实施建议。默认值由共享模块唯一提供，`contracts.ts` 的 `instanceSettingsSchema` 引用治理定义，设置服务沿用优先级 `库值 ?? env ?? DEFAULTS`，环境变量通过 `resolveGovernanceEnvOverrides`。不得在持久化模块写一份新的默认数值。

| 字段 | 建议默认及区间 | 用途 |
| --- | --- | --- |
| `harnessContentOffloadBytes` | 65,536 B；1,024–1,048,576 B | 大文本或不透明值外置的字节阈值。图片统一外置；阈值变化只影响新写入的表示。 |
| `harnessSessionWarnBytes` | 100 MiB；1 MiB–1 TiB | 根 Task 全部持有内容的逻辑容量告警，允许用户调节。超过数值继续完整保存。 |
| `harnessOrphanGraceMs` | 24 小时；1 分钟–7 天 | 无业务根的文件和 staging 孤儿等待时间，从最后一次可信变更起算。明确删除、已经验证无引用的对象可立即回收。 |
| `harnessGcBatchSize` | 256；1–4096 | 每次可回收对象/行数，长操作分批提交。 |
| `harnessGcIntervalMs` | 1 小时；1 分钟–24 小时 | 维护执行间隔，大量积压时按同一批处理规则继续。 |

本方案选择容量告警和孤儿清理策略。用户选择显示告警阈值以上的 Task 后，仍可正常执行、压缩、分支和导出。磁盘实际空间不足时明确报告存储故障，保留已确认恢复点及动作状态。未来可选配额如果进入产品需求，需要单独明确用户启用条件、并发预留、持久提交、可用空间和超出配额的用户操作规则。

容量报告分别展示以下指标，避免通过移动文件把空间增长隐藏在 PG 之外。

- 根 Task 逻辑体积：全部拥有/引用的子代理、旧 thread、分支历史、UI/运行记录、附件及共享内容。共享节点和正文在单个根 Task 内只计一次。独立分支可以各自显示对同一对象的持有量。
- 实例内容体积：实例内每个 SHA-256 正文和每个不可变节点只计一次，另外统计 checkpoint/writes 根、索引、任务投影和应用管理文件。实例总额直接按实际唯一内容计算，不能将各根 Task 逻辑体积相加解释为实际磁盘占用。
- 物理量：`pg_total_relation_size`（含 TOAST 和索引）、表可见数据、Blob 实际文件大小、目录占用、WAL、待回收数据和备份。PG 页和实例共用开销独立报告。
- 性能：每次新增唯一字节、媒体命中次数、每步新建节点数、PG 写入字节、序列编码 CPU、恢复读取时间/SQL 次数、分支耗时、待回收队列、GC 持锁时间。使用结构化数值提供证据，禁止将正文、Base64 或凭据写入容量日志。

设置页复用现有治理设置行和实例设置接口，展示「大内容外置阈值」「会话容量告警」「孤儿保留时间」等简短标签。设置修改涉及共享接口字段时，同一 PR 更新 OpenAPI registry 的中文说明、`pnpm api:spec` 和约定的 Apifox 导入流程。

## 8. 数据库迁移与已有数据转换

### 8.1 前向 SQL 与兼容顺序

 SQL 迁移统一从 `docker/pg/migrations/` 发布，文件名为实施当时的 UTC 时间戳。每阶段按依赖增加必要结构。

| 阶段 | SQL 变化 | 兼容规则 |
| --- | --- | --- |
| Phase 1 | 内容对象、节点、边、thread owner、thread 持有关系、原生行根引用、格式记录及根校验 trigger；索引和实例隔离约束 | 旧原生 serializer type 继续读取，新运行产生版本化值根。开启新格式前必须完成真实 thread 归属登记。 |
| Phase 2 | 消息版本和序列节点的类型约束/索引，引用图字段若需要扩展则新增迁移 | 已发布的值格式仍可读，消息通道现在写序列根。 |
| Phase 3 | snapshot 别名、其余确定存在重复正文的输出/Store 持有关系，治理字段按既有 instance settings 持久方式扩展 | 保留旧 URI 及旧格式读取。 |
| Phase 4 | 扩展 thread 持有关系的回收状态、最小墓碑及回收任务；已确认的 Task 生命周期约束 | 发布后删除旧业务引用时同步更新关系；历史归属尚未核验的 thread 进入待核验集合。 |
| Phase 5 | 转换进度/版本状态及完成后的格式约束；若移除旧兼容结构，另加前向迁移 | 仅在隔离转换完成、全部有效记录校验通过后执行收敛。 |

每次 `migrate status` 检查历史 SHA-256、缺失文件和账本差异，空库 replay 全量迁移、第二次 no-op，核对实际 schema、约束、触发器、索引和 RLS/运行权限。当前 `PostgresSaver.setup()` 会直接尝试 schema DDL，需在 Phase 1 将 SDK 需要的版本账本和作用相同的 DDL 通过当前唯一 SQL 迁移源管理，并在启动时进行只读版本校验。核查 `PostgresStore.setup()` 的相关机制，确保 API/Worker 使用无 DDL 权限的运行角色。SDK 版本升级时再次核对 SQL 和 serializer 行为。

兼容旧数据采用新版读取旧格式、新格式同时存在的策略。Phase 1 为后续所有新 thread 和准备目标登记归属及持有关系，已存在的 thread 按真实业务引用回填；未核验的旧关系标为待核验并保护原数据。Phase 1–3 的正常删除仍保留原生物理恢复点，通过授权边界阻止迟到访问，不运行破坏性 GC。Phase 4 仅打开已经核验完整持有关系的资源清理，Phase 5 完成其余历史核验和转换。新格式发布后旧应用版本可能无法解码，禁止直接恢复旧二进制继续写；发布须绑定 schema、编码版本和应用版本。需要降级时恢复相匹配的数据库与 Blob 备份。转换器是显式维护命令、分批事务及失败重试入口，由实际 `AgentPersistenceService` 编解码能力复用实现，禁止在 API 请求期间自动扫描全库。

### 8.2 针对 7.17 GiB 样本的停机操作

以下步骤是未来 Phase 5 的实施要求，尚未执行。

1. **确定范围并停机**。记录应用与 PostgreSQL 版本、数据目录映射、实际数据库与 table space、原生 table/TOAST/index/WAL 大小、所有应用管理文件和剩余磁盘空间。停止桌面、API、Worker 与嵌入 PG，确保无活跃连接、PG 正常停机，使用相同版本 `pg_controldata` 核验状态。不改变用户的项目文件或额外授权目录。
2. **一致备份**。将完整 PostgreSQL cluster（含 WAL、事务状态等全部目录）、Blob、Task 应用数据、配置及必要签名密钥与对应应用版本复制到独立受控位置。对备份记录文件数、字节和校验摘要，实际启动隔离副本验证可恢复性。备份及转换副本使用独立端口、路径和进程，不连接原生产实例。备份数据按用户本地凭据和截图隐私要求处理。
3. **建立转换副本和原始基线**。源目录保留停机状态，以备份复制建立独立转换副本，对副本执行新前向迁移。检查 865 个 checkpoint 的准确键、祖先链、所有 namespace、通道版本、writes（含 taskId/idx）、运行统计、历史边界、分支/压缩记录及旧快照文件；用现有原生 serializer 读取旧值，形成仅含类型、长度和内容摘要的完整核验清单。基线禁止打印正文。实际恢复路径还必须通过旧版本的真实 `getState`/历史测试，确保原本可读的记录完整。
4. **按真实物理行转换**。依据 `chat_sessions.thread_id`、Task 子关系、agent_runs、历史边界、归档 URI、分支准备记录、遗留 thread 和文件来源建立实例归属与保留关系。无法唯一确定归属时停止相关 thread 切换，保留全部数据等待核验。对每条 `checkpoint_blobs`、`checkpoint_writes` 由原 serializer type 解码，对每条 checkpoint 顶层与 metadata 保留控制字段。通过统一编码器写入内容对象与消息序列，保存映射。转换按父关系和通道版本复用已有根；对无归属通道版本或旧 pending sends 核实是否曾合法存在。逐条迁移 UI/归档及输出引用，用原始实际文件验证 PNG byte hash。
5. **事务与重放**。采用稳定迁移键（格式版本 + 原表主键），记录源原生序列化摘要及转换结果根。每批先同步正文文件，再登记对象和节点，再在单个事务更新原物理行 type/blob、关联根和批次进度。采用显式维护锁，分批受可调运行数值约束。崩溃可从已提交批次继续，源摘要改变或转换后还原不一致即停止。源副本之外的完整备份仍可用于逐行比较；不要在转换副本内留一份整个内联大表当作长期兼容层。
6. **全量无损核验**。逐物理行比较原生 serializer 类型及规范化后的值等价性，允许内部重新编码导致字段顺序无关的差异，但所有可观察的字符串、二进制、消息顺序、工具调用、消息 ID、undefined/空值、状态、历史分页语义必须一致。对所有 865 个有效恢复点核对 ID/parent/namespace/channel version、metadata、pending writes 与还原的完整原生值；重复的通道内容可根据已核验的值根复用结果。实际从不同 Run 边界恢复，测试中断、继续执行、压缩、前缀分支、编辑回退、子代理状态和旧截图 URL。验证导出的字节摘要、资源访问和实例隔离。
7. **清理确认的无主数据**。仅对已经证明无存活引用、且按照本方案删除语义应清除的 thread、旧快照和未登记对象执行回收。首次转换即使发现旧 Task 删除后留下大量数据，也要根据墓碑、历史及准备记录核对；转换容量对账中分别列出被无损去重的内容与被确认删除的数据。未知来源数据不得默默丢弃。
8. **数据库空间回收**。转换与核验完毕，在无业务连接的副本上对大关系运行普通 `VACUUM (ANALYZE)` 更新统计。实际归还文件系统空间时，选择按表执行 `VACUUM (FULL, ANALYZE)`，或使用经过验证的逻辑导出、建新库及恢复等价方法。优先在隔离转换副本使用逻辑导出/恢复重建紧凑数据库，避免在正式数据目录内重写巨大旧关系。复核角色、权限、约束、序列、迁移账本、PG 扩展和数据完整性。禁止手工删除 `pg_wal`、TOAST 或表文件。
9. **最终验证和切换**。再次运行完整对账与实际应用 smoke test，正常关闭新 PG。将已验证的新 DB 与对应 Blob 路径作为同一数据目录代际切换，由明确的维护命令完成；旧数据目录保留为一致备份。重新启动新应用和 PG，确认迁移账本、服务权限、历史和新 Run 可用再开放写入。切换失败时，在仍未接收新写入的条件下恢复整份原代际。开放写入后，如需恢复旧备份，先导出新数据并确定恢复策略，不能直接用旧库覆盖新内容。
10. **备份保留**。记录核验后的物理体积与可释放空间，按用户确认的备份保留期限管理旧代际。只有用户明确批准后才删除原始备份；回收报告区分新数据占用、旧备份、文件系统实际释放量。

### 8.3 停机窗口与空间计算

PostgreSQL 17 普通 VACUUM 主要使旧行空间可在库内复用。`VACUUM FULL` 会取得表的独占锁、写入新的表副本，并在完成后释放旧副本，因此需要额外的文件空间。物理文件系统备份需要完整停机的 cluster 或满足一致性要求的快照。依据 [PostgreSQL 17 VACUUM](https://www.postgresql.org/docs/17/sql-vacuum.html)、[PostgreSQL 17 文件系统备份](https://www.postgresql.org/docs/17/backup-file.html)。

对每个实际承载卷独立计算预留，而非简单用 7.17 GiB 乘固定倍数。

`额外所需空间 = 新备份实际占用 + 转换副本占用 + 新内容对象/索引 + 临时导出或重写空间峰值 + 转换产生的 WAL 峰值 + 运维余量`

若原调查目录约 7.96 GiB 在一块卷上完整保留一份备份和一份转换副本，仅这两份额外副本预计需要约 15.92 GiB（以重新测量的当日数据为准）。尚需加上 WAL、重写或导出恢复所需空间和操作余量。按最大目标 relation 的数据（含 TOAST）与新索引预估表重写空间，逐表执行可避免多个重写峰值叠加。若另建紧凑库，预留完整新库以及导出文件、恢复索引和 WAL 的空间。不能把 APFS 写时复制的初始节省当成最坏情况容量保证。

隔离副本演练实测停止服务、转换、校验与重建各环节耗时及峰值，正式窗口按同机或等效存储性能实测确定。空间不足时选择具有足够空间的用户授权卷或延后执行，原数据和备份保持完整。

未来维护命令示例（`psql` 使用明确的隔离副本连接变量，执行前检查实例身份）。

```sh
psql "$KFW_MIGRATION_COPY_DSN" -X -v ON_ERROR_STOP=1 -c "SELECT relid::regclass, pg_total_relation_size(relid) FROM pg_catalog.pg_statio_user_tables WHERE schemaname = 'langgraph' ORDER BY 2 DESC;"
psql "$KFW_MIGRATION_COPY_DSN" -X -v ON_ERROR_STOP=1 -c 'VACUUM (FULL, ANALYZE) langgraph.checkpoint_blobs;'
psql "$KFW_MIGRATION_COPY_DSN" -X -v ON_ERROR_STOP=1 -c 'VACUUM (FULL, ANALYZE) langgraph.checkpoint_writes;'
```

`VACUUM FULL` 仅在选用表重写方式时执行，不放在事务块或日常 GC 中。备份和回收的实际执行不属于本方案编写任务。

## 9. 分阶段实施和 PR 验收

阶段严格顺序依赖。每个 Phase 完成真实业务接线、对应回归测试、自己的前向迁移及独立提交，使 HEAD 可构建可运行。数据样本使用独立 PostgreSQL 17 实例和不含个人内容的确定性测试数据；需要还原历史本机样本时使用经过授权的隔离副本。基准在相同硬件、PG 配置、SDK 版本下比较，固定数据、记录测试步骤及统计方法。所有以下数字均为实施验收目标。

### Phase 1 — 内容寻址与同步持久化边界

**目标**：实际 `PostgresSaver` 使用新包装器保存和读取大内容，建立对象库、归属、锁和版本化根。旧记录可读，正常恢复协议保持完整。消息序列优化依赖 Phase 2，本阶段可直接避免大媒体和相同大工具结果的重复文件写入。

**涉及模块及接口**

- `agent/persistence/index.ts`、`supabase-checkpointer.ts`、新增内部 `content-storage.ts`、`content-codec.ts` 与 `content-checkpointer.ts`。保持 `AgentPersistenceService.getPersistence` 的调用方式，包装器对外仍为 `BaseCheckpointSaver`。管理 SDK setup/版本校验及连接资源。
- `features/blob/types.ts`、`namespace.ts`、`providers/local-fs.ts`、`http/blobs.ts`，增加私有内容命名空间的原子写入/读取权限，接入 `features/agent-runs/plugin.ts` 及真实 Run/Thread 归属入口。将 thread 所有权、授权检查、锁及根引用 trigger 接入实际写入事务。Task 创建、分支准备/发布、归档及代际撤销接同一锁与归属规则；此阶段保留已删除 thread 的物理记录，由受控维护查询证明。删除测试的普通访问预期先改为授权拒绝，Phase 4 再将物理保留预期改为回收。
- `packages/shared/src/governance.ts`、`contracts.ts`、`features/settings/settings-service.ts` 和设置消费者，先完成外置阈值，通过既有设置机制生效。新增前向 SQL；Phase 1 的持有关系支持现有 Task 生命周期和准备读取，后续扩展回收。

**单测**：编码往返（全部现有原生类型、图片、Base64 变体、坏媒体、Data URL、Unicode/大文本、artifact）、版本冲突、相同 ID 不同内容、用户内容伪装引用、跨实例、原子发布遇到已存在目标、旧类型兼容和 SDK metadata filter。断开锁持有连接、文件写入异常要报告真实错误。

**真实 PG 测试**：使用实际 SDK、两独立连接池和真实文件 Provider 运行同一图片多次、并发写同摘要、`put`/`putWrites` 同键重放、特殊 writes 更新、提交响应丢失、文件发布后 PG 失败、PG 提交后进程退出恢复。包含 root/子 namespace、旧版本 pending sends、原生 ToolMessage 与图的 `getState`。以无 DDL 运行角色启动并验证 schema 版本检查。新增 `agent/persistence/content-checkpointer.integration.test.ts`。

**指标**：同实例同一 PNG 写入 5,214 次，最终实际 PNG 文件仅一份，唯一正文占用等于其原始字节；18 张样本正文为 3,080,389 B（使用实际样本时）。已提交引用缺失数为 0。变化的每个大内容引用只增加固定大小的根及必要元数据，不因重复媒体大小增长。对同一份 256 KiB PNG 的 checkpoint/writes 持久化字段总字节，相比原始基线降低至少 95%（单媒体重复基准）；无媒体小状态同步保存 P95 时间不超过旧实现的 1.5 倍。

### Phase 2 — 不可变消息版本与增量序列

**目标**：消除新增消息时累计正文和完整引用列表的重复存盘，保留全部恢复点和压缩、分支、回退语义。

**涉及模块及接口**

- 扩展 Phase 1 编码器，新增 `agent/persistence/message-versions.ts` 和 `message-sequence.ts`，使用不可变叶节点、平衡树区间操作及批量还原；变更通道通过准确父 checkpoint 获取旧根。覆盖 `__pregel_tasks` 和 writes 中嵌套的消息序列。按 §5.2 在 `deep-agent.ts` 原生 Graph 创建和实际子代理构建入口接入等价 reducer 与不可变消息版本，保持完整的模型及 middleware 消费语义。
- `native-context-branch.ts`、`native-context-resources.ts` 增加准确祖先链的分批遍历和无变化根共享，继续验证真实资源重绑定。`native-context-history.ts`、`native-context-archive.ts`、`native-checkpoint-archive.ts`、`native-compaction.ts`、`native-manual-compaction.ts` 的读取和原文等价检查全部通过统一适配器。
- 新增序列节点类型/边约束及必要索引，仍保持旧值根可读。已有 memory saver 路径继续通过对应回归测试。

**单测**：追加、相同根、消息 ID 重用、同 ID 更新、重复/缺失 ID、区间插入、删除、重排、压缩摘要、清空后再追加、树的平衡与节点不可变性。比较每次还原值与原消息数组，改变旧输入对象不能修改历史。验证缓存不得依赖可变对象，所有序列变更有真实历史版本。

**真实 PG 测试**：`message-sequence.integration.test.ts` 使用当前 Graph/Deep Agents实际执行，运行至少 1,000、2,000、4,000 步的独立纯文本追加用例及 865 恢复点的重复图像场景。随机选择中间点实际继续，逐项校验全部历史版本哈希；实际执行自动/手动压缩、回退、分支、子代理、中断和待完成工具。分支发布响应丢失及准备中途终止后可以恢复或清理，原分支不变。

**指标**：等长消息持续追加，2,000 对 1,000 步、4,000 对 2,000 步的实际新增正文与索引总逻辑字节比均不超过 2.5，排除实例固定初始化费用。对普通 Graph 文本及图片消息追加，统计实际消息正文序列化字节和次数，同两组规模的正文累计编码字节比均不超过 2.5，已确认的不可变消息版本不会在每个新 checkpoint 重复编码。每次追加不会写完整累计消息或引用列表，正文唯一份数等于唯一消息版本数；检查序列变更路径产生的节点数随 log K 增长。冷启动读取最新 4,000 条消息不需要 4,000 次 SQL 祖先查询，使用批量查询，元数据/序列节点查询轮次不超过 32（正文读取按唯一对象批量处理）。同步小状态 P95 不超过基线 1.5 倍，重复媒体基准的 checkpoint 序列化 CPU、写入量及分支时间均记录并要求优于旧实现。等价性错误数为 0。

### Phase 3 — 截图、输出历史统一与容量观测

**目标**：所有 CU 截图、应用管理的大工具产物和原生图片引用同一实例内容库；完善会话容量统计与可配置告警。

**涉及模块及接口**

- `features/computer-use/snapshot-archive.ts`、`tools.ts`、`plugin.ts`、`http/computer-use-snapshots.ts`。保留 `CuSnapshotArchive` 的对外读取形式，别名映射到正文摘要，图片归档不受原 UI 内联条件影响。
- `agent/kernel-tools-bridge.ts`、`agent/tool-result-offload.ts`、`agent/native-context-resources.ts`、`features/code-ui/` 的输出历史、附件、事件及分支重绑定路径。保留其既有消费者及真实授权；持续审计其他 `BaseStore` 与运行记录中的重复正文。
- `packages/shared/src/governance.ts`、`contracts.ts`、设置服务、现有 Web 治理设置和容量状态消费方，增加告警与容量计量。相关内部表、索引、治理设置的前向 SQL 和必要 API 文档同步。

**单测**：同图大小不同 UI 表示、同调用重放、不同调用相同图片、同键不同字节冲突、跨实例路径和 URI 授权、原 MIME/图像恢复、分支别名重绑定、共享数据容量计算、告警及设置优先级。

**真实 PG 测试**：`features/computer-use/snapshot-persistence.integration.test.ts` 通过真实工具结果处理、模型端输入捕获、真实 API 与 Blob 文件读取验证同字节。原图进入模型，UI 通过现有授权媒体接口展示引用，数据库的 modelContent/ToolMessage/事件不保存第二份大媒体正文。测试同图跨多个 Run、两个 Task 和两个实例，归档恢复、分支及旧 digest URL。大文本、文件 offload 与界面输出的还原及用户原项目文件保持完整。超过容量告警后继续执行真实 Run。

**指标**：32 次截图/18 份唯一 PNG 基准，实例 content library 只持有 18 个 PNG 正文，CU UI 和原生 checkpoint 共同引用，实际正文大小等于唯一字节总和。文件夹与 PG 汇总可核对，误计和漏计字节为 0（对逻辑内容和确切文件长度）；正常截图历史读取 P95 不超过旧文件读取基线 1.5 倍，重复上传的物理正文写入为 0。使用相同负载记录新旧事件/输出字节差异。

### Phase 4 — 删除、归档、分支持有与可恢复 GC

**目标**：修改原生恢复点保留策略，释放已删除 Task 的独占数据，防止迟到请求复活，确保仍存活的分支、归档和恢复准备数据可用。

**涉及模块及接口**

- `features/code-ui/service.ts`（`closeTaskResources`、`deleteTask`、`archiveTask`、`deleteArchivedTask`）、`repository.ts`、`task-archive-operations.ts`、`owned-history.ts`、`history-edit.ts`、`features/chat/thread-service.ts` 及 Run 关闭/授权链。
- `native-context-branch.ts` 的准备租约、`agent/persistence/` 的归属及内容根、CU 别名及工具输出持有关系，接入持久化清理器、后台任务注册和实例删除逻辑。增加 `harnessOrphanGraceMs`、`harnessGcBatchSize`、`harnessGcIntervalMs` 设置。
- `docker/pg/migrations/` 新增持有关系、最小墓碑、清理队列与约束，迁移当前可核验的活跃和归档 Task 持有关系。更新所有删除消费者，复用现有 Task 并发关闭机制。

**单测**：多根可达性、序列树及正文边删除、孤儿等待时间、重复同键、墓碑最小字段、跨实例、持有转移、文件删除失败与不完整清理恢复。

**真实 PG 测试**：修改 `task-delete.integration.test.ts` 的原生保留预期，新增 `content-gc.integration.test.ts`。两个独立 API/Worker 实例并发删除/写入、分支准备/发布、读图、任务归档/恢复，逐次验证代际检查。删除后迟到的 checkpoint、writes、截图及发送均拒绝。源 Task 删除后，另一分支含原文归档和共享媒体仍正确恢复；最后一个持有方删掉后从 checkpoint/节点/文件逐层回收。模拟删除提交但 ACK 丢失、文件删除之后 DB 事务失败、进程重启；真实存储的可达对象不得误删。保留既有邻居 Task Run 和文件行为测试。

**指标**：权限撤销后成功的旧代际写入数为 0，被回收的可达对象数为 0，重复删除产生的附加正文为 0。显式触发清理直至完成后，完全独占且已删除的 thread 在三张原生表中的记录数、私有大对象、快照别名和正文归属均为 0。只有必要墓碑、合法运行统计及其他 Task 的共享内容保留。测量批次持锁时间；以每批 256 个小对象的基准要求正常交互存储不会持续阻塞多个清理批次，P95 单批持锁时间目标 1 秒以内（大文件 I/O 单独记录）。

### Phase 5 — 无损迁移、磁盘回收与最终验收

**目标**：实现并验证 §8 的显式维护程序，完成旧数据转换、已删除数据回收、实际物理空间归还与切换。提交转换程序及测试，生产/本机数据维护单独授权执行。

**涉及模块及接口**

- `apps/server/src/migrate.ts`、`features/persistence/migrations.ts`、`desktop/runtime.ts` 及已有维护入口，增加明确的 Harness 内容转换、核验和进度查询命令，复用统一的 serializer、对象库和所有权关系。建议维护命令的子操作为 `inspect`、`convert`、`verify`，应接收明确的副本身份和目录参数。`inspect`/`verify` 只读，`convert` 在独占维护锁下运行。
- 最终 schema/格式检查和前向收敛迁移，发布入口执行现有备份、Schema 检查、运行角色验证流程。更新正式架构文档、文档地图和 `docs/日志.md` 的实际阶段回执（在用户审查并批准本方案后进行）。

**单测**：旧编码识别、原始行键和摘要清单、未知版本、未归属 thread、转换批次重放、校验失败、拒绝错误的副本身份和不一致的 DB/Blob 代际。

**真实 PG 测试**：`harness-storage-migration.integration.test.ts` 从现有历史 SQL 版本创建旧 schema 和真实原生数据，生成多轮图片、pending writes、归档、工具 offload、多个 namespace、已删除/存活 Task 及分支。正常停机复制数据，实际执行前向迁移、中止转换、恢复继续、读取旧格式和新格式、逐恢复点对账、紧凑重建或 `VACUUM FULL`、重启及新 Run。验证 `migrate replay` 的空库全量与二次 no-op 以及运行角色权限。

**本机样本退出条件**：以授权的 7.17 GiB 隔离副本完成全部 865 恢复点（有效历史）的等价核验，旧 18 张唯一 PNG 字节与新存储一致，所有实际引用均可解析，历史、分支、压缩、回退及恢复测试通过。目标为优化关系、新消息/引用关系与专用 Blob 实际新增体积相对于原 7.17 GiB 至少减少 95%（低于约 367 MiB），典型同结构的 865 恢复点重复媒体负载以 64 MiB 以内为目标。对本机已经存在的额外独有 UI、文本或附件单列实际字节与必要开销；其大小不能通过截断满足目标。若独有内容不足以解释剩余空间，逐项定位冗余字段、索引与未回收旧行后继续优化。单个根 Task 完整物理体积与逻辑体积均公布，备份空间单独计量。

## 10. 共同测试及发布门禁

实施阶段运行现有测试及新增真实 PG 集成用例（下列新增测试文件名与 Phase 一致，待对应实现建立）。真实集成测试复用 `features/task-work/test-postgres-schema.ts` 的 `createTaskWorkDatabase` 和 `features/code-ui/code-ui-http.fixture.ts` 的真实 PG/HTTP 夹具，不读取日常 `.env` 的数据库连接。使用固定的独立数据库和应用目录，测试资源遵守仓库的串行要求。统一新增集成用例沿用现有 `RUN_CODE_UI_INTEGRATION=1` 门控，或者在其所属模块接入同一明确的 Harness 集成门控；本方案采用前者。

```sh
# Phase 1
RUN_CODE_UI_INTEGRATION=1 pnpm --filter @kenfutwork/server test src/agent/persistence/content-checkpointer.integration.test.ts
# Phase 2
RUN_CODE_UI_INTEGRATION=1 pnpm --filter @kenfutwork/server test src/agent/persistence/message-sequence.integration.test.ts src/features/code-ui/history-edit.integration.test.ts
# Phase 3
RUN_CODE_UI_INTEGRATION=1 pnpm --filter @kenfutwork/server test src/features/computer-use/snapshot-persistence.integration.test.ts
# Phase 4
RUN_CODE_UI_INTEGRATION=1 pnpm --filter @kenfutwork/server test src/features/code-ui/task-delete.integration.test.ts src/agent/persistence/content-gc.integration.test.ts src/features/code-ui/task-archive.integration.test.ts
# Phase 5
RUN_CODE_UI_INTEGRATION=1 pnpm --filter @kenfutwork/server test src/agent/persistence/harness-storage-migration.integration.test.ts
```

每个 Phase 补充本阶段所有实际涉及的原生 checkpoint/compaction/branch/history、Code/Design 入口、Task Work、项目移动、归档、媒体和设置测试。上面的命令是最低集成验收范围，不能以默认 skipped 代替真实 PG 验证。进行真实崩溃验证时使用独立子进程和实际提交/退出边界，通过连接断开验证响应丢失。不要重跑已经完成的工具副作用来制造恢复成功。

SQL 迁移验证沿用当前维护命令。通过专门的测试环境配置指向隔离维护数据库后运行以下调用；`migrate` 脚本会读取根 `.env.local`，执行前须明确由命令环境覆盖配置并核查连接身份。

```sh
KENFUTWORK_DATABASE_URL="$KFW_MIGRATION_COPY_DSN" pnpm --filter @kenfutwork/server migrate status
KENFUTWORK_DATABASE_URL="$KFW_MIGRATION_COPY_DSN" pnpm --filter @kenfutwork/server migrate replay
```

每批源码交付依次执行，避免同时运行其他 Agent 的本地测试进程。

```sh
pnpm --filter @kenfutwork/server test
pnpm --filter @kenfutwork/shared test
pnpm --filter @kenfutwork/web test
pnpm test
pnpm typecheck
```

涉及共享接口变更时执行。

```sh
pnpm api:spec
apifox import --project 8892388 --format openapi --file docs/api/openapi.json --overwrite-mode overwrite
```

Apifox 权限与 AI 分支合并按仓库指南办理。文档审查通过后在相应实施 PR 更新文档地图、架构设计和《日志》。每阶段按显式文件路径及自己产生的 hunk 提交并登记真实测试命令、结果、体积和性能数据。本方案不代表已完成代码或数据库改造。
