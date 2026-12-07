import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildCuaHelperApp,
  computeCuaDriverInputHash,
  ensureDevCuaHelperApp,
  parseSingleAppleDevelopmentIdentity,
  resolveCuaHelperBundleDescriptor,
  resolveDevCuaSignIdentity,
  verifyCuaHelperBundle,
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
    assert.equal(verifyCuaHelperBundle(built.appPath), true);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("parseSingleAppleDevelopmentIdentity 仅在存在唯一有效证书时返回指纹，其余回退 ad-hoc", () => {
  const singleOutput = [
    '  1) 1111222233334444555566667777888899990000 "Developer ID Application: Example Corp (TEAM01)"',
    '  2) aabbccddeeff00112233445566778899aabbccdd "Apple Development: Example User (TEAM01)"',
    "     2 valid identities found",
  ].join("\n");
  assert.equal(
    parseSingleAppleDevelopmentIdentity(singleOutput),
    "AABBCCDDEEFF00112233445566778899AABBCCDD",
  );

  const duplicateSame = `${singleOutput}\n  3) AABBCCDDEEFF00112233445566778899AABBCCDD "Apple Development: Example User (TEAM01)"`;
  assert.equal(
    parseSingleAppleDevelopmentIdentity(duplicateSame),
    "AABBCCDDEEFF00112233445566778899AABBCCDD",
  );

  const twoDistinct = [
    '  1) aabbccddeeff00112233445566778899aabbccdd "Apple Development: User A (TEAM01)"',
    '  2) 00112233445566778899aabbccddeeff00112233 "Apple Development: User B (TEAM02)"',
  ].join("\n");
  assert.equal(parseSingleAppleDevelopmentIdentity(twoDistinct), "-");
  assert.equal(
    parseSingleAppleDevelopmentIdentity("0 valid identities found"),
    "-",
  );
});

test("computeCuaDriverInputHash 忽略 Git 元数据、测试与非 macOS 平台文件，仅随真实构造输入变化", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "kfw-cua-hash-"));
  const write = (relPath, content) => {
    const abs = join(repoRoot, relPath);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  };
  try {
    write(".git/HEAD", "ref: refs/heads/main\n");
    write("apps/web/index.ts", "export const v = 1;\n");
    write("apps/cua-driver/Cargo.toml", "[workspace]\n");
    write("apps/cua-driver/Cargo.lock", "# lock v1\n");
    write("apps/cua-driver/README.md", "docs\n");
    write("apps/cua-driver/Skills/cua-driver/SKILL.md", "skill\n");
    write("apps/cua-driver/include/cua_driver_abi.h", "#define ABI 1\n");
    write("apps/cua-driver/crates/cua-driver/src/main.rs", "fn main() {}\n");
    write("apps/cua-driver/crates/cua-driver/tests/it.rs", "assert!(true);\n");
    write("apps/cua-driver/crates/cua-cursor-motion/README.md", "motion v1\n");
    write(
      "apps/cua-driver/crates/platform-macos/src/lib.rs",
      "pub fn ok() {}\n",
    );
    write(
      "apps/cua-driver/crates/platform-windows/src/lib.rs",
      "pub fn win() {}\n",
    );
    write(
      "apps/cua-driver/crates/cursor-overlay/assets/cua.default.cua-theme",
      "{}\n",
    );
    write("apps/cua-driver/target/debug/cua-driver", "bin1");
    write("apps/cua-driver/crates/cursor-overlay/assets/README.md", "theme\n");
    write("apps/desktop/scripts/cua-helper-app.mjs", "// script 1\n");
    write("apps/desktop/src-tauri/icons/icon.icns", "icns1");

    const baseHash = computeCuaDriverInputHash({ repoRoot, signIdentity: "-" });

    // 修改 Git、Web、非嵌入说明、测试、target 与 Windows 平台源码，哈希必须完全保持一致。
    write(".git/HEAD", "0123456789abcdef\n");
    write("apps/web/index.ts", "export const v = 2;\n");
    write("apps/cua-driver/README.md", "docs v2\n");
    write(
      "apps/cua-driver/crates/cursor-overlay/assets/README.md",
      "theme v2\n",
    );
    write("apps/cua-driver/crates/cua-driver/tests/it.rs", "assert!(false);\n");
    write(
      "apps/cua-driver/crates/platform-windows/src/lib.rs",
      "pub fn win2() {}\n",
    );
    write("apps/cua-driver/target/debug/cua-driver", "bin2");
    assert.equal(
      computeCuaDriverInputHash({ repoRoot, signIdentity: "-" }),
      baseHash,
    );

    // 任意影响 macOS cua-driver 产物（含嵌入指南与文档）或签名身份的输入改动都必须使哈希失效。
    write("apps/cua-driver/Skills/cua-driver/SKILL.md", "skill v2\n");
    const afterSkill = computeCuaDriverInputHash({
      repoRoot,
      signIdentity: "-",
    });
    assert.notEqual(afterSkill, baseHash);

    write("apps/cua-driver/crates/cua-cursor-motion/README.md", "motion v2\n");
    const afterCrateReadme = computeCuaDriverInputHash({
      repoRoot,
      signIdentity: "-",
    });
    assert.notEqual(afterCrateReadme, afterSkill);

    write(
      "apps/cua-driver/crates/platform-macos/src/lib.rs",
      "pub fn ok() { let _ = 1; }\n",
    );
    const afterRust = computeCuaDriverInputHash({
      repoRoot,
      signIdentity: "-",
    });
    assert.notEqual(afterRust, afterCrateReadme);

    write(
      "apps/cua-driver/crates/cursor-overlay/assets/cua.default.cua-theme",
      '{"v":2}\n',
    );
    const afterAsset = computeCuaDriverInputHash({
      repoRoot,
      signIdentity: "-",
    });
    assert.notEqual(afterAsset, afterRust);

    const afterSign = computeCuaDriverInputHash({
      repoRoot,
      signIdentity: "AABBCCDDEEFF00112233445566778899AABBCCDD",
    });
    assert.notEqual(afterSign, afterAsset);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

function createHelperRepoFixture(prefix, binarySource) {
  const workDir = mkdtempSync(join(tmpdir(), prefix));
  const repoRoot = join(workDir, "repo");
  const stateRoot = join(workDir, "state");
  const mainRs = join(
    repoRoot,
    "apps",
    "cua-driver",
    "crates",
    "cua-driver",
    "src",
    "main.rs",
  );
  for (const rel of [
    "apps/cua-driver/crates/cua-driver/src",
    "apps/cua-driver/target/debug",
    "apps/desktop/scripts",
    "apps/desktop/src-tauri/icons",
  ]) {
    mkdirSync(join(repoRoot, rel), { recursive: true });
  }
  writeFileSync(
    join(repoRoot, "apps", "cua-driver", "Cargo.toml"),
    "[package]\n",
  );
  writeFileSync(mainRs, "fn main() {}\n");
  copyFileSync(
    binarySource,
    join(repoRoot, "apps", "cua-driver", "target", "debug", "cua-driver"),
  );
  copyFileSync(
    resolve(REPO_ROOT, "apps", "desktop", "scripts", "cua-helper-app.mjs"),
    join(repoRoot, "apps", "desktop", "scripts", "cua-helper-app.mjs"),
  );
  copyFileSync(
    resolve(REPO_ROOT, "apps", "desktop", "src-tauri", "icons", "icon.icns"),
    join(repoRoot, "apps", "desktop", "src-tauri", "icons", "icon.icns"),
  );
  return { workDir, repoRoot, stateRoot, mainRs };
}

test("ensureDevCuaHelperApp 在未改动源码时跳过真实 codesign 重签，源码变化时重新构建", {
  skip: process.platform !== "darwin" || !existsSync(DEBUG_BINARY),
}, async () => {
  const { workDir, repoRoot, stateRoot } = createHelperRepoFixture(
    "kfw-helper-reuse-",
    DEBUG_BINARY,
  );
  try {
    let cargoCalls = 0;
    const runCommand = () => {
      cargoCalls += 1;
    };

    const first = await ensureDevCuaHelperApp({
      repoRoot,
      stateRoot,
      runCommand,
      resolveSignIdentity: () => "-",
    });
    assert.equal(first.rebuilt, true);
    assert.equal(cargoCalls, 1);
    assert.equal(verifyCuaHelperBundle(first.appPath), true);

    // 二次运行且源码未动：不触发 cargo 与 codesign 重建。
    const second = await ensureDevCuaHelperApp({
      repoRoot,
      stateRoot,
      runCommand,
      resolveSignIdentity: () => "-",
    });
    assert.equal(second.rebuilt, false);
    assert.equal(second.executablePath, first.executablePath);
    assert.equal(cargoCalls, 1);

    // 真实改动嵌入指南或源码后再次运行：重新触发构建与签名。
    mkdirSync(join(repoRoot, "apps", "cua-driver", "Skills", "cua-driver"), {
      recursive: true,
    });
    writeFileSync(
      join(repoRoot, "apps", "cua-driver", "Skills", "cua-driver", "SKILL.md"),
      "skill v2\n",
    );
    const third = await ensureDevCuaHelperApp({
      repoRoot,
      stateRoot,
      runCommand,
      resolveSignIdentity: () => "-",
    });
    assert.equal(third.rebuilt, true);
    assert.equal(cargoCalls, 2);

    // 现有可执行文件失去执行位时不得复用，须重建恢复可执行性。
    chmodSync(third.executablePath, 0o644);
    const fourth = await ensureDevCuaHelperApp({
      repoRoot,
      stateRoot,
      runCommand,
      resolveSignIdentity: () => "-",
    });
    assert.equal(fourth.rebuilt, true);
    assert.equal(cargoCalls, 3);
    assert.equal(
      spawnSync(fourth.executablePath, ["--version"], { encoding: "utf8" })
        .status,
      0,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("macOS 全新工作区用真实 codesign 验证签名失败或停进程失败时保留旧包并清理暂存目录", {
  skip: process.platform !== "darwin",
}, async () => {
  const { workDir, repoRoot, stateRoot, mainRs } = createHelperRepoFixture(
    "kfw-helper-staging-",
    "/usr/bin/true",
  );
  try {
    const first = await ensureDevCuaHelperApp({
      repoRoot,
      stateRoot,
      runCommand: () => {},
      resolveSignIdentity: () => "-",
    });
    assert.equal(first.rebuilt, true);
    assert.equal(verifyCuaHelperBundle(first.appPath), true);

    const stampBefore = readFileSync(
      join(stateRoot, "cua-helper.json"),
      "utf8",
    );
    const stagingPath = join(
      stateRoot,
      "cua-helper",
      "dev",
      ".staging-KenFutWork Computer Use Dev.app",
    );

    // 1. 真实 codesign 因不存在的签名身份失败：不得调用 beforeReplace，旧包与邮戳保持不变。
    let stoppedOnSignFail = false;
    await assert.rejects(
      () =>
        ensureDevCuaHelperApp({
          repoRoot,
          stateRoot,
          runCommand: () => {},
          resolveSignIdentity: () => "NONEXISTENT_SIGN_IDENTITY_FOR_TEST",
          beforeReplace: () => {
            stoppedOnSignFail = true;
          },
        }),
      /cua-helper bundle 签名失败/u,
    );
    assert.equal(stoppedOnSignFail, false);
    assert.equal(existsSync(stagingPath), false);
    assert.equal(verifyCuaHelperBundle(first.appPath), true);
    assert.equal(
      readFileSync(join(stateRoot, "cua-helper.json"), "utf8"),
      stampBefore,
    );

    // 2. 源码改动后在 staging 完成真实 ad-hoc 签名（替换为不同 Mach-O），但停止旧进程失败：必须清理暂存目录且保留旧版。
    const firstSignedBytes = readFileSync(first.executablePath);
    assert.equal(
      spawnSync(first.executablePath, [], { encoding: "utf8" }).status,
      0,
    );
    writeFileSync(mainRs, "fn main() { let _ = 2; }\n");
    await assert.rejects(
      () =>
        ensureDevCuaHelperApp({
          repoRoot,
          stateRoot,
          runCommand: () => {
            copyFileSync(
              "/usr/bin/false",
              join(
                repoRoot,
                "apps",
                "cua-driver",
                "target",
                "debug",
                "cua-driver",
              ),
            );
          },
          resolveSignIdentity: () => "-",
          beforeReplace: () => {
            throw new Error("stop failed");
          },
        }),
      /stop failed/u,
    );
    assert.equal(existsSync(stagingPath), false);
    assert.equal(verifyCuaHelperBundle(first.appPath), true);
    assert.equal(
      readFileSync(first.executablePath).equals(firstSignedBytes),
      true,
    );
    assert.equal(
      spawnSync(first.executablePath, [], { encoding: "utf8" }).status,
      0,
    );
    assert.equal(
      readFileSync(join(stateRoot, "cua-helper.json"), "utf8"),
      stampBefore,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("resolveDevCuaSignIdentity 在 security 查询失败时显式报错而不静默回退 ad-hoc", {
  skip: process.platform !== "darwin",
}, () => {
  const workDir = mkdtempSync(join(tmpdir(), "kfw-security-fail-"));
  try {
    const failScript = join(workDir, "security-fail.sh");
    writeFileSync(
      failScript,
      "#!/bin/sh\necho 'keychain locked' >&2\nexit 1\n",
    );
    chmodSync(failScript, 0o755);
    assert.throws(
      () => resolveDevCuaSignIdentity(failScript),
      /查询 macOS 代码签名身份失败/u,
    );
    assert.throws(
      () => resolveDevCuaSignIdentity(join(workDir, "missing-security")),
      /查询 macOS 代码签名身份失败/u,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
