import {
  type InstalledPlugin,
  installedPluginSchema,
} from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { loadServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateLifecycle,
} from "../plugins/state-lifecycle.js";
import { createHomeAssistantStackPlugin, HA_PLUGIN_NAME } from "./plugin.js";

function makeInstalledPlugin(name: string, enabled: boolean): InstalledPlugin {
  return installedPluginSchema.parse({
    id: `bundled__${name}`,
    name,
    version: "1.0.0",
    source: "builtin",
    enabled,
    manifest: {
      name,
      version: "1.0.0",
      format: "kenfutwork",
    },
    report: {
      compatible: true,
      format: "kenfutwork",
      name,
      version: "1.0.0",
      requiredCapabilities: [],
      supportedCapabilities: [],
      unsupportedCapabilities: [],
      issues: [],
      checkedAt: "2026-12-24T00:00:00Z",
    },
    installedAt: "2026-12-24T00:00:00Z",
  });
}

describe("homeassistant-stack 插件按需门控", () => {
  it("桌面启动未安装 kenfutwork-ha 时不探测 Docker 也不拉起容器；安装/启用/恢复后才触发", async () => {
    const calls: Array<{ dataDir: string; desktop: boolean }> = [];
    const env = loadServerEnv(
      { embeddedPostgres: true, desktopDataDir: "/kfw-ha-gate-test" },
      {},
    );
    const app = Fastify();
    const kernel = composePlugins(
      env,
      [
        createHomeAssistantStackPlugin({
          provision: async (input) => {
            calls.push(input);
            return { action: "skipped", reason: "测试桩跳过" };
          },
        }),
      ],
      { app },
    );

    try {
      // 启动阶段未安装 HA 插件：零探测、零调用。
      expect(calls).toHaveLength(0);

      const listeners = kernel
        .get("capabilities")
        .list<PluginStateLifecycle>(PLUGIN_STATE_LIFECYCLE_CAPABILITY);
      expect(listeners).toHaveLength(1);
      const notify = listeners[0]?.value.afterStateChanged;
      expect(typeof notify).toBe("function");
      if (!notify) throw new Error("missing afterStateChanged listener");

      // 其它插件或已停用的 HA 插件不触发。
      notify({
        reason: "install",
        previous: null,
        current: makeInstalledPlugin("other-plugin", true),
      });
      notify({
        reason: "restore",
        previous: null,
        current: makeInstalledPlugin(HA_PLUGIN_NAME, false),
      });
      expect(calls).toHaveLength(0);

      // 安装并启用 kenfutwork-ha 后按需触发一次；shutdown 虽仍标记 enabled=true 但绝不触发；replace 需重新触发。
      notify({
        reason: "shutdown",
        previous: makeInstalledPlugin(HA_PLUGIN_NAME, true),
        current: makeInstalledPlugin(HA_PLUGIN_NAME, true),
      });
      expect(calls).toHaveLength(0);

      notify({
        reason: "install",
        previous: null,
        current: makeInstalledPlugin(HA_PLUGIN_NAME, true),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toHaveLength(1);
      expect(calls[0]?.desktop).toBe(true);

      notify({
        reason: "replace",
        previous: makeInstalledPlugin(HA_PLUGIN_NAME, false),
        current: makeInstalledPlugin(HA_PLUGIN_NAME, true),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toHaveLength(2);
    } finally {
      await kernel.dispose();
      await app.close();
    }
  });
});
