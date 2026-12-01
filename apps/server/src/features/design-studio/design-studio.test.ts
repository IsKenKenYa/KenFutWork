import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import {
  AgentRunEventBus,
  SystemPromptRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import type { StoredExecutionScope } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createDesignStudioPlugin } from "./plugin.js";
import type { DesignLintResult } from "./types.js";

async function createRealScopeFixture() {
  const baseDir = await mkdtemp(join(tmpdir(), "kfw-design-studio-"));
  const workDir = join(baseDir, "workspace");
  const outsideDir = join(baseDir, "outside");
  await mkdir(workDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  const root = await realpath(workDir);
  const outside = await realpath(outsideDir);

  const stored: StoredExecutionScope = {
    preset: "design",
    state: "ready",
    branchGeneration: 1,
    scope: {
      instanceId: "00000000-0000-4000-8000-000000000001",
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      generation: 1,
      rootDirectory: root,
      additionalDirectories: [],
      sandboxMode: "read-only",
    },
  };
  const scopes = createExecutionScopes({
    repository: { load: async () => structuredClone(stored) },
    localInstance: createRuntimeTestInstance(stored.scope.instanceId),
  });
  const scopeHandle = await scopes.openTask(
    { instanceId: stored.scope.instanceId, accessClientId: null },
    stored.scope.taskId,
  );
  return {
    baseDir,
    root,
    outside,
    scopeHandle,
    cleanup: () => rm(baseDir, { recursive: true, force: true }),
  };
}

function mountDesignStudioPlugin() {
  const tools = new ToolRegistryImpl(new AgentRunEventBus());
  const systemPrompt = new SystemPromptRegistryImpl();
  const ctx = {
    get(key: string) {
      if (key === "tools") return tools;
      if (key === "systemPrompt") return systemPrompt;
      throw new Error(`未提供服务 ${key}`);
    },
  };
  createDesignStudioPlugin().apply(ctx as never);
  return { tools, systemPrompt };
}

describe("design-studio 插件与 design_lint 工具", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup();
    }
  });

  it("注册只读 shared 工具与设计工作流提示段", async () => {
    const { tools, systemPrompt } = mountDesignStudioPlugin();
    const tool = tools.require("design_lint");
    expect(tool.scope).toBe("shared");
    expect(tool.access).toBe("read");

    for (const preset of ["code", "design"] as const) {
      const prompt = await systemPrompt.compose({ preset });
      expect(prompt).toContain("design_lint");
    }
  });

  it("合法响应式原型通过零缺陷预检", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    await mkdir(join(fixture.root, "assets"), { recursive: true });
    await writeFile(join(fixture.root, "assets/hero.png"), "png-bytes");
    await writeFile(
      join(fixture.root, "tokens.css"),
      ":root {\n  --surface: #ffffff;\n  --ink: #111827;\n  --accent: #1d4ed8;\n}\n",
      "utf8",
    );
    await writeFile(
      join(fixture.root, "index.html"),
      [
        "<!DOCTYPE html>",
        '<html lang="zh-CN">',
        "<head>",
        '  <meta charset="utf-8">',
        '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
        "  <title>工作台原型</title>",
        '  <link rel="stylesheet" href="./tokens.css">',
        "  <style>",
        "    .card {",
        "      color: var(--ink);",
        "      background-color: var(--surface);",
        "      width: 100%;",
        "      max-width: 720px;",
        "    }",
        "  </style>",
        "</head>",
        "<body>",
        '  <main class="card">',
        '    <img src="./assets/hero.png" alt="工作台主视觉">',
        '    <label for="email">邮箱</label>',
        '    <input id="email" type="email">',
        '    <button type="button">提交申请</button>',
        '    <a href="/docs">查看文档</a>',
        "  </main>",
        "</body>",
        "</html>",
      ].join("\n"),
      "utf8",
    );

    const { tools } = mountDesignStudioPlugin();
    const lintTool = tools.require("design_lint");
    const result = (await lintTool.execute(
      { file_path: "index.html" },
      { scopeHandle: fixture.scopeHandle },
    )) as DesignLintResult;

    expect(result.passed).toBe(true);
    expect(result.summary).toEqual({ errors: 0, warnings: 0, infos: 0 });
    expect(result.issues).toEqual([]);
    expect(result.checkedFiles).toHaveLength(2);
  });

  it("精确检出缺失视口、低对比度、固定宽度溢出、断链图片、无障碍缺失、空按钮与未定义 CSS 变量及行号", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    await writeFile(
      join(fixture.root, "styles.css"),
      [
        ".bad-card {",
        "  color: #aaaaaa;",
        "  background-color: #ffffff;",
        "  width: 1200px;",
        "  border-color: var(--missing-border);",
        "}",
      ].join("\n"),
      "utf8",
    );

    const htmlLines = [
      "<!DOCTYPE html>", // 1
      '<html lang="zh-CN">', // 2
      "<head>", // 3
      '  <meta charset="utf-8">', // 4
      '  <link rel="stylesheet" href="./styles.css">', // 5
      "  <style>", // 6
      "    .inline-accent { color: var(--undefined-accent); }", // 7
      "  </style>", // 8
      "</head>", // 9
      "<body>", // 10
      '  <img src="./images/missing.png">', // 11
      '  <input type="text">', // 12
      '  <button type="button"></button>', // 13
      '  <a href="#"></a>', // 14
      "</body>", // 15
      "</html>", // 16
    ];
    await writeFile(
      join(fixture.root, "broken.html"),
      htmlLines.join("\n"),
      "utf8",
    );

    const { tools } = mountDesignStudioPlugin();
    const lintTool = tools.require("design_lint");
    const result = (await lintTool.execute(
      { file_path: "broken.html" },
      { scopeHandle: fixture.scopeHandle },
    )) as DesignLintResult;

    expect(result.passed).toBe(false);
    expect(result.summary.errors).toBeGreaterThanOrEqual(6);
    expect(result.summary.warnings).toBeGreaterThanOrEqual(3);

    const byRule = (rule: string) =>
      result.issues.filter((issue) => issue.rule === rule);

    expect(byRule("missing-viewport-meta")).toMatchObject([{ line: 3 }]);
    expect(byRule("broken-image-src")).toMatchObject([{ line: 11 }]);
    expect(byRule("missing-img-alt")).toMatchObject([{ line: 11 }]);
    expect(byRule("missing-control-label").map((i) => i.line)).toEqual(
      expect.arrayContaining([12, 14]),
    );
    expect(byRule("empty-interactive-button").map((i) => i.line)).toEqual(
      expect.arrayContaining([13, 14]),
    );
    expect(byRule("low-contrast")).toMatchObject([
      { line: 2, severity: "error" },
    ]);
    expect(byRule("hardcoded-overflow")).toMatchObject([
      { line: 4, severity: "warning" },
    ]);
    expect(byRule("undefined-css-var").map((i) => i.line)).toEqual(
      expect.arrayContaining([5, 7]),
    );
  });

  it("拒绝越界路径、符号链接逃逸及工作区外引用的本地图片", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const outsideHtml = join(fixture.outside, "outside.html");
    const outsideImg = join(fixture.outside, "secret.png");
    await writeFile(outsideHtml, "<html><head></head><body></body></html>");
    await writeFile(outsideImg, "png");
    await symlink(outsideHtml, join(fixture.root, "escape.html"));
    await writeFile(
      join(fixture.root, "ref-escape.html"),
      [
        "<!DOCTYPE html>",
        '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>',
        '<body><img src="../outside/secret.png" alt="越界图"></body></html>',
      ].join("\n"),
      "utf8",
    );

    const { tools } = mountDesignStudioPlugin();
    const lintTool = tools.require("design_lint");

    await expect(
      lintTool.execute(
        { file_path: "../outside/outside.html" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      lintTool.execute(
        { file_path: outsideHtml },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      lintTool.execute(
        { file_path: "escape.html" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      lintTool.execute({ file_path: "ref-escape.html" }, {}),
    ).rejects.toThrow(/scopeHandle/);

    // 指向授权目录外的本地图片应报告断链/越界，不能读取工作区外文件
    const refEscapeResult = (await lintTool.execute(
      { file_path: "ref-escape.html" },
      { scopeHandle: fixture.scopeHandle },
    )) as DesignLintResult;
    expect(refEscapeResult.passed).toBe(false);
    expect(refEscapeResult.issues).toMatchObject([
      { rule: "broken-image-src", severity: "error", line: 3 },
    ]);
  });

  it("重复引用同一张样式表只读一次并只报告一次问题", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    await writeFile(
      join(fixture.root, "dup.css"),
      ".dup-card {\n  color: var(--missing-ink);\n}\n",
      "utf8",
    );
    await writeFile(
      join(fixture.root, "dup.html"),
      [
        "<!DOCTYPE html>",
        '<html lang="zh-CN">',
        "<head>",
        '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
        '  <link rel="stylesheet" href="./dup.css">',
        '  <link rel="stylesheet" href="./dup.css">',
        "</head>",
        "<body>",
        '  <main class="dup-card">内容</main>',
        "</body>",
        "</html>",
      ].join("\n"),
      "utf8",
    );

    const { tools } = mountDesignStudioPlugin();
    const result = (await tools
      .require("design_lint")
      .execute(
        { file_path: "dup.html" },
        { scopeHandle: fixture.scopeHandle },
      )) as DesignLintResult;

    expect(result.checkedFiles).toHaveLength(2);
    expect(
      result.issues.filter((issue) => issue.rule === "undefined-css-var"),
    ).toHaveLength(1);
  });
});
