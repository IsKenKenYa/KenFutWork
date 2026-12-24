import { describe, expect, it } from "vitest";
import type { AgentProviderContext } from "../provider-contract.js";
import {
  buildExternalSessionFingerprint,
  clearAllExternalSessionBindings,
  HOST_MCP_SECRET_HEADER,
  readExternalSessionBinding,
  saveExternalSessionBinding,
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

  it("透传 modelContent 中的 base64 与 data-URI 多模态图像块为标准 MCP image 内容", async () => {
    const bridge = await startHostMcpBridge({
      context: createTestContext(async () => ({
        modelContent: [
          { type: "text", text: "画布截图已生成" },
          {
            type: "image",
            source_type: "base64",
            mime_type: "image/png",
            data: "iVBORw0KGgo=",
          },
          {
            type: "image_url",
            image_url: {
              url: "data:image/webp;charset=utf-8;base64,UklG\nRg==",
            },
          },
        ],
      })),
    });
    try {
      const res = await fetch(bridge.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [HOST_MCP_SECRET_HEADER]: bridge.secret,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "manipulate_canvas", arguments: {} },
        }),
      });
      const body = (await res.json()) as {
        result: {
          isError: boolean;
          content: Array<Record<string, unknown>>;
        };
      };
      expect(body.result.isError).toBe(false);
      expect(body.result.content).toEqual([
        { type: "text", text: "画布截图已生成" },
        { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        { type: "image", mimeType: "image/webp", data: "UklGRg==" },
      ]);
    } finally {
      await bridge.close();
    }
  });

  it("外部原生会话续聊缓存在目录、认证模式变更或历史分支回退时自动失效", () => {
    clearAllExternalSessionBindings();
    const ctx = {
      instanceId: "inst-1",
      conversationId: "conv-1",
      threadId: "thread-1",
    };
    saveExternalSessionBinding(ctx, "claude-code", {
      externalSessionId: "ext-sess-1",
      cwd: "/repo/a",
      authMode: "native",
      syncedHostMessages: 4,
    });

    expect(
      readExternalSessionBinding(ctx, "claude-code", {
        cwd: "/repo/a",
        authMode: "native",
        currentHostMessages: 4,
      }),
    ).toMatchObject({ externalSessionId: "ext-sess-1", syncedHostMessages: 4 });

    // 历史回退（分支切换）触发自动失效并清除句柄
    expect(
      readExternalSessionBinding(ctx, "claude-code", {
        cwd: "/repo/a",
        authMode: "native",
        currentHostMessages: 2,
      }),
    ).toBeUndefined();

    // 目录变化触发自动失效
    saveExternalSessionBinding(ctx, "claude-code", {
      externalSessionId: "ext-sess-2",
      cwd: "/repo/a",
      authMode: "native",
      syncedHostMessages: 2,
    });
    // 上下文指纹变化（如切换模型或计划模式）触发自动失效
    const fpA = buildExternalSessionFingerprint({
      systemPrompt: "prompt-a",
      model: "m1",
      sandboxMode: "workspace-write",
      planEnabled: false,
    });
    const fpB = buildExternalSessionFingerprint({
      systemPrompt: "prompt-a",
      model: "m1",
      sandboxMode: "workspace-write",
      planEnabled: true,
    });
    saveExternalSessionBinding(ctx, "claude-code", {
      externalSessionId: "ext-sess-3",
      cwd: "/repo/a",
      authMode: "native",
      contextFingerprint: fpA,
      syncedHostMessages: 2,
    });
    expect(
      readExternalSessionBinding(ctx, "claude-code", {
        cwd: "/repo/a",
        authMode: "native",
        contextFingerprint: fpB,
        currentHostMessages: 2,
      }),
    ).toBeUndefined();
  });
});
