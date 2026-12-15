# KenFutWork 数据库插件（`kenfutwork-database`）

多数据库可视化管理与 AI 受控操作插件（架构规格见 `docs/插件/数据库插件规划.md` 与 `DEC-27`）。

- **支持引擎**：达梦 DM8、MySQL、Oracle（Thin 免装客户端）、人大金仓 KingbaseES、PostgreSQL、Redis。
- **AI 权限防火墙**：连接级 3 档预设 + 高级 9 细类 × 三态（允许 / 每次审批 / 禁止）、宿主托管事务与 Dry-Run 试跑、物理只读兜底、敏感列自动脱敏与无人值守默认只读。
- **三态可视化工作台**：侧栏弹窗（可全屏）↔ 停靠右侧内容面板（画布位）↔ 占满整个右侧主区（类 Work 模式）。
