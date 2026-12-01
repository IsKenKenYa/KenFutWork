import type { PromptSectionDefinition } from "../../kernel/types.js";

/**
 * Code 模式的代码智能提示段：只在 LSP 插件挂载时出现，
 * 告诉模型何时优先用结构化查询而不是多轮文本检索。
 */
export const LSP_PROMPT_SECTION: PromptSectionDefinition = {
  name: "tools.lsp",
  scope: "code",
  order: 300,
  resolve: () =>
    `## 代码智能（Lsp）
- 定位符号定义、查看全仓引用、读取类型文档与编译诊断时优先使用 Lsp：它经真实语言服务器返回结构化位置，比多轮文本检索更快。
- 大仓先按名称使用 workspace_symbols，再对命中文件使用 definition、references 或 hover；这三个操作的行号与字符位置从 1 开始计数。
- Lsp 只读。对应语言服务器未安装时会返回安装提示，此时继续使用 Read、Grep 或 Glob。`,
};
