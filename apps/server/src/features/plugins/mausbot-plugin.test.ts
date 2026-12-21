import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import type { KernelHandle } from "../../kernel/types.js";
import { readBundleSkills } from "./package-description.js";
import { loadBundledBundles } from "./plugin.js";
import {
  type BundledBundle,
  createPluginRegistryService,
  type PluginRegistryService,
} from "./plugin-registry-service.js";
import {
  createPersistentPluginStorage,
  type PersistentPluginStorage,
} from "./plugin-storage.test-fixture.js";

const REPO_ROOT = path.resolve(process.cwd(), "..", "..");
const PLUGINS_DIR = path.join(REPO_ROOT, "plugins");
const INSTANCE_A = "b0ad3f92-036b-43d2-a3f4-9142c7ad48e1";
const INSTANCE_B = "68759604-4d15-45d7-80ba-e2909c06b2f6";

function makeEnv(): ServerEnv {
  return {
    agentBackendMode: "state",
    agentModel: "test-model",
    port: 0,
    version: "test",
    webOrigin: "http://localhost:3000",
  } as ServerEnv;
}

function mausbotBundle(): BundledBundle {
  const bundles = loadBundledBundles(PLUGINS_DIR, 22, { warn: () => {} });
  const bundle = bundles.find((item) => item.name === "kenfutwork-mausbot");
  if (!bundle) throw new Error("自带插件列表缺少 kenfutwork-mausbot");
  return bundle;
}

interface Fixture {
  kernel: KernelHandle;
  service: PluginRegistryService;
  store: PersistentPluginStorage;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(): Promise<Fixture> {
  const pluginsDir = await mkdtemp(path.join(tmpdir(), "kenfutwork-mausbot-"));
  cleanups.push(() => rm(pluginsDir, { recursive: true, force: true }));
  const kernel = composePlugins(makeEnv(), []);
  cleanups.push(async () => {
    kernel.dispose();
  });
  const store = createPersistentPluginStorage(
    path.join(pluginsDir, "storage.json"),
  );
  const service = createPluginRegistryService({
    pluginsDir,
    tools: kernel.get("tools"),
    subscribe: () => () => {},
    hostNodeMajor: 22,
    builtinCatalog: [],
    bundledBundles: [mausbotBundle()],
    storage: store.storage,
  });
  cleanups.push(() => service.shutdown());
  return { kernel, service, store };
}

async function installMausbot(service: PluginRegistryService) {
  const { installed } = await service.install({
    builtin: "kenfutwork-mausbot",
    allowLifecycleScripts: false,
  });
  return installed;
}

async function dispatch(
  service: PluginRegistryService,
  pluginId: string,
  request: {
    method?: "GET" | "POST";
    path: string;
    body?: unknown;
    instanceId?: string;
    isAuthenticated?: boolean;
  },
) {
  return service.dispatchRoute({
    pluginId,
    method: request.method ?? "GET",
    path: request.path,
    query: {},
    body: request.body ?? null,
    headers: {},
    isAuthenticated: request.isAuthenticated ?? true,
    ...(request.instanceId ? { instanceId: request.instanceId } : {}),
  });
}

function bodyOf<T>(result: { body?: unknown } | undefined): T {
  return (result?.body ?? {}) as T;
}

describe("MausBot 插件 bundle", () => {
  it("过门禁安装：清单 ui 数组、MCP 贡献与随包技能齐全", async () => {
    const bundle = mausbotBundle();
    expect(bundle.report.compatible).toBe(true);
    expect(bundle.manifest).toMatchObject({
      name: "kenfutwork-mausbot",
      title: "MausBot 团队",
      category: "工具与集成",
      scope: "shared",
      assets: true,
      icon: "assets/icon.svg",
      ui: [
        {
          id: "mausbot",
          title: "MausBot 团队",
          slot: "sidebar",
          url: "assets/panel.html",
          icon: "assets/icon.svg",
        },
      ],
    });

    const skills = readBundleSkills(bundle.files);
    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "mausbot-team",
      relativePath: "skills/mausbot-team/SKILL.md",
    });
    expect(skills[0]?.content).toContain("mcp__mausbot__");
    expect(skills[0]?.content).toContain("list_bots");

    const { kernel, service } = await fixture();
    const installed = await installMausbot(service);
    expect(installed.name).toBe("kenfutwork-mausbot");

    const [server] = await service.listMcpServers();
    expect(server).toMatchObject({
      pluginId: installed.id,
      name: "mausbot",
      kind: "stdio",
      command: "npx",
      args: ["-y", "openmausbot@0.1.187", "mcp"],
      enabled: true,
    });
    expect(server?.env).toEqual({
      // biome-ignore lint/suspicious/noTemplateCurlyInString: 断言清单保留待宿主解析的存储引用
      OPENMAUSBOT_TOKEN: "${plugin_storage.openmausbotToken}",
      OPENMAUSBOT_URL: "http://127.0.0.1:8799",
    });

    const market = (await service.list()).find(
      (entry) => entry.id === installed.id,
    );
    expect(market?.ui).toEqual([
      {
        id: "mausbot",
        title: "MausBot 团队",
        slot: "sidebar",
        url: "assets/panel.html",
        icon: "assets/icon.svg",
        configurable: false,
      },
    ]);
    expect(kernel.get("tools").list()).toEqual([]);
  });

  it("静态资源经 assets 口径读取面板与图标；停用后面板不再开放", async () => {
    const { service } = await fixture();
    const installed = await installMausbot(service);

    const panel = await service.readAsset({
      pluginId: installed.id,
      relativePath: "panel.html",
    });
    expect(panel?.contentType).toContain("text/html");
    const html = panel?.content.toString("utf8") ?? "";
    expect(html).toContain("MausBot 团队");
    expect(html).toContain("/api/mcp/servers");
    expect(html).not.toContain("openmausbotToken");

    const icon = await service.readAsset({
      pluginId: installed.id,
      relativePath: "icon.svg",
    });
    expect(icon?.contentType).toContain("image/svg+xml");
    expect(
      await service.readAsset({
        pluginId: installed.id,
        relativePath: "../package.json",
      }),
    ).toBeUndefined();

    await service.setEnabled(installed.id, false);
    expect(
      await service.readAsset({
        pluginId: installed.id,
        relativePath: "panel.html",
      }),
    ).toBeUndefined();
  });

  it("令牌私有路由：未登录拒绝、只写不读、按实例隔离", async () => {
    const { service, store } = await fixture();
    const installed = await installMausbot(service);

    const anonymous = await dispatch(service, installed.id, {
      path: "state",
      instanceId: INSTANCE_A,
      isAuthenticated: false,
    });
    expect(anonymous?.status).toBe(401);

    const initial = await dispatch(service, installed.id, {
      path: "state",
      instanceId: INSTANCE_A,
    });
    expect(initial?.status).toBe(200);
    expect(bodyOf<{ hasToken: boolean }>(initial)).toEqual({
      hasToken: false,
    });

    const blank = await dispatch(service, installed.id, {
      method: "POST",
      path: "token",
      body: { token: "   " },
      instanceId: INSTANCE_A,
    });
    expect(blank?.status).toBe(400);
    expect(bodyOf<{ code: string }>(blank).code).toBe("invalid_token");

    const malformed = await dispatch(service, installed.id, {
      method: "POST",
      path: "token",
      body: { token: 42 },
      instanceId: INSTANCE_A,
    });
    expect(malformed?.status).toBe(400);

    const saved = await dispatch(service, installed.id, {
      method: "POST",
      path: "token",
      body: { token: "  secret-token-A  " },
      instanceId: INSTANCE_A,
    });
    expect(saved?.status).toBe(200);
    expect(bodyOf<{ hasToken: boolean }>(saved)).toEqual({ hasToken: true });
    expect(JSON.stringify(saved)).not.toContain("secret-token");

    expect(
      bodyOf<{ hasToken: boolean }>(
        await dispatch(service, installed.id, {
          path: "state",
          instanceId: INSTANCE_A,
        }),
      ),
    ).toEqual({ hasToken: true });
    expect(
      bodyOf<{ hasToken: boolean }>(
        await dispatch(service, installed.id, {
          path: "state",
          instanceId: INSTANCE_B,
        }),
      ),
    ).toEqual({ hasToken: false });

    expect(
      await service.readPluginStorageValue({
        pluginId: installed.id,
        instanceId: INSTANCE_A,
        key: "openmausbotToken",
      }),
    ).toBe("secret-token-A");
    expect(
      await service.readPluginStorageValue({
        pluginId: installed.id,
        instanceId: INSTANCE_B,
        key: "openmausbotToken",
      }),
    ).toBeNull();
    await expect(
      service.readPluginStorageValue({
        pluginId: installed.id,
        instanceId: " ",
        key: "openmausbotToken",
      }),
    ).rejects.toThrow(/instanceId/);

    const cleared = await dispatch(service, installed.id, {
      method: "POST",
      path: "clear-token",
      body: {},
      instanceId: INSTANCE_A,
    });
    expect(cleared?.status).toBe(200);
    expect(bodyOf<{ hasToken: boolean }>(cleared)).toEqual({
      hasToken: false,
    });
    expect(
      await service.readPluginStorageValue({
        pluginId: installed.id,
        instanceId: INSTANCE_A,
        key: "openmausbotToken",
      }),
    ).toBeNull();

    // 再次保存后卸载：停用只收回贡献，卸载清空插件存储
    await dispatch(service, installed.id, {
      method: "POST",
      path: "token",
      body: { token: "secret-token-B" },
      instanceId: INSTANCE_A,
    });
    await service.setEnabled(installed.id, false);
    expect(await service.listMcpServers()).toEqual([]);
    await service.uninstall(installed.id);
    expect(store.purged).toContain(installed.id);
    expect(
      await service.readPluginStorageValue({
        pluginId: installed.id,
        instanceId: INSTANCE_A,
        key: "openmausbotToken",
      }),
    ).toBeNull();
  });
});
