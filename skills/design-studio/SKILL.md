---
name: design-studio
description: Design 工作室规范：设计令牌体系、响应式 HTML/CSS 原型、design_lint 静态预检与设计到代码转换
license: Apache-2.0
metadata:
  author: kenfutwork
  version: "1.0"
---

# Design 工作室与设计到代码规范

用于构建高完成度的 UI 原型、验证响应性与无障碍规范，并安全转换为可维护的前端组件代码。

## 闭环工作流

```
建立设计令牌 → 生成响应式原型 → design_lint 预检 → 浏览器预览核验 → 设计到代码 → present_deliverable
```

## 1. 设计体系与令牌规范

- 所有颜色、圆角、阴影、间距与字号统一收拢在 CSS 自定义属性（如 `:root` 中的 `--surface-*`、`--ink-*`、`--accent-*`、`--radius-*`、`--space-*`），禁止在页面元素中散落硬编码色值。
- 正文与背景对比度不低于 `4.5:1`，大字号标题与界面边框不低于 `3:1`。
- 引用任何 `var(--token)` 前确保对应变量已在 `:root` 或外部 `tokens.css` 中定义。

## 2. 响应式原型原则

- 每个 HTML 原型 `<head>` 必须包含 `<meta name="viewport" content="width=device-width, initial-scale=1.0">`。
- 布局容器优先使用 Flex / Grid 与 `width: 100%; max-width: ...` 流式尺寸，避免出现大于 `480px` 的固定像素宽度导致移动端横向溢出。
- 交互元素（`<button>`、`<a href>`、表单控件）必须提供明确的可访问名称（可见文本、`<label>` 或 `aria-label`）；所有 `<img>` 必须带 `alt` 属性且图片路径在当前工作区真实可读。

## 3. 静态预检（`design_lint`）与浏览器预览

- 生成或调整 HTML/CSS 原型后，调用 `design_lint`（可传入 `tokens_path` 指定共享令牌文件）检查：
  - 视口 meta 声明
  - 文本与背景对比度
  - 固定大宽度横向溢出风险
  - 本地图片与样式表路径完整性
  - `<img>` `alt` 与表单/按钮无障碍标注
  - 空交互按钮与占位 `#` 链接
  - 未定义 CSS 变量引用
- 所有 `severity: "error"` 必须修复后再进入预览与代码转换阶段。

## 4. 设计到代码转换标准

- 将验证通过的原型按组件职责（容器、列表项、表单控件、状态提示）映射为前端组件，保留已验证的令牌名称、响应断点与无障碍属性。
- 若最终产出独立原型包或设计说明文档，调用 `present_deliverable` 向用户正式呈交。
