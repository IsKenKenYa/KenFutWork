import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readBundleSkills } from "./package-description.js";
import { loadBundledBundles } from "./plugin.js";

/**
 * 自带插件目录解析：锁**打包布局契约**。
 *
 * 桌面发布包把仓库 `plugins/` 拷到应用目录，壳以该目录为服务端 cwd 拉起
 * （`apps/desktop/src-tauri/src/lib.rs` 的 `packaged_spawn_config`）——
 * 因此 `<cwd>/plugins` 必须被当作自带 bundle 目录；同时 env 覆盖（自托管指定目录）
 * 优先于它。两件事此前都没有测试盯着，导致「发布包不拷 plugins/」长期无人发现。
 */

/** 写一个最小可安装 bundle（声明 kenfutwork.bundle.patch、声明并使用 tools 能力）。 */
function writeBundle(rootDir: string, dirName: string, name: string): void {
  const dir = join(rootDir, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      kenfutwork: { bundle: { patch: "./cordis.patch.yml" }, title: name },
    }),
  );
  writeFileSync(
    join(dir, "cordis.patch.yml"),
    `- insert:\n    - id: ${name}\n      name: ${name}\n      inject: [tools]\n`,
  );
  writeFileSync(
    join(dir, "index.js"),
    [
      `export const name = ${JSON.stringify(name)};`,
      'export const inject = ["tools"];',
      "export function apply(ctx) {",
      "  ctx.tools.register({",
      "    name: `${name}_ping`,",
      '    description: "ping",',
      '    parameters: { type: "object", properties: {} },',
      '    execute: () => "pong",',
      "  });",
      "}",
      "",
    ].join("\n"),
  );
}

describe("自带插件目录解析（打包布局契约）", () => {
  const originalCwd = process.cwd();
  const temps: string[] = [];
  const makeTemp = () => {
    const root = mkdtempSync(join(tmpdir(), "kfw-plugins-"));
    temps.push(root);
    const dir = join(root, "application", "runtime");
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const silent = { warn: () => {} };

  afterEach(() => {
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    for (const dir of temps.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cwd 下的 plugins/ 被当作自带 bundle 目录（桌面发布包靠它）", () => {
    const appDir = makeTemp();
    writeBundle(join(appDir, "plugins"), "demo", "kfw-test-demo");
    vi.stubEnv("KENFUTWORK_BUILTIN_PLUGINS_DIR", "");
    process.chdir(appDir);

    const bundles = loadBundledBundles(undefined, 22, silent);

    expect(bundles.map((bundle) => bundle.name)).toEqual(["kfw-test-demo"]);
    expect(bundles[0]?.id).toBe("bundled__kfw-test-demo");
    expect(bundles[0]?.report.compatible).toBe(true);
  });

  it("env 覆盖优先于 cwd（自托管指定目录时不被应用目录抢走）", () => {
    const appDir = makeTemp();
    writeBundle(join(appDir, "plugins"), "from-cwd", "kfw-from-cwd");
    const envDir = makeTemp();
    writeBundle(envDir, "from-env", "kfw-from-env");
    vi.stubEnv("KENFUTWORK_BUILTIN_PLUGINS_DIR", envDir);
    process.chdir(appDir);

    const bundles = loadBundledBundles(undefined, 22, silent);

    expect(bundles.map((bundle) => bundle.name)).toEqual(["kfw-from-env"]);
  });

  it("候选目录都不存在时返回空数组（不报错）", () => {
    const empty = makeTemp();
    vi.stubEnv("KENFUTWORK_BUILTIN_PLUGINS_DIR", "");
    process.chdir(empty);

    expect(loadBundledBundles(undefined, 22, silent)).toEqual([]);
  });

  it("门禁不过的 bundle 跳过并记 warn（一个坏目录不拖垮其余）", () => {
    const appDir = makeTemp();
    writeBundle(join(appDir, "plugins"), "good", "kfw-good");
    // 缺 kenfutwork.bundle 声明：不是可安装的插件 bundle
    const badDir = join(appDir, "plugins", "bad");
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, "package.json"), '{"name":"kfw-bad"}');
    vi.stubEnv("KENFUTWORK_BUILTIN_PLUGINS_DIR", "");
    process.chdir(appDir);

    const warnings: string[] = [];
    const bundles = loadBundledBundles(undefined, 22, {
      warn: (message) => warnings.push(message),
    });

    expect(bundles.map((bundle) => bundle.name)).toEqual(["kfw-good"]);
    expect(warnings.some((message) => message.includes("bad"))).toBe(true);
  });

  it("仓库内置的游戏/3D 插件全部通过门禁并带技能文件", () => {
    const repoPlugins = resolve(import.meta.dirname, "../../../../plugins");
    const bundles = loadBundledBundles(repoPlugins, 32, silent);
    const byName = new Map(bundles.map((bundle) => [bundle.name, bundle]));

    for (const name of [
      "kenfutwork-blender",
      "kenfutwork-godot",
      "kenfutwork-hyper3d-rodin",
      "kenfutwork-tripo-3d",
      "kenfutwork-unity",
      "kenfutwork-unreal-engine",
    ]) {
      const bundle = byName.get(name);
      expect(bundle, name).toBeTruthy();
      expect(bundle?.report.compatible, name).toBe(true);
      expect(
        Object.keys(bundle?.files ?? {}).some((path) =>
          path.startsWith("skills/"),
        ),
        name,
      ).toBe(true);
    }

    const tripo = byName.get("kenfutwork-tripo-3d");
    expect(
      Object.keys(tripo?.files ?? {}).some(
        (path) => path === "hooks/hooks.json",
      ),
    ).toBe(true);
    expect(tripo?.files["mcp.json"]).toContain("developers.tripo3d.com");

    // 电脑控制的技能随 bundle 安装进入技能目录；frontmatter 不合法会在解析时抛出。
    const computerUse = byName.get("kenfutwork-computer-use");
    expect(computerUse, "kenfutwork-computer-use").toBeTruthy();
    expect(computerUse?.report.compatible).toBe(true);
    const computerUseSkills = readBundleSkills(computerUse?.files ?? {});
    expect(computerUseSkills.map((skill) => skill.name)).toContain(
      "computer-use",
    );
    expect(computerUseSkills[0]?.description).toContain("原生桌面应用");

    // 智能体团队插件：自带侧栏管理面板、官方品牌矢量图标与居中配置弹窗，顶部提供重新检测且移除底栏与云端冗余分区。
    const localAgents = byName.get("kenfutwork-local-agents");
    expect(localAgents, "kenfutwork-local-agents").toBeTruthy();
    expect(localAgents?.report.compatible).toBe(true);
    expect(localAgents?.manifest.title).toBe("智能体团队");
    expect(localAgents?.manifest.assets).toBe(true);
    expect(localAgents?.manifest.ui?.[0]?.slot).toBe("sidebar");
    expect(localAgents?.manifest.ui?.[0]?.title).toBe("智能体团队");
    expect(localAgents?.files["assets/kenfutwork-logo.svg"]).toContain(
      "image/png;base64,",
    );
    expect(localAgents?.files["assets/brand-icons.js"]).toContain(
      "__KFW_BRAND_ICONS__",
    );
    expect(localAgents?.files["assets/panel.html"]).toContain(
      "./brand-icons.js",
    );
    expect(localAgents?.files["assets/panel.html"]).toContain("./panel.js");
    expect(localAgents?.files["assets/panel.html"]).toContain("btn-refresh");
    expect(localAgents?.files["assets/panel.html"]).toContain("modal-dialog");
    expect(localAgents?.files["assets/panel.html"]).not.toContain(
      "backdrop-filter",
    );
    expect(localAgents?.files["assets/panel.html"]).not.toContain("btn-add");
    expect(localAgents?.files["assets/panel.html"]).not.toContain("<footer");
    expect(localAgents?.files["assets/panel.js"]).toContain(
      "/api/instance/harness-providers?refresh=1",
    );
    expect(localAgents?.files["assets/panel.js"]).toContain(
      "./kenfutwork-logo.svg",
    );
    expect(localAgents?.files["assets/panel.js"]).toContain("自带配置");
    expect(localAgents?.files["assets/panel.js"]).toContain("KenFutWork 模型");
    expect(localAgents?.files["assets/panel.js"]).not.toContain(
      "云端 API 供应商",
    );
  });
});
