# MausBot 团队

把本机 [OpenMausBot](https://github.com/milind-soni/OpenMausBot) 的一队 Bot 接成本仓库 agent 可调用的 MCP 工具（`mcp__mausbot__*`），并在侧边栏提供令牌配置面板。

## 前提

- 本机已安装并启动 MausBot（默认地址 `http://127.0.0.1:8799`；`mcp.json` 显式传入该地址，带令牌时不会探测其它端口）。
- 宿主机 `PATH` 上有 Node 与 `npx`；插件通过 `npx -y openmausbot@0.1.187 mcp` 拉起 stdio MCP server，版本固定以便工具表与技能文本一致。
- 首次连接需能访问 npm registry；离线环境需预置 npx 缓存或改用本地安装方式。
- 配对模式下写操作类工具需要配对会话令牌，只读工具在未配置令牌时也可用；本地 owner-trust 模式未配置配对时写工具可能可用。

## 配置

1. 安装并启用「MausBot 团队」插件。
2. 打开侧边栏「MausBot 团队」面板，确认连接状态。
3. 需要写操作时在面板填写 MausBot 令牌并保存。令牌保存到插件存储，由宿主在连接或重连时注入 MCP 环境变量；保存后面板会触发重连。面板只显示「已配置 / 未配置」，不回显令牌。

## 边界

- MCP 连接、Task 作用域隔离、审批与错误状态归宿主 MCP 服务管；插件不自行启动子进程，也不直连 MausBot HTTP。
- 上游审批动作不在本仓库内完成：Bot 卡在审批时需到 MausBot 侧处理。
- 两套凭据分开存放：MausBot 自己的令牌与宿主其他凭据互不复用；令牌不进日志、事件与 run 快照。

## 工具与技能

随包技能 `mausbot-team` 说明何时调用 `mcp__mausbot__*`：查看系统健康、列出 Bot、派活、等待完成与查看交付物；写操作前先确认。工具清单以运行时为准，升级 `mcp.json` 固定的版本时同步核对技能文本。
