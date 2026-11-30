# NOTICE

本仓库包含源自 **ZCode**（`references/zcode/`，Apache License 2.0）的移植代码。

- 移植位置：`apps/web/src/components/workbench/zcode/`（仓库内别名 `@zui/*`）
- 范围：Code 模式对话流 UI——markdown 渲染栈（`components/ai-elements/`，含
  streamdown 管线、代码块、表格/列表/引用/图片组件）、工具调用块体系
  （`ToolCallBlocks/`，含 read/edit/execute/search/todo/agent 等 renderer）、
  思考折叠组件、配套 lib（shiki 高亮、文件展示、diff 预览等）与视觉原语
  （`components/ui/`）
- 每个移植文件头部带「zcode 照搬」来源注释与适配注记；适配点仅限 import
  路径映射与宿主能力 stub（详见仓库 `docs/zcode/3.14.3.md#code-模式-zcode-全量源码移植执行手册`）
- 上游版权与许可证文本：`references/zcode/LICENSE`（Apache-2.0）、
  `references/zcode/NOTICE.md`

## 项目前身 Loomic（MIT）

本项目早期以 **Loomic** 名义开发，部分基础代码源自 Loomic。Loomic 以 MIT 许可发布，Copyright (c) 2026 Xinmin Zeng；完整许可见 [`licenses/loomic-MIT.txt`](licenses/loomic-MIT.txt)。社区版与商业版均保留该版权与许可声明。

## 已移除的 LangChain 补丁（历史）

第一方 Agent Harness 交付已删除 `langchain@1.5.11` 依赖与 `patches/langchain@1.5.11.patch`，本仓库不再通过 pnpm 补丁修改该发行物。`patches/LICENSE-langchain.txt` 仅保留作历史归属；打包链同步清理前仍会把它复制为 `langchain-LICENSE.txt`。来源哈希、原修改与验证见 `docs/方案设计/CI-CD与发版方案.md` §九。

## 法律与归属文档（随包分发）

- [`LICENSE`](LICENSE)：GPL-3.0 全文。
- [`legal/EULA.md`](legal/EULA.md)：许可与使用声明（GPL-3.0 相容，不附加进一步限制）、商标声明、免责与责任限制。
- [`legal/PRIVACY.md`](legal/PRIVACY.md)：按当前代码实现如实披露的数据行为与已知缺口。
- [`legal/THIRD-PARTY-NOTICES.md`](legal/THIRD-PARTY-NOTICES.md)：第三方组件、素材与品牌标识的逐项归属与义务履行位置；本文件的 ZCode 条目是其索引，新增移植资产须同 PR 登记。该文件的 DeepAgents/LangChain 运行时条目与 LangChain 补丁条目尚未同步本次依赖移除，按法务文件规则待两位共同所有者确认后更新。
- [`legal/COPYRIGHT.md`](legal/COPYRIGHT.md)：项目版权归属、Loomic MIT、ZCode Apache-2.0、futureFlow MIT 与贡献者版权说明。
- [`licenses/loomic-MIT.txt`](licenses/loomic-MIT.txt)：Loomic MIT 许可全文。

分发产物内的同址副本由打包链装配到 `release/legal/`，再经 `tauri.*.conf.json` 的 resources 映射进安装包（`app/legal/`）。

## 贡献、治理与商业许可（仓库层）

- [`CONTRIBUTING.md`](CONTRIBUTING.md)：贡献入口、CLA 与开发流程。
- [`legal/CLA.md`](legal/CLA.md)：贡献者许可协议。
- [`legal/GOVERNANCE.md`](legal/GOVERNANCE.md)：角色、决策、双仓边界与收益原则。
- [`MAINTAINERS.md`](MAINTAINERS.md)：共同所有者与维护者名单。
- [`legal/COMMERCIAL-LICENSING.md`](legal/COMMERCIAL-LICENSING.md)：商业版与商业许可。
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)：行为准则。
- [`SECURITY.md`](SECURITY.md)：安全漏洞私报。

## flow 子系统（聚合接入，不含衍生代码）

flow 模式（`features/flow/` + `plugins/flow/`）依赖两个外部组件，均**以独立进程 / 容器 + API 通信**接入，属聚合（aggregation）而非衍生作品——**本仓库不复制它们的代码**：

- **Dify**（`langgenius/dify`）：**Apache-2.0 附加条款的 source-available 项目**，不是纯开源许可。接入方式 = 用户按需拉取官方镜像、以 `docker/dify/docker-compose.dify.yml` 的无头 profile 起栈（`DEC-11`），版本保持可升级、不锁版本（`DEC-13`）。
  - 多租户限制条款：本产品为单用户 / 单 workspace 的本机部署，不触发；未来若做多 workspace 的 SaaS，须先取得书面商业授权。
  - logo / 版权条款仅约束其前端：无头部署不跑 `dify-web` / `nginx`，明文不适用。
  - 分发与升级口径见 `docs/插件/flow插件集成规划.md` §7。
- **futureFlow**（`future73807/futureFlow`，MIT）：以 git 子模块挂载于根级 `flow/`（作者即本仓协作者）；其代码按集成方案分阶段并入，子模块内容不在此文件重复声明。
