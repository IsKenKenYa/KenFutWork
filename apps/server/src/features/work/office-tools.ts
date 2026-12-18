import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type WorkOfficePinnedPackage,
  type WorkOfficePlatform,
  type WorkOfficePreferences,
  type WorkOfficePreferencesUpdate,
  type WorkOfficeTool,
  type WorkOfficeToolId,
  workOfficePlatformSchema,
  workOfficePreferencesSchema,
} from "@kenfutwork/shared";

/**
 * 办公命令行工具注册表与本机事实（WD-8）。
 *
 * 四个工具不随安装包分发：注册表登记上游锚定的安装包（版本 / 体积 / sha256 以上游
 * 发布为准，2026-12-18 逐个下载核对；installedBytes 是解包后的文件总量，界面对未安装
 * 的工具显示「占用约」），按需下载到 `<dataRoot>/work/office-tools/<id>`。
 * Agent 用哪一份由偏好决定：默认使用托管副本，关闭后改用电脑上已安装的那一份。
 * 当前平台没有登记安装包的工具如实返回 `pinned: null`，只支持使用已安装的那一份。
 */

export interface WorkOfficeToolRegistration {
  id: WorkOfficeToolId;
  title: string;
  purpose: string;
  homepage: string;
  /** 上游 SPDX 许可证表达式。 */
  license: string;
  /** 工具目录内的可执行文件名（不含扩展名）；第一个是主程序，对应安装包的 `bin`。 */
  executables: readonly string[];
  /** 探测电脑上已安装副本时传给主程序的参数。 */
  versionArgs: readonly string[];
  /** 电脑上已安装副本的候选（命令名或绝对路径），按顺序取第一个能运行的。 */
  systemCandidates: readonly string[];
  packages: Partial<Record<WorkOfficePlatform, WorkOfficePinnedPackage>>;
}

const QPDF_VERSION = "12.4.3";
const QPDF_RELEASE = `https://github.com/qpdf/qpdf/releases/download/v${QPDF_VERSION}`;

const PANDOC_VERSION = "3.15";
const PANDOC_RELEASE = `https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}`;

/** Poppler 上游只发源码，Windows 使用社区构建（oschwartz10612/poppler-windows）。 */
const POPPLER_VERSION = "26.09.0";
const POPPLER_ASSET = `Release-${POPPLER_VERSION}-0.zip`;

/** LibreOffice 官方 Windows 安装包；sha256 为 2026-12-18 从官方下载站取得后计算。 */
const LIBREOFFICE_VERSION = "26.8.3";
const LIBREOFFICE_ASSET = `LibreOffice_${LIBREOFFICE_VERSION}_Win_x86-64.msi`;

/** 电脑上已安装的 LibreOffice（soffice）候选：环境变量、PATH、各平台默认安装目录。 */
export function defaultSofficeCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.LIBREOFFICE_BIN?.trim()) {
    candidates.push(process.env.LIBREOFFICE_BIN.trim());
  }
  candidates.push("soffice", "libreoffice");
  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      "/opt/homebrew/bin/soffice",
    );
  } else if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
      "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
    );
  }
  return candidates;
}

function pandocSystemCandidates(): string[] {
  const candidates: string[] = ["pandoc"];
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA)
      candidates.push(join(process.env.LOCALAPPDATA, "Pandoc", "pandoc.exe"));
    candidates.push("C:\\Program Files\\Pandoc\\pandoc.exe");
  } else if (process.platform === "darwin") {
    candidates.push(
      "/opt/homebrew/bin/pandoc",
      "/usr/local/bin/pandoc",
      "/Applications/Pandoc.app/Contents/MacOS/pandoc",
    );
  }
  return candidates;
}

function popplerSystemCandidates(): string[] {
  const candidates: string[] = ["pdftoppm"];
  if (process.platform === "win32") {
    candidates.push(
      "C:\\poppler\\Library\\bin\\pdftoppm.exe",
      "C:\\Program Files\\poppler\\Library\\bin\\pdftoppm.exe",
    );
  } else if (process.platform === "darwin") {
    candidates.push("/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm");
  }
  return candidates;
}

function qpdfSystemCandidates(): string[] {
  const candidates: string[] = ["qpdf"];
  if (process.platform === "win32")
    candidates.push("C:\\Program Files\\qpdf\\bin\\qpdf.exe");
  return candidates;
}

const WORK_OFFICE_TOOL_REGISTRY: readonly WorkOfficeToolRegistration[] = [
  {
    id: "qpdf",
    title: "qpdf",
    purpose: "PDF 拆分 合并 加密 修复",
    homepage: "https://qpdfbox.com/",
    license: "Apache-2.0",
    executables: ["qpdf"],
    versionArgs: ["--version"],
    systemCandidates: qpdfSystemCandidates(),
    packages: {
      "win32-x64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-msvc64.zip`,
        bytes: 28114690,
        installedBytes: 87320967,
        sha256:
          "ca71e0cf021ba87613d791ac4c5ce735c10b6e21aee3ed1dae40a87f48cb7e30",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-msvc64.zip`,
        bin: "bin/qpdf.exe",
      },
      "win32-arm64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-msvc-arm64.zip`,
        bytes: 29308453,
        installedBytes: 87320967,
        sha256:
          "b3dbb3a1e478b3cecdb9d0b35fefc5477e06eb3aeeede91443998c6885dc39b6",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-msvc-arm64.zip`,
        bin: "bin/qpdf.exe",
      },
      "darwin-x64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-bin-macos-x86_64.zip`,
        bytes: 2978864,
        installedBytes: 9281700,
        sha256:
          "0cb25c87144b084f4b964c032490c89d4af174cd6fde58204194250726f29778",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-bin-macos-x86_64.zip`,
        bin: "bin/qpdf",
      },
      "darwin-arm64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-bin-macos-arm64.zip`,
        bytes: 3230004,
        installedBytes: 8553092,
        sha256:
          "037bd95c5ebce1fea87ee4da7e4c03a0fa1dd3aba048965e0fd666280154f7bb",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-bin-macos-arm64.zip`,
        bin: "bin/qpdf",
      },
      "linux-x64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-bin-linux-x86_64.zip`,
        bytes: 4045728,
        installedBytes: 11322497,
        sha256:
          "03de273657212297dd27d1c7d827e30b181a96dac7f0ce8466f20b38455c1781",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-bin-linux-x86_64.zip`,
        bin: "bin/qpdf",
      },
      "linux-arm64": {
        version: QPDF_VERSION,
        kind: "zip",
        asset: `qpdf-${QPDF_VERSION}-bin-linux-aarch64.zip`,
        bytes: 3875582,
        installedBytes: 10663209,
        sha256:
          "6141a6ab3e94f48de878748981c3a14601f56d504fca972fea642dc17595d67d",
        url: `${QPDF_RELEASE}/qpdf-${QPDF_VERSION}-bin-linux-aarch64.zip`,
        bin: "bin/qpdf",
      },
    },
  },
  {
    id: "pandoc",
    title: "Pandoc",
    purpose: "读取 Word 文档内容",
    homepage: "https://pandoc.org/",
    license: "GPL-2.0-or-later",
    executables: ["pandoc"],
    versionArgs: ["--version"],
    systemCandidates: pandocSystemCandidates(),
    packages: {
      "win32-x64": {
        version: PANDOC_VERSION,
        kind: "zip",
        asset: `pandoc-${PANDOC_VERSION}-windows-x86_64.zip`,
        bytes: 46261717,
        installedBytes: 251298374,
        sha256:
          "e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247",
        url: `${PANDOC_RELEASE}/pandoc-${PANDOC_VERSION}-windows-x86_64.zip`,
        bin: "pandoc.exe",
      },
      "darwin-x64": {
        version: PANDOC_VERSION,
        kind: "zip",
        asset: `pandoc-${PANDOC_VERSION}-x86_64-macOS.zip`,
        bytes: 30539068,
        installedBytes: 136382289,
        sha256:
          "90e0c66d00fb4dd2333c11d26498f57093548a68e58a1d0f5ffe874dd8624ca8",
        url: `${PANDOC_RELEASE}/pandoc-${PANDOC_VERSION}-x86_64-macOS.zip`,
        bin: "bin/pandoc",
      },
      "darwin-arm64": {
        version: PANDOC_VERSION,
        kind: "zip",
        asset: `pandoc-${PANDOC_VERSION}-arm64-macOS.zip`,
        bytes: 46507246,
        installedBytes: 205315121,
        sha256:
          "71b87dae3a842e217588afcc2a263562eed7e97c262b15793721d7a687f17903",
        url: `${PANDOC_RELEASE}/pandoc-${PANDOC_VERSION}-arm64-macOS.zip`,
        bin: "bin/pandoc",
      },
      "linux-x64": {
        version: PANDOC_VERSION,
        kind: "tar-gz",
        asset: `pandoc-${PANDOC_VERSION}-linux-amd64.tar.gz`,
        bytes: 38867415,
        installedBytes: 176211313,
        sha256:
          "b1b952cf00581713d9141f571b1855bc40fc766061ea97e51bba6f48efa0ddac",
        url: `${PANDOC_RELEASE}/pandoc-${PANDOC_VERSION}-linux-amd64.tar.gz`,
        bin: "bin/pandoc",
      },
      "linux-arm64": {
        version: PANDOC_VERSION,
        kind: "tar-gz",
        asset: `pandoc-${PANDOC_VERSION}-linux-arm64.tar.gz`,
        bytes: 41672664,
        installedBytes: 188726321,
        sha256:
          "715e5137b7594c243c4f5462ebae6d62d9d3f5bfa826f4ae833ade5e40a07052",
        url: `${PANDOC_RELEASE}/pandoc-${PANDOC_VERSION}-linux-arm64.tar.gz`,
        bin: "bin/pandoc",
      },
    },
  },
  {
    id: "poppler",
    title: "Poppler",
    purpose: "PDF 转图片 提取文字",
    homepage: "https://poppler.freedesktop.org/",
    license: "GPL-2.0-or-later",
    executables: ["pdftoppm", "pdftotext", "pdfinfo", "pdfunite"],
    versionArgs: ["-v"],
    systemCandidates: popplerSystemCandidates(),
    packages: {
      "win32-x64": {
        version: POPPLER_VERSION,
        kind: "zip",
        asset: POPPLER_ASSET,
        bytes: 43709956,
        installedBytes: 126544679,
        sha256:
          "7a6f256a0ddf7536182246a5733331bf4677cbcc34f4663774947ad34556c8d0",
        url: `https://github.com/oschwartz10612/poppler-windows/releases/download/v${POPPLER_VERSION}-0/${POPPLER_ASSET}`,
        bin: "Library/bin/pdfinfo.exe",
      },
    },
  },
  {
    id: "libreoffice",
    title: "LibreOffice",
    purpose: "文档转 PDF 格式互转 公式重算",
    homepage: "https://www.libreoffice.org/",
    license: "MPL-2.0",
    executables: ["soffice"],
    versionArgs: ["--version"],
    systemCandidates: defaultSofficeCandidates(),
    packages: {
      "win32-x64": {
        version: LIBREOFFICE_VERSION,
        kind: "msi",
        asset: LIBREOFFICE_ASSET,
        bytes: 376311808,
        installedBytes: 943718400,
        sha256:
          "0e6918c273eabbdbbd800ee0dacbbf130a14c13c2e4cec861b06dd59e015bf94",
        url: `https://download.documentfoundation.org/libreoffice/stable/${LIBREOFFICE_VERSION}/win/x86_64/${LIBREOFFICE_ASSET}`,
        bin: "program/soffice.com",
      },
    },
  },
];

export function listWorkOfficeToolRegistrations(): readonly WorkOfficeToolRegistration[] {
  return WORK_OFFICE_TOOL_REGISTRY;
}

/** 电脑上已安装副本的候选里第一个能运行的主程序；都没有时返回 null。 */
export function findOfficeToolRegistration(
  toolId: string,
): WorkOfficeToolRegistration | undefined {
  return WORK_OFFICE_TOOL_REGISTRY.find((item) => item.id === toolId);
}

/** 当前平台；不在登记的六个平台内时返回 null（所有工具都没有提供下载）。 */
export function currentOfficePlatform(): WorkOfficePlatform | null {
  const parsed = workOfficePlatformSchema.safeParse(
    `${process.platform}-${process.arch}`,
  );
  return parsed.success ? parsed.data : null;
}

/**
 * 目录内可执行文件名：Windows 加 `.exe`；soffice 在 Windows 用控制台包装程序
 * `soffice.com`（能回显输出并等待结束，`soffice.exe` 是不带控制台的启动程序）。
 */
export function officeExecutableName(name: string): string {
  if (process.platform !== "win32") return name;
  return name === "soffice" ? "soffice.com" : `${name}.exe`;
}

const INSTALL_MARKER = ".kenfutwork-install.json";
const PREFERENCES_FILE = "preferences.json";

/** 托管副本的安装标记：安装器写入，版本与校验和用于幂等判断，`bin` 是主程序相对路径。 */
export interface OfficeToolInstallMarker {
  toolId: WorkOfficeToolId;
  version: string;
  sha256: string;
  bin: string;
  diskBytes: number;
  installedAt: string;
}

/** 读 JSON 文件；文件损坏时给出带路径和处理办法的错误。 */
async function readJsonFile(path: string, failure: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    throw new Error(`${failure}：${path}。删除后重新安装或重新选择即可。`);
  }
}

/** 托管副本目录（安装器与读取方共用）。 */
export function officeToolDir(toolsDir: string, toolId: string): string {
  return join(toolsDir, toolId);
}

/** 托管副本的根目录：实例数据目录下的 `work/office-tools`（Work 宿主与 office-kit 共用这一处口径）。 */
export function workOfficeToolsDir(dataRoot: string): string {
  return join(dataRoot, "work", "office-tools");
}

/** 偏好文件路径（工具目录下的一个文件，不与任何工具目录重名）。 */
export function officePreferencesPath(toolsDir: string): string {
  return join(toolsDir, PREFERENCES_FILE);
}

export async function readOfficeToolMarker(
  toolsDir: string,
  toolId: string,
): Promise<OfficeToolInstallMarker | null> {
  const markerPath = join(officeToolDir(toolsDir, toolId), INSTALL_MARKER);
  if (!existsSync(markerPath)) return null;
  const marker = (await readJsonFile(markerPath, "内置副本的安装记录损坏")) as {
    toolId?: unknown;
    version?: unknown;
    sha256?: unknown;
    bin?: unknown;
    diskBytes?: unknown;
    installedAt?: unknown;
  };
  if (
    typeof marker.toolId !== "string" ||
    typeof marker.version !== "string" ||
    typeof marker.sha256 !== "string" ||
    typeof marker.bin !== "string" ||
    typeof marker.diskBytes !== "number" ||
    typeof marker.installedAt !== "string"
  ) {
    throw new Error(
      `内置副本的安装记录损坏：${markerPath}。删除该工具后重新安装即可。`,
    );
  }
  return {
    toolId: marker.toolId as WorkOfficeToolId,
    version: marker.version,
    sha256: marker.sha256,
    bin: marker.bin,
    diskBytes: marker.diskBytes,
    installedAt: marker.installedAt,
  };
}

export async function writeOfficeToolMarker(
  toolDir: string,
  marker: OfficeToolInstallMarker,
): Promise<void> {
  await writeFile(join(toolDir, INSTALL_MARKER), JSON.stringify(marker));
}

/** 目录内全部文件的大小之和（界面显示占用）。 */
export function measureDirBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += measureDirBytes(path);
    else if (entry.isFile()) {
      const stat = statSync(path, { throwIfNoEntry: false });
      if (stat) total += stat.size;
    }
  }
  return total;
}

function defaultOfficePreferences(): WorkOfficePreferences {
  return {
    setupDone: false,
    officeEngine: null,
    preferBundled: {
      qpdf: true,
      pandoc: true,
      poppler: true,
      libreoffice: true,
    },
  };
}

/** 读取偏好；文件不存在时返回默认值（首次使用）。 */
export async function readOfficePreferences(
  toolsDir: string,
): Promise<WorkOfficePreferences> {
  const path = officePreferencesPath(toolsDir);
  if (!existsSync(path)) return defaultOfficePreferences();
  const parsed = workOfficePreferencesSchema.safeParse(
    await readJsonFile(path, "办公工具偏好文件无法读取"),
  );
  if (!parsed.success)
    throw new Error(
      `办公工具偏好文件无法读取：${path}。删除该文件后重新选择即可。`,
    );
  return parsed.data;
}

/** 更新偏好并原子写回（先写临时文件再改名，不留半截）。 */
export async function updateOfficePreferences(
  toolsDir: string,
  patch: WorkOfficePreferencesUpdate,
): Promise<WorkOfficePreferences> {
  const current = await readOfficePreferences(toolsDir);
  const next = workOfficePreferencesSchema.parse({
    setupDone: patch.setupDone ?? current.setupDone,
    officeEngine:
      patch.officeEngine === undefined
        ? current.officeEngine
        : patch.officeEngine,
    preferBundled: {
      ...current.preferBundled,
      ...(patch.preferBundled ?? {}),
    },
  });
  await mkdir(toolsDir, { recursive: true });
  const path = officePreferencesPath(toolsDir);
  const temp = `${path}.tmp-${process.pid}`;
  await writeFile(temp, JSON.stringify(next, null, 2));
  await rename(temp, path);
  return next;
}

/**
 * 探测结果缓存时长：只用于界面展示，安装轮询期间不重复拉起外部程序。
 * 一次性局部常量，与 agent 治理数值无关。
 */
const SYSTEM_DETECT_TTL_MS = 30_000;
/** 单次版本探测的等待上限：超过视为这份副本不可用。一次性局部常量。 */
const SYSTEM_PROBE_TIMEOUT_MS = 10_000;

const systemDetectCache = new Map<
  string,
  { at: number; candidate: string | null }
>();

function probeCandidate(
  candidate: string,
  args: readonly string[],
): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      candidate,
      [...args],
      { timeout: SYSTEM_PROBE_TIMEOUT_MS, windowsHide: true },
      (error) => resolve(!error),
    );
  });
}

/** 电脑上已安装副本里第一个能运行的主程序（命令名或绝对路径）；都没有时返回 null。 */
export async function findSystemOfficeTool(
  registration: WorkOfficeToolRegistration,
): Promise<string | null> {
  // 缓存按「工具 + 候选清单」区分：候选变了就是另一份探测。
  const key = `${registration.id}\n${registration.systemCandidates.join("\n")}`;
  const cached = systemDetectCache.get(key);
  if (cached && Date.now() - cached.at < SYSTEM_DETECT_TTL_MS)
    return cached.candidate;
  let found: string | null = null;
  for (const candidate of registration.systemCandidates) {
    // 绝对路径先确认文件存在，避免对不存在的路径拉起进程。
    if (/[\\/]/u.test(candidate) && !existsSync(candidate)) continue;
    if (await probeCandidate(candidate, registration.versionArgs)) {
      found = candidate;
      break;
    }
  }
  systemDetectCache.set(key, { at: Date.now(), candidate: found });
  return found;
}

function commandsFromDir(
  registration: WorkOfficeToolRegistration,
  dir: string,
): Record<string, string> {
  return Object.fromEntries(
    registration.executables.map((name) => [
      name,
      join(dir, officeExecutableName(name)),
    ]),
  );
}

/** Agent 实际使用的命令表：可执行文件名 → 命令（绝对路径或 PATH 上的命令名）。 */
export interface OfficeToolCommands {
  source: "bundled" | "system";
  commands: Record<string, string>;
}

/**
 * 决定 Agent 用哪一份：偏好为内置且托管副本完整时用托管副本；否则找电脑上
 * 已安装的那一份；都没有时返回 null，调用方如实提示没有这个工具。
 */
export async function resolveOfficeTool(input: {
  toolsDir: string;
  toolId: WorkOfficeToolId;
  preferBundled: boolean;
}): Promise<OfficeToolCommands | null> {
  const registration = findOfficeToolRegistration(input.toolId);
  if (!registration) throw new Error(`未登记的办公工具：${input.toolId}`);
  if (input.preferBundled) {
    const marker = await readOfficeToolMarker(input.toolsDir, input.toolId);
    const bin = marker
      ? join(officeToolDir(input.toolsDir, input.toolId), marker.bin)
      : null;
    if (marker && bin && existsSync(bin))
      return {
        source: "bundled",
        commands: commandsFromDir(registration, dirname(bin)),
      };
  }
  const candidate = await findSystemOfficeTool(registration);
  if (!candidate) return null;
  return {
    source: "system",
    commands: /[\\/]/u.test(candidate)
      ? commandsFromDir(registration, dirname(candidate))
      : Object.fromEntries(
          registration.executables.map((name) => [name, name]),
        ),
  };
}

/** 清单：注册表事实 + 本机安装事实 + 偏好，供界面一次取全。 */
export async function listOfficeTools(input: {
  toolsDir: string;
}): Promise<WorkOfficeTool[]> {
  const platform = currentOfficePlatform();
  const preferences = await readOfficePreferences(input.toolsDir);
  return Promise.all(
    WORK_OFFICE_TOOL_REGISTRY.map(async (registration) => {
      const marker = await readOfficeToolMarker(
        input.toolsDir,
        registration.id,
      );
      const installed =
        marker !== null &&
        existsSync(
          join(officeToolDir(input.toolsDir, registration.id), marker.bin),
        );
      const tool: WorkOfficeTool = {
        id: registration.id,
        title: registration.title,
        purpose: registration.purpose,
        homepage: registration.homepage,
        license: registration.license,
        pinned: (platform && registration.packages[platform]) || null,
        installed,
        installedVersion: installed && marker ? marker.version : null,
        diskBytes: installed && marker ? marker.diskBytes : 0,
        preferBundled: preferences.preferBundled[registration.id],
        systemAvailable: (await findSystemOfficeTool(registration)) !== null,
      };
      return tool;
    }),
  );
}
