import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type WorkOfficePlatform,
  type WorkOfficeToolId,
  workOfficePlatformSchema,
} from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  currentOfficePlatform,
  findOfficeToolRegistration,
  findSystemOfficeTool,
  listOfficeTools,
  listWorkOfficeToolRegistrations,
  officeExecutableName,
  officePreferencesPath,
  readOfficePreferences,
  resolveOfficeTool,
  updateOfficePreferences,
  type WorkOfficeToolRegistration,
} from "./office-tools.js";

const createdDirs: string[] = [];

afterEach(() => {
  for (const dir of createdDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function makeToolsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "office-tools-reg-"));
  createdDirs.push(dir);
  return dir;
}

const ALL_PLATFORMS: WorkOfficePlatform[] = [
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
  "linux-x64",
  "linux-arm64",
];

/** 在工具目录里放一份完整的托管副本（标记 + 主程序）。 */
function placeBundledCopy(
  toolsDir: string,
  toolId: WorkOfficeToolId,
  bin: string,
): void {
  mkdirSync(dirname(join(toolsDir, toolId, bin)), { recursive: true });
  writeFileSync(join(toolsDir, toolId, bin), "fake");
  writeFileSync(
    join(toolsDir, toolId, ".kenfutwork-install.json"),
    JSON.stringify({
      toolId,
      version: "1.2.3",
      sha256: "a".repeat(64),
      bin,
      diskBytes: 4,
      installedAt: "2026-12-18T00:00:00.000Z",
    }),
  );
}

describe("office tool registry facts", () => {
  it("registers four tools whose upstream facts are complete and consistent", () => {
    const registrations = listWorkOfficeToolRegistrations();
    expect(registrations.map((item) => item.id)).toEqual([
      "qpdf",
      "pandoc",
      "poppler",
      "libreoffice",
    ]);
    for (const registration of registrations) {
      // 许可证为 2026-12-18 逐个到上游核对过的四种
      expect(registration.license).toMatch(
        /^(Apache-2\.0|MPL-2\.0|GPL-2\.0-or-later)$/u,
      );
      expect(registration.purpose).not.toMatch(/[。；，]/u);
      expect(registration.executables.length).toBeGreaterThan(0);
      for (const [platform, pinned] of Object.entries(registration.packages)) {
        expect(workOfficePlatformSchema.safeParse(platform).success).toBe(true);
        expect(pinned.sha256).toMatch(/^[a-f0-9]{64}$/u);
        expect(pinned.bytes).toBeGreaterThan(0);
        // 解包后大概占用不小于安装包本身
        expect(pinned.installedBytes).toBeGreaterThanOrEqual(pinned.bytes);
        expect(pinned.url).toMatch(/^https:\/\//u);
        expect(pinned.url).toContain(pinned.asset);
        // 主程序是包内的相对路径，不允许越界或反斜杠
        expect(pinned.bin).not.toMatch(/(^\/|\\|\.\.)/u);
        // msi 解包只在 Windows 上可用，不能登记到其他平台
        if (pinned.kind === "msi") expect(platform).toMatch(/^win32-/u);
      }
    }
    // 四个工具都覆盖 Windows x64；qpdf 六个平台齐全；Pandoc 上游没有 Windows arm64 包
    for (const registration of registrations)
      expect(registration.packages["win32-x64"]).toBeDefined();
    expect(
      Object.keys(findOfficeToolRegistration("qpdf")?.packages ?? {}).sort(),
    ).toEqual([...ALL_PLATFORMS].sort());
    expect(
      Object.keys(findOfficeToolRegistration("pandoc")?.packages ?? {}).sort(),
    ).toEqual(
      ALL_PLATFORMS.filter((platform) => platform !== "win32-arm64").sort(),
    );
  });

  it("names executables per platform and reports the current platform", () => {
    if (process.platform === "win32") {
      expect(officeExecutableName("qpdf")).toBe("qpdf.exe");
      // soffice 用能回显输出的控制台包装程序
      expect(officeExecutableName("soffice")).toBe("soffice.com");
      expect(currentOfficePlatform()).toBe(
        process.arch === "arm64" ? "win32-arm64" : "win32-x64",
      );
    } else {
      expect(officeExecutableName("qpdf")).toBe("qpdf");
      expect(officeExecutableName("soffice")).toBe("soffice");
    }
  });
});

describe("office tool preferences and installed facts", () => {
  it("starts from defaults and merges partial updates into one preferences file", async () => {
    const toolsDir = await makeToolsDir();
    expect(await readOfficePreferences(toolsDir)).toEqual({
      setupDone: false,
      officeEngine: null,
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: true,
        libreoffice: true,
      },
    });

    const first = await updateOfficePreferences(toolsDir, { setupDone: true });
    expect(first).toEqual({
      setupDone: true,
      officeEngine: null,
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: true,
        libreoffice: true,
      },
    });
    const second = await updateOfficePreferences(toolsDir, {
      officeEngine: "builtin-editors",
      preferBundled: { poppler: false, libreoffice: false },
    });
    expect(second).toEqual({
      setupDone: true,
      officeEngine: "builtin-editors",
      preferBundled: {
        qpdf: true,
        pandoc: true,
        poppler: false,
        libreoffice: false,
      },
    });
    // 再只改工具偏好时，已选的 office 引擎保持不变；显式传 null 才清空
    const third = await updateOfficePreferences(toolsDir, {
      preferBundled: { qpdf: false },
    });
    expect(third.officeEngine).toBe("builtin-editors");
    expect(third.preferBundled.qpdf).toBe(false);
    expect(
      (await updateOfficePreferences(toolsDir, { officeEngine: null }))
        .officeEngine,
    ).toBeNull();
    expect(await readOfficePreferences(toolsDir)).toEqual({
      ...third,
      officeEngine: null,
    });
    // 只留下一个偏好文件，没有临时文件
    expect(await readdir(toolsDir)).toEqual(["preferences.json"]);
  });

  it("fails loudly when the preferences file cannot be read", async () => {
    const toolsDir = await makeToolsDir();
    await writeFile(officePreferencesPath(toolsDir), "{not json");
    await expect(readOfficePreferences(toolsDir)).rejects.toThrow(
      /办公工具偏好文件无法读取/u,
    );
  });

  it("lists registry facts with installed state read from the data directory", async () => {
    const toolsDir = await makeToolsDir();
    const empty = await listOfficeTools({ toolsDir });
    expect(empty.map((tool) => tool.id)).toEqual([
      "qpdf",
      "pandoc",
      "poppler",
      "libreoffice",
    ]);
    const platform = currentOfficePlatform();
    for (const tool of empty) {
      expect(tool.installed).toBe(false);
      expect(tool.installedVersion).toBeNull();
      expect(tool.diskBytes).toBe(0);
      expect(tool.preferBundled).toBe(true);
      // 当前平台的锚定包与注册表一致；没有登记时如实为 null
      expect(tool.pinned).toEqual(
        platform
          ? (findOfficeToolRegistration(tool.id)?.packages[platform] ?? null)
          : null,
      );
    }

    placeBundledCopy(
      toolsDir,
      "qpdf",
      join("bin", officeExecutableName("qpdf")),
    );
    const listed = await listOfficeTools({ toolsDir });
    const qpdf = listed.find((tool) => tool.id === "qpdf");
    expect(qpdf).toMatchObject({
      installed: true,
      installedVersion: "1.2.3",
      diskBytes: 4,
    });
    // 其余工具不受影响
    expect(
      listed.filter((tool) => tool.installed).map((tool) => tool.id),
    ).toEqual(["qpdf"]);
  });

  it("fails loudly when an install marker is damaged", async () => {
    const toolsDir = await makeToolsDir();
    mkdirSync(join(toolsDir, "qpdf"));
    writeFileSync(
      join(toolsDir, "qpdf", ".kenfutwork-install.json"),
      JSON.stringify({ toolId: "qpdf" }),
    );
    await expect(listOfficeTools({ toolsDir })).rejects.toThrow(
      /内置副本的安装记录损坏/u,
    );
  });
});

describe("office tool resolution", () => {
  it("prefers the bundled copy, then falls back to what is installed on the computer", async () => {
    const toolsDir = await makeToolsDir();
    placeBundledCopy(
      toolsDir,
      "qpdf",
      join("bin", officeExecutableName("qpdf")),
    );
    const bundled = await resolveOfficeTool({
      toolsDir,
      toolId: "qpdf",
      preferBundled: true,
    });
    expect(bundled?.source).toBe("bundled");
    expect(bundled?.commands.qpdf).toBe(
      join(toolsDir, "qpdf", "bin", officeExecutableName("qpdf")),
    );

    // 关闭「使用内置」后不再用托管副本：本机装了 qpdf 就是 system，没装就是 null
    const notPreferred = await resolveOfficeTool({
      toolsDir,
      toolId: "qpdf",
      preferBundled: false,
    });
    expect(notPreferred === null || notPreferred.source === "system").toBe(
      true,
    );

    // 主程序文件丢失的托管副本不算已安装
    rmSync(join(toolsDir, "qpdf", "bin", officeExecutableName("qpdf")), {
      force: true,
    });
    const missingBin = await resolveOfficeTool({
      toolsDir,
      toolId: "qpdf",
      preferBundled: true,
    });
    expect(missingBin === null || missingBin.source === "system").toBe(true);

    // 未登记的工具直接报错
    await expect(
      resolveOfficeTool({
        toolsDir,
        toolId: "no-such-tool" as WorkOfficeToolId,
        preferBundled: true,
      }),
    ).rejects.toThrow(/未登记的办公工具/u);
  });

  it("detects an installed copy by running its main program and skipping missing paths", async () => {
    // 用当前 Node 可执行文件当作「电脑上已安装的工具」：候选里第一个路径不存在，应被跳过
    const base: Omit<WorkOfficeToolRegistration, "id" | "systemCandidates"> = {
      title: "Pandoc",
      purpose: "测试",
      homepage: "https://example.invalid/",
      license: "MIT",
      executables: ["pandoc", "pandoc-lua"],
      versionArgs: ["--version"],
      packages: {},
    };
    const found = await findSystemOfficeTool({
      ...base,
      id: "pandoc",
      systemCandidates: [
        join(tmpdir(), "definitely-missing", "pandoc"),
        process.execPath,
      ],
    });
    expect(found).toBe(process.execPath);

    // 候选全部不可运行时返回 null
    const none = await findSystemOfficeTool({
      ...base,
      id: "poppler",
      systemCandidates: [join(tmpdir(), "no-such-dir", "no-such-tool")],
    });
    expect(none).toBeNull();
  });
});
