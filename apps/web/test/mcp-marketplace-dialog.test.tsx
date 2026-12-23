import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  HostMcpMarketplaceServer,
  HostMcpMarketplaceSnapshot,
  IPlatformService,
} from "@zcode/shared";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import { McpMarketplaceDialog } from "@zui/settings/McpMarketplaceDialog";
import { afterEach, describe, expect, it, vi } from "vitest";

type McpMarketplace = NonNullable<IPlatformService["mcpMarketplace"]>;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

function makeServer(index: number): HostMcpMarketplaceServer {
  return {
    id: `plugin-${index}:srv-${index}`,
    serverName: `srv-${index}`,
    suggestedName: `srv-${index}`,
    plugin: `plugin-${index}`,
    pluginTitle: `Plugin ${index}`,
    description: `Description for server ${index}`,
    author: "Anthropic",
    category: index % 2 === 0 ? "database" : "dev",
    homepage: null,
    kind: index % 2 === 0 ? "http" : "stdio",
    summary: `https://srv-${index}.example.com/mcp`,
    inputs: [],
    addable: true,
    unsupportedReason: null,
  };
}

function makeSnapshot(
  overrides: Partial<HostMcpMarketplaceSnapshot> = {},
): HostMcpMarketplaceSnapshot {
  return {
    marketplace: { name: "claude-plugins-official", owner: "Anthropic" },
    state: "ready",
    refreshing: false,
    checked: 0,
    total: 0,
    unreadable: 0,
    completedAt: 1_700_000_000_000,
    servers: [],
    message: null,
    ...overrides,
  };
}

function createMarketplaceStub(read: McpMarketplace["read"]): McpMarketplace {
  return {
    read,
    add: async () => ({ status: "added" }),
  };
}

describe("McpMarketplaceDialog 优化交互", () => {
  it("多页数据支持页码折叠、上一页/下一页、跳页、滚动回顶与搜索重置页码", async () => {
    const servers = Array.from({ length: 165 }, (_, index) =>
      makeServer(index + 1),
    );
    const marketplace = createMarketplaceStub(async () =>
      makeSnapshot({
        checked: servers.length,
        total: servers.length,
        servers,
      }),
    );
    const scrollToSpy = vi.fn();
    Element.prototype.scrollTo = scrollToSpy;

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    expect(screen.getAllByTestId("mcp-marketplace-item")).toHaveLength(20);
    expect(screen.getByTestId("mcp-marketplace-page-summary").textContent).toBe(
      "第 1-20 项，共 165 项",
    );
    expect(
      (screen.getByRole("button", { name: "上一页" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // 超过 7 页（9 页）时首页折叠为 1 2 3 4 … 9
    expect(
      screen
        .getAllByRole("button", { name: /^第 \d+ 页$/ })
        .map((button) => button.textContent),
    ).toEqual(["1", "2", "3", "4", "9"]);

    // 跳到第 9 页（末页），页码折叠为 1 … 6 7 8 9
    fireEvent.click(screen.getByRole("button", { name: "第 9 页" }));
    await screen.findByText("srv-165");
    expect(screen.getAllByTestId("mcp-marketplace-item")).toHaveLength(5);
    expect(screen.getByTestId("mcp-marketplace-page-summary").textContent).toBe(
      "第 161-165 项，共 165 项",
    );
    expect(
      (screen.getByRole("button", { name: "下一页" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      screen
        .getAllByRole("button", { name: /^第 \d+ 页$/ })
        .map((button) => button.textContent),
    ).toEqual(["1", "6", "7", "8", "9"]);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 });

    // 上一页回到第 8 页，再跳第 6 页 → 第 5 页验证中间页双侧折叠 1 … 4 5 6 … 9
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    await screen.findByText("srv-141");
    expect(screen.getByTestId("mcp-marketplace-page-summary").textContent).toBe(
      "第 141-160 项，共 165 项",
    );

    fireEvent.click(screen.getByRole("button", { name: "第 6 页" }));
    await screen.findByText("srv-101");
    fireEvent.click(screen.getByRole("button", { name: "第 5 页" }));
    await screen.findByText("srv-81");
    expect(
      screen
        .getAllByRole("button", { name: /^第 \d+ 页$/ })
        .map((button) => button.textContent),
    ).toEqual(["1", "4", "5", "6", "9"]);

    // 搜索关键词后自动重置回第 1 页，仅剩 1 页时保留范围摘要与每页条数选择器、隐藏翻页按钮
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "srv-16" },
    });
    await waitFor(() => {
      expect(screen.getByText("srv-16")).toBeTruthy();
      expect(
        screen.getByTestId("mcp-marketplace-page-summary").textContent,
      ).toBe("第 1-7 项，共 7 项");
      expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    });
  });

  it("增量加载时转圈位于列表底部不顶动顶部条目，且头部刷新按钮旋转禁用", async () => {
    const marketplace = createMarketplaceStub(async () =>
      makeSnapshot({
        state: "loading",
        checked: 2,
        total: 10,
        completedAt: null,
        servers: [makeServer(1), makeServer(2)],
      }),
    );

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    const list = screen.getByRole("list");
    const status = screen.getByRole("status");
    // status 转圈在 <ul> 之后（底部），不在顶部挤动列表
    expect(
      list.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(status.textContent).toBe("");
    expect(status.querySelector("svg.animate-spin")).not.toBeNull();

    const refreshButton = screen.getByRole("button", {
      name: "重新读取市场",
    }) as HTMLButtonElement;
    expect(refreshButton.disabled).toBe(true);
    expect(refreshButton.querySelector("svg.animate-spin")).not.toBeNull();
  });

  it("读取失败点击重试立刻切回加载转圈，恢复后显示服务列表", async () => {
    let attempt = 0;
    let resolveRetry: (snapshot: HostMcpMarketplaceSnapshot) => void = () => {};
    const marketplace = createMarketplaceStub(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("network down");
      return new Promise<HostMcpMarketplaceSnapshot>((resolve) => {
        resolveRetry = resolve;
      });
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("MCP 市场暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    // 点重试瞬间即切入转圈，不停留在错误画面
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByText("MCP 市场暂不可用")).toBeNull();

    await act(async () => {
      resolveRetry(makeSnapshot({ servers: [makeServer(1)] }));
    });
    await screen.findByText("srv-1");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("关闭后重新打开弹窗直接展示缓存快照，避免二次打开空屏转圈", async () => {
    let callCount = 0;
    let resolveSecondRead: (snapshot: HostMcpMarketplaceSnapshot) => void =
      () => {};
    const marketplace = createMarketplaceStub(async () => {
      callCount += 1;
      if (callCount === 1) {
        return makeSnapshot({ servers: [makeServer(1)] });
      }
      return new Promise<HostMcpMarketplaceSnapshot>((resolve) => {
        resolveSecondRead = resolve;
      });
    });

    const { rerender } = render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    // 关闭弹窗
    rerender(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open={false}
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    // 重新打开：第二次 read 尚未返回时就已立即展示缓存的 srv-1
    rerender(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    expect(screen.getByText("srv-1")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    await act(async () => {
      resolveSecondRead(
        makeSnapshot({ servers: [makeServer(1), makeServer(2)] }),
      );
    });
    await screen.findByText("srv-2");
  });

  it("空列表加载阶段按 400ms 高频轮询尽快出首批条目", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const marketplace = createMarketplaceStub(async () => {
      calls += 1;
      if (calls === 1) {
        return makeSnapshot({
          state: "loading",
          completedAt: null,
          servers: [],
        });
      }
      return makeSnapshot({
        state: "ready",
        servers: [makeServer(1)],
      });
    });

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    expect(screen.getByRole("status")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(calls).toBe(2);
    expect(screen.getByText("srv-1")).toBeTruthy();
  });

  it("支持切换每页条数（10/20/50/100）并持久化到 localStorage", async () => {
    const servers = Array.from({ length: 65 }, (_, index) =>
      makeServer(index + 1),
    );
    const marketplace = createMarketplaceStub(async () =>
      makeSnapshot({
        checked: servers.length,
        total: servers.length,
        servers,
      }),
    );

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    expect(screen.getAllByTestId("mcp-marketplace-item")).toHaveLength(20);
    const pageSizeSelect = screen.getByTestId("mcp-marketplace-page-size");
    fireEvent.click(pageSizeSelect);
    fireEvent.click(await screen.findByRole("option", { name: "每页 50 条" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("mcp-marketplace-item")).toHaveLength(50),
    );
    expect(screen.getByTestId("mcp-marketplace-page-summary").textContent).toBe(
      "第 1-50 项，共 65 项",
    );
    expect(localStorage.getItem("kfw:mcp-marketplace-page-size")).toBe("50");

    // 切到 100 条/页后只剩 1 页，仍保留底部分页栏以便随时改回
    fireEvent.click(pageSizeSelect);
    fireEvent.click(await screen.findByRole("option", { name: "每页 100 条" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("mcp-marketplace-item")).toHaveLength(65),
    );
    expect(screen.getByTestId("mcp-marketplace-page-summary").textContent).toBe(
      "第 1-65 项，共 65 项",
    );
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  });

  it("支持多市场源切换、来源标签展示、失败源原因提示以及就近管理市场源", async () => {
    const read = vi.fn(async () =>
      makeSnapshot({
        sources: [
          {
            id: "official",
            name: "claude-plugins-official",
            kind: "official",
            url: null,
            state: "ready",
            count: 1,
            message: null,
          },
          {
            id: "custom:0",
            name: "团队市场",
            kind: "custom",
            url: "https://team.example.com/mcp.json",
            state: "ready",
            count: 1,
            message: null,
          },
          {
            id: "custom:1",
            name: "故障市场",
            kind: "custom",
            url: "https://bad.example.com/mcp.json",
            state: "failed",
            count: 0,
            message: "HTTP 502 上游故障",
          },
        ],
        servers: [
          {
            ...makeServer(1),
            sourceId: "official",
            sourceName: "claude-plugins-official",
          },
          {
            ...makeServer(2),
            id: "custom:0:团队市场:srv-2",
            serverName: "team-mcp",
            suggestedName: "team-mcp",
            plugin: "团队市场",
            pluginTitle: "团队市场",
            sourceId: "custom:0",
            sourceName: "团队市场",
            addable: false,
            unsupportedReason: "要登录授权才能连接",
          },
        ],
      }),
    );
    const listSources = vi.fn(async () => [
      "https://team.example.com/mcp.json",
    ]);
    const addSource = vi.fn(async ({ url }: { url: string }) => [
      "https://team.example.com/mcp.json",
      url,
    ]);
    const marketplace: McpMarketplace = {
      read,
      add: async () => ({ status: "added" }),
      marketSources: {
        list: listSources,
        add: addSource,
        remove: async () => [],
      },
    };

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    expect(screen.getByText("team-mcp")).toBeTruthy();
    // 不可添加条目显示「暂不支持」保持右侧操作列对齐
    expect(screen.getByText("暂不支持")).toBeTruthy();

    // 市场源切换 pill 只显示名称（无数量与地球图标），且市场内不再放管理市场源按钮
    expect(screen.queryByTestId("mcp-marketplace-manage-sources")).toBeNull();
    expect(
      screen.getByTestId("mcp-marketplace-source-pill-all").textContent,
    ).toBe("全部");
    expect(
      screen
        .getByTestId("mcp-marketplace-source-pill-all")
        .querySelector("svg"),
    ).toBeNull();
    expect(
      screen.getByTestId("mcp-marketplace-source-pill-custom:0").textContent,
    ).toBe("团队市场");

    // 切到「团队市场」只显示 team-mcp
    fireEvent.click(screen.getByTestId("mcp-marketplace-source-pill-custom:0"));
    await waitFor(() => {
      expect(screen.getByText("team-mcp")).toBeTruthy();
      expect(screen.queryByText("srv-1")).toBeNull();
    });

    // 切到失败市场源显示具体错误原因
    fireEvent.click(screen.getByTestId("mcp-marketplace-source-pill-custom:1"));
    await screen.findByText("HTTP 502 上游故障");
    expect(read).toHaveBeenCalledTimes(1);
    expect(addSource).not.toHaveBeenCalled();
  });

  it("支持切换到官方 MCP 注册表源并直接添加 stdio 服务", async () => {
    const searchRegistry = vi.fn(async () => ({
      servers: [
        {
          name: "io.modelcontextprotocol/filesystem",
          description: "本地文件系统工具",
          version: "1.0.0",
          repositoryUrl: "https://github.com/modelcontextprotocol/servers",
          kind: "stdio" as const,
          installable: true,
          unsupportedReason: null,
          suggestedCommand: "npx",
          suggestedArgs: ["-y", "@modelcontextprotocol/server-filesystem"],
          suggestedUrl: null,
          suggestedName: "filesystem",
        },
      ],
      count: 1,
    }));
    const addRegistryServer = vi.fn(async () => ({ status: "added" as const }));
    const marketplace = {
      ...createMarketplaceStub(async () =>
        makeSnapshot({ state: "ready", servers: [makeServer(1)] }),
      ),
      searchRegistry,
      addRegistryServer,
    };

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <McpMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedNames={new Set()}
          onAdded={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("srv-1");
    fireEvent.click(screen.getByTestId("mcp-marketplace-source-pill-registry"));
    await screen.findByText("io.modelcontextprotocol/filesystem");
    expect(searchRegistry).toHaveBeenCalledWith({ query: "", limit: 50 });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(addRegistryServer).toHaveBeenCalledWith({
        name: "filesystem",
        kind: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem"],
      }),
    );
  });
});
