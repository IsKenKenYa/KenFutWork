import { expect, it } from "vitest";
import { instanceSettingsSchema } from "./contracts.js";
import {
  harnessProviderListResponseSchema,
  localAgentChatApis,
} from "./harness-contracts.js";
import { instanceSettingsUpdateRequestSchema } from "./http.js";

it("实例设置的 Harness 选择缺省第一方，并接受已注册驱动标识", () => {
  expect(
    instanceSettingsSchema.parse({ defaultModel: "" }).defaultHarnessId,
  ).toBe("first-party");
  expect(
    instanceSettingsSchema.parse({
      defaultModel: "",
      defaultHarnessId: "pi-rpc",
    }).defaultHarnessId,
  ).toBe("pi-rpc");
});

it("Harness 选择只接受非空短标识，并随设置 PATCH 透传", () => {
  expect(
    instanceSettingsUpdateRequestSchema.parse({ defaultHarnessId: "pi-rpc" }),
  ).toEqual({ defaultHarnessId: "pi-rpc" });
  expect(
    instanceSettingsUpdateRequestSchema.safeParse({
      defaultHarnessId: "   ",
    }).success,
  ).toBe(false);
});

it("Harness 列表响应拒绝缺失能力字段的摘要", () => {
  expect(
    harnessProviderListResponseSchema.safeParse({
      providers: [{ id: "pi-rpc", displayName: "Pi RPC" }],
    }).success,
  ).toBe(false);
  expect(
    harnessProviderListResponseSchema.parse({
      providers: [
        {
          id: "first-party",
          displayName: "内置引擎",
          capabilities: {
            context: "host",
            compaction: true,
            branch: true,
            subagents: true,
            nativeTools: false,
          },
        },
      ],
    }).providers,
  ).toHaveLength(1);
});

it("localAgentChatApis 准确声明支持宿主模型注入的驱动及其自定义请求头限制", () => {
  expect(localAgentChatApis("deepseek")).toEqual([
    "completions",
    "responses",
    "anthropic",
  ]);
  expect(localAgentChatApis("pi-rpc", true)).toEqual([
    "completions",
    "responses",
    "anthropic",
  ]);
  expect(localAgentChatApis("kimi", true)).toEqual([
    "completions",
    "anthropic",
  ]);
  expect(localAgentChatApis("copilot")).toEqual(["completions", "anthropic"]);
  expect(localAgentChatApis("copilot", true)).toEqual([]);
  expect(localAgentChatApis("qwen")).toEqual(["completions"]);
  expect(localAgentChatApis("minimax-code")).toEqual(["completions"]);
  expect(localAgentChatApis("custom-acp")).toEqual([
    "completions",
    "responses",
    "anthropic",
  ]);
  expect(localAgentChatApis("command-code")).toEqual([]);
  expect(localAgentChatApis("antigravity")).toEqual([]);
  expect(localAgentChatApis("gemini")).toEqual([]);
});
