---
name: mausbot-team
description: Use the MausBot MCP tools (mcp__mausbot__*) when the user wants to hand work to their local OpenMausBot bots, check the bot team or system health, or collect a bot's deliverables. Covers checking connection health, listing bots, dispatching work, waiting for completion, reading outputs, and confirming with the user before write or control actions.
---

# MausBot 团队

本技能对应本机 OpenMausBot（MausBot）的 MCP 工具，工具名以 `mcp__mausbot__` 开头。可用工具与参数以当前会话的工具清单为准（随运行时版本变化）；下面说明何时用、怎么用、遇到边界怎么处理。

## 何时使用

- 用户要把一项工作交给 MausBot 团队里的某个 Bot、查看有哪些 Bot 可用、或查看 Bot 正在做什么、产出什么。
- 用户询问 MausBot 服务是否正常、是否已连接。
- 不要用本仓库的其他工具替代 MausBot 平台自己的任务与 Bot 管理；两者职责不同。

## 推荐流程

1. **先看健康**：调用 `mcp__mausbot__get_system_health` 确认返回 `connected`。未连接或报错时停下，告知用户先在本机启动 MausBot 并检查侧边栏「MausBot 团队」面板。
2. **列 Bot**：调用 `mcp__mausbot__list_bots` 查看可用 Bot 及其标识。不要凭空编造 Bot 名称或 ID；必要时把候选列表给用户确认。
3. **派活**：确认目标 Bot、任务内容与交付要求后，按工具 schema 调用派发类工具。任务描述要自包含（目标、约束、验收标准），不要把密钥或凭据写进任务内容。
4. **等结果**：按工具返回的任务标识查询状态；等待过程不要高频轮询，遵循工具提供的等待或状态查询方式。
5. **看交付物**：任务完成后读取结果或交付物，把关键结论与文件位置汇报给用户。

## 确认与边界

- **写操作先确认**：派活、修改或取消任务、控制 Bot 生命周期、修改配置等会改变外部状态的动作，先向用户说明目标与影响并得到确认；只读查询（健康、列表、状态、交付物）可直接调用。
- **审批在 MausBot 侧**：MausBot 内需要人工审批的步骤无法在本仓库批准。遇到需要审批时，告知用户在 MausBot 侧处理，不要反复重试同一动作。
- **令牌由宿主注入**：不要向用户索要令牌、不要把令牌写进工具参数或对话；未配置令牌时写工具会被 MausBot 拒绝，引导用户在侧边栏「MausBot 团队」面板填写并保存。
- **MausBot 未启动时**：MCP 工具可能显示连接失败。如实告知用户检查 MausBot 服务与侧边栏状态，不要编造执行结果。
- **结果归属**：MausBot 任务由其自身运行，不自动成为本仓库的 Task 或运行记录；交付给用户时说明来源。
