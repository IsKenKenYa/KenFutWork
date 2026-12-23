# MausBot 插件规划

> **角色声明**：方案稿（参考级，非权威）——把 OpenMausBot（MausBot）的一队 Bot 做成本仓库插件 `plugins/mausbot/` 的实施蓝图。文内决策用 `MB-*` 本地编号占位，拍板后归并《[改造计划](../方案设计/改造计划.md)》§6 并分配 `DEC-*` 编号；结论与理由以《改造计划》§6 为准。
>
> 状态：2026-12-01 改为插件形态；2026-12-02 补交互要求（侧边栏配置、主输入框切换 agent）；2026-12-21 按宿主源码核对修正清单写法、令牌注入、插件启停联动与测试口径；2026-12-21 已实现 M0–M4（含 M3 主输入框 Agent 切换）并在真实 OpenMausBot 0.1.187 本机服务完成 M5 的 MCP 与主输入路径验收；面板浏览器走查、真实配对令牌授权与外部模型验收待补（回执见《日志》五百六十四、五百六十五）。2026-12-23 复核：npm `latest` 为 `0.1.213`，`mcp.json` 仍固定 `0.1.187`。
>
> 需求来源：2026-12-02 用户口径（§1.1、§1.2）。

## 0. 结论速览

| 决策点 | 结论 |
| --- | --- |
| 交付形态 | 本仓库插件 bundle `plugins/mausbot/`：市场可见、可安装、可启用/停用；配置在侧边栏面板 |
| 接入通道 | 插件自带 `mcp.json` 声明 stdio MCP server（`npx -y openmausbot@0.1.187 mcp`），由宿主 MCP 服务连接；安装/停用时由宿主 MCP 服务联动连接或断开（`MB-8`） |
| 交互 | 侧边栏面板配置，不做设置面板；配置后工作台主输入框可选智能体切换 MausBot Bot（机制 `MB-7`，§3.6） |
| 宿主改动 | 插件本体不动 `app.ts` / `worker.ts` / `kernel/` 与 `packages/shared`；服务端能力由 feature 插件提供并在 profile 装配：令牌注入解析缝（§4）、MCP 插件监听插件启停联动（§6 M0）、MausBot 多智能体 Harness 驱动（§3.6）；composer 选择器属于 Web 宿主组件 |
| 前置条件 | 本机安装并启动 MausBot（`mcp.json` 默认传入 `OPENMAUSBOT_URL=http://127.0.0.1:8799`，用户不用填地址）；首次连接需可访问 npm registry 或预置 npx 缓存；配对模式下写操作类工具需要配对会话令牌 |
| 凭据 | `OPENMAUSBOT_TOKEN` 只写不读，存插件存储（本机数据库明文，按实例与插件隔离）；宿主按 `${plugin_storage.openmausbotToken}` 注入插件 MCP env（§4） |
| 已验证 | 2026-11-29 本机实测：MCP 握手成功、工具 20、`get_system_health` 返回 `connected`（§2、§5）；2026-12-21 本地 OpenMausBot 0.1.187 实测（owner-trust 模式，未配置配对令牌）：MCP `tools/list` 20 个工具、`send_bot_message` 写入成功、主输入路径向真实 Bot 送达并收到回复（§7） |
| 尚未验证 | 真实配对令牌授权；用户本机外部/付费模型端到端（本轮机器人模型使用本地 OpenAI 兼容测试端点）；真实 MausBot 面板浏览器走查 |

## 1. 需求与形态选择

### 1.1 需求

接入 OpenMausBot，作为一个插件，串联本机其他 agent。

### 1.2 交互要求

- 配置在侧边栏面板里完成；不做设置面板。
- 配置完成后，工作台主输入框可以切换不同的 agent（MausBot 的 Bot）。
- 用户需要配置的内容尽量少，必须配置的内容放进侧边栏面板。

### 1.3 插件形态

```
本仓库（宿主：插件内核、Code/Design、Task/Run、数据根）
   └── 插件 plugins/mausbot（清单 + 图标 + 技能 + mcp.json + 侧边栏面板）
          └── 宿主 MCP 服务（stdio）──> npx openmausbot@0.1.187 mcp ──> 它的一队 Bot
```

- 插件自带清单、图标、技能、MCP 声明与侧边栏面板；安装与停用由插件注册处裁决。
- MCP 连接由宿主 MCP 服务负责：Task 作用域隔离、审批、错误可见、断线重连；插件安装、停用或卸载时，由 MCP 插件联动连接或断开对应 server（`MB-8`）。插件自己不 spawn 子进程，与 `plugins/jev/index.js` 的判断一致。
- 与 `plugins/jev` 的差别：jev 的 MCP 来源是宿主精选目录条目；本插件自带 `mcp.json`，连接由宿主统一管，令牌注入与插件启停联动各需一条宿主改动（§4、§6）。

### 1.4 关于「MausBot 自身没有插件运行时」

上游事实不变（§2）：MausBot 全仓库没有插件运行时，它是宿主，把别的 CLI 拉进来当 Bot。本插件是**本仓库侧的插件**，MausBot 仍是外部应用；插件把它的一队 Bot 接成 agent 可用的工具来源。

### 1.5 三个「不做」

- 不做「把 MausBot 打包进本仓库」：只接协议，不抄代码。
- 不做反向通道（本仓库当 MausBot 的 MCP server）：那意味着交出宿主地位，侧边栏让位给聊天列表，Code 模式与 Design 画布不再是一等公民；只能暴露 MausBot 允许的动作子集。仅当确实需要在手机 app 上指挥本仓库时才值得做。
- 不合并两套凭据体系：MausBot 的令牌与本仓库凭据分开存放，日志与审计分清来源。

## 2. 上游事实取证

| 事实 | 结论 | 来源与日期 |
| --- | --- | --- |
| 项目规模 | 27,634 star / 3,950 fork / Apache-2.0 / TypeScript | GitHub API，2026-11-25 |
| npm 版本 | `openmausbot@0.1.187`（2026-11-29 时 `latest`）；2026-12-23 查询 `latest` 为 `0.1.213`，`mcp.json` 仍固定 `0.1.187` | registry.npmjs.org，2026-11-29 / 2026-12-23 |
| Node 要求 | `engines.node >= 24`；本机 22.22.2 有 `EBADENGINE` 警告但实测可运行 | 包 `package.json`；本机实测 2026-11-29 |
| MCP server | `openmausbot mcp`，stdio，`serverInfo` 为 `openmausbot-mcp@1.1.0` | 本机实测 2026-11-29（§5） |
| 工具数量 | 20（上游文档写 16，实测 20） | 本机 `tools/list`，2026-11-29 |
| 地址探测 | 未配 `OPENMAUSBOT_URL` 时依次探测 `127.0.0.1:8799/18799/28799`，正常情况不用填地址 | 本机安装包 `dist-server/scripts/mcp-server.js`，2026-12-02 核对 |
| 服务端点 | `127.0.0.1:8799`（harness）+ `127.0.0.1:8800`（webhook 接收器） | 本机 `openmausbot serve` 日志，2026-11-29 |
| 无通用 API | 官方文档明确 webhook 接收器不暴露完整的 MausBot API | 上游 `docs/headless-cli.md`，2026-11-29 |
| 无公开插件 API | 上游未提供公开的插件/集成 API；M3 使用本机 Web UI 的内部 HTTP 接口（`/api/health`、`/api/bots`、`/api/threads`），该接口非稳定公开 API，随版本可能变化 | 上游文档全文（481 KB）与 10,198 条路径扫描，2026-11-25；本仓库 `features/mausbot/client.ts`，2026-12-23 |
| MCP 写操作授权 | MCP v1 明确不能 approve、不能删数据、不能改凭据、不能控 computer 生命周期 | 上游 `docs/mcp-server.md`，2026-11-29 |
| 凭据读取 | MCP server 从 `process.env.OPENMAUSBOT_TOKEN` 取令牌；配对模式下没有令牌时只读工具可用、写操作被拒；本地 owner-trust 模式未配置配对时写工具可能可用，实际边界以 MausBot 配置为准 | 本机安装包 `dist-server/scripts/mcp-server.js`，2026-12-02 核对；本机 owner-trust 实测，2026-12-21 |
| 反向通道 | MausBot 支持 Hermes 作为引擎（走 ACP）；本仓库还没有 ACP | 上游文档；本仓库 `acp` 关键词命中 0 |

> 以上上游事实以 2026-11-29 / 12-02 / 12-23 取证为准；实施前用 `npm view openmausbot version` 复核版本，并核对工具表与随包技能文本。

## 3. 插件结构

### 3.1 文件清单

```
plugins/mausbot/
├── package.json
├── cordis.patch.yml
├── index.js
├── mcp.json
├── README.md
├── assets/icon.svg
├── assets/panel.html
└── skills/mausbot-team/SKILL.md
```

### 3.2 package.json

| 字段 | 值 | 理由 |
| --- | --- | --- |
| `name` | `kenfutwork-mausbot` | 与其他内置插件同形（`kenfutwork-<名>`） |
| `version` | `0.1.0` | 首版 |
| `type` / `main` | `module` / `index.js` | ESM |
| `files` | `["index.js","cordis.patch.yml","mcp.json","README.md","assets/icon.svg","assets/panel.html","skills/mausbot-team/SKILL.md"]` | 与 §3.1 一致，随包分发 |
| `license` | `GPL-3.0` | 与本仓库其他插件同口径 |
| `kenfutwork.bundle.patch` | `./cordis.patch.yml` | 插件清单入口 |
| `kenfutwork.title` | `MausBot 团队` | 市场与侧栏显示名 |
| `kenfutwork.category` | `工具与集成` | 市场分组 |
| `kenfutwork.assets` | `true` | 托管 `assets/` 静态资源 |
| `kenfutwork.icon` | `assets/icon.svg` | 单色图标 |
| `kenfutwork.scope` | `shared` | Code 与 Design 都可用（MCP 工具与工作方式无关） |
| `kenfutwork.ui` | `[{"id":"mausbot","title":"MausBot 团队","slot":"sidebar","url":"assets/panel.html","icon":"assets/icon.svg"}]` | 数组形式；每项必须有 `id`/`title`/`slot`/`url`（`packages/shared/src/plugin-contracts.ts` 的 `pluginUiEntrySchema`）；写成单个对象会被清单归一化静默忽略，面板不出现 |

> `kenfutwork.userConfig` 不在宿主插件清单定义里；`mcp.json` 的 `${user_config.*}` 只替换清单里的 `default` 值，不能承载用户填写的令牌（§4）。

### 3.3 mcp.json（MCP 贡献）

```json
{
  "mcpServers": {
    "mausbot": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "openmausbot@0.1.187", "mcp"],
      "env": {
        "OPENMAUSBOT_TOKEN": "${plugin_storage.openmausbotToken}",
        "OPENMAUSBOT_URL": "http://127.0.0.1:8799"
      },
      "enabled": true
    }
  }
}
```

- 宿主的 MCP 服务把它读成 `source: "plugin"` 的只读条目，负责连接、重连与状态展示；连接失败在状态里给出原因，不阻断启动。
- 地址：上游 MCP server 未配 `OPENMAUSBOT_URL` 时会顺序探测 `127.0.0.1:8799/18799/28799`，但在带 `OPENMAUSBOT_TOKEN` 时禁止端口探测（避免把凭据发给其它本机进程）；因此 `mcp.json` 默认显式传入 `OPENMAUSBOT_URL=http://127.0.0.1:8799`，用户不用填地址；MCP 工具换端口时改清单值。M3 的宿主客户端当前在带令牌时只连接 `127.0.0.1:8799`，换端口需同步调整宿主客户端，或后续补一个共用的地址配置缝。
- 工具名前缀 `mcp__mausbot__<tool>`。
- 版本固定为 `npx -y openmausbot@0.1.187 mcp`；当前 npm `latest` 为 `0.1.213`，升级时连带核对工具表与随包技能文本，并重跑真实集成验收。
- `${plugin_storage.<key>}` 是 M0 已实现的解析缝（§4）：清单解析时保留引用，MCP 插件在连接或重连时按当前本机实例读取插件存储并注入 env；键不存在时省略该 env，只读工具仍可用。
- 插件安装、停用或卸载时，MCP 插件按 `MB-8` 联动连接或断开该条目并移除工具（M0 实现）；否则运行中的服务不会即时出现或消失对应工具。

### 3.4 index.js

薄插件只做令牌存取的私有路由，不 spawn 进程、不直连 MausBot HTTP：

- 能力声明在 `cordis.patch.yml`：`inject: [routes, storage]`（与 `plugins/mihome/cordis.patch.yml` 同形）。

```yaml
- insert:
    - id: kenfutwork-mausbot
      name: kenfutwork-mausbot
      inject: [routes, storage]
```

- `index.js` 向 `ctx.routes` 注册插件私有路由（`/api/plugins/<id>/…`，默认要求本机接入）：
  - `POST token`：校验非空字符串，调用 `ctx.storage.set(instanceId, "openmausbotToken", token)`；
  - `POST clear-token`：删除同名键；
  - `GET state`：只返回 `{ hasToken: boolean }`，不回显令牌。
- 令牌只写不读：不进日志、事件、run 快照与模型输入（`DEC-7`）；插件存储当前为本机数据库明文（`plugins/plugin-storage.ts`），按实例和插件隔离。

### 3.5 侧边栏面板

`assets/panel.html`，按「尽量少配置」的原则只放必需项：

- 连接状态：调宿主 `GET /api/mcp/servers`（带 `credentials: "include"`，沿用 `plugins/ha/panel.js` 的本机接入方式），找到 `source: "plugin"` 且 `name: "mausbot"` 的条目，显示状态与失败原因。
- 令牌：经插件私有路由保存或清除，只显示「已配置 / 未配置」；保存或清除后调 `POST /api/mcp/servers/mausbot/reconnect`，让连接换上新 env。
- Bot 列表：第一版面板不做（面板没有调用 MCP 工具的宿主通路）；Bot 查看由 agent 调 `mcp__mausbot__list_bots`，后续若必须放进面板再设计宿主缝。

### 3.6 主输入框切换 agent

- 目标：配置完成后，工作台主输入框可以切换不同的 agent（MausBot 的 Bot）。
- 已有通道与边界：
  - 插件 `agents/*.md` 经 `code-subagents` 以 `source: "plugin"` 进入子代理目录和 composer 的 `@` 提及列表，由 Task 派发；这些定义是静态包文件，不能承载 MausBot 的动态 Bot 列表。
  - 能力绑定表不支持 `agents` 能力（子代理/agent 注册表归 agent 运行时独占）；composer 通过 Harness 驱动缝接入多智能体。
- 定稿实现（`MB-7`，2026-12-21）：
  - **宿主缝**：复用 Harness 驱动缝。宿主 feature 插件 `features/mausbot/plugin.ts` 注册驱动 `id: "mausbot"`，其 `listAgents` 从 MausBot 本机 API `GET /api/bots?messages=0` 读取 Bot 列表，`open` 按 `context.harnessId` 的 `mausbot:<botId>` 选择目标 Bot。`/api/instance/harness-providers` 将多智能体驱动展开为 `mausbot:<botId>` 选项（仅插件已安装启用且 MausBot 可读时返回）；composer 工具栏新增「智能体」选择器，选择后写回实例设置 `defaultHarnessId`（与设置页「执行引擎」同一配置，只影响后续 Run，不改变当前 Run），没有插件 Bot 且当前为内置引擎时不显示。
  - **发送行为**：runtime 以 `mausbot:<botId>` 解析驱动后，驱动经 MausBot 本机 HTTP API 向 Bot 当前任务发送消息（`POST /api/bots/:id/messages`），等待 Bot 整轮结束（轮询 `GET /api/bots?messages=0` 与线程消息，`busy=false` 且出现本轮新正文；`needs-input`/`failed`/`stalled` 转为可读失败），将本轮新增 Bot 正文按顺序作为 `message.delta` 写入当前会话并以 `run.completed` 收尾。回复整轮完成后回写，不做逐 token 流式；MausBot 自己的任务线程历史仍归 MausBot。
  - **会话与权限**：沿用当前会话/根 Task 的宿主执行作用域、权限、审批与工具边界；MausBot 侧人工步骤需到 MausBot 处理。切换为实例级（后续 Run 生效），未做会话级独立的 Bot 绑定；当前选择器写入实例级 `defaultHarnessId`，选择会影响后续所有项目与会话，如果产品要求仅当前输入框生效，需要改为会话/项目级。
  - **不可用状态**：MausBot 插件未安装/停用或 MausBot 未启动时列表不返回 Bot（路由记录警告不阻断其它驱动）；已保存的 `mausbot:<botId>` 在选择器显示「MausBot 未连接」，发送时给出可读失败（找不到 Bot、需要人工处理、超时或连接失败）。
- 宿主缝按 feature 插件的能力贡献组织，不往 `app.ts` / `worker.ts` 堆装配。

### 3.7 技能

`skills/mausbot-team/SKILL.md`：需要 YAML frontmatter 的 `name` 与 `description`（技能发现经 `parseSkillManifest` 解析）；正文教会 agent 什么时候调 `mcp__mausbot__*`——列 Bot、派活、等它跑完、看交付物；写操作前先确认。

### 3.8 图标

`assets/icon.svg`：单色线条或纯色形状，宿主按 CSS mask 跟随文字色渲染。

## 4. 凭据与授权

- 地址：MCP server 未配地址时探测 `127.0.0.1:8799`（也认 `OPENMAUSBOT_URL` / `OMB_PORT`）；带令牌时不跨端口探测，`mcp.json` 已默认传 `OPENMAUSBOT_URL=http://127.0.0.1:8799`，正常情况不用填地址。
- 令牌从 `process.env.OPENMAUSBOT_TOKEN` 取（§2）。配对模式下没有令牌时只读工具可用，写操作类工具会被 MausBot 拒绝；本地 owner-trust 模式未配置配对时写工具可能可用。真实配对令牌授权尚未实测，当前验收使用 owner-trust 模式。
- 令牌保存与注入（`MB-4`，2026-12-21 定稿）：
  - 用户只在侧边栏面板填写；面板经插件私有路由把令牌写入插件存储 `ctx.storage`（键 `openmausbotToken`）。插件存储按实例与插件隔离，当前为本机数据库明文（`plugin-storage.ts`），沿用 `DEC-7` 本地凭据边界：只写不读，不进日志、事件、run 快照与模型输入。
  - `GET state` 只返回 `hasToken` 布尔值，不回显令牌；清除走 `POST clear-token`。
  - 宿主注入缝（M0 实现）：`plugin-contributions.ts` 解析 `mcp.json` 时保留 `${plugin_storage.<key>}` 引用，不替换成字面量；MCP 插件在连接或重连插件贡献的 server 时，经插件注册表按当前本机实例读取该键，有值才注入 `OPENMAUSBOT_TOKEN`，无值时省略该 env 键。`${user_config.*}` 继续只替换清单默认值，不承载用户填写的令牌。
  - 保存或清除后，面板调用现有 `POST /api/mcp/servers/mausbot/reconnect` 让连接读取新的 env；插件停用或卸载由 `MB-8` 联动断开并移除工具。

## 5. 边界与风险

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| 审批不在本仓库手里 | 它的 Bot 卡在审批时，人得去 MausBot 那边点 | 接入前明确接受；文档写明 |
| 两套凭据体系 | 它存自己的令牌，本仓库存数据根 | 分开存放；日志与审计分清来源 |
| 服务不常驻 | 它关了，工具即 `error` | 运行态已支持（`status=error` + 原因），界面如实显示 |
| Task 模型不互通 | 本仓库调度的是它的 Bot 与它的 job | 不做强行映射；本仓库是发起方，它是执行方 |
| 版本耦合 | `0.1.187` 迭代快；当前 npm `latest` 为 `0.1.213` | 用 `npx -y openmausbot@0.1.187 mcp` 固定版本；升级时核对工具表、随包技能文本与 M3 内部 HTTP 接口，并重跑真实集成验收 |
| 内部 HTTP 接口变化 | M3 依赖 MausBot 本机 Web UI 的内部接口（`/api/bots`、`/api/threads`），非稳定公开 API；升级可能导致 Bot 列表或回复读取失败 | 固定版本并保留真实集成测试；升级失败时回退到已验收版本 |
| 首次运行联网 | `npx` 首次拉取固定版本需要访问 npm registry，离线环境无法连接 | 文档写明需联网或预置 npx 缓存；后续可评估本地安装包 |
| 配对令牌路径未实测 | 真实验收使用 owner-trust 模式，令牌配对授权只有单测与源码核对 | 补真实配对验收；在验收前不要宣称写操作授权已验证 |
| M3 地址配置 | 带令牌时 M3 只连接 `127.0.0.1:8799`，换端口只改 `mcp.json` 不生效 | 当前文档写明限制；后续补共用地址配置缝 |
| 许可 | 上游 Apache-2.0，含 source-available 的 `enterprise/`；本仓库 GPL-3.0 | 只接协议不抄代码；若日后抄代码需先排 `enterprise/` 并过法务 |
| 令牌注入依赖宿主缝 | M0 已完成；配对模式下无令牌时写操作类工具不可用（只读工具可用），owner-trust 模式下可能可用 | §4 已定注入形态（插件存储 + `${plugin_storage.*}` 解析）；M0 实现并实测 |
| 插件启停不自动重连 | 安装或停用后工具不会即时出现或消失 | M0 在 MCP 插件监听插件状态变化并重连（`MB-8`） |
| 插件存储为本机数据库明文 | 本机同实例进程可读数据库 | 沿用 `DEC-7` 本地凭据边界；接口只返回是否已配置，不进日志与事件 |

## 6. 分阶段路线

| 阶段 | 内容 | 出口 |
| --- | --- | --- |
| M0 | 宿主缝与机制：① 令牌注入解析（插件存储 → 插件 MCP env；`mcp.json` 保留 `${plugin_storage.*}` 引用）；② MCP 插件监听插件启停并连接或断开插件贡献的 server（`MB-8`）；③ `MB-7` 行为定义与宿主缝形状定稿；实测固定版本 `npx -y openmausbot@0.1.187 mcp` 连接；写工具在本地 owner-trust 模式下可用，令牌配对授权待真实配对验收 | 三项有结论与实测记录 |
| M1 | 插件骨架：`package.json`（完整 `ui` 数组）/ `cordis.patch.yml`（`inject: [routes, storage]`）/ `index.js`（令牌私有路由）/ `mcp.json` / 图标 | 安装后 MCP 状态可见、工具出现；停用后工具消失 |
| M2 | 侧边栏面板：连接状态、令牌（只写不读）、保存后重连；不做 Bot 列表 | 面板可配置并实测 |
| M3 | 主输入框切换 agent（`MB-7`：Harness 多智能体驱动 + composer 智能体选择器） | 输入框可选 Bot 并送达，回复与权限路径符合定义 |
| M4 | 技能 `mausbot-team`（含 `name`/`description` frontmatter） | 技能清单可见 |
| M5 | 端到端验收（§7）：MCP 与主输入路径已完成；面板浏览器走查、令牌配对、外部模型待补 | 回执写进《日志》，待补项单独列出 |

反向通道（本仓库当 MausBot 的 MCP server）与 ACP 通道不在本路线内，理由见 §1.5。

**实施进度（2026-12-21，2026-12-23 复核）**：M0–M4 已实现并有测试覆盖；M5 的 MCP 与主输入路径在真实 OpenMausBot 0.1.187 本机服务（`openmausbot serve` 8799）完成：MCP 握手 `tools/list` 20 个工具、`get_system_health` 返回 `connected`、`list_bots`/`send_bot_message` 写入成功；主输入路径向真实 Bot 送达并收到正文回复（回执见《日志》五百六十四、五百六十五）。面板浏览器走查、真实配对令牌授权与外部模型验收待补；机器人模型使用本地 OpenAI 兼容测试端点。

## 7. 测试与验收

- 单测：
  - 插件清单归一化：`mcp.json` 的固定 `npx` 命令、`OPENMAUSBOT_URL` 默认值与 `${plugin_storage.*}` 引用保留（不替换成默认值）、`ui` 数组产生侧栏面板、`scope: shared` 在 Code 与 Design 都可见、插件条目与库内条目同名时库内条目优先。
  - 令牌注入：有值时注入 `OPENMAUSBOT_TOKEN`、无值时省略该 env 键、`GET state` 不回显、清除后重连拿到新 env。
  - 插件启停联动：MCP 插件收到安装、启用、停用、卸载事件时，对插件贡献的 server 连接或断开并移除工具（用夹具 MCP server，不依赖真实 MausBot）。
  - M3 主输入框切换：MausBot 客户端（探测、令牌头、消息/错误映射）、Harness 多智能体驱动与轮次等待（正文回写、人工处理失败、取消），composer 智能体选择器（隐藏/切换写回 `defaultHarnessId`）。
- 集成：依赖真实 MausBot 的用例命名为 `*.integration.test.ts` 并默认跳过，命令 `KENFUTWORK_MAUSBOT_IT=1 pnpm --filter @kenfutwork/server exec vitest run src/features/mausbot/mausbot.integration.test.ts src/features/plugins/mausbot-mcp.integration.test.ts`：真实 MausBot 0.1.187 本机服务下 MCP 连上后 `tools/list` 出现 20 个工具、`get_system_health` 返回 `connected`、`list_bots` / `send_bot_message` 可用；驱动读取真实 Bot 列表并向 Bot 送达消息收到正文回复。当前真实集成测试使用本地 owner-trust 模式，未配置配对令牌；令牌配对授权需单独做真实配对验收。
- 侧边栏面板：连接状态正确；令牌保存与清除可用且不回显；保存后触发重连；第一版不做 Bot 列表。当前由 jsdom 测试覆盖，真实浏览器走查待补。
- 主输入框：真实 MausBot Bot 可达并收到回复；选择器写回实例 `defaultHarnessId`，后续 Run 使用所选 Bot，权限/Task 仍由宿主持有。
- 验收场景：本机跑起 MausBot 后 agent 调 `mcp__mausbot__*` 完成工具往返（列 Bot → 派活 → 等完成 → 看交付物）；主输入框选择 Bot 发送并收敛为 `run.completed`。
- 门禁：`pnpm lint`、`pnpm typecheck --force`、`pnpm test`、`pnpm build`、`pnpm test:docs`；改动共享接口定义或宿主 HTTP 路由时补 `pnpm api:spec`。

## 8. 合规与治理

- 只接协议，不抄上游代码；如引用上游技能文本，按 `legal/THIRD-PARTY-NOTICES.md` 登记。
- 文档地图登记：`docs/README.md`。
- 实施回执写进 `docs/日志.md`。

## 9. 决策与待办

### 9.1 已定

- 交付形态：插件 bundle `plugins/mausbot/`（`MB-1`）。
- 接入通道：插件自带 `mcp.json` 声明 stdio server（`MB-2`）。
- 面板：配置在侧边栏面板，不做设置面板（`MB-5`）。
- `scope`：`shared`（`MB-6`）。
- 交互：配置后工作台主输入框可选智能体并切换 MausBot Bot（`MB-7` 实现：Harness 多智能体驱动 + composer 选择器）。
- 2026-12-21 源码核对修订：`kenfutwork.ui` 用数组；`${user_config.*}` 不承载令牌，令牌存插件存储并经 `${plugin_storage.*}` 注入（§4）；MCP 插件监听插件启停联动（`MB-8`）；带令牌时 `mcp.json` 显式传 `OPENMAUSBOT_URL` 默认 `http://127.0.0.1:8799`（上游禁止带凭据跨端口探测）。
- 2026-12-21 M3 实现：`MB-7` 采用实例级 `defaultHarnessId` 选择（只影响后续 Run），MausBot 驱动注册 `mausbot:<botId>`，composer「智能体」选择器写回该设置；回复整轮完成后按 Bot 正文消息回写，权限/Task 保持宿主原样。
- 2026-12-23 复核：npm `latest` 为 `0.1.213`，`mcp.json` 仍固定 `0.1.187`；M5 的面板浏览器走查、真实配对令牌授权与外部模型验收待补。

### 9.2 已完成

- `MB-4` 令牌注入：已实现（插件存储 `openmausbotToken` + `${plugin_storage.*}` 解析进插件 MCP env，保存后重连；见《日志》五百六十四）。
- `MB-7` 主输入框 agent 切换：已实现（`MB-7` 方案见 §3.6；见《日志》五百六十五）。
- `MB-8` 插件启停与 MCP 连接联动：已实现（MCP 插件监听插件状态变化并同步连接与工具；见《日志》五百六十四）。

### 9.3 待办

- 真实配对令牌授权验收：当前仅单测与源码核对，需在配置配对令牌的真实 MausBot 上验证写工具授权。
- 真实 MausBot 面板浏览器走查：当前面板行为由 jsdom 测试覆盖。
- 外部/付费模型端到端验收：当前机器人模型使用本地 OpenAI 兼容测试端点。
- 会话级独立 Bot 绑定与逐 token 流式回复：当前选择器写入实例级 `defaultHarnessId`，回复整轮完成后回写。
- M3 地址配置：带令牌时宿主客户端只连接 `127.0.0.1:8799`，换端口需补共用配置缝。
- 令牌输入校验：`POST token` 当前只校验非空，建议增加长度上限与控制字符拒绝。
- `npx` 离线预置：首次连接需访问 npm registry；离线环境需预置缓存或评估本地安装方式。
