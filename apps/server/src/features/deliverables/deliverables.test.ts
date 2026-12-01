import { createHash } from "node:crypto";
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
import { createDeliverablesPlugin } from "./plugin.js";
import type { DeliverableMetadata } from "./types.js";

async function createRealScopeFixture() {
  const baseDir = await mkdtemp(join(tmpdir(), "kfw-deliverables-"));
  const workDir = join(baseDir, "workspace");
  const outsideDir = join(baseDir, "outside");
  await mkdir(workDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  const root = await realpath(workDir);
  const outside = await realpath(outsideDir);

  const stored: StoredExecutionScope = {
    preset: "code",
    state: "ready",
    branchGeneration: 1,
    scope: {
      instanceId: "00000000-0000-4000-8000-000000000001",
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      generation: 1,
      rootDirectory: root,
      additionalDirectories: [],
      sandboxMode: "workspace-write",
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

function mountDeliverablesPlugin() {
  const tools = new ToolRegistryImpl(new AgentRunEventBus());
  const systemPrompt = new SystemPromptRegistryImpl();
  const ctx = {
    get(key: string) {
      if (key === "tools") return tools;
      if (key === "systemPrompt") return systemPrompt;
      throw new Error(`未提供服务 ${key}`);
    },
  };
  createDeliverablesPlugin().apply(ctx as never);
  return { tools, systemPrompt };
}

describe("deliverables 插件与 present_deliverable 工具", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup();
    }
  });

  it("注册只读 shared 工具与 always 系统提示段", async () => {
    const { tools, systemPrompt } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");
    expect(tool.scope).toBe("shared");
    expect(tool.access).toBe("read");

    for (const preset of ["code", "design"] as const) {
      const prompt = await systemPrompt.compose({ preset });
      expect(prompt).toContain("present_deliverable");
      expect(prompt).toContain("交付物");
    }
  });

  it("正常呈交：校验存在性并提取规范路径、大小、MIME 与 SHA-256 前 16 位", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const subDir = join(fixture.root, "reports");
    await mkdir(subDir, { recursive: true });
    const content = "# 测试报告\n\n完成交付物检查。\n";
    const reportPath = join(subDir, "summary.md");
    await writeFile(reportPath, content, "utf8");
    const expectedDigest = createHash("sha256")
      .update(content, "utf8")
      .digest("hex")
      .slice(0, 16);

    const { tools } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");
    const result = (await tool.execute(
      {
        file_path: "reports/summary.md",
        title: "架构分析报告",
        summary: "包含关键结论与验证摘要",
      },
      { scopeHandle: fixture.scopeHandle },
    )) as DeliverableMetadata;

    expect(result.kind).toBe("deliverable");
    expect(result.filePath).toBe(reportPath);
    expect(result.fileName).toBe("summary.md");
    expect(result.title).toBe("架构分析报告");
    expect(result.summary).toBe("包含关键结论与验证摘要");
    expect(result.sizeBytes).toBe(Buffer.byteLength(content, "utf8"));
    expect(result.mimeType).toBe("text/markdown; charset=utf-8");
    expect(result.sha256Prefix).toBe(expectedDigest);
    expect(result.sha256Prefix).toHaveLength(16);
    expect(result.extension).toBe(".md");
    expect(Date.parse(result.presentedAt)).not.toBeNaN();

    // 支持绝对路径且不传 title 时默认使用文件名
    const absResult = (await tool.execute(
      { file_path: reportPath },
      { scopeHandle: fixture.scopeHandle },
    )) as DeliverableMetadata;
    expect(absResult.title).toBe("summary.md");
    expect(absResult.summary).toBeUndefined();
  });

  it("拒绝目录路径", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const dirPath = join(fixture.root, "exports");
    await mkdir(dirPath, { recursive: true });
    const { tools } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");

    await expect(
      tool.execute(
        { file_path: "exports" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/普通文件/);
  });

  it("拒绝不存在的文件", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const { tools } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");
    await expect(
      tool.execute(
        { file_path: "not-found.pdf" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/找不到/);
  });

  it("拒绝越界路径（.. 遍历、工作区外绝对路径与符号链接逃逸）与缺失 scopeHandle", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const secretFile = join(fixture.outside, "secret.txt");
    await writeFile(secretFile, "top-secret", "utf8");
    const escapeLink = join(fixture.root, "escape.txt");
    await symlink(secretFile, escapeLink);

    const { tools } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");

    await expect(
      tool.execute(
        { file_path: "../outside/secret.txt" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      tool.execute(
        { file_path: secretFile },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(
      tool.execute(
        { file_path: "escape.txt" },
        { scopeHandle: fixture.scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    await expect(tool.execute({ file_path: "any.txt" }, {})).rejects.toThrow(
      /scopeHandle/,
    );
  });

  it("支持 AbortSignal 取消且取消后不泄漏句柄", async () => {
    const fixture = await createRealScopeFixture();
    cleanups.push(fixture.cleanup);

    const filePath = join(fixture.root, "abort-check.txt");
    await writeFile(filePath, "hello deliverable", "utf8");

    const { tools } = mountDeliverablesPlugin();
    const tool = tools.require("present_deliverable");
    const controller = new AbortController();
    controller.abort(new Error("已取消呈交"));

    await expect(
      tool.execute(
        { file_path: "abort-check.txt" },
        { scopeHandle: fixture.scopeHandle, signal: controller.signal },
      ),
    ).rejects.toThrow(/已取消呈交/);
  });
});
