import { appendFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// 真实 stdio MCP 服务夹具：启动时把收到的令牌写入日志文件，并暴露一个 tool。
const logFile = process.env.MCP_TEST_ENV_LOG;
if (logFile) {
  appendFileSync(
    logFile,
    `${process.env.OPENMAUSBOT_TOKEN ?? "<missing>"}\n`,
    "utf8",
  );
}

const server = new Server(
  { name: "mcp-env-log-fixture", version: "1" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "echo",
      description: "回显文本（测试夹具）",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [
    {
      type: "text",
      text: String(request.params.arguments?.text ?? ""),
    },
  ],
}));

await server.connect(new StdioServerTransport());
