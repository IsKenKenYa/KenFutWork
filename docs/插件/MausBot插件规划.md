# MausBot 插件规划

> **角色声明**：方案稿（参考级，非权威）——把 OpenMausBot（MausBot）的一队 Bot 做成本仓库插件 `plugins/mausbot/` 的实施蓝图。文内决策用 `MB-*` 本地编号占位，拍板后归并《[改造计划](../方案设计/改造计划.md)》§6 并分配 `DEC-*` 编号；结论与理由以《改造计划》§6 为准。
>
> 状态：2026-12-01 改为插件形态；2026-12-02 补交互要求（侧边栏配置、主输入框切换 agent）。
>
> 需求来源：2026-12-02 用户口径（§1.1、§1.2）。

## 0. 结论速览

| 决策点 | 结论 |
| --- | --- |
| 交付形态 | 本仓库插件 bundle `plugins/mausbot/`：市场可见、可安装、可启用/停用；配置在侧边栏面板 |
| 接入通道 | 插件自带 `mcp.json` 声明 stdio MCP server（`openmausbot mcp`），由宿主 MCP 服务连接 |
| 交互 | 侧边栏面板配置，不做设置面板；配置后工作台主输入框可切换不同 agent（机制 `MB-7`） |
| 宿主改动 | 插件本体不动 `app.ts` / `worker.ts` / `kernel/` 与 `packages/shared`；主输入框 agent 切换另需一条宿主缝（§9.2） |
| 前置条件 | 本机安装并启动 MausBot（MCP server 自动探测 `127.0.0.1:8799`，不用填地址）；写操作类工具需要配对会话令牌 |
| 凭据 | `OPENMAUSBOT_TOKEN` 只写不读；配置位置在侧边栏面板，注入机制待实测（`MB-4`） |
| 已验证 | 2026-11-29 本机实测：MCP 握手成功、工具 20、`get_system_health` 返回 `connected`（§2、§5） |
| 尚未验证 | 插件形态的端到端验收（§7） |

## 1. 需求与形态选择

### 1.1 需求

接入 OpenMausBot，作为一个插件，串联本机其他 agent。

### 1.2 交互要求

- 配置在侧边栏面板里完成；不做设置面板。
- 配置完成后，工作台主输入框可以切换不同的 agent（MausBot 的 Bot）。
- 用户需要配置的内容尽量，必须配置的内容放进侧边栏面板。

### 1.3 插件形态

```
本仓库（宿主：插件内核、Code/Design、Task/Run、数据根）
   └── 插件 plugins/mausbot（清单 + 图标 + 技能 + mcp.json + 侧边栏面板）
          └── 宿主 MCP 服务（stdio）──> openmausbot mcp ──> 它的一队 Bot
```

- 插件自带清单、图标、技能、MCP 声明与侧边栏面板；安装与停用由插件注册处裁决。
- MCP 连接由宿主 MCP 服务负责：Task 作用域隔离、审批、错误可见、断线重连。插件自己不 spawn 子进程，与 `plugins/jev/index.js` 的判断一致。
- 与 `plugins/jev` 的差别：jev 的 MCP 来源是宿主精选目录条目；本插件自带 `mcp.json`，宿主零改动。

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
| npm 版本 | `openmausbot@0.1.187`（`latest`） | registry.npmjs.org，2026-11-29 |
| Node 要求 | `engines.node >= 24`；本机 22.22.2 有 `EBADENGINE` 警告但实测可运行 | 包 `package.json`；本机实测 2026-11-29 |
| MCP server | `openmausbot mcp`，stdio，`serverInfo` 为 `openmausbot-mcp@1.1.0` | 本机实测 2026-11-29（§5） |
| 工具数量 | 20（上游文档写 16，实测 20） | 本机 `tools/list`，2026-11-29 |
| 地址探测 | 未配 `OPENMAUSBOT_URL` 时依次探测 `127.0.0.1:8799/18799/28799`，正常情况不用填地址 | 本机安装包 `dist-server/scripts/mcp-server.js`，2026-12-02 核对 |
| 服务端点 | `127.0.0.1:8799`（harness）+ `127.0.0.1:8800`（webhook 接收器） | 本机 `openmausbot serve` 日志，2026-11-29 |
| 无通用 API | 官方文档明确 webhook 接收器不暴露完整的 MausBot API | 上游 `docs/headless-cli.md`，2026-11-29 |
| 无插件 API | 全仓库无 `REST API` / `HTTP API` / `API token`；`plugin` 命中 4 次都指 Claude/Codex 自身插件 | 上游文档全文（481 KB）与 10,198 条路径扫描，2026-11-25 |
| MCP 写操作授权 | MCP v1 明确不能 approve、不能删数据、不能改凭据、不能控 computer 生命周期 | 上游 `docs/mcp-server.md`，2026-11-29 |
| 凭据读取 | MCP server 从 `process.env.OPENMAUSBOT_TOKEN` 取令牌；没有令牌时只读工具可用，写操作被拒 | 本机安装包 `dist-server/scripts/mcp-server.js`，2026-12-02 核对 |
| 反向通道 | MausBot 支持 Hermes 作为引擎（走 ACP）；本仓库还没有 ACP | 上游文档；本仓库 `acp` 关键词命中 0 |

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
| `files` | 见 §3.1 | 随包分发 |
| `license` | `GPL-3.0` | 与本仓库其他插件同口径 |
| `kenfutwork.bundle.patch` | `./cordis.patch.yml` | 插件清单入口 |
| `kenfutwork.title` | `MausBot 团队` | 市场与侧栏显示名 |
| `kenfutwork.category` | `工具与集成` | 市场分组 |
| `kenfutwork.assets` | `true` | 托管 `assets/` 静态资源 |
| `kenfutwork.icon` | `assets/icon.svg` | 单色图标 |
| `kenfutwork.scope` | `shared` | Code 与 Design 都可用（MCP 工具与工作方式无关） |
| `kenfutwork.ui` | `slot: "sidebar"`，`url: "assets/panel.html"` | 配置面板放侧边栏，不做设置面板 |
| `kenfutwork.userConfig` | 见 §4 | 令牌填写项（`MB-4`） |

### 3.3 mcp.json（MCP 贡献）

```json
{
  "mcpServers": {
    "mausbot": {
      "type": "stdio",
      "command": "openmausbot",
      "args": ["mcp"],
      "env": { "OPENMAUSBOT_TOKEN": "${user_config.openmausbotToken}" },
      "enabled": true
    }
  }
}
```

- 宿主的 MCP 服务把它读成 `source: "plugin"` 的只读条目，负责连接、重连与状态展示；连接失败在状态里给出原因，不阻断启动。
- MCP server 自动探测 `127.0.0.1:8799`，正常情况不需要配地址。
- 工具名前缀 `mcp__mausbot__<tool>`。
- `env` 的令牌注入方式见 §4。

### 3.4 index.js

薄插件，`apply()` 不做额外动作：能力全部经清单声明（MCP 贡献由 `mcp.json`，技能由 bundle 扫描发现，图标与面板入口由清单声明）。

### 3.5 侧边栏面板

`assets/panel.html`，按「尽量少配置」的原则只放必需项：

- 连接状态：MCP 是否连上（读宿主 MCP 状态）。
- 令牌：写操作需要时填写（`MB-4`）。
- Bot 列表：来自 `list_bots`。

### 3.6 主输入框切换 agent

- 目标：配置完成后，工作台主输入框可以切换不同的 agent（MausBot 的 Bot）。
- 现状：插件体系里没有把 agent 列表送进 composer 的现成入口——composer 的模型/供应商选择归宿主模型供应商，子智能体（`@`）列表归 ZCode 的 subagents 服务。
- 待设计（`MB-7`）：需要一条宿主缝（或 ZCode 壳改动）把插件提供的 agent 列表接进 composer；这会打破「宿主零改动」，需要确认。

### 3.7 技能

`skills/mausbot-team/SKILL.md`：教会 agent 什么时候调 `mcp__mausbot__*`——列 Bot、派活、等它跑完、看交付物；写操作前先确认。

### 3.8 图标

`assets/icon.svg`：单色线条或纯色形状，宿主按 CSS mask 跟随文字色渲染。

## 4. 凭据与授权

- MCP server 自动探测 `127.0.0.1:8799`（也认 `OPENMAUSBOT_URL` / `OMB_PORT`），正常情况不用填地址。
- 令牌从 `process.env.OPENMAUSBOT_TOKEN` 取（§2）。没有令牌时只读工具可用，写操作类工具会被 MausBot 拒绝。
- 令牌注入（`MB-4`）：按「必须配置的放侧边栏面板」，令牌在侧边栏面板填写。机制待实测/设计：
  - 先核验 A：`mcp.json` 用 `${user_config.openmausbotToken}`，看用户填写的值能否进入插件贡献的 MCP env（当前 `plugin-contributions.ts` 对 `${user_config.*}` 只取清单默认值，未确认）。
  - A 不成立则走 C：面板填写后写进宿主凭据存储，再由宿主注入 MCP env（需要一条宿主凭据读取缝）。
  - B（放宿主进程环境）不符合「配置放侧边栏面板」，不采用。
- 纪律：令牌只写不读，不进日志、事件、run 快照与模型输入（`DEC-7`）。

## 5. 边界与风险

| 风险 | 影响 | 处理 |
| --- | --- | --- |
| 审批不在本仓库手里 | 它的 Bot 卡在审批时，人得去 MausBot 那边点 | 接入前明确接受；文档写明 |
| 两套凭据体系 | 它存自己的令牌，本仓库存数据根 | 分开存放；日志与审计分清来源 |
| 服务不常驻 | 它关了，工具即 `error` | 运行态已支持（`status=error` + 原因），界面如实显示 |
| Task 模型不互通 | 本仓库调度的是它的 Bot 与它的 job | 不硬映射；本仓库是发起方，它是执行方 |
| 版本耦合 | `0.1.187` 迭代快 | 固定版本；升级连带核对工具表与随包技能文本 |
| 许可 | 上游 Apache-2.0，含 source-available 的 `enterprise/`；本仓库 GPL-3.0 | 只接协议不抄代码；若日后抄代码需先排 `enterprise/` 并过法务 |
| 令牌注入未定 | 写操作类工具可能不可用 | §4，机制实测后实施 |

## 6. 分阶段路线

| 阶段 | 内容 | 出口 |
| --- | --- | --- |
| M0 | 核验令牌注入机制（§4：先 A 后 C），实测 `openmausbot mcp` 在插件贡献下能连上 | 有实测记录 |
| M1 | 插件骨架：`package.json` / `cordis.patch.yml` / `index.js` / `mcp.json` / 图标 | 安装后 MCP 状态可见，工具出现 |
| M2 | 侧边栏面板：连接状态、令牌、Bot 列表 | 面板可用，配置项最少 |
| M3 | 主输入框切换 agent（机制见 `MB-7`） | 输入框可选 Bot 并送达 |
| M4 | 技能 `mausbot-team` | 技能清单可见 |
| M5 | 端到端验收（§7） | 回执写进《日志》 |

反向通道（本仓库当 MausBot 的 MCP server）与 ACP 通道不在本路线内，理由见 §1.5。

## 7. 测试与验收

- 单测：插件清单归一化（`mcp.json` → 贡献条目）、`scope: shared` 在 Code 与 Design 都可见、同名冲突时库内条目优先。
- 集成：安装插件后 MCP 服务连上 `openmausbot mcp`，`tools/list` 出现 20 个工具；停用插件后工具消失。
- 侧边栏面板：连接状态正确；令牌保存后写操作可用。
- 主输入框：可切换 agent（MausBot 的 Bot）并送达。
- 验收场景：本机跑起本仓库服务端，agent 调 `mcp__mausbot__*` 完成一件工作（列 Bot → 派活 → 等完成 → 看交付物）。
- 门禁：`pnpm test`、`pnpm typecheck`、`pnpm test:docs`。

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
- 交互：配置后工作台主输入框可切换 agent（`MB-7` 的需求部分）。

### 9.2 待办（技术任务）

- `MB-4` 令牌注入：配置位置已定（侧边栏面板）；注入机制在 M0 实测——用户填写的值能否进入插件贡献的 MCP env。
- `MB-7` 主输入框 agent 切换：需要一条宿主缝（或 ZCode 壳改动），已确认接受（2026-12-02 用户口径）；缝的形状在 M1 设计。
