# 智能体团队插件（kenfutwork-local-agents）

安装并启用后，工作台将开放以下能力：

- **侧边栏「智能体团队」配置面板**：统一列出全部本机 CLI 智能体（DeepSeek Harness、OpenCode、Command Code、Claude Code、Codex、Google Gemini (Antigravity)、Grok、Kimi、Droid、GitHub Copilot、Kiro、Devin、Qoder、Mistral (Vibe)、MiniMax Code、Muse Code、Qwen、Hermes、Cline、Pi、OMP、自定义 ACP）与常用云端 API 供应商；支持一键重新检测、添加自定义路径与启动参数，以及按智能体切换「Agent 自有配置」或「KenFutWork 模型」。
- **侧边栏「群聊」分组**：与「项目」「任务」保持同一视觉层级，在左侧栏直接新建、切换打开与删除多智能体群聊。
- **主输入框三列设置面板与 `@成员` 分派**：在「执行方式 · 权限」弹出面板右侧并列展示第三列「智能体」，不在对话框工具条额外占位；群聊支持 `@成员名` 直接唤起对应成员或由管理员显式分派任务；所有外部智能体均经由宿主回环 MCP 工具桥访问 KenFutWork 技能、MCP、插件与画布工具。

停用或卸载本插件后，侧边栏面板入口、「群聊」分组与输入框第三列自动收起，历史会话数据仍保留在本地数据库中。
