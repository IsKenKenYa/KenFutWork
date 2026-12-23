import { describe, expect, it } from "vitest";
import { findRegisteredHarnessProvider } from "../provider-contract.js";
import { parseAcpPromptUsage } from "./acp-client.js";
import { createOpenMausBotLocalDrivers } from "./drivers/local-agent-registry.js";

describe("local-agent-registry & acp-client", () => {
  it("注册与 OpenMausBot Apache-2.0 一致的全部本机 CLI 驱动", () => {
    const drivers = createOpenMausBotLocalDrivers();
    const ids = drivers.map((entry) => entry.id);
    expect(ids).toContain("deepseek");
    expect(ids).toContain("opencode");
    expect(ids).toContain("command-code");
    expect(ids).toContain("antigravity");
    expect(ids).toContain("claude-code");
    expect(ids).toContain("codex");
    expect(ids).toContain("qoder");
    expect(ids).toContain("grok");
    expect(ids).toContain("gemini");
    expect(ids).toContain("qwen");
    expect(ids).toContain("kimi");
    expect(ids).toContain("hermes");
    expect(ids).toContain("custom-acp");
    expect(ids).toContain("muse-code");
    expect(ids).not.toContain("grok-build");

    const resolved = findRegisteredHarnessProvider(drivers, "opencode:default");
    expect(resolved?.id).toBe("opencode");
    expect(findRegisteredHarnessProvider(drivers, "unknown:x")).toBeUndefined();
  });

  it("正确解析 ACP prompt token 用量（含 exclusive 缓存读口径）", () => {
    expect(
      parseAcpPromptUsage({
        usage: {
          inputTokens: 100,
          outputTokens: 25,
          cachedReadTokens: 40,
          totalTokens: 165,
        },
      }),
    ).toEqual({
      inputTokens: 140,
      outputTokens: 25,
      cachedInputTokens: 40,
    });
    expect(parseAcpPromptUsage({})).toBeNull();
  });
});
