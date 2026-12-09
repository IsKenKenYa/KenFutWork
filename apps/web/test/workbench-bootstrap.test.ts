import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSharedBootstrapSlice } from "../src/components/workbench/zcode/host/workbenchBootstrapShared";
import {
  fetchPluginInventory,
  invalidatePluginInventoryCache,
  PLUGIN_INVENTORY_CHANGED_EVENT,
} from "../src/lib/plugin-inventory";
import {
  fetchInstanceSettings,
  updateInstanceSettings,
} from "../src/lib/server-api";
import {
  invalidateBootstrapSlice,
  prefetchWorkbenchBootstrap,
  readBootstrapSlice,
  resetWorkbenchBootstrapCache,
} from "../src/lib/workbench-bootstrap";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetWorkbenchBootstrapCache();
  invalidatePluginInventoryCache();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetWorkbenchBootstrapCache();
  invalidatePluginInventoryCache();
});

describe("workbench bootstrap 首屏聚合缓存", () => {
  it("单次 /api/workbench/bootstrap 预热插件、设置、宿主状态与工作区，避免重复请求", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/workbench/bootstrap")) {
        return new Response(
          JSON.stringify({
            instance: {
              instanceId: "11111111-1111-4111-8111-111111111111",
              mode: "desktop",
              dataDir: "/tmp/kfw",
              listenAddress: "127.0.0.1:3001",
            },
            settings: {
              defaultModel: "deepseek/deepseek-chat",
              theme: "zai-dark",
            },
            plugins: [],
            voiceSettings: {
              mode: "transcribe",
              listen: null,
              think: null,
              speak: null,
              speakReplies: false,
            },
            flowStatus: {
              enabled: false,
              frontendUrl: null,
              reasons: ["未启用"],
            },
            workStatus: {
              enabled: true,
              registeredEditors: 2,
              reasons: [],
            },
            openDesignStatus: {
              enabled: true,
              frontendUrl: "http://127.0.0.1:3001",
              reasons: [],
            },
            workspaces: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          settings: {
            defaultModel: "deepseek/deepseek-chat",
            theme: "zai-light",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 并发触发预热与各子域读取：全程应只发 1 次 /api/workbench/bootstrap
    const [boot, plugins, settings, openDesign, voice, workspaces] =
      await Promise.all([
        prefetchWorkbenchBootstrap(),
        fetchPluginInventory(),
        fetchInstanceSettings(null),
        readSharedBootstrapSlice("openDesignStatus"),
        readSharedBootstrapSlice("voiceSettings", { consumeOnce: true }),
        readSharedBootstrapSlice("workspaces", { consumeOnce: true }),
      ]);

    expect(boot?.openDesignStatus?.enabled).toBe(true);
    expect(plugins).toEqual([]);
    expect(settings.settings.theme).toBe("zai-dark");
    expect(openDesign?.frontendUrl).toBe("http://127.0.0.1:3001");
    expect(voice?.mode).toBe("transcribe");
    expect(workspaces).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // consumeOnce 分片二次读取返回 null，确保后续刷新直连服务端
    expect(
      await readSharedBootstrapSlice("workspaces", { consumeOnce: true }),
    ).toBeNull();

    // 插件库存变更事件立即失效插件与三路宿主状态缓存
    window.dispatchEvent(new Event(PLUGIN_INVENTORY_CHANGED_EVENT));
    expect(await readBootstrapSlice("plugins")).toBeNull();
    expect(await readBootstrapSlice("flowStatus")).toBeNull();
    expect(await readBootstrapSlice("workStatus")).toBeNull();
    expect(await readBootstrapSlice("openDesignStatus")).toBeNull();

    // 更新设置会失效 settings 分片
    invalidateBootstrapSlice("settings");
    expect(await readBootstrapSlice("settings")).toBeNull();
    await updateInstanceSettings(null, { theme: "zai-light" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("当聚合端点返回 404 时静默返回 null，不影响独立接口回落", async () => {
    const fetchMock = vi.fn(
      async () => new Response("not found", { status: 404 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await prefetchWorkbenchBootstrap()).toBeNull();
    expect(await readBootstrapSlice("flowStatus")).toBeNull();
  });
});
