# MausBot 插件规划（重新设计第二版）

> 状态：2026-12-23 重新设计第二版。旧实现已移除（见《日志》五百七十二）；本版按用户补充的完整需求修订，确认后实施。
>
> 目标：自动识别并接入本机 MausBot 及其连接的所有 Agent，在主输入框切换 Agent，支持完整工具、群聊与管理员分派，并在对话列表区分普通对话、群聊与不同 Agent 的图标。

## 0. 接口与功能范围

`tools`、`routes`、`ui`、`storage` 是宿主提供给插件的四个接口名，不是功能上限：

- `tools`：向 Agent 注册工具，可覆盖全部 20 个 MausBot 工具。
- `routes`：插件自己的后端接口，用于状态查询、群聊管理等内部编排；不是必须让用户在侧边栏配置。
- `ui`：插件前端入口；本版不提供必须填写的侧边栏配置面板。
- `storage`：按实例保存状态；本版不要求用户填写令牌或地址。

主输入框 Agent 切换、会话列表图标、群聊与管理员属于宿主会话/Agent 层能力，需要新增通用宿主扩展点，不能只靠插件私有工具实现。

## 1. 完整需求

1. **自动接入，不要求侧边栏配置**：本机 MausBot 启动后自动发现；只展示已接入、当前在线的 Agent；不显示未接入项。
2. **全部工具**：支持 OpenMausBot 当前全部 20 个 MCP 工具，不缩小到 5 个子集。
3. **主输入框切换 Agent**：连接到的 Agent（MausBot Bot，可包括其接入的 Codex、Claude Code、OpenCode 等）可在主输入框选择并发送。
4. **对话归属与图标**：不同 Agent 的普通对话在侧栏显示各自图标；每个对话保存自己的 Agent 身份，不因其他对话切换而改变。
5. **群聊**：一个群聊包含多个 Agent 和一个管理员 Agent；管理员分派不同任务给不同 Agent，群聊消息显示各 Agent 身份与图标。
6. **对话列表区分**：侧栏同时显示普通对话与群聊，群聊有独立标识，不混在普通单 Agent 对话中。

## 2. 接入形态

### 2.1 工具接入

- 插件 `plugins/mausbot/` 通过 `mcp.json` 声明 MausBot 官方 MCP server：`npx -y openmausbot@0.1.187 mcp`，一次获得全部 20 个工具。
- 不在本仓库重复实现 20 个工具的参数与 HTTP 映射；上游升级时重新核对工具清单并跑集成验收。
- 插件不要求侧边栏面板、令牌表单或地址保存；本地 owner-trust 模式直接自动探测 `127.0.0.1:8799/18799/28799`。
- 仅当运行时确实需要配对令牌时，才由环境变量或后续明确的自动发现方式提供，不在首屏增加配置步骤。

### 2.2 Agent 自动发现与主输入框切换

- 宿主新增通用“外部 Agent 来源”扩展点：自动探测本机 MausBot，读取 `GET /api/bots?messages=0`，只在服务可达时返回 Agent 列表。
- MausBot Bot 映射为可切换 Agent；Codex、Claude Code、OpenCode 等只要已被 MausBot 接入，就作为其中的 Agent 出现。
- 主输入框的选择器显示在线 Agent；每个对话保存自己的 Agent/驱动标识，发送时按该对话的 Agent 执行。
- 未连接或离线时，该 Agent 从选择器隐藏或标注不可用；不显示伪造条目。
- Agent 图标按 Agent 类型/名称稳定生成：Codex、Claude Code、OpenCode、MausBot 等各自图标或图形标识，普通对话在侧栏显示对应 Agent 图标。

### 2.3 群聊与管理员

- 群聊由用户创建：选择参与 Agent，并指定其中一位为管理员 Agent。
- 群聊优先复用 MausBot 的多 Agent 频道能力（`/api/groups`、`/api/groups/:id/messages`）：
  - 群聊对话映射一个 MausBot 频道；
  - 管理员作为频道默认响应者，其他 Agent 为成员；
  - 用户消息发到频道，管理员分解任务并协调成员；
  - 频道消息同步回本仓库群聊对话，保留发言 Agent 身份、顺序与图标。
- 群聊在侧栏显示群聊图标/成员摘要；普通对话显示单 Agent 图标。两类对话在同一列表可区分并按更新时间排序。
- 若 MausBot 版本不支持某个群聊能力，失败时返回可读原因，不伪造群聊成功。

## 3. 宿主改动边界

- 新增通用会话元数据：对话类型（普通/群聊）、Agent 标识、群成员与管理员标识；不再用实例级 `defaultHarnessId` 代替对话归属。
- 新增通用 Agent 来源与选择能力，供 MausBot 和其他外部 Agent 复用；不把 Codex/Claude Code/OpenCode 判断写死在 MausBot 插件里。
- 复用现有 MCP 服务、Task 执行作用域、审批、日志与持久化；不修改 `app.ts` / `worker.ts` 的装配方式。
- 数据变更需要前向数据库迁移、索引与回滚安全校验；旧对话没有 Agent 归属时按默认内置引擎显示。

## 4. 文件与职责

```
plugins/mausbot/
├── package.json
├── cordis.patch.yml
├── index.js              // 仅保留 MCP 声明所需的薄入口；不再做令牌表单
├── mcp.json              // 全部 20 个工具对应的官方 MCP server
├── assets/icon.svg
├── skills/mausbot-team/SKILL.md
└── README.md
```

- 服务端：`apps/server/src/features/mausbot/` 只负责自动发现、Bot→Agent 映射、消息发送与频道同步。
- 会话/侧栏：通用 Agent 标识与群聊元数据通过 shared 契约与 code-ui 投影进入任务列表。
- 前端：主输入框 Agent 选择器、侧栏普通/群聊图标、群聊创建与消息展示。

## 5. 验证

- 工具：真实私有 MausBot MCP 握手，`tools/list` 返回全部 20 个工具；逐一验证工具注册、参数映射与错误原因。
- 自动发现：MausBot 未启动时不显示 Agent；启动后无需侧栏配置即出现在线 Agent；停止后移除。
- 主输入框：切换 Codex/Claude Code/OpenCode 等 Agent 后，当前对话使用对应 Agent；新对话不串用旧对话 Agent；每个对话在侧栏显示正确图标。
- 群聊：创建群聊、指定管理员、多个 Agent 完成任务；消息回到群聊并显示正确 Agent 身份/图标；普通对话与群聊在侧栏可区分。
- 门禁：`pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm test:docs`；改动共享接口时运行 `pnpm api:spec`。

## 6. 待确认

1. 群聊是只映射 MausBot 原生频道，还是需要本仓库自己维护一套跨 MausBot 的群聊编排；本版优先复用 MausBot 频道。
2. 非 MausBot 直连的本机 Codex/Claude Code/OpenCode CLI 是否需要单独接入；若需要，需要提供各自启动方式，这会作为独立 Agent Provider 追加。
3. 群聊创建入口放在主输入框 Agent 选择器旁，还是侧栏会话列表；本版默认放在侧栏新建入口。
