import { describe, expect, it } from "vitest";

import {
  type AgentRuntimeProvider,
  findRegisteredHarnessProvider,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";

function provider(id: string): AgentRuntimeProvider {
  return {
    id,
    open: async () => {
      throw new Error("unused");
    },
  };
}

describe("Harness 驱动解析", () => {
  const registered: RegisteredHarnessProvider[] = [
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
      provider: provider("first-party"),
    },
    {
      id: "mausbot",
      displayName: "MausBot",
      capabilities: {
        context: "native",
        compaction: false,
        branch: false,
        subagents: false,
        nativeTools: false,
      },
      provider: provider("mausbot"),
    },
  ];

  it("精确 id 命中本身", () => {
    expect(findRegisteredHarnessProvider(registered, "mausbot")?.id).toBe(
      "mausbot",
    );
    expect(findRegisteredHarnessProvider(registered, "first-party")?.id).toBe(
      "first-party",
    );
  });

  it("带智能体后缀时归到驱动本身", () => {
    expect(findRegisteredHarnessProvider(registered, "mausbot:bot-1")?.id).toBe(
      "mausbot",
    );
  });

  it("未知或空 id 不静默回退", () => {
    expect(
      findRegisteredHarnessProvider(registered, undefined),
    ).toBeUndefined();
    expect(findRegisteredHarnessProvider(registered, "")).toBeUndefined();
    expect(
      findRegisteredHarnessProvider(registered, "unknown:bot-1"),
    ).toBeUndefined();
    expect(findRegisteredHarnessProvider(registered, ":bot-1")).toBeUndefined();
  });
});
