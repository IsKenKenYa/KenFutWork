import { describe, expect, it } from "vitest";
import {
  browserCdpAttachRequestSchema,
  browserCdpAttachResponseSchema,
  browserCdpTargetsQuerySchema,
  browserCdpTargetsResponseSchema,
} from "./browser-cdp-contracts.js";

describe("browser-cdp-contracts", () => {
  it("targets 查询校验支持可选 port/endpoint 并拒绝非法端口或空白字符串", () => {
    expect(browserCdpTargetsQuerySchema.parse({})).toEqual({});
    expect(
      browserCdpTargetsQuerySchema.parse({
        endpoint: " http://127.0.0.1:9222 ",
        port: "9222",
      }),
    ).toEqual({ endpoint: "http://127.0.0.1:9222", port: 9222 });

    expect(
      browserCdpTargetsQuerySchema.safeParse({ endpoint: "   " }).success,
    ).toBe(false);
    expect(
      browserCdpTargetsQuerySchema.safeParse({ port: "not-a-number" }).success,
    ).toBe(false);
    expect(
      browserCdpTargetsQuerySchema.safeParse({ port: "70000" }).success,
    ).toBe(false);
    expect(browserCdpTargetsQuerySchema.safeParse({ port: "0" }).success).toBe(
      false,
    );
  });

  it("attach 请求严格校验 targetId/endpoint/urlMatch 为非空字符串且拒绝非字符串类型", () => {
    expect(browserCdpAttachRequestSchema.parse({})).toEqual({});
    expect(
      browserCdpAttachRequestSchema.parse({
        port: 9222,
        targetId: " TAB-1 ",
        urlMatch: "example.com",
      }),
    ).toEqual({
      port: 9222,
      targetId: "TAB-1",
      urlMatch: "example.com",
    });

    for (const badTargetId of [123, true, null, {}, [], "", "   "]) {
      expect(
        browserCdpAttachRequestSchema.safeParse({ targetId: badTargetId })
          .success,
      ).toBe(false);
    }
    expect(
      browserCdpAttachRequestSchema.safeParse({ port: "9222" }).success,
    ).toBe(false);
    expect(
      browserCdpAttachRequestSchema.safeParse({ endpoint: 9222 }).success,
    ).toBe(false);
    expect(
      browserCdpAttachRequestSchema.safeParse({ urlMatch: 42 }).success,
    ).toBe(false);
  });

  it("响应 schema 正确解析 targets 与 attach 状态", () => {
    const targetsPayload = browserCdpTargetsResponseSchema.parse({
      endpoint: "http://127.0.0.1:9222",
      port: 9222,
      browser: "Chrome/146",
      targets: [
        {
          id: "TAB-1",
          type: "page",
          title: "后台",
          url: "https://example.com",
        },
      ],
    });
    expect(targetsPayload.targets).toHaveLength(1);

    const attachPayload = browserCdpAttachResponseSchema.parse({
      cdp: {
        status: "connected",
        browser: "Chrome/146",
        port: 9222,
        tabs: 1,
        currentUrl: "https://example.com",
        owned: false,
        headless: false,
      },
    });
    expect(attachPayload.cdp.status).toBe("connected");
  });
});
