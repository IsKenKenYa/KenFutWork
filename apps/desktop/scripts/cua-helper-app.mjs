import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DEFAULT_ICON_PATH = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "icons",
  "icon.icns",
);
const IGNORED_CUA_CRATES = new Set([
  "platform-linux",
  "platform-windows",
  "cua-driver-uia",
  "cua-driver-testkit",
]);
const IGNORED_CUA_SUBDIRS = new Set([
  "target",
  "tests",
  "examples",
  "fixtures",
]);
const IGNORED_CUA_FILES = new Set([
  "LICENSE",
  "LICENSE.md",
  "THIRD_PARTY_NOTICES.md",
  ".DS_Store",
]);

function isExecutableFile(filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function hashRelativeFile(hash, rootDir, filePath) {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return;
  hash.update(relative(rootDir, filePath));
  hash.update("\0");
  hash.update(readFileSync(filePath));
  hash.update("\0");
}

function hashDirectoryFiles(hash, rootDir, dirPath, filterEntry) {
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return;
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (filterEntry && !filterEntry(entry)) continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      hashDirectoryFiles(hash, rootDir, fullPath, filterEntry);
    } else if (entry.isFile()) {
      hashRelativeFile(hash, rootDir, fullPath);
    }
  }
}

export function parseSingleAppleDevelopmentIdentity(output) {
  const matches = [];
  for (const line of String(output ?? "").split(/\r?\n/u)) {
    const match = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"Apple Development:/u.exec(
      line,
    );
    if (match?.[1]) {
      matches.push(match[1].toUpperCase());
    }
  }
  const unique = [...new Set(matches)];
  return unique.length === 1 ? unique[0] : "-";
}

/** 开发态仅当本机存在唯一有效 Apple Development 证书时自动选用，否则回退 ad-hoc 签名。 */
export function resolveDevCuaSignIdentity(security = "/usr/bin/security") {
  if (process.platform !== "darwin") return "-";
  const result = spawnSync(
    security,
    ["find-identity", "-v", "-p", "codesigning"],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
  );
  if (result.error || result.status !== 0) {
    const detail =
      result.stderr?.trim() ||
      result.error?.message ||
      `exit=${String(result.status)}`;
    throw new Error(`查询 macOS 代码签名身份失败：${detail}`);
  }
  return parseSingleAppleDevelopmentIdentity(result.stdout);
}

/** 计算 macOS 开发态 cua-driver 编译与 Helper `.app` 封装的确定性输入哈希，避免无关提交重复编译重签。 */
export function computeCuaDriverInputHash(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT);
  const cuaRoot = join(repoRoot, "apps", "cua-driver");
  const signIdentity = options.signIdentity ?? "-";
  const iconPath = resolve(
    options.iconPath ??
      join(repoRoot, "apps", "desktop", "src-tauri", "icons", "icon.icns"),
  );
  const hash = createHash("sha256");
  hash.update(`signIdentity:${signIdentity}\0`);

  for (const rootFile of ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml"]) {
    hashRelativeFile(hash, repoRoot, join(cuaRoot, rootFile));
  }
  hashDirectoryFiles(hash, repoRoot, join(cuaRoot, "include"), (entry) => {
    if (entry.isDirectory()) return !IGNORED_CUA_SUBDIRS.has(entry.name);
    return !IGNORED_CUA_FILES.has(entry.name) && !entry.name.endsWith(".md");
  });
  // mcp_skills.rs 与 cua-cursor-motion 通过 include_str! 把以下说明文档编入二进制。
  hashDirectoryFiles(
    hash,
    repoRoot,
    join(cuaRoot, "Skills", "cua-driver"),
    (entry) => !IGNORED_CUA_FILES.has(entry.name),
  );
  hashRelativeFile(
    hash,
    repoRoot,
    join(cuaRoot, "crates", "cua-cursor-motion", "README.md"),
  );

  const cratesDir = join(cuaRoot, "crates");
  if (existsSync(cratesDir) && statSync(cratesDir).isDirectory()) {
    const crates = readdirSync(cratesDir, { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && !IGNORED_CUA_CRATES.has(entry.name),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const crateEntry of crates) {
      hashDirectoryFiles(
        hash,
        repoRoot,
        join(cratesDir, crateEntry.name),
        (entry) => {
          if (entry.isDirectory()) return !IGNORED_CUA_SUBDIRS.has(entry.name);
          return (
            !IGNORED_CUA_FILES.has(entry.name) &&
            !entry.name.endsWith(".md") &&
            !entry.name.endsWith(".py")
          );
        },
      );
    }
  }

  hashRelativeFile(
    hash,
    repoRoot,
    join(repoRoot, "apps", "desktop", "scripts", "cua-helper-app.mjs"),
  );
  hashRelativeFile(hash, repoRoot, iconPath);
  return hash.digest("hex");
}

export function resolveCuaHelperBundleDescriptor(options = {}) {
  const dev = options.dev === true;
  if (dev) {
    return {
      bundleName: "KenFutWork Computer Use Dev.app",
      displayName: "KenFutWork Computer Use Dev",
      bundleId: "com.kenfutwork.cua-helper.dev",
      executableName: "cua-driver",
    };
  }
  return {
    bundleName: "KenFutWork Computer Use.app",
    displayName: "KenFutWork Computer Use",
    bundleId: "com.kenfutwork.cua-helper",
    executableName: "cua-driver",
  };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderCuaHelperInfoPlist(descriptor) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>CFBundleDevelopmentRegion</key>",
    "  <string>en</string>",
    "  <key>CFBundleExecutable</key>",
    `  <string>${escapeXml(descriptor.executableName)}</string>`,
    "  <key>CFBundleIdentifier</key>",
    `  <string>${escapeXml(descriptor.bundleId)}</string>`,
    "  <key>CFBundleInfoDictionaryVersion</key>",
    "  <string>6.0</string>",
    "  <key>CFBundleName</key>",
    `  <string>${escapeXml(descriptor.displayName)}</string>`,
    "  <key>CFBundleDisplayName</key>",
    `  <string>${escapeXml(descriptor.displayName)}</string>`,
    "  <key>CFBundlePackageType</key>",
    "  <string>APPL</string>",
    "  <key>CFBundleShortVersionString</key>",
    "  <string>1.0.0</string>",
    "  <key>CFBundleVersion</key>",
    "  <string>1</string>",
    "  <key>CFBundleIconFile</key>",
    "  <string>icon</string>",
    "  <key>LSMinimumSystemVersion</key>",
    "  <string>12.0</string>",
    "  <key>LSUIElement</key>",
    "  <true/>",
    "  <key>NSPrincipalClass</key>",
    "  <string>NSApplication</string>",
    "  <key>NSSupportsAutomaticTermination</key>",
    "  <false/>",
    "  <key>NSSupportsSuddenTermination</key>",
    "  <false/>",
    "  <key>NSHighResolutionCapable</key>",
    "  <true/>",
    "  <key>NSAccessibilityUsageDescription</key>",
    "  <string>KenFutWork 需要辅助功能权限以完成用户授权的桌面点击与输入操作。</string>",
    "  <key>NSScreenCaptureUsageDescription</key>",
    "  <string>KenFutWork 需要屏幕录制权限以读取当前窗口画面、辅助识别控件并验证电脑操作效果。</string>",
    "  <key>NSAppleEventsUsageDescription</key>",
    "  <string>KenFutWork 需要使用系统自动化控制目标桌面应用以完成用户授权的操作任务。</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** 在暂存目录内完成组装、签名与校验，成功后再暴露 commit() 原子替换目标 `.app`。 */
function prepareStagedCuaHelperApp(options) {
  const binaryPath = resolve(options.binaryPath);
  if (!existsSync(binaryPath) || !statSync(binaryPath).isFile()) {
    throw new Error(`找不到 cua-driver 可执行文件：${binaryPath}`);
  }
  const iconPath = resolve(options.iconPath ?? DEFAULT_ICON_PATH);
  if (!existsSync(iconPath) || !statSync(iconPath).isFile()) {
    throw new Error(`找不到 Helper 应用图标文件：${iconPath}`);
  }

  const descriptor = resolveCuaHelperBundleDescriptor({ dev: options.dev });
  const outDir = resolve(options.outDir);
  const appPath = join(outDir, descriptor.bundleName);
  const stagingPath = join(outDir, `.staging-${descriptor.bundleName}`);
  const contentsDir = join(stagingPath, "Contents");
  const macOsDir = join(contentsDir, "MacOS");
  const resourcesDir = join(contentsDir, "Resources");
  const executablePath = join(
    appPath,
    "Contents",
    "MacOS",
    descriptor.executableName,
  );
  const stagedExecutablePath = join(macOsDir, descriptor.executableName);

  mkdirSync(outDir, { recursive: true });
  rmSync(stagingPath, { recursive: true, force: true });
  mkdirSync(macOsDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });

  try {
    copyFileSync(binaryPath, stagedExecutablePath);
    chmodSync(stagedExecutablePath, 0o755);
    copyFileSync(iconPath, join(resourcesDir, "icon.icns"));
    writeFileSync(
      join(contentsDir, "Info.plist"),
      renderCuaHelperInfoPlist(descriptor),
      "utf8",
    );

    if (options.sign !== false) {
      const codesign = options.codesign ?? "/usr/bin/codesign";
      const identity = options.signIdentity ?? "-";
      const signResult = spawnSync(
        codesign,
        ["--force", "--deep", "--sign", identity, stagingPath],
        { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
      );
      if (signResult.error || signResult.status !== 0) {
        throw new Error(
          `cua-helper bundle 签名失败：${signResult.stderr?.trim() || signResult.error?.message || signResult.status}`,
        );
      }
      const verify =
        options.verifyBundle ??
        ((targetPath) => verifyCuaHelperBundle(targetPath, codesign));
      if (!verify(stagingPath)) {
        throw new Error("开发态 cua-helper 签名验证失败。");
      }
    }
  } catch (error) {
    rmSync(stagingPath, { recursive: true, force: true });
    throw error;
  }

  return {
    ...descriptor,
    appPath,
    executablePath,
    cleanup() {
      rmSync(stagingPath, { recursive: true, force: true });
    },
    commit() {
      rmSync(appPath, { recursive: true, force: true });
      mkdirSync(dirname(appPath), { recursive: true });
      const moveResult = spawnSync("/bin/mv", [stagingPath, appPath], {
        encoding: "utf8",
      });
      if (moveResult.status !== 0) {
        rmSync(stagingPath, { recursive: true, force: true });
        throw new Error(
          `安装 cua-helper bundle 失败：${moveResult.stderr?.trim() || moveResult.status}`,
        );
      }
      return { ...descriptor, appPath, executablePath };
    },
  };
}

/** 将原生 cua-driver 二进制封装为独立 macOS .app，并完成签名，使 TCC 仅重启 Helper。 */
export function buildCuaHelperApp(options) {
  return prepareStagedCuaHelperApp(options).commit();
}

export function verifyCuaHelperBundle(appPath, codesign = "/usr/bin/codesign") {
  const result = spawnSync(
    codesign,
    ["--verify", "--deep", "--strict", appPath],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    },
  );
  return result.status === 0;
}

/** 仅当 CUA 驱动源码、封装脚本或签名身份变化（或现有包损坏/不可执行）时才重新编译与重签。 */
export async function ensureDevCuaHelperApp(options) {
  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT);
  const stateRoot = resolve(options.stateRoot);
  const outDir = join(stateRoot, "cua-helper", "dev");
  const stamp = join(stateRoot, "cua-helper.json");
  const iconPath = resolve(
    options.iconPath ??
      join(repoRoot, "apps", "desktop", "src-tauri", "icons", "icon.icns"),
  );
  const descriptor = resolveCuaHelperBundleDescriptor({ dev: true });
  const helperAppPath = join(outDir, descriptor.bundleName);
  const executablePath = join(
    helperAppPath,
    "Contents",
    "MacOS",
    descriptor.executableName,
  );
  const resolveSignIdentity =
    options.resolveSignIdentity ?? resolveDevCuaSignIdentity;
  const verifyBundle =
    options.verifyBundle ??
    ((targetPath) => verifyCuaHelperBundle(targetPath, options.codesign));
  const signIdentity = resolveSignIdentity();
  const hash = computeCuaDriverInputHash({ repoRoot, signIdentity, iconPath });

  let previous;
  try {
    previous = JSON.parse(readFileSync(stamp, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  if (
    previous?.hash === hash &&
    previous?.signIdentity === signIdentity &&
    previous?.app === helperAppPath &&
    previous?.executablePath === executablePath &&
    isExecutableFile(executablePath) &&
    verifyBundle(helperAppPath)
  ) {
    return {
      rebuilt: false,
      signIdentity,
      appPath: helperAppPath,
      executablePath,
    };
  }

  options.runCommand("cargo", [
    "build",
    "--manifest-path",
    join(repoRoot, "apps", "cua-driver", "Cargo.toml"),
    "-p",
    "cua-driver",
  ]);
  const binaryPath = join(
    repoRoot,
    "apps",
    "cua-driver",
    "target",
    "debug",
    "cua-driver",
  );
  let built;
  if (options.buildHelper) {
    await options.beforeReplace?.(executablePath);
    mkdirSync(stateRoot, { recursive: true });
    built = options.buildHelper({
      binaryPath,
      outDir,
      dev: true,
      iconPath,
      signIdentity,
    });
    if (!verifyBundle(built.appPath)) {
      throw new Error("开发态 cua-helper 签名验证失败。");
    }
  } else {
    // 先在 staging 完成签名和严格验证，再终止旧进程并替换正式目录，防止签名失败或停进程失败破坏旧包或残留暂存目录。
    const staged = prepareStagedCuaHelperApp({
      binaryPath,
      outDir,
      dev: true,
      iconPath,
      signIdentity,
      codesign: options.codesign,
      verifyBundle,
    });
    try {
      await options.beforeReplace?.(executablePath);
      mkdirSync(stateRoot, { recursive: true });
      built = staged.commit();
    } catch (error) {
      staged.cleanup();
      throw error;
    }
  }
  writeFileSync(
    stamp,
    JSON.stringify({
      hash,
      signIdentity,
      app: built.appPath,
      executablePath: built.executablePath,
    }),
  );
  return {
    rebuilt: true,
    signIdentity,
    appPath: built.appPath,
    executablePath: built.executablePath,
  };
}
