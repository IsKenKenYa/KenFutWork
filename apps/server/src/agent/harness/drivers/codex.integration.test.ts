import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import { glob, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  buildExternalSessionFingerprint,
  saveExternalSessionBinding,
} from "../host-mcp-bridge.js";
import { createCodexHarnessProvider } from "./codex.js";

async function makeCodexHome(hostKey: string) {
  const home = await mkdtemp(join(tmpdir(), "kfw-codex-provider-"));
  // 驱动发送终止信号后，等待 CLI 释放会话文件再清理目录。
  const { start } = tracingChannel("child_process.spawn");
  let closed: Promise<unknown> | undefined;
  let keyExposed = false;
  const observe = (message: unknown) => {
    const { process, options } = message as {
      process: ChildProcess;
      options: { cwd?: string; args: string[]; envPairs: string[] };
    };
    if (options.cwd !== home) return;
    closed = once(process, "close");
    keyExposed ||= [...options.args, ...options.envPairs].some((value) =>
      value.includes(hostKey),
    );
  };
  start.subscribe(observe);
  onTestFinished(async () => {
    start.unsubscribe(observe);
    await closed;
    await rm(home, { recursive: true, force: true });
  });
  return {
    home,
    async verifyExit() {
      await closed;
      expect(keyExposed).toBe(false);
      const files = glob("**/*.{jsonl,log,sqlite,sqlite-wal,toml}", {
        cwd: home,
      });
      for await (const file of files) {
        expect((await readFile(join(home, file))).includes(hostKey), file).toBe(
          false,
        );
      }
    },
  };
}

async function startLocalEndpoint(home: string, selectedKey: string) {
  const threadIds: string[] = [];
  const requests: Array<{
    path: string;
    selectedKey: boolean;
    model: string;
  }> = [];
  const server = createServer(async (req, res) => {
    const body = await text(req);
    if (req.method === "POST" && req.url?.endsWith("/responses")) {
      threadIds.push(String(req.headers["thread-id"] ?? ""));
      requests.push({
        path: req.url,
        selectedKey: req.headers.authorization === `Bearer ${selectedKey}`,
        model: JSON.parse(body).model,
      });
    }
    // 此处仅接收请求，不提供模型服务。
    res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("未获得本机监听端口");
  const origin = `http://127.0.0.1:${address.port}`;
  await writeFile(
    join(home, "config.toml"),
    `model = "gpt-5.2"
model_provider = "kenfutwork"
cli_auth_credentials_store = "file"
[analytics]
enabled = false
[model_providers.kenfutwork]
name = "Local"
base_url = "${origin}/local/v1"
wire_api = "responses"
env_key = "LOCAL_TEST_KEY"
`,
  );
  return { origin, requests, threadIds };
}

describe.skipIf(process.env.RUN_LOCAL_AGENTS_INTEGRATION !== "1")(
  "Codex app-server 本机供应商选择",
  () => {
    it.each(["host-provider", "native"] as const)(
      "%s 只向选定的 Responses 地址发送对应模型和密钥",
      async (authMode) => {
        const nativeKey = randomUUID();
        const hostKey = randomUUID();
        const { home, verifyExit } = await makeCodexHome(hostKey);
        const isHost = authMode === "host-provider";
        const { origin, requests, threadIds } = await startLocalEndpoint(
          home,
          isHost ? hostKey : nativeKey,
        );
        const context = {
          systemPrompt: "",
          sessionId: randomUUID(),
          conversationId: randomUUID(),
          workingDirectory: home,
          sandboxMode: "read-only" as const,
          tools: {
            catalog: [],
            async execute() {
              throw new Error("没有可用工具");
            },
          },
        };
        const model = isHost ? "gpt-5.3-codex" : "gpt-5.2";
        const send = async (selected: string) => {
          const provider = createCodexHarnessProvider(() => ({
            authMode,
            env: {
              PATH: process.env.PATH,
              HOME: home,
              CODEX_HOME: home,
              TMPDIR: home,
              LOCAL_TEST_KEY: nativeKey,
              HTTP_PROXY: origin,
              HTTPS_PROXY: origin,
            },
            ...(isHost
              ? {
                  hostProvider: {
                    baseUrl: `${origin}/${selected}/v1`,
                    apiKey: hostKey,
                    model,
                  },
                }
              : {}),
          }));
          const session = await provider.open({
            ...context,
            runId: randomUUID(),
          });
          const events = [];
          for await (const event of session.stream({
            messages: [{ content: "检查本机地址" }],
          })) {
            events.push(event);
          }
          await verifyExit();
          expect(JSON.stringify(events).includes(hostKey)).toBe(false);
          expect(requests.splice(0), JSON.stringify(events)).toEqual([
            {
              path: `/${selected}/v1/responses`,
              selectedKey: true,
              model,
            },
          ]);
        };
        await send(isHost ? "selected" : "local");
        if (!isHost) return;
        const [externalSessionId] = threadIds;
        if (!externalSessionId) throw new Error("Codex 没有发送线程编号");
        // 本机只接收请求，按 CLI 实际发送的线程编号恢复这条会话。
        saveExternalSessionBinding(context, "codex", {
          externalSessionId,
          cwd: home,
          authMode,
          contextFingerprint: buildExternalSessionFingerprint({
            ...context,
            model,
          }),
          syncedHostMessages: 0,
        });
        await send("changed");
        expect(threadIds).toEqual([externalSessionId, externalSessionId]);
      },
    );
  },
);
