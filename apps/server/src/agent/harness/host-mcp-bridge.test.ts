import { describe, expect, it } from "vitest";
import type { AgentProviderContext } from "../provider-contract.js";
import {
  HOST_MCP_SECRET_HEADER,
  startHostMcpBridge,
} from "./host-mcp-bridge.js";

function createTestContext(
  execute: AgentProviderContext["tools"]["execute"],
): AgentProviderContext {
  return {
    systemPrompt: "test",
    runId: "run-1",
    sessionId: "sess-1",
    conversationId: "conv-1",
    tools: {
      catalog: [
        {
          name: "use_skill",
          description: "Read a workspace skill.",
          parameters: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
        },
        {
          name: "manipulate_canvas",
          description: "Modify the design canvas.",
          parameters: { type: "object", properties: {} },
        },
      ],
      execute,
    },
  };
}

describe("host-mcp-bridge", () => {
  it("拒绝缺少密钥或错误密钥的请求", async () => {
    const bridge = await startHostMcpBridge({
      context: createTestContext(async () => ({ ok: true })),
    });
    try {
      const noAuth = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(noAuth.status).toBe(403);

      const badAuth = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HOST_MCP_SECRET_HEADER]: "wrong-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      expect(badAuth.status).toBe(403);
    } finally {
      await bridge.close();
    }
  });

  it("完整暴露宿主工具目录并经 tools/call 转回宿主执行", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const bridge = await startHostMcpBridge({
      context: createTestContext(async (name, args) => {
        calls.push({ name, args });
        return {
          modelContent: [{ type: "text", text: `skill:${String(args.name)}` }],
        };
      }),
    });
    try {
      const listRes = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HOST_MCP_SECRET_HEADER]: bridge.secret,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      const listBody = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      expect(listBody.result.tools.map((t) => t.name)).toEqual([
        "use_skill",
        "manipulate_canvas",
      ]);

      const callRes = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HOST_MCP_SECRET_HEADER]: bridge.secret,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "use_skill", arguments: { name: "design-kit" } },
        }),
      });
      const callBody = (await callRes.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      expect(callBody.result.isError).toBe(false);
      expect(callBody.result.content[0]?.text).toBe("skill:design-kit");
      expect(calls).toEqual([
        { name: "use_skill", args: { name: "design-kit" } },
      ]);

      const unknownRes = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HOST_MCP_SECRET_HEADER]: bridge.secret,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "not_allowed", arguments: {} },
        }),
      });
      const unknownBody = (await unknownRes.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };
      expect(unknownBody.result.isError).toBe(true);
    } finally {
      await bridge.close();
    }
  });
});
