<p align="center">
  <img src="apps/web/public/logo-mark.png" width="120" alt="KenFutWork Logo">
</p>

<h1 align="center">KenFutWork</h1>

<p align="center">
  <img src="https://img.shields.io/badge/%E7%AE%97%E5%8A%9B%E8%B5%9E%E5%8A%A9-%E5%A4%A9%E6%8A%80%E8%B0%B7%EF%BC%88%E7%A6%8F%E5%B7%9E%EF%BC%89%E7%A7%91%E6%8A%80%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8-6C5CE7?labelColor=1F2937" alt="算力赞助：天技谷（福州）科技有限公司">
</p>

<p align="center">
  <strong>插件化的 BYOK Agent 工作台</strong>——模型、供应商、技能、插件、MCP 全由你自己接。
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="License: GPL-3.0"></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=white" alt="Node.js >= 22">
  <img src="https://img.shields.io/badge/pnpm-10-F9AD00?logo=pnpm&logoColor=black" alt="pnpm 10">
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=next.js&logoColor=white" alt="Next.js 16">
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19">
  <img src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white" alt="Fastify 5">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/code%20style-Biome%202-60A5FA" alt="Code style: Biome 2">
</p>

---

- **双模式**：`Code`（编码 agent，对话界面 + 工作目录=项目）与 `Design`（无限画布创作）。
- **开源基座**：Code 界面借鉴 [ZCode](https://github.com/zai-org/ZCode) 并吸收归一为 KenFutWork 自有前端（遵循 Apache-2.0 归属，KenFutWork 为独立产品），插件内核理念源自 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)——完整鸣谢见 §13。
- **六档执行方式**：自主 / 计划 / 对话 / 目标 / 循环 / 创造（创造模式下 agent 能造技能、造插件、造 MCP 工具）。
- **一切皆插件**：服务端是插件内核；第三方插件可贡献**工具 / 提示段 / HTTP 路由 / UI 面板**四类能力。
- **本地实例优先**：桌面免账户使用；本机浏览器经一次性入口连接同一实例。BYOK Key 存于数据根内的明文文件，授权设置可查看、复制，日志与模型目录不带 Key。

---

## 1. 目录速览

| 路径 | 是什么 |
| --- | --- |
| `apps/web` | 前端（Next.js 16 App Router + React 19 + Tailwind 4 + Excalidraw 画布） |
| `apps/server` | 后端（Fastify 5 + 插件内核 + LangChain/deepagents 运行时 + PGMQ worker） |
| `packages/shared` | 跨端 zod 契约（HTTP / WS / job 事件 / 凭据 / 插件 / 技能） |
| `packages/ui`、`packages/config` | 共享 UI 与 TS 配置 |
| `docker/pg/migrations` | **唯一**数据库 Schema 迁移源（原生 SQL；发布包内为 `db/`） |
| `plugins/` | 参考插件（`example-clock` 最小工具插件；`demo-panel` 演示四种能力） |
| `scripts/` | 构建/打包/诊断脚本（含本地搜索代理与本地模型替身） |
| `references/` | 外部开源参考项目（git 子模块），**只作方向参考**、不直接复制代码；上游清单与鸣谢见 §13 |
| `flow/` | 待合并的 flow 子系统（futureFlow，协作者项目），按 [`docs/插件/flow插件集成规划.md`](docs/插件/flow插件集成规划.md) 分阶段并入 |
| `docs/` | 技术文档；入口见 [`docs/README.md`](docs/README.md)（[`docs/日志.md`](docs/日志.md) 是历轮回执与变更台账） |

---

## 2. 快速开始（本机开发）

```bash
# 依赖：Node 22+、pnpm 10、Docker（只用它起开发库）

# 1) 起开发库（纯 Postgres，端口 5433，避开老 Supabase 栈）
docker compose -f docker/pg/docker-compose.pg.yml up -d --build

# 2) 配置：复制模板并按需修改（见下一节）
cp .env.example .env.local

# 3) 装依赖 + 建表
pnpm install
pnpm --filter @kenfutwork/server migrate apply

# 4) 启动（Web 3000 / API 3001 / worker 同起）
pnpm dev
```

桌面启动直接连接本地实例，无需账户。本机开发启动后，用宿主生成一次性浏览器入口：

```bash
pnpm --filter @kenfutwork/server exec node --env-file=../../.env.local --import tsx ./src/server.ts --local-connection-url
```

在浏览器打开输出的 URL；页面兑换票据后通过 HttpOnly cookie 接入，票据不可重放。脚本凭据从「设置 → 本机接入」明确创建。

### 数据目录与实例

一个 OS 用户拥有一个稳定本地实例。项目、Task、设置、插件和供应商配置属于实例，来源客户端只用于审计。
默认数据根在系统用户目录，可用绝对路径 `KENFUTWORK_DATA_DIR` 指定；根外配置目录保存迁移指针。
Key、Postgres、附件、blobs、插件、检查点与托管沙箱随整体数据目录保存，外部代码目录保留原位置。

在「设置 → 本地实例」打开或迁移目录。迁移先等待在途工作，再停 API/worker/数据库，复制校验后切换，失败回到原目录。
备份和恢复采用停机复制完整文件夹；不自动重放任务，外部项目目录缺失时重新关联。详细步骤见 [用户与账户系统重构](docs/方案设计/身份与账户.md#用户与账户系统重构)。

## 3. 配置（`.env.local`）

服务端用 `--env-file` 读它；**web（Next）在 `next.config.ts` 里也读同一个文件**，所以「请求 baseUrl」这类前后端共用的值只需配一处。完整清单与说明见 [`.env.example`](.env.example)。

**必填 / 常用**：

| 变量 | 说明 |
| --- | --- |
| `KENFUTWORK_DATABASE_URL` | Postgres 连接串（也接受通用 `DATABASE_URL`） |
| `NEXT_PUBLIC_SERVER_BASE_URL` | 浏览器请求后端的地址（云端填公网地址；开发留空走同源代理） |
| `KENFUTWORK_WEB_ORIGIN` | 允许的前端来源（CORS / 回环判定） |
| `KENFUTWORK_DEPLOYMENT` | `local`（默认）/ `self-hosted` / `cloud` —— 决定能力开关，见下 |
| `KENFUTWORK_DATA_DIR` | 本地实例数据根绝对路径；默认系统用户目录 |
| `KENFUTWORK_SERVER_PORT` | API 端口（默认 3001） |

常用可选项：`KENFUTWORK_CANVAS_WORK_DIRS`（工作目录映射）、`KENFUTWORK_SANDBOX_ROOT`、`KENFUTWORK_MCP_SERVERS`、
`KENFUTWORK_SEARCH_API_KEY`、`KENFUTWORK_AGENT_MODEL`、`KENFUTWORK_PLUGINS_DIR`、`KENFUTWORK_AGENT_STREAM_IDLE_TIMEOUT_MS`。

---

## 4. 三种部署形态

### 4.1 本地单机（开发与桌面）

| 方式 | 命令 | 说明 |
| --- | --- | --- |
| 开发 | `pnpm dev` | web 3000 + API 3001 + worker；改代码热更新 |
| 桌面可执行包 | `pnpm fetch:runtimes` → `pnpm package:win` | 产出 `release/`：Node SEA 单文件服务端 + 静态 UI + `启动.bat`，**内嵌本机 Postgres 与 Node/Python/JDK 运行时** |

桌面包内嵌本机 Postgres 与必要运行时。数据统一保存到系统用户目录下的实例数据根；本机已安装 git 优先，随包版本兜底。

### 4.2 自部署与远端连接边界

Docker 构建基础保留，本期服务仅监听回环，远端自部署接入尚未交付。局域网逐设备配对是下一独立阶段。
官方账户与远端服务只定义边界；官方身份不成为本地运行依赖，不提前展示登录、套餐、余额入口。
接口责任及验收场景见 [官方账户与远端连接基础设施](docs/方案设计/身份与账户.md#官方账户与远端连接基础设施)。

已授权实例主人管理供应商、插件与 MCP；工具审批、沙箱和安装检查继续生效。第三方插件只能通过声明的能力面贡献功能，拿不到内核服务。

---

## 5. 多端形态与打包

| 端 | 现状 | 怎么出 |
| --- | --- | --- |
| Web | 静态导出（`output: "export"`），可挂任意静态托管 | `pnpm build` → `apps/web/out/` |
| 桌面（Windows） | Node SEA 单文件 + 内嵌 PG + 随包运行时 | `pnpm fetch:runtimes` → `pnpm package:win` → `release/` |
| 桌面（macOS/Linux） | 未打包（同一份代码，需补打包脚本） | — |
| 移动端 | 以 Web 形态提供（响应式已做）；独立 App 未实现 | — |

仓库级构建门禁：`pnpm build`（`scripts/validate-foundation-app.mjs` 把关）→ `pnpm test` → `pnpm typecheck`。

---

## 6. 插件

- **安装**：设置页插件「添加」菜单依次为「浏览市场」「Agent 创建」「从 URL 安装」「从压缩包安装」「添加市场」；插件市场页不再放来源安装菜单。URL 安装支持 GitHub 公开仓库链接或 `owner/repo` 简写（可用 `#ref` 与 `/tree/<ref>/<子目录>`，安装前锁定提交）；压缩包安装上传本地 ZIP、TAR、TAR.GZ、TAR.BR 或 TAR.ZST 等，服务端解压后校验并安装。变更类端点需要已授权本机接入。
- **插件包格式**：包根 `package.json` 声明 `kenfutwork.bundle.patch: "./cordis.patch.yml"`（兼容 `dsh.bundle.patch` 与旧名 `loomic.bundle`），`cordis.patch.yml` 声明注入能力；入口取 `main`/`exports` 或 `index.js`；可带 `kenfutwork` 元信息（`title`、`category`、`assets`、`icon`、`ui`、`scope`）以及 `skills/**/SKILL.md`、`mcp.json` 等文本资产。只收文本扩展名（`.json`、`.js`、`.mjs`、`.cjs`、`.ts`、`.mts`、`.cts`、`.yml`、`.yaml`、`.md`、`.txt`、`.html`、`.htm`、`.css`、`.svg`），单文件上限 512 KB、文件数上限 2000；同时兼容 Pi（`package.json#pi`）与 Claude Code（`.claude-plugin/plugin.json`）插件包布局。外部自定义市场源管理在本机宿主仍标「未接入」禁用。
- **压缩包内容**：支持 ZIP、TAR、TAR.GZ（`.tgz`）、TAR.BR（`.tbr`）与 TAR.ZST（`.tzst`）；把插件包目录打进压缩包，`package.json` 位于根目录，或整个插件包位于单层文件夹内（自动剥掉该层）；拒绝 `..`、绝对路径等越界条目；解压总量默认不超过 20 MB（实例设置 `pluginZipMaxBytes` 或环境变量 `KENFUTWORK_PLUGIN_ZIP_MAX_BYTES` 可调）。
- **MCP 设置与市场**：设置页「MCP」的「添加」菜单依次为「浏览市场」「新建」「添加市场」；市场读取中只显示转圈加载标记，已按固定顺序确定的条目按 20 条分页追加，读取中和加载完成后都不改变先前顺序。完整结果按 `mcpMarketplaceCacheTtlMs` 保存在实例数据目录的 `mcp-marketplace-cache.json`，服务重启后先返回缓存再按需后台刷新。需要填写参数的服务在点「添加」时弹出配置弹窗。自定义 MCP 市场清单是 JSON：`{ "name"?: "...", "description"?: "...", "mcpServers": { "<服务名>": { ... } } }`，服务定义与 `.mcp.json` 同形，地址只收 http(s)，最多 20 条，保存在实例设置 `instance_settings.runtime_governance.mcpMarketSources`。
- **技能入口与市场**：技能「添加」菜单依次为「浏览市场」「Agent 创建」「从 URL 导入」「从压缩包导入」「添加市场」。自定义技能市场清单是 JSON：`{ "name"?: "...", "description"?: "...", "skills": [{ "name": "...", "url": "https://…", "description"?: "...", "author"?: "...", "version"?: "...", "homepage"?: "https://…", "repository"?: "https://…", "license"?: "..." }] }`；`url` 是公开技能导入地址（GitHub 仓库、npm tarball 或压缩包），地址只收 http(s)，最多 20 条，保存在 `instance_settings.runtime_governance.skillMarketSources`。设置页「从 URL 导入」先暂存公开 Git 仓库，「从压缩包导入」上传 ZIP、TAR、TAR.GZ、TAR.BR 或 TAR.ZST 压缩包并解压暂存，随后扫描来源并把可导入技能全部导入，完成后释放暂存。
- **能力面（四面，落地一套就登记一套）**：

| 能力 | 插件怎么写 | 效果 |
| --- | --- | --- |
| `tools` | `ctx.tools.register({name, description, parameters, execute})` | 工具进统一注册表，模型可调用 |
| `systemPrompt` | `ctx.promptFragments.register({id, text})` | 提示段追加进 system prompt（插件的"工作模式/行为引导"） |
| `routes` | `ctx.routes.register({method?, path, public?, handler})` | 自带 HTTP 端点，挂 `/api/plugins/<id>/…`；默认要登录 |
| `ui` | `ctx.ui.register({id, title, slot, url})` 或清单 `kenfutwork.ui` | 面板入口：`slot` ∈ `sidebar` / `conversation` / `canvas` / `settings` |

- **自带静态资源**：清单里 `"kenfutwork": { "assets": true }` 即可把 bundle 目录托管在 `/api/plugins/<id>/assets/…`
  （只读、公开、限 2MB、拒点文件与越界），面板页面不必自己起服务。
- 其余能力（`settings`/`llm`/`sessions`/`fs`/`subprocess`/`sandbox`/`agents`/`jobs`/`commands`）**显式拒绝并给出理由**——
  它们是结构性不匹配（需 request 级上下文或由运行时独占），不是"缺管道"。
- 参考实现：[`plugins/demo-panel`](plugins/demo-panel)（一个插件演示四种能力 + 自带页面）、[`plugins/example-clock`](plugins/example-clock)（最小工具插件）。

---

## 7. 常用命令

```bash
pnpm dev            # 全部包 dev（web 3000 / api 3001 / worker）
pnpm build          # 全量构建（web 静态导出；server 过门禁脚本）
pnpm test           # 仓库级门禁 + 各包 vitest
pnpm typecheck      # 全包 tsc --noEmit
pnpm lint           # biome check .

pnpm --filter @kenfutwork/server dev:server       # 仅 API
pnpm --filter @kenfutwork/server dev:worker       # 仅 Worker
pnpm --filter @kenfutwork/server migrate apply    # 执行迁移
pnpm fetch:runtimes / pnpm package:win            # 随包运行时 / Windows 打包
```

可调行为：**失败自动重试**缺省上限 10 次（设置 → 模型可改；**已执行工具的那轮绝不重试**；
认证/凭据/额度一类永久失败也不重试）；**每轮对话结束后自动 git 提交**（工作目录是仓库时，提交信息为「会话标题（第 N 轮）」）。

---

## 8. 联网搜索（`web_search`）

开箱即用，不需要任何配置：未设置搜索 Key 时，`web_search` 走本机网页通道——抓取 Bing 结果页的 RSS，返回标题、链接和摘要。不需要 Key、不需要启动代理，也不需要打开「允许 AI 控制浏览器」。

可选：改用秘塔结构化 API。把 Key 写进 `.env.local` 的 `KENFUTWORK_SEARCH_API_KEY`（缺省端点 `https://metaso.cn/api/v1/search`）。秘塔按量付费、无免费额度，Key 无效时会返回 `errCode 2005`。

网页通道默认用 Bing；设置 `KENFUTWORK_SEARCH_ENGINE=baidu` 可切换为百度静态抓取（可能遇到验证页）。`scripts/本地搜索代理.mjs` 只用于验证结构化 API 契约或指向自定义上游，不是安装步骤；默认网页通道不需要它。

---

## 9. 本地设置与用量

设置属于本地实例；供应商 Key 在授权设置内可查看、复制。BYOK 使用不经过套餐、余额或支付校验，usage 继续记录实际调用。
旧注册登录、管理员与商业接口已退役，最终数据库由前向迁移清除旧对象，历史 SQL 保持原文。

---

## 10. 测试与门禁

```bash
pnpm test            # = test:workspace（tests/workspace.test.mjs 仓库级门禁）+ test:packages（turbo run test）
pnpm typecheck
```

- 服务端测试与源码同目录（`*.test.ts`），需要真实库/中间件的命名为 `*.integration.test.ts`（默认 skipped）。
- 仓库级门禁覆盖：apps/packages 结构、文档地图与链接、决策 ID 登记、ctx key 单一来源等。
- **测试资源护栏**：turbo 默认并行跑各包测试；本机高负载时可能 OOM，逐包串行用
  `pnpm exec turbo run test --concurrency=1`。

---

## 11. 故障排查

| 现象 | 先看这里 |
| --- | --- |
| 本机连接失效 | 从桌面重新打开浏览器；5xx/网络错误显示服务故障，保留本地数据 |
| BYOK 调用失败 | 检查供应商配置、Key 文件及上游返回；错误显示真实原因 |
| 模型流卡住不动 | 模型请求无输出默认 180s 会失败收尾；实例治理设置可调整或以 0 关闭，env `KENFUTWORK_AGENT_STREAM_IDLE_TIMEOUT_MS` 兜底；工具和人审等待不计入 |
| 工作目录里没生成文件 | 确认 Code 模式已选「工作目录」；模型把路径写成嵌套子目录时看提示词里的工作目录说明 |
| 插件装不上 | 安装需要已授权本机接入；兼容性门禁不通过会返回报告（缺 engines、生命周期脚本、直连 `node:fs` 等） |
| 外部项目目录缺失 | 重新关联真实路径后继续会话，不自动重放旧任务 |

---

## 12. 安全红线

- 不提交 provider keys、`.env*`、service account 凭据、构建产物、日志（`.gitignore` 已覆盖）。
- 数据目录包含**明文 BYOK Key**；授权设置可查看复制，日志脱敏，模型目录不包含 Key。备份应按私有凭据保管。
- 迁移只前向修复：已执行/共享的迁移不可改、不可重命名；Schema 校验与空库重放是发布前门禁。
- 插件是**本机执行第三方代码**：安装需授权接入并通过安装检查、能力面封闭（四面）且拿不到内核服务。

---

## 13. 鸣谢

KenFutWork 站在开源社区的肩膀上，特别感谢：

<p align="center">
  &nbsp;
  <a href="https://github.com/zai-org/ZCode"><img src="https://github.com/zai-org.png" width="52" alt="ZCode" title="ZCode"></a>&nbsp;&nbsp;&nbsp;
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://github.com/deepseek-ai.png" width="52" alt="DeepSeek Harness" title="DeepSeek Harness"></a>&nbsp;&nbsp;&nbsp;
  <a href="https://github.com/langchain-ai/deepagents"><img src="https://github.com/langchain-ai.png" width="52" alt="DeepAgents" title="DeepAgents"></a>&nbsp;&nbsp;&nbsp;
  <a href="https://github.com/openai/codex"><img src="https://github.com/openai.png" width="52" alt="Codex" title="Codex"></a>
  &nbsp;
</p>

**[ZCode](https://github.com/zai-org/ZCode)（Apache-2.0）** —— Code 模式的对话工作台、设置与插件市场界面借鉴 ZCode 3.14.3（提交 `29628c9a`）开源源码，并**吸收归一为 KenFutWork 自有前端**；KenFutWork 是独立产品，按 Apache-2.0 保留上游版权与许可归属。吸收范围与许可义务见 [`legal/THIRD-PARTY-NOTICES.md`](legal/THIRD-PARTY-NOTICES.md)。感谢 ZCode 提供了如此完整且高质量的 Code UI。

**[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH，MIT）** —— 服务端「**一切皆插件、没有特权核心**」插件内核架构的**理念来源**。本项目只借鉴其机制思想、结合自身实际重写实现，未复制其代码。感谢 DSH 给了本项目服务端演进的北极星。

### 真正用到的开源依赖

下表全部是 `package.json` 里的真实依赖（许可对照包内声明逐个核实过，非凭记忆）：

| 项目 | 许可 | 用在哪 |
| --- | --- | --- |
| [Next.js](https://github.com/vercel/next.js) / [React](https://github.com/facebook/react) | MIT | 前端框架（App Router + React 19） |
| [Fastify](https://github.com/fastify/fastify) | MIT | 后端 HTTP 框架 |
| [Excalidraw](https://github.com/excalidraw/excalidraw) | MIT | Design 模式无限画布 |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | MIT | 样式系统 |
| [Radix UI](https://github.com/radix-ui/primitives) | MIT | 无头组件原语 |
| [lucide-react](https://github.com/lucide-icons/lucide) | ISC | 图标库（随 ZCode UI 引入） |
| [zod](https://github.com/colinhacks/zod) | MIT | 跨端契约（`packages/shared`） |

工具链：[pnpm](https://github.com/pnpm/pnpm) · [Turborepo](https://github.com/vercel/turborepo) · [Biome](https://github.com/biomejs/biome) · [Vitest](https://github.com/vitest-dev/vitest)；队列用 Postgres 的 PGMQ 扩展，桌面形态内嵌 [embedded-postgres](https://github.com/leinelissen/aeonik-embedded-postgres)（MIT）。

### 项目前身 Loomic（MIT）

本项目早期以 **Loomic** 名义开发，部分基础代码源自 Loomic。Loomic 以 MIT 许可发布，Copyright (c) 2026 Xinmin Zeng；完整许可见 [`licenses/loomic-MIT.txt`](licenses/loomic-MIT.txt)。社区版与商业版均保留该版权与许可声明。

### 仅方向参考（`references/` 子模块，未复制代码与素材）

以下项目**只作方向参考，未复制任何代码、schema、字段名与素材**：

| 项目 | 参考了什么 |
| --- | --- |
| [Codex](https://github.com/openai/codex)（Apache-2.0） | 重点参考：coding agent 的执行模式、工具面与提示设计 |
| [Cherry Studio](https://github.com/CherryHQ/cherry-studio) | 模型 Provider 管理与桌面形态 |
| [Jaaz](https://github.com/11cafe/jaaz) | 画布式设计 agent 的产品形态 |
| [kimi-code](https://github.com/MoonshotAI/kimi-code) | 治理可调数值（重试档位）的先例 |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) / [MCP servers](https://github.com/modelcontextprotocol/servers) | MCP 协议与 server 实现 |
| [Octop](https://github.com/TencentCloud/Octop) | 多用户多 Agent 平台机制 |
| [nomifun-tauri](https://github.com/nomifun/nomifun-tauri) | Tauri 桌面形态 |
| [Jellyfish](https://github.com/Forget-C/Jellyfish)、[system-prompts-and-models-of-ai-tools](https://github.com/x1xhlol/system-prompts-and-models-of-ai-tools)、[seedance-2.0](https://github.com/Emily2040/seedance-2.0) | 生成 provider、系统提示词合集、视频生成技能 |

根级 `flow/`（[futureFlow](https://github.com/future73807/futureFlow)，本仓协作者项目）是**待合并子系统**而非纯参考：按 [`docs/插件/flow插件集成规划.md`](docs/插件/flow插件集成规划.md) 分阶段并入，并入后即成为真正的第三方代码，届时报许可与 attribution。

### ZCode UI 的素材归属（2026-10 逐文件核对）

Code UI 移植携带的素材按来源分四层，归属与义务如下：

- **ZCode 第一方代码与素材**：Apache-2.0，版权人 Z.AI Co., Ltd。与本项目 GPL-3.0 兼容；ZCode UI 目录（`apps/web/src/components/workbench/zcode/`）内原样保留上游 `LICENSE` / `NOTICE.md` / `THIRD-PARTY-NOTICES.md`（与上游逐字节一致），根 [NOTICE.md](NOTICE.md) 声明来源与范围。
- **随上游一起移植的第三方组件**：shadcn（MIT）、ai-elements（Apache-2.0，Vercel）、Material Icon Theme 文件类型图标集（MIT，1146 个 SVG）、lucide-react（ISC）。这些组件的许可义务（版权与许可声明）由移植目录内嵌的 `THIRD-PARTY-NOTICES.md` 承接，随分发光一并分发。
- **第三方品牌 logo**（`provider-icons/`、`channel-icons/` 等处的 OpenAI、Anthropic、Discord、微信等图标）：**无开源许可**，版权归各品牌权利人。仅以指示性方式使用——logo 紧邻其对应的供应商/渠道名称，用于标识功能入口，不暗示背书；未被代码引用的品牌图标（支付类等 28 个文件）已从仓库移除。
- **商标声明**：Apache-2.0 第 3 条不授予商标权。ZCode、Z.ai、GLM 及各供应商、渠道的名称与 logo 商标归其各自权利人；本项目与上述各方无隶属或背书关系。

以上各项目版权归其各自权利人所有，按其原生许可授权使用；本仓库的 GPL-3.0 不改变上游组件的许可与版权归属。**逐项归属、义务履行位置与待核清单以 [`legal/THIRD-PARTY-NOTICES.md`](legal/THIRD-PARTY-NOTICES.md) 为准**，本段是摘要。

## Contributing

社区版以 GPL-3.0 发布。提交代码、文档、测试或素材前，请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 并签署 [CLA.md](legal/CLA.md)。

- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- 安全漏洞：[SECURITY.md](SECURITY.md)（走私报，不要公开 issue）
- 商业版与商业许可：[COMMERCIAL-LICENSING.md](legal/COMMERCIAL-LICENSING.md)

---

## License

**社区版**：GPL-3.0-only（见 [LICENSE](LICENSE)）。**商业版**：按 [商业许可](legal/COMMERCIAL-LICENSING.md) 单独授权；商业许可不影响社区版的 GPL 权利。版权归属见 [COPYRIGHT.md](legal/COPYRIGHT.md)。

所引用开源组件的归属与许可见 [§13 鸣谢](#13-鸣谢)，逐项义务与履行位置见 [第三方声明与素材归属](legal/THIRD-PARTY-NOTICES.md)。

授权边界与使用声明见 [最终用户许可协议](legal/EULA.md)（本文件不改动 GPL-3.0 授予你的权利，只处理它未覆盖的事项）；数据实际存在哪里、发给谁，见 [隐私政策](legal/PRIVACY.md)。

### 用户协议与法律文件（`legal/`）

涉及用户权利、数据与授权的文档集中在根目录 `legal/`：

| 文件 | 说明 |
| --- | --- |
| [`legal/EULA.md`](legal/EULA.md) | 最终用户许可协议：授权边界、商标与免责 |
| [`legal/PRIVACY.md`](legal/PRIVACY.md) | 隐私政策：数据存放位置、外发范围与已知缺口 |
| [`legal/CLA.md`](legal/CLA.md) | 贡献者许可协议：提交 PR 前签署 |
| [`legal/COPYRIGHT.md`](legal/COPYRIGHT.md) | 版权归属 |
| [`legal/THIRD-PARTY-NOTICES.md`](legal/THIRD-PARTY-NOTICES.md) | 第三方组件、素材与商标归属 |
| [`legal/GOVERNANCE.md`](legal/GOVERNANCE.md) | 治理与收益原则 |
| [`legal/COMMERCIAL-LICENSING.md`](legal/COMMERCIAL-LICENSING.md) | 商业版与商业许可 |

`LICENSE`、`NOTICE.md`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md` 保持在根目录，以符合 GitHub 的识别约定。

### 第三方素材（字体等）

`docs/视觉设计/logo/` 下的字体样张与图片素材**不属于本项目代码，不在 GPL-3.0 的授权范围内**，版权归各自权利人所有：

- 其中三支字体是**需商业授权**的第三方字体，另有多支来自 Google Fonts 的开源字体（逐项清单与字体内许可字段原文见 [docs/视觉设计/logo/字体/字体说明.md](docs/视觉设计/logo/字体/字体说明.md)）。随本仓库分发**不构成授权**，使用前请自行取得相应许可。
- 仓库不代为授权、不担保这些素材的授权状态与可用性，也不对使用或再分发产生的任何后果负责。

### 本项目自有的名称与标识

**KenFutWork 名称、KF 标识、应用图标与界面美术等非代码资产，归其权利人（本项目维护者／标识创作者）所有，同样不在 GPL-3.0 的授权范围内**——GPL 授的是著作权，不含商标与品牌授权。向本仓库贡献代码或素材不因此取得标识权利，后续加入的协作者亦然。再分发修改版请使用可区分的项目名并自绘或替换标识；生成方式与版本沿革登记见 [THIRD-PARTY-NOTICES.md §E2](legal/THIRD-PARTY-NOTICES.md)，完整规则见 [最终用户许可协议 §6](legal/EULA.md)。
