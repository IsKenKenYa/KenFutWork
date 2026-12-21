import { describe, expect, it } from "vitest";

import { resolvePluginServerStorageEnv } from "./plugin-storage-env.js";

const BASE = {
  pluginId: "bundled__kenfutwork-mausbot",
  name: "mausbot",
  kind: "stdio" as const,
  command: "npx",
  args: ["-y", "openmausbot@0.1.187", "mcp"],
  url: null,
  headers: {},
  enabled: true,
};

describe("插件 MCP env 的插件存储引用解析", () => {
  it("无引用时原样保留，并返回副本", async () => {
    const server = { ...BASE, env: { PLAIN: "keep-me" } };
    const resolved = await resolvePluginServerStorageEnv([server], async () => {
      throw new Error("无引用不应读取存储");
    });
    expect(resolved).toEqual([server]);
    expect(resolved[0]).not.toBe(server);
  });

  it("按插件 id 读取并注入引用值，多引用与特殊字符按字面拼接", async () => {
    const calls: Array<[string, string]> = [];
    const server = {
      ...BASE,
      env: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言字面占位符解析
        TOKEN: "${plugin_storage.openmausbotToken}",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言多引用拼接
        COMBINED: "prefix-${plugin_storage.first}-${plugin_storage.second}",
      },
    };
    const resolved = await resolvePluginServerStorageEnv(
      [server],
      async (pluginId, key) => {
        calls.push([pluginId, key]);
        if (pluginId !== BASE.pluginId) return null;
        if (key === "openmausbotToken") return "tok-$&-$1";
        if (key === "first") return "one";
        if (key === "second") return "two";
        return null;
      },
    );
    expect(resolved[0]?.env).toEqual({
      TOKEN: "tok-$&-$1",
      COMBINED: "prefix-one-two",
    });
    expect(calls).toEqual([
      [BASE.pluginId, "openmausbotToken"],
      [BASE.pluginId, "first"],
      [BASE.pluginId, "second"],
    ]);
  });

  it("取不到值、空串、纯空白时省略该 env 键，不把字面占位符传给子进程", async () => {
    const server = {
      ...BASE,
      env: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言缺失键被省略
        MISSING: "${plugin_storage.missing}",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言空值键被省略
        EMPTY: "${plugin_storage.empty}",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言空白值键被省略
        BLANK: "${plugin_storage.blank}",
        KEEP: "literal",
      },
    };
    const resolved = await resolvePluginServerStorageEnv(
      [server],
      async (_pluginId, key) => {
        if (key === "empty") return "";
        if (key === "blank") return "   ";
        return null;
      },
    );
    expect(resolved[0]?.env).toEqual({ KEEP: "literal" });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: 断言字面占位符没有进入子进程 env
    expect(server.env.MISSING).toBe("${plugin_storage.missing}");
  });

  it("按插件隔离读取：不同插件的同名键互不串用", async () => {
    const servers = [
      {
        ...BASE,
        pluginId: "plugin-a",
        env: {
          // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言跨插件隔离
          TOKEN: "${plugin_storage.openmausbotToken}",
        },
      },
      {
        ...BASE,
        pluginId: "plugin-b",
        name: "other",
        env: {
          // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图断言跨插件隔离
          TOKEN: "${plugin_storage.openmausbotToken}",
        },
      },
    ];
    const resolved = await resolvePluginServerStorageEnv(
      servers,
      async (pluginId, key) => {
        if (key !== "openmausbotToken") return null;
        return pluginId === "plugin-a" ? "token-a" : null;
      },
    );
    expect(resolved[0]?.env).toEqual({ TOKEN: "token-a" });
    expect(resolved[1]?.env).toEqual({});
  });
});
