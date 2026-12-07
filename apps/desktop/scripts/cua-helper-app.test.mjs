import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildCuaHelperApp,
  resolveCuaHelperBundleDescriptor,
} from "./cua-helper-app.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DEBUG_BINARY = join(
  REPO_ROOT,
  "apps",
  "cua-driver",
  "target",
  "debug",
  "cua-driver",
);

test("开发态与发布态 descriptor 清晰区分包名、显示名与 bundleId", () => {
  assert.deepEqual(resolveCuaHelperBundleDescriptor({ dev: true }), {
    bundleName: "KenFutWork Computer Use Dev.app",
    displayName: "KenFutWork Computer Use Dev",
    bundleId: "com.kenfutwork.cua-helper.dev",
    executableName: "cua-driver",
  });
  assert.deepEqual(resolveCuaHelperBundleDescriptor({ dev: false }), {
    bundleName: "KenFutWork Computer Use.app",
    displayName: "KenFutWork Computer Use",
    bundleId: "com.kenfutwork.cua-helper",
    executableName: "cua-driver",
  });
});

test("buildCuaHelperApp 生成带图标、LSUIElement 与有效签名的独立 .app", {
  skip: process.platform !== "darwin" || !existsSync(DEBUG_BINARY),
}, () => {
  const workDir = mkdtempSync(join(tmpdir(), "kfw-helper-app-"));
  try {
    const built = buildCuaHelperApp({
      binaryPath: DEBUG_BINARY,
      outDir: workDir,
      dev: true,
    });
    assert.equal(
      built.appPath,
      join(workDir, "KenFutWork Computer Use Dev.app"),
    );
    assert.equal(
      built.executablePath,
      join(
        workDir,
        "KenFutWork Computer Use Dev.app",
        "Contents",
        "MacOS",
        "cua-driver",
      ),
    );
    assert.ok(existsSync(built.executablePath));
    assert.ok(
      existsSync(join(built.appPath, "Contents", "Resources", "icon.icns")),
    );

    const plist = readFileSync(
      join(built.appPath, "Contents", "Info.plist"),
      "utf8",
    );
    assert.match(plist, /<string>com\.kenfutwork\.cua-helper\.dev<\/string>/u);
    assert.match(
      plist,
      /<key>CFBundleIconFile<\/key>\s*<string>icon<\/string>/u,
    );
    assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/u);

    const verify = spawnSync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", built.appPath],
      { encoding: "utf8" },
    );
    assert.equal(verify.status, 0, `codesign verify 失败：${verify.stderr}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
