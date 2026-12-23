# MausBot 插件规划（重新设计草案）

> 状态：2026-12-23 重新设计草案。旧实现已移除（见《日志》五百七十二），本方案确认后再实施。
>
> 目标：以插件形态接入本机 OpenMausBot（MausBot），让 agent 通过本仓库工具使用 MausBot 的 Bot 能力；配置在侧边栏面板完成。

## 1. 范围

本期只做一个**插件原生**集成：

- 插件内含工具定义、配置路由、侧边栏面板、技能与图标。
- 工具直接访问 MausBot 本机 HTTP 接口，不通过额外 MCP server 或宿主专用 feature。
- 令牌与地址按实例保存到插件存储，面板只显示「已配置 / 未配置」。
- 不新增主输入框智能体切换、不注册 Harness 驱动、不修改 `app.ts` / `worker.ts` / `kernel/` 或 `packages/shared`。
- 不引入 `npx` 子进程、外部 MCP 进程和新的第三方依赖。

## 2. 交付形态

```
plugins/mausbot/
├── package.json
├── cordis.patch.yml
├── index.js
├── assets/icon.svg
├── assets/panel.html
├── skills/mausbot-team/SKILL.md
└── README.md
```

- `index.js` 注入 `tools`、`routes`、`ui`、`storage`，注册工具、私有路由与面板入口。
- `mcp.json` 不在本方案中；工具直接由插件注册，避免工具清单与 MausBot MCP 工具重复。
- 面板继续通过插件静态资源提供，路由默认要求本机接入。

## 3. 配置与安全

- 插件存储键：
  - `openmausbotToken`：Bearer 令牌，只写不读。
  - `openmausbotBaseUrl`：MausBot 地址，默认 `http://127.0.0.1:8799`。
- 面板路由：
  - `GET state`：返回 `{ hasToken, baseUrl }`，不回显令牌。
  - `POST config`：保存地址与可选令牌；地址只接受 `http`/`https` 且主机为本机回环地址。
  - `POST token`：单独保存令牌；空值拒绝。
  - `POST clear-token`：清除令牌。
- 令牌只在插件进程内读取并放入请求头；不进入接口响应、日志、错误文本与模型输入。
- 面板不展示 Bot 列表，避免与 agent 工具重复；连接异常在面板显示可读原因。

## 4. 工具面

首批只覆盖直接可验证的核心动作，避免一次移植上游全部接口：

| 工具 | 作用 | MausBot 接口 |
| --- | --- | --- |
| `mausbot_health` | 检查本机 MausBot 是否在线 | `GET /api/health` |
| `mausbot_list_bots` | 列出 Bot 与当前 thread | `GET /api/bots?messages=0` |
| `mausbot_get_messages` | 读取指定 thread 的消息 | `GET /api/threads/:threadId/messages` |
| `mausbot_send_message` | 向指定 Bot 的 thread 发送消息 | `POST /api/bots/:botId/messages` |
| `mausbot_interrupt` | 中断指定 Bot 当前任务 | `POST /api/bots/:botId/interrupt` |

- 所有工具在执行时从当前实例的插件存储读取地址与令牌，不把令牌作为工具参数。
- 工具参数校验失败、MausBot 未启动、401/403、超时或响应格式不符时返回可读错误；不伪造成功。
- 请求设置有限超时，不无限重试；宿主工具执行的超时边界由宿主负责，插件只负责把失败原因带回。
- 上游版本仍固定核对；工具表与上游 `openmausbot mcp` 的差异记录在 README。

## 5. 面板与技能

- 面板字段只有地址、令牌和连接状态；保存后立即用当前配置探测健康状态。
- 技能 `mausbot-team` 说明何时调用上述工具、写操作前先确认、审批在 MausBot 侧完成，以及令牌未配置时的提示。
- 面板使用现有插件静态 UI 规范：标签在左、控件在右，文案使用用户能直接理解的中文短语。

## 6. 验证

- 插件单测：清单与图标、面板入口、路由鉴权、令牌只写不读、地址校验、工具参数校验、HTTP 错误映射、实例隔离。
- 插件工具集成：用本机临时 HTTP 服务模拟 MausBot，验证工具真实请求与错误路径；不依赖 `npx` 或外部模型。
- 面板测试：jsdom 覆盖状态、保存、清除、失败提示与不回显令牌。
- 真实 MausBot 验收：本机启动 MausBot 后验证健康检查、Bot 列表、消息读取与发送（owner-trust 模式），令牌配对模式单独验收。
- 门禁：`pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm test:docs`。

## 7. 待确认

1. 是否需要工作台主输入框把 MausBot Bot 当作可切换智能体；本草案不包含该能力，若需要应另设通用插件智能体能力，不把专用 Harness 代码写进宿主 feature。
2. 是否需要覆盖上游 MCP 的全部 20 个工具；本草案只做首批 5 个核心工具。
3. MausBot 地址是否需要允许非回环地址；本草案限制为本机回环地址。
