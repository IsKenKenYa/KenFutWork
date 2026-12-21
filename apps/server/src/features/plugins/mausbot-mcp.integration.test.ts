import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

/**
 * 真实 OpenMausBot MCP server 握手验收（默认跳过；需本机运行 `openmausbot serve`）。
 * 走插件 `mcp.json` 固定的同一命令形态与参数。
 * 运行：KENFUTWORK_MAUSBOT_IT=1 pnpm --filter @kenfutwork/server exec vitest run mausbot-mcp.integration
 */
const ENABLED = process.env.KENFUTWORK_MAUSBOT_IT === "1";

describe.skipIf(!ENABLED)("MausBot MCP 真实握手（integration）", () => {
  it("按固定版本 npx 命令连上，tools/list 返回 20 个工具且健康检查 connected", async () => {
    const transport = new StdioClientTransport({
      command: "npx",
      args: ["-y", "openmausbot@0.1.187", "mcp"],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
        OPENMAUSBOT_URL: "http://127.0.0.1:8799",
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "kenfutwork-mausbot-it", version: "1" });
    try {
      await client.connect(transport);
      const serverInfo = client.getServerVersion();
      expect(serverInfo?.name).toBe("openmausbot-mcp");
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "create_bot",
        "create_channel",
        "create_task",
        "edit_bot_message",
        "get_bot_messages",
        "get_channel_messages",
        "get_system_health",
        "interrupt_conversation",
        "list_available_models",
        "list_bots",
        "list_channels",
        "rename_task",
        "search_messages",
        "send_bot_message",
        "send_channel_message",
        "set_bot_model",
        "switch_task",
        "update_bot_profile",
        "update_channel",
        "wait_for_conversation",
      ]);
      const health = await client.callTool({
        name: "get_system_health",
        arguments: {},
      });
      const text = JSON.stringify(health);
      expect(text).toContain("connected");
      expect(text).toContain("openmausbot");

      const listedBots = await client.callTool({
        name: "list_bots",
        arguments: {},
      });
      const botsPayload = JSON.parse(
        (listedBots.content as Array<{ type?: string; text?: string }>)[0]
          ?.text ?? "{}",
      ) as { bots?: Array<{ id?: string; threadId?: string }> };
      const bot = botsPayload.bots?.[0];
      expect(bot?.id).toBeTruthy();
      const sent = await client.callTool({
        name: "send_bot_message",
        arguments: {
          bot_id: bot?.id,
          text: "MCP 端到端验收：请回复确认",
          send_id: "kfw_mcp_it_000000001",
        },
      });
      expect(sent.isError).not.toBe(true);
      expect(
        JSON.parse(
          (sent.content as Array<{ type?: string; text?: string }>)[0]?.text ??
            "{}",
        ),
      ).toMatchObject({ success: true, botId: bot?.id });
    } finally {
      await client.close().catch(() => {});
    }
  }, 120_000);
});
