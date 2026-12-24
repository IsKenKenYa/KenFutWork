import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearSkillCustomSourceCache,
  extractGitHubRepo,
  matchesMarketQuery,
  searchCustomSkillSources,
  searchCustomSkillSourcesWithMeta,
} from "./marketplace-service.js";

afterEach(() => {
  clearSkillCustomSourceCache();
  vi.unstubAllGlobals();
});

/**
 * 回归背景：npm 的 `text=` 对多词是**相关性排序**而非过滤——查一个精确包名仍返回
 * 全部 keyword 命中项（实测 `sheleg-design-skill` → total 1061，目标排第一但列表没变），
 * 用户会以为搜索无效。服务端因此补一层显式过滤。
 */
const ITEM = {
  name: "sheleg-design-skill",
  description: "Design taste as an installable agent skill",
  keywords: ["agent-skill", "design"],
};

describe("市场查询过滤", () => {
  it("空查询放行全部（浏览模式）", () => {
    expect(matchesMarketQuery(ITEM, "")).toBe(true);
    expect(matchesMarketQuery(ITEM, "   ")).toBe(true);
  });

  it("命中名称 / 描述 / 关键词任一即可，大小写不敏感", () => {
    expect(matchesMarketQuery(ITEM, "sheleg")).toBe(true);
    expect(matchesMarketQuery(ITEM, "SHELEG")).toBe(true);
    expect(matchesMarketQuery(ITEM, "DESIGN")).toBe(true);
    expect(matchesMarketQuery(ITEM, "agent-skill")).toBe(true);
  });

  it("多词取「任一命中」（宽松：npm 结果已按相关性排序，过滤只做粗筛）", () => {
    expect(matchesMarketQuery(ITEM, "sheleg yahoo")).toBe(true);
  });

  it("不相关查询被过滤掉", () => {
    expect(matchesMarketQuery(ITEM, "yahoo-finance")).toBe(false);
    expect(matchesMarketQuery(ITEM, "zzz-not-exist")).toBe(false);
  });
});

describe("GitHub 仓库 URL 解析边界", () => {
  it("接受合法的 github.com 仓库地址并规范化", () => {
    expect(
      extractGitHubRepo({
        repository: "git+https://github.com/acme/demo.git",
      }),
    ).toBe("https://github.com/acme/demo");
    expect(
      extractGitHubRepo({
        repository: { url: "git://github.com/acme/demo.git" },
      }),
    ).toBe("https://github.com/acme/demo");
    expect(
      extractGitHubRepo({
        homepage: "github.com/acme/demo",
      }),
    ).toBe("https://github.com/acme/demo");
  });

  it("拒绝子串伪造与非 http/https 协议", () => {
    expect(
      extractGitHubRepo({ repository: "https://evil-github.com/acme/demo" }),
    ).toBeUndefined();
    expect(
      extractGitHubRepo({
        homepage: "https://example.com/?next=https://github.com/acme/demo",
      }),
    ).toBeUndefined();
    expect(
      extractGitHubRepo({ repository: "github.com-evil.test/acme/demo" }),
    ).toBeUndefined();
    expect(
      extractGitHubRepo({ repository: "javascript://github.com/%0aalert(1)" }),
    ).toBeUndefined();
  });
});

describe("自定义技能市场来源", () => {
  const manifestUrl = "https://market.example.com/skills.json";

  it("读取清单并按关键词过滤，失败的来源只跳过自己", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === manifestUrl) {
        return Response.json({
          name: "团队技能",
          skills: [
            {
              name: "Writer",
              description: "写文案",
              url: "https://github.com/acme/writer",
            },
            {
              name: "Designer",
              description: "画图",
              author: "张三",
              version: "2.0",
              homepage: "https://example.com/designer",
              repository: "https://github.com/acme/designer",
              license: "MIT",
              url: "https://github.com/acme/designer",
            },
          ],
        });
      }
      return new Response(null, { status: 500 });
    });

    const all = await searchCustomSkillSources(
      [manifestUrl, "https://bad.example.com/missing.json"],
      "",
    );
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      packageName: "custom:0:0:Writer",
      name: "Writer",
      description: "写文案",
      author: "团队技能",
      version: "1.0.0",
      installUrl: "https://github.com/acme/writer",
    });
    expect(all[1]).toMatchObject({
      packageName: "custom:0:1:Designer",
      author: "张三",
      version: "2.0",
      homepage: "https://example.com/designer",
      repository: "https://github.com/acme/designer",
      license: "MIT",
      installUrl: "https://github.com/acme/designer",
    });

    const filtered = await searchCustomSkillSources([manifestUrl], "WRITER");
    expect(filtered.map((item) => item.name)).toEqual(["Writer"]);
  });

  it("清单格式不对或技能地址不是 http(s) 时跳过该来源", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "https://bad.example.com/format.json") {
        return Response.json({ name: "缺技能数组" });
      }
      return Response.json({
        skills: [
          {
            name: "Unsafe",
            url: "file:///etc/passwd",
          },
        ],
      });
    });
    expect(
      await searchCustomSkillSources(
        [
          "https://bad.example.com/format.json",
          "https://bad.example.com/url.json",
        ],
        "",
      ),
    ).toEqual([]);
  });

  it("searchCustomSkillSourcesWithMeta 并发拉取、缓存结果并如实报告失败源", async () => {
    let okFetches = 0;
    const goodUrl = "https://good.example.com/skills.json";
    const badUrl = "https://bad.example.com/skills.json";
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === goodUrl) {
        okFetches += 1;
        return Response.json({
          name: "优质源",
          skills: [
            {
              name: "alpha",
              description: "第一个技能",
              url: "https://github.com/acme/alpha",
            },
          ],
        });
      }
      return new Response(null, { status: 503 });
    });

    const first = await searchCustomSkillSourcesWithMeta([goodUrl, badUrl], "");
    expect(first.skills).toMatchObject([
      {
        name: "alpha",
        sourceId: "custom:0",
        sourceName: "优质源",
      },
    ]);
    expect(first.sources).toEqual([
      {
        id: "custom:0",
        name: "优质源",
        kind: "custom",
        url: goodUrl,
        state: "ready",
        count: 1,
        message: null,
      },
      {
        id: "custom:1",
        name: "bad.example.com",
        kind: "custom",
        url: badUrl,
        state: "failed",
        count: 0,
        message: "读取失败（HTTP 503）",
      },
    ]);
    expect(okFetches).toBe(1);

    // 命中缓存时不重复拉取正常源
    await searchCustomSkillSourcesWithMeta([goodUrl], "");
    expect(okFetches).toBe(1);

    // refresh: true 强制重新拉取
    await searchCustomSkillSourcesWithMeta([goodUrl], "", { refresh: true });
    expect(okFetches).toBe(2);
  });
});
