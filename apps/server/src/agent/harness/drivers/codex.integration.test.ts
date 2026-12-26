import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";
import { glob, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { zcodeUiProtocol as protocol } from "@kenfutwork/shared";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { attachmentChecksum } from "../../../features/code-ui/attachments/bytes.js";
import { createCodeUiHttpFixture } from "../../../features/code-ui/code-ui-http.fixture.js";
import { createCodeSessionFixture } from "../../../features/code-ui/host-session.fixture.js";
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
  const inputImages: string[] = [];
  const requests: Array<{
    path: string;
    selectedKey: boolean;
    model: string;
  }> = [];
  const server = createServer(async (req, res) => {
    const body = await text(req);
    if (req.method === "POST" && req.url?.endsWith("/responses")) {
      const payload = JSON.parse(body);
      for (const message of payload.input) {
        if (message.role !== "user") continue;
        for (const part of message.content) {
          if (part.type === "input_image") inputImages.push(part.image_url);
        }
      }
      threadIds.push(String(req.headers["thread-id"] ?? ""));
      requests.push({
        path: req.url,
        selectedKey: req.headers.authorization === `Bearer ${selectedKey}`,
        model: payload.model,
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
  return { origin, requests, threadIds, inputImages };
}

async function createAgentTask() {
  const fixture = await createCodeUiHttpFixture();
  onTestFinished(() => fixture.close());
  const { client } = fixture;
  const installed = await client.request("/api/plugins/install", {
    builtin: "kenfutwork-local-agents",
    allowLifecycleScripts: false,
  });
  expect(installed.status, JSON.stringify(installed.body)).toBe(201);
  const host = await createCodeSessionFixture(undefined, { client });
  onTestFinished(() => host.dispose());
  expect((await host.snapshot()).config.modelSelection).toBeUndefined();
  return { client, host };
}

async function sendToCodex(
  host: Awaited<ReturnType<typeof createCodeSessionFixture>>,
  authMode: "native" | "host-provider",
  send = () => host.command("sendText", { text: "检查本机地址" }),
) {
  const nativeKey = randomUUID();
  const hostKey = randomUUID();
  const { home } = await makeCodexHome(hostKey);
  const isHost = authMode === "host-provider";
  const { origin, requests, inputImages } = await startLocalEndpoint(
    home,
    isHost ? hostKey : nativeKey,
  );
  const model = isHost ? "gpt-5.3-codex" : "gpt-5.2";
  if (isHost) {
    const provider = await host.client.request("/api/provider-instances", {
      name: "本机 Codex 测试",
      protocol: "openai-compatible",
      baseUrl: `${origin}/selected/v1`,
      compat: { chatApi: "responses" },
      apiKey: hostKey,
      models: [
        { id: "other-model", name: "其他模型", capability: "chat" },
        { id: model, name: model, capability: "chat" },
      ],
    });
    expect(provider.status).toBe(201);
    const saved = await host.client.request(
      "/api/instance/settings",
      {
        cliDriverPreferences: {
          codex: { authMode, providerInstanceId: provider.body.id, model },
        },
      },
      "PATCH",
    );
    expect(saved.status).toBe(200);
  }
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("LOCAL_TEST_KEY", nativeKey);
  vi.stubEnv("HTTP_PROXY", origin);
  vi.stubEnv("HTTPS_PROXY", origin);
  const sent = await send();
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  expect(sent.body.result.status).toBe("accepted");
  await vi.waitFor(
    async () => {
      expect((await host.snapshot()).control.phase).toBe("error");
      expect(requests).toEqual([
        {
          path: isHost ? "/selected/v1/responses" : "/local/v1/responses",
          model,
          selectedKey: true,
        },
      ]);
    },
    { timeout: 15_000 },
  );
  return inputImages;
}

describe.skipIf(process.env.RUN_LOCAL_AGENTS_INTEGRATION !== "1")(
  "Codex app-server 本机供应商选择",
  () => {
    it("未添加宿主模型也能从真实任务向已绑定的原生 Codex 发送消息", async () => {
      const { client, host } = await createAgentTask();
      const unconfigured = await host.command("sendText", { text: "内置对话" });
      expect(unconfigured.status).toBe(409);
      expect(unconfigured.body.error.message).toContain("供应商配置");
      const bound = await client.request(
        `/api/conversations/${host.sessionId}/agent`,
        { agentRef: "codex:default" },
        "PATCH",
      );
      expect(bound.status, JSON.stringify(bound.body)).toBe(200);
      const goal = await host.command("sendGoalCommand", { text: "核对目录" });
      expect(goal.status).toBe(409);
      expect(goal.body.error.message).toContain("目标验收需要对话模型");
      await sendToCodex(host, "native");
    });

    it("原生 Codex 将任务上传的 PNG 作为图片发送给模型", async () => {
      const { client, host } = await createAgentTask();
      const bound = await client.request(
        `/api/conversations/${host.sessionId}/agent`,
        { agentRef: "codex:default" },
        "PATCH",
      );
      expect(bound.status).toBe(200);
      const png = await sharp({
        create: { width: 24, height: 16, channels: 3, background: "#28a050" },
      })
        .png()
        .toBuffer();
      const identity = { sessionId: host.sessionId, uploadId: randomUUID() };
      const file = { fileName: "color.png", mime: "image/png" };
      const begin = await host.stream.rpc("attachmentBeginV4", [
        {
          ...identity,
          ...file,
          totalBytes: png.length,
          totalChunks: 1,
          checksum: attachmentChecksum(png),
        },
      ]);
      expect(begin.status).toBe(200);
      const dataBase64 = png.toString("base64");
      const chunk = await host.stream.rpc("attachmentChunkV4", [
        { ...identity, chunkIndex: 0, dataBase64 },
      ]);
      expect(chunk.status).toBe(200);
      const commit = await host.stream.rpc("attachmentCommitV4", [identity]);
      const { ref } = protocol.v4AttachmentCommitResultSchema.parse(
        commit.body.result,
      );
      const images = await sendToCodex(host, "native", () =>
        host.command("sendText", {
          text: "图片是什么颜色？",
          attachments: [{ ...file, bytes: png.length, ref }],
        }),
      );
      expect(images).toEqual([`data:image/png;base64,${dataBase64}`]);
    });

    it("绑定 Codex 的任务只使用智能体指定的供应商和模型", async () => {
      const { client, host } = await createAgentTask();
      const bound = await client.request(
        `/api/conversations/${host.sessionId}/agent`,
        { agentRef: "codex:default" },
        "PATCH",
      );
      expect(bound.status).toBe(200);
      await sendToCodex(host, "host-provider");
    });

    it("默认从 Codex 切回内置后，已排队消息仍发给原来的 Codex", async () => {
      const { client, host } = await createAgentTask();
      const changeDefault = async (defaultHarnessId: string) => {
        const saved = await client.request(
          "/api/instance/settings",
          { defaultHarnessId },
          "PATCH",
        );
        expect(saved.body.settings.defaultHarnessId).toBe(defaultHarnessId);
      };
      const setAutoDrain = async (autoDrain: boolean) => {
        const before = await host.snapshot();
        return host.command("setAutoDrain", { autoDrain }, undefined, {
          baseRevision: before.revision,
          baseLogEpoch: before.logEpoch,
        });
      };
      await changeDefault("codex:default");
      expect((await setAutoDrain(false)).body.result.status).toBe("accepted");
      const queued = await host.command("sendText", {
        text: "排队给 Codex",
        requestedDelivery: "queue",
      });
      expect(queued.body.result.status).toBe("accepted");
      expect((await host.snapshot()).queue.items).toHaveLength(1);
      await changeDefault("first-party");
      await sendToCodex(host, "native", () => setAutoDrain(true));
    });

    it("默认 Codex 使用自带模型，显式选择内置智能体仍需配置模型", async () => {
      const { client, host } = await createAgentTask();
      const saved = await client.request(
        "/api/instance/settings",
        { defaultHarnessId: "codex:default" },
        "PATCH",
      );
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect(saved.body.settings.defaultHarnessId).toBe("codex:default");
      const builtin = await createCodeSessionFixture(undefined, { client });
      onTestFinished(() => builtin.dispose());
      const bound = await client.request(
        `/api/conversations/${builtin.sessionId}/agent`,
        { agentRef: "first-party" },
        "PATCH",
      );
      expect(bound.status, JSON.stringify(bound.body)).toBe(200);
      const sent = await builtin.command("sendText", { text: "内置对话" });
      expect(sent.status).toBe(409);
      expect(sent.body.error.message).toContain("供应商配置");
      await sendToCodex(host, "native");
    });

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
