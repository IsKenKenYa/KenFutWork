import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  DatabaseDriverInstallRequest,
  DatabaseDriverItem,
  DatabaseDriverStatusResponse,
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
}

async function detectJavaRuntime(): Promise<DetectedJavaRuntime | null> {
  const ext = process.platform === "win32" ? ".exe" : "";
  const candidates: string[] = [];
  if (process.env.JAVA_HOME) {
    candidates.push(join(process.env.JAVA_HOME, "bin", `java${ext}`));
  }
  const bundled = join(
    process.cwd(),
    "..",
    "..",
    "runtime",
    "jdk",
    "bin",
    `java${ext}`,
  );
  candidates.push(bundled);
  candidates.push(`java${ext}`);

  let jreFallback: DetectedJavaRuntime | null = null;
  for (const candidate of candidates) {
    try {
      const isExplicitPath =
        candidate.includes("/") || candidate.includes("\\");
      if (isExplicitPath && !existsSync(candidate)) continue;
      await execFileAsync(candidate, ["-version"], {
        timeout: 5_000,
        windowsHide: true,
      });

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
        return { javaBin: candidate, javacBin, hasCompiler: true };
      }
      if (!jreFallback) {
        jreFallback = {
          javaBin: candidate,
          javacBin: null,
          hasCompiler: false,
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

export interface DatabaseDriverManager {
  readonly driversDir: string;
  getStatus(): Promise<DatabaseDriverStatusResponse>;
  install(
    request: DatabaseDriverInstallRequest,
  ): Promise<DatabaseDriverStatusResponse>;
  resolveDamengModule(): Promise<string | null>;
  resolveJavaBinary(): Promise<string | null>;
}

export function createDatabaseDriverManager(
  dataDir: string,
): DatabaseDriverManager {
  const driversDir = join(dataDir, "drivers");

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

    const kbPath =
      manifest.kingbaseLocalPath && existsSync(manifest.kingbaseLocalPath)
        ? manifest.kingbaseLocalPath
        : null;
    const kbVersion = kbPath ? await readPackageVersion(kbPath) : null;

    const javaRuntime = await detectJavaRuntime();
    const javaBin = javaRuntime?.javaBin ?? null;
    const jdbcBridgeDir = join(driversDir, "jdbc-bridge");
    const hasPrebuiltBridge = existsSync(
      join(jdbcBridgeDir, "JdbcBridgeRunner.class"),
    );
    const jdbcReady = Boolean(
      javaRuntime && (javaRuntime.hasCompiler || hasPrebuiltBridge),
    );
    const jdbcDir = join(driversDir, "jdbc");
    const hasJdbcJars =
      Boolean(
        manifest.jdbcJarPaths &&
          Object.values(manifest.jdbcJarPaths).some((p) => existsSync(p)),
      ) || existsSync(jdbcDir);

    const drivers: DatabaseDriverItem[] = [
      {
        id: "dameng",
        title: "达梦 DM8 官方 Node.js 驱动（dmdb）",
        installed: Boolean(dmPath),
        version: dmVersion,
        path: dmPath,
        guidance: dmPath
          ? "已就绪，可直接连接达梦 DM8 数据库。"
          : "因达梦 dmdb 驱动未声明开源 SPDX 许可，不随主程序打包；点击「一键安装」将从 npm 拉取官方 dmdb（约 850 KB 纯 JS）到本机数据目录，或指定本地已下载驱动目录。",
      },
      {
        id: "kingbase-external",
        title: "人大金仓国密专有驱动（可选）",
        installed: Boolean(kbPath),
        version: kbVersion,
        path: kbPath,
        guidance: kbPath
          ? "已登记本地金仓驱动目录。"
          : "人大金仓默认已通过内置 PG 协议驱动支持标准认证（md5/scram-sha-256）；仅当目标库强制开启国密 scram-sm3/sm4 时需配置金仓官方驱动或使用 JDBC 桥。",
      },
      {
        id: "jdbc-bridge",
        title: "可选 JDBC 桥接引擎（依赖本机或随包 JDK）",
        installed: jdbcReady,
        version: !javaRuntime
          ? null
          : javaRuntime.hasCompiler
            ? "JDK Ready"
            : hasPrebuiltBridge
              ? "JRE + 预编译桥"
              : "仅 JRE（缺 javac）",
        path: javaBin,
        javaAvailable: Boolean(javaBin),
        guidance: jdbcReady
          ? hasJdbcJars
            ? "JDBC 桥运行时已就绪，可在连接高级设置中选择「JDBC 桥」并填写 DmJdbcDriver18.jar / kingbase8.jar / ojdbc11.jar 路径。"
            : "JDBC 桥运行时已就绪，可在连接高级设置里指定官方 JDBC JAR 路径即可使用 JDBC 桥。"
          : javaRuntime
            ? `检测到 Java 运行时但仅为 JRE（缺少 javac 与 jdk.compiler 模块），无法编译/直跑 JDBC 桥源码。请安装完整 JDK 11+（推荐 JDK 17/21，含 javac）并配置 JAVA_HOME 或加入 PATH，或将预编译的 JdbcBridgeRunner.class 放入 ${jdbcBridgeDir}。PG、MySQL、Oracle Thin、人大金仓（标准认证）、达梦 dmdb 与 Redis 均不依赖 JDBC。`
            : "未检测到本机或随包 Java 运行时（JDK 11+），安装含 javac 的完整 JDK 后即可使用可选 JDBC 桥。PG、MySQL、Oracle Thin、人大金仓（标准认证）、达梦 dmdb 与 Redis 均不依赖 JDBC。",
      },
    ];

    return { driversDir, drivers };
  };

  return {
    driversDir,
    getStatus,
    resolveDamengModule,
    resolveJavaBinary: async () => (await detectJavaRuntime())?.javaBin ?? null,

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
        if (request.id === "jdbc-bridge") {
          // 未填本地 JAR 路径时重新探测 JDK / 预编译桥状态
          return getStatus();
        }

        if (request.id === "dameng") {
          manifest.damengLocalPath = abs;
        } else if (request.id === "kingbase-external") {
          manifest.kingbaseLocalPath = abs;
        } else if (request.id === "jdbc-bridge") {
          manifest.jdbcJarPaths = {
            ...(manifest.jdbcJarPaths ?? {}),
            default: abs,
          };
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
