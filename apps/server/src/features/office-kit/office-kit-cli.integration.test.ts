import { execFile } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { WorkOfficeToolId } from "@kenfutwork/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getOfficeToolInstallSnapshot,
  startOfficeToolInstall,
} from "../work/office-tool-install.js";
import {
  currentOfficePlatform,
  listWorkOfficeToolRegistrations,
  resolveOfficeTool,
} from "../work/office-tools.js";
import { createRealScopeFixture } from "./office-kit-test-fixtures.js";
import { createOfficeKitService } from "./service.js";
import type { OfficeToolResolver } from "./types.js";

/**
 * 真实链路（integration，默认跳过）：设置 `OFFICE_KIT_CLI_IT=1` 后运行。
 * 按注册表里的锚定值真实下载并安装当前平台的四个工具，再用真实文件走一遍
 * office-kit 的外部工具调用：Word → Markdown、Word → PDF、PDF → 图片、PDF 整理。
 * 需要外网；LibreOffice 的安装包有 376 MB。
 *
 * 可选 `OFFICE_KIT_CLI_ARCHIVE_DIR`：指向一个目录，里面按安装包原文件名放着已下载的
 * 安装包；有的包就从本机临时 HTTP 服务取（仍走校验与解包），没有的仍从上游下载。
 */
const runFile = promisify(execFile);
const archiveDir = process.env.OFFICE_KIT_CLI_ARCHIVE_DIR;

describe.skipIf(process.env.OFFICE_KIT_CLI_IT !== "1")(
  "office-kit 外部工具真实链路",
  () => {
    const platform = currentOfficePlatform();
    const servers: http.Server[] = [];
    let toolsDir = "";
    let root = "";
    let scopeHandle: Awaited<
      ReturnType<typeof createRealScopeFixture>
    >["scopeHandle"];
    let cleanup: () => Promise<void> = async () => {};
    let resolver: OfficeToolResolver;

    beforeAll(async () => {
      const baseDir = await mkdtemp(join(tmpdir(), "office-kit-it-"));
      toolsDir = join(baseDir, "tools");
      const fixture = await createRealScopeFixture();
      root = fixture.root;
      scopeHandle = fixture.scopeHandle;
      cleanup = async () => {
        await fixture.cleanup();
        await rm(baseDir, { recursive: true, force: true });
      };
      resolver = {
        resolve: (toolId: WorkOfficeToolId) =>
          resolveOfficeTool({ toolsDir, toolId, preferBundled: true }),
      };

      // 本机安装包缓存：按原文件名提供，省掉重复下载几百 MB
      let mirror = "";
      if (archiveDir) {
        const server = http.createServer((request, response) => {
          const name = decodeURIComponent(
            (request.url ?? "/").replace(/^\//u, ""),
          );
          const file = join(archiveDir, name);
          if (!existsSync(file)) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { "content-length": statSync(file).size });
          createReadStream(file).pipe(response);
        });
        servers.push(server);
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve),
        );
        mirror = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      }

      // 真实下载并安装：注册表锚定值与上游发布不一致时这里会直接失败
      for (const registration of listWorkOfficeToolRegistrations()) {
        const pinned = platform ? registration.packages[platform] : undefined;
        if (!pinned) continue;
        const cached =
          mirror && existsSync(join(archiveDir ?? "", pinned.asset));
        const { started } = startOfficeToolInstall({
          toolsDir,
          toolId: registration.id,
          pinned: cached
            ? {
                ...pinned,
                url: `${mirror}/${encodeURIComponent(pinned.asset)}`,
              }
            : pinned,
        });
        if (!started) throw new Error(`${registration.id} 的安装已在进行中`);
        let snapshot = getOfficeToolInstallSnapshot(registration.id);
        const deadline = Date.now() + 30 * 60_000;
        while (snapshot.state === "installing" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          snapshot = getOfficeToolInstallSnapshot(registration.id);
        }
        if (snapshot.state !== "ready")
          throw new Error(
            `${registration.id} 安装失败：${snapshot.state === "error" ? snapshot.error : "超时"}`,
          );
      }
    }, 40 * 60_000);

    afterAll(async () => {
      await cleanup();
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      );
    });

    it("四个内置副本的主程序都能运行并回报版本", async () => {
      for (const registration of listWorkOfficeToolRegistrations()) {
        const located = await resolver.resolve(registration.id);
        if (!located) {
          // 当前平台没有登记安装包的工具（如 macOS / Linux 上的 Poppler、LibreOffice）
          expect(
            platform ? registration.packages[platform] : undefined,
          ).toBeUndefined();
          continue;
        }
        expect(located.source).toBe("bundled");
        const command = located.commands[registration.executables[0] ?? ""];
        expect(command).toBeTruthy();
        const { stdout, stderr } = await runFile(
          command ?? "",
          [...registration.versionArgs],
          { timeout: 120_000, windowsHide: true },
        );
        expect(`${stdout}${stderr}`).toMatch(/\d+\.\d+/u);
      }
    }, 300_000);

    it("Word → Markdown → Word：Pandoc 往返保留标题与表格", async () => {
      const service = createOfficeKitService({
        officeTools: resolver,
        conversionTimeoutMs: 180_000,
      });
      const markdown = [
        "# 季度报告",
        "",
        "| 部门 | 预算 |",
        "| --- | ---: |",
        "| 研发 | 120000 |",
        "",
        "- 第一项",
        "- 第二项",
      ].join("\n");
      const pandoc = (await resolver.resolve("pandoc"))?.commands.pandoc;
      expect(pandoc).toBeTruthy();
      await writeFile(join(root, "report.md"), markdown);
      // 先用 Pandoc 生成一份真实的 .docx
      await runFile(pandoc ?? "", [
        join(root, "report.md"),
        "-o",
        join(root, "report.docx"),
      ]);

      const result = await service.convert(scopeHandle, {
        sourcePath: "report.docx",
        targetPath: "roundtrip.md",
      });
      expect(result.converter).toBe("pandoc");
      const roundtrip = await readFile(join(root, "roundtrip.md"), "utf8");
      expect(roundtrip).toContain("季度报告");
      expect(roundtrip).toContain("研发");
      expect(roundtrip).toContain("第二项");
    }, 300_000);

    it("Word → PDF → PNG：LibreOffice 转出 PDF，Poppler 渲染第一页", async () => {
      const service = createOfficeKitService({
        officeTools: resolver,
        conversionTimeoutMs: 300_000,
      });
      const toPdf = await service.convert(scopeHandle, {
        sourcePath: "report.docx",
        targetPath: "report.pdf",
      });
      expect(toPdf.converter).toBe("libreoffice");
      expect(toPdf.sizeBytes).toBeGreaterThan(1000);
      const pdfBytes = await readFile(join(root, "report.pdf"));
      expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");

      const toPng = await service.convert(scopeHandle, {
        sourcePath: "report.pdf",
        targetPath: "report-page1.png",
      });
      expect(toPng.converter).toBe("poppler");
      const png = await readFile(join(root, "report-page1.png"));
      expect([...png.subarray(0, 8)]).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      // 只渲染一页：换一页不存在的页码应当报错
      await expect(
        service.convert(scopeHandle, {
          sourcePath: "report.pdf",
          targetPath: "report-page99.png",
          page: 99,
        }),
      ).rejects.toThrow(/pdftoppm(?:\.exe)? 执行失败/u);
      expect(await readFile(join(root, "report-page1.png"))).toEqual(png);
    }, 600_000);

    it("PDF 合并、拆分、加密、解密、修复：结果用 Poppler 的 pdfinfo 逐个核对", async () => {
      const service = createOfficeKitService({
        officeTools: resolver,
        conversionTimeoutMs: 180_000,
      });
      const pdfinfo = (await resolver.resolve("poppler"))?.commands.pdfinfo;
      expect(pdfinfo).toBeTruthy();
      const pagesOf = async (file: string, password?: string) => {
        const { stdout } = await runFile(
          pdfinfo ?? "",
          [...(password ? ["-upw", password] : []), join(root, file)],
          { timeout: 60_000, windowsHide: true },
        );
        const pages = /^Pages:\s+(\d+)/mu.exec(stdout)?.[1];
        expect(pages, `pdfinfo 输出里没有页数：${stdout}`).toBeTruthy();
        return Number(pages);
      };
      // report.docx 再导出一份两页的 PDF
      const twoPages = await service.convert(scopeHandle, {
        sourcePath: "report.docx",
        targetPath: "two-pages.pdf",
      });
      expect(twoPages.converter).toBe("libreoffice");
      const total = await pagesOf("two-pages.pdf");
      expect(total).toBeGreaterThanOrEqual(1);

      // 合并：两份两页 → 页数翻倍
      const merged = await service.pdf(scopeHandle, {
        action: "merge",
        sourcePaths: [join(root, "two-pages.pdf"), join(root, "report.pdf")],
        targetPath: "merged.pdf",
      });
      expect(merged.sizeBytes).toBeGreaterThan(1000);
      expect(await pagesOf("merged.pdf")).toBe(
        total + (await pagesOf("report.pdf")),
      );

      // 拆分：只保留第 1 页
      await service.pdf(scopeHandle, {
        action: "split",
        sourcePath: join(root, "merged.pdf"),
        pages: "1",
        targetPath: "first-page.pdf",
      });
      expect(await pagesOf("first-page.pdf")).toBe(1);

      // 加密：不带密码读不出页数，带密码可以
      await service.pdf(scopeHandle, {
        action: "encrypt",
        sourcePath: join(root, "first-page.pdf"),
        userPassword: "open-sesame",
        targetPath: "locked.pdf",
      });
      await expect(pagesOf("locked.pdf")).rejects.toThrow();
      expect(await pagesOf("locked.pdf", "open-sesame")).toBe(1);

      // 解密：不带密码可以读
      await service.pdf(scopeHandle, {
        action: "decrypt",
        sourcePath: join(root, "locked.pdf"),
        userPassword: "open-sesame",
        targetPath: "unlocked.pdf",
      });
      expect(await pagesOf("unlocked.pdf")).toBe(1);

      // 修复：原样重新写出，页数不变
      await service.pdf(scopeHandle, {
        action: "repair",
        sourcePath: join(root, "unlocked.pdf"),
        targetPath: "repaired.pdf",
      });
      expect(await pagesOf("repaired.pdf")).toBe(1);

      // 源文件没有被改动
      expect(await readFile(join(root, "locked.pdf"))).not.toEqual(
        await readFile(join(root, "unlocked.pdf")),
      );
    }, 900_000);
  },
);
