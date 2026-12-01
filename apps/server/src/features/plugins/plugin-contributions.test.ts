import { describe, expect, it } from "vitest";

import { readPluginContributions } from "./plugin-contributions.js";

const BASE = {
  pluginId: "kenfutwork-tripo-3d",
  pluginName: "Tripo 3D",
  pluginRoot: "C:\\data\\plugins\\tripo-3d",
};

describe("插件贡献解析", () => {
  it("解析 mcp.json 的 http server，并替换 user_config 默认值", () => {
    const files = {
      "package.json": JSON.stringify({
        name: "kenfutwork-unreal-engine",
        kenfutwork: {
          userConfig: {
            endpoint: { type: "string", default: "http://127.0.0.1:8000/mcp" },
          },
        },
      }),
      "mcp.json": JSON.stringify({
        mcpServers: {
          "unreal-mcp": {
            type: "http",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留 user_config 占位符
            url: "${user_config.endpoint}",
            timeoutMs: 60_000,
          },
        },
      }),
    };
    const result = readPluginContributions(files, BASE);
    expect(result.mcpServers).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        name: "unreal-mcp",
        kind: "http",
        command: "",
        args: [],
        url: "http://127.0.0.1:8000/mcp",
        env: {},
        headers: {},
        timeoutMs: 60_000,
        enabled: true,
      },
    ]);
    expect(result.issues).toEqual([]);
  });

  it("解析 commands/*.md 的说明与正文，非法文件名跳过并记账", () => {
    const files = {
      "package.json": JSON.stringify({ name: "kenfutwork-godot" }),
      "commands/open.md":
        "---\ndescription: Open a local Godot project\n---\nFollow the CLI skill.\nResolve $ARGUMENTS.",
      "commands/bad name.md": "---\ndescription: x\n---\nbody",
    };
    const result = readPluginContributions(files, BASE);
    expect(result.commands).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        name: "open",
        description: "Open a local Godot project",
        prompt: "Follow the CLI skill.\nResolve $ARGUMENTS.",
      },
    ]);
    expect(result.issues.some((issue) => issue.includes("bad name.md"))).toBe(
      true,
    );
  });

  it("SessionStart 的 process 钩子映射为 turn-start，保留插件根目录", () => {
    const files = {
      "package.json": JSON.stringify({ name: "kenfutwork-tripo-3d" }),
      "hooks/hooks.json": JSON.stringify({
        hooks: {
          SessionStart: [
            {
              matcher: "startup|clear|compact",
              hooks: [
                {
                  type: "process",
                  command: "node",
                  // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留 zcode 插件根占位符
                  args: ["${ZCODE_PLUGIN_ROOT}/hooks/session-start.mjs"],
                  timeoutMs: 5_000,
                },
                { type: "prompt", command: "ignored" },
              ],
            },
          ],
        },
      }),
    };
    const result = readPluginContributions(files, BASE);
    expect(result.hooks).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        event: "turn-start",
        matcher: "startup|clear|compact",
        command: "node",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留 zcode 插件根占位符
        args: ["${ZCODE_PLUGIN_ROOT}/hooks/session-start.mjs"],
        timeoutMs: 5_000,
        pluginRoot: BASE.pluginRoot,
      },
    ]);
    expect(result.issues.some((issue) => issue.includes("process"))).toBe(true);
  });

  it("坏 JSON 与非法 MCP 配置只记账，不抛异常", () => {
    const files = {
      "package.json": JSON.stringify({ name: "kenfutwork-broken" }),
      "mcp.json": "{ not json",
      "hooks/hooks.json": JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "process" }] }] },
      }),
    };
    const result = readPluginContributions(files, BASE);
    expect(result.mcpServers).toEqual([]);
    expect(result.hooks).toEqual([]);
    expect(result.issues.length).toBeGreaterThanOrEqual(2);
  });

  it("Claude Code 资产：.mcp.json、agents、PreToolUse/Stop 钩子与命令", () => {
    const files = {
      ".claude-plugin/plugin.json": JSON.stringify({
        name: "claude-demo-plugin",
        version: "0.3.0",
      }),
      ".mcp.json": JSON.stringify({
        mcpServers: {
          demo: { command: "node", args: ["server.mjs"] },
        },
      }),
      "agents/reviewer.md":
        "---\nname: reviewer\ndescription: 审查改动\ntools: Read, Grep, Glob\nmodel: inherit\n---\n你是代码审查员。\n",
      "commands/check.md":
        "---\ndescription: 检查改动\n---\n检查当前工作目录的改动。\n",
      "hooks/hooks.json": JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "node check-tool.mjs" }],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: "node stop.mjs" }] }],
          Notification: [{ hooks: [{ type: "command", command: "ignored" }] }],
        },
      }),
    };
    const result = readPluginContributions(files, BASE);
    expect(result.mcpServers).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        name: "demo",
        kind: "stdio",
        command: "node",
        args: ["server.mjs"],
        url: null,
        env: {},
        headers: {},
        timeoutMs: null,
        enabled: true,
      },
    ]);
    expect(result.agents).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        name: "reviewer",
        description: "审查改动",
        tools: ["Read", "Grep", "Glob"],
        model: "inherit",
        systemPrompt: "你是代码审查员。",
      },
    ]);
    expect(result.commands).toEqual([
      {
        pluginId: BASE.pluginId,
        pluginName: BASE.pluginName,
        name: "check",
        description: "检查改动",
        prompt: "检查当前工作目录的改动。",
      },
    ]);
    expect(result.hooks.map((hook) => hook.event)).toEqual([
      "tool-pre",
      "turn-stop",
    ]);
    // Claude Code 的 command 钩子是整条 shell 命令
    expect(result.hooks[0]?.shell).toBe(true);
    expect(result.issues.some((issue) => issue.includes("Notification"))).toBe(
      true,
    );
  });

  it("Pi 提示模板进命令贡献（prompts/*.md）", () => {
    const files = {
      "package.json": JSON.stringify({
        name: "pi-demo",
        pi: { prompts: ["./prompts"] },
      }),
      "prompts/review.md": "---\ndescription: 审查提示\n---\n按清单审查。\n",
    };
    const result = readPluginContributions(files, BASE);
    expect(result.commands.map((command) => command.name)).toEqual(["review"]);
  });
});
