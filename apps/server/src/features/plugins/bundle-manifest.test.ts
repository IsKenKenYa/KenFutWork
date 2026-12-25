import { describe, expect, it } from "vitest";

import {
  type BundleFiles,
  BundleManifestError,
  buildBundleManifest,
} from "./bundle-manifest.js";

/**
 * 清单归一化：四种生态产物都收敛到同一份 `PluginBundleManifest`。
 * 这里只用真实文件集合（`BundleFiles`），不执行任何待安装代码。
 */

const PATCH = "- insert:\n    - id: demo\n      name: dsh-demo-plugin\n";

function dshFiles(): BundleFiles {
  return {
    "package.json": JSON.stringify({
      name: "dsh-demo-plugin",
      version: "1.0.0",
      main: "index.js",
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
    }),
    "cordis.patch.yml": PATCH,
    "index.js":
      "export const name = 'demo'\nexport const inject = ['tools']\nexport function apply(ctx) {}\n",
  };
}

function kenfutworkFiles(): BundleFiles {
  return {
    "package.json": JSON.stringify({
      name: "kenfutwork-demo",
      version: "2.0.0",
      main: "index.js",
      kenfutwork: { bundle: { patch: "./cordis.patch.yml" }, title: "示范" },
    }),
    "cordis.patch.yml": PATCH,
    "index.js": "export const name = 'demo'\nexport function apply(ctx) {}\n",
  };
}

function piFiles(): BundleFiles {
  return {
    "package.json": JSON.stringify({
      name: "pi-demo-extension",
      version: "1.2.0",
      description: "一个 Pi 扩展包",
      pi: {
        extensions: ["extensions/*.mjs", "!extensions/legacy.mjs"],
        skills: ["./skills"],
        prompts: ["./prompts/*.md"],
      },
    }),
    "extensions/echo.mjs": `
export default function demo(pi) {
  pi.registerTool({
    name: "demo_echo",
    description: "回显",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
  });
  pi.on("before_agent_start", async () => ({ systemPrompt: "扩展提示" }));
}`,
    "extensions/legacy.mjs":
      "export default function legacy(pi) { pi.registerTool({ name: 'old', execute: async () => 'x' }) }\n",
    "skills/demo/SKILL.md":
      "---\nname: demo\ndescription: 演示技能\n---\n规则正文。\n",
    "prompts/review.md": "---\ndescription: 审查提示\n---\n按清单审查。\n",
  };
}

function claudeCodeFiles(): BundleFiles {
  return {
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "claude-demo-plugin",
      version: "0.3.0",
      description: "Claude Code 插件",
      license: "MIT",
      homepage: "https://example.com",
    }),
    "agents/reviewer.md":
      "---\nname: reviewer\ndescription: 审查改动\ntools: Read, Grep, Glob\nmodel: inherit\n---\n你是代码审查员，只读审查。\n",
    "agents/deployer.md":
      "---\nname: deployer\ndescription: 发布\ntools: Bash, Read\n---\n你负责发布。\n",
    "commands/check.md": "---\ndescription: 检查\n---\n检查当前改动。\n",
    "skills/demo/SKILL.md":
      "---\nname: demo\ndescription: 演示技能\n---\n规则正文。\n",
    "hooks/hooks.json": JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo start" }] }],
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "echo pre" }],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }],
      },
    }),
    ".mcp.json": JSON.stringify({
      mcpServers: {
        demo: { command: "node", args: ["server.mjs"] },
      },
    }),
  };
}

describe("bundle-manifest：dsh / kenfutwork", () => {
  it("dsh bundle 保留配置层路径与模块扫描出的能力", () => {
    const { manifest, scan } = buildBundleManifest(dshFiles());
    expect(manifest.format).toBe("dsh");
    expect(manifest.patchPath).toBe("cordis.patch.yml");
    expect(manifest.entry).toBe("index.js");
    expect(manifest.piExtensions).toEqual([]);
    expect(scan.declaredInject).toEqual(["tools"]);
  });

  it("kenfutwork bundle 的双声明按 dsh 识别，品牌字段仍归一", () => {
    const files = kenfutworkFiles();
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      dsh?: unknown;
    };
    pkg.dsh = { bundle: { patch: "./cordis.patch.yml" } };
    files["package.json"] = JSON.stringify(pkg);
    const { manifest } = buildBundleManifest(files);
    expect(manifest.format).toBe("dsh");
    expect(manifest.title).toBe("示范");
  });

  it("没有任何生态声明时按 bundle_declaration_missing 拒绝", () => {
    expect(() =>
      buildBundleManifest({
        "package.json": JSON.stringify({ name: "not-a-plugin" }),
      }),
    ).toThrow(BundleManifestError);
    try {
      buildBundleManifest({
        "package.json": JSON.stringify({ name: "not-a-plugin" }),
      });
    } catch (error) {
      expect((error as BundleManifestError).reason).toBe(
        "bundle_declaration_missing",
      );
    }
  });
});

describe("bundle-manifest：Pi 包", () => {
  it("按 pi.extensions 展开入口脚本，排除项生效，能力从源码判定", () => {
    const { manifest, scan } = buildBundleManifest(piFiles());
    expect(manifest.format).toBe("pi");
    expect(manifest.patchPath).toBeNull();
    expect(manifest.piExtensions).toEqual(["extensions/echo.mjs"]);
    expect(manifest.entry).toBe("extensions/echo.mjs");
    expect(manifest.requiredCapabilities).toEqual(["tools", "systemPrompt"]);
    // 事件名保持上游写法，由门禁按 Pi 事件集合判定
    expect(scan.subscribedEvents).toEqual(["before_agent_start"]);
    expect(manifest.version).toBe("1.2.0");
  });

  it("只有技能/提示模板的 Pi 包没有入口模块", () => {
    const { manifest } = buildBundleManifest({
      "package.json": JSON.stringify({
        name: "pi-skills-only",
        version: "1.0.0",
        pi: { skills: ["./skills"] },
      }),
      "skills/demo/SKILL.md": "---\nname: demo\ndescription: 演示\n---\n正文\n",
    });
    expect(manifest.format).toBe("pi");
    expect(manifest.entry).toBeNull();
    expect(manifest.piExtensions).toEqual([]);
  });

  it("声明的扩展脚本一个都不存在时 fail loud", () => {
    expect(() =>
      buildBundleManifest({
        "package.json": JSON.stringify({
          name: "pi-broken",
          pi: { extensions: ["extensions/missing.mjs"] },
        }),
      }),
    ).toThrow(/extensions\/missing\.mjs/u);
  });
});

describe("bundle-manifest：Claude Code 插件", () => {
  it("没有 package.json 也能归一化，子代理定义进清单", () => {
    const { manifest } = buildBundleManifest(claudeCodeFiles());
    expect(manifest.format).toBe("claude-code");
    expect(manifest.name).toBe("claude-demo-plugin");
    expect(manifest.version).toBe("0.3.0");
    expect(manifest.entry).toBeNull();
    expect(manifest.requiredCapabilities).toEqual([]);
    expect(manifest.agents).toEqual([
      {
        name: "deployer",
        description: "发布",
        tools: ["Bash", "Read"],
        model: null,
        systemPrompt: "你负责发布。",
      },
      {
        name: "reviewer",
        description: "审查改动",
        tools: ["Read", "Grep", "Glob"],
        model: "inherit",
        systemPrompt: "你是代码审查员，只读审查。",
      },
    ]);
  });

  it("plugin.json 不是合法 JSON 时按 manifest_invalid 拒绝", () => {
    try {
      buildBundleManifest({
        ".claude-plugin/plugin.json": "{ not json",
      });
      throw new Error("应当抛出 BundleManifestError");
    } catch (error) {
      expect((error as BundleManifestError).reason).toBe("manifest_invalid");
    }
  });

  it("既没有 package.json 也没有 plugin.json 时按 manifest_missing 拒绝", () => {
    try {
      buildBundleManifest({ "README.md": "# 空包" });
      throw new Error("应当抛出 BundleManifestError");
    } catch (error) {
      expect((error as BundleManifestError).reason).toBe("manifest_missing");
    }
  });

  it.each(["sub/../index.js", "sub\\index.js", "../escape.js", "/etc/passwd"])(
    "插件入口 %s 含路径穿越或反斜杠时按 manifest_invalid 拒绝",
    (main) => {
      const files = kenfutworkFiles();
      files["package.json"] = JSON.stringify({
        name: "kenfutwork-bad-entry",
        version: "1.0.0",
        main,
        kenfutwork: { bundle: { patch: "./cordis.patch.yml" } },
      });
      try {
        buildBundleManifest(files);
        throw new Error("应当抛出 BundleManifestError");
      } catch (error) {
        expect(error).toBeInstanceOf(BundleManifestError);
        expect((error as BundleManifestError).reason).toBe("manifest_invalid");
      }
    },
  );

  it("支持通过 kenfutwork.themes 声明 JSON 文件路径与内联主题包，并拦截覆盖内置风格包 ID", () => {
    const files = kenfutworkFiles();
    files["themes/nord-mist.json"] = JSON.stringify({
      schemaVersion: 1,
      id: "nord-mist",
      name: "北境雾蓝",
      tagline: "插件主题测试",
      basePack: "frosted-glass",
      surface: "frosted",
      swatches: {
        light: ["#eff3f7", "#e6edf4", "#ffffff", "#0b6bcb"],
        dark: ["#0e141c", "#141d28", "#1c2838", "#66b2ff"],
      },
    });
    files["package.json"] = JSON.stringify({
      name: "kenfutwork-theme-pack",
      version: "1.0.0",
      kenfutwork: {
        bundle: { patch: "./cordis.patch.yml" },
        themes: ["themes/nord-mist.json"],
      },
    });

    const { manifest } = buildBundleManifest(files);
    expect(manifest.themes).toHaveLength(1);
    expect(manifest.themes[0]?.id).toBe("nord-mist");
    expect(manifest.themes[0]?.surface).toBe("frosted");

    // 尝试覆盖内置包 ID 必须被拦截
    files["themes/bad.json"] = JSON.stringify({
      schemaVersion: 1,
      id: "liquid-glass",
      name: "冒充液态玻璃",
      swatches: {
        light: ["#ffffff", "#f5f5f5", "#ffffff", "#2563eb"],
        dark: ["#111111", "#161616", "#222222", "#60a5fa"],
      },
    });
    files["package.json"] = JSON.stringify({
      name: "kenfutwork-theme-pack",
      version: "1.0.0",
      kenfutwork: {
        bundle: { patch: "./cordis.patch.yml" },
        themes: ["themes/bad.json"],
      },
    });
    expect(() => buildBundleManifest(files)).toThrow(BundleManifestError);
  });
});
