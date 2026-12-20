# KenFutCanvas 设计系统与开放视觉规范（v1.0）

> **角色声明**：本文件为 KenFutCanvas 的**权威视觉与交互设计规范**；包边界、状态模型与宿主接口以 [KenFutCanvas架构方案.md](KenFutCanvas架构方案.md) 为准。  
> **配套可交互样板书**：[KenFutCanvas设计规范.html](../视觉设计/KenFutCanvas设计规范.html)（支持离线浏览器直接打开，实时切换 4 套内置风格 × 深浅双色、短剧实景画布、悬浮提示词 Dock、调色实验室与提示词复制）。

---

## 1. 竞品视觉解剖与设计方向

早期节点卡片把标题、参数表单、操作按钮和下拉框全部塞进卡片本体，叠加默认直角矩形与多色圆点，造成画布信息过载且缺少创作氛围。对照主流 AIGC 画布与节点工具的设计取舍，重新整理结构原则如下：

| 参考产品 | 核心视觉长处 | KenFutCanvas 吸收原则 | 主动规避写法 |
| --- | --- | --- | --- |
| **TapNow / Lovart / LibTV / OU（短剧画布）** | 全出血媒体封面、卡片外置极轻标题、选中后在卡片下方浮现独立悬浮提示词与生成栏 | 作为默认 **Studio（画廊创作风）** 核心结构：卡片只呈现创作作品，参数与提示词上浮或入 Dock | 卡片内永久常驻大段输入表单，压扁画面主体 |
| **Blender 节点 / ComfyUI 现代前端** | 顶部轻量类别色条、等宽数值槽、整齐排列的左右端口针脚 | 作为 **Pro（节点工程风）** 预设：高密度并行排布、紧凑数值与常显针脚，方便密集连线 | 重边框套重边框的复古立体拟物 |
| **n8n / Dify / 扣子** | 圆角图标徽章卡头、摘要副行、右侧或抽屉参数检查器 | 作为 **Flow（流程编排风）** 预设：卡片保持步骤摘要卡形态，复杂配置交给右侧面板或独立抽屉 | 卡片与页面字体比例失衡 |
| **ToonFlow** | 静止态端口隐身、悬停节点才浮现圆点、卡片视觉纯净 | 保留「静止隐身、悬停/连线显现」默认端口行为，同时支持 `Pro` 模式一键切换端口常显 | 无高亮提示时的盲目拖拽与伪阴影堆砌 |
| **Figma / Freeform** | 低饱和灰白舞台、轻量阴影与克制强调色 | 深浅双色默认克制，仅保留单个强调色（`--kfc-accent`）与状态指示色 | 超过三种高饱和装饰色同时抢占画面 |

---

## 2. 三层开放视觉架构

为了同时兼顾**开箱即用的审美上限**与**用户及外部 AI 自由定制空间**，视觉层采用「底线少量明确、预设多套并存、外置代码开放」的三层结构。

### 第一层：最小工程底线（不可删改清单）

无论内置预设还是用户外接主题，只锁定以下 8 条工程底线，其余圆角、阴影、材质、排版、表单位置全部放开：

1. **稳定语义选择器**：所有主题均基于组件暴露的 `data-*` 状态属性驱动样式，禁止依赖打包后的混淆类名。
2. **交互零阻塞**：画布平移、节点拖拽、连线预览必须保留硬件合成与轻过渡（`<= 16ms` 帧预算），禁止在拖拽帧执行同步重排或全屏重绘。
3. **焦点与键盘可达**：可交互元素保留清晰 `:focus-visible` 描边，支持 `Esc` 关闭浮层、`Delete`/`Backspace` 删除、`Cmd/Ctrl+Z` 撤销重做。
4. **连线安全区**：端口命中热区不小于 `24×24px`（外层 `.kfc-handle::after`），且端口层 `z-index` 高于卡片边缘悬停桥。
5. **不依赖宿主样式框架**：核心包 `@kenfut/canvas` 自带样式入口 `@kenfut/canvas/styles.css`，不依赖宿主 Tailwind，确保可独立发包与嵌入。
6. **尊重系统减动效偏好**：启用 `prefers-reduced-motion: reduce` 时过渡与动画收敛为极短瞬切。
7. **媒体安全降级**：图像、视频、音频与文本在缺失产物或未接通工具时呈现统一静默占位舞台，不留破碎图片图标。
8. **信息辨识不单独依赖颜色**：端口与节点状态始终搭配文字胶囊、图标或标签，保证色觉差异环境下依然可读。

### 第二层：六套内置主题

画布根容器或任意祖先元素设置 `data-kfc-theme` 切换外观；`<KenFutCanvas theme onThemeChange />` 由宿主控制并保存选择，提供 `onThemeChange` 时左下角视图栏出现主题选择器。主题元信息在 `src/engine/themes.ts`（`KFC_THEMES`、`getCanvasTheme`），视觉值全部在 `styles.css`。旧值 `dark` / `light` 等同 `graphite` / `paper`。

| 主题 id | 名称 | 明暗 | 适用场景 | 形态特征 |
| --- | --- | --- | --- | --- |
| `graphite`（默认） | 石墨 | 深 | 通用创作、AIGC 出图 | 暖灰单色界面，选中用暖白光环，颜色只留给作品与分类图标 |
| `paper` | 纸面 | 浅 | 剧本、分镜、评审 | 暖白纸色、墨黑文字，节点标题用衬线字 |
| `blender` | 节点工坊 | 深 | 高密度编排、调参 | 标题栏变为纯色节点头（按分类着色）、端口常显并按数据类型着色、细网格线、小圆角 |
| `riso` | 孔版印刷 | 浅 | 自媒体、轻松创意 | 米色纸、墨线描边、硬投影；标题做成套色标签，悬停卡片轻微抬起 |
| `darkroom` | 暗房 | 深 | 影像、MV、调色 | 暖黑底与安全灯红，元数据用等宽大写 |
| `swiss` | 瑞士 | 浅 | 版式感强的提案与汇报 | 纯白、黑色细线、零圆角、无阴影，标题下 2px 黑线，选中变信号红 |

配色约束：不使用装饰性渐变和大面积色块；每个主题只有一个强调色，其余颜色只用于节点分类（`--kfc-cat-*`）、端口数据类型（`--kfc-port-*`）与状态。

字体与层级：正文 12px；节点标题由 `--kfc-font-title` / `--kfc-title-size` / `--kfc-title-weight` / `--kfc-title-tracking` 决定（默认 12.5px / 600）；模型名、字数、时长等元数据用 `--kfc-font-mono` 10px。不下载网络字体，只使用系统字体栈。

### 第三层：开放给用户与外部 AI 的自主定制接口

不强求所有用户接受同一套模板。外部开发者或用户的 AI 编程助手可通过以下三种方式之一自由换肤，无需修改引擎逻辑：

1. **CSS 变量覆盖（轻量级，零重构）**：只覆盖 `--kfc-*` 变量即可改变画布底色、网格密度、圆角体系、卡片材质（纯色 / 毛玻璃 / 暖纸感）、连线风格与强调色。
2. **外部主题包目录（插件级，按清单加载）**：用户将 AI 生成的主题目录放入 `~/.kenfutwork/canvas-themes/<theme-id>/`，包含 `manifest.json` + `theme.css`，宿主设置面板动态扫描并在画布下拉选择切换。
3. **React Render Slot 覆写（结构级，全自由）**：宿主或三方集成通过 `<KenFutCanvas slots={{ renderNodeShell, renderInspectorDock, renderToolbar, renderEdge }} />` 接管任意外壳 DOM 结构，底层图状态管理、端口类型校验、历史撤销重做（`store`）与持久化桥接全部保持通用。

---

## 3. Design Token 词表与主题包清单

### 3.1 核心 CSS 变量词表（`packages/kenfut-canvas/src/engine/styles.css`）

| 分类 | Token 列表 | 职责说明 |
| --- | --- | --- |
| **画布背景** | `--kfc-bg` `--kfc-grid` | 画布底色、点阵或网格线颜色（样式与间距由主题元信息 `grid` / `gridGap` 决定） |
| **表面层级** | `--kfc-surface` `--kfc-surface-elevated` `--kfc-field-bg` `--kfc-chrome-bg` `--kfc-note-bg` `--kfc-group-bg` | 卡片、浮层、表单域、工具栏与视图栏、批注、分组 |
| **描边** | `--kfc-border` `--kfc-border-subtle` `--kfc-border-hover` `--kfc-border-active` `--kfc-border-width` `--kfc-note-border` `--kfc-group-border` | 默认描边、分隔线、悬停、选中、描边粗细 |
| **文字与强调** | `--kfc-text` `--kfc-text-muted` `--kfc-accent` `--kfc-accent-ring` `--kfc-primary-bg` `--kfc-primary-text` | 主文字、次要文字、唯一强调色、选中光环、主按钮 |
| **状态色** | `--kfc-success` `--kfc-warning` `--kfc-danger` | 只用于完成、告警与报错 |
| **分类与端口色** | `--kfc-cat-input/media/generate/edit/utility/group` `--kfc-port-text/image/video/audio/scene3d/file/any` | 节点图标与节点头、端口与端口标签色点 |
| **几何与阴影** | `--kfc-radius` `--kfc-radius-sm` `--kfc-chrome-radius` `--kfc-shadow` `--kfc-shadow-float` `--kfc-shadow-selected` `--kfc-blur` | 卡片与控件圆角、浮条圆角、卡片与浮层阴影、选中态、毛玻璃模糊 |
| **字体** | `--kfc-font-ui` `--kfc-font-title` `--kfc-font-mono` `--kfc-title-size` `--kfc-title-weight` `--kfc-title-tracking` | 正文、节点标题、元数据等宽字 |
| **连线与图标** | `--kfc-edge` `--kfc-edge-width` `--kfc-icon-size` `--kfc-icon-stroke` | 静置连线颜色与线宽、图标尺寸与线宽 |
| **动效** | `--kfc-duration` `--kfc-ease` | 微交互时长与缓动 |

### 3.2 六套主题基准值

| Token | `graphite` | `paper` | `blender` | `riso` | `darkroom` | `swiss` |
| --- | --- | --- | --- | --- | --- | --- |
| `--kfc-bg` | `#121211` | `#f3f1ec` | `#1f1f1f` | `#efe9dc` | `#13100e` | `#ffffff` |
| `--kfc-surface` | `#1b1b1a` | `#fffefb` | `#2f2f2f` | `#fbf8f1` | `#1d1916` | `#ffffff` |
| `--kfc-accent` | `#f2f0ea` | `#1c1b18` | `#ff9a2e` | `#ff4fa3` | `#e2553f` | `#ff3b1f` |
| `--kfc-radius` | `14px` | `14px` | `6px` | `6px` | `10px` | `0` |
| 网格 | 点 24 | 点 24 | 线 28 | 点 22 | 点 26 | 线 32 |

### 3.3 用户主题包清单示例（`manifest.json`）

```json
{
  "id": "warm-cinema-studio",
  "name": "胶片暗房",
  "author": "custom",
  "version": "1.0.0",
  "extendsPreset": "studio",
  "supportsThemes": ["dark", "light"],
  "entryCss": "./theme.css",
  "defaults": {
    "density": "standard",
    "edgeStyle": "bezier",
    "editorMode": "dock",
    "handleVisibility": "hover"
  }
}
```

---

## 4. 10 类内置节点与分组的视觉解剖规范

核心原则：**画布只呈现创作结果，编辑与调参上浮进入悬浮 Dock 或侧栏检查器**（`Pro` 预设可选择保留行内参数槽位）。

### 4.1 卡片通用解剖结构

```mermaid
flowchart TB
  Topbar["外置顶栏 .kfc-node__topbar（图标 · 标题 · 轻元信息 · 非空闲状态 · 悬停展开钮）"]
  Card["主体卡片 .kfc-node__card（媒体封面 / 文本摘要 / 波形 / 批注正文）"]
  Rail["左右端口轨道 .kfc-node__rail（10px 单色圆环 + 悬停显示「名称 · 类型」胶囊）"]
  Dock["选中态悬浮编辑区 .kfc-inspector-dock / .kfc-node__expanded（提示词、@引用胶囊、模型与比例胶囊、主执行按钮）"]
  Topbar --> Card
  Card --- Rail
  Card -. 选中进入焦点时浮现 .-> Dock
```

### 4.2 各节点在画布展示态与编辑态的职责划分

| 节点类型 | 画布展示态（默认静止视图） | 编辑态核心控件（悬浮 Dock / 展开区） | 空态表现 |
| --- | --- | --- | --- |
| `text` | 1–4 行干净剧本正文，不显示字符计数框外噪音，展开后隐藏重复预览 | 无拖拽斜杠的多行输入区 + 扩写/润色胶囊按钮 | 浅字「输入剧本或提示词」 |
| `image` | 全出血 16:9 / 竖版封面图像，可切换原图/标注图角标 | 提示词输入 + 折叠「更多参数」（负向词/模型/比例/种子）+ 派生按钮条 + 历史缩略带 | 柔底舞台 + 居中图片图标 |
| `video` | 静音循环视频封面，左上角显示轻量时长角标（如 `05s`） | 上一帧/下一帧、抽帧、音轨分离、拉片跳转（缺失 FFmpeg 时隐藏或禁用本地按钮） | 柔底舞台 + 居中胶片图标 |
| `audio` | 精简音频波形条 + 单击播放/暂停钮 + 时段标识 | 起止秒区间、裁剪触发、配音提示词、历史版本 | 柔底波纹线 + 提示文案 |
| `image-gen` | 若已出图则直接展示生成封面（右下角多结果切换小标）；未出图则显示提示词摘要与模型小标 | `@` 引用输入（带上游引用排序胶囊）+ 模型/比例胶囊 + 折叠次要项 + 单色高对比「生成」钮 | 轻量斜向高光占位与提示词预览 |
| `video-gen` | 已生成展示视频封面与尾帧角标；未生成展示首尾帧引用缩略与提示词摘要 | 首帧/尾帧输入概览 + `@` 提示词 + 模型/时长胶囊 + 含声开关 + 生成/取消钮 | 柔底舞台 + 提示词摘要 |
| `audio-gen` | 音频波形播放器与音色摘要 | 配音文本、音色与情感、语速滑动调节 + 生成钮 | 柔底波形占位 |
| `frame-analysis` | 首张关键帧 + 镜头数小标 + 视觉总结摘要 | 提取关键帧 + 画面视觉分析 + 可点击镜头时间条带 | 柔底舞台 + 场记板图标 |
| `annotation` | 柔和暖色便利贴卡面 + 分类小标签 + 修改意见正文 | 底部靠齐的分类下拉 +「标记处理」切换钮 + 批注正文 | 暖色淡底提示「暂无批注」 |
| `group` | `18px` 大圆角柔雾分组面，外置左上角组标题与节点数，右侧快捷「整理」 | 选中显示四角调尺手柄，支持行内双击改组名 | 空柔雾框 + 标题 |
| `previs3d` | Three.js 离线实时构图白模缩略图 | 3D 视口切换机位/光影方向，导出参考图进 `.assets/<nodeId>/` | 三维坐标线框图标占位 |

---

## 5. 连线、端口、工具栏与缩放分级规范

### 5.1 端口与连线行为

- **端口圆环**：默认 `10px` 中性圆环（`--kfc-surface` 底色配 `--kfc-text-muted` 浅描边），鼠标移入端口自身、拖拽起点、或处于兼容候选端口时切换为强调色；数据类型由悬停显现的「名称 · 类型」胶囊文字标明。
- **两种显隐策略**：`studio` / `flow` / `minimal` 采用「静止隐身、悬停或连线显现」（带 `16px` 卡片边缘过渡桥防止鼠标闪烁）；`pro` 模式及纯触控设备默认常显，提升高频连线效率。
- **兼容高亮反馈**：开始连线拖拽后，所有可接入端口放大脉冲，无可接端口的目标卡片降低整体不透明度；拖拽松手到空白画布触发 `ConnectMenu`，仅过滤出可接节点。
- **三种连线曲线**（由样式选择器控制，独立与功能解耦）：`bezier`（柔和三次贝塞尔）、`step`（正交直角折线）、`straight`（直线工程线）。

### 5.2 双悬浮工具栏与小地图

- **左侧竖向快捷胶囊（`KenFutCanvasToolbar`）**：收起态为单颗 `+` 胶囊，展开态收纳「素材 / 生成与分析 / 批注与分组」三大图标分组与整理、撤销、重做；支持顶部抓手自由拖动、边界自动钳制、越过画布中线时弹出菜单自动反向展开，双击抓手立即复位。
- **左下角视图控制栏（`ViewBar`）**：小地图开关（148×96 圆角节点小地图，默认收起）、浅色分隔线、缩小、自定义轨道滑块、点击重置 100% 数值、放大、适应视图与独立 `?` 快捷键弹窗；同样支持抓手拖拽与双击复位。

### 5.3 三档缩放分级（LOD）

| 缩放区间 | `data-lod` | 渲染降噪策略 |
| --- | --- | --- |
| `zoom >= 0.75` | `near` | 完整展示媒体封面、正文摘要、悬停标签与操作区 |
| `0.45 <= zoom < 0.75` | `mid` | 隐藏端口悬停文字胶囊，保留圆点与主画面 |
| `zoom < 0.45` | `far` | 隐藏卡片正文、折叠区与徽标，放大外置标题字号至 `14px`，形成纯净分镜总览图 |

---

## 6. 面向外部 AI 编码的换肤接口指南

### 6.1 稳定 DOM 与状态选择器速查

外部样式表（`custom-theme.css`）可直接针对以下稳定属性编写任意覆盖规则：

- **根节点**：`[data-testid="kenfut-canvas-root"]`（支持搭配 `[data-kfc-theme="light"|"dark"]`、`[data-kfc-preset="studio"|"flow"|"pro"|"minimal"]`、`[data-lod="near"|"mid"|"far"]`）
- **节点外壳**：`.kfc-node[data-node-type="<type>"][data-expanded="true"|"false"]`、`.kfc-node--selected`、`.kfc-node[data-connect="candidate"|"incompatible"]`
- **子区域**：`.kfc-node__topbar`、`.kfc-node__card`、`.kfc-node__body`、`.kfc-node__expanded`、`.kfc-inspector-dock`
- **端口与连线**：`.kfc-handle`、`.kfc-handle[data-connect="origin"|"valid"|"invalid"]`、`.kfc-handle__label`、`.react-flow__edge-path`
- **工具栏与浮层**：`.kfc-viewbar__pill`、`.kfc-connect-menu`、`.kfc-shortcuts-popover`、`.kfc-group-node`

### 6.2 给外部 AI 的提示词模板（可直接复制使用）

```text
请为 KenFutCanvas 编写一套独立皮肤包（manifest.json + theme.css）：
1. 基于 [data-testid="kenfut-canvas-root"] 与上述稳定选择器，不要改写组件源码与 JSX 结构；
2. 覆盖 --kfc-* 变量实现深/浅双色（[data-kfc-theme="light"] 与默认深色），保留 ≥ 4.5:1 文字对比度；
3. 只在必要位置添加过渡（<= 150ms），不破坏 .kfc-handle 的 z-index（>= 2）与 24×24 热区；
4. 节点静态态只凸显画面或摘要内容，避免在卡片本体堆放厚边框或冗余装饰框。
```

---

## 7. 多画布引擎架构与后续实施路径

### 7.1 多画布引擎渲染解耦

目标：同一份文档与节点体系可以挂在不同的画布渲染引擎上（React Flow、tldraw、Konva/Pixi 自绘等），不绑定单一引擎：

```mermaid
flowchart TB
  Doc["CanvasDocument + Store（schema / commands / undo）"]
  Reg["NodeRegistry（类型、端口、图标、工具）"]
  Contract["CanvasRenderer 约定：视口、命中、选区、拖拽、连线、LOD 事件"]
  RF["renderer-reactflow（当前实现）"]
  TL["renderer-tldraw"]
  CV["renderer-canvas2d / pixi"]
  Doc --> Contract
  Reg --> Contract
  Contract --> RF
  Contract --> TL
  Contract --> CV
```

### 7.2 规范推进分阶段实施清单（待样板书审阅确认后执行）

| 批次 | 实施内容 | 对应代码范围 | 验收标准 |
| --- | --- | --- | --- |
| **批次 1 · 主题内核** | 六套主题令牌与形态差异、`theme` / `onThemeChange` props、视图栏主题选择器、左侧 `ToolRail` 移入包内并跟随主题、节点 `data-category` 分类色 | `packages/kenfut-canvas/src/engine/` | 已完成：单测与真实 Chrome 端到端通过 |
| **批次 2 · 悬浮提示词 Dock** | 实现选中节点下方悬浮的 `InspectorDock`（支持切换 `dock` / `inline` / `drawer` 三态），让 `Studio` 模式下的卡片本体保持全出血媒体美感 | `packages/kenfut-canvas/src/components/`、`nodes/` | 选中 `image-gen`/`video-gen` 时悬浮栏正确定位并编辑 prompt 与 `@` 引用 |
| **批次 3 · 外置主题加载与 UI 选择器** | 接入 `~/.kenfutwork/canvas-themes/` 扫描接口与顶部预设切换器；开放 React `slots` 覆盖入口 | `apps/server`、`apps/web`、`packages/kenfut-canvas` | 宿主设置切换风格后画布即时更新并记忆偏好 |
| **批次 4 · 多引擎渲染约定** | 当第二个渲染引擎作为真实消费方接入时，按图 §7.1 抽出 `CanvasRenderer` 约定与 `NodeView` / `PortAnchor` | `packages/kenfut-canvas` 与子包 | 双引擎共同消费同一 `CanvasDocument` 且能力缝三元组完整 |

---

## 8. 统一基础组件与主题令牌收敛原则

Web 端宿主界面与画布周边视图统一基于 `apps/web/src/components/ui/` 提供的语义基础组件构建，确保切换任意 UI 主题只需更新 CSS 语义令牌即可全局生效：

- **统一导出入口**：`@/components/ui` 集中导出 `Button`、`buttonVariants`、`Badge`、`badgeVariants`、`Input`、`SegmentedControl`、`Surface`、`surfaceVariants`、`Label`、`Skeleton`。
- **令牌唯一来源**：所有基础组件只使用 `--background`、`--foreground`、`--card`、`--popover`、`--muted`、`--border`、`--input`、`--primary`、`--destructive`、`--success`、`--warning`、`--ring`、`--radius` 等语义主题变量，禁止在组件样式中硬编码十六进制色值或独立调色板类名。
- **结构约定**：基础组件统一采用 `cva` + `cn` + `data-slot` 约定，并支持 `asChild` 透传原生语义标签；新增 Web 端页面、面板与工具栏控件一律复用基础组件，禁止散落重复的手写按钮、输入框、徽标、容器与分段切换器。
