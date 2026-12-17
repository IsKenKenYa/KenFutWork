# KenFutCanvas 架构与实施规划

> **角色：实施方案。** 本文面向 KenFutWork 下一代多模态节点工作流画布（KenFutCanvas），定义独立 MIT 分发包的边界、宿主适配器接口、三份上游 MIT 参考项目的对比结论、开源许可核查清单，以及四阶段交付路线与验证门禁。服务端的上下文键清单与扩展点权威定义见 [改造计划](改造计划.md)，多端存储与能力缝见 [多端产品设计](多端产品设计.md)，第三方许可与分发归属见 [THIRD-PARTY-NOTICES](../../legal/THIRD-PARTY-NOTICES.md)。

---

## 1. 目标与设计原则

KenFutCanvas 用于替代现有基于 Excalidraw 的画布编辑器，提供面向图像、视频、音频、文本与三维预演的多模态节点编排画布，同时保持以下边界：

1. **独立 MIT 包洁净度**：核心画布包 `packages/kenfut-canvas` 与三维预演子包 `packages/kenfut-canvas-previs3d` 均以 MIT 许可独立维护，零引入 `@kenfutwork/shared`、`apps/server`、`apps/web`、PostgreSQL、PGMQ 或任何 GPL 模块，可单独在社区版（GPL-3.0-only）与商业版（`DEC-24`）之间复用。
2. **宿主接口倒置**：画布内所有持久存储、资产文件读写、模型目录、异步生成任务、文本辅助及可选媒体处理能力，一律经 `KenFutCanvasHostAdapter` 由宿主注入，画布内核不直接请求特定后端路由。
3. **单焦点双态与大画布性能**：未选中节点只渲染轻量媒体壳与端口；仅当前聚焦节点挂载完整交互面板、提示词编辑器与参数控件，保障百节点级画布流畅拖拽与缩放。
4. **内容与文件分离**：画布 JSON 仅保存图结构、节点参数与资产引用；原始图像、遮罩、音频与视频统一存放于节点资产目录（KenFutWork 宿主映射为 `.assets/<nodeId>/`），不将大体积二进制内嵌进画布 JSON。

---

## 2. 上游参考项目对比与许可核查

### 2.1 上游许可核查

三份参考仓库均位于 `/Volumes/FanXiangMac/MyOpenSource/ReferencesOpenProject/`，已完成只读源码核验与根级 `LICENSE` 文件检查，全部为 MIT 许可，仅作设计模式与交互结构参考，不直接复制源码进入产品：

| 参考项目 | 仓库来源 | 许可类型 | 版权声明 |
| --- | --- | --- | --- |
| `node-banana` | `https://github.com/shrimbly/node-banana.git`（浅克隆） | MIT License | `Copyright (c) 2026 William Falloon` |
| `TapCanvas` | `https://github.com/anymouschina/TapCanvas.git`（浅克隆） | MIT License | `Copyright (c) 2025 Beq` |
| `toonflow-app` | 本地既有副本 `toonflow-app` | MIT License | `Copyright (c) 2026 HBAI-Ltd` |

### 2.2 五维度源码对比结论

| 对比维度 | `node-banana` | `TapCanvas` | `toonflow-app` | KenFutCanvas 吸收方案 |
| --- | --- | --- | --- | --- |
| **节点 Schema 与类型化端口** | `NodeType` 枚举覆盖 28 类节点；`HandleType`（`image`/`text`/`audio`/`video`/`3d`/`easeCurve`）与 `SocketSpec`；支持按模型 `inputSchema` 动态派生 `image-N` 端口；SVG 凸起端口随连接状态变色。 | `TaskNodeSchemaKernel` 将 `kind` 映射到 `coreType`、`features[]` 与 `handles`；边对象携带关系语义（如 `executionRole: "reference_only"`）。 | `NodeDataType`（`STRING`/`IMAGE`/`MASK`/`VIDEO`/`AUDIO`/`FILE`/`MODEL`/`*` 等）；`isTypeCompatible()` 与 `validateConnection()` 统一校验连线兼容性；`isNodeOutput()` 运行时校验输出载荷。 | 采用强类型端口矩阵（`image`/`mask`/`video`/`audio`/`text`/`3d`/`file`/`*`），结合 `isTypeCompatible()` 连线预检与动态端口派生，支持引用专用边标识。 |
| **双态图像/视频卡片交互** | `NodeShell` + `ControlsCard`：媒体视口与底部 28px 摘要条分离，点击摘要条通过 `grid-template-rows: 0fr -> 1fr` 展开参数区；拖拽时底部卡片采用 RAF 阻尼跟随。 | `TaskNodeCard` 采用单焦点懒挂载：非聚焦节点仅渲染轻量 `WorkflowNodeSkeleton`（缩略图 + 端口 + 状态徽标），仅唯一聚焦节点通过 `React.lazy` 挂载完整编辑器。 | `nodeSkeleton.vue` 仅在 `node.selected` 时挂载顶部浮动工具栏（局部重绘/打光/切图/历史）与底部提示词参数卡，未选中时保持紧凑纯预览。 | 结合 `TapCanvas` 单焦点懒挂载与 `node-banana` 分离式摘要控件条：非聚焦节点仅渲染轻量壳；选中后按需挂载底部参数条、历史轮播与顶部工具栏。 |
| **`@` 引用输入、自动连线与排序** | `PromptConstructorNode` 通过 `usePromptAutocomplete` 对已连线上游文本节点提供 `@varName` 补全，不自动创建画布连线。 | `PromptSection`（富文本 `data-mention` 芯片）配合 `AssetMentionPanel`：选中未连线节点时自动调用 `onConnect()` 补齐连线；顺序由 `upstreamReferenceOrder` 与拖拽条维护。 | `useNodeReferences` 配合 `x-sender` 支持 `@` 触发：已连线节点直接插入 `{{ref N}}` 芯片，未连线节点由 `selectMaterialReference()` 自动 `addEdges` 后插入 `{{ref N}}`；顺序存入 `referenceOrder`。 | 在提示词输入框输入 `@` 时列出已连线节点、画布内其他节点与素材库条目；选中未连线画布节点时自动建立类型匹配连线，按 `referenceOrder` 编号为 `{{ref N}}` 并支持拖拽重排。 |
| **局部遮罩与编号标注层** | `AnnotationModal` 基于 `react-konva`（`Stage`/`Layer`/`Rect`/`Ellipse`/`Arrow`/`Line`/`Text`/`Transformer`），在捕获阶段拦截 `Delete`/`Undo` 快捷键并支持 `outputImage` 合成导出。 | `useFabricDrawEngine` 基于 `fabric` v6 提供 `annotation` 与 `mask` 双模式（`transparent-is-edit`），确认后自动在右侧创建 `imageEdit` 节点并连线。 | `imageEditor.vue` 基于原生 `<canvas>` 提供 `inpaint` 与 `mark` 双模式，保存时直接生成下游重绘节点或标记产物。 | 统一采用 `react-konva` + `konva` 双模式浮层：1）**局部遮罩模式**：绘制区域并导出黑白/Alpha 遮罩图至资产目录，自动创建并连接下游图像编辑节点；2）**编号标注模式**：支持 `[1]`、`[2]` 圆圈编号徽标与箭头/框选矢量标注，保留可编辑 JSON 与合成预览图。 |
| **Agent `nodeTools` 发现与画布协议** | `definitions.ts` 提供 `get_workflow`、`describe_node_types`、`search_models`、`create_workflow`、`edit_workflow`、`arrange_workflow`、`run_workflow` 等批处理操作。 | `BatchBuffer` 按 `batchUlid` 缓冲 `add_node`/`connect_edge`/`set_param`/`link_existing_asset`，提交时按类型分列布局。 | 分为图级工具（分页检索、节点读写、连线、整理、聚焦）与节点级动态函数：节点通过 `nodeTools.register()` 注册带 Zod 参数定义的 `node:<name>`，Agent 先调 `getNodeTools` 发现再调 `nodeTools` 执行。 | 结合两层协议：图级原子批处理操作（含分列/DAG 自动排布与 64 KiB 分页读取）与每节点可扩展的 `nodeTools` 注册表，由宿主桥接给 KenFutWork Agent 运行时。 |

---

## 3. 独立 MIT 分包边界

仓库 `packages/` 新增两个独立的 MIT 包：

```mermaid
graph TB
    subgraph MIT["独立 MIT 分发包（零宿主业务依赖）"]
        CORE["packages/kenfut-canvas<br/>React Flow 内核 · 9 类双态节点 · Konva 遮罩与标注 · @引用 · nodeTools 注册表"]
        PREVIS["packages/kenfut-canvas-previs3d<br/>Three.js + SunCalc 三维预演场节点插件"]
        PREVIS --> CORE
    end
    subgraph HOST["KenFutWork 宿主层（GPL-3.0 / 商业版装配）"]
        SHARED["packages/shared<br/>canvasContentSchema / HTTP / OpenAPI 扩展"]
        WEB["apps/web<br/>KenFutCanvasHostAdapter 浏览器实现与工作台挂载"]
        SERVER["apps/server<br/>canvases 服务 · .assets/<nodeId>/ · media-drivers · media-process"]
        WEB --> CORE
        WEB --> PREVIS
        WEB --> SHARED
        SERVER --> SHARED
    end
```

### 3.1 包边界硬约束

1. **允许的依赖**：
   - `packages/kenfut-canvas` 仅可依赖 React 19（peerDependency）、`@xyflow/react`、`@dagrejs/dagre`、`react-konva`、`konva`、`wavesurfer.js`、`zustand`、`immer`、`zod` 及常规无传染性图标/样式工具。
   - `packages/kenfut-canvas-previs3d` 仅可依赖 `packages/kenfut-canvas`、React 19、`three`、`suncalc` 与 `zod`。
2. **禁止的依赖**：两个包内任何源文件均不得出现 `@kenfutwork/shared`、`@kenfutwork/server`、`apps/server`、`apps/web`、`pg`、`pgmq`、`@zcode/*` 或任何 GPL 依赖（如 `ffmpeg-static`）。
3. **许可文件自包含**：每个包根目录下均放置独立的 `package.json`（`"license": "MIT"`）与 `LICENSE`（MIT 全文），并在仓库 [THIRD-PARTY-NOTICES](../../legal/THIRD-PARTY-NOTICES.md) 登记新增运行时组件许可。

---

## 4. `KenFutCanvasHostAdapter` 宿主接口定义

`packages/kenfut-canvas` 通过 React Context 接收宿主注入的 `KenFutCanvasHostAdapter` 实例。所有方法支持 `AbortSignal`，出错时按 Fail-Fast 原则直接抛出可识别的 `CanvasHostError`，不在内核内静默回退。

```ts
export interface KenFutCanvasHostAdapter {
  /** 图文档持久化：携带 SHA-256 修订号执行乐观并发控制（CAS） */
  storage: {
    loadGraph(canvasId: string, signal?: AbortSignal): Promise<{
      document: CanvasGraphDocument;
      revision: string;
    }>;
    saveGraph(input: {
      canvasId: string;
      document: CanvasGraphDocument;
      expectedRevision: string;
      signal?: AbortSignal;
    }): Promise<{ revision: string }>;
  };

  /** 节点级资产文件管理：与画布 JSON 分离存储，宿主落到 .assets/<nodeId>/ */
  assets: {
    uploadNodeAsset(input: {
      canvasId: string;
      nodeId: string;
      fileName: string;
      mimeType: string;
      bytes: Uint8Array | Blob;
      role?: "output" | "input" | "mask" | "annotation";
      signal?: AbortSignal;
    }): Promise<CanvasAssetRef>;
    resolveAssetUrl(ref: CanvasAssetRef, signal?: AbortSignal): Promise<string>;
    listNodeAssets(
      canvasId: string,
      nodeId: string,
      mediaKind?: "image" | "video" | "audio" | "3d" | "file",
      signal?: AbortSignal,
    ): Promise<CanvasAssetHistoryItem[]>;
    deleteNodeAssets(canvasId: string, nodeId: string, signal?: AbortSignal): Promise<void>;
    pickLibraryAsset?(kind: "image" | "video" | "audio", signal?: AbortSignal): Promise<CanvasAssetRef | null>;
  };

  /** BYOK 模型目录与动态参数 Schema 查询 */
  models: {
    listModels(kind: "text" | "image" | "video" | "audio" | "3d", signal?: AbortSignal): Promise<CanvasModelDescriptor[]>;
    getModelSchema?(providerId: string, modelId: string, signal?: AbortSignal): Promise<CanvasModelParameterSchema | null>;
  };

  /** 异步媒体/模型生成任务通道（对应宿主持久 Job 与可恢复句柄） */
  generation: {
    submit(request: CanvasGenerationRequest, signal?: AbortSignal): Promise<{ jobId: string; status: "queued" | "running" | "succeeded"; outputs?: CanvasAssetRef[] }>;
    query(jobId: string, signal?: AbortSignal): Promise<CanvasGenerationStatus>;
    cancel(jobId: string, signal?: AbortSignal): Promise<void>;
  };

  /** 可选文本/多模态提示辅助能力（提示词润色、视觉反推等） */
  aiText?: {
    complete(input: {
      modelKey?: string;
      systemPrompt?: string;
      prompt: string;
      images?: CanvasAssetRef[];
      signal?: AbortSignal;
    }): Promise<{ text: string }>;
  };

  /** 可选服务端媒体处理能力（由宿主 media-process 插件提供，缺省时禁用对应本地处理按钮） */
  mediaProcess?: {
    getCapabilities(signal?: AbortSignal): Promise<{ available: boolean; reason?: string }>;
    extractFrame(input: { asset: CanvasAssetRef; mode: "first" | "last" | "timestamp"; timestampSec?: number; nodeId: string; signal?: AbortSignal }): Promise<CanvasAssetRef>;
    detectScenes(input: { asset: CanvasAssetRef; nodeId: string; threshold?: number; minSceneSeconds?: number; signal?: AbortSignal }): Promise<{ scenes: Array<{ startSec: number; endSec: number; keyframe: CanvasAssetRef }> }>;
    trimAndConcat(input: { clips: Array<{ asset: CanvasAssetRef; startSec: number; endSec: number }>; nodeId: string; signal?: AbortSignal }): Promise<CanvasAssetRef>;
    extractAudio(input: { asset: CanvasAssetRef; nodeId: string; signal?: AbortSignal }): Promise<CanvasAssetRef>;
  };
}
```

### 接口边界说明

1. `storage.saveGraph` 必须传递 `expectedRevision`，避免旧页面或迟到回调覆盖新基线（与 KenFutWork 既有 `CanvasFileStore` 一致）。
2. `assets.uploadNodeAsset` 返回受控引用 `CanvasAssetRef`（含 `assetId` / 相对路径 / `mimeType` / `sizeBytes`），画布 JSON 不直接保存 Base64 或大文件字节。
3. `mediaProcess` 为可选能力：宿主未检测到系统 `ffmpeg` 时，`getCapabilities()` 返回 `{ available: false, reason }`，界面按真实状态禁用对应按钮，不伪造成功或捆绑 GPL 二进制。

---

## 5. 开源组件与许可核查表

以下全部依赖均已核对 SPDX 许可标识，无 GPL/AGPL 传染性风险：

| 组件名称 | 用途定位 | 所在包 | 核验许可 | 核验依据 |
| --- | --- | --- | --- | --- |
| `@xyflow/react` | 节点图渲染、缩放平移、手柄连线与视口管理 | `packages/kenfut-canvas` | `MIT` | `npm view @xyflow/react license` 与 `node-banana`/`TapCanvas` 一致 |
| `@dagrejs/dagre` | 有向无环图（DAG）自动排版布局 | `packages/kenfut-canvas` | `MIT` | `npm view @dagrejs/dagre license` |
| `react-konva` | React 声明式 Canvas 局部遮罩与编号标注交互层 | `packages/kenfut-canvas` | `MIT` | `npm view react-konva license` |
| `konva` | 底层 2D 矢量绘图与位图合成导出引擎 | `packages/kenfut-canvas` | `MIT` | `npm view konva license` |
| `wavesurfer.js` | 音频节点波形渲染与拖动定位播放 | `packages/kenfut-canvas` | `BSD-3-Clause` | `npm view wavesurfer.js license` |
| `zustand` | 画布状态、焦点节点索引与选择状态管理 | `packages/kenfut-canvas` | `MIT` | `npm view zustand license` |
| `immer` | 节点图不可变更新与撤销/重做历史快照 | `packages/kenfut-canvas` | `MIT` | `npm view immer license` |
| `zod` | 节点 Schema、端口校验、宿主接口与 `nodeTools` 参数定义 | `packages/kenfut-canvas`、`previs3d` | `MIT` | `npm view zod license` |
| `three` | 三维预演场节点渲染、机位控制与灯光视口 | `packages/kenfut-canvas-previs3d` | `MIT` | `npm view three license` |
| `suncalc` | 三维预演太阳高度角/方位角计算（日照时间模拟） | `packages/kenfut-canvas-previs3d` | `BSD-2-Clause` | 上游 `mourner/suncalc` 仓库 `LICENSE`（npm 包清单未声明 `license` 字段） |

---

## 6. 四阶段架构与交付计划

### Stage 1：画布内核（`packages/kenfut-canvas` 基础层）

- **范围**：建立独立 MIT 包脚手架（`package.json`、`LICENSE`、`tsconfig.json`、`vitest.config.ts`）；定义节点图数据结构（`CanvasGraphDocument`）、9 类节点核心枚举与类型化端口校验（`isTypeCompatible`、`validateConnection`）；构建 Zustand + Immer 状态库（含撤销/重做历史、单焦点追踪 `focusedNodeId`）；定义 `KenFutCanvasHostAdapter` 与 React Context；实现 `BaseNodeShell`（端口渲染、悬停标签、双态摘要条容器、单焦点懒挂载边界）、`@dagrejs/dagre` 自动排列、`nodeTools` 节点函数注册表与画布级图操作引擎。
- **验收标准**：内核单测覆盖端口兼容校验、环路防御、撤销/重做、`nodeTools` 注册与注销、纯内存 `HostAdapter` 桩跑通图增删改连线与自动排布，且包内零 KenFutWork 内部导入。

### Stage 2：9 类双态节点 + Konva 遮罩标注 + `@` 引用输入

- **范围**：在 `packages/kenfut-canvas` 中实现全部 9 类生产节点：
  1. `TextNode`（富文本/Markdown 预览、编辑弹窗、文本模型生成）
  2. `ImageNode`（静态图像输入/预览、替换、Konva 局部遮罩与编号标注入口）
  3. `ImageGenNode`（双态生图卡、历史轮播、模型与比例/分辨率参数条）
  4. `VideoNode`（视频预览、首/尾/当前帧截取、片段选择）
  5. `VideoGenNode`（双态生视频卡、首尾帧/参考图排序、时长与画幅控制）
  6. `AudioNode`（`wavesurfer.js` 波形播放、音频输入与剪辑入口）
  7. `AudioGenNode`（语音/音效/配乐生成、语速与格式参数）
  8. `FrameAnalysisNode`（关键帧提取、镜头切分展示与视觉分析报告）
  9. `GroupNode`（可命名、可着色、可折叠阶段分组容器与一键批排布）
- **交互能力**：
  - `@` 引用提示词输入组件：支持枚举已连线节点、画布未连线节点与素材库条目；选中未连线节点时自动补全画布连线，按 `referenceOrder` 编号为 `{{ref N}}` 并支持芯片预览与拖拽排序。
  - `react-konva` 双模式浮层：局部遮罩模式（画笔/橡皮擦导出蒙版 PNG，一键创建下游编辑节点）；编号标注模式（`[1]`、`[2]` 徽标 + 矩形/圆圈/箭头/文字，保存可编辑矢量与合成参考图）。
- **验收标准**：JSdom + React Testing Library 覆盖双态展开/折叠、单焦点卸载、`@` 自动连线与 `{{ref N}}` 编号更新、Konva 遮罩与标注状态同步、9 类节点渲染与交互测试全绿。

### Stage 3：服务端 `.assets/<nodeId>/` 资产分离 + Shared 接口 + Web 宿主替换 Excalidraw

- **范围**：
  - **Shared 扩展（`packages/shared`）**：扩充 `canvasContentSchema` 兼容节点图结构或显式版本标识；新增节点资产上传/列表/删除与画布节点工具执行相关 Zod 接口，同步 `apps/server/src/openapi/registry.ts`（中文注释）与 `pnpm api:spec`。
  - **服务端升级（`apps/server/src/features/canvas/`）**：在 `.kenfutwork/canvases/<canvasId>.assets/<nodeId>/` 下管理节点二进制资产（路径穿越防护、`realpath` 校验、SHA-256 修订与 Task 执行作用域沿用）；升级 `inspect_canvas` / `manipulate_canvas` / `screenshot_canvas` 工具，并接入 `nodeTools` 发现与调起（支持 Design 模式与现有 Task/Goal 证据验证）。
  - **Web 宿主集成与旧画布退役（`apps/web`）**：编写 `KenFutCanvasHostAdapter` 浏览器实现对接服务端 HTTP/WS 与 BYOK 模型目录；通过 `CanvasDocumentView.tsx` 的 `InlineCanvasRendererProvider` 挂载 `KenFutCanvas`；移除 `@excalidraw/excalidraw` 及旧版 Excalidraw 编辑器、预览器与过渡桥接代码，保留单壳内 `SessionPane`、文档标签与视口状态不变量。
- **验收标准**：OpenAPI 对账通过；服务端文件读写边界、并发冲突（409）与取消/删除后迟到请求单测通过；Web 端画布组件与宿主切换测试通过；`@excalidraw/excalidraw` 依赖清理完成。

### Stage 4：执行桥接（`comfyui` + `media-drivers`）+ 可选 FFmpeg `media-process` 插件 + `previs3d` 子包

- **范围**：
  - **执行桥接**：将 `apps/server/src/features/media-drivers/`（已安装驱动文件）与 ComfyUI API 工作流桥接到 `KenFutCanvasHostAdapter.generation` 与动态端口派生，支持 Comfy 工作流导入与多输出节点。
  - **可选 `media-process` 插件（`apps/server/src/features/media-process/`）**：动态探测系统 `ffmpeg` / `ffprobe`（支持 `KENFUTWORK_FFMPEG_PATH` / `KENFUTWORK_FFPROBE_PATH`），严禁捆绑 GPL `ffmpeg-static`；提供首尾/指定帧截取（`extract-frame`）、镜头切换检测（`scene-detect`）、安全裁剪拼接（`clip`）与音轨分离（`extract-audio`）端点与 Agent 工具，路径严格受授权目录限制。
  - **三维预演子包（`packages/kenfut-canvas-previs3d`）**：基于 `three` 与 `suncalc` 实现三维预演节点插件（场景搭建、机位/焦距调节、时间与太阳光照角度模拟、关键帧渲染截图输出至下游 `ImageGenNode` / `VideoGenNode`）。
- **验收标准**：`media-process` 路径穿越拦截、缺省二进制 Fail-Fast、参数构建与条件真实 `ffmpeg` 冒烟测试通过；`previs3d` 包通过 MIT 洁净度检查与场景序列化单测；全仓交付门禁全绿。

---

## 7. 验证门禁与交付收口要求

各阶段合入与最终收口必须依次执行以下仓库门禁（严格串行运行包级测试，禁止并行启动多个 vitest 实例）：

| 门禁命令 | 检验内容 | 触发时机 |
| --- | --- | --- |
| `pnpm test:docs` | 校验文档相对链接、锚点、决策 ID 登记、文档地图入图及 `ctx key` 表唯一性 | 任何 `docs/` 改动 |
| `pnpm api:spec` 与 `node --test tests/api-spec-consistency.test.mjs` | 生成 `docs/api/openapi.json` 并校验路由表、中文描述与 schema 一致性 | 任何服务端路由或 `packages/shared` 改动 |
| `pnpm typecheck --force` | 全仓强制无缓存 TypeScript 类型检查 | 阶段交付与合入前 |
| `pnpm lint` | Biome 2 格式化与静态代码规范检查 | 阶段交付与合入前 |
| `pnpm test:workspace` 与 `pnpm exec turbo run test --concurrency=1` | 仓库级结构门禁与全包串行单元测试 | 阶段交付与合入前 |
| `pnpm build` | 全包编译构建（含 `shared`、`ui`、`web`、`server` 验证） | 最终交付验收 |

**额外独立性核查**：每次变更 `packages/kenfut-canvas` 或 `packages/kenfut-canvas-previs3d` 后，须显式核验包内 `LICENSE` 存在且无 `@kenfutwork/shared`、`apps/server`、Postgres/PGMQ 或 GPL 模块导入。
