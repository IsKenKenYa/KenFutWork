import { describe, expect, it } from "vitest";
import {
  agentRunEventNameSchema,
  permissionTierSchema,
  usageRecordSchema,
} from "./capability-contracts.js";
import { modelInfoSchema } from "./contracts.js";
import {
  modelCapabilitySchema,
  providerInstanceConfigSchema,
  providerInstanceCreateRequestSchema,
  providerInstanceHeadersSchema,
  providerInstanceListResponseSchema,
  providerInstanceModelSchema,
  providerInstanceResponseSchema,
  providerInstanceUpdateRequestSchema,
  providerProtocolSchema,
  providerScopeSchema,
  reservedProviderHeaderNames,
} from "./provider-contracts.js";

describe("provider-contracts（BYOK 供应商缝）", () => {
  it("同一供应商保存多种接口及每个模型的独立选择", () => {
    const input = {
      name: "测试网关",
      protocol: "openai-compatible",
      baseUrl: "https://example.test/v1",
      compat: {
        endpoints: { anthropic: "https://example.test/claude" },
        mediaBaseUrl: "https://example.test/v3",
        mediaProtocol: "volces",
      },
      models: [
        { id: "a", name: "A", capability: "chat", chatApi: "anthropic" },
        { id: "b", name: "B", capability: "chat", chatApi: "responses" },
        { id: "c", name: "C", capability: "video", mediaProtocol: "volces" },
      ],
    };
    expect(providerInstanceCreateRequestSchema.parse(input)).toMatchObject(
      input,
    );
    expect(providerInstanceUpdateRequestSchema.parse(input)).toMatchObject(
      input,
    );
    expect(
      providerInstanceModelSchema.safeParse({
        ...input.models[0],
        chatApi: "unknown",
      }).success,
    ).toBe(false);
  });

  it("供应商作用域只有 local，账户与平台池作用域被拒绝", () => {
    expect(providerScopeSchema.safeParse("local").success).toBe(true);
    expect(providerScopeSchema.safeParse("workspace").success).toBe(false);
    expect(providerScopeSchema.safeParse("system").success).toBe(false);
  });

  it("协议是封闭集合：未知协议拒绝，comfyui 可用", () => {
    expect(providerProtocolSchema.safeParse("openai-compatible").success).toBe(
      true,
    );
    expect(providerProtocolSchema.safeParse("comfyui").success).toBe(true);
    expect(providerProtocolSchema.safeParse("not-a-protocol").success).toBe(
      false,
    );
  });

  it("dify-engine（Flow 凭证缝）：接受创建请求；库 CHECK 同改由 workspace 对账门禁锁定", () => {
    expect(providerProtocolSchema.safeParse("dify-engine").success).toBe(true);
    // 引擎实例不需要 models（本仓不消费其模型），只要 base_url + apiKey
    expect(
      providerInstanceCreateRequestSchema.safeParse({
        name: "本地 Dify",
        protocol: "dify-engine",
        baseUrl: "http://127.0.0.1:5001",
        apiKey: "app-xxx",
      }).success,
    ).toBe(true);
  });

  it("能力词汇表：audio 可用，枚举之外仍拒绝", () => {
    // audio 是语音助手「听/说」段的能力（本次扩档）；未知能力照旧拒绝
    expect(modelCapabilitySchema.safeParse("audio").success).toBe(true);
    expect(modelCapabilitySchema.safeParse("image").success).toBe(true);
    expect(modelCapabilitySchema.safeParse("speech").success).toBe(false);
  });

  it("实例 config：空 models 与空 apiKeyRef 拒绝", () => {
    const base = {
      id: "inst-1",
      instanceId: "local-1",
      name: "我的网关",
      protocol: "openai-compatible",
      apiKeyRef: "ref-1",
      models: [{ id: "gpt-x", name: "GPT X", capability: "chat" }],
      enabled: true,
    };
    expect(providerInstanceConfigSchema.safeParse(base).success).toBe(true);
    expect(
      providerInstanceConfigSchema.safeParse({ ...base, apiKeyRef: null })
        .success,
    ).toBe(true);
    expect(
      providerInstanceConfigSchema.safeParse({
        ...base,
        instanceId: undefined,
        workspaceId: "old",
      }).success,
    ).toBe(false);
    expect(
      providerInstanceConfigSchema.safeParse({ ...base, models: [] }).success,
    ).toBe(false);
    expect(
      providerInstanceConfigSchema.safeParse({ ...base, apiKeyRef: "" })
        .success,
    ).toBe(false);
  });

  it("创建可保存无凭证草稿，提供的 apiKey 必须非空", () => {
    const base = {
      name: "网关",
      protocol: "anthropic",
      models: [{ id: "claude-x", name: "Claude X", capability: "chat" }],
    };
    expect(
      providerInstanceCreateRequestSchema.safeParse({ ...base, apiKey: "k-1" })
        .success,
    ).toBe(true);
    expect(providerInstanceCreateRequestSchema.safeParse(base).success).toBe(
      true,
    );
    expect(
      providerInstanceCreateRequestSchema.safeParse({ ...base, apiKey: "" })
        .success,
    ).toBe(false);
  });

  it("普通响应 schema 不含 apiKey/apiKeyRef；设置按需读取独立于目录", () => {
    const parsed = providerInstanceResponseSchema.parse({
      id: "inst-1",
      name: "网关",
      protocol: "gemini",
      // 目录仅有本地实例作用域。
      scope: "local",
      hasCredential: true,
      configRevision: 1,
      models: [{ id: "m1", name: "M1", capability: "image" }],
      headerKeys: [],
      enabled: true,
      // 恶意/误传的敏感字段必须被剥除而非透传
      apiKey: "secret",
      apiKeyRef: "ref-1",
    });
    expect(parsed).not.toHaveProperty("apiKey");
    expect(parsed).not.toHaveProperty("apiKeyRef");
    expect(parsed.hasCredential).toBe(true);

    const list = providerInstanceListResponseSchema.parse({
      instances: [
        {
          id: "i",
          name: "n",
          protocol: "volces",
          scope: "local",
          hasCredential: false,
          configRevision: 1,
          models: [{ id: "m", name: "M", capability: "video" }],
          headerKeys: ["x-opencode-session"],
          enabled: false,
          apiKey: "leak",
        },
      ],
    });
    expect(JSON.stringify(list)).not.toContain("leak");
    expect(JSON.stringify(list)).not.toContain("apiKey");
  });
});

describe("provider-contracts 自定义请求头（§4.8，R6-1）", () => {
  const parseHeaders = (headers: Record<string, string>) =>
    providerInstanceHeadersSchema.safeParse(headers);

  it("静态头与白名单占位符通过", () => {
    expect(
      parseHeaders({
        "x-opencode-session": "{{sessionId}}",
        "x-opencode-client": "loomic",
        "x-tenant-id": "ws-42",
      }).success,
    ).toBe(true);
  });

  it("保留头拒绝（大小写不敏感）——否则可顶掉凭证头", () => {
    for (const reserved of reservedProviderHeaderNames) {
      expect(parseHeaders({ [reserved]: "x" }).success).toBe(false);
      expect(parseHeaders({ [reserved.toUpperCase()]: "x" }).success).toBe(
        false,
      );
    }
    expect(parseHeaders({ Authorization: "Bearer sk-evil" }).success).toBe(
      false,
    );
    expect(parseHeaders({ "X-Api-Key": "sk-evil" }).success).toBe(false);
  });

  it("头名必须是合法 HTTP token（空格/冒号/中文一律拒绝）", () => {
    expect(parseHeaders({ "x bad": "1" }).success).toBe(false);
    expect(parseHeaders({ "x-bad:": "1" }).success).toBe(false);
    expect(parseHeaders({ "x-租户": "1" }).success).toBe(false);
    expect(parseHeaders({ "": "1" }).success).toBe(false);
  });

  it("头值禁 CR/LF 与控制字符——否则可注入额外头（请求走私）", () => {
    expect(parseHeaders({ "x-a": "v1\r\nx-evil: 1" }).success).toBe(false);
    expect(parseHeaders({ "x-a": "v1\nX" }).success).toBe(false);
    expect(parseHeaders({ "x-a": "v1\u0000" }).success).toBe(false);
    expect(parseHeaders({ "x-a": "中文值" }).success).toBe(false);
    expect(parseHeaders({ "x-a": "a b\tc".replace("\t", " ") }).success).toBe(
      true,
    );
    // 空值是合法头值（`x-a:`）
    expect(parseHeaders({ "x-a": "" }).success).toBe(true);
  });

  it("占位符白名单：只有 {{sessionId}} / {{threadId}}，白名单外不做模板求值", () => {
    expect(parseHeaders({ "x-tenant": "{{workspaceId}}" }).success).toBe(false);
    expect(parseHeaders({ "x-tenant": "{{}} " }).success).toBe(false);
    expect(
      parseHeaders({ "x-tenant": "prefix-{{threadId}}-suffix" }).success,
    ).toBe(true);
  });

  it("条数上限与大小写重复拒绝", () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 33; i += 1) many[`x-h-${i}`] = "v";
    expect(parseHeaders(many).success).toBe(false);

    expect(parseHeaders({ "x-a": "1", "X-A": "2" }).success).toBe(false);
  });

  it("创建/更新请求携带 headers；更新传 {} 合法（= 清空）", () => {
    const base = {
      name: "网关",
      protocol: "openai-compatible",
      models: [{ id: "gpt-x", name: "GPT X", capability: "chat" }],
      apiKey: "k-1",
    };
    expect(
      providerInstanceCreateRequestSchema.safeParse({
        ...base,
        headers: { "x-opencode-session": "{{sessionId}}" },
      }).success,
    ).toBe(true);
    expect(
      providerInstanceCreateRequestSchema.safeParse({
        ...base,
        headers: { Authorization: "Bearer leak" },
      }).success,
    ).toBe(false);
    expect(
      providerInstanceUpdateRequestSchema.safeParse({ headers: {} }).success,
    ).toBe(true);
  });

  it("响应侧只回 headerKeys：值即使误传也被剥除", () => {
    const parsed = providerInstanceResponseSchema.parse({
      id: "inst-1",
      scope: "local",
      name: "opencode",
      protocol: "openai-compatible",
      hasCredential: true,
      configRevision: 1,
      models: [{ id: "m1", name: "M1", capability: "chat" }],
      headerKeys: ["x-opencode-session"],
      enabled: true,
      // 误传的敏感字段：必须被剥除
      headers: { "x-opencode-session": "sess-abc123" },
    });

    expect(parsed.headerKeys).toEqual(["x-opencode-session"]);
    expect(parsed).not.toHaveProperty("headers");
    expect(JSON.stringify(parsed)).not.toContain("sess-abc123");
  });
});

describe("capability-contracts（能力层共享契约）", () => {
  it("权限档位词汇表保持封闭", () => {
    expect(permissionTierSchema.safeParse("default").success).toBe(true);
    expect(permissionTierSchema.safeParse("full-access").success).toBe(true);
    expect(permissionTierSchema.safeParse("auto-review").success).toBe(true);
    expect(permissionTierSchema.safeParse("unlimited").success).toBe(false);
  });

  it("agent-run 事件只有 3 个（DEC-1）", () => {
    expect(agentRunEventNameSchema.safeParse("pre-step").success).toBe(true);
    expect(agentRunEventNameSchema.safeParse("post-step").success).toBe(false);
  });

  it("用量记录：token 数必须非负整数，agent/直连两链路字段可选", () => {
    const base = {
      instanceId: "local-1",
      provider: "openai-compatible",
      model: "gpt-x",
      capability: "chat",
      inputTokens: 10,
      outputTokens: 20,
      occurredAt: "2026-09-12T00:00:00Z",
    };
    expect(usageRecordSchema.safeParse(base).success).toBe(true);
    expect(
      usageRecordSchema.safeParse({ ...base, inputTokens: -1 }).success,
    ).toBe(false);
    expect(
      usageRecordSchema.safeParse({ ...base, outputTokens: 1.5 }).success,
    ).toBe(false);
    expect(
      usageRecordSchema.safeParse({
        ...base,
        runId: "run-1",
        jobId: "job-1",
        totalTokens: 30,
        costUsd: 0.01,
      }).success,
    ).toBe(true);
  });
});

/**
 * 模型声明的限额必须**原样留存**（回归）。
 *
 * 真机踩过：`maxOutputTokens` 不在 schema 里 —— 用户在供应商设置里写的
 * `{"id":"GLM-5.3-Flash","maxOutputTokens":128000}` 被 `z.object` 静默剥掉，
 * 前端拿到的模型永远没有这个数，于是上下文条里「预留输出」段算不出来。
 * zod 的默认行为是**丢弃未知键**，不会报错——所以这条得靠回归测试钉住。
 */
describe("供应商实例模型的限额字段", () => {
  it("maxOutputTokens 与 contextWindow 一起留存；非法值被拒", () => {
    const parsed = providerInstanceCreateRequestSchema.parse({
      name: "实例",
      protocol: "openai-compatible",
      apiKey: "sk-x",
      models: [
        {
          id: "GLM-5.3-Flash",
          name: "GLM-5.3-Flash",
          capability: "chat",
          contextWindow: 1_000_000,
          maxOutputTokens: 128_000,
        },
      ],
    });
    expect(parsed.models[0]).toEqual({
      id: "GLM-5.3-Flash",
      name: "GLM-5.3-Flash",
      capability: "chat",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    });

    expect(
      providerInstanceModelSchema.safeParse({
        id: "m",
        name: "M",
        capability: "chat",
        maxOutputTokens: 0,
      }).success,
    ).toBe(false);
    expect(
      providerInstanceModelSchema.safeParse({
        id: "m",
        name: "M",
        capability: "chat",
        maxOutputTokens: 1.5,
      }).success,
    ).toBe(false);
  });

  it("模型目录条目（modelInfo）也带得上（上下文条要读它）", () => {
    const parsed = modelInfoSchema.parse({
      id: "inst-1:GLM-5.3-Flash",
      name: "GLM-5.3-Flash",
      provider: "inst-1",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    });
    expect(parsed.maxOutputTokens).toBe(128_000);
  });
});
