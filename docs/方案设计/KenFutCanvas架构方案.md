# KenFutCanvas 架构与实施规划

> **角色：实施方案。** 本文面向 KenFutWork 下一代多模态节点工作流画布（KenFutCanvas），定义独立 MIT 分发包的边界、宿主适配器接口、三份上游 MIT 参考项目的对比结论、开源许可核查清单，以及四阶段交付路线与验证门禁。服务端的上下文键清单与扩展点权威定义见 [改造计划](改造计划.md)，多端存储与能力缝见 [多端产品设计](多端产品设计.md)，第三方许可与分发归属见 [THIRD-PARTY-NOTICES](../../legal/THIRD-PARTY-NOTICES.md)。

---

## 1. 目标与设计原则

KenFutCanvas 用于替代现有基于 Excalidraw 的画布编辑器，提供面向图像、视频、音频、文本与三维预演的多模态节点编排画布，同时保持以下边界：

1. **独立 MIT 包洁净度**：核心画布包 `packages/kenfut-canvas` 与三维预演子包 `packages/kenfut-canvas-previs3d` 均以 MIT 许可独立维护，零引入 `@kenfutwork/shared`、`apps/server`、`apps/web`、PostgreSQL、PGMQ 或任何 GPL 模块，可单独在社区版（GPL-3.0-only）与商业版（`DEC-24`）之间复用。
2. **宿主接口倒置**：画布内所有持久存储、资产文件读写、模型目录、异步生成任务、文本辅助及可选媒体处理能力，一律经 `KenFutCanvasHostAdapter` 由宿主注入，画布内核不直接请求特定后端路由。
3. **单焦点双态与大画布性能**：`createCanvasStore()` 维护唯一 `focusedNodeId`（节点删除时自动清空）；未聚焦节点只渲染轻量媒体壳与端口，仅当前聚焦节点或显式设置 `data.expanded` 的节点挂载完整交互面板、提示词编辑器与参数控件（`NodeShell` 与 `Previs3DNodeCard` 统一按 `data.expanded ?? focusedNodeId === id` 计算展开态），保障百节点级画布流畅拖拽与缩放。
4. **内容与文件分离及旧格式拒绝**：画布 JSON 仅保存图结构、节点参数与资产引用；原始图像、遮罩、音频与视频统一存放于节点资产目录（KenFutWork 宿主映射为 `.kenfutwork/canvases/<canvasId>.assets/<nodeId>/`），不将大体积二进制内嵌进画布 JSON。因项目尚无已发布正式用户，服务端与 `packages/shared` 明确不提供旧版 Excalidraw JSON 转换或兼容层；`canvasContentSchema` 仅接受 `schemaVersion: 1` 的 `CanvasDocument`，读取或保存遇到旧格式时直接 Fail-Fast 返回 `CanvasFileStoreError("invalid_content")`（HTTP 400）。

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
| **局部遮罩与编号标注层** | `AnnotationModal` 基于 `react-konva`（`Stage`/`Layer`/`Rect`/`Ellipse`/`Arrow`/`Line`/`Text`/`Transformer`），在捕获阶段拦截 `Delete`/`Undo` 快捷键并支持 `outputImage` 合成导出。 | `useFabricDrawEngine` 基于 `fabric` v6 提供 `annotation` 与 `mask` 双模式（`transparent-is-edit`），确认后自动在右侧创建 `imageEdit` 节点并连线。 | `imageEditor.vue` 基于原生 `<canvas>` 提供 `inpaint` 与 `mark` 双模式，保存时直接生成下游重绘节点或标记产物。 | 统一采用 `react-konva` + `konva` 的 `ImageMaskEditor` 双模式浮层（不含未实现的裁剪 `crop` 模式）：1）**局部遮罩模式（`mask`）**：画笔与橡皮擦绘制区域并导出黑白/Alpha 遮罩 PNG 至资产目录，自动创建并连接下游图像编辑节点；2）**编号标注模式（`annotate`）**：支持 `callout` 圆圈编号（`[1]`、`[2]`）、`arrow` 箭头与 `text` 文字矢量标注，保留可编辑 JSON 与合成预览图。 |
| **Agent `nodeTools` 发现与画布协议** | `definitions.ts` 提供 `get_workflow`、`describe_node_types`、`search_models`、`create_workflow`、`edit_workflow`、`arrange_workflow`、`run_workflow` 等批处理操作。 | `BatchBuffer` 按 `batchUlid` 缓冲 `add_node`/`connect_edge`/`set_param`/`link_existing_asset`，提交时按类型分列布局。 | 分为图级工具（分页检索、节点读写、连线、整理、聚焦）与节点级动态函数：节点通过 `nodeTools.register()` 注册带 Zod 参数定义的 `node:<name>`，Agent 先调 `getNodeTools` 发现再调 `nodeTools` 执行。 | 结合两层协议：图级原子批处理操作（含分列/DAG 自动排布与 64 KiB 分页读取）与每节点可扩展的 `nodeTools` 注册表，由宿主桥接给 KenFutWork Agent 运行时。 |

---

## 3. 独立 MIT 分包边界

仓库 `packages/` 新增两个独立的 MIT 包：

```mermaid
graph TB
    subgraph MIT["独立 MIT 分发包（零宿主业务依赖）"]
        CORE["packages/kenfut-canvas<br/>React Flow 内核 · 10 类内置双态节点 · Konva 遮罩与标注 · @引用 · nodeTools 注册表"]
        PREVIS["packages/kenfut-canvas-previs3d<br/>Three.js + SunCalc 三维预演场节点插件与 EDL 导出"]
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
   - `packages/kenfut-canvas` 仅可依赖 React 19（peerDependency）、`@xyflow/react`、`@dagrejs/dagre`、`react-konva`、`konva`、`wavesurfer.js`、`zustand`、`immer`、`zod` 及 `lucide-react` 等常规无传染性图标/样式工具。
   - `packages/kenfut-canvas-previs3d` 仅可依赖 `packages/kenfut-canvas`（peerDependency）、`@xyflow/react`（peerDependency）、React 19（peerDependency）、`three`、`suncalc`、`zod` 与 `lucide-react`。
2. **禁止的依赖**：两个包内任何源文件均不得出现 `@kenfutwork/shared`、`@kenfutwork/server`、`apps/server`、`apps/web`、`pg`、`pgmq`、`@zcode/*` 或任何 GPL 依赖（如 `ffmpeg-static`）。
3. **许可文件自包含**：每个包根目录下均放置独立的 `package.json`（`"license": "MIT"`）与 `LICENSE`（MIT 全文），并在仓库 [THIRD-PARTY-NOTICES](../../legal/THIRD-PARTY-NOTICES.md) 登记新增运行时组件许可。

---

## 4. `KenFutCanvasHostAdapter` 宿主接口定义

`packages/kenfut-canvas` 通过 React Context 接收宿主注入的 `KenFutCanvasHostAdapter` 实例。所有方法支持 `AbortSignal`，出错时按 Fail-Fast 原则直接抛出可识别的 `CanvasHostError`，不在内核内静默回退。

```ts
export interface KenFutCanvasHostAdapter {
  /** 图文档持久化：携带 expectedRevision 与 AbortSignal 执行乐观并发控制（CAS） */
  storage: {
    loadDocument(canvasId: string, options?: { signal?: AbortSignal }): Promise<CanvasDocument | null>;
    saveDocument(canvasId: string, doc: CanvasDocument, options?: { expectedRevision?: string; signal?: AbortSignal }): Promise<void>;
    loadGraph?(canvasId: string, options?: { signal?: AbortSignal }): Promise<{ document: CanvasDocument; revision?: string } | null>;
    saveGraph?(canvasId: string, doc: CanvasDocument, options?: { expectedRevision?: string; signal?: AbortSignal }): Promise<{ revision?: string }>;
  };

  /** 节点级资产文件管理：与画布 JSON 分离存储，宿主保存至 .assets/<nodeId>/ */
  assets: {
    uploadAsset(input: {
      canvasId: string;
      nodeId: string;
      fileName: string;
      mimeType: string;
      data: Blob | Uint8Array | string;
    }): Promise<CanvasAssetDescriptor>;
    resolveAssetUrl(assetId: string): Promise<string>;
    deleteAsset?(assetId: string): Promise<void>;
    listNodeAssets?(canvasId: string, nodeId: string): Promise<CanvasAssetDescriptor[]>;
    deleteNodeAsset?(canvasId: string, nodeId: string, assetName: string): Promise<void>;
    listLibraryAssets?(): Promise<CanvasAssetDescriptor[]>;
  };

  /** BYOK 与已启用媒体驱动模型目录及动态参数 Schema 查询 */
  models: {
    listModels(modality?: CanvasModality): Promise<CanvasModelDescriptor[]>;
    getModelSchema?(modelId: string): Promise<Record<string, unknown> | null>;
  };

  /** 异步媒体/模型生成任务通道（支持遮罩 maskUrl 与 mediaDriverId/driverParameters） */
  generation: {
    submitGeneration(input: GenerationSubmitInput): Promise<{ jobId: string }>;
    getGenerationStatus(jobId: string): Promise<GenerationJobStatus>;
    cancelGeneration?(jobId: string): Promise<void>;
    subscribeGeneration?(jobId: string, onEvent: (status: GenerationJobStatus) => void): () => void;
  };

  /** 可选文本/多模态提示辅助能力（提示词润色、视觉反推等） */
  aiText?: {
    complete(input: {
      prompt: string;
      systemPrompt?: string;
      modelId?: string;
      images?: string[];
      signal?: AbortSignal;
    }): Promise<{ text: string }>;
  };

  /** 可选服务端媒体处理能力（由宿主 media-process 插件提供，缺省时禁用对应本地处理按钮） */
  mediaProcess?: {
    getCapabilities?(): Promise<{ available: boolean; ffmpeg?: boolean; ffprobe?: boolean; operations?: string[] }>;
    extractFrame?(input: { sourceUrl: string; timestampSec?: number; position?: "first" | "last" | "timestamp" }): Promise<CanvasAssetDescriptor>;
    detectScenes?(input: { sourceUrl: string; threshold?: number }): Promise<Array<{ startSec: number; endSec: number; keyframeUrl?: string }>>;
    extractAudio?(input: { sourceUrl: string }): Promise<CanvasAssetDescriptor>;
    trimAndConcat?(input: { clips: Array<{ sourceUrl: string; startSec?: number; endSec?: number }>; outputFileName?: string }): Promise<CanvasAssetDescriptor>;
  };
}
```

### 接口边界说明

1. `storage.saveGraph` 与 `saveDocument` 支持传入 `expectedRevision` 与 `AbortSignal`，避免旧页面或迟到回调覆盖新基线（与 KenFutWork 既有 `CanvasFileStore` 一致）。
2. `assets.uploadAsset` 返回受控描述符 `CanvasAssetDescriptor`（含编码 `nodeId/assetName` 的 `assetId` / 路由 `url` / `mimeType` / 尺寸与字节数），画布 JSON 不直接保存 Base64 或大文件字节；`resolveAssetUrl` 在页面刷新缓存未命中时仍可还原真实资产路由。
3. `mediaProcess` 为可选能力：宿主未检测到系统 `ffmpeg` 时，`getCapabilities()` 返回 `{ available: false }`，界面按真实状态禁用对应按钮，不伪造成功或捆绑 GPL 二进制。

---

## 5. 开源组件与许可核查表

以下全部依赖均已核对 SPDX 许可标识，无 GPL/AGPL 传染性风险：

| 组件名称 | 用途定位 | 所在包 | 核验许可 | 核验依据 |
| --- | --- | --- | --- | --- |
| `@xyflow/react` | 节点图渲染、缩放平移、手柄连线与视口管理 | `packages/kenfut-canvas`、`previs3d`（peerDependency） | `MIT` | `npm view @xyflow/react license` 与 `node-banana`/`TapCanvas` 一致 |
| `@dagrejs/dagre` | 有向无环图（DAG）自动排版布局 | `packages/kenfut-canvas` | `MIT` | `npm view @dagrejs/dagre license` |
| `react-konva` | React 声明式 Canvas 局部遮罩与编号标注交互层 | `packages/kenfut-canvas` | `MIT` | `npm view react-konva license` |
| `konva` | 底层 2D 矢量绘图与位图合成导出引擎 | `packages/kenfut-canvas` | `MIT` | `npm view konva license` |
| `wavesurfer.js` | 音频节点波形渲染与拖动定位播放 | `packages/kenfut-canvas` | `BSD-3-Clause` | `npm view wavesurfer.js license` |
| `zustand` | 画布状态、焦点节点索引与选择状态管理 | `packages/kenfut-canvas` | `MIT` | `npm view zustand license` |
| `immer` | 节点图不可变更新与撤销/重做历史快照 | `packages/kenfut-canvas` | `MIT` | `npm view immer license` |
| `zod` | 节点 Schema、端口校验、宿主接口与 `nodeTools` 参数定义 | `packages/kenfut-canvas`、`previs3d` | `MIT` | `npm view zod license` |
| `lucide-react` | 节点卡片、工具栏与三维预演控件图标 | `packages/kenfut-canvas`、`previs3d` | `ISC` | `npm view lucide-react license` |
| `three` | 三维预演场节点渲染、机位控制与灯光视口 | `packages/kenfut-canvas-previs3d` | `MIT` | `npm view three license` |
| `suncalc` | 三维预演太阳高度角/方位角计算（日照时间模拟） | `packages/kenfut-canvas-previs3d` | `BSD-2-Clause` | 上游 `mourner/suncalc` 仓库 `LICENSE`（npm 包清单未声明 `license` 字段） |

---

## 6. 四阶段架构与交付计划

### Stage 1：画布内核（`packages/kenfut-canvas` 基础层）

- **范围**：建立独立 MIT 包脚手架（`package.json`、`LICENSE`、`tsconfig.json`、`vitest.config.ts`）；定义节点图数据结构（`CanvasDocument`，`schemaVersion: 1`）、内置节点核心枚举与类型化端口校验（`canConnectPorts`、`resolveNodeInputs`）；构建 Zustand + Immer 状态库（含撤销/重做历史、唯一单焦点追踪 `focusedNodeId`）；定义 `KenFutCanvasHostAdapter` 与 React Context；实现 `NodeShell`（端口渲染、悬停标签、双态摘要条容器、按 `data.expanded ?? focusedNodeId === id` 控制的单焦点展开边界）、`@dagrejs/dagre` 自动排列、`nodeTools` 节点函数注册表与 `executeCanvasTool()` 图操作引擎。
- **验收标准**：内核单测覆盖端口兼容校验、环路防御、撤销/重做、`focusedNodeId` 单焦点切换与节点删除清理、`nodeTools` 注册与注销、纯内存 `HostAdapter` 桩跑通图增删改连线与自动排布，且包内零 KenFutWork 内部导入。

### Stage 2：10 类内置双态节点 + Konva 遮罩标注 + `@` 引用输入

- **范围**：在 `packages/kenfut-canvas` 中实现全部 10 类内置生产节点：
  1. `GroupNode`（`group`：可命名、可着色、可折叠阶段分组容器与一键批排布）
  2. `TextNode`（`text`：富文本/Markdown 预览、编辑弹窗、文本模型生成）
  3. `ImageNode`（`image`：静态图像输入/预览、替换、Konva 局部遮罩与编号标注入口）
  4. `VideoNode`（`video`：视频预览、首/尾/当前帧截取、片段选择）
  5. `FrameAnalysisNode`（`frame-analysis`：视频镜头切分、关键帧缩略条展示、画面分析摘要，内置 `extract_keyframes` 节点工具调用 `adapter.mediaProcess.detectScenes`）
  6. `AudioNode`（`audio`：`wavesurfer.js` 波形播放、音频输入与剪辑入口）
  7. `ImageGenNode`（`image-gen`：双态生图卡、历史轮播、模型与比例/分辨率参数条、支持 `maskUrl` 局部重绘）
  8. `VideoGenNode`（`video-gen`：双态生视频卡、首尾帧/参考图排序、时长与画幅控制）
  9. `AudioGenNode`（`audio-gen`：语音/音效/配乐生成、语速与格式参数）
  10. `AnnotationNode`（`annotation`：独立标注参考节点，承载编号标注矢量与合成预览图）
- **交互能力**：
  - `@` 引用提示词输入组件（`MentionPromptInput`）：支持枚举已连线节点、画布未连线节点与素材库条目；选中未连线节点时自动补全画布连线，按 `order` 编号为 `{{ref N}}` 并支持芯片预览与拖拽排序。
  - `ImageMaskEditor`（`react-konva` 双模式浮层，不含未实现的 `crop` 模式）：`mask` 局部遮罩模式（画笔/橡皮擦导出蒙版 PNG，一键创建下游编辑节点）；`annotate` 编号标注模式（`callout` 圆圈编号 `[1]`、`[2]`、`arrow` 箭头与 `text` 文字标注，保存可编辑矢量与合成参考图）。
- **验收标准**：JSdom + React Testing Library 覆盖双态展开/折叠、单焦点卸载、`FrameAnalysisNode` 分镜与工具执行、`@` 自动连线与 `{{ref N}}` 编号更新、`ImageMaskEditor` 遮罩与编号/箭头/文字标注同步、全部内置节点渲染与交互测试全绿。

### Stage 3：服务端 `.assets/<nodeId>/` 资产分离 + Shared 校验 + Web 宿主替换 Excalidraw

- **范围**：
  - **Shared 定义与治理常量（`packages/shared`）**：以 `CanvasDocument`（`schemaVersion: 1`）替换 `canvasContentSchema`，明确拒绝旧版 Excalidraw JSON 转换层（遇发布前旧格式返回 `invalid_content` 400 错误）；新增节点资产上传/列表/删除及生成接口 `maskUrl`、`mediaDriverId`/`driverParameters` 相关 Zod 定义，同步 `apps/server/src/openapi/registry.ts`（中文注释）与 `pnpm api:spec`。遵循 `DEC-18` 在 `packages/shared/src/governance.ts` 集中定义并导出 `canvasNodeAssetMaxBytes`、`mediaProcessTimeoutMs`、`mediaProcessMaxFrames`、`mediaProcessMaxClips`、`mediaDriverExecutionTimeoutMs`、`mediaDriverRequestTimeoutMs`、`mediaDriverMaxRequests`、`mediaDriverMaxResponseBytes`、`comfyuiRequestTimeoutMs`、`comfyuiMaxOutputBytes` 及其区间护栏与环境变量覆盖。
  - **服务端升级（`apps/server/src/features/canvas/` 与 `http/canvases.ts`）**：在 `.kenfutwork/canvases/<canvasId>.assets/<nodeId>/` 下管理节点二进制资产（路径穿越防护、`realpath` 校验、SHA-256 修订与 Task 执行作用域沿用）；提供 `GET`/`POST`/`DELETE /api/canvases/:canvasId/nodes/:nodeId/assets/:assetName` 全套路由，且 `GET` 资产响应统一附带 `X-Content-Type-Options: nosniff`，非 `INLINE_SAFE_NODE_ASSET_MIMES` 白名单的 MIME 类型（如 SVG/HTML）强制附加 `Content-Disposition: attachment` 与 `Content-Security-Policy: sandbox` 阻断同源 XSS；升级 `inspect_canvas` / `manipulate_canvas` / `screenshot_canvas` 工具，并新增 `get_node_tools` / `invoke_node_tool` Agent 工具经 WS RPC（`canvas.get_node_tools` / `canvas.invoke_node_tool`）双向桥接前端 `NodeActionDispatcher` 与 `executeCanvasTool()`。
  - **Web 宿主集成与旧画布退役（`apps/web`）**：编写模块化宿主适配器（`kenfut-canvas-adapter.ts`、`kenfut-canvas-screenshot.ts`、`kenfut-canvas-rpc.ts`、`kenfut-canvas-host.tsx`）对接服务端 HTTP/WS 与 BYOK + 媒体驱动模型目录；`renderDocumentScreenshot` 合成真实同源节点图像与视频帧供 Agent 视觉检查；移除 `@excalidraw/excalidraw` 及旧版 Excalidraw 编辑器、预览器与过渡桥接代码，保留单壳内 `SessionPane`、文档标签与视口状态不变量。
- **验收标准**：OpenAPI 对账通过；服务端文件读写/删除边界、XSS 安全响应头、旧格式拒绝、并发冲突（409）与取消/删除后迟到请求单测通过；Web 端画布宿主、WS RPC 调起 `nodeTools` 与真实截图测试通过；`@excalidraw/excalidraw` 依赖清理完成。

### Stage 4：执行桥接（`comfyui` + `media-drivers`）+ 可选 FFmpeg `media-process` 插件 + `previs3d` 子包

- **范围**：
  - **执行桥接**：将 `apps/server/src/features/media-drivers/`（已安装驱动文件）与 `apps/server/src/providers/comfyui/` 工作流桥接到 `KenFutCanvasHostAdapter.generation`；`sandbox-worker.mjs` 运行于 Node `--permission` 断网子进程，并在启动期通过 `node:module` `registerHooks`（`resolve`/`load` 钩子仅放行单个预编译驱动文件 `allowedDriverUrl`）配合 `process.getBuiltinModule` / `binding` / `_linkedBinding` / `dlopen` 与 `globalThis.fetch` / `WebSocket` / `XMLHttpRequest` / `EventSource` 只读封锁，确保驱动只能通过受控 `host.request()`（受 `approvedOrigins` 与 `credentialOrigins` 约束）发起代理请求。
  - **可选 `media-process` 插件（`apps/server/src/features/media-process/`）**：动态探测系统 `ffmpeg` / `ffprobe`（支持 `KENFUTWORK_FFMPEG_PATH` / `KENFUTWORK_FFPROBE_PATH`），严禁捆绑 GPL `ffmpeg-static`；提供首尾/指定帧截取（`extract-frame`）、镜头切换检测（`scene-detect`）、安全裁剪拼接（`clip`）与音轨分离（`extract-audio`）端点与 Agent 工具，超时与帧数/片段上限受 `DEC-18` 治理常量约束，路径严格受授权目录限制。
  - **三维预演子包（`packages/kenfut-canvas-previs3d`）**：基于 `three`、`suncalc` 与 `@xyflow/react`（peerDependency）实现三维预演节点插件（场景搭建、机位/焦距调节、时间与太阳光照角度模拟、WebGL 与无 GPU 光栅化关键帧渲染截图、CMX 3600 EDL `generateEdl()` 导出及分镜原子派生 `exportStoryboardToCanvas()` 输出至下游 `ImageGenNode` / `VideoGenNode`）。
- **验收标准**：`media-process` 路径穿越拦截、缺省二进制 Fail-Fast、参数构建与条件真实 `ffmpeg` 冒烟测试通过；`media-drivers` `registerHooks` 断网封锁与凭据边界测试通过；`previs3d` 包通过 MIT 洁净度检查、EDL 导出与场景序列化单测；全仓交付门禁全绿。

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
