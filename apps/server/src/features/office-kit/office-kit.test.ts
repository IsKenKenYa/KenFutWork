import { mkdtempSync } from "node:fs";
import { readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkOfficeToolId } from "@kenfutwork/shared";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  AgentRunEventBus,
  SystemPromptRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import { createRealScopeFixture } from "./office-kit-test-fixtures.js";
import { createOfficeKitPlugin } from "./plugin.js";
import { createOfficeKitService } from "./service.js";
import type {
  OfficeConvertResult,
  OfficeInspectResult,
  OfficeToolResolver,
} from "./types.js";

function createMinimalValidPdf(text: string): Buffer {
  const escaped = text.replace(/[()\\]/g, (m) => `\\${m}`);
  const contentStream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${Buffer.byteLength(contentStream, "ascii")} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "6 0 obj\n<< /Title (Quarterly Report) /Author (KenFutWork) >>\nendobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

function createMinimalDocx(paragraphText: string): Uint8Array {
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    "</Types>";
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    "</Relationships>";
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p></w:body></w:document>`;
  const coreXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    "<dc:title>产品方案说明</dc:title><dc:creator>Alice</dc:creator></cp:coreProperties>";
  const appXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>3</Pages></Properties>';

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rels),
    "word/document.xml": strToU8(documentXml),
    "docProps/core.xml": strToU8(coreXml),
    "docProps/app.xml": strToU8(appXml),
  });
}

function createLongTextPdf(pageLines: string[][]): Buffer {
  const pageCount = pageLines.length;
  const fontObjectNumber = 3 + pageCount * 2;
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    `2 0 obj\n<< /Type /Pages /Kids [${pageLines
      .map((_, index) => `${3 + index * 2} 0 R`)
      .join(" ")}] /Count ${pageCount} >>\nendobj\n`,
  ];
  pageLines.forEach((lines, index) => {
    const pageObjectNumber = 3 + index * 2;
    const contentObjectNumber = pageObjectNumber + 1;
    objects.push(
      `${pageObjectNumber} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjectNumber} 0 R /Resources << /Font << /F1 ${fontObjectNumber} 0 R >> >> >>\nendobj\n`,
    );
    const contentStream = `BT /F1 8 Tf 40 760 Td ${lines
      .map(
        (line) => `(${line.replace(/[()\\]/g, (m) => `\\${m}`)}) Tj 0 -10 Td`,
      )
      .join(" ")} ET`;
    objects.push(
      `${contentObjectNumber} 0 obj\n<< /Length ${Buffer.byteLength(contentStream, "ascii")} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    );
  });
  objects.push(
    `${fontObjectNumber} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

function createMinimalPptx(slides: string[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "ppt/presentation.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
    ),
    "docProps/core.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>年度路演</dc:title></cp:coreProperties>',
    ),
  };
  slides.forEach((slideText, index) => {
    files[`ppt/slides/slide${index + 1}.xml`] = strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        `<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
  });
  return zipSync(files);
}

function createMinimalXlsx(): Buffer {
  const workbook = XLSX.utils.book_new();
  const sheet1 = XLSX.utils.json_to_sheet([
    { 部门: "研发", 预算: 120000 },
    { 部门: "设计", 预算: 80000 },
  ]);
  const sheet2 = XLSX.utils.json_to_sheet([{ 指标: "留存率", 数值: "92%" }]);
  XLSX.utils.book_append_sheet(workbook, sheet1, "预算表");
  XLSX.utils.book_append_sheet(workbook, sheet2, "核心指标");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** 各用例挂载插件时建的临时数据目录（办公命令行工具的托管目录指向这里，随用例清理）。 */
const pluginDataDirs: string[] = [];

/** 解析缝替身：列出的工具指向固定命令路径，没列出的返回 null（视为这台机器上没有）。 */
function resolverFor(
  commands: Partial<Record<WorkOfficeToolId, readonly string[]>>,
): OfficeToolResolver {
  return {
    resolve: async (toolId) => {
      const executables = commands[toolId];
      if (!executables) return null;
      return {
        source: "bundled",
        commands: Object.fromEntries(
          executables.map((name) => [name, `/tools/${toolId}/${name}`]),
        ),
      };
    },
  };
}

function mountOfficeKitPlugin() {
  const tools = new ToolRegistryImpl(new AgentRunEventBus());
  const systemPrompt = new SystemPromptRegistryImpl();
  // 托管副本目录指向空的临时目录：内置副本一律视为未安装，不读开发机的数据目录
  const dataDir = mkdtempSync(join(tmpdir(), "office-kit-data-"));
  pluginDataDirs.push(dataDir);
  const ctx = {
    env: { desktopDataDir: dataDir },
    get(key: string) {
      if (key === "tools") return tools;
      if (key === "systemPrompt") return systemPrompt;
      throw new Error(`未提供服务 ${key}`);
    },
  };
  createOfficeKitPlugin().apply(ctx as never);
  return { tools, systemPrompt };
}

describe("office-kit 插件与工具", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup();
    }
    await Promise.all(
      pluginDataDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("注册 shared 工具权限（inspect=read / convert=write）与交付指引提示段", async () => {
    const { tools, systemPrompt } = mountOfficeKitPlugin();
    const inspectTool = tools.require("office_inspect");
    const convertTool = tools.require("office_convert");

    expect(inspectTool.scope).toBe("shared");
    expect(inspectTool.access).toBe("read");
    expect(convertTool.scope).toBe("shared");
    expect(convertTool.access).toBe("write");

    for (const preset of ["code", "design"] as const) {
      const prompt = await systemPrompt.compose({ preset });
      expect(prompt).toContain("office_inspect");
      expect(prompt).toContain("office_convert");
      expect(prompt).toContain("present_deliverable");
    }
  });

  it("office_inspect：读取真实 .docx / .xlsx / .pptx / .pdf 元信息与文本预览", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    await writeFile(
      join(fixture.root, "spec.docx"),
      createMinimalDocx("这是 Word 正文内容。"),
    );
    await writeFile(join(fixture.root, "budget.xlsx"), createMinimalXlsx());
    await writeFile(
      join(fixture.root, "deck.pptx"),
      createMinimalPptx(["第一页标题", "第二页结论"]),
    );
    await writeFile(
      join(fixture.root, "report.pdf"),
      createMinimalValidPdf("Hello Office Kit PDF"),
    );

    const { tools } = mountOfficeKitPlugin();
    const inspectTool = tools.require("office_inspect");

    const docxRes = (await inspectTool.execute(
      { file_path: "spec.docx" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(docxRes.format).toBe("docx");
    expect(docxRes.pageCount).toBe(3);
    expect(docxRes.metadata.title).toBe("产品方案说明");
    expect(docxRes.metadata.author).toBe("Alice");
    expect(docxRes.textPreview).toContain("这是 Word 正文内容");

    const xlsxRes = (await inspectTool.execute(
      { file_path: "budget.xlsx" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(xlsxRes.format).toBe("xlsx");
    expect(xlsxRes.sheetCount).toBe(2);
    expect(xlsxRes.sheets?.map((s) => s.name)).toEqual(["预算表", "核心指标"]);
    expect(xlsxRes.sheets?.[0]?.rowCount).toBe(3);
    expect(xlsxRes.textPreview).toContain("研发");

    const pptxRes = (await inspectTool.execute(
      { file_path: "deck.pptx" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(pptxRes.format).toBe("pptx");
    expect(pptxRes.slideCount).toBe(2);
    expect(pptxRes.metadata.title).toBe("年度路演");
    expect(pptxRes.textPreview).toContain("[幻灯片 1]");
    expect(pptxRes.textPreview).toContain("第二页结论");

    const pdfRes = (await inspectTool.execute(
      { file_path: "report.pdf" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(pdfRes.format).toBe("pdf");
    expect(pdfRes.pageCount).toBe(1);
    expect(pdfRes.metadata.title).toBe("Quarterly Report");
    expect(pdfRes.metadata.author).toBe("KenFutWork");
    expect(pdfRes.textPreview).toContain("Hello Office Kit PDF");
  });

  it("office_inspect / office_convert 严格拒绝越界路径、符号链接逃逸与只读作用域写入", async () => {
    const rwFixture = await createRealScopeFixture("workspace-write");
    const roFixture = await createRealScopeFixture("read-only");
    cleanups.push(rwFixture.cleanup, roFixture.cleanup);

    const secretDocx = join(rwFixture.outside, "secret.docx");
    await writeFile(secretDocx, createMinimalDocx("secret"));
    await symlink(secretDocx, join(rwFixture.root, "link.docx"));
    await writeFile(join(rwFixture.root, "in.xlsx"), createMinimalXlsx());
    await writeFile(join(roFixture.root, "in.xlsx"), createMinimalXlsx());

    const { tools } = mountOfficeKitPlugin();
    const inspectTool = tools.require("office_inspect");
    const convertTool = tools.require("office_convert");

    await expect(
      inspectTool.execute(
        { file_path: "../outside/secret.docx" },
        { scopeHandle: rwFixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      inspectTool.execute(
        { file_path: "link.docx" },
        { scopeHandle: rwFixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      convertTool.execute(
        { source_path: "in.xlsx", target_path: "../outside/out.csv" },
        { scopeHandle: rwFixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      convertTool.execute(
        { source_path: "in.xlsx", target_path: "out.csv" },
        { scopeHandle: roFixture.scopeHandle },
      ),
    ).rejects.toThrow(/只读/);
  });

  it("office_convert：内置转换链路（DOCX→HTML/TXT、XLSX↔CSV/JSON、MD→HTML）与覆盖保护", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    await writeFile(
      join(fixture.root, "doc.docx"),
      createMinimalDocx("合同条款正文"),
    );
    await writeFile(join(fixture.root, "sheet.xlsx"), createMinimalXlsx());
    await writeFile(
      join(fixture.root, "notes.md"),
      "# 会议纪要\n\n- 确认发布时间\n",
    );

    const { tools } = mountOfficeKitPlugin();
    const convertTool = tools.require("office_convert");

    const docxHtml = (await convertTool.execute(
      { source_path: "doc.docx", target_path: "out/doc.html" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeConvertResult;
    expect(docxHtml.converter).toBe("mammoth");
    expect(await readFile(docxHtml.targetPath, "utf8")).toContain(
      "合同条款正文",
    );

    const xlsxCsv = (await convertTool.execute(
      {
        source_path: "sheet.xlsx",
        target_path: "out/metrics.csv",
        sheet_name: "核心指标",
      },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeConvertResult;
    expect(xlsxCsv.converter).toBe("xlsx");
    expect(await readFile(xlsxCsv.targetPath, "utf8")).toContain("留存率");

    // 禁止默认静默覆盖
    await expect(
      convertTool.execute(
        { source_path: "sheet.xlsx", target_path: "out/metrics.csv" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/已存在/);

    // overwrite=true 允许覆盖
    await convertTool.execute(
      {
        source_path: "sheet.xlsx",
        target_path: "out/metrics.csv",
        overwrite: true,
      },
      { scopeHandle: fixture.scopeHandle },
    );
    expect(await readFile(xlsxCsv.targetPath, "utf8")).toContain("研发");

    // CSV → XLSX 再 inspect 验证
    await convertTool.execute(
      { source_path: "out/metrics.csv", target_path: "out/rebuilt.xlsx" },
      { scopeHandle: fixture.scopeHandle },
    );
    const inspectTool = tools.require("office_inspect");
    const rebuilt = (await inspectTool.execute(
      { file_path: "out/rebuilt.xlsx" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(rebuilt.sheetCount).toBe(1);
    expect(rebuilt.textPreview).toContain("研发");

    // MD → HTML
    const mdHtml = (await convertTool.execute(
      { source_path: "notes.md", target_path: "out/notes.html" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeConvertResult;
    expect(await readFile(mdHtml.targetPath, "utf8")).toContain(
      "<h1>会议纪要</h1>",
    );

    // 同格式或非法格式直接报错
    await expect(
      convertTool.execute(
        { source_path: "doc.docx", target_path: "out/copy.docx" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/无需转换/);
  });

  it("office_convert：PDF → TXT 输出完整正文，预览仍按上限截断", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const filler = "abcdefghij".repeat(10);
    // 12 页 × 70 行 × ~108 字符：完整正文远超 50,000 字符的预览上限
    const pageLines = Array.from({ length: 12 }, (_, pageIndex) =>
      Array.from({ length: 70 }, (_, lineNo) =>
        pageIndex === 11 && lineNo === 69
          ? "PHASE-B2-LAST-PAGE-END"
          : `P${pageIndex + 1}L${lineNo}-${filler}`,
      ),
    );
    await writeFile(
      join(fixture.root, "long.pdf"),
      createLongTextPdf(pageLines),
    );

    const { tools } = mountOfficeKitPlugin();
    const inspectTool = tools.require("office_inspect");
    const convertTool = tools.require("office_convert");

    const preview = (await inspectTool.execute(
      { file_path: "long.pdf" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeInspectResult;
    expect(preview.pageCount).toBe(12);
    expect(preview.truncated).toBe(true);
    expect(preview.textPreview).not.toContain("PHASE-B2-LAST-PAGE-END");

    const converted = (await convertTool.execute(
      { source_path: "long.pdf", target_path: "out/long.txt" },
      { scopeHandle: fixture.scopeHandle },
    )) as OfficeConvertResult;
    const text = await readFile(converted.targetPath, "utf8");
    expect(Array.from(text).length).toBeGreaterThan(50_000);
    expect(text).not.toContain("已截断");
    expect(text).toContain("[第 12 页]");
    expect(text).toContain("PHASE-B2-LAST-PAGE-END");
  });

  it("OOXML 解压只按所需条目计数并拦截高压缩比 ZIP 炸弹", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    // 未压缩正文超过 100 MiB 上限，压缩后不到 1 MiB：典型高压缩比炸弹
    const bombBytes = new Uint8Array(100 * 1024 * 1024 + 1);
    const bomb = zipSync({ "word/document.xml": bombBytes });
    const bombPath = join(fixture.root, "bomb.docx");
    await writeFile(bombPath, bomb);
    expect((await stat(bombPath)).size).toBeLessThan(1024 * 1024);

    const { tools } = mountOfficeKitPlugin();
    await expect(
      tools
        .require("office_inspect")
        .execute(
          { file_path: "bomb.docx" },
          { scopeHandle: fixture.scopeHandle },
        ),
    ).rejects.toThrow(/解压总量超过 100 MiB/);
  });

  it("office_convert：overwrite=false 并发同名目标只允许一方成功", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(
      join(fixture.root, "doc.docx"),
      createMinimalDocx("合同条款正文"),
    );

    const { tools } = mountOfficeKitPlugin();
    const convertTool = tools.require("office_convert");
    const payload = {
      source_path: "doc.docx",
      target_path: "out/race.html",
    };
    const outcomes = await Promise.allSettled([
      convertTool.execute(payload, { scopeHandle: fixture.scopeHandle }),
      convertTool.execute(payload, { scopeHandle: fixture.scopeHandle }),
    ]);
    const fulfilled = outcomes.filter((item) => item.status === "fulfilled");
    const rejected = outcomes.filter(
      (item): item is PromiseRejectedResult => item.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const failure = rejected[0] as PromiseRejectedResult;
    expect((failure.reason as Error).message).toContain("已存在");
    expect(
      await readFile(join(fixture.root, "out/race.html"), "utf8"),
    ).toContain("合同条款正文");
  });

  it("缺失 LibreOffice 时返回清晰中文安装提示；存在时以参数数组安全调用", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "note.md"), "# 方案\n\n内容。\n");

    const missingService = createOfficeKitService({
      sofficeCandidates: ["__nonexistent_soffice_bin__"],
    });
    await expect(
      missingService.convert(fixture.scopeHandle, {
        sourcePath: "note.md",
        targetPath: "note.pdf",
      }),
    ).rejects.toThrow(/未检测到 LibreOffice（soffice）.*brew install/s);

    const capturedCalls: Array<{ file: string; args: readonly string[] }> = [];
    const customService = createOfficeKitService({
      sofficeCandidates: ["soffice"],
      execFileFn: async (file, args) => {
        capturedCalls.push({ file, args });
        if (args[0] === "--version") {
          return { stdout: "LibreOffice 24.8", stderr: "" };
        }
        const outDirIndex = args.indexOf("--outdir");
        const outDir = outDirIndex >= 0 ? args[outDirIndex + 1] : undefined;
        if (outDir) {
          await writeFile(
            join(outDir, "note.pdf"),
            createMinimalValidPdf("Converted"),
          );
        }
        return { stdout: "", stderr: "" };
      },
    });
    const result = await customService.convert(fixture.scopeHandle, {
      sourcePath: "note.md",
      targetPath: "out/note.pdf",
    });
    expect(result.converter).toBe("libreoffice");
    expect(result.sizeBytes).toBeGreaterThan(0);
    const convertCall = capturedCalls.find((c) =>
      c.args.includes("--convert-to"),
    );
    expect(convertCall?.args).toContain("--headless");
    expect(convertCall?.args).toContain("pdf");
  });

  it("office_convert：LibreOffice 产物复制遇并发写入者时报目标已存在", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "note.md"), "# 方案\n\n内容。\n");

    const concurrentBytes = createMinimalValidPdf("Concurrent writer");
    const service = createOfficeKitService({
      sofficeCandidates: ["soffice"],
      execFileFn: async (_file, args) => {
        if (args[0] === "--version") {
          return { stdout: "LibreOffice 24.8", stderr: "" };
        }
        const outDirIndex = args.indexOf("--outdir");
        const outDir = outDirIndex >= 0 ? args[outDirIndex + 1] : undefined;
        if (outDir) {
          await writeFile(
            join(outDir, "note.pdf"),
            createMinimalValidPdf("Converted"),
          );
        }
        // 模拟并发写入者：复制产物前目标已被其它进程创建
        await writeFile(join(fixture.root, "race.pdf"), concurrentBytes);
        return { stdout: "", stderr: "" };
      },
    });

    await expect(
      service.convert(fixture.scopeHandle, {
        sourcePath: "note.md",
        targetPath: "race.pdf",
      }),
    ).rejects.toThrow(/已存在/);
    expect(await readFile(join(fixture.root, "race.pdf"))).toEqual(
      concurrentBytes,
    );
  });

  it("LibreOffice 经解析缝优先：有内置副本时直接用它，不再探测系统候选", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "note.md"), "# 方案\n\n内容。\n");

    const capturedCalls: Array<{ file: string; args: readonly string[] }> = [];
    const service = createOfficeKitService({
      // 系统候选故意全部不可用：能转换成功说明走的是解析缝给出的内置副本
      sofficeCandidates: ["__nonexistent_soffice_bin__"],
      officeTools: resolverFor({ libreoffice: ["soffice"] }),
      execFileFn: async (file, args) => {
        capturedCalls.push({ file, args });
        const outDir = args[args.indexOf("--outdir") + 1];
        if (!outDir) throw new Error("缺少输出目录");
        await writeFile(
          join(outDir, "note.pdf"),
          createMinimalValidPdf("Bundled LibreOffice"),
        );
        return { stdout: "", stderr: "" };
      },
    });
    const result = await service.convert(fixture.scopeHandle, {
      sourcePath: "note.md",
      targetPath: "note.pdf",
    });
    expect(result.converter).toBe("libreoffice");
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.file).toBe("/tools/libreoffice/soffice");
  });

  it("DOCX → MD：有 Pandoc 时用 Pandoc 并原样写回它输出的 Markdown；没有时仍走 mammoth", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "doc.docx"), createMinimalDocx("正文"));

    const markdown = "# 产品方案说明\n\n正文\n";
    const pandocCalls: Array<{ file: string; args: readonly string[] }> = [];
    const withPandoc = createOfficeKitService({
      officeTools: resolverFor({ pandoc: ["pandoc"] }),
      execFileFn: async (file, args) => {
        pandocCalls.push({ file, args });
        return { stdout: markdown, stderr: "" };
      },
    });
    const result = await withPandoc.convert(fixture.scopeHandle, {
      sourcePath: "doc.docx",
      targetPath: "doc.md",
    });
    expect(result.converter).toBe("pandoc");
    expect(await readFile(join(fixture.root, "doc.md"), "utf8")).toBe(markdown);
    expect(pandocCalls[0]?.file).toBe("/tools/pandoc/pandoc");
    expect(pandocCalls[0]?.args.slice(1)).toEqual(["--from=docx", "--to=gfm"]);

    const withoutPandoc = createOfficeKitService({
      officeTools: resolverFor({}),
      execFileFn: async () => {
        throw new Error("不应该调用外部程序");
      },
    });
    const fallback = await withoutPandoc.convert(fixture.scopeHandle, {
      sourcePath: "doc.docx",
      targetPath: "doc-fallback.md",
      overwrite: true,
    });
    expect(fallback.converter).toBe("mammoth");
  });

  it("PDF → PNG：pdftoppm 只渲染指定的那一页；没有 Poppler 或页码非法时给出可读原因", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "a.pdf"), createMinimalValidPdf("A"));
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

    const popplerCalls: Array<{ file: string; args: readonly string[] }> = [];
    const service = createOfficeKitService({
      officeTools: resolverFor({ poppler: ["pdftoppm", "pdftotext"] }),
      execFileFn: async (file, args) => {
        popplerCalls.push({ file, args });
        // pdftoppm 的最后一个参数是输出前缀；-singlefile 时产物是 <前缀>.png
        const prefix = args.at(-1);
        if (!prefix) throw new Error("缺少输出前缀");
        await writeFile(`${prefix}.png`, pngBytes);
        return { stdout: "", stderr: "" };
      },
    });
    const result = await service.convert(fixture.scopeHandle, {
      sourcePath: "a.pdf",
      targetPath: "a-page2.png",
      page: 2,
    });
    expect(result.converter).toBe("poppler");
    expect(result.targetFormat).toBe("png");
    expect(await readFile(join(fixture.root, "a-page2.png"))).toEqual(pngBytes);
    const args = popplerCalls[0]?.args ?? [];
    expect(popplerCalls[0]?.file).toBe("/tools/poppler/pdftoppm");
    expect(args.slice(0, 6)).toEqual(["-f", "2", "-l", "2", "-r", "150"]);
    expect(args.slice(6, 8)).toEqual(["-png", "-singlefile"]);

    // 页码非法：不调用外部程序
    await expect(
      service.convert(fixture.scopeHandle, {
        sourcePath: "a.pdf",
        targetPath: "bad.png",
        page: 0,
      }),
    ).rejects.toThrow(/page 必须是从 1 开始的页码/);
    expect(popplerCalls).toHaveLength(1);

    const withoutPoppler = createOfficeKitService({
      officeTools: resolverFor({}),
      execFileFn: async () => {
        throw new Error("不应该调用外部程序");
      },
    });
    await expect(
      withoutPoppler.convert(fixture.scopeHandle, {
        sourcePath: "a.pdf",
        targetPath: "b.png",
      }),
    ).rejects.toThrow(/没有可用的 Poppler.*Work 引擎/s);
  });

  it("office_pdf：合并按顺序传入多个输入；拆分、加密、解密、修复的参数正确；输出写新文件", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    const pdfA = createMinimalValidPdf("A");
    const pdfB = createMinimalValidPdf("B");
    await writeFile(join(fixture.root, "a.pdf"), pdfA);
    await writeFile(join(fixture.root, "b.pdf"), pdfB);
    const produced = createMinimalValidPdf("Produced");

    const qpdfCalls: Array<{ file: string; args: readonly string[] }> = [];
    const service = createOfficeKitService({
      officeTools: resolverFor({ qpdf: ["qpdf"] }),
      execFileFn: async (file, args) => {
        qpdfCalls.push({ file, args });
        // qpdf 的输出是「--」之后的那一项
        const output = args[args.indexOf("--") + 1];
        if (!output) throw new Error("缺少输出路径");
        await writeFile(output, produced);
        return { stdout: "", stderr: "" };
      },
    });
    const sourceA = join(fixture.root, "a.pdf");
    const sourceB = join(fixture.root, "b.pdf");

    const merged = await service.pdf(fixture.scopeHandle, {
      action: "merge",
      sourcePaths: [sourceA, sourceB],
      targetPath: "merged.pdf",
    });
    expect(merged).toMatchObject({
      action: "merge",
      sourcePaths: [sourceA, sourceB],
      sizeBytes: produced.length,
    });
    const withoutOutput = (args: readonly string[]) =>
      args.slice(0, args.indexOf("--"));
    expect(qpdfCalls[0]?.file).toBe("/tools/qpdf/qpdf");
    expect(withoutOutput(qpdfCalls[0]?.args ?? [])).toEqual([
      "--empty",
      "--pages",
      sourceA,
      sourceB,
    ]);

    await service.pdf(fixture.scopeHandle, {
      action: "split",
      sourcePath: sourceA,
      pages: "1-3,7",
      targetPath: "split.pdf",
    });
    expect(withoutOutput(qpdfCalls[1]?.args ?? [])).toEqual([
      sourceA,
      "--pages",
      sourceA,
      "1-3,7",
    ]);

    await service.pdf(fixture.scopeHandle, {
      action: "encrypt",
      sourcePath: sourceA,
      userPassword: "open",
      targetPath: "enc.pdf",
    });
    // 没给权限密码时与打开密码相同
    expect(withoutOutput(qpdfCalls[2]?.args ?? [])).toEqual([
      sourceA,
      "--encrypt",
      "open",
      "open",
      "256",
    ]);

    await service.pdf(fixture.scopeHandle, {
      action: "decrypt",
      sourcePath: sourceA,
      userPassword: "open",
      targetPath: "dec.pdf",
    });
    expect(withoutOutput(qpdfCalls[3]?.args ?? [])).toEqual([
      "--password=open",
      "--decrypt",
      sourceA,
    ]);

    await service.pdf(fixture.scopeHandle, {
      action: "repair",
      sourcePath: sourceA,
      targetPath: "fixed.pdf",
    });
    expect(withoutOutput(qpdfCalls[4]?.args ?? [])).toEqual([sourceA]);

    // 源文件始终不被修改
    expect(await readFile(sourceA)).toEqual(pdfA);
    expect(await readFile(sourceB)).toEqual(pdfB);
    expect(await readFile(join(fixture.root, "merged.pdf"))).toEqual(produced);
  });

  it("office_pdf：缺必填项、越界路径、已存在目标与外部程序失败都如实拒绝", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);
    await writeFile(join(fixture.root, "a.pdf"), createMinimalValidPdf("A"));
    await writeFile(
      join(fixture.outside, "secret.pdf"),
      createMinimalValidPdf("S"),
    );
    const calls: Array<readonly string[]> = [];
    const service = createOfficeKitService({
      officeTools: resolverFor({ qpdf: ["qpdf"] }),
      execFileFn: async (_file, args) => {
        calls.push(args);
        const output = args[args.indexOf("--") + 1];
        if (output) await writeFile(output, createMinimalValidPdf("X"));
        return { stdout: "", stderr: "" };
      },
    });
    const sourceA = join(fixture.root, "a.pdf");

    // 缺必填项：不调用外部程序
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "split",
        sourcePath: sourceA,
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow(/split 需要页码范围/);
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "split",
        sourcePath: sourceA,
        pages: "0",
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow(/split 需要页码范围/);
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "encrypt",
        sourcePath: sourceA,
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow(/encrypt 需要打开密码/);
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "repair",
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow(/repair 需要源文件/);
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "merge",
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow(/merge 需要至少一个输入文件/);
    expect(calls).toHaveLength(0);

    // 越界源文件：授权目录之外读不到
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "repair",
        sourcePath: join(fixture.outside, "secret.pdf"),
        targetPath: "x.pdf",
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);

    // 已存在的目标：未允许覆盖时拒绝，源文件与原目标内容不变
    const existing = createMinimalValidPdf("Existing");
    await writeFile(join(fixture.root, "exists.pdf"), existing);
    await expect(
      service.pdf(fixture.scopeHandle, {
        action: "repair",
        sourcePath: sourceA,
        targetPath: "exists.pdf",
      }),
    ).rejects.toThrow(/已存在/);
    expect(await readFile(join(fixture.root, "exists.pdf"))).toEqual(existing);

    // 外部程序失败：带上它的错误输出
    const failing = createOfficeKitService({
      officeTools: resolverFor({ qpdf: ["qpdf"] }),
      execFileFn: async () => {
        throw Object.assign(new Error("command failed"), {
          stderr: "a.pdf: invalid PDF structure",
        });
      },
    });
    await expect(
      failing.pdf(fixture.scopeHandle, {
        action: "repair",
        sourcePath: sourceA,
        targetPath: "y.pdf",
      }),
    ).rejects.toThrow(/qpdf 执行失败：a\.pdf: invalid PDF structure/);

    // 没有 qpdf：提示去哪里安装
    const missing = createOfficeKitService({
      officeTools: resolverFor({}),
      execFileFn: async () => {
        throw new Error("不应该调用外部程序");
      },
    });
    await expect(
      missing.pdf(fixture.scopeHandle, {
        action: "repair",
        sourcePath: sourceA,
        targetPath: "z.pdf",
      }),
    ).rejects.toThrow(/没有可用的 qpdf.*Work 引擎/s);
    await expect(
      missing.pdf(undefined, { action: "repair", targetPath: "z.pdf" }),
    ).rejects.toThrow(/必须绑定有效的 Task 执行作用域/);
  });
});
