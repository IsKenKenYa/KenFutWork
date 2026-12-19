import { execFile, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { promisify } from "node:util";
import type {
  DatabaseBuiltinDriver,
  DatabaseDriverInstallRequest,
  DatabaseDriverItem,
  DatabaseDriverOpenDirRequest,
  DatabaseDriverOpenDirResponse,
  DatabaseDriverPickJarResponse,
  DatabaseDriverStatusResponse,
  DatabaseDriverUninstallRequest,
  DatabaseJdbcJarItem,
} from "@kenfutwork/shared";
import { DatabaseServiceError } from "./types.js";

const execFileAsync = promisify(execFile);

/**
 * 运行时按需外部驱动管理器（DEC-27 / DB-3）：
 * - 达梦 `dmdb`（npm 无明确 SPDX 许可）、金仓国密专有驱动与 JDBC JAR 均落位在实例数据目录
 *   `<dataDir>/drivers/` 下，不进入主仓源码与官方安装包分发；
 * - 支持一键拉取官方 `dmdb`、登记本地已下载驱动路径、以及探测本机/随包 JDK 可用性。
 */

interface DriverManifest {
  damengLocalPath?: string;
  kingbaseLocalPath?: string;
  jdbcJarPaths?: Record<string, string>;
}

const MANIFEST_FILE = "manifest.json";

async function readManifest(driversDir: string): Promise<DriverManifest> {
  const file = join(driversDir, MANIFEST_FILE);
  if (!existsSync(file)) return {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as DriverManifest;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeManifest(
  driversDir: string,
  manifest: DriverManifest,
): Promise<void> {
  await mkdir(driversDir, { recursive: true });
  await writeFile(
    join(driversDir, MANIFEST_FILE),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
}

export interface DetectedJavaRuntime {
  javaBin: string;
  javacBin: string | null;
  hasCompiler: boolean;
  version: string | null;
}

function parseJavaVersion(output: string): string | null {
  const m =
    output.match(/version\s+"([^"]+)"/u) ??
    output.match(/javac\s+([\d._+-]+)/u);
  return m?.[1]?.trim() || null;
}

const BUILTIN_DRIVER_SPECS: ReadonlyArray<
  Omit<DatabaseBuiltinDriver, "version">
> = [
  {
    id: "pg",
    name: "PostgreSQL / 人大金仓",
    packageName: "pg",
    engines: "PostgreSQL、人大金仓（标准认证）",
  },
  {
    id: "mysql2",
    name: "MySQL",
    packageName: "mysql2",
    engines: "MySQL、MariaDB",
  },
  {
    id: "oracledb",
    name: "Oracle Thin",
    packageName: "oracledb",
    engines: "Oracle 12c+",
  },
  {
    id: "ioredis",
    name: "Redis",
    packageName: "ioredis",
    engines: "Redis",
  },
];

let cachedBuiltins: DatabaseBuiltinDriver[] | null = null;

async function readBuiltinDrivers(): Promise<DatabaseBuiltinDriver[]> {
  if (cachedBuiltins) return cachedBuiltins;
  const req = createRequire(import.meta.url);
  const items: DatabaseBuiltinDriver[] = [];
  for (const spec of BUILTIN_DRIVER_SPECS) {
    let version: string | null = null;
    try {
      const pkgPath = req.resolve(`${spec.packageName}/package.json`);
      const parsed = JSON.parse(await readFile(pkgPath, "utf8")) as {
        version?: unknown;
      };
      if (typeof parsed.version === "string") version = parsed.version;
    } catch {
      // SEA 或精简环境无法定位 package.json 时版本留空
    }
    items.push({ ...spec, version });
  }
  cachedBuiltins = items;
  return items;
}

async function detectJavaRuntime(
  preferredJavaHome?: string,
): Promise<DetectedJavaRuntime | null> {
  const ext = process.platform === "win32" ? ".exe" : "";
  const macSub = process.platform === "darwin" ? ["Contents", "Home"] : [];
  const rawCandidates: string[] = [];
  if (preferredJavaHome?.trim()) {
    rawCandidates.push(join(preferredJavaHome.trim(), "bin", `java${ext}`));
  }
  if (process.env.JAVA_HOME?.trim()) {
    rawCandidates.push(join(process.env.JAVA_HOME.trim(), "bin", `java${ext}`));
  }
  rawCandidates.push(
    join(
      dirname(process.execPath),
      "runtime",
      "jdk",
      ...macSub,
      "bin",
      `java${ext}`,
    ),
    join(
      process.cwd(),
      "..",
      "..",
      "runtime",
      "jdk",
      ...macSub,
      "bin",
      `java${ext}`,
    ),
    `java${ext}`,
  );
  const candidates = [...new Set(rawCandidates)];

  let jreFallback: DetectedJavaRuntime | null = null;
  for (const candidate of candidates) {
    try {
      const isExplicitPath =
        candidate.includes("/") || candidate.includes("\\");
      if (isExplicitPath && !existsSync(candidate)) continue;
      const verRes = await execFileAsync(candidate, ["-version"], {
        timeout: 5_000,
        windowsHide: true,
      });
      const version = parseJavaVersion(
        `${verRes.stderr ?? ""}\n${verRes.stdout ?? ""}`,
      );

      let javacBin: string | null = null;
      if (isExplicitPath) {
        const sibling = join(dirname(candidate), `javac${ext}`);
        if (existsSync(sibling)) {
          javacBin = sibling;
        }
      } else {
        try {
          await execFileAsync(`javac${ext}`, ["-version"], {
            timeout: 3_000,
            windowsHide: true,
          });
          javacBin = `javac${ext}`;
        } catch {
          javacBin = null;
        }
      }

      if (javacBin) {
        return { javaBin: candidate, javacBin, hasCompiler: true, version };
      }
      if (!jreFallback) {
        jreFallback = {
          javaBin: candidate,
          javacBin: null,
          hasCompiler: false,
          version,
        };
      }
    } catch {
      // 继续尝试下一个候选
    }
  }
  return jreFallback;
}

async function readPackageVersion(pkgDir: string): Promise<string | null> {
  const pkgJson = join(pkgDir, "package.json");
  if (!existsSync(pkgJson)) return null;
  try {
    const parsed = JSON.parse(await readFile(pkgJson, "utf8")) as {
      version?: unknown;
    };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

function normalizeForContainment(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = relative(
    normalizeForContainment(parentDir),
    normalizeForContainment(targetPath),
  );
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export interface DatabaseDriverManager {
  readonly driversDir: string;
  getStatus(): Promise<DatabaseDriverStatusResponse>;
  install(
    request: DatabaseDriverInstallRequest,
  ): Promise<DatabaseDriverStatusResponse>;
  uninstall(
    id: DatabaseDriverUninstallRequest["id"],
  ): Promise<DatabaseDriverStatusResponse>;
  removeJdbcJar(jarPath: string): Promise<DatabaseDriverStatusResponse>;
  resolveDirectory(id: DatabaseDriverOpenDirRequest["id"]): Promise<string>;
  openDirectory(
    id: DatabaseDriverOpenDirRequest["id"],
  ): Promise<DatabaseDriverOpenDirResponse>;
  pickJarFile(): Promise<DatabaseDriverPickJarResponse>;
  resolveDamengModule(): Promise<string | null>;
  resolveJavaBinary(): Promise<string | null>;
}

export interface CreateDatabaseDriverManagerOptions {
  /** 随包或显式解析出的 JDK 根目录（来自 `desktop/runtimes.ts` 的 `env.javaHome`）。 */
  javaHome?: string;
}

export function createDatabaseDriverManager(
  dataDir: string,
  options?: CreateDatabaseDriverManagerOptions,
): DatabaseDriverManager {
  const driversDir = join(dataDir, "drivers");
  const detectJava = () => detectJavaRuntime(options?.javaHome);

  const resolveDamengModule = async (): Promise<string | null> => {
    const manifest = await readManifest(driversDir);
    const candidates = [
      manifest.damengLocalPath,
      join(driversDir, "dameng", "node_modules", "dmdb"),
    ].filter((item): item is string => Boolean(item?.trim()));

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        try {
          const req = createRequire(join(candidate, "package.json"));
          return req.resolve(candidate);
        } catch {
          if (existsSync(join(candidate, "index.js"))) {
            return join(candidate, "index.js");
          }
          if (existsSync(candidate) && candidate.endsWith(".js")) {
            return candidate;
          }
        }
      }
    }
    return null;
  };

  const getStatus = async (): Promise<DatabaseDriverStatusResponse> => {
    const manifest = await readManifest(driversDir);
    const dmPath = await resolveDamengModule();
    const dmPkgDir = dmPath
      ? dmPath.endsWith(".js")
        ? resolve(dmPath, "..")
        : dmPath
      : null;
    const dmVersion = dmPkgDir ? await readPackageVersion(dmPkgDir) : null;
    const damengManagedDir = join(driversDir, "dameng");
    const dmInstallSource: "managed" | "linked" | undefined = dmPath
      ? isPathInsideDir(dmPath, damengManagedDir)
        ? "managed"
        : "linked"
      : undefined;

    const kbPath =
      manifest.kingbaseLocalPath && existsSync(manifest.kingbaseLocalPath)
        ? manifest.kingbaseLocalPath
        : null;
    const kbVersion = kbPath ? await readPackageVersion(kbPath) : null;

    const javaRuntime = await detectJava();
    const javaBin = javaRuntime?.javaBin ?? null;
    const jdbcBridgeDir = join(driversDir, "jdbc-bridge");
    const hasPrebuiltBridge = existsSync(
      join(jdbcBridgeDir, "JdbcBridgeRunner.class"),
    );
    const jdbcReady = Boolean(
      javaRuntime && (javaRuntime.hasCompiler || hasPrebuiltBridge),
    );
    const jdbcDir = join(driversDir, "jdbc");
    const jdbcJars: DatabaseJdbcJarItem[] = [];
    const seenJarPaths = new Set<string>();
    if (manifest.jdbcJarPaths) {
      for (const rawPath of Object.values(manifest.jdbcJarPaths)) {
        const trimmed = rawPath?.trim();
        if (!trimmed) continue;
        const abs = resolve(trimmed);
        if (seenJarPaths.has(abs)) continue;
        seenJarPaths.add(abs);
        jdbcJars.push({
          name: basename(abs),
          path: abs,
          source: "registered",
          exists: existsSync(abs),
        });
      }
    }
    if (existsSync(jdbcDir)) {
      const entries = await readdir(jdbcDir, { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".jar")) {
          continue;
        }
        const abs = resolve(join(jdbcDir, entry.name));
        if (seenJarPaths.has(abs)) continue;
        seenJarPaths.add(abs);
        jdbcJars.push({
          name: entry.name,
          path: abs,
          source: "directory",
          exists: true,
        });
      }
    }
    const hasJdbcJars = jdbcJars.some((jar) => jar.exists);
    const builtins = await readBuiltinDrivers();

    const drivers: DatabaseDriverItem[] = [
      {
        id: "dameng",
        title: "达梦 DM8 驱动",
        installed: Boolean(dmPath),
        version: dmVersion,
        path: dmPath,
        ...(dmInstallSource ? { installSource: dmInstallSource } : {}),
        guidance: dmPath
          ? "已就绪，可直接连接达梦 DM8。"
          : "未随软件内置，可点击一键安装或选择本地离线目录。",
      },
      {
        id: "kingbase-external",
        title: "人大金仓国密驱动",
        installed: Boolean(kbPath),
        version: kbVersion,
        path: kbPath,
        ...(kbPath ? { installSource: "linked" as const } : {}),
        guidance: kbPath
          ? "已绑定本地驱动目录。"
          : "仅目标库开启国密认证时需要，普通连接已内置支持。",
      },
      {
        id: "jdbc-bridge",
        title: "JDBC 桥接",
        installed: jdbcReady,
        version: !javaRuntime
          ? null
          : javaRuntime.hasCompiler
            ? javaRuntime.version
              ? `JDK ${javaRuntime.version}`
              : "JDK"
            : hasPrebuiltBridge
              ? "预编译桥"
              : "需安装 JDK",
        path: javaBin,
        javaAvailable: Boolean(javaBin),
        guidance: jdbcReady
          ? hasJdbcJars
            ? "运行环境已就绪，可在连接设置中选择 JDBC 桥接并指定 JAR 文件。"
            : "运行环境已就绪，绑定官方 JDBC JAR 后即可使用。"
          : "仅用于国密认证或老版 Oracle 的 JAR 驱动，常规连接无需配置。",
      },
    ];

    return { driversDir, builtins, drivers, jdbcJars };
  };

  const resolveDirectory = async (
    id: DatabaseDriverOpenDirRequest["id"],
  ): Promise<string> => {
    if (id === "root") return driversDir;
    if (id === "jdbc-bridge") return join(driversDir, "jdbc-bridge");
    if (id === "dameng") {
      const dmPath = await resolveDamengModule();
      if (dmPath) {
        const st = await stat(dmPath).catch(() => null);
        return st?.isDirectory() ? dmPath : dirname(dmPath);
      }
      return join(driversDir, "dameng");
    }
    const manifest = await readManifest(driversDir);
    const kbPath = manifest.kingbaseLocalPath?.trim();
    if (kbPath && existsSync(kbPath)) {
      const st = await stat(kbPath).catch(() => null);
      return st?.isDirectory() ? kbPath : dirname(kbPath);
    }
    return join(driversDir, "kingbase");
  };

  const openDirectory = async (
    id: DatabaseDriverOpenDirRequest["id"],
  ): Promise<DatabaseDriverOpenDirResponse> => {
    const target = await resolveDirectory(id);
    await mkdir(target, { recursive: true });
    const cmd =
      process.platform === "win32"
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    try {
      const child = spawn(cmd, [target], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      return { opened: true, path: target };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new DatabaseServiceError(
        "service_unavailable",
        `无法打开目录：${detail}`,
      );
    }
  };

  const pickJarFile = async (): Promise<DatabaseDriverPickJarResponse> => {
    try {
      if (process.platform === "win32") {
        // 使用 STA + 透明置顶 owner，确保系统文件选择框不压在浏览器窗口后面
        const script = [
          "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
          "Add-Type -AssemblyName System.Windows.Forms",
          "$owner = New-Object System.Windows.Forms.Form",
          "$owner.TopMost = $true; $owner.StartPosition = 'Manual'; $owner.Location = New-Object System.Drawing.Point(-32000,-32000); $owner.Size = New-Object System.Drawing.Size(1,1); $owner.ShowInTaskbar = $false",
          "$dlg = New-Object System.Windows.Forms.OpenFileDialog",
          "$dlg.Title = '选择 JDBC 驱动 JAR 文件'",
          "$dlg.Filter = 'JDBC 驱动 (*.jar)|*.jar|所有文件 (*.*)|*.*'",
          "$dlg.CheckFileExists = $true",
          "$res = $dlg.ShowDialog($owner)",
          "$owner.Dispose()",
          "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.FileName) }",
        ].join("; ");
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
          { timeout: 120_000, windowsHide: true },
        );
        const picked = stdout.trim();
        return picked
          ? { status: "picked", path: picked }
          : { status: "cancelled" };
      }
      if (process.platform === "darwin") {
        const { stdout } = await execFileAsync(
          "osascript",
          [
            "-e",
            'POSIX path of (choose file with prompt "选择 JDBC 驱动 JAR 文件" of type {"jar"})',
          ],
          { timeout: 120_000 },
        );
        const picked = stdout.trim();
        return picked
          ? { status: "picked", path: picked }
          : { status: "cancelled" };
      }
      const { stdout } = await execFileAsync(
        "zenity",
        [
          "--file-selection",
          "--title=选择 JDBC 驱动 JAR 文件",
          "--file-filter=JDBC 驱动 (*.jar) | *.jar",
        ],
        { timeout: 120_000 },
      );
      const picked = stdout.trim();
      return picked
        ? { status: "picked", path: picked }
        : { status: "cancelled" };
    } catch (error) {
      const err = error as { code?: string | number; stderr?: string };
      if (
        err.code === 1 ||
        (typeof err.stderr === "string" && err.stderr.includes("-128"))
      ) {
        return { status: "cancelled" };
      }
      if (err.code === "ENOENT") {
        return {
          status: "unavailable",
          reason: "当前系统不支持原生文件选择框。",
        };
      }
      return {
        status: "failed",
        reason: error instanceof Error ? error.message : "选择文件失败。",
      };
    }
  };

  return {
    driversDir,
    getStatus,
    async uninstall(
      id: DatabaseDriverUninstallRequest["id"],
    ): Promise<DatabaseDriverStatusResponse> {
      const manifest = await readManifest(driversDir);
      if (id === "kingbase-external") {
        // 外部绑定目录仅解除清单记录，绝不删除用户磁盘原文件
        if (manifest.kingbaseLocalPath !== undefined) {
          delete manifest.kingbaseLocalPath;
          await writeManifest(driversDir, manifest);
        }
        return getStatus();
      }
      const damengManagedDir = join(driversDir, "dameng");
      const linkedDameng = manifest.damengLocalPath?.trim();
      if (
        linkedDameng &&
        existsSync(linkedDameng) &&
        !isPathInsideDir(linkedDameng, damengManagedDir)
      ) {
        // 仅解除当前生效的外部路径绑定，不删除用户磁盘原文件
        delete manifest.damengLocalPath;
        await writeManifest(driversDir, manifest);
        return getStatus();
      }
      await rm(damengManagedDir, { recursive: true, force: true });
      if (manifest.damengLocalPath !== undefined) {
        delete manifest.damengLocalPath;
        await writeManifest(driversDir, manifest);
      }
      return getStatus();
    },
    async removeJdbcJar(
      jarPath: string,
    ): Promise<DatabaseDriverStatusResponse> {
      const manifest = await readManifest(driversDir);
      if (manifest.jdbcJarPaths) {
        const target = resolve(jarPath.trim());
        const next: Record<string, string> = {};
        for (const [key, val] of Object.entries(manifest.jdbcJarPaths)) {
          if (val !== jarPath.trim() && resolve(val) !== target) {
            next[key] = val;
          }
        }
        manifest.jdbcJarPaths = next;
        await writeManifest(driversDir, manifest);
      }
      return getStatus();
    },
    resolveDirectory,
    openDirectory,
    pickJarFile,
    resolveDamengModule,
    resolveJavaBinary: async () => (await detectJava())?.javaBin ?? null,

    async install(
      request: DatabaseDriverInstallRequest,
    ): Promise<DatabaseDriverStatusResponse> {
      const manifest = await readManifest(driversDir);

      if (request.localPath?.trim()) {
        const abs = resolve(request.localPath.trim());
        const st = await stat(abs).catch(() => null);
        if (!st) {
          throw new DatabaseServiceError(
            "invalid_input",
            `指定路径不存在：${abs}`,
          );
        }
        if (request.id === "dameng") {
          manifest.damengLocalPath = abs;
        } else if (request.id === "kingbase-external") {
          manifest.kingbaseLocalPath = abs;
        } else if (request.id === "jdbc-bridge") {
          const existing = { ...(manifest.jdbcJarPaths ?? {}) };
          const base = basename(abs);
          // 若同名不同路径则用规范路径作键，避免覆盖已绑定的其他 JDBC JAR
          const alreadySame = Object.values(existing).some(
            (p) => resolve(p) === abs,
          );
          if (!alreadySame) {
            const key =
              base in existing && resolve(existing[base] ?? "") !== abs
                ? abs
                : base;
            existing[key] = abs;
          }
          manifest.jdbcJarPaths = existing;
        }
        await writeManifest(driversDir, manifest);
        return getStatus();
      }

      if (request.id === "jdbc-bridge") {
        // 未填本地 JAR 路径时重新探测 JDK / 预编译桥状态
        return getStatus();
      }

      if (request.id === "dameng") {
        const targetDir = join(driversDir, "dameng");
        await mkdir(targetDir, { recursive: true });
        const pkgSpec = request.packageSpec?.trim() || "dmdb";
        // 只允许安全的包名规范，拒绝注入参数
        if (!/^dmdb(?:@[0-9A-Za-z._-]+)?$/u.test(pkgSpec)) {
          throw new DatabaseServiceError(
            "invalid_input",
            `非法达梦驱动包规范：${pkgSpec}（仅允许 dmdb 或 dmdb@<版本>）`,
          );
        }
        const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
        try {
          await execFileAsync(
            npmCmd,
            [
              "install",
              "--prefix",
              targetDir,
              pkgSpec,
              "--no-audit",
              "--no-fund",
              "--omit=dev",
            ],
            {
              timeout: 120_000,
              windowsHide: true,
              // Windows 上 .cmd 需要经由 cmd.exe，仅对固定 npm.cmd 启用
              shell: process.platform === "win32",
            },
          );
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new DatabaseServiceError(
            "service_unavailable",
            `自动拉取达梦驱动失败：${detail}。你也可以手动下载 dmdb 后填入本地路径。`,
          );
        }
        return getStatus();
      }

      throw new DatabaseServiceError(
        "invalid_input",
        "该驱动不支持自动联网下载，请提供本地驱动目录或 JDBC JAR 路径。",
      );
    },
  };
}
