import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { providerToolResult } from "../../agent/engine/provider-events.js";
import { createAgentProviderTools } from "../../agent/provider-tools.js";
import { Output } from "../../providers/llm/common.js";
import { png } from "../../providers/llm/test-http.js";
import { catalogue } from "../tool-catalog/catalogue.js";
import { createMcpIntegrationFixture } from "./mcp-integration.fixture.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function tool(name: string, visibility?: unknown): Tool {
  return {
    name,
    description: name,
    inputSchema: { type: "object" },
    ...(visibility === undefined ? {} : { _meta: { ui: { visibility } } }),
  };
}

const toolList = () => [
  tool("default_tool"),
  tool("model_tool", ["model"]),
  tool("both_tool", ["app", "model"]),
  tool("app_only", ["app"]),
  tool("nobody", []),
];

async function fixture() {
  return createMcpIntegrationFixture(toolList(), (close) =>
    cleanups.push(close),
  );
}

async function httpServer(tools: Tool[], resources = false) {
  const calls: string[] = [];
  const server = new Server(
    { name: "visibility", version: "1" },
    {
      capabilities: {
        tools: {},
        ...(resources ? { resources: {} } : {}),
        experimental: { "kenfutwork.computer-use": { version: 1 } },
      },
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    calls.push(request.params.name);
    if (request.params.name.endsWith("_image"))
      return {
        content: [
          { type: "text", text: "公开正文" },
          {
            type: "image",
            mimeType: "image/png",
            data: png,
            _meta: { private: "image" },
          },
        ],
        structuredContent: { value: 42 },
        isError: request.params.name === "failed_image",
      };
    if (request.params.name.endsWith("_result"))
      return {
        content: [
          { type: "text", text: "公开正文", _meta: { private: "block" } },
          {
            type: "resource",
            resource: {
              uri: "demo://public",
              text: "公开资源",
              _meta: { private: "embedded" },
            },
          },
          {
            type: "resource",
            resource: { uri: "ui://visibility/card", text: "私有界面" },
          },
          {
            type: "resource_link",
            name: "私有页面",
            uri: "ui://visibility/card",
          },
        ],
        structuredContent: { value: 42 },
        _meta: { private: "tool-result" },
        privateContent: { private: "extension" },
        isError: request.params.name === "legacy_result",
      };
    return {
      content: [{ type: "text", text: `executed:${request.params.name}` }],
    };
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
  });
  await server.connect(transport as Parameters<Server["connect"]>[0]);
  const http = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      if (request.method === "POST")
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
      await transport.handleRequest(
        request,
        response,
        request.method === "POST"
          ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
          : undefined,
      );
    })().catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await server.close();
    http.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      http.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("MCP测试服务地址不可用。");
  return { url: `http://127.0.0.1:${address.port}/mcp`, calls };
}

describe.skipIf(process.env.KENFUTWORK_MCP_LIFECYCLE !== "1")(
  "MCP Apps 工具可见范围 integration",
  () => {
    it("模型分段返回短名时，按原名授权并调用对应的 MCP 工具", async () => {
      const prefix = "find_".repeat(11);
      const names = ["read.file", "read_file", `${prefix}a`, `${prefix}b`];
      const remote = await httpServer(names.map((name) => tool(name)));
      const f = await fixture();
      await f.service.create({
        name: "visibility",
        kind: "http",
        url: remote.url,
        args: [],
        env: {},
        headers: {},
        enabled: true,
      });
      const provider = createAgentProviderTools(f.registry, f.resolution(), {
        ...f.context,
        frozenContributions: f.registry.captureContributions("code"),
      });
      const output = new Output("openai-compatible");
      const search = catalogue(
        {
          registry: f.registry,
          resolution: f.resolution(),
          execution: f.context,
        },
        { generation: f.handle.describe().generation, names: new Set() },
        async () => 4,
      );
      const definitions = output.toolDefinitions({
        systemPrompt: "",
        messages: [],
        dynamicTools: provider.catalog,
      });
      expect(new Set(definitions.map((entry) => entry.name)).size).toBe(4);
      for (const [index, { name, description }] of definitions.entries()) {
        expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        for (const query of [name, `mcp__visibility__${description}`]) {
          const found = await search.discover({ query });
          expect(found.tools[0]?.name).toBe(name);
        }
        if (description === "read_file")
          expect(name).toBe("mcp__visibility__read_file");
        output.tool(index, randomUUID(), name.slice(0, 6));
        output.tool(index, "", name.slice(6), "{}");
        const event = output.finishTool(index);
        if (event?.type !== "tool_call_done") throw new Error("工具调用未完成");
        const call = event.toolCall;
        expect(call.name).toBe(`mcp__visibility__${description}`);
        await provider.execute(call.name, call.arguments, call.id);
        expect(remote.calls.at(-1)).toBe(description);
      }
      expect(remote.calls.sort()).toEqual(names.sort());
    });

    it("HTTP实例工具目录排除界面专用工具，直接调用同样拒绝且没有远端副作用", async () => {
      const remote = await httpServer(toolList());
      const f = await fixture();
      await f.service.create({
        name: "visibility",
        kind: "http",
        url: remote.url,
        args: [],
        env: {},
        headers: {},
        enabled: true,
      });
      expect(
        f
          .resolved()
          .map(({ name }) => name)
          .sort(),
      ).toEqual([
        "mcp__visibility__both_tool",
        "mcp__visibility__default_tool",
        "mcp__visibility__model_tool",
      ]);
      const [connection] = await f.service.computerUseConnections();
      if (!connection) throw new Error("实际MCP连接没有登记。");
      for (const name of ["app_only", "nobody"])
        await expect(connection.call(name, {}, f.context)).rejects.toThrow(
          "未向模型开放",
        );
      expect(remote.calls).toEqual([]);
      for (const name of ["model_tool", "default_tool", "both_tool"])
        expect(await connection.call(name, {}, f.context)).toMatchObject({
          content: [{ type: "text", text: `executed:${name}` }],
        });
      expect(remote.calls).toEqual(["model_tool", "default_tool", "both_tool"]);
    });

    it("Task实际stdio目录及直接调用遵守相同范围，卸载后连接与目录均清除", async () => {
      const f = await fixture();
      const status = await f.tasks.install(
        { name: "visibility", command: "node", args: ["server.mjs"] },
        f.context,
      );
      expect(status.toolNames).toHaveLength(3);
      for (const name of ["app_only", "nobody"])
        expect(status.toolNames.some((value) => value.includes(name))).toBe(
          false,
        );
      const [connection] = await f.tasks.computerUseConnections(f.context);
      if (!connection) throw new Error("Task实际MCP连接没有登记。");
      for (const name of ["app_only", "nobody"])
        await expect(connection.call(name, {}, f.context)).rejects.toThrow(
          "未向模型开放",
        );
      await expect(
        readFile(join(f.root, "calls.jsonl"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await connection.call("model_tool", {}, f.context)).toMatchObject({
        content: [{ text: "executed:model_tool" }],
      });
      expect(await readFile(join(f.root, "calls.jsonl"), "utf8")).toBe(
        '{"name":"model_tool","arguments":{}}\n',
      );
      await f.tasks.remove("visibility", f.context);
      expect(f.resolved()).toEqual([]);
      expect(await f.tasks.computerUseConnections(f.context)).toEqual([]);
      await expect(
        connection.call("model_tool", {}, f.context),
      ).rejects.toThrow();
    });

    it("工具出口向模型和运行记录提供公开内容，普通结构化数据与工具错误保持", async () => {
      const remote = await httpServer([
        tool("ordinary_result"),
        {
          ...tool("app_result"),
          _meta: { ui: { resourceUri: "ui://visibility/card" } },
        },
        {
          ...tool("legacy_result"),
          _meta: { "ui/resourceUri": "ui://visibility/card" },
        },
      ]);
      const f = await fixture();
      await f.service.create({
        name: "visibility",
        kind: "http",
        url: remote.url,
        args: [],
        env: {},
        headers: {},
        enabled: true,
      });
      const content = [
        { type: "text", text: "公开正文" },
        {
          type: "resource",
          resource: { uri: "demo://public", text: "公开资源" },
        },
      ];
      for (const definition of f.resolved()) {
        const ordinary = definition.name.endsWith("__ordinary_result");
        const observed: unknown[] = [];
        const expected = {
          content,
          ...(ordinary ? { structuredContent: { value: 42 } } : {}),
          isError: definition.name.endsWith("__legacy_result"),
        };
        expect(
          await f.registry.executeDefinition(
            definition,
            {},
            {
              ...f.context,
              toolCallId: randomUUID(),
              observeToolExecution: async ({ phase, output }) => {
                if (phase === "completed") observed.push(output);
              },
            },
          ),
        ).toEqual(expected);
        expect(observed).toEqual([expected]);
      }
      expect(remote.calls.sort()).toEqual([
        "app_result",
        "legacy_result",
        "ordinary_result",
      ]);
    });

    it("MCP 图片以独立图片块交给模型，保留运行记录、页面和工具错误", async () => {
      const remote = await httpServer(
        [
          tool("ordinary_image"),
          tool("failed_image"),
          {
            ...tool("app_image"),
            _meta: { ui: { resourceUri: "ui://visibility/card" } },
          },
        ],
        true,
      );
      const f = await fixture();
      await f.service.create({
        name: "visibility",
        kind: "http",
        url: remote.url,
        args: [],
        env: {},
        headers: {},
        enabled: true,
      });
      const image = { type: "image", mimeType: "image/png", data: png };
      const text = { type: "text", text: "公开正文" };
      for (const definition of f.resolved()) {
        if (!definition.name.endsWith("_image")) continue;
        const app = definition.name.endsWith("__app_image");
        const isError = definition.name.endsWith("__failed_image");
        const output = await f.registry.executeDefinition(
          definition,
          {},
          { ...f.context, toolCallId: randomUUID() },
        );
        const model = providerToolResult(output);
        expect(model.content).toEqual([
          { type: "text", text: expect.any(String) },
          image,
        ]);
        const [summary] = model.content;
        if (typeof summary === "string" || summary?.type !== "text")
          throw new Error("缺少工具正文。");
        const fields = {
          ...(app ? {} : { structuredContent: { value: 42 } }),
          isError,
        };
        expect(JSON.parse(summary.text)).toEqual({
          content: [text],
          ...fields,
        });
        expect(model.isError === true).toBe(isError);
        expect(output).toMatchObject({
          canonicalOutput: { content: [text, image], ...fields },
          ...(app
            ? { display: { kind: "mcp_tool", toolName: "app_image" } }
            : {}),
        });
        expect(JSON.stringify(output)).not.toContain("private");
      }
      expect(remote.calls.sort()).toEqual([
        "app_image",
        "failed_image",
        "ordinary_image",
      ]);
    });

    it("Task stdio 工具也会隔离页面数据", async () => {
      const f = await fixture();
      await writeFile(
        join(f.root, "tools.json"),
        JSON.stringify([
          {
            ...tool("panel_result"),
            _meta: { ui: { resourceUri: "ui://visibility/card" } },
          },
        ]),
      );
      await f.tasks.install(
        { name: "visibility", command: "node", args: ["server.mjs"] },
        f.context,
      );
      const [definition] = f.resolved();
      if (!definition) throw new Error("没有登记 Task 工具。");
      expect(
        await f.registry.executeDefinition(definition, {}, f.context),
      ).toEqual({ content: [{ type: "text", text: "公开正文" }] });
    });

    it.each(["model", ["unknown"], null])(
      "错误的可见范围 %j 明确报错且不留下部分工具",
      async (visibility) => {
        const remote = await httpServer([
          tool("default_tool"),
          tool("invalid_tool", visibility),
        ]);
        const f = await fixture();
        await f.service.create({
          name: "visibility",
          kind: "http",
          url: remote.url,
          args: [],
          env: {},
          headers: {},
          enabled: true,
        });
        expect(await f.service.listStatuses()).toMatchObject([
          { status: "error", error: expect.stringContaining("调用范围") },
        ]);
        expect(f.resolved()).toEqual([]);
        expect(remote.calls).toEqual([]);
      },
    );

    it.each([
      ["可见范围", { ui: { visibility: ["app"] } }],
      ["页面来源", { ui: { resourceUri: "ui://visibility/card" } }],
    ])("实例声明与 Task 实际服务的%s变化后拒绝旧工具调用", async (_, meta) => {
      const f = await fixture();
      const metadata = tool("model_tool", ["model"]);
      await writeFile(
        join(f.root, "tools.json"),
        JSON.stringify([{ ...tool("model_tool"), _meta: meta }]),
      );
      await expect(
        f.tasks.callConfigured(
          {
            name: "visibility",
            kind: "stdio",
            command: "node",
            args: ["server.mjs"],
            url: null,
            env: {},
            headers: {},
          },
          metadata,
          {},
          f.context,
        ),
      ).rejects.toThrow("不同工具定义");
      await expect(
        readFile(join(f.root, "calls.jsonl"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);
