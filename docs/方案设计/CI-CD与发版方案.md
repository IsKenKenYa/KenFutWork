# CI/CD 与发版方案

> 角色：GitHub Actions 的分工口径、双平台出包的可复现前提、签名/公密的**分档**清单，以及未签名包怎么交付。
> 权威边界：产品形态与阶段仍以《多端产品设计》为准，服务端架构以《改造计划》为准；本稿只管「怎么把包自动化打出来、怎么发」。
> 实施回执与未完成项记《日志》对应轮次。

## 一、为什么现在能做

| 事实 | 出处 |
| --- | --- |
| 打包链**不能交叉编译**：mac 只认 darwin/arm64，win 只认 win32，运行时下载也没有 `--platform` | `scripts/package-mac.mjs:135`、`scripts/package-win.mjs:79`、`scripts/fetch-runtimes.mjs` 的 `darwin-x64: null` |
| macOS 与 Windows 的平台组装步骤分别维护，随包许可、声明与来源记录共用一份清单 | `scripts/package-legal.mjs`；两条打包脚本调用 `stageLegalDocuments(ROOT, RELEASE)` |
| 仓库已转公开 → 标准 runner 分钟不计费；安装包体积（DMG ~285MB / setup.exe ~69MB）适合走 Actions 产物与 Release 资产 | GitHub 计费文档；`apps/desktop/README.md:39,64` |
| 体积预算实测：`node_modules` 1.8G + `target/release` 3.1G + `release/` 0.7G + `runtime/` 0.44G ≈ 6.0G | `du -sh` 实测，托管 runner 14GB 盘 / 7GB 内存 |

结论：**双平台出包可以全跑在托管 runner 上**，不需要自建机器；代价是每个出包 job 必须分步清理（见 `build-debug.yml` 的「清中间产物」一步）。这推翻了私有仓库时期「必须 self-hosted」的判断——那时真正的瓶颈是分钟与存储配额，不是硬件。

## 二、工作流分工

| 文件 | 触发 | 干什么 | 不干什么 |
| --- | --- | --- | --- |
| `.github/workflows/ci.yml` | PR / push 到 `main`、`啃啃在开发` | 根门禁（`pnpm test:workspace`）、**只判改动文件**的 Biome、`typecheck`、各包 vitest（`--concurrency=1`）、迁移空库重放 + 二次 no-op + 篡改自检 | 不打包。出包失败不许染红 PR |
| `.github/workflows/build-debug.yml` | push 到 `main`、`啃啃在开发`（`branches` 过滤只匹配分支推送）+ 手动 `workflow_dispatch` | 出 mac / win 安装包，产 `dist-manifest.json`，跑打包态冒烟；push 一律走 debug 通道，产物名 `kenfutwork-debug-<平台>-<提交号>`，收尾时清理：所有分支的非 release 产物合计只留最近 10 次构建（`scripts/cleanup-debug-artifacts.mjs`）；手动 `channel=rc` 另建 draft Release | 不处理 tag 推送（归 `release.yml`）；不清理 release 产物与冒烟日志 |
| `.github/workflows/codeql.yml` + `.github/codeql/codeql-config.yml` | PR / push / 每日 schedule | 四门语言（js-ts、python、rust、actions），扫描面排除测试、夹具与 vendored ZCode UI | 不扫 swift / csharp（见 §五） |
| `.github/dependabot.yml` | weekly | npm(pnpm workspace 根) / cargo(两处 manifest) / github-actions | 不开 majors 自动 PR |

三条硬口径：

1. **桌面壳的检查不在 ubuntu 跑**：`apps/desktop/package.json:11-12` 的 `typecheck`/`test` 实为 cargo，ubuntu runner 没有 Rust + webkit2gtk，故 `ci.yml` 用 `--filter=!@kenfutwork/desktop` 排除，改由 mac lane 负责。
2. **`runtime/` 绝不能跨 job upload**：里面是符号链农场（`pg-symlinks.json` 复刻的 dylib 软链、pnpm 布局），artifact 打平后装上去必崩。所以「组装 `release/` → `tauri build` → 收包」必须同 job 完成。
3. **fork PR 拿不到 secrets**，且禁止 `pull_request_target` + 检出 PR 代码；所有 lane 都带 `if: github.repository == 'IsKenKenYa/KenFutWork'`。

## 三、可复现性的四个前置（没它们，CI 会「全绿但不可复现」）

| 项 | 落点 | 口径 |
| --- | --- | --- |
| Node 版本 | 根 `.nvmrc`（24.22.1）+ `engines.node`；`package-win.mjs` 的 `assertNodeMatchesPin()` | SEA 宿主是 `process.execPath`，构建机的 node 就是随包服务端的运行版本。`--sentinel-fuse` 那个字符串是 Node 源码里的**固定常量**（本机实测 node 22.20.0 与 24.11.1 同值），别把它当版本指纹 |
| 随包运行时 | `runtime-lock.json` + `scripts/runtime-lock.mjs`；`fetch-runtimes.mjs --write-lock` | python/uv/jdk/git 原本解析「最新发布」→ 同一 commit 隔天出包内容可以不同。lock 有的条目严格对账（**下载前**比资产名、下载后比哈希），没有的沿用解析。升级运行时是显式动作：重跑 `--write-lock` 并提交 |
| 版本号 | `pnpm version:bump <x.y.z>` 一处改四处（`tauri.conf.json` 权威 + `Cargo.toml` + `Cargo.lock` + `desktop/package.json`），`tests/workspace.test.mjs` 对账 | 历史上 0.1.1→0.1.3 每轮手改四处；漏改的代价是安装包元数据与产物互不相认 |
| 出包读数 | `collect-bundle.mjs` 产根 `dist-manifest.json` | 记 version/commit/ref/构建宿主 node/`rustc`/tauri-cli/runtime 版本/**签名状态**/逐 Mach-O 封印计数/DMG 用了哪档布局引擎/产物 sha256 |

GitHub API 匿名额度按 IP 计（runner 共享出口，60/h 很容易打满）：`fetch-runtimes.mjs:152-170` 已有 `gh api` 回落，CI 里导出 `GH_TOKEN` 即可自愈——本机实测命中过 403 并成功回落。

## 四、macOS 在没有付费开发者身份时怎么交付

机制层面的三个事实（这决定了「不签名也能发测试包」是否成立）：

- Apple Silicon 上 **ad-hoc 签名是运行下限**：完全未签的 Mach-O 直接 `Killed: 9`。现链路已经补了 ad-hoc 封印（`apps/desktop/scripts/macos-signing.mjs`，且它遇到已有证书签名**拒绝降级**，将来买证书不会被覆盖）。
- Gatekeeper 只评估带 `com.apple.quarantine` 的产物；**浏览器下载会写这个属性，`curl -LO` 不写**。所以出包同时产 `.app` 的 zip（`ditto -c -k --sequesterRsrc --keepParent`），给测试者一条免弹窗路径。
- 已被拦时：先拷出挂载点到 `/Applications`，再 `xattr -cr /Applications/KenFutWork.app`（对只读挂载点执行无效）。

CI 侧的两个必修点：`bundle_dmg.sh --skip-jenkins`（脚本自述「跳过美化 Finder 的 AppleScript，适用非 GUI 环境」，不带它托管 runner 会挂在那一步而不是降级）；hdiutil 兜底不再写死 `-size 2g`。

新增的**逐 Mach-O 校验**：`codesign --verify --deep` 通过证明不了 Resources 下的散装可执行体已封印，故遍历整个 `.app` 逐个 `--verify --strict` 并把 `total / failedTotal` 写进清单。当前实测本机那个 812MB 的 `.app`：194 个 Mach-O，0 个未封印，耗时 6.1s。将来上公证时，这批读数就是第一手靶子（`libjvm.dylib`、`@rpath libvips-cpp` 会被 hardened runtime 的库校验杀掉，需要 entitlements）。

如实表述的口径不变（沿用《日志》里「无有效 Developer ID 身份，不冒称证书/公证完成」）：清单与 Release body 里签名状态只写 `adhoc` / `unsigned` / `developer-id`，没有就是没有。

`pnpm-workspace.yaml` 的 `onlyBuiltDependencies` 补了 `macos-alias` 与 `fs-xattr`（appdmg 的两个原生件，此前分裂在 `package.json:40` 与 workspace 文件两处）。实测这两个包都带 `os` 约束（`macos-alias: ["darwin"]`、`fs-xattr: ["!win32"]`），Linux/Windows 不会尝试构建；但 `fs-xattr` 在 ubuntu 上会变成**安装期编译**，若 runner 缺构建工具就会让所有 CI job 卡在 `pnpm install`——首轮若红，摘掉 `fs-xattr` 即可回到「collect-bundle 里 node-gyp 现场重编」的既有兜底路径（那条路径本身是可用的）。

## 五、签名相关：secrets 与 variables 分档

**档 0（现在）— 零机密。** `ci.yml` 与 `build-debug.yml` 不读任何 secret。

**档 1 — Windows 走 SignPath Foundation（开源项目免费 OV 签名，需先申请）。**

| 名称 | 类型 |
| --- | --- |
| `SIGNPATH_API_TOKEN` | secret（放 `release` environment） |
| `SIGNPATH_ORGANIZATION_ID` / `SIGNPATH_PROJECT_ID` / `SIGNPATH_SIGN_POLICY_NAME` | variables（非机密） |

机制是把未签工件上传签名服务再取回签名副本，所以 win lane 要拆 `win-build → win-sign`。**排除项**：Azure Artifact Signing（原 Trusted Signing）个人身份仅限美/加、组织限美/加/欧/英，本仓不具备资格；EV 证书自 2024 起不再秒过 SmartScreen，付溢价无依据；**不要把 `.pfx` 导出进 secrets**（CA/B 要求私钥在 HSM/云 HSM，且等于把私钥落在 runner 上）。

**档 2 — 若将来买到 Apple Developer ID（¥688/年）才创建：** secret `APPLE_CERTIFICATE`（.p12 base64，约 5KB；单个 secret 上限 48KB、每仓库/每环境各 100 个）、`APPLE_CERTIFICATE_PASSWORD`、`KEYCHAIN_PASSWORD`、公证二选一（`.p8` API 三件套，或 Apple ID + app 专用口令）；variables `APPLE_SIGNING_IDENTITY` / `APPLE_TEAM_ID`。
**先决条件不是 secret 而是代码**：`tauri.macos.conf.json` 目前既无 `signingIdentity` 也无 `hardenedRuntime`/`entitlements`，全仓无 `.entitlements` 文件；`bundle_dmg.sh --notarize` 只吃**已存在的 keychain profile**（脚本内不做 `store-credentials`），需先 `xcrun notarytool store-credentials` 再把 `--notarize <profile>` 传进 `collect-bundle.mjs`。

**现在明确不要建**（无消费方就是债）：updater 的 minisign 密钥 `TAURI_SIGNING_PRIVATE_KEY*`（`Cargo.toml` 里没有 updater 插件，更新=重装完整包）；任何 `.env.local` 内容（CI 跑不了 `pnpm dev`，它写死 `--env-file=../../.env.local`）。

## 六、扫描与依赖告警的收敛依据

- **CodeQL 默认设置恒红的原因**：全仓只有 1 个孤立 Swift 文件与 1 个 C# 文件，都没有构建系统 → `Analyze (swift)` 在 Autobuild 必挂，C# 「成功」但零产出。默认设置又不支持排除路径，于是 100 条告警里 85 条落在测试与夹具、5 条落在 vendored ZCode UI。
- 改高级设置后保留的四门语言：`javascript-typescript`（第一方主体）、`python`（`computer-use/atspi.py`、`wayland-portal.py` 是 Linux 侧真产品代码，无需构建）、`rust`（19 个第一方 `.rs`，含换票与进程沙箱）、`actions`（扫 workflow 自身）。`c-cpp` 暂不纳入（2 个 `.c` 由 `build.rs` 的 cc 编译，独立索引价值低）。
- **告警判定**：`apps/server/src/http/cors.ts:14` 是误报（origin 仅在等于配置值或回环 `http://<host>` 且 `isLoopbackHost` 时才回显，见 `:60-79`）；`scripts/诊断联网搜索.mjs:79` 打印 key 前 6 位，按 BYOK 边界口径去掉前缀即可；**`apps/server/src/http/image-proxy.ts:45,50` 是真问题**——`hostname.endsWith(domain)` 可被 `replicate.delivery.攻击者域名` 绕过，且 `fetch` 不限跳转，可指向 `http://127.0.0.1:<端口>`，而本架构的信任锚就是回环（`local-trust`）。本轮不动产品代码，已另立工单。
- **Dependabot 的批量红不是配置错**：那些包（brace-expansion / fast-uri / dompurify / ip-address / cargo 侧 glib）都是**纯传递依赖**，直接声明在父包里，本仓又是 pnpm + `patches/` 两处 `patchedDependencies`，Dependabot 重解不出这棵树，于是报 `security_update_not_possible` 且 `conflicting-dependencies: []`。出路是自己跑 `pnpm update` / `cargo update -p glib`，并关掉「分组安全更新」（它就是每包一个 run、失败刷一排红 X 的元凶）。
- **`pnpm lint` 现在不能当硬门**：仓库既存约 92 处 Biome 报错（非本轮引入），全仓门禁会让每个 PR 都红。故 `ci.yml` 只对本次改动文件跑 Biome，全仓欠债另立收敛工单。

## 七、发版三档与未完成项

版本语义（0.y.z 阶段）：MINOR = 里程碑（决策批次落地 / 新运行形态上线），PATCH = 安装包轮次。`git tag` 此前为 0 个——第一个正式 tag 就是本方案的起点。

| 档 | tag / 载体 | 状态 |
| --- | --- | --- |
| debug | Actions 产物 `kenfutwork-debug-<平台>-<提交号>`（retention 30 天，公开仓库直接下载）；所有分支合计只留最近 10 次构建，超出部分由 `build-debug.yml` 的「清理旧产物」job 删除 | 本轮落地；2026-12-17 起 push 到 `main`、`啃啃在开发` 自动出包并清理 |
| rc | `v<版本>-rc.<时间戳>` 的 draft Release（prerelease） | 本轮落地 |
| 正式 | `v<版本>` + 签名 + 公证 + CHANGELOG + 源码归档 | **流水线已有，正式发布条件待验**：当前 [release.yml](../../.github/workflows/release.yml) 校验 tag 与版本并复用双平台打包，产出 rc 通道 draft；签名、公证、源码归档及正式安装体验仍按实际产物核验 |

debug 产物的按次清理（[cleanup-debug-artifacts.mjs](../../scripts/cleanup-debug-artifacts.mjs)，用户口径 2026-12-17）：

1. 只认名字形如 `kenfutwork-debug-<平台>-<提交号>` 的产物，由 `_package-platform.yml` 在 `channel=debug` 时生成。rc 档的 `kenfutwork-<平台>-<提交号>` 与冒烟日志不在清理范围内，仍按各自的 retention 过期。
2. 一次构建是一个 workflow run，macOS 与 Windows 的产物同留同删；只出了一个平台的构建也算一次。
3. 新旧按产物的 `created_at` 判定，所有分支放进同一个池子排序，不按分支各留一份。
4. 已过期的产物（`expired=true`）不计数，也不再删除。

清理 job 在出包成功与否时都执行（`if: always()`），并用 job 级 `concurrency` 串行：两个分支的出包同时收尾时，后到的一方读到的是前一方删除后的清单。令牌权限为 `actions: write`。保留次数只写在 `build-debug.yml` 的清理步骤里（`--keep 10`），脚本没有默认值。

后续验证（2026-10-22 更新）：① 从版本修改、tag 校验到双平台 draft 的完整产物流程；② 使用停机备份的数据目录验证新版首启迁移和再次启动，数据库测试与安装包升级分别记录；③ Windows 安装、原生依赖与桌面操作；④ 签名服务、macOS 公证、CHANGELOG 和源码归档的发布条件。当前源码中的流水线不证明这些条件已完成。安全修复状态见[安全告警核验](../调研/21-GitHub安全告警核验与修复.md)，不使用本节旧待办推断漏洞仍然存在；文档站、公共镜像和资助入口作为独立建议，不属于正式包验收。

## 八、验证命令

```sh
# 前置四件套（本机）
node scripts/fetch-runtimes.mjs --write-lock          # 重锁运行时
pnpm version:bump 0.1.4                                # 一处改四处
node --test tests/workspace.test.mjs                   # 版本一致 / runtime-lock / env 表 / 文档治理
node --test apps/desktop/scripts/*.test.mjs            # 含 dist-manifest 与 macos-signing 夹具

# 门禁与出包（推送后）
gh workflow run ci.yml
gh workflow run build-debug.yml -f platform=both -f channel=debug
gh run list --workflow CodeQL                          # 应只剩 4 个 job，无 swift 恒红
gh api repos/IsKenKenYa/KenFutWork/code-scanning/alerts?state=open --jq 'length'

# debug 产物清理（本机试运行，只列待删清单不删除）
GH_TOKEN=$(gh auth token) node scripts/cleanup-debug-artifacts.mjs --repo IsKenKenYa/KenFutWork --keep 10 --dry-run
node --test tests/cleanup-debug-artifacts.test.mjs    # 选择逻辑与工作流接线的夹具测试
```

## 九、依赖补丁与升级复核

> 来源：2026-11-18 并入原 `patches/LangChain路由修复说明.md` 与 `patches/MCP取消清理修复说明.md`，原文件删除；补丁文件与许可文本仍在 `patches/`。

### 9.1 LangChain 1.5.11 模型续跑路由

- 固定包：官方 npm `langchain@1.5.11`，MIT，经 pnpm `patchedDependencies` 记录，不直接修改安装硬链接；上游 Git SHA 未随包提供，不虚构。
- 原因：原 `afterModel` 的显式 model 跳转直达模型节点，绕过 `beforeModel`；final router 在纯文本回复时先结束再判断跳转。补丁让显式跳转先于纯文本终止，并回到既有 `loopEntryNode`，清理 `jumpTo`。默认工具/structured-response 路径与 `tools/end`、`afterAgent` 行为保留。
- 文件：`langchain@1.5.11.patch`，ESM/CJS 两个发行入口；原 MIT 许可保存在 `LICENSE-langchain.txt`。source map 保持上游版本，补丁后的行号变化不反映在原 map 中。
- 来源 SHA-256：`dist/agents/ReactAgent.js` 原 `8091e09101295ab0cac5dfef70c25542b676356b1d89b86f10be68e7aa5246c7`，补丁后 `311a020b7075d32596342810fafc5dd8364b3980030e67ae7bf6cd46355ab6ac`；`dist/agents/ReactAgent.cjs` 原 `55069419e51283fd5da6d03c241afe3cba221243adee7f37c681d41265af4bb9`，补丁后 `0ed859de8139eda73c1e260454ad80ead789484a9143e2ca67a7c19986464e6a`。
- 验证：原产品正文 guide 真实失败后修复；正文/工具/未消费停止 3 条真实 HTTP/PG/native 回归通过；公共 SDK 44 条、运行取消/检查点/后台续轮与输入投影 101 条通过；server 类型检查 0 error。升级时必须重新审查上游是否已修复、重新验证公共跳转与消息持久语义，再退役或重建补丁。

### 9.2 MCP SDK 1.32.1 取消关联清理

- 固定包：官方 npm `@modelcontextprotocol/sdk@1.32.1`，MIT；首发补丁切在 1.30.0，2026-10-17 随安全修复升到 1.32.1。
- 原因：原 `Protocol` 取消处理器会中止 handler 并抑制响应；`closeSSEStream()` 关闭 SSE 后 transport 仍保留请求关联；无 eventStore 时不会重放，重复取消会累积关联。补丁清理无 eventStore 的已关闭 POST 关联，保留有 eventStore 时的重连关联，会话 close 时清空全部关联。
- 文件：`@modelcontextprotocol__sdk@1.32.1.patch`，ESM/CJS 同步修改；不在业务代码读写 SDK 私有映射；原许可保存在 `MCP原始许可证.txt`。
- 来源 SHA-256：`webStandardStreamableHttp.js` ESM 原 `8ac6b6a32299f840377721c55ba4b938dd90158a415c8ccf09ce3cdda131897d`，补丁后 `1eafe082307ec308c266ecd91d2c1f9a357ad3efcce69829f5c0d17b62289261`；CJS 原 `aab0e9c79d398fd1e541d166c46f1893f6e6562fd7b36f3c6c5e5521a2382a0a`，补丁后 `5abd64e55e635371fce0fac6dc4b0480ee224fe8e6417c095060b6dd3d1d96b6`。
- 升级注意：`pnpm.overrides` 将 `<1.32.1` 全部固定到 1.32.1，避免 `shadcn@4.21.0` 解析出第二份 1.30.0；客户端 transport 的 `redirectPolicy` 默认 `same-origin`，跨源重定向会显式失败，BYOK 网关需要直连地址或显式设 `follow`。
- 验证：摘掉补丁后 `sdk-transport.test.ts` 4/4 失败；重切并安装后 4/4 通过；真实 HTTP/PG/Task/Agent/stdio 取消、撤权与 Run 停止回归通过。

## 十、本机桌面打包（Tauri）

> 来源：2026-11-18 并入原 `apps/desktop/README.md`，原文件删除。设计依据见《多端产品设计》§4（Tauri 2 + 系统 WebView + 服务端 sidecar，拒 Electron）。

### 10.1 构建前置（2026-09-18 实测）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| MSVC（C++ 桌面开发） | VS 2022 生成工具 17.14.37628.2 | `link.exe` 在 `BuildTools/VC/Tools/MSVC/…/bin/Hostx64/x64` |
| Windows SDK | 10.0.26100，装在非默认盘 `D:\Windows Kits\10` | 链接器按注册表 `InstallationFolder` 查找 |
| WebView2 运行时 | 153.0.4234.32 | Win10 1803+ 自带；LTSC/精简版需另行安装 |
| Rust 工具链 | rustup + `stable-x86_64-pc-windows-msvc` | 新装的 rustup 只对新终端生效，老 shell 需把 `~/.cargo/bin` 加入 PATH |
| Tauri CLI | `@tauri-apps/cli ^2`（本包 devDependency） | `pnpm install` 即得；也可 `cargo install tauri-cli --version "^2" --locked` |

构建分两步，Rust 侧需要 web 静态产物：

```sh
pnpm --filter @kenfutwork/web build                       # 产出 apps/web/out（静态导出）
pnpm --filter @kenfutwork/desktop exec tauri build        # 出安装包；加 --debug --no-bundle 只出 exe
```

`tauri.conf.json` 的 `frontendDist` 相对 `src-tauri/` 解析，必须写 `../../web/out`；`bundle.resources` 引 `release/` 要写三级 `../../../release/...`（src-tauri → apps/desktop → apps → 仓库根）。

### 10.2 macOS DMG（Apple Silicon，自包含 .app）

```sh
pnpm fetch:runtimes                                       # 拉随包运行时（darwin-arm64 资产，sha256 校验）
pnpm package:mac                                          # 出 release/（server.cjs + web + pg + runtime + node_modules）
pnpm --filter @kenfutwork/desktop build                   # tauri 出 .app → bundle_dmg.sh 摆布局 → DMG 收到仓库根
```

产物为仓库根 `KenFutWork_0.1.0_arm64.dmg`（约 285 MB；.app 818 MB 自包含：服务端 CJS + 内嵌 Postgres + 随包 Node/Python/uv/JRE）。安装引导为拖拽布局，背景由 `src-tauri/dmg/background.svg` 经 sharp 渲染，布局脚本 `scripts/dmg/bundle_dmg.sh` 在无头环境自动降级 appdmg → hdiutil。签名默认 ad-hoc；拷到别的 mac 首开会被 Gatekeeper 拦，右键打开或 `xattr -cr /Applications/KenFutWork.app`；对外分发需 Developer ID + 公证。数据目录为 `~/Library/Application Support/com.kenfutwork.desktop/`，检查点与沙箱由壳注入；PG 软链与 pgmq shim 由 `package-mac.mjs` 复刻。

darwin 27 上 Node SEA 注入后必崩，改用「随包官方静态 node + esbuild CJS（`server/server.cjs`，`KFW_PACKAGED_CJS` 定位资源根）」；node 二进制零修改，签名天然有效，壳的 mac 分支按 `node server/server.cjs` 拉起。

### 10.3 Windows 安装包（NSIS）

```sh
pnpm package:win                                          # 出 release/（服务端 exe + web + pg + runtime）
pnpm --filter @kenfutwork/desktop build                   # 出安装包
```

产物为仓库根 `KenFutWork_<版本>_x64-setup.exe`（约 69 MB，压缩自约 300 MB 资源），`tauri build` 后由 `scripts/collect-bundle.mjs` 自动收集；原始产物在 `apps/desktop/src-tauri/target/release/bundle/nsis/`。安装向导支持所有用户/仅我、安装目录、开始菜单目录、双语（默认跟随系统），并写入卸载项、卸载器与环境变量：`KENFUTWORK_HOME=<安装目录>`、安装目录加入 PATH、广播 `WM_SETTINGCHANGE`，`HKCU|HKLM\Software\KenFutWork` 记录 `InstallDir`/`Version`；卸载逐项撤销并只删 PATH 中自己那一段。图标由 `node scripts/icons.mjs` 从 `docs/视觉设计/logo/新版.png` 生成多尺寸 `icon.ico` 与 `icon.png`。

窗口指向 `http://127.0.0.1:<端口>`，不加载壳自带 UI：本机免登录可信来源只认回环，且 `tauri://localhost` 解析不了 `/canvas` 这类无扩展名路由，Design 画布会空白。端口在 `3001…3010` 中寻找「探活 200 且首页是 HTML」的服务端；撞上普通 dev API 就换端口。静默装/卸：`setup.exe /S /currentuser`，卸载 `"%LOCALAPPDATA%\Programs\KenFutWork\uninstall.exe" /S`。`tauri build` 需要 PATH 里有 `cargo`，Git Bash 先 `export PATH="$HOME/.cargo/bin:$PATH"`。

### 10.4 本机运行与 macOS 权限

```sh
pnpm desktop          # 仓库根执行；自动拉起服务端内嵌 PG + web + Tauri 窗口，退出时回收自己拉起的进程
```

手动分步：`pnpm --filter @kenfutwork/server dev:server`（桌面形态 `KENFUTWORK_EMBEDDED_PG=1`）、`pnpm --filter @kenfutwork/web dev`、`cd apps/desktop/src-tauri && cargo tauri dev`。macOS 系统权限：文件夹选择走 `osascript choose folder`（无需特殊权限）；访问 `~/Desktop`、`~/Documents`、`~/Downloads` 首次弹 TCC 授权；下载统一经 `triggerDownload` → Rust `save_file` 落系统下载目录并 `reveal_path`；外部链接经 `installDesktopExternalLinks` 交系统浏览器（只放行 http/https）；麦克风/摄像头未使用。IPC 能力面只对 `main` 窗口放行回环地址，子 webview（browser-embed）不在列。

已知限制：`frontendDist` 指向的 `apps/web/out` 需要静态导出构建；前端 API 调用依赖 `NEXT_PUBLIC_SERVER_BASE_URL` 指向 sidecar 回环端口。

## 十一、落地页构建、部署与素材来源

> 来源：2026-11-18 并入原 `apps/landing/使用说明.md` 与 `apps/landing/素材生成说明.md`，原文件删除。视觉验收记录见《日志》四百一十。

落地页是独立静态应用，只负责品牌展示和下载入口，与 `apps/web`、桌面壳和服务端没有运行时依赖。

```sh
pnpm --filter @kenfutwork/landing dev          # 本地预览 http://127.0.0.1:4173/
pnpm --filter @kenfutwork/landing build
pnpm --filter @kenfutwork/landing typecheck
pnpm --filter @kenfutwork/landing test
```

产物在 `apps/landing/dist/`。Vite 的 `base: "./"` 使入口、字体和背景支持相对路径，可部署到域名根目录或 GitHub Pages 仓库子路径：Cloudflare Pages 构建命令 `pnpm --filter @kenfutwork/landing build`、输出目录 `apps/landing/dist`、构建根目录为仓库根；GitHub Pages 上传 `apps/landing/dist` 为 artifact，无需服务端或路由重写。本轮不创建部署工作流，也不发布。

下载弹窗只展示平台选择样式；尚无公开安装包，选择平台后显示真实的未发布状态，「查看发布」与「从源码开始」分别链接 GitHub Releases 与 README，不生成虚假的下载成功状态。产品介绍弹窗可切 Code / Design，仅为介绍面，不运行桌面工作台；将来安装包发布后在 `src/DownloadPanel.tsx` 接入直链即可，公共链接集中在 `src/links.ts`。

素材与许可：`public/assets/logo-mark.png`、`public/favicon.png` 复用正式品牌文件；`public/fonts/` 复用在用的 Momo Trust Display 与 OFL 许可；控件图标使用 Lucide（ISC）。点阵主形状直接使用正式 KF Logo 透明 PNG 与格点遮罩；标题为逐字 3D Letter Swap，背景为立体圆柱文字，参考 ReactBits 公开演示，未复制付费源码；探照灯与磁吸为独立实现，磁吸上限 24px，触屏不激活，减少动态效果偏好会停止动画。来源与许可沿用 `legal/THIRD-PARTY-NOTICES.md` 的 Lucide 条目。
