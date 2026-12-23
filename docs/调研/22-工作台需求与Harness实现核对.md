# 工作台需求与 Harness 实现核对

调研快照，2026-12-23。按当前产品要求追踪工作台入口、服务端执行路径和测试证据。性能目标以相同输入和资源条件下的实际收益衡量，同时校验输出、失败处理与数据完整性。

## 1. 优先处理的差距

| 优先级 | 用户能遇到的情况 | 源码依据与验证方式 |
| --- | --- | --- |
| 高 | 切换到小窗口模型后，可能仍按先前模型的阈值启动摘要。 | [runtime.ts](../../apps/server/src/agent/runtime.ts) 更新压缩计划的 trigger 和 keep，[provider.ts](../../apps/server/src/agent/engine/provider.ts) 的 compaction 在创建插件时传入了数值。主会话与路由子代理的选项不同。用同一轮 guide 切换大、小窗口，核对下一次请求的摘要时间和保留消息数。此项为代码风险，尚缺真实换模复现。 |
| 高 | 模型正常结束但工具参数无效，界面可能显示达到输出上限。 | [loop.ts](../../apps/server/src/agent/engine/loop.ts) 将 JSON 不完整、重复调用 ID 与 length 合并为 incomplete。[provider.ts](../../apps/server/src/agent/engine/provider.ts) 将 length 记为 run.completed 和 output_limit。应分别验证非法参数、真实超长和正常完成三种结果。 |
| 高 | 有音频生成节点，正式画布提交时只接受图片和视频。逐帧提取可以使用，画面内容分析依赖的 aiText 未装入宿主。 | [画布提交](../../apps/web/src/components/canvas/kenfut-canvas-generation.ts)、[正式适配器](../../apps/web/src/components/canvas/kenfut-canvas-adapter.ts)、[拉片节点](../../packages/kenfut-canvas/src/nodes/FrameAnalysisNode.tsx)。验收要看任务完成、产物回填和重新打开后的结果。 |
| 高 | 插件可安装与启停，但插件参数设置无法完成保存。 | [PluginConfigControls.tsx](../../apps/web/src/components/workbench/zcode/settings/PluginConfigControls.tsx) 有表单，[宿主 RPC](../../apps/server/src/features/code-ui/plugins.ts) 的清单未提供 userConfig，分派未实现 configurePlugin。应从真实插件进入、保存再重新读取。 |
| 中 | 主动停止生成后，下一轮模型可能缺少用户中断这一事实。 | [事件投影](../../apps/server/src/agent/engine/event-store.ts) 忽略 turn_end。未完成工具调用另有处理。应分别验证普通文本中断和工具执行中断。 |
| 中 | 缓存创建费用可能按普通输入计算。 | [Anthropic](../../apps/server/src/providers/llm/anthropic.ts) 解析 cacheWriteTokens，[用量汇总](../../apps/server/src/agent/engine/provider-events.ts)、[上下文记录](../../apps/server/src/features/context-insights/capture.ts) 和 [成本估算](../../apps/server/src/features/model-providers/model-cost.ts) 没有完整传递这项数据。 |

## 2. 历史要求与当前入口

“已接通”表示存在应用入口与真实消费者。“部分”列出缺少的能力。“待验证”表示证据还不足以作出结论。具体测试范围见[日志](../日志.md)。

| 需求 | 判断 | 实现与边界 |
| --- | --- | --- |
| 少量会话占用数 GB | 已接通，旧库待验证 | [事件存储](../../apps/server/src/agent/engine/event-store.ts) 追加事件，图片和大正文通过 [ContentStorage](../../apps/server/src/agent/persistence/content-storage.ts) 按内容复用。分支保留引用，GC 保护准备中的分支。[容量统计](../../apps/server/src/agent/persistence/storage-metrics.ts) 提供告警。以实际重复写入量和可恢复性验收。旧数据目录回收多少空间尚无本轮证据。 |
| 项目规则重复注入 | 已接通，有范围限制 | [项目规则](../../apps/server/src/features/code-tools/project-instructions.ts) 区分系统提示中的主根规则、首次触达的子目录与附加目录，主根文件中途变化会提示重读。已确认的去重范围是当前 Run，跨 Run、跨压缩窗口不能直接等同。 |
| 多协议、上下文预算和工具配对 | 部分 | [压缩与修剪](../../apps/server/src/agent/engine/plugins/pruning-and-compaction.ts) 支持安全切点，关闭自动摘要仍可修剪旧工具结果。多种模型有独立适配器。换模后的动态阈值、工具参数错误及缓存创建费用见第 1 节。 |
| 可替换 Harness | 部分 | [服务清单](../../apps/server/src/profiles/server.ts) 注册 [Pi RPC](../../apps/server/src/features/pi-harness/plugin.ts)。内置引擎由 runtime 另行创建，设置清单用独立条目展示，open 会报错。未发现可直接切换的 Codex 或 DSH 驱动。支持其模型协议、读取其源码与接入整个驱动是三种不同能力。 |
| 会话搜索、导出和恢复 | 已接通 | [SessionPane](../../apps/web/src/components/workbench/zcode/v4/SessionPane.tsx) 提供跨会话搜索、跳转及 Markdown、JSON 导出。分支引用、压缩屏障与对象回收有 [真实数据库测试](../../apps/server/src/agent/engine/event-store.integration.test.ts)。 |
| 常用模型配置和预设 | 已接通 | [模型设置](../../apps/web/src/components/workbench/zcode/settings/ModelProviderSection.tsx) 合并添加入口，模板位于二级页面，支持读取配置、Magpie 同步、自定义、模型反查和下方默认模型。内置模板由已有目录提供，未加入用户排除的供应商。 |
| 同一地址、多种协议与媒体 | 已接通，真实上游待验证 | [地址选择](../../apps/server/src/providers/base-url.ts) 按模型与供应商配置选目标。[检测](../../apps/server/src/features/model-providers/api-detection.ts) 由用户发起并选择是否使用结果。配置后的请求按单一协议执行。图片和视频可独立指定格式与地址。未对商业网关进行计费测试。 |
| 驱动提示词、对话历史、浏览器与试跑 | 已接通 | [驱动面板](../../apps/web/src/components/workbench/zcode/host/MediaDriversPanel.tsx) 提供提示词、导入、生成、连接与试跑。[助手](../../apps/web/src/components/workbench/zcode/host/MediaDriverAgentDialog.tsx) 在本地保存会话，提供源码和浏览器页签。未验证每家异步媒体 API 的长期任务。 |
| 工作台可自定义主题和统一组件 | 已接通，覆盖有限 | [外观](../../apps/web/src/components/workbench/zcode/settingsCodePreview.tsx) 支持明暗、内置和个人主题、字体、圆角与密度。供应商和外观表单共用[字号定义](../../apps/web/src/components/workbench/zcode/ui-typography.css)。[画布主题](../../apps/web/src/components/canvas/kenfut-canvas-toolbar.tsx) 初始跟随明暗，手动选定后单独保存，尚缺恢复跟随的入口。 |
| 独立创作画布、主题和交互 | 部分 | [画布内核](../../packages/kenfut-canvas/src/engine/KenFutCanvas.tsx) 支持类型化端口、单焦点、布局、历史，提供独立 demo、可移动工具栏、缩放层级和多主题。文档使用新结构。正式工具栏可插入分组容器，选中成组和解组的完整操作路径待验证。 |
| 图像、视频、历史、引用、蒙版、3D | 部分 | [画布宿主](../../apps/web/src/components/canvas/kenfut-canvas-host.tsx) 按需加载 3D，[提示词](../../packages/kenfut-canvas/src/components/MentionPromptInput.tsx) 支持引用，[生成适配](../../apps/web/src/components/canvas/kenfut-canvas-generation.ts) 传递蒙版和驱动实例。ComfyUI 有图片、视频适配器，真实服务和 GPU 完整出片待验证。 |
| 画布工具、分类、列表与剪辑 | 部分 | [工具 RPC](../../apps/web/src/components/canvas/kenfut-canvas-rpc.ts) 已接入节点工具发现和执行。[画布截图](../../apps/web/src/components/canvas/kenfut-canvas-screenshot.ts) 按文档绘制预览，无法证明屏幕上的全部交互状态。[剪辑台](../../apps/web/src/components/canvas/canvas-timeline-editor.tsx) 仅支持视频裁剪拼接导出，混音、图片拼接和剪辑工程重开仍有缺口。 |
| 文件夹、Agent 面板与本地优先 | 部分 | [画布目录](../../apps/server/src/features/canvas/root-directory.ts) 与项目工作目录关联，Code 和 Design 共用 [会话布局](../../apps/web/src/components/workbench/zcode/app-shell/WorkspaceShellLayout.tsx)。远程模型调用已支持，独立云端 Agent 执行仍是后续能力。 |
| macOS 标题栏、项目展开、启动速度 | 已有修正，性能待验证 | [窗口拖动](../../apps/web/src/components/workbench/zcode/host/desktopChrome.ts) 处理拖动和双击。项目展开及开发构建调整见提交 9662c283e。Web 开发与生产使用 Turbopack。当前缺少同条件的冷、热启动前后对比。 |
| 电脑控制、权限和重复编译 | 部分 | [电脑控制](../../apps/server/src/features/computer-use/plugin.ts) 连接独立驱动，[调试脚本](../../apps/desktop/scripts/cua-helper-app.mjs) 核对输入后复用构建结果。开发与正式包分开。真实系统权限跨重启、各平台和所有驱动动作未逐项实测。 |
| 运行参数、推荐设置和 Agent 调参 | 已接通，有范围限制 | [治理设置](../../apps/web/src/components/workbench/zcode/host/AgentGovernanceSection.tsx) 有说明和推荐组合。[调参工具](../../apps/server/src/features/settings/runtime-tools.ts) 受授权策略限制。独立插件参数和关于页桌面更新入口尚未完整接入。 |
| 计划模式、审批、定时任务与数据库 | 部分 | [LSP](../../apps/server/src/features/lsp/tool.ts)、[审批](../../apps/server/src/features/permissions/plugin.ts)、[调度器](../../apps/server/src/features/schedules/runner.ts) 有执行入口。Agent 元数据池与锁池分别创建并配置超时。[独占连接](../../apps/server/src/features/persistence/providers/postgres.ts) 另建 Client，需分别确认等待策略。调度 API 与工具可用，管理页 RPC 的完整接线待核实。 |
| 历史合并、依赖和 CI | 历史状态已核实 | [CI](../../.github/workflows/ci.yml) 有迁移重放和四组 PostgreSQL 集成测试。历史 main 和开发分支各核对一轮 CI 均成功。依赖 PR 15、17、18 已关闭。历史告警总数、其他平台的实际执行与当前提交的远端结果需分别取证。 |

## 3. 对照开源 Harness，如何减少每轮工作

| 参考实现 | 当前路径 | 直接可验证的目标 |
| --- | --- | --- |
| Codex 74c67dafa，Apache-2.0，core/src/session/turn.rs 的 SamplingInput::capture | [会话读取](../../apps/server/src/agent/engine/event-store.ts) 已在当前事务锁定分支头。查询相同游标时直接读取最后一次摘要和后续消息。 | 固定摘要之后的内容，增加之前的事件数，当前头读取不再随祖先总量增加。旧游标仍检查分支归属。 |
| Codex，core/src/tools/registry.rs 的 registered_tool | [工具端口](../../apps/server/src/agent/provider-tools.ts) 在执行时再次解析整个目录再按名称查找。 | 对单次工具执行统计动态工厂调用次数，只解析目标。必须验证权限撤销、模型切换和审批时序。 |
| Pi 4d6fd380，MIT，packages/agent/src/agent-loop.ts 的工具调度 | [引擎循环](../../apps/server/src/agent/engine/loop.ts) 逐个等待工具。 | 用同一组独立只读操作比较总等待时间。涉及写入或前后依赖的工具保持顺序，结果按原调用顺序归档。 |
| Pi，packages/coding-agent/src/core/agent-session.ts 的压缩检查 | [主会话插件](../../apps/server/src/agent/engine/provider.ts) 初始化时读取数值。 | 每轮按实际模型读取现有计划，测试换模后的首个请求。 |
| DeepSeek Harness d87fa15ef2，MIT，packages/core/agent-loop/src/index.ts 和 packages/llm/llm/src/index.ts | [内置引擎清单](../../apps/server/src/features/agent-runs/plugin.ts) 与 [实际运行](../../apps/server/src/agent/runtime.ts) 分开装配。模型连接测试与正式请求已经共用 [协议选择](../../apps/server/src/providers/llm/resolve.ts)。 | 注册表列出的引擎都应能从相同入口创建。用户选定的协议只发一次对应请求。 |
| dsh-context fc0e65f，Apache-2.0，src/shared/pricing.ts | 缓存读、写、未命中与输出的成本口径尚未完整贯通。 | 同一条真实用量记录应在界面和运行汇总中得到相同结果。 |

另有两处明确的重复工作。[设置读取](../../apps/server/src/features/model-providers/provider-settings-rpc.ts) 和 [发送前准备](../../apps/server/src/features/code-ui/service.ts) 各自同时读取供应商与目录，而 [listCatalog](../../apps/server/src/features/model-providers/model-catalog-service.ts) 内部再次读取供应商。复用同一次读取要验证停用过滤、模型提示和配置修订。

[运行时](../../apps/server/src/agent/runtime.ts) 还存在目录与插件读取失败转为空数组的路径。应按调用方逐项区分真实空结果与服务读取错误。数据库写入失败时保持事务原子性，编辑器撤销与用户主动恢复历史属于已要求的功能。

## 4. 如何判断性能收益

本次把读取当前游标时多做的一次递归查询去掉。相同的 10,002 个事件、末尾一份摘要与一条新消息，读取当前游标的中位耗时由 7.156ms 变为 0.443ms。同期直接读当前头的中位耗时为 0.489ms 和 0.447ms。测试结果与分支、错误引用、并发及 GC 行为一并核对。

另用同一段 98,304 字节正文连续写入 100 次，实际生成 1 个正文对象和 100 条引用。对象表的正文共 98,304 字节。事件行、引用行、索引和 WAL 会另外占用空间。该用例验证了重复正文复用，历史图片库的实际磁盘回收量仍需独立测量。

启动方面已有[首屏聚合接口](../../apps/server/src/http/workbench-bootstrap.ts)和静态资源优化，历史测量见 2026-12-09 的日志。静态脚本体积、单个接口耗时和用户首次可以操作的时间要分别测量。

固定同一版本的 PostgreSQL、连接数、事件内容、摘要位置与读取参数。先验证两种读取返回相同消息，再比较多次预热后的中位数和高分位耗时。存储分别记录原文总字节、唯一对象字节、引用数量和数据库额外占用。单个操作的结果仅用于解释该操作，整轮还包含模型、工具和网络等待。测量数据与命令见[日志](../日志.md)。
