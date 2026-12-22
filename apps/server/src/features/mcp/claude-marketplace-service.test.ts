import { describe, expect, it } from "vitest";
import { createClaudeMarketplaceService } from "./claude-marketplace-service.js";

/**
 * 文件来源替身：按 URL 里的「仓库/版本/路径」只取路径部分查表，记录读取次数。
 * 只替身「网络读取」这一层，解析、换算、缓存、进度都是真实实现。
 */
function fileSource(files: Record<string, string | "404" | "error">) {
  const reads: string[] = [];
  return {
    reads,
    async fetchFile(url: string) {
      reads.push(url);
      if (url in files) {
        const direct = files[url] ?? "404";
        if (direct === "error") throw new Error("网络中断");
        return direct === "404" ? null : direct;
      }
      // https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path...>
      const rest = url.replace(/^https:\/\/raw\.githubusercontent\.com\//u, "");
      const parts = rest.split("/");
      const relative = parts.slice(3).join("/");
      const found = files[relative] ?? "404";
      if (found === "error") throw new Error("网络中断");
      return found === "404" ? null : found;
    },
  };
}

const MARKETPLACE = JSON.stringify({
  name: "claude-plugins-official",
  owner: { name: "Anthropic" },
  plugins: [
    {
      name: "neon",
      description: "Neon 数据库",
      category: "database",
      source: "./plugins/neon",
    },
    {
      name: "convex",
      description: "Convex 后端",
      author: { name: "Convex" },
      source: {
        source: "git-subdir",
        url: "https://github.com/get-convex/convex-backend-skill.git",
        path: "plugins/convex",
        sha: "6ca54f6e2e7582812187b8a5a4783fb4dff52692",
      },
    },
    {
      name: "broken",
      description: "读不到",
      source: {
        source: "url",
        url: "https://github.com/broken/repo.git",
        sha: "ffffffffffffffffffffffffffffffffffffffff",
      },
    },
  ],
});

const NEON_MCP = JSON.stringify({
  mcpServers: {
    neon: { type: "http", url: "https://mcp.neon.tech/mcp" },
  },
});

const CONVEX_PLUGIN = JSON.stringify({
  name: "convex",
  mcpServers: {
    convex: { command: "npx", args: ["-y", "convex-mcp"] },
  },
});

function serviceWith(
  options: {
    files?: Record<string, string | "404" | "error">;
    limits?: { timeoutMs: number; maxBytes: number; concurrency: number };
    ttlMs?: number;
    now?: () => number;
    readSources?: () => Promise<readonly string[]>;
    loadPersistedCache?: () => Promise<string | null>;
    savePersistedCache?: (raw: string) => Promise<void>;
    fetchFile?: (
      url: string,
      limits: { timeoutMs: number; maxBytes: number },
    ) => Promise<string | null>;
  } = {},
) {
  const source = fileSource(
    options.files ?? {
      ".claude-plugin/marketplace.json": MARKETPLACE,
      "plugins/neon/.mcp.json": NEON_MCP,
      "plugins/convex/.claude-plugin/plugin.json": CONVEX_PLUGIN,
    },
  );
  const now = options.now ?? (() => Date.now());
  const service = createClaudeMarketplaceService({
    fetchFile: options.fetchFile ?? source.fetchFile,
    readLimits: async () =>
      options.limits ?? {
        timeoutMs: 15_000,
        maxBytes: 2_097_152,
        concurrency: 4,
      },
    readCacheTtlMs: async () => options.ttlMs ?? 60_000,
    ...(options.readSources ? { readSources: options.readSources } : {}),
    ...(options.loadPersistedCache
      ? { loadPersistedCache: options.loadPersistedCache }
      : {}),
    ...(options.savePersistedCache
      ? { savePersistedCache: options.savePersistedCache }
      : {}),
    now,
  });
  return { service, source };
}

/**
 * 等后台读取跑完（真实 promise 链，不用假计时器）。
 * 首次读取看 state 离开 loading；刷新时 state 一直是 ready，看 refreshing 落下。
 */
async function settle(service: ReturnType<typeof serviceWith>["service"]) {
  for (let index = 0; index < 400; index += 1) {
    const snapshot = service.read();
    if (snapshot.state !== "loading" && !snapshot.refreshing) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return service.read();
}

describe("Claude 市场读取服务", () => {
  it("首次读取立即返回 loading，读完是完整结果", async () => {
    const { service, source } = serviceWith();
    const first = service.read();
    expect(first.state).toBe("loading");
    expect(first.servers).toEqual([]);
    const done = await settle(service);
    expect(done.state).toBe("ready");
    expect(done.total).toBe(3);
    expect(done.checked).toBe(3);
    expect(done.marketplace).toEqual({
      name: "claude-plugins-official",
      owner: "Anthropic",
    });
    expect(done.servers.map((server) => server.id)).toEqual([
      "convex:convex",
      "neon:neon",
    ]);
    // broken 只是没有 MCP 声明（两个文件都 404），不算读取失败
    expect(done.unreadable).toBe(0);
    expect(done.completedAt).not.toBeNull();
    // 三个插件 + 市场清单：neon 读 .mcp.json（plugin.json 404），convex 读 .mcp.json(404)+plugin.json
    expect(source.reads.length).toBeGreaterThanOrEqual(6);
    service.shutdown();
  });

  it("缓存期内不重读，过期后重读；读完才替换（刷新期间给旧结果）", async () => {
    let clock = 1_000_000;
    const { service, source } = serviceWith({ now: () => clock, ttlMs: 1_000 });
    await settle(service);
    const readsAfterFirst = source.reads.length;

    clock += 500;
    service.read();
    expect(source.reads.length).toBe(readsAfterFirst);

    clock += 1_000; // 超过 1 秒
    const stale = service.read();
    expect(stale.state).toBe("ready");
    expect(stale.servers).toHaveLength(2);
    expect(stale.refreshing).toBe(true);
    await settle(service);
    expect(source.reads.length).toBeGreaterThan(readsAfterFirst);
    service.shutdown();
  });

  it("refresh 强制重读，不依赖缓存时间", async () => {
    const { service, source } = serviceWith({ ttlMs: 86_400_000 });
    await settle(service);
    const before = source.reads.length;
    service.refresh();
    await settle(service);
    expect(source.reads.length).toBeGreaterThan(before);
    service.shutdown();
  });

  it("市场清单读不到：state=failed 并给原因；短时间轮询不重复打上游", async () => {
    let clock = 1_000_000;
    const { service, source } = serviceWith({
      files: { ".claude-plugin/marketplace.json": "error" },
      now: () => clock,
    });
    const failed = await settle(service);
    expect(failed.state).toBe("failed");
    expect(failed.message).toContain("网络中断");
    const attempts = source.reads.length;
    clock += 1_000;
    service.read();
    expect(source.reads.length).toBe(attempts);
    service.shutdown();
  });

  it("单个插件读取失败不影响其余结果，只计入 unreadable", async () => {
    const { service } = serviceWith({
      files: {
        ".claude-plugin/marketplace.json": MARKETPLACE,
        "plugins/neon/.mcp.json": NEON_MCP,
        "plugins/convex/.claude-plugin/plugin.json": "error",
      },
    });
    const done = await settle(service);
    expect(done.state).toBe("ready");
    expect(done.servers.map((server) => server.id)).toEqual(["neon:neon"]);
    expect(done.unreadable).toBe(1);
    expect(done.unreadablePlugins.map((entry) => entry.plugin)).toEqual([
      "convex",
    ]);
    service.shutdown();
  });

  it("find 能取回模板，不在结果里时给可读原因", async () => {
    const { service } = serviceWith();
    await settle(service);
    const found = service.find("neon:neon");
    expect(found.view).toMatchObject({
      id: "neon:neon",
      kind: "http",
      addable: true,
      plugin: "neon",
    });
    expect(found.template?.url).toBe("https://mcp.neon.tech/mcp");
    expect(() => service.find("缺:缺")).toThrow(/不在当前市场结果里/);
    service.shutdown();
  });

  it("读到的服务里，不可添加的也保留在快照里（带原因）", async () => {
    const { service } = serviceWith({
      files: {
        ".claude-plugin/marketplace.json": JSON.stringify({
          name: "m",
          owner: { name: "o" },
          plugins: [{ name: "p", source: "./plugins/p" }],
        }),
        "plugins/p/.mcp.json": JSON.stringify({
          mcpServers: {
            remote: {
              type: "http",
              url: "https://a/mcp",
              oauth: { clientId: "x" },
            },
            local: { command: "npx", args: ["-y", "x"] },
          },
        }),
      },
    });
    const done = await settle(service);
    expect(done.servers.map((server) => server.serverName).sort()).toEqual([
      "local",
      "remote",
    ]);
    expect(
      done.servers.find((server) => server.serverName === "remote"),
    ).toMatchObject({
      addable: false,
      unsupportedReason: "要登录授权才能连接",
    });
    service.shutdown();
  });

  it("自定义 MCP 市场清单并入服务列表，读取失败的来源只计入 unreadable", async () => {
    const customUrl = "https://market.example.com/mcp-market.json";
    const badUrl = "https://market.example.com/missing.json";
    const searchVariable = "$" + "{SEARCH_KEY}";
    const searchUrl = `https://search.example.com/mcp?key=${searchVariable}`;
    const customManifest = JSON.stringify({
      name: "团队市场",
      description: "团队内部服务",
      mcpServers: {
        search: {
          type: "http",
          url: searchUrl,
        },
      },
    });
    const { service } = serviceWith({
      files: {
        ".claude-plugin/marketplace.json": MARKETPLACE,
        "plugins/neon/.mcp.json": NEON_MCP,
        "plugins/convex/.claude-plugin/plugin.json": CONVEX_PLUGIN,
        [customUrl]: customManifest,
      },
      readSources: async () => [customUrl, badUrl],
    });
    const done = await settle(service);
    expect(done.state).toBe("ready");
    expect(done.total).toBe(5);
    expect(done.checked).toBe(5);
    expect(done.unreadable).toBe(1);
    const customId = "custom:0:团队市场:search";
    expect(done.servers.find((server) => server.id === customId)).toMatchObject(
      {
        serverName: "search",
        plugin: "团队市场",
        pluginTitle: "团队市场",
        description: "团队内部服务",
        kind: "http",
        addable: true,
      },
    );
    const found = service.find(customId);
    expect(found.template?.url).toBe(searchUrl);
    expect(found.view.inputs).toEqual([
      expect.objectContaining({ name: "SEARCH_KEY", required: true }),
    ]);
    expect(done.unreadablePlugins.map((entry) => entry.plugin)).toContain(
      badUrl,
    );
    service.shutdown();
  });

  it("读取中收到 refresh 会在当前读取结束后再读一次，拿到新添加的来源", async () => {
    const customUrl = "https://market.example.com/new.json";
    let sourceCalls = 0;
    let finishFirstSources: (urls: readonly string[]) => void = () => {};
    const firstSources = new Promise<readonly string[]>((resolve) => {
      finishFirstSources = resolve;
    });
    const { service } = serviceWith({
      files: {
        ".claude-plugin/marketplace.json": MARKETPLACE,
        "plugins/neon/.mcp.json": NEON_MCP,
        "plugins/convex/.claude-plugin/plugin.json": CONVEX_PLUGIN,
        [customUrl]: JSON.stringify({
          mcpServers: {
            added: { type: "http", url: "https://added.example.com/mcp" },
          },
        }),
      },
      readSources: async () => {
        sourceCalls += 1;
        return sourceCalls === 1 ? firstSources : [customUrl];
      },
    });
    service.read();
    for (let index = 0; index < 100 && sourceCalls === 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(sourceCalls).toBe(1);
    service.refresh();
    finishFirstSources([]);
    const done = await settle(service);
    expect(sourceCalls).toBe(2);
    expect(done.servers.map((server) => server.id)).toContain(
      "custom:0:market.example.com:added",
    );
    service.shutdown();
  });

  it("读取中只按固定顺序追加条目，后完成的前置插件不会让列表重排", async () => {
    const marketplace = JSON.stringify({
      name: "stable-market",
      owner: { name: "Tester" },
      plugins: [
        { name: "z-late", source: "./plugins/z-late" },
        { name: "a-fast", source: "./plugins/a-fast" },
        { name: "m-mid", source: "./plugins/m-mid" },
      ],
    });
    const mcpFor = (name: string) =>
      JSON.stringify({
        mcpServers: {
          [name]: { type: "http", url: `https://${name}.example.com/mcp` },
        },
      });
    const inner = fileSource({
      ".claude-plugin/marketplace.json": marketplace,
      "plugins/a-fast/.mcp.json": mcpFor("a-fast"),
      "plugins/m-mid/.mcp.json": mcpFor("m-mid"),
      "plugins/z-late/.mcp.json": mcpFor("z-late"),
    });
    let releaseMid: () => void = () => {};
    const midGate = new Promise<void>((resolve) => {
      releaseMid = resolve;
    });
    const { service } = serviceWith({
      files: {},
      fetchFile: async (url) => {
        if (url.includes("/plugins/m-mid/")) await midGate;
        return inner.fetchFile(url);
      },
    });
    service.read();
    for (let index = 0; index < 100; index += 1) {
      const current = service.read();
      if (current.servers.some((server) => server.id === "a-fast:a-fast"))
        break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    // 中位插件还没读完时，后面的 z-late 必须等待，快照里只能有已确认的前缀。
    await new Promise((resolve) => setTimeout(resolve, 10));
    const partial = service.read();
    expect(partial.state).toBe("loading");
    expect(partial.servers.map((server) => server.id)).toEqual([
      "a-fast:a-fast",
    ]);
    releaseMid();
    const done = await settle(service);
    expect(done.servers.map((server) => server.id)).toEqual([
      "a-fast:a-fast",
      "m-mid:m-mid",
      "z-late:z-late",
    ]);
    service.shutdown();
  });

  it("完整结果写入持久缓存，重启后直接返回缓存且保留搜索与模板", async () => {
    const variableUrl = `https://v.example.com/mcp?key=${"$" + "{V_KEY}"}`;
    const files = {
      ".claude-plugin/marketplace.json": JSON.stringify({
        name: "cache-market",
        owner: { name: "Tester" },
        plugins: [{ name: "varplugin", source: "./plugins/varplugin" }],
      }),
      "plugins/varplugin/.mcp.json": JSON.stringify({
        mcpServers: {
          v: { type: "http", url: variableUrl },
          local: { command: "npx", args: ["-y", "var-mcp"] },
        },
      }),
    };
    let saved: string | null = null;
    const writes: string[] = [];
    const firstWith = serviceWith({
      files,
      savePersistedCache: async (raw) => {
        saved = raw;
        writes.push(raw);
      },
    });
    await settle(firstWith.service);
    expect(writes).toHaveLength(1);
    firstWith.service.shutdown();
    const cached = saved as string | null;
    expect(cached).toContain("varplugin:v");

    const secondWith = serviceWith({
      files: {},
      loadPersistedCache: async () => cached,
      savePersistedCache: async () => {
        throw new Error("缓存仍新鲜时不应重写");
      },
    });
    await secondWith.service.ready();
    const snapshot = secondWith.service.read();
    expect(snapshot.state).toBe("ready");
    expect(snapshot.servers.map((server) => server.id)).toEqual([
      "varplugin:local",
      "varplugin:v",
    ]);
    const found = secondWith.service.find("varplugin:v");
    expect(found.template?.url).toBe(variableUrl);
    expect(found.view.inputs).toEqual([
      expect.objectContaining({ name: "V_KEY", required: true }),
    ]);
    const local = secondWith.service.find("varplugin:local");
    expect(local.template?.command).toBe("npx");
    expect(local.template?.args).toEqual(["-y", "var-mcp"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondWith.source.reads).toEqual([]);
    secondWith.service.shutdown();
  });

  it("自定义来源变化后不复用旧缓存，重新读取当前来源", async () => {
    let saved: string | null = null;
    const firstWith = serviceWith({
      savePersistedCache: async (raw) => {
        saved = raw;
      },
    });
    await settle(firstWith.service);
    firstWith.service.shutdown();
    const customUrl = "https://market.example.com/new.json";
    const secondWith = serviceWith({
      files: {
        ".claude-plugin/marketplace.json": MARKETPLACE,
        "plugins/neon/.mcp.json": NEON_MCP,
        "plugins/convex/.claude-plugin/plugin.json": CONVEX_PLUGIN,
        [customUrl]: JSON.stringify({
          name: "NewMarket",
          mcpServers: {
            fresh: { type: "http", url: "https://fresh.example.com/mcp" },
          },
        }),
      },
      readSources: async () => [customUrl],
      loadPersistedCache: async () => saved,
    });
    await secondWith.service.ready();
    expect(secondWith.service.read().state).toBe("loading");
    const done = await settle(secondWith.service);
    expect(done.servers.map((server) => server.id)).toContain(
      "custom:0:NewMarket:fresh",
    );
    secondWith.service.shutdown();
  });

  it("损坏的缓存被忽略；过期缓存先返回旧结果并在后台刷新", async () => {
    let clock = 1_000_000;
    let saved: string | null = null;
    const firstWith = serviceWith({
      now: () => clock,
      ttlMs: 60_000,
      savePersistedCache: async (raw) => {
        saved = raw;
      },
    });
    await settle(firstWith.service);
    firstWith.service.shutdown();

    clock += 120_000;
    const staleWith = serviceWith({
      now: () => clock,
      ttlMs: 60_000,
      loadPersistedCache: async () => saved,
    });
    await staleWith.service.ready();
    const before = staleWith.service.read();
    expect(before.state).toBe("ready");
    expect(before.refreshing).toBe(true);
    expect(before.servers).toHaveLength(2);
    const done = await settle(staleWith.service);
    expect(done.refreshing).toBe(false);
    expect(staleWith.source.reads.length).toBeGreaterThan(0);
    staleWith.service.shutdown();

    const brokenWith = serviceWith({
      loadPersistedCache: async () => "{broken",
    });
    await brokenWith.service.ready();
    expect(brokenWith.service.read().state).toBe("loading");
    const recovered = await settle(brokenWith.service);
    expect(recovered.state).toBe("ready");
    expect(recovered.servers).toHaveLength(2);
    brokenWith.service.shutdown();
  });

  it("shutdown 后不再发起读取", async () => {
    const { service, source } = serviceWith();
    service.shutdown();
    service.read();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(source.reads).toEqual([]);
  });
});
