import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DEFAULT_ICON_PATH = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "icons",
  "icon.icns",
);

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

/** 将原生 cua-driver 二进制封装为独立 macOS .app，并完成签名，使 TCC 仅重启 Helper。 */
export function buildCuaHelperApp(options) {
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

  copyFileSync(binaryPath, stagedExecutablePath);
  chmodSync(stagedExecutablePath, 0o755);
  copyFileSync(iconPath, join(resourcesDir, "icon.icns"));
  writeFileSync(
    join(contentsDir, "Info.plist"),
    renderCuaHelperInfoPlist(descriptor),
    "utf8",
  );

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

  if (options.sign !== false) {
    const codesign = options.codesign ?? "/usr/bin/codesign";
    const identity = options.signIdentity ?? "-";
    const signResult = spawnSync(
      codesign,
      ["--force", "--deep", "--sign", identity, appPath],
      { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
    );
    if (signResult.error || signResult.status !== 0) {
      throw new Error(
        `cua-helper bundle 签名失败：${signResult.stderr?.trim() || signResult.error?.message || signResult.status}`,
      );
    }
  }

  return {
    ...descriptor,
    appPath,
    executablePath,
  };
}
