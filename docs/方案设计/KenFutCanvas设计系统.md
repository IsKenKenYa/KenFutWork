# KenFutCanvas 设计系统

适用范围：`packages/kenfut-canvas`、`packages/kenfut-canvas-previs3d` 与 `apps/web` 画布宿主。包计划独立发布到 npm，设计系统以「包内自带、宿主可覆盖」为原则。

## 1. 设计理念

| 原则 | 含义 |
| --- | --- |
| 内容优先 | 画布上的图像、视频、文本是主角；节点外壳低对比、少装饰，选中态才提高对比。 |
| 一套语言 | 所有节点共用 `NodeShell`：标题栏、状态标签、端口、展开区位置固定，用户只学一次。 |
| 即时反馈 | 点击、选中、拖拽、端口连接在单帧内有视觉变化；过渡 ≤ 140ms，尊重 `prefers-reduced-motion`。 |
| 类型可读 | 端口圆点采用中性单色环（悬停或可连接状态亮出强调色），通过悬停或连线拖拽时出现的「名称 · 类型」胶囊标签辨识数据类型，不堆叠多色圆点。 |
| 可换肤 | 全部视觉值来自 `--kfc-*` CSS 变量；宿主只覆盖变量，不改选择器。 |
| 可发包 | 包内不依赖宿主 Tailwind 或全局样式；唯一样式入口 `@kenfut/canvas/styles.css`。 |

## 2. Design Token（`src/engine/styles.css`）

| 类别 | Token |
| --- | --- |
| 颜色 | `--kfc-bg` `--kfc-surface` `--kfc-surface-elevated` `--kfc-field-bg` `--kfc-border` `--kfc-border-subtle` `--kfc-border-hover` `--kfc-border-active` `--kfc-text` `--kfc-text-muted` `--kfc-accent` `--kfc-accent-ring` `--kfc-primary-bg` `--kfc-primary-text` `--kfc-danger` `--kfc-success` `--kfc-warning` `--kfc-note-bg` `--kfc-note-border` |
| 端口与栅格 | 端口环复用 `--kfc-surface` / `--kfc-text-muted` / `--kfc-accent`；点阵背景 `--kfc-grid` |
| 分组 | `--kfc-group-bg` `--kfc-group-border` |
| 间距（4px 栅格） | `--kfc-space-1..4` = 4 / 8 / 12 / 16 |
| 圆角 | `--kfc-radius-sm` 10px、`--kfc-radius` 14px |
| 阴影 | `--kfc-shadow`（卡片分层阴影）、`--kfc-shadow-float`（浮层阴影） |
| 动效 | `--kfc-duration` 150ms、`--kfc-ease` |
| 图标 | `--kfc-icon-size` 14px、`--kfc-icon-stroke` 1.75 |

主题：默认深色；在画布根或祖先元素设置 `data-kfc-theme="light"` 切换浅色。浅色只覆盖颜色与阴影 token。Web 宿主的 `globals.css` 主题变化时同步设置该属性。

## 3. 图标规范

- 唯一图标库：[`lucide-react`](https://lucide.dev)（ISC 许可，与 MIT 等价宽松；tree-shakable，按需 import）。当前包与 Web 宿主已全部使用，无手绘图标。
- 尺寸：节点内 14px、工具栏 16px、空态插图 24px；stroke 统一 1.75，由 `svg.lucide` 的 token 控制，禁止单处覆盖。
- 语义映射：同一概念全局只用一个图标（如生成=`Sparkles`，视频=`Clapperboard`/`Video`，音频=`AudioLines`，删除=`Trash2`）；新增概念先在映射表登记。
- 发包策略：`lucide-react` 放 `peerDependencies`（可选范围 `>=1`），避免宿主出现两份；节点 `nodeType → icon` 通过 `registry` 注册，第三方节点自带图标组件，不依赖字符串名。
- 允许保留的 `<svg>`：蒙版涂抹层、导出位图用的动态图形（`ImageMaskEditor`、`mask-export`、demo 占位图），它们是数据渲染而非图标。
- 备选包（需替换时）：Phosphor（MIT）、Tabler Icons（MIT）、Radix Icons（MIT）。

## 4. 组件规范

- **节点卡片**：宽 220–340px、14px 圆角、极浅半透明边框与分层阴影；展开/收起切换按钮置于 `.kfc-node__topbar` 右侧（悬停、选中或展开时显现），取消卡片底部的整行按钮条；批注卡片采用柔和暖色底纹；选中态为 `--kfc-border-active` 描边 + 3px `--kfc-accent-ring`。
- **状态标签**：`idle` 空闲状态隐藏徽标以减少画布噪音，仅在 `queued` / `running`（带 `Loader2` 旋转）/ `succeeded` / `failed` / `stale` 时显示轻量胶囊标签；模型与计数信息采用低对比 `.kfc-node__meta` 文本。
- **端口**：圆点 10px（参考 ToonFlow 交互方式），静止态默认隐藏，悬停节点卡片、聚焦端口或进入连线拖拽时显现单色圆环（`z-index` 高于边缘悬停过渡桥，防止拦截拖线）；悬停端口自身或进入有效连接态时切换为 `--kfc-accent`，不兼容时隐藏圆点并淡化整张目标卡片；纯触屏设备常显。
- **表单与空态**：卡片内输入框、下拉选择与多行文本域采用 `--kfc-field-bg` 无重边框柔底（聚焦时切回明晰边框），禁用浏览器默认右下角拖拽斜杠，主操作按钮使用单色高对比 `--kfc-primary-bg` / `--kfc-primary-text`；空媒体卡片使用居中的图标与静默提示舞台取代粗糙虚线框。
- **工具栏**：左侧竖向胶囊快捷栏与左下角视图控制栏均提供抓手，采用统一的毛玻璃浮层边框与 `--kfc-shadow-float` 阴影（`ViewBar` 带定制缩放滑块、分隔线及圆角小地图节点），支持按画布边界拖动调整位置、写入 `localStorage` 记忆偏移，双击抓手立即复位；超出边缘时自动翻转弹窗方向；图标按钮保留明确 `aria-label` 与 Tooltip，快捷键写在 Tooltip。
- **弹窗**：焦点陷阱、`Esc` 关闭、关闭后焦点回到触发元素。
- **键盘**：所有按钮可聚焦，`:focus-visible` 描边 2px；画布支持方向键微移、`Delete` 删除、`Cmd/Ctrl+Z` 撤销。

## 5. 体验优化方向

1. 缩放分级细节：缩放 < 0.5 时节点折叠为「图标 + 标题 + 缩略图」，减少重绘。
2. 生成中的节点显示进度条与可取消按钮，失败显示可读原因与重试。
3. 端口拖出空白处弹出「创建下游节点」菜单，按端口类型过滤。
4. 对齐辅助线与吸附，框选多节点后出现浮动对齐/分组工具条。
5. 迷你地图与控件在小窗口自动收起。

## 6. 参考

- Figma / FigJam（浮动工具栏、选中态层次）
- ComfyUI、Flora、Weavy、ToonFlow（节点式生成画布的端口悬停显现与参数折叠）
- React Flow UI、Radix Themes（token 与无障碍约定）

## 7. 视觉方向（2026–2027）

- 面板用半透明表面 + `backdrop-blur` + 1px 低对比描边，阴影只给浮层（工具栏、迷你地图、弹窗），节点卡片以描边为主。
- 工具栏以图标为主，文字进入悬停提示并标注快捷键，不折行；窄屏横向收缩，不换行。
- 端口与卡片分离：端口圆点挂载在卡片 `.kfc-node__card` 左右边框上（`.kfc-node__rail`），附带边缘悬停过渡区与扩大点击区，平时隐身减少视觉干扰，悬停卡片或连线时显现「名称 · 类型」。
- 色彩克制：仅保留一个强调色（`--kfc-accent`）与单色端口环；状态色只用于状态标签与错误。
- 交互约定：选中 = 描边 + 外环；拖拽中不触发重排；连线合法目标高亮；动效 ≤140ms 且遵循 `prefers-reduced-motion`。
- 缩放分级（LOD）：根节点 `data-lod` 取 `near`（≥0.75）、`mid`（0.45–0.75，端口只显示圆点）、`far`（<0.45，只保留图标与标题）。
- 本设计系统是应用内工作台界面，营销站点技能（`design-taste-frontend`）的页面规则（hero、整屏分段、真实照片）不适用，仅采用其「克制、统一、真实图标、微交互」原则；Web 平台能力（`color-mix`、`:focus-visible`、`prefers-reduced-motion`）按 modern-web-guidance 的 Baseline 范围使用。

## 8. 多画布引擎架构

目标：同一份文档与节点体系可以挂在不同的画布渲染引擎上（React Flow、tldraw、Excalidraw、Konva/Pixi 自绘等），不绑定 React Flow。

```mermaid
flowchart TB
  Doc["CanvasDocument + Store（schema / commands / undo）"]
  Reg["NodeRegistry（类型、端口、图标、工具）"]
  Contract["CanvasRenderer 约定：视口、命中、选区、拖拽、连线、LOD 事件"]
  RF["renderer-reactflow（当前实现）"]
  TL["renderer-tldraw"]
  EX["renderer-excalidraw"]
  CV["renderer-canvas2d / pixi"]
  Doc --> Contract
  Reg --> Contract
  Contract --> RF
  Contract --> TL
  Contract --> EX
  Contract --> CV
```

- **已有基础**：文档、命令、撤销栈都在 `schema` 与 `engine/store*`，与 React Flow 无关；React Flow 只出现在 `engine/KenFutCanvas.tsx`、`nodes/NodeShell.tsx`（Handle）、`GroupNode.tsx`（NodeResizer）与各节点的 `NodeProps` 类型。
- **拆分方向**：
  1. 抽出 `CanvasRenderer` 约定（props：`store`、`registry`、`theme`、`lod` 回调；事件：选区、节点移动、连线、视口），`KenFutCanvas` 改为按 `renderer` 选择实现。
  2. 节点视图改成与引擎无关的 `NodeView` 组件，端口通过 `PortAnchor` 抽象，React Flow 实现映射为 `Handle`，其他引擎映射为自己的锚点。
  3. 每个引擎独立子包 `@kenfut/canvas-renderer-*`，主包只带 React Flow 默认实现，其余作为可选 peer。
  4. 设计 token 与 `NodeView` 样式共享，引擎只负责几何与交互。
- **约束**：约定完成并有第二个引擎作为消费方之前，不在主包提前放空接口（能力缝三元组须完整）。

## 9. 已落地与待办

已落地：
- token、浅色主题、`:focus-visible`、`prefers-reduced-motion`。
- `lucide-react` 改为 peerDependency（`@kenfut/canvas`、`@kenfut/canvas-previs3d` 均同步，开发依赖保留）。
- 节点图标集中到 `NodeTypeDefinition.icon`，`NodeShell` 通过 `nodeType` 取图标，Web 工具栏同样从 registry 取图标。
- 端口悬停提示（`title` 与 `aria-label`）；端口标签与圆点不再重叠。
- 缩放分级 `data-lod`；React Flow 样式表由 `styles.css` 引入，修复迷你地图黑块；隐藏 React Flow 水印；迷你地图、控件、连线随 token 换肤。
- Web 宿主根据 `next-themes` 的 `resolvedTheme` 设置 `data-kfc-theme`。
- 工具栏重做：图标按钮 + 悬停提示 + 快捷键。
- 端口改为卡片左右边框上的圆点（参考 Dify / n8n / ComfyUI / TapNow）：标签悬停或连线时显示「名称 · 类型」，不再占用卡片内的一行；按端口数撑开卡片高度。
- 连线交互：拖线时可接的端口放大并脉冲，不可接的端口淡化，整张没有可接端口的卡片降低透明度；松手在卡片上但不合法时顶部提示原因（类型不兼容、循环依赖、重复连线、单输入已占用等）；松手在空白处弹出「创建并连接」菜单，只列出拥有兼容端口的节点类型，选择后自动建节点并连线。
- 左下角视图控制 `ViewBar`：小地图开关（148×96，展开/收起过渡动画，默认收起）、缩小/放大、百分比（点击重置 100%）、适应视图；取代 React Flow 自带 Controls 与右下角大地图。
- 底部工具栏按同类折叠：素材 / 生成与分析 / 批注与分组三个分组，点击向上展开（淡入 + 缩放过渡），外部点击或 Esc 关闭；整条工具栏可收成一个按钮（宽度过渡）。
- 适应视图由工具栏移到 `ViewBar`，工具栏保留自动整理、撤销、重做。
- 节点外置标题与状态栏：图标、标题、模型标识与状态标签悬浮于 `.kfc-node__card` 上方（分组容器标题同步外置），`running` 状态带旋转加载图标；单个端口垂直居中于卡片侧边，多端口沿卡片高度均匀分布。
- 节点参数折叠与文字去重：`TextNode` 统一命名为「文本」并支持展开编辑器后隐藏重复预览区（`AnnotationNode` 同步启用）；`ImageGenNode` / `VideoGenNode` / `AudioGenNode` 的次要参数收进默认折叠的 `ParamSection`，主输入框与模型选择保持直接可见；修复浅色主题下展开面板深灰底对比度缺陷。
- 左侧竖向快捷栏：`apps/web` 画布工具栏改造为左侧垂直胶囊，分组菜单向右淡入展开、顶部保留收起切换按钮并支持外部点击与 `Esc` 关闭。
- `ViewBar` 与 `ConnectMenu` 交互补充：`ViewBar` 增加水平缩放滑块与独立 `?` 快捷键弹窗，修复顶部失败提示弹窗入场动画横向位移偏移；`ConnectMenu` 支持画布边界坐标钳制及外部点击关闭。
- 端口悬停显现与展开去空框：参考 ToonFlow 将 `.kfc-handle` 改为静止态默认隐藏，仅在卡片悬停、聚焦、触屏或连线中按兼容性显现（不兼容端保持隐藏），卡片边缘增加悬停过渡桥与热区；`NodeShell` 将 `.kfc-node__rail` 迁至 `.kfc-node__card` 并仅在存在预览或错误时渲染 `.kfc-node__main`，消除文本/批注节点展开后的顶部空白块。
- 工具栏自由拖拽定位与新增节点单焦点：`ViewBar` 与左侧快捷栏均新增拖拽抓手，支持画布边界内自由拖动、`localStorage` 位置记忆、双击抓手复位及越界方向自动翻转；`addCanvasNode` 新建节点改为交由 `setFocusedNode(nodeId)` 单焦点展开，避免连续创建重叠堆叠。
- 视口与节点尺寸稳定、单色端口及真实 Chrome 端到端验证：取消 `KenFutCanvas` 受控 `viewport` 对 `d3-zoom` 的拖拽回环干扰，改为初始 `defaultViewport` + 外部变更单向同步；保留 React Flow 测量所得 `measured` 尺寸与非分组节点 `initialWidth`/`initialHeight`（默认 `onlyRenderVisibleElements={false}`），修复拖动画布时节点与迷你地图丢失问题；移除 6 种多色端口背景改为单色环风格，并将端口层级置于边缘悬停过渡桥之上；在 `apps/web/test/kenfut-canvas-browser.integration.test.tsx` 建立 headless Chrome（CDP）交互验证。
- 工作室级视觉与卡片排布升级：移除卡片底部整行展开栏并改为顶栏悬停图标切换，隐藏 `idle` 空闲状态徽标、`ImageNode` 次要参数折入 `ParamSection`、批注卡换用暖色底纹与底缘靠齐按钮行；升级双主题 token（#f5f5f7/#0c0d10 画布底色、14px 卡片圆角、柔和无重框表单控件、定制滑块与下拉箭头、柔边媒体空态、1.25px 轻盈连线及圆角小地图节点），并协调左侧悬浮工具栏毛玻璃与阴影层次。

待办：
- 第 8 节的多引擎渲染约定与第二个引擎。
