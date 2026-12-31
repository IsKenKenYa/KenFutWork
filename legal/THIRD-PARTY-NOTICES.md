# KenFutWork 第三方声明与素材归属

版本：2026-11-08 · 本文件是**仓库层**第三方归属的唯一索引（属主登记见 `docs/README.md` 治理规则 1）

本文件回答三个问题：哪些东西不是我们写的、它按什么许可进来、我们在分发时必须替下游做什么。许可义务**履行位置**逐条标注；上游移植目录内那份 `THIRD-PARTY-NOTICES.md` 是 ZCode 的上游产物（与上游逐字节一致），本文件不复制它的正文，只索引它。

## A. 随上游移植进仓库的代码与素材

### A1. ZCode（Apache-2.0）

| 项 | 内容 |
| --- | --- |
| 上游 | [zai-org/ZCode](https://github.com/zai-org/ZCode) 3.14.3，固定提交 `29628c9acdb81b703bbd4080c207a0e7ce5e276e` |
| 版权人 | Z.AI Co., Ltd（待核；上游 LICENSE/NOTICE 无 Copyright 行） |
| 许可 | Apache License 2.0 |
| 落点 | `apps/web/src/components/workbench/zcode/`（仓库内别名 `@zui/*`）、`packages/zcode-*`（`package.json` 声明 `license: "Apache-2.0"`） |
| 义务履行 | 移植目录内保留上游 `LICENSE`、`NOTICE.md`、`THIRD-PARTY-NOTICES.md`（逐字节一致）；根 [`NOTICE.md`](../NOTICE.md) 声明移植范围 |
| 商标 | Apache-2.0 第 3 条不授予商标权；ZCode、Z.ai、GLM 归各自权利人，见 [`EULA.md`](EULA.md) §6 |

### A2. ai-elements（Apache-2.0，Vercel）与 ZCode 第一方包装

落点 `apps/web/src/components/workbench/zcode/components/ai-elements/`，共 46 个文件，分两类，**不要混为一谈**：

- **35 个源自 [vercel/ai-elements](https://github.com/vercel/ai-elements)**（`packages/elements/src/*`）：文件头带 `Derived from vercel/ai-elements … Copyright 2023 Vercel, Inc. Licensed under Apache-2.0. Modified by ZCode` 声明。头注释里「See THIRD-PARTY-NOTICES.md in the repository root」指的是 **ZCode 上游仓库的根**，即移植目录内那份；本文件的 A1 行是仓库层索引。
- **11 个是 ZCode 第一方代码**（`canvas.tsx`、`chat-loading.tsx`、`diagram-preview-dialog.tsx`、`image-preview-dialog.tsx`、`image-thumbnail-gallery.tsx`、`markdown-blockquote.tsx`、`markdown-image.tsx`、`markdown-list.tsx`、`markdown-table.tsx`、`mermaid-block.tsx`、`streamdown-controls.ts`）：上游无 Vercel 声明，故无文件头。**它们的许可与版权按 A1 的 ZCode Apache-2.0 处理**，通过上游 `LICENSE`/`NOTICE.md` 目录级文本履行义务。
- **为什么不给这 11 个补文件头**：移植文件与上游逐字节一致便于对照，改一个字节就产生无意义的差异。Apache-2.0 第 4 条要求保留的是上游版权声明与许可/NOTICE 文本，上游这些文件本就没有头注释，目录级文本已满足义务。

### A3. Material Icon Theme 文件类型图标集（MIT）

| 项 | 内容 |
| --- | --- |
| 上游 | [material-extensions/vscode-material-icon-theme](https://github.com/material-extensions/vscode-material-icon-theme)，固定提交 `cb1dfb6` |
| 版权人 | Material Extensions |
| 许可 | MIT |
| 落点 | `apps/web/src/components/workbench/zcode/public/material-icons/`（**1146 个 SVG**，签入版本控制的唯一真值；`apps/web/public/code-ui/material-icons` 等三处是构建期副本，由 `scripts/stage-code-ui.mjs` 生成且不入库） |
| 义务履行 | 上游移植目录的 `THIRD-PARTY-NOTICES.md` 含完整 MIT 文本；本轮另在图标目录就近放置 `LICENSE`（MIT 原文），使副本与被分发产物带得上声明。注意：目录里的 `license.svg`、`unlicense.svg` 是**文件类型图标**，不是许可文本 |

### A4. shadcn 组件模板（MIT）

| 项 | 内容 |
| --- | --- |
| 上游 | [shadcn/ui](https://ui.shadcn.com) 注册表模板，风格 `base-nova`（配置见 `apps/web/components.json`） |
| 许可 | MIT |
| 落点 | `apps/web/src/components/ui/`（9 个文件：`avatar`/`button`/`dialog`/`dropdown-menu`/`input`/`label`/`select`/`separator`/`skeleton`），以及 ZCode 移植树内的 `components/ui/`（45 个文件，归属随 A1） |
| 义务履行 | 这 9 个文件是我们自己按注册表约定编写的封装（**不在** ZCode 移植目录内），本轮为每个文件补一行来源注释头；运行时依赖的许可由 B 段 Base UI 条目承接 |
| 说明 | shadcn 模板本身是可直接复制的 MIT 代码片段，改写与封装不改变其 attribution 要求 |

### A5. 图标库 lucide-react（ISC 和 MIT）

[lucide-react 1.47.0](https://github.com/lucide-icons/lucide) 由 Web、网站和画布通过 npm 使用。离线原型保留页面中渲染出的 SVG。Lucide Icons and Contributors 的图标使用 ISC，源自 Cole Bemis 的 Feather 图标使用 MIT。版权、对应图标清单与许可全文见 [Lucide 与 Feather 声明](../docs/视觉设计/原型/许可/Lucide-ISC-Feather-MIT.txt)。两种许可均可用于商业版，分发时保留声明。

### A6. Loomic（MIT，项目前身）

| 项 | 内容 |
| --- | --- |
| 上游 | 项目前身 Loomic（品牌改名前的项目），MIT，Copyright (c) 2026 Xinmin Zeng |
| 许可 | MIT；全文见 [`licenses/loomic-MIT.txt`](../licenses/loomic-MIT.txt) |
| 落点 | 本仓库早期代码与基础能力；`references/loomic/` 为上游参考副本 |
| 义务履行 | 社区版与商业版均保留 Copyright 与 MIT 全文；[`COPYRIGHT.md`](COPYRIGHT.md) 与安装包 `release/legal/loomic-MIT.txt` 承担随包声明；商业版使用前取得 Xinmin Zeng 的书面来源确认（见 `DEC-24`） |

### A7. Jev 判决技能（MIT，经 ZCode 官方插件移植）

| 项 | 内容 |
| --- | --- |
| 上游 | ZCode 官方插件市场（`cdn-zcode.z.ai/zcode/official-plugin/marketplace.json`）的 `jev-decisions` 0.1.0，作者 [kittimzhe](https://github.com/kittimzhe)；本机缓存 `~/.zcode/cli/plugins/cache/zcode-plugins-official/jev-decisions/0.1.0`。该插件的技能又改编自 [@jkudish/jev-mcp](https://github.com/jkudish/jev-mcp) 包内官方技能（MIT，Copyright (c) 2026 Joey Kudish） |
| 许可 | MIT：jev-mcp 上游有 LICENSE 原文；ZCode 插件缓存**无独立 LICENSE 文件**，MIT 为其 README 明确声明（待核：向 kittimzhe 索取许可文本归档） |
| 落点 | `plugins/jev/skills/jev-judgment/SKILL.md`（移植时仅改宿主接线：Setup 指向本项目 MCP 精选目录而非 ZCode 插件设置；工具表与策略正文保持上游原样） |
| 义务履行 | 技能同目录 `LICENSE.txt` 带 MIT 全文与 Joey Kudish 版权行；SKILL.md 的 Attribution 段保留完整改编链；插件包其余文件（index.js / 清单 / 图标）为本项目自有，按 GPL-3.0 |
| 运行时依赖 | MCP 精选目录 `jev` 条目钉 `@jkudish/jev-mcp@0.10.0`（npm 运行时下载，不签入仓库），与 ZCode 插件同版本；TypeSafe Jev API 为商业服务，凭据由用户自持（BYOK） |

### A7. SAG Wiki / SAG2 CLI（MIT，运行时调用，不复制代码）

| 项 | 内容 |
| --- | --- |
| 上游 | [Zleap-AI/SAG-Wiki](https://github.com/Zleap-AI/SAG-Wiki)：本地文件知识库（SQLite FTS5 索引 + SAG2 检索链）；钉版本 npm 包 [`@zleap-ai/sag@0.1.8`](https://www.npmjs.com/package/@zleap-ai/sag)（tarball SHA-1 `22d9c5ae11d34f17042cce70971a3cda6c0ed454`） |
| 许可 | MIT（上游 README 声明；仓库带 LICENSE）。本仓**只经 `sag ... --json` 的 CLI 契约调用**，不复制、不移植其源码/协议/schema |
| 落点 | `apps/server/src/features/knowledge/`（CLI Provider 与契约探针）；`plugins/knowledge/`（安装开关与侧栏面板） |
| 义务履行 | 本仓不随产物分发上游二进制：优先复用用户本机已装的 `sag`；未来按需下载时在下载器内保留版本与校验和，并在本表更新分发说明 |
| 说明 | 语义检索依赖上游 Jev 服务（TypeSafe，商业服务）；凭据由用户自持（BYOK），不得把本仓凭据写回上游配置以外的位置 |

### A8. 插件市场「游戏与 3D」图标（simple-icons CC0-1.0 + 厂商官网标志）

六个插件在 `plugins/<id>/assets/icon.svg` 的图标都是单色（`currentColor`，随主题反白）。按来源文件的许可状态分三类：

| 项 | 内容 |
| --- | --- |
| 品牌标志，文件许可明确（4 个） | Blender、Godot、Unity、Unreal Engine 取 [simple-icons](https://github.com/simple-icons/simple-icons) 16.38.1 的 `blender` / `godotengine` / `unity` / `unrealengine` 条目，许可 **CC0-1.0**（公有领域奉献，无署名义务；本表仍登记以示来源）。落点 `plugins/blender\|godot\|unity\|unreal-engine/assets/icon.svg`。修改：去掉 `<svg>` 外层多余属性、补 `fill="currentColor"`；图形轮廓未改动 |
| 官方矢量图原样取用（1 个） | `plugins/tripo-3d/assets/icon.svg` 的两段路径逐字符取自 Tripo 官方矢量图 [`developers.tripo3d.com/favicon.svg`](https://developers.tripo3d.com/favicon.svg)（顶部横条、V 形）：去掉黑色圆角底板，两段统一 `fill="currentColor"`，viewBox 按图形外接框居中留白。**许可待核**：该文件未附任何许可声明 |
| 官方位图描摹（1 个） | `plugins/hyper3d-rodin/assets/icon.svg`：Hyper3D 官网只有位图（最大 64×64 透明底，[`www.hyper3d.com/_astro/logo.*.png`](https://www.hyper3d.com/_astro/logo.BuaY5JSh.png)），按其轮廓描摹成矢量（脚本 `.scratch/trace-logo.py`；与官方位图的重合度 IoU 0.89）；花瓣与月牙按标志自身的三重旋转对称各描一份，其余两份用 `<use>` 旋转得到。**许可待核**：来源文件未附许可声明 |
| 为什么不直接放位图 | 插件包的资源白名单只收文本类扩展名（`.svg` 在内，`.png/.webp/.ico` 不在），见 `apps/server/src/features/plugins/bundle-source.ts`；位图也无法随主题变色 |
| **商标声明** | Blender 是 Blender Foundation 的商标；Godot 是 Godot Foundation 的商标；Unity 是 Unity Technologies 的商标；Unreal Engine 是 Epic Games 的商标。Tripo 与 Hyper3D（Rodin）的商标权利人**待核**（未查证到官方权利人名称，不臆断）。六个图标仅用于**标识对应的第三方软件**（指示性使用，与 EULA §6.1 同一口径），不表示上述权利人对本项目的赞助、认可或关联；文件许可不授予商标权 |
| 商业版可用性 | simple-icons 四枚：文件许可 CC0-1.0 允许商用与再分发，遵守上表商标口径即可。**Tripo 与 Hyper3D 两枚暂不可用于商业版**：来源文件没有许可声明，按「未满足许可证义务的无许可资产不得进商业版」处理，取得权利人许可或书面确认后再放开 |

### A9. dsh-context 与 DeepSeek Harness 界面组件

| 项 | 内容 |
| --- | --- |
| 上游 | [dsh-context](https://github.com/bowenliang123/dsh-context)，0.84.1，提交 `c1c129a56bd317cd9a0516fe5223d99505a83c3e` |
| 许可与版权 | Apache-2.0，Copyright 2025 bowenliang123；完整 LICENSE 保留于 `packages/context-insights-ui/vendor/dsh-context/LICENSE` |
| 使用位置 | `packages/context-insights-ui/vendor/dsh-context/`：原 ContextBrowser、TrendChart、RequestDetail、组成图与相应数据处理、样式和语言资源；宿主连接到本机真实请求记录 |
| 修改记录 | 包内 `来源清单.json` 固定上游提交、源文件哈希、当前哈希与修改说明；DSH 专用注册类型由本机宿主适配，React 19 ref 类型包含 null |
| DeepSeek 依赖 | [`@deepseek-ai/dsh-client-ui-primitives@0.2.2-rc.3`](https://www.npmjs.com/package/@deepseek-ai/dsh-client-ui-primitives)，MIT，Copyright (c) 2026 DeepSeek；复用真实 Markdown、JSON、图标、剪贴板组件；图标安装适配来自 DeepSeek Harness `ui-theme/icon-sprite.ts`，MIT 全文在 `packages/context-insights-ui/vendor/deepseek-harness/LICENSE` |
| 分发义务 | 随包保留上述许可、来源和修改说明；商业版允许使用但须保留声明；商标不在代码许可授权范围内 |

### A11. OpenMausBot 本机 CLI 驱动层（Apache-2.0，排除 `enterprise/` 与 `@cursor/sdk`）

| 项 | 内容 |
| --- | --- |
| 上游 | [milind-soni/OpenMausBot](https://github.com/milind-soni/OpenMausBot)，固定提交 `f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf` |
| 版权人 | Copyright 2026 Supamaus Software Private Limited and OpenMausBot contributors；部分 Antigravity ACP 行为改编自 T3 Code（Copyright 2026 T3 Tools Inc.，MIT） |
| 许可 | Apache License 2.0（严格排除 `enterprise/` 商业专有目录与使用 `@cursor/sdk` 专有依赖的 `server/drivers/grok-build/`） |
| 使用位置 | `apps/server/src/agent/harness/acp-client.ts`、`apps/server/src/agent/harness/drivers/acp-specs.ts`、`apps/server/src/agent/harness/drivers/claude-code.ts`、`apps/server/src/agent/harness/drivers/codex.ts`、`apps/server/src/agent/harness/drivers/muse-code.ts`、`apps/server/src/agent/harness/cli-detection.ts`；品牌矢量图标来自 `src/components/ProviderIcons.tsx` 与 `src/components/HermesMark.tsx`，分别汇总于 `apps/web/src/components/workbench/zcode/lib/agentBrandSvgs.ts` 与 `plugins/local-agents/assets/brand-icons.js` |
| 义务履行 | 仓库保留上游完整许可与声明文本：`licenses/openmausbot-LICENSE.txt`、`licenses/openmausbot-NOTICE.txt`；每个经修改或重写的驱动与图标文件头部均注明源自 OpenMausBot Apache-2.0 且已修改；不使用 OpenMausBot / MausBot 名称与吉祥物商标 |
| 商标 | OpenMausBot / MausBot 及各 CLI 品牌名归各自权利人，Apache-2.0 第 6 条不授予商标权 |

### A12. Lobe Icons 智能体品牌矢量图标（MIT）

| 项 | 内容 |
| --- | --- |
| 上游 | [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons)（`@lobehub/icons-static-svg`）：`antigravity-color.svg`、`cline.svg`、`minimax-color.svg`、`qoder.svg`、`gemini-color.svg` |
| 许可与版权 | MIT，Copyright (c) 2024 LobeHub |
| 使用位置 | `apps/web/src/components/workbench/zcode/lib/agentBrandSvgs.ts`、`plugins/local-agents/assets/brand-icons.js`（仅作对应智能体名称旁的指示性标识，修改为内联独立 SVG 字符串并加前缀区分渐变 id） |
| 商标 | Cline、MiniMax、Qoder、Google Gemini 等商标归各自权利人，MIT 许可仅覆盖图标文件本身，不授予商标权 |

### A13. Liquid Glass 光学折射组件（MIT）

| 项 | 内容 |
| --- | --- |
| 上游 | [bilalgursen/liquid-glass 4.0.7](https://github.com/bilalgursen/liquid-glass/tree/64e81488d06060c6e5d3a4625a25d8fcf31afc0b) 的[官方注册表](https://liquidglass.onemorethink.dev/r/liquid-glass.json)。光学着色器与实现另融合 [unzoid/liquid-glass](https://github.com/unzoid/liquid-glass)、[0kzh/glisse](https://github.com/0kzh/glisse) 与 ktiays UiUi/IPR/Respring 的 MIT 公开实现。 |
| 版权人 | Copyright (c) 2026 Bilal Abdullah Gürşen。玻璃表面与标签栏动效的 MIT 声明同时保留在 `glass-surface.tsx` 和 `glass-tab-bar-motion.ts` 中。Copyright (c) 2026 Glass HQ · Copyright (c) 2026 unzoid · Copyright (c) 2026 ktiays (UiUi) · Copyright (c) 2025-2026 ktiays (IPR) · Copyright (c) 2024-Present ktiays (Respring) |
| 页面切换 | 上游 Sweep 引用 [Distortion Waves 0.1.0](https://github.com/Jakubantalik/Libraries.dev/tree/2ac798e/packages/distortion-waves)（Copyright (c) 2026 Jakub Antalik）和 [Glimm](https://glimm.dev)（Copyright (c) 2026 Noman Ijaz - iamnoman.com）。两者均为 MIT，保留归属和许可后可用于商业版。`glass-wave-model.ts`、`glass-wave-renderer.ts` 保留 Distortion Waves 原声明。`glass-action-button.tsx`、`glass-gather.ts`、`glass-sweep.ts` 保留 Glimm 来源。 |
| 许可 | MIT；全文保存于 [`licenses/liquid-glass-MIT.txt`](../licenses/liquid-glass-MIT.txt) |
| 代码位置 | `packages/ui/src/liquid-glass/` 下的组件、`engine.ts`、`dom-snapshot.ts`、`glass-surface.tsx`、`glass-adapt.ts`、`glass-layer.tsx` 和 `controls/glass/`。组件样式在 `packages/ui/src/styles/themes.css`。 |
| 修改记录 | KenFutWork 的按需入口 `index.tsx` 连接工作台控件。按钮、按钮组、选项卡和选择器适配现有尺寸、标签及键盘操作，弹层支持 Radix 的打开状态。卡片使用工作台背景，徽标适配静态读数，输入框接入原有清空动作和表单反馈。多级菜单适配单选和键盘导航，导出菜单支持异步保存，对话分支使用受控浮层，浮层完成首次绘制后才播放收回动画。Switch、Checkbox 和 RangeSlider 在 `controls/toggles.tsx` 与 `controls/lenses.tsx` 使用 UI SDK，适配现有表单、尺寸、拖动和读屏标签。Dialog 和 Slide to Confirm 接入画布删除操作，复用主题动效与背景采样。Action Button 接入主题文件导出，Select 在展开时预热 Sweep。Sweep 的切换特效复用临时背景画布，按视口尺寸采样，切换完成后移除该画布。渲染模块调整了着色器异步编译、首帧调度、背景采样、纹理复用、指针与滚动重绘、动效设置以及画布尺寸与资源释放。 |
| 义务履行 | 仓库保留完整 MIT 文本 `licenses/liquid-glass-MIT.txt`，由 `scripts/package-legal.mjs` 打包进 `legal/upstream/liquid-glass-MIT.txt`。 |

### A10. Claude Code 官方市场清单测试夹具（Anthropic 公开数据）

| 项 | 内容 |
| --- | --- |
| 文件 | `apps/server/src/features/mcp/fixtures/claude-marketplace-2026-11-27.json`：`anthropics/claude-plugins-official` 仓库 `.claude-plugin/marketplace.json` 在 2026-11-27 的快照（317 个插件条目） |
| 用途 | 服务端市场解析与换算的回归测试数据；**仅在测试中读取**，不进运行时产物、不随分发 |
| 许可状态 | **待核**：该仓库的 LICENSE 未在本次核对中确认（`marketplace.json` 自身是插件目录数据，不含代码）。只作测试数据使用，未经核实前不用于商业版分发；若上游许可不允许再分发，改为测试时按需拉取 |
| 数据内容 | 第三方厂商的插件名、描述、作者与仓库地址（这些是各厂商的商标与文案，仅作互操作目录展示） |

### A14. 工作台离线原型

[`docs/视觉设计/原型/`](../docs/视觉设计/原型/index.html) 保存 KenFutWork `7f2df021e` 的界面。页面经过节选、去除本机资料和业务代码、调整资源路径及增加离线导航。目录内的 [许可文本](../docs/视觉设计/原型/许可/) 随原型一起分发。以下开源素材可按各自许可用于商业版，需保留相应版权与许可声明。字体见 E1，图标另见 A5 和 D，原型中的品牌标志与第三方市场资料仅供识别，许可不授予商标权。

| 来源及版权人 | 原型中的内容 | 许可文本 |
| --- | --- | --- |
| [ZCode](https://github.com/zai-org/ZCode) 与贡献者，版本见 A1 | 经过本项目修改的工作台布局和控件 | `ZCode-Apache-2.0.txt`、`ZCode-NOTICE.txt` |
| [Material Extensions](https://github.com/material-extensions/vscode-material-icon-theme)，版本见 A3 | 文件夹、JSON 与 Markdown 图标 | `MaterialIconTheme-MIT.txt` |
| [Tailwind Labs, Inc.](https://github.com/tailwindlabs/tailwindcss) 4.3.3 | 页面样式 | `TailwindCSS-MIT.txt` |
| [React Flow](https://github.com/xyflow/xyflow) 12.12.0，webkid GmbH | 设计画布节点、连线与样式 | `ReactFlow-MIT.txt` |
| [dsh-context](https://github.com/bowenliang123/dsh-context)，bowenliang123 与 DeepSeek，版本见 A9 | 上下文分析界面、图标和组件样式 | `dsh-context-Apache-2.0.txt`、`DeepSeek-MIT.txt` |
| [xterm.js](https://github.com/xtermjs/xterm.js) 6.0.0，xterm.js authors、SourceLair、Christopher Jeffrey | 终端样式 | `xterm-MIT.txt` |
| `flow/` 子模块 `794d274`，future73807 | 工作流界面 | `Flow-MIT.txt` |
| [Semi Design](https://github.com/DouyinFE/semi-design) 2.102.0，DouyinFE 和 [FlowGram](https://github.com/bytedance/flowgram.ai) 1.0.12，Bytedance Ltd. 及关联公司 | 工作流界面、图标及节点编辑器样式 | `Semi-MIT.txt`、`FlowGram-MIT.txt` |

## B. 运行时与构建期开源依赖

以下按 `package.json` 与 `pnpm-lock.yaml` 的真实依赖核对，未凭记忆填写。完整传递依赖清单以 lockfile 为准（数百个包，逐包许可文本见「分发义务」§G2 的待办）。

| 项目 | 许可 | 用在哪 |
| --- | --- | --- |
| [Anthropic sandbox-runtime](https://github.com/anthropics/sandbox-runtime) `0.0.78` | Apache-2.0 | Task OS 沙箱；本仓 `patches/@anthropic-ai__sandbox-runtime@0.0.78.patch` 仅补 macOS ARM 的 `hw.optional.neon` 读取，修改者为 KenFutWork 贡献者。上游作者 Anthropic PBC；完整许可保留于 `patches/LICENSE-sandbox-runtime.txt`，桌面分发复制到 `legal/sandbox-runtime-LICENSE.txt` |
| [Next.js](https://github.com/vercel/next.js) / [React](https://github.com/facebook/react) | MIT | 前端框架（App Router + React 19） |
| [Radix UI](https://github.com/radix-ui/primitives) | MIT | 无头组件原语 |
| [@ui-sdk/core](https://github.com/vercel-labs/ui) / `@ui-sdk/react` `0.1.0-beta.13` | Apache-2.0 | Vercel Labs 及上游贡献者。液态玻璃组件通过 npm 依赖使用其交互、焦点和键盘支持。许可文本 `licenses/ui-sdk-Apache-2.0.txt` 随安装包分发至 `legal/upstream/ui-sdk-Apache-2.0.txt`。 |
| [lucide-react](https://github.com/lucide-icons/lucide) | ISC、MIT | 图标（A5） |
| class-variance-authority | MIT | 组件变体样式 |
| [Fastify](https://github.com/fastify/fastify) | MIT | 后端 HTTP 框架 |
| [Excalidraw](https://github.com/excalidraw/excalidraw) | MIT | Design 模式无限画布 |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | MIT | 样式系统 |
| [zod](https://github.com/colinhacks/zod) | MIT | 跨端契约（`packages/shared`） |
| [xyflow/react](https://github.com/xyflow/xyflow) | MIT | 流程图/画布节点渲染；由 `packages/kenfut-canvas`（`@xyflow/react ^12.10.1`）、`packages/kenfut-canvas-previs3d`（`peerDependencies` `@xyflow/react ^12.10.1`）与移植包（`apps/web/src/components/workbench/zcode/package.json`）声明依赖 |
| [@dagrejs/dagre](https://github.com/dagrejs/dagre) `^3.1.5` | MIT | KenFutCanvas 有向无环图自动布局（`packages/kenfut-canvas`） |
| [react-konva](https://github.com/konvajs/react-konva) `^19.3.2` / [konva](https://github.com/konvajs/konva) `^10.14.0` | MIT | KenFutCanvas 局部蒙版涂抹与编号标注画布层（`packages/kenfut-canvas`） |
| [wavesurfer.js](https://github.com/katspaugh/wavesurfer.js) `^8.1.2` | BSD-3-Clause | KenFutCanvas 音频节点波形渲染与区间裁剪（`packages/kenfut-canvas`） |
| [zustand](https://github.com/pmndrs/zustand) `^5.0.15` / [immer](https://github.com/immerjs/immer) `^11.1.18` | MIT | KenFutCanvas 与前端工作台状态管理及不可变历史快照 |
| [three](https://github.com/mrdoob/three.js) `^0.187.0` | MIT | KenFutCanvas 三维白模预演视口与离线帧渲染（`packages/kenfut-canvas-previs3d`） |
| [suncalc](https://github.com/mourner/suncalc) `^2.1.4` | BSD-2-Clause | 三维预演太阳高度角/方位角光照计算（`packages/kenfut-canvas-previs3d`；npm 元数据未声明 `license` 字段，以 `mourner/suncalc` 仓库 `LICENSE` 为准） |
| [embedded-postgres](https://github.com/leinelissen/aeonik-embedded-postgres) | MIT | 桌面形态内嵌 Postgres |
| PostgreSQL 服务端 | PostgreSQL License | 数据库与内嵌实例 |
| [Tauri 官方目录组件](https://github.com/tauri-apps/plugins-workspace/tree/6aa2854f314481a459be1189b02c65a2450789ab/plugins/dialog)：tauri-plugin-dialog 2.7.3、tauri-plugin-fs 2.5.2、tauri-plugin 2.6.3 | Apache-2.0 OR MIT，本次选择 MIT | 原生目录选择及其运行、构建依赖。版权为 2017–Present Tauri Apps Contributors、2019–2022 The Tauri Programme 及 2019–2024 Tauri Programme；许可原文保存于 `licenses/tauri-dialog-MIT.txt`，随包进入 `legal/upstream/tauri-dialog-MIT.txt`。MIT 允许商业使用，分发保留版权和许可全文。 |
| [rfd](https://github.com/PolyMeilex/rfd/tree/a7116955d61dad7e7ebd7a2e870ab38c2abe5223) 0.16.1 | MIT | 原生文件对话框。Copyright (c) 2022 Bartłomiej Maryńczak；许可原文保存于 `licenses/rfd-MIT.txt`，随包进入 `legal/upstream/rfd-MIT.txt`。MIT 允许商业使用，分发保留版权和许可全文。 |
| [sharp](https://github.com/lovell/sharp) / libvips | Apache-2.0 / LGPL-3.0-or-later | 服务端图片处理；商业版需履行 LGPL 或替换（见 §H） |
| [node-unrar-js](https://github.com/YuJianrong/node-unrar.js) 2.0.2 | 包装层 MIT（Copyright (c) 2017 Jianrong Yu）；内置官方 UnRAR 6.1.7 编成的 WASM 适用 UnRAR 许可（允许在任意软件中处理 RAR 压缩包，禁止用于开发 RAR 压缩器或还原压缩算法；上游 npm 包未随附 UnRAR 许可全文，待核补） | 服务端解压上传的 RAR 压缩包，只做解压不实现压缩；社区版与商业版可用，分发时保留 MIT 与 UnRAR 许可声明 |
| PGMQ（Postgres 扩展） | 见上游仓库（待核） | 队列；商业版默认排除，法务复核后使用（见 §H） |
| Node.js 运行时与工具链（pnpm/Turborepo/Biome/Vitest） | MIT / Apache-2.0 等 | 构建与测试；打包进产物的部分见 G2 |
| Temurin JDK 21（`runtime/jdk`） | GPLv2+CE | 桌面内置 Java 运行时；保留 NOTICE 与源码获取方式（见 §H） |
| eruda | MIT | 浏览器调试面板，**运行时从 CDN 拉取**（`PRIVACY.md` §5），不签入仓库 |
| sherpa-onnx / Silero VAD / Kokoro 多语版 / SenseVoiceSmall / espeak-ng 数据 | Apache-2.0 / MIT / Apache-2.0 / FunASR 许可 / GPL-3.0 | 语音链路（权重按需下载）。设置→关于页已列署名，其中 SenseVoiceSmall 的 FunASR 条款**须逐条核对是否允许你的用途** |

## C. 补丁与被修改的发行物

| 项 | 许可 | 说明 |
| --- | --- | --- |
| LangChain 1.5.11 发行入口补丁 | MIT（原代码） | 修复 afterModel 显式模型续跑路由。原许可全文保存在 `patches/LICENSE-langchain.txt`；来源哈希、改动与验证见 `docs/方案设计/CI-CD与发版方案.md` §九 |
| `packages/third-party/codex-patch/` | 见目录内 `LICENSE`、`NOTICE` | 对 OpenAI Codex 发行物的补丁，保留上游版权与许可声明 |
| `packages/third-party/kimi-edit/` | 见目录内 `LICENSE` | 同上，Kimi 相关 |
| `apps/server/src/features/process-sandbox/native/licenses/` | Apache-2.0（Codex）、Microsoft 开源许可（MXC） | `LICENSE-Codex.txt`、`LICENSE-Microsoft-MXC.txt`、`NOTICE-Codex.txt`，进程沙箱原生组件的来源声明 |
| `patches/` 其余 | 各包原生许可 | 每个补丁目录须自带来源与许可说明，缺失即为缺陷 |

## D. 第三方品牌标识与商标

`apps/web/src/components/workbench/zcode/assets/` 下的品牌图标**没有开源许可**，版权归各品牌权利人：

| 目录 | 数量 | 涉及品牌 |
| --- | --- | --- |
| `provider-icons/` | 17 个文件（10 png / 6 svg / 1 json） | OpenAI、Anthropic、DeepSeek、MiniMax、Moonshot Kimi、xAI、Xiaomi MiMo、Z.AI / BigModel、Alibaba Cloud、Start Plan、OpenRouter、OpenCode；`model-provider-logo-sources.json` 记录部分图标的来源 |
| `channel-icons/` | 6 个图标 + `index.ts` | Discord、钉钉、飞书、Telegram、企业微信、微信 |
| `cli-icons/`、`payment-icons/` | 已被移除 | 见下 |

- **使用方式**：仅作指示性使用——logo 紧邻其对应的供应商/渠道名称，用于标识功能入口，不暗示任何隶属、赞助或背书关系。
- **已清理**：未被代码引用的品牌图标共 28 个文件在提交 `93b7d1ca` 中从仓库删除，含 `payment-icons/` 全部 9 个支付类 logo（Visa、Mastercard、American Express、JCB、UnionPay、PayPal×2 及文本标），以及 `logo-anthropic.svg`、`logo-moonshoot.svg`、`logo-openrouter.svg`、`logo-zai-square.svg`、`model-provider-zai.png`、`cli-icons/icon-glm.png` 等；同轮删除的还有旧的 `favicon.ico` 与 11 个 `public/logo/icons/*` 尺寸（那些是我们自己的旧品牌资产，不属第三方）。随支付功能退役，`apps/server/src/features/payments/` 与 `apps/web/src/lib/payments-api.ts` 已一并移除。
- **再分发提示**：这些图标**不在 GPL-3.0 授权范围内**（`EULA.md` §5）。你再分发时应替换为自己绘制的文字标签或取得权利人许可。
- **权利主张**：品牌方如需我们调整或移除某个标识，请提 `https://github.com/IsKenKenYa/KenFutWork/issues`，我们会核实后处理。

## E. 字体与视觉素材

### E1. 第三方字体与素材

| 素材 | 许可 | 状态 |
| --- | --- | --- |
| [Momo Trust Display](https://fonts.google.com/specimen/Momo+Trust+Display)，The Momo Trust Display Project Authors | SIL Open Font License 1.1 | Web 与网站的 `public/fonts/` 带 `LICENSE.txt`，原型字标复用相同的字体子集。可商用，原型随附 `许可/MomoTrustDisplay-OFL.txt` |
| [Geist](https://github.com/vercel/geist-font)，The Geist Project Authors | SIL Open Font License 1.1 | 原型的 `资源/geist-*.woff2` 来自本项目 Web 字体文件，字形未经修改。可商用，原型随附 `许可/Geist-OFL.txt` |
| CaveatBrush、ChakraPetch、GochiHand、K2D、Pacifico、PermanentMarker | SIL OFL 1.1 | 仅作为 `docs/视觉设计/logo/字体/` 的候选样张存在，未打进产物 |
| Inter、Liberation Serif、霞鹜文楷 轻便版（LXGW WenKai Lite）、思源黑体/宋体（Noto Sans/Serif CJK SC）、得意黑（Smiley Sans）、悠哉字体（Yozai）、朱雀仿宋（Zhuque Fangsong）、霞鹜漫黑（LXGW Marker Gothic）、马善政（Ma Shan Zheng）、站酷快乐体（ZCOOL KuaiLe）、JetBrains Mono、抖音美好体（Douyin Sans，字节跳动）、更纱黑体 SC（Sarasa Gothic，Belleve Invis） | SIL OFL 1.1 | 随产物分发于 `apps/server/assets/work-fonts/`（Work 编辑器的内置字体库），同目录带 `OFL-*.txt` 全文（清单见同目录 `README.md`，Work 引擎页列表名后标注出品方或许可类型）；字体文件未改名、未修改字形；来源见各 `OFL-*.txt` 首行版权行。得意黑含 Reserved Font Name（Smiley / 得意黑），按 OFL 保留名称条款原样分发。未打包小米 MiSans、OPPO Sans、阿里巴巴普惠体等「免费商用但许可不可转让」的字体：MiSans 协议允许把字体用作嵌入式字体（并要求在软件中特别注明使用了 MiSans），但授予是**不可转让、可撤销**的版权许可，随 GPL 产物再分发会让下游拿不到小米的授权；用户可在「字体 → 上传」放入自己从官方页下载的 MiSans 供本机实例使用（属用户资产，授权由用户持有） |
| WordCraft 与 DeckCraft 中文自建包内嵌的 Noto Sans CJK SC Regular | SIL OFL 1.1 | 来源：`storytold/craft-fonts` 的 `fonts/noto-sans-cjk-sc/`，上游源为 `notofonts/noto-cjk@f8d1575`；版权人：The Noto Project Authors（Adobe、Google）。`scripts/build-work-editor-zh.mjs` 将字形编进 WASM，并把 `OFL-noto-sans-cjk-sc.txt` 许可全文放进各自产物目录；字体未改名、未修改字形 |
| LightCraft 中文自建包外置的 Noto Sans CJK SC Regular | SIL OFL 1.1 | 来源与版权人同上。上游 `cargo xtask web` 将字体作为 `lightcraft_zh_hans.otf` 随站点分发，并把 `OFL-noto-sans-cjk-sc.txt` 许可全文放进产物目录；字体未修改字形 |
| PDFCraft 中文自建包内嵌的 Noto Sans CJK SC Regular | SIL OFL 1.1 | 来源与版权人同上。`scripts/build-work-editor-zh.mjs` 将字形编进 WASM，并把 `OFL-noto-sans-cjk-sc.txt` 许可全文放进产物目录；字体未改名、未修改字形 |
| ArtierEN-2、No.019-Sounso-Quality-2、YEFONTPaws-Bold-2 | **需商业授权**（分别来自天津卓漫、上首品牌策划、深圳仪品） | 样张留在仓库**不构成授权**；未在产物中使用。逐字段落原文见 `docs/视觉设计/logo/字体/字体说明.md` |
| `skills/canvas-design/canvas-fonts/` | **54 个字体文件，仓库内无任何许可文本** | **待核**：分发前必须逐支确认来源与许可，不能默认沿用 GPL 或 OFL |

字体样张与图片素材不属于本项目代码，**不在 GPL-3.0 的授权范围内**，版权归各自权利人所有；我们不代为授权、不担保其授权状态与可用性。

### E2. 本项目自有的名称、标识与图标

这些是我们自己的资产，列在这里是为了把「代码按 GPL 走、标识不走」这条线画清（使用规则属主见 `EULA.md` §6.2–§6.4）。

| 资产 | 落点 | 来源与生成方式 |
| --- | --- | --- |
| 现行 KF 标识（2026-09-15 换版） | `apps/web/src/components/icons/kenfutwork-logo.tsx`、`docs/视觉设计/logo/新版.png`（源图）、`docs/视觉设计/logo/应用图标-白底圆角.png` | 组件注释记载为 **GPT 生成图定稿**，源图即上表 PNG |
| Web 静态标识 | `apps/web/public/` 的 `logo.png`、`logo-mark.png`、`app-icon.png`、`apple-touch-icon.png`、`favicon.png`、`og-image.png` | 由现行源图派生 |
| 落地页标识与点阵 | `apps/landing/public/assets/logo-mark.png`、`apps/landing/public/favicon.png` | 复用正式 Web 品牌；浏览器通过格点遮罩呈现点阵，不重画 Logo。装饰使用上列 Lucide 图标；动效视觉参考与独立实现说明见 `docs/方案设计/CI-CD与发版方案.md` §十一 |
| 桌面/移动应用图标 | `apps/desktop/src-tauri/icons/`（含 android `mipmap-*`、Windows `SquareNxNLogo.png`、StoreLogo） | 由 `apps/desktop/scripts/icons.mjs` 从**同一份墨迹**批量生成（2026-09-26 口径：墨迹占画布 80%） |
| 旧版字标 KF-2 骨架版 C（留档） | `docs/视觉设计/旧版/品牌Logo说明.md`（权威说明与几何/色值）、`docs/视觉设计/旧版/字体风格对比.html` | 纯手写 SVG；白字形是 **Chakra Petch Italic**（SIL OFL-1.1）字形的 K 轮廓 + 裁短 F 顶横的布尔并集，样张 `docs/视觉设计/logo/字体/ChakraPetch.woff2` |

- **归属**：名称、标识与图标的著作权及商标性权益归本项目维护者／该标识的创作者；**不随 GPL-3.0 分发**，不因代码贡献而共有，后续加入的协作者亦不因此取得标识权利。
- **OFL 一侧**：SIL OFL 不限制字形轮廓在标识中的使用，其「保留字体名」条款约束的是字体文件本身的命名与再分发，与旧版字标的设计无冲突。
- **如实登记不确定性（推测，非事实结论）**：现行标识出自生成式模型，纯 AI 生成内容的可版权性在各法域存在分歧——美国版权局现行立场是不保护缺乏足够人类作者性的 AI 生成输出；中国 2023 年北京互联网法院有承认「含人类智力投入与审美选择的 AI 生成图片可构成美术作品」的个案。我们以创作者与项目主体身份主张权利，但不保证在每个法域都能取得排他性保护；这不影响代码侧 GPL 授予的确定性。若要注册商标或对外授权，建议先做近似检索并保存创作过程证据（提示词、迭代与筛选记录）。
- **待核**：`og-image.png` 等派生图是否混入模型输出携带的其他第三方视觉元素，无法完全验证。

## F. 待合并子系统与外部引擎

| 项 | 许可 | 状态 |
| --- | --- | --- |
| 根 `flow/`（[futureFlow](https://github.com/future73807/futureFlow) 子模块，@ `d6c6af7`） | MIT | 上游 `cc10b0b` 已补标准许可文本，现有宿主能力分支合并保留在 `flow/LICENSE`；版权人为 `Copyright (c) 2026 future73807`。随产物分发时保留该许可与版权行；本地合并提交的远端可获取性仍须在父仓发布前核对 |
| `flow/` 内 vendored Python wheels（pg8000、asn1crypto、six、python-dateutil、scramp） | 各自原生许可 | **待核**：随 flow 分发前逐 wheel 抄录许可与版权行 |
| Dify（flow 的执行引擎方向，`DEC-11`） | Apache-2.0 + 附加条款（source-available） | 以**独立容器 + API 通信**接入，属聚合而非衍生作品；**禁止把 Dify 的 Python 代码复制进本 monorepo**，保持容器边界，分发时附其 `LICENSE`/`NOTICE` |
| OpenDesign（伴随容器，规划 §9-3 于 2026-10-15 拍板） | Apache-2.0（上游 [nexu-io/open-design](https://github.com/nexu-io/open-design)） | 以**独立伴随容器 + API 通信**接入，属聚合而非衍生作品。本仓仅收录伴随 compose `docker/open-design/docker-compose.open-design.yml`（派生自上游 release `open-design-v0.24.1` 的 `deploy/docker-compose.yml`，改动：端口写死伴随 origin、restart 改 `unless-stopped`、去掉自托管透传项）；镜像按 digest 钉死 `ghcr.io/nexu-io/od@sha256:587a992857d0f8b71011e4bc55c5851e33ef9fc4c169fc17e6447700ac428f22`（2026-10-15 观测的 `latest`，registry 无版本形态 tag）；**不把上游源码克隆进 monorepo**，Apache-2.0 义务在镜像层内履行 |
| `references/` 全部子模块（Codex、Cherry Studio、Jaaz、kimi-code、langgraph、MCP SDK、Octop、nomifun-tauri、Loomic 等） | 各自许可（Apache-2.0/MIT 等） | **只作方向参考，未复制代码、schema、字段名与素材**（`flow/` 与 Code 模式的 ZCode 全量移植是明确例外，见 `AGENTS.md`）。子模块内容不随本仓库产物分发 |
| [Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app)，`references/toonflow-app`，固定 `d2e94aca7b59659ff6b4ca15f03cf134ec7f0e1d` | MIT；Copyright (c) 2026 HBAI-Ltd，见[上游许可](https://github.com/HBAI-Ltd/Toonflow-app/blob/d2e94aca7b59659ff6b4ca15f03cf134ec7f0e1d/LICENSE) | depth 1 只读参考；用于核验本地画布、媒体文件保存与任务恢复（及 KenFutCanvas 节点协议对比），不安装或执行上游，不复制实现，内容不随本仓库产物分发 |
| [node-banana](https://github.com/shrimbly/node-banana)（外部只读参考目录 `node-banana`） | MIT；Copyright (c) 2026 William Falloon | depth 1 只读设计参考（`docs/方案设计/KenFutCanvas架构方案.md`）：参考双态节点控件、Comfy 端口派生与 Agent 图批处理模式；未复制源码与素材，内容不随本仓库产物分发 |
| [TapCanvas](https://github.com/anymouschina/TapCanvas)（外部只读参考目录 `TapCanvas`） | MIT；Copyright (c) 2025 Beq | depth 1 只读设计参考（`docs/方案设计/KenFutCanvas架构方案.md`）：参考单焦点懒挂载性能模型、`@` 自动连线与类型分列排布模式；未复制源码与素材，内容不随本仓库产物分发 |
| [trycua/cua](https://github.com/trycua/cua)（`cua-driver` 0.73.3，@ `8c419c0`） | MIT；Copyright (c) 2025–2026 Cua AI, Inc.，全文见 [`licenses/cua-MIT.txt`](../licenses/cua-MIT.txt) 与 `apps/cua-driver/THIRD_PARTY_NOTICES.md` | 仅吸收 `libs/cua-driver/rust` 下的 MIT 核心 crate 到 `apps/cua-driver/`（排除 FSL-1.1-MIT 的 `cua-spaces*` 与 AGPL 的 `cua-perception`）；本地隔离 `cua-telemetry` 与 `cua-agent-setup` 为无外发、无外部配置改写的桩实现；随包分发时保留 `licenses/cua-MIT.txt`（产物内为 `legal/upstream/cua-MIT.txt`）及 `apps/cua-driver/THIRD_PARTY_NOTICES.md`（产物内为 `legal/upstream/cua-driver-THIRD-PARTY-NOTICES.md`） |
| 技能市场与 MCP 目录下载的第三方技能/server | 各自许可 | 由你在市场/注册表安装，安装时应核对；本仓库不为其许可背书 |
| 数据库插件新增宽松许可 npm 依赖（`mysql2`、`ioredis`、`@ioredis/commands`、`ssh2`、`dbgate-query-splitter`、`sql-formatter`、`@codemirror/*`、`@tanstack/react-table`、`node-sql-parser`、`oracledb`） | MIT / Apache-2.0 / `(Apache-2.0 OR UPL-1.0)` | 通过 npm 标准依赖引入（均按需懒加载），与社区版 GPL-3.0 与商业版双许可（`DEC-24`）均兼容 |
| 达梦 `dmdb`、金仓国密专有驱动、Oracle Instant Client 与官方 JDBC JAR | 各自厂商许可（如 `dmdb` npm 包缺 SPDX `license` 字段） | **不进本仓库源码与官方安装包分发**；仅由用户在运行期按需下载或导入至本机数据目录 `<dataDir>/drivers/`（`DEC-27`），合规责任与厂商许可条款由用户自行确认 |
| 办公命令行工具 qpdf 12.4.3、Pandoc 3.15、Poppler 26.09.0、LibreOffice 26.8.3（`WD-8`） | qpdf：Apache-2.0（Copyright Jay Berkenbilt 与 qpdf 贡献者）；Pandoc：GPL-2.0-or-later（Copyright 2006–2026 John MacFarlane）；Poppler：GPL-2.0-or-later（Copyright Poppler 开发者，源自 Glyph & Cog 的 xpdf）；LibreOffice：MPL-2.0（The Document Foundation） | **不进本仓库源码与官方安装包分发**；仅由用户在工作台按需从上游发布下载至本机数据目录 `<dataDir>/work/office-tools/<id>`，锚定的版本、体积与 sha256 登记在 `apps/server/src/features/work/office-tools.ts`（2026-12-18 逐个下载核对）。本仓库以独立进程方式调用这些程序、不链接其代码库，按聚合处理（推测，非法律意见）；安装包保留上游随附的许可文件（qpdf 的 `share/doc/qpdf/manual-html/license.html`、Pandoc 的 `COPYING.rtf` / `COPYRIGHT.txt`、Poppler 的 `share/poppler/COPYING.gpl2`、LibreOffice 的 `license.txt` / `NOTICE` / `LICENSE.html`）。Poppler 上游只发源码，Windows 包取自社区构建 [oschwartz10612/poppler-windows](https://github.com/oschwartz10612/poppler-windows)。**商业版**：qpdf 与 LibreOffice 可用；Pandoc 与 Poppler 为 GPL-2.0-or-later，商业版若提供下载须随附许可证文本并告知对应源码的获取方式（上游发布页与源码仓），未履行前商业版只支持「使用电脑上已安装的那一份」 |

### F1. 移植的 zcode 官方「游戏/3D」插件（2026-11-12）

来源：`zcode-plugins-official` 插件缓存（各插件版本见括号），技能、命令、Hook 脚本与 MCP 声明原样保留，仅补 `package.json` / `cordis.patch.yml` 以适配本仓 bundle 形态。

| 插件 | 许可与版权 | 义务履行位置 |
| --- | --- | --- |
| Blender（0.4.1） | GPL-3.0-or-later（版权归 Blender Foundation 及上游贡献者） | `plugins/blender/LICENSE` 原文随包分发；技能与 README 保留原署名 |
| Godot（0.4.0） | MIT（上游插件清单声明；源包未附许可全文，**待核**） | `plugins/godot/README.md` 保留上游链接；补齐全文前不宣称完成 |
| Hyper3D Rodin（0.1.1） | MIT（Copyright Deemos） | `plugins/hyper3d-rodin/LICENSE` |
| Tripo 3D（0.1.4） | MIT（Copyright VAST；源包未附许可全文，**待核**） | `plugins/tripo-3d/README.md` 与 MCP/Hook 保留原样 |
| Unity（0.1.5） | 见上游 `THIRD_PARTY_NOTICES.md` | `plugins/unity/THIRD_PARTY_NOTICES.md` 随包分发 |
| Unreal Engine（0.1.3） | MIT（各技能目录附 `LICENSE.txt`） | `plugins/unreal-engine/skills/*/LICENSE.txt` 原样保留 |

## G. 分发义务

### G1. 随产物分发的声明文件

安装包与应用数据产物须带上：`LICENSE`（GPL-3.0 全文）、`NOTICE.md`、`EULA.md`、`PRIVACY.md`、本文件、`COPYRIGHT.md`、`licenses/loomic-MIT.txt`（产物内为 `loomic-MIT.txt`）、`licenses/liquid-glass-MIT.txt`（产物内为 `legal/upstream/liquid-glass-MIT.txt`）、`licenses/ui-sdk-Apache-2.0.txt`（产物内为 `legal/upstream/ui-sdk-Apache-2.0.txt`）、`licenses/tauri-dialog-MIT.txt`（产物内为 `legal/upstream/tauri-dialog-MIT.txt`）、`licenses/rfd-MIT.txt`（产物内为 `legal/upstream/rfd-MIT.txt`），以及 A3 图标目录的 `LICENSE`、A1 上游三份文本。装配点：`apps/desktop`（Tauri bundle resources）与 `scripts/package-mac.mjs` / `scripts/package-win.mjs`。

### G2. 待办（本轮如实登记，不假装已完成）

1. **npm 依赖的许可文本随包分发**：产物内嵌了数百个 MIT/BSD/ISC 依赖，它们的版权与许可声明需要以 `LICENSES/<包名>.txt` 之类的形式随包提供。上游 ZCode 有可借鉴的生成器（`references/zcode/scripts/generate-third-party-notices.mjs` + `licenses.mjs` + `license-texts/`），我们需要自己的等价脚本，从 `pnpm-lock.yaml` 生成。
2. **GPL-3.0 第 6 条对应源码的传送机制**：桌面产物是「用户产品」，须在产物内或书面要约中明确告知完整对应源码的获取地址与可复现构建指令。当前 `EULA.md` §13 已写明机制，产物内的落地待 G1 的装配点一并完成。
3. `skills/canvas-design/canvas-fonts/` 54 支字体的许可核实（E 段）。
4. PGMQ 与各 Python wheel 的许可文本抄录（B、F 段）。
5. 本文件应随每次引入新依赖/新素材的 PR 更新；新增 vendored 文件却未在此登记，视为分发缺陷。

## H. 商业版资产合规

> 本节是商业版构建的许可白名单/排除清单。社区版继续按 GPL-3.0 分发，不受本节影响；商业版发布前必须逐项核对：红项清零，黄项义务落地，灰项法务放行。第三方许可事实的唯一属主仍是本文件；[`COMMERCIAL-LICENSING.md`](COMMERCIAL-LICENSING.md) 只引用本节。

### H1. 分级

- **绿**：可直接进入商业版；保留版权、许可与 NOTICE，标注修改。
- **黄**：履行特定义务后可用（LGPL 重链接/源码、GPL+CE 声明、Dify 边界）。
- **红**：不得进入商业版，除非替换或取得权利人书面授权。
- **灰**：默认排除；法务复核后再决定。

### H2. 矩阵

| 资产 | 许可 | 商业版 | 义务/动作 |
| --- | --- | --- | --- |
| ZCode（含移植 UI） | Apache-2.0 | 绿 | 保留 `LICENSE`/`NOTICE.md`，标注修改，不用商标；确认版权人（现写 Z.AI Co., Ltd，上游无 Copyright 行）；补齐 `packages/zcode-*` 缺失的 LICENSE 文本 |
| OpenMausBot 核心 CLI 驱动层（排除 `enterprise/` 与 `grok-build/`） | Apache-2.0（含 T3 Code MIT 来源声明） | 绿 | 保留 `licenses/openmausbot-LICENSE.txt` 与 `licenses/openmausbot-NOTICE.txt`，文件头注明修改，不使用 OpenMausBot / MausBot 商标 |
| futureFlow（`flow/`） | MIT | 绿 | 保留 `Copyright (c) 2026 future73807` 与 MIT 全文；发布前核对固定提交远端可获取性 |
| `cua-driver`（`apps/cua-driver/`） | MIT | 绿 | 保留 `licenses/cua-MIT.txt` 与 `apps/cua-driver/THIRD_PARTY_NOTICES.md`；已剔除 FSL-1.1-MIT 与 AGPL-3.0 组件，不得使用 `Cua` 商标 |
| Loomic（项目前身） | MIT | 绿 | 保留 `licenses/loomic-MIT.txt` 与 `COPYRIGHT.md`；取得 Xinmin Zeng 书面来源确认 |
| ai-elements | Apache-2.0 | 绿 | 保留 Vercel 版权与 Apache-2.0 NOTICE |
| Material Icon Theme | MIT | 绿 | 保留 MIT 全文 |
| shadcn/ui | MIT | 绿 | 保留来源注释与 MIT |
| `bilalgursen/liquid-glass` | MIT | 绿 | 保留 `licenses/liquid-glass-MIT.txt`。组件修改记录见 A13。 |
| `@ui-sdk/core` / `@ui-sdk/react` | Apache-2.0 | 绿 | 保留 `licenses/ui-sdk-Apache-2.0.txt` 和上游版权声明。 |
| lucide-react | ISC | 绿 | 保留 ISC |
| Excalidraw / Next.js / React / Tailwind / Base UI / embedded-postgres / PostgreSQL | MIT / PostgreSQL License | 绿 | 随包保留各自许可与版权 |
| `@xyflow/react` / `@dagrejs/dagre` / `react-konva` / `konva` / `wavesurfer.js` / `zustand` / `immer` / `three` / `suncalc` | MIT / BSD-3-Clause / BSD-2-Clause | 绿 | KenFutCanvas（`packages/kenfut-canvas`、`packages/kenfut-canvas-previs3d` 自身亦为 MIT）随包保留各自版权与许可全文（含 `suncalc` BSD-2-Clause 与 `wavesurfer.js` BSD-3-Clause） |
| Momo Trust Display | OFL-1.1 | 绿 | 保留 OFL；确认无保留字体名冲突 |
| sharp / libvips | Apache-2.0 / LGPL-3.0-or-later | 黄 | 确认 libvips 链接方式；提供 LGPL 声明、对应源码/修改与重链接方式，或替换为宽松许可库 |
| Temurin JDK 21 | GPLv2+CE | 黄 | 独立 runtime；保留 NOTICE，提供源码获取方式；CE 允许闭源分发 |
| Dify | Apache-2.0 + 附加条款 | 黄 | 保持用户自行拉取容器，商业版不捆绑镜像/代码；多租户 SaaS 需书面商业授权 |
| espeak-ng data | GPL-3.0 | 红 | 商业版排除或替换；社区版按 GPL 履行 |
| `skills/canvas-design/canvas-fonts/` | 无许可文本 | 红 | 商业版排除；逐支核实前不得分发 |
| 三支商业字体 | 需商业授权 | 红 | 商业版排除，除非取得字体权利人授权 |
| provider/channel 品牌图标、ZCode 品牌图标 / 供应商 logo | 无开源许可 | 红 | 商业版替换为文字标签或取得品牌方许可；仅指示性使用不等于授权 |
| SenseVoiceSmall | FunASR Model License | 灰 | 法务逐条核对后再决定；默认排除 |
| PGMQ | 见上游仓库 | 灰 | 法务复核；默认排除 |
| `flow/` 内 vendored Python wheels | 各自许可 | 灰 | 逐 wheel 抄录许可与版权；未核完默认排除 |
| Contributor Covenant 2.1（行为准则文本） | CC BY 4.0 | 绿 | 文档使用；保留署名与许可链接 |

> 历史贡献不在本节：`81eecbb4`（PR #4）未获书面许可前不得进入商业版；future73807 的贡献由《共同所有者协议》覆盖；Loomic 由 MIT 与书面确认覆盖。见 `DEC-24` 与私有排除清单。

### H3. 门禁

1. 私有商业仓维护机器可读的 allowlist/denylist（从本节派生），构建时阻断红项与未登记资产。
2. 每次发布生成 SBOM 与许可清单；新增/升级依赖必须重新核对本节。
3. 商业版安装包必须带 `LICENSE`/`NOTICE.md`/`EULA`/`PRIVACY`/`THIRD-PARTY-NOTICES`/`COPYRIGHT` 与对应上游许可文本。
4. 本节变更需两位共同所有者复核（`.github/CODEOWNERS`）。
5. 商业版不得包含公开仓未出现、且未登记来源与许可的代码/素材。

### H4. 复核记录

| 日期 | 结论 | 备注 |
| --- | --- | --- |
| 2026-10-20 | 初版矩阵 | ZCode 版权人、sharp/libvips 链接方式、SenseVoice/PGMQ/flow wheels 仍待核；商业发布前必须清零 |

## I. 联系

许可与授权问题见 [`EULA.md`](EULA.md)；数据处理见 [`PRIVACY.md`](PRIVACY.md)；商业许可见 [`COMMERCIAL-LICENSING.md`](COMMERCIAL-LICENSING.md)；权利人主张与缺陷报告统一走 `https://github.com/IsKenKenYa/KenFutWork/issues`。
