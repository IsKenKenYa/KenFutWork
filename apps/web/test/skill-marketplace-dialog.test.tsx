import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  HostSkillMarketplaceItem,
  HostSkillMarketplaceSearchResult,
  IPlatformService,
} from "@zcode/shared";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider";
import { SkillMarketplaceDialog } from "@zui/settings/SkillMarketplaceDialog";
import { afterEach, describe, expect, it, vi } from "vitest";

type SkillMarketplace = NonNullable<IPlatformService["skillMarketplace"]>;

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function makeSkill(
  index: number,
  overrides: Partial<HostSkillMarketplaceItem> = {},
): HostSkillMarketplaceItem {
  return {
    packageName: `skill-pkg-${index}`,
    name: `skill-${index}`,
    description: `Description for skill ${index}`,
    author: "Anthropic",
    version: "1.0.0",
    keywords: ["agent-skill"],
    sourceId: "official",
    sourceName: "skills.sh",
    ...overrides,
  };
}

describe("SkillMarketplaceDialog（对齐 MCP 市场与多源切换）", () => {
  it("支持多页折叠分页、每页条数切换持久化与搜索重置页码", async () => {
    const allSkills = Array.from({ length: 165 }, (_, index) =>
      makeSkill(index + 1),
    );
    const search = vi.fn(
      async ({
        query,
        page,
        limit,
      }: {
        query: string;
        page: number;
        limit: number;
        source?: string;
        refresh?: boolean;
      }): Promise<HostSkillMarketplaceSearchResult> => {
        const filtered = query
          ? allSkills.filter((skill) => skill.name.includes(query))
          : allSkills;
        const start = (page - 1) * limit;
        return {
          total: filtered.length,
          skills: filtered.slice(start, start + limit),
          sources: [
            {
              id: "official",
              name: "skills.sh",
              kind: "official",
              url: null,
              state: "ready",
              count: filtered.length,
              message: null,
            },
          ],
        };
      },
    );
    const scrollToSpy = vi.fn();
    Element.prototype.scrollTo = scrollToSpy;
    const marketplace: SkillMarketplace = {
      search,
      install: async () => ({ status: "added" }),
    };

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <SkillMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedPackageNames={new Set()}
          onInstalled={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("skill-1");
    expect(screen.getAllByTestId("skill-marketplace-item")).toHaveLength(20);
    expect(
      screen.getByTestId("skill-marketplace-page-summary").textContent,
    ).toBe("第 1-20 项，共 165 项");
    expect(
      screen
        .getAllByRole("button", { name: /^第 \d+ 页$/ })
        .map((button) => button.textContent),
    ).toEqual(["1", "2", "3", "4", "9"]);

    // 切到每页 50 条并持久化
    fireEvent.click(screen.getByTestId("skill-marketplace-page-size"));
    fireEvent.click(await screen.findByRole("option", { name: "每页 50 条" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("skill-marketplace-item")).toHaveLength(50),
    );
    expect(localStorage.getItem("kfw:skill-marketplace-page-size")).toBe("50");
    expect(
      screen.getByTestId("skill-marketplace-page-summary").textContent,
    ).toBe("第 1-50 项，共 165 项");

    // 跳第 4 页（末页 15 条）
    fireEvent.click(screen.getByRole("button", { name: "第 4 页" }));
    await screen.findByText("skill-165");
    expect(screen.getAllByTestId("skill-marketplace-item")).toHaveLength(15);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 });
  });

  it("支持多市场源切换、故障源提示、就近管理市场源与刷新", async () => {
    const search = vi.fn(
      async ({
        source,
      }: {
        query: string;
        page: number;
        limit: number;
        source?: string;
        refresh?: boolean;
      }): Promise<HostSkillMarketplaceSearchResult> => {
        const sources = [
          {
            id: "official",
            name: "skills.sh",
            kind: "official" as const,
            url: null,
            state: "ready" as const,
            count: 1,
            message: null,
          },
          {
            id: "custom:0",
            name: "团队技能源",
            kind: "custom" as const,
            url: "https://team.example.com/skills.json",
            state: "ready" as const,
            count: 1,
            message: null,
          },
          {
            id: "custom:1",
            name: "故障技能源",
            kind: "custom" as const,
            url: "https://bad.example.com/skills.json",
            state: "failed" as const,
            count: 0,
            message: "HTTP 503 清单读取失败",
          },
        ];
        if (source === "custom:0") {
          return {
            total: 1,
            skills: [
              makeSkill(2, {
                packageName: "custom:0:0:team-writer",
                name: "team-writer",
                sourceId: "custom:0",
                sourceName: "团队技能源",
              }),
            ],
            sources,
          };
        }
        if (source === "custom:1") {
          return { total: 0, skills: [], sources };
        }
        return {
          total: 2,
          skills: [
            makeSkill(1),
            makeSkill(2, {
              packageName: "custom:0:0:team-writer",
              name: "team-writer",
              sourceId: "custom:0",
              sourceName: "团队技能源",
            }),
          ],
          sources,
        };
      },
    );
    const addSource = vi.fn(async ({ url }: { url: string }) => [url]);
    const validateSource = vi.fn(async ({ url }: { url: string }) => ({
      url,
      name: "Remote Skills",
      description: null,
      count: 8,
      kind: "skill",
    }));
    const marketplace: SkillMarketplace = {
      search,
      install: async () => ({ status: "added" }),
      marketSources: {
        list: async () => ["https://team.example.com/skills.json"],
        validate: validateSource,
        add: addSource,
        remove: async () => [],
      },
    };

    render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <SkillMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedPackageNames={new Set()}
          onInstalled={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("skill-1");
    expect(screen.getByText("team-writer")).toBeTruthy();

    // 市场内不再放管理市场源按钮，pill 只显示文字（无数量与图标）
    expect(screen.queryByTestId("skill-marketplace-manage-sources")).toBeNull();
    expect(
      screen.getByTestId("skill-marketplace-source-pill-all").textContent,
    ).toBe("全部");
    expect(
      screen
        .getByTestId("skill-marketplace-source-pill-all")
        .querySelector("svg"),
    ).toBeNull();
    expect(
      screen.getByTestId("skill-marketplace-source-pill-official").textContent,
    ).toBe("skills.sh 官方");

    // 切到团队技能源
    fireEvent.click(
      screen.getByTestId("skill-marketplace-source-pill-custom:0"),
    );
    await waitFor(() => {
      expect(screen.getByText("team-writer")).toBeTruthy();
      expect(screen.queryByText("skill-1")).toBeNull();
    });

    // 切到故障技能源看到明确原因
    fireEvent.click(
      screen.getByTestId("skill-marketplace-source-pill-custom:1"),
    );
    await screen.findByText("HTTP 503 清单读取失败");
    expect(addSource).not.toHaveBeenCalled();
    expect(validateSource).not.toHaveBeenCalled();
  });

  it("关闭后重新打开弹窗直接命中快照缓存", async () => {
    let calls = 0;
    const marketplace: SkillMarketplace = {
      search: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            total: 1,
            skills: [makeSkill(1)],
            sources: [
              {
                id: "official",
                name: "skills.sh",
                kind: "official",
                url: null,
                state: "ready",
                count: 1,
                message: null,
              },
            ],
          };
        }
        return new Promise(() => {});
      },
      install: async () => ({ status: "added" }),
    };

    const { rerender } = render(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <SkillMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedPackageNames={new Set()}
          onInstalled={() => {}}
        />
      </ZCodeIntlProvider>,
    );

    await screen.findByText("skill-1");
    rerender(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <SkillMarketplaceDialog
          open={false}
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedPackageNames={new Set()}
          onInstalled={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    rerender(
      <ZCodeIntlProvider initialLocale="zh-CN">
        <SkillMarketplaceDialog
          open
          onOpenChange={() => {}}
          marketplace={marketplace}
          installedPackageNames={new Set()}
          onInstalled={() => {}}
        />
      </ZCodeIntlProvider>,
    );
    expect(screen.getByText("skill-1")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
