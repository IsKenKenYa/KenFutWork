---
name: office-documents
description: 制作、检查、转换并呈交 .docx / .xlsx / .pptx / .pdf 办公文档（配合 office_inspect、office_convert 与 present_deliverable）
license: Apache-2.0
metadata:
  author: kenfutwork
  version: "1.0"
---

# Office 文档创作与交付技能

用于 Work 与通用任务中的 Word（`.docx`）、Excel（`.xlsx`）、PowerPoint（`.pptx`）与 PDF（`.pdf`）文档检查、转换与交付。

## 标准工作流程

1. **先检查既有文档再处理**
   - 收到用户提供的 `.docx` / `.xlsx` / `.pptx` / `.pdf` 文件时，先调用 `office_inspect` 获取真实页数、幻灯片数、工作表结构、文档属性和正文预览。
   - 禁止凭文件名猜测表格列名或文档章节结构。

2. **生成与格式转换**
   - 所有输入与输出路径必须位于当前 Task 授权目录内，使用相对路径或授权目录内的绝对路径。
   - 优先使用结构化中间源（如 Markdown、HTML、CSV、JSON）生成清晰内容，再通过 `office_convert` 转换为目标办公格式（如 `.xlsx`、`.html`、`.docx`、`.pdf`）。
   - 生成 `.pdf`、`.docx`、`.pptx` 等版式文件时，若 `office_convert` 提示缺少 LibreOffice（`soffice`），直接向用户说明缺失工具及安装方式，不伪造转换结果。

3. **交付前质量核验清单**
   - **Word（`.docx`）**：再次调用 `office_inspect` 确认章节完整、无乱码、标题/作者属性准确。
   - **Excel（`.xlsx`）**：确认工作表名称清晰、表头完整、行列数与原始数据一致、无空表或错列。
   - **PPT（`.pptx`）**：确认幻灯片页数与结构完整、每页提炼核心要点而非大段正文堆砌。
   - **PDF（`.pdf`）**：确认页数正常、正文可提取、分页无意外截断。

4. **正式呈交交付物**
   - 文档生成或转换完成后，务必调用 `present_deliverable`（传入 `file_path`、简明 `title` 与 `summary`），在界面向用户展示结构化交付物卡片。
