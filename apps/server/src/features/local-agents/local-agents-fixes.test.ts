import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
  localAgentChatApis,
} from "@kenfutwork/shared";
import Fastify from "fastify";
import { load as loadYaml } from "js-yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createAcpHarnessProvider,
  probeAcpDriverStatus,
} from "../../agent/harness/acp-client.js";
import {
  clearCliProbeCache,
  findLocalCli,
} from "../../agent/harness/cli-detection.js";
import { OPENMAUSBOT_ACP_SPECS } from "../../agent/harness/drivers/acp-specs.js";
import { preparePiHostProviderLaunch } from "../../agent/harness/pi-rpc.js";
import {
  AGENT_HARNESS_PROVIDER_CAPABILITY,
  findRegisteredHarnessProvider,
  type RegisteredHarnessProvider,
} from "../../agent/provider-contract.js";
import {
  LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE,
  registerGroupChatRoutes,
} from "../../http/group-chats.js";
import {
  AgentRunEventBus,
  CapabilityRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import { createPiRpcHarnessPlugin } from "../pi-harness/plugin.js";
import {
  PLUGIN_STATE_LIFECYCLE_CAPABILITY,
  type PluginStateLifecycle,
} from "../plugins/state-lifecycle.js";
import type { GroupChatService } from "./group-chat-service.js";
import { createLocalAgentsPlugin, localAgentHostProvider } from "./plugin.js";

function startLocalProbeServer() {
  const hits: Array<{
    method: string | undefined;
    url: string | undefined;
    authorization: string | null;
    apiKeyHeader: string | null;
    session: string | undefined;
    body: string;
  }> = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      hits.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization
          ? String(req.headers.authorization)
          : null,
        apiKeyHeader: req.headers["x-api-key"]
          ? String(req.headers["x-api-key"])
          : null,
        body,
        session: req.headers["x-kfw-session"]?.toString(),
      });
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "probe-stop" } }));
    });
  });
  return new Promise<{
    url: string;
    hits: typeof hits;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("无法获取回环探测端口。");
      }
      resolve({
        url: `http://127.0.0.1:${address.port}/v1`,
        hits,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function createFakeContext(deps: {
  app: ReturnType<typeof Fastify>;
  capabilities: CapabilityRegistryImpl;
  tools: ToolRegistryImpl;
  pluginsInstalled: boolean;
  pluginsEnabled: boolean;
}) {
  const cleanups: Array<() => void | Promise<void>> = [];
  const state = {
    installed: deps.pluginsInstalled,
    enabled: deps.pluginsEnabled,
  };
  const services: Record<string, unknown> = {
    capabilities: deps.capabilities,
    tools: deps.tools,
    localAccess: {
      authenticate: async () => ({
        instanceId: "inst-1",
        accessClientId: "client-1",
      }),
    },
    localInstance: {
      getContext: async () => ({ instanceId: "inst-1", accessClientId: null }),
    },
    persistence: {
      forInstance: () => ({
        query: async () => [],
        queryOne: async () => null,
        execute: async () => {},
      }),
    },
    settings: {
      getInstanceSettings: async () => ({
        cliDriverPreferences: {},
        cliDriverProbeCacheTtlMs: 0,
        groupChatMaxActiveMembers: 3,
      }),
    },
    modelProviders: {
      resolveCredentials: async () => null,
    },
    plugins: {
      readPackageInventory: async () => ({
        rootPath: "/tmp/plugins",
        bundled: [],
        installed: state.installed
          ? [
              {
                rootPath: "/tmp/plugins/local-agents",
                record: {
                  id: "local__kenfutwork-local-agents",
                  name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
                  enabled: state.enabled,
                },
              },
            ]
          : [],
      }),
    },
  };
  const ctx = {
    app: deps.app,
    get: (key: string) => services[key],
    tryGet: (key: string) => services[key],
    effect: (fn: () => void | (() => void | Promise<void>)) => {
      const result = fn();
      if (typeof result === "function") cleanups.push(result);
    },
  };
  return { ctx, state, cleanups };
}

it("指定的 CLI 不存在时不会改用默认程序，取消指定后仍可自动查找", async () => {
  const options = { names: [process.execPath], cacheTtlMs: 0 };
  for (const explicitPath of [
    `${process.execPath}.missing`,
    "kenfutwork-missing-cli",
  ]) {
    expect(await findLocalCli({ ...options, explicitPath })).toBeNull();
  }
  expect(
    await findLocalCli({ ...options, explicitPath: process.execPath }),
  ).toMatchObject({ binaryPath: process.execPath });
  expect(await findLocalCli(options)).toMatchObject({
    binaryPath: process.execPath,
  });

  // 选择文件夹时只在目标目录内匹配驱动名，不把目录本身当可执行文件也不回落 PATH
  expect(
    await findLocalCli({
      names: [basename(process.execPath)],
      explicitPath: dirname(process.execPath),
      cacheTtlMs: 0,
    }),
  ).toMatchObject({ binaryPath: process.execPath });

  const emptyDir = await mkdtemp(join(tmpdir(), "kfw-empty-cli-"));
  try {
    expect(
      await findLocalCli({
        names: [basename(process.execPath)],
        explicitPath: emptyDir,
        cacheTtlMs: 0,
      }),
    ).toBeNull();
  } finally {
    await rm(emptyDir, { recursive: true, force: true });
  }
});

describe("Pi 与 Copilot shim 探测修复", () => {
  const withoutPiAuth = {
    PATH: process.env.PATH ?? "",
    USERPROFILE: "/nonexistent-kfw-pi",
  };

  it("Pi 未安装时 listAgents 诚实返回 available: false", async () => {
    clearCliProbeCache();
    const capabilities = new CapabilityRegistryImpl();
    const plugin = createPiRpcHarnessPlugin({
      command: "nonexistent-kfw-pi-binary-12345",
      env: withoutPiAuth,
    });
    plugin.apply({
      get: () => capabilities,
    } as never);
    const registered = capabilities.list<RegisteredHarnessProvider>(
      AGENT_HARNESS_PROVIDER_CAPABILITY,
    )[0]?.value;
    expect(registered?.listAgents).toBeTypeOf("function");
    const agents = await registered?.listAgents?.({ instanceId: "inst-1" });
    expect(agents).toHaveLength(1);
    expect(agents?.[0]).toMatchObject({
      id: "pi-rpc",
      agentRef: "pi-rpc",
      providerId: "pi-rpc",
      iconKind: "pi",
      available: false,
      signedIn: false,
      supportsDirectInvocation: false,
      unavailableReason: "未安装 Pi CLI",
    });
  });

  it("Pi 指向真实可执行文件时按自带配置与 KenFutWork 模型两种模式正确判定可用性", async () => {
    clearCliProbeCache();
    // 1) 已安装但无自带凭据且处于 native 模式 -> 待登录（返回 binaryPath 且支持切换 host-provider）
    const capsNativeNoAuth = new CapabilityRegistryImpl();
    createPiRpcHarnessPlugin({
      command: process.execPath,
      env: withoutPiAuth,
    }).apply({
      get: () => capsNativeNoAuth,
    } as never);
    const nativeNoAuthReg = capsNativeNoAuth.list<RegisteredHarnessProvider>(
      AGENT_HARNESS_PROVIDER_CAPABILITY,
    )[0]?.value;
    const noAuthAgents = await nativeNoAuthReg?.listAgents?.({
      instanceId: "inst-1",
    });
    expect(noAuthAgents?.[0]).toMatchObject({
      id: "pi-rpc",
      available: false,
      signedIn: false,
      authMode: "native",
      authModes: ["native", "host-provider"],
      binaryPath: process.execPath,
    });
    expect(noAuthAgents?.[0]?.version).toMatch(/^v?\d+\./u);

    // 2) 自带凭据就绪 -> available: true
    const capsNativeSignedIn = new CapabilityRegistryImpl();
    createPiRpcHarnessPlugin({
      command: process.execPath,
      env: { PATH: process.env.PATH ?? "", OPENAI_API_KEY: "sk-pi-native" },
    }).apply({
      get: () => capsNativeSignedIn,
    } as never);
    const nativeSignedInReg =
      capsNativeSignedIn.list<RegisteredHarnessProvider>(
        AGENT_HARNESS_PROVIDER_CAPABILITY,
      )[0]?.value;
    const signedInAgents = await nativeSignedInReg?.listAgents?.({
      instanceId: "inst-1",
    });
    expect(signedInAgents?.[0]).toMatchObject({
      id: "pi-rpc",
      available: true,
      signedIn: true,
      supportsDirectInvocation: true,
      binaryPath: process.execPath,
    });

    // 3) 切换为 KenFutWork 模型（host-provider）-> 无需自带凭据即可用
    const capsHost = new CapabilityRegistryImpl();
    createPiRpcHarnessPlugin({
      command: process.execPath,
      env: withoutPiAuth,
    }).apply({
      get: () => capsHost,
      tryGet: (key: string) => {
        if (key === "settings") {
          return {
            getInstanceSettings: async () => ({
              cliDriverPreferences: {
                "pi-rpc": {
                  authMode: "host-provider",
                  providerInstanceId: "prov-1",
                  model: "glm-5",
                },
              },
              cliDriverProbeCacheTtlMs: 0,
            }),
          };
        }
        if (key === "modelProviders") {
          return {
            resolveCredentials: async () => ({
              protocol: "openai-compatible",
              apiKey: "kfw-secret",
              baseUrl: "http://127.0.0.1:9999/v1",
              models: [{ id: "glm-5", name: "GLM-5", capability: "chat" }],
            }),
          };
        }
        return undefined;
      },
    } as never);
    const hostReg = capsHost.list<RegisteredHarnessProvider>(
      AGENT_HARNESS_PROVIDER_CAPABILITY,
    )[0]?.value;
    const hostAgents = await hostReg?.listAgents?.({ instanceId: "inst-1" });
    expect(hostAgents?.[0]).toMatchObject({
      id: "pi-rpc",
      available: true,
      signedIn: true,
      authMode: "host-provider",
      authModes: ["native", "host-provider"],
      binaryPath: process.execPath,
    });
  });

  it("Pi host-provider 注入生成隔离 PI_CODING_AGENT_DIR/models.json 且不落盘明文密钥", async () => {
    const prepared = await preparePiHostProviderLaunch({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "kfw-pi-secret",
      model: "glm-5.3-flash",
      headers: { "X-Custom": "1" },
    });
    const agentDir = prepared.env.PI_CODING_AGENT_DIR;
    if (!agentDir) throw new Error("未生成 PI_CODING_AGENT_DIR");
    try {
      const text = readFileSync(`${agentDir}/models.json`, "utf8");
      expect(text).not.toContain("kfw-pi-secret");
      expect(prepared.env.KENFUTWORK_PI_API_KEY).toBe("kfw-pi-secret");
      expect(prepared.providerArgs).toEqual([
        "--provider",
        "kenfutwork",
        "--model",
        "glm-5.3-flash",
      ]);
      const parsed = JSON.parse(text) as {
        providers: {
          kenfutwork: {
            api: string;
            baseUrl: string;
            apiKey: string;
            headers?: Record<string, string>;
            models: Array<{ id: string }>;
          };
        };
      };
      expect(parsed.providers.kenfutwork).toEqual({
        baseUrl: "http://127.0.0.1:9999/v1",
        api: "openai-completions",
        apiKey: "$KENFUTWORK_PI_API_KEY",
        headers: { "X-Custom": "1" },
        models: [{ id: "glm-5.3-flash" }],
      });
    } finally {
      await prepared.cleanup();
    }
    expect(existsSync(agentDir)).toBe(false);
  });

  it("Copilot VS Code copilot-shim 占位器被 validateDetected 判定为未安装（不返回 binaryPath）", async () => {
    const copilot = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "copilot");
    expect(copilot?.validateDetected).toBeTypeOf("function");
    const shimVerdict = copilot?.validateDetected?.(
      {
        binaryPath:
          "D:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe",
        command:
          "D:\\Program Files\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe",
        prefixArgs: [],
      },
      {},
    );
    expect(shimVerdict?.ok).toBe(false);
    expect(shimVerdict?.reason).toContain("VS Code 占位启动器");

    const realVerdict = copilot?.validateDetected?.(
      {
        binaryPath: "C:\\Tools\\copilot.exe",
        command: "C:\\Tools\\copilot.exe",
        prefixArgs: [],
        version: "1.0.0",
      },
      {},
    );
    expect(realVerdict?.ok).toBe(true);

    // 校验 probeAcpDriverStatus 在 validateDetected 拒绝时清除 detected，避免误显示为「待登录」
    if (!copilot) throw new Error("缺少 copilot spec");
    const rejectedSpec = {
      ...copilot,
      validateDetected: () => ({
        ok: false,
        reason: "未安装 GitHub Copilot CLI（检测到 VS Code 占位启动器）",
      }),
    };
    const rejected = await probeAcpDriverStatus(rejectedSpec, {
      explicitCliPath: process.execPath,
      cacheTtlMs: 0,
    });
    expect(rejected.detected).toBeNull();
    expect(rejected.available).toBe(false);
    expect(rejected.signedIn).toBe(false);
    expect(rejected.unavailableReason).toContain("VS Code");
  });

  it("全部 ACP 驱动的 authModes 与 localAgentChatApis 严格一致，Kimi Code/Antigravity/Gemini 命名与注入正确", async () => {
    for (const spec of OPENMAUSBOT_ACP_SPECS) {
      const supportsHostInSpec = spec.authModes.includes("host-provider");
      const supportsHostInApis = localAgentChatApis(spec.id).length > 0;
      expect(supportsHostInSpec, spec.id).toBe(supportsHostInApis);
    }

    const kimi = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "kimi");
    expect(kimi?.displayName).toBe("Kimi Code");
    expect(kimi?.authModes).toEqual(["native", "host-provider"]);
    const kimiLaunch = await kimi?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "kfw-kimi-key",
      model: "kimi-k2",
      headers: { "X-Trace": "1" },
      env: {},
    });
    const kimiHome = kimiLaunch?.env?.KIMI_CODE_HOME;
    if (!kimiHome) throw new Error("未生成 KIMI_CODE_HOME");
    try {
      const toml = readFileSync(`${kimiHome}/config.toml`, "utf8");
      expect(toml).toContain('default_model = "kenfutwork/kimi-k2"');
      expect(toml).toContain('type = "openai_legacy"');
      expect(toml).toContain('base_url = "http://127.0.0.1:9999/v1"');
      expect(toml).toContain('"X-Trace" = "1"');
    } finally {
      await kimiLaunch.cleanup?.();
    }
    expect(existsSync(kimiHome)).toBe(false);

    const copilot = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "copilot");
    expect(copilot?.authModes).toEqual(["native", "host-provider"]);
    const copilotLaunch = await copilot?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1/",
      apiKey: "kfw-cp-key",
      model: "glm-5",
      env: {},
    });
    expect(copilotLaunch?.env).toEqual({
      COPILOT_PROVIDER_BASE_URL: "http://127.0.0.1:9999/v1",
      COPILOT_PROVIDER_TYPE: "openai",
      COPILOT_MODEL: "glm-5",
      COPILOT_PROVIDER_API_KEY: "kfw-cp-key",
    });
    expect(copilotLaunch?.unsetEnv).toContain("GITHUB_TOKEN");

    const antigravity = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "antigravity",
    );
    expect(antigravity?.displayName).toBe("Google Antigravity");
    expect(antigravity?.spawnArgs({ authMode: "native" })).toEqual(["acp"]);

    const gemini = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "gemini");
    expect(gemini?.displayName).toBe("Gemini CLI");
  });
});

describe("host-provider 注入配置与真实 CLI 联调验证", () => {
  it("默认对话模型使用自己的协议和地址，已停用或移除的选择不会发给其他模型", () => {
    const settings = {
      protocol: "openai-compatible" as const,
      apiKey: "kfw-key",
      baseUrl: "https://example.org/v1",
      compat: { endpoints: { responses: "https://example.org/custom/v1" } },
      models: [
        { id: "paint", name: "绘画", capability: "image" as const },
        {
          id: "disabled",
          name: "停用",
          capability: "chat" as const,
          enabled: false,
        },
        {
          id: "org/model",
          name: "聊天",
          capability: "chat" as const,
          chatApi: "responses" as const,
        },
      ],
    };
    expect(localAgentHostProvider("deepseek", settings)).toMatchObject({
      model: "org/model",
      baseUrl: "https://example.org/custom/v1",
      useResponsesApi: true,
    });
    expect(localAgentHostProvider("opencode", settings)).toBeUndefined();
    expect(localAgentHostProvider("codex", settings)?.model).toBe("org/model");
    expect(
      localAgentHostProvider("codex", {
        ...settings,
        headers: { "X-Gateway": "local" },
      }),
    ).toBeUndefined();
    for (const driver of [
      "command-code",
      "qoder",
      "cline",
      "droid",
      "gemini",
      "mistral-vibe",
    ]) {
      const spec = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === driver);
      expect(spec?.authModes).toEqual(["native"]);
      expect(localAgentHostProvider(driver, settings)).toBeUndefined();
    }
    for (const name of ["missing", "disabled", "paint"]) {
      expect(
        localAgentHostProvider("deepseek", settings, name),
      ).toBeUndefined();
    }
  });

  it("DeepSeek Harness 保留带斜杠的模型名，按宿主协议写入隔离配置", async () => {
    const deepseek = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "deepseek",
    );
    expect(deepseek?.prepareHostProviderLaunch).toBeTypeOf("function");
    expect(deepseek?.formatModelWireValue?.("org/model", "host-provider")).toBe(
      JSON.stringify(["kenfutwork", "org/model"]),
    );
    expect(deepseek?.formatModelWireValue?.("org/model", "native")).toBe(
      JSON.stringify(["org", "model"]),
    );
    await expect(
      deepseek?.prepareHostProviderLaunch?.({
        protocol: "openai-compatible",
        baseUrl: "http://127.0.0.1:1/v1",
        apiKey: "kfw-key",
        env: {},
      }),
    ).rejects.toThrow("选择对话模型");

    for (const [protocol, useResponsesApi, api] of [
      ["openai-compatible", false, "openai-completions"],
      ["openai-compatible", true, "openai-responses"],
      ["anthropic", false, "anthropic-messages"],
    ] as const) {
      const prepared = await deepseek?.prepareHostProviderLaunch?.({
        protocol,
        useResponsesApi,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "kfw-secret",
        model: "org/model",
        env: {},
      });
      const dshHome = prepared?.env?.DSH_HOME;
      if (!dshHome) throw new Error("未生成独立配置目录");
      try {
        const text = readFileSync(`${dshHome}/cordis.patch.yml`, "utf8");
        expect(deepseek?.isSignedIn?.(prepared.env ?? {})).toBe(true);
        expect(text).not.toContain("kfw-secret");
        expect(prepared.env?.KENFUTWORK_DSH_API_KEY).toBe("kfw-secret");
        expect(loadYaml(text)).toContainEqual({
          id: "llm-pi-ai",
          config: {
            providers: {
              kenfutwork: {
                api,
                apiKeyEnv: "KENFUTWORK_DSH_API_KEY",
                baseURL: "http://127.0.0.1:9999/v1",
                models: [{ id: "org/model" }],
              },
            },
          },
        });
      } finally {
        await prepared.cleanup?.();
      }
      expect(existsSync(dshHome)).toBe(false);
    }
  });

  it("opencode 通过 OPENCODE_CONFIG_CONTENT 注入 OpenAI/Anthropic 并清理继承环境变量", async () => {
    const opencode = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "opencode",
    );
    expect(opencode?.prepareHostProviderLaunch).toBeTypeOf("function");
    const preparedOpenAi = await opencode?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:8888/v1",
      apiKey: "kfw-oc-key",
      model: "kfw-oc-model",
      env: {},
    });
    expect(preparedOpenAi?.unsetEnv).toContain("OPENCODE_API_KEY");
    expect(preparedOpenAi?.unsetEnv).toContain("OPENAI_API_KEY");
    const openAiCfg = JSON.parse(
      preparedOpenAi?.env?.OPENCODE_CONFIG_CONTENT ?? "{}",
    );
    expect(openAiCfg.model).toBe("kenfutwork/kfw-oc-model");
    expect(openAiCfg.provider.kenfutwork.npm).toBe("@ai-sdk/openai-compatible");
    expect(openAiCfg.provider.kenfutwork.options.baseURL).toBe(
      "http://127.0.0.1:8888/v1",
    );

    const preparedAnthropic = await opencode?.prepareHostProviderLaunch?.({
      protocol: "anthropic",
      baseUrl: "http://127.0.0.1:7777/v1",
      apiKey: "kfw-anth-key",
      model: "claude-probe",
      env: {},
    });
    const anthCfg = JSON.parse(
      preparedAnthropic?.env?.OPENCODE_CONFIG_CONTENT ?? "{}",
    );
    expect(anthCfg.provider.kenfutwork.npm).toBe("@ai-sdk/anthropic");
    expect(anthCfg.provider.kenfutwork.options.baseURL).toBe(
      "http://127.0.0.1:7777/v1",
    );
    expect(
      opencode?.formatModelWireValue?.("claude-probe", "host-provider"),
    ).toBe("kenfutwork/claude-probe");
    expect(
      opencode?.formatModelWireValue?.("kenfutwork/review", "host-provider"),
    ).toBe("kenfutwork/kenfutwork/review");
    expect(
      opencode?.formatModelWireValue?.("opencode/big-pickle", "native"),
    ).toBe("opencode/big-pickle");
  });

  it("DeepSeek Harness 拒绝指定模型时不会把正文发给默认模型", {
    timeout: 60_000,
  }, async ({ skip, onTestFinished }) => {
    const cli = await findLocalCli({ names: ["dsh"], cacheTtlMs: 0 });
    if (!cli) return skip("本机未安装 DeepSeek Harness");
    const spec = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === "deepseek");
    if (!spec?.prepareHostProviderLaunch) throw new Error("缺少 DeepSeek 驱动");
    const probe = await startLocalProbeServer();
    onTestFinished(() => probe.close());
    const prepared = await spec.prepareHostProviderLaunch({
      protocol: "openai-compatible",
      model: "default-model",
      baseUrl: probe.url,
      apiKey: "kfw-probe",
      env: {},
    });
    onTestFinished(() => prepared.cleanup?.());
    const provider = createAcpHarnessProvider(spec, () => ({
      authMode: "native",
      model: "kenfutwork/missing-model",
      env: { ...process.env, ...prepared.env },
    }));
    const session = await provider.open({
      systemPrompt: "Test",
      runId: "run-acp-model",
      sessionId: "sess-acp-model",
      conversationId: "conv-acp-model",
      tools: { catalog: [], execute: async () => ({}) },
    });
    onTestFinished(() => session.release?.());
    const failures: string[] = [];
    for await (const event of session.stream({
      messages: [{ content: "只交给指定模型" }],
    })) {
      if (event.type === "run.failed") failures.push(event.error.message);
    }
    expect(probe.hits.map((hit) => JSON.parse(hit.body).model)).toEqual([]);
    expect(failures).toEqual([
      "DeepSeek Harness 未能切换模型，请检查智能体的模型设置。",
    ]);
  });

  it("真实 DeepSeek Harness 与 OpenCode 走 host-provider 时确实请求宿主注入端点与模型", {
    timeout: 60_000,
  }, async () => {
    const dshCli = await findLocalCli({ names: ["dsh"], cacheTtlMs: 0 });
    const ocCli = await findLocalCli({ names: ["opencode"], cacheTtlMs: 0 });
    const probe = await startLocalProbeServer();
    try {
      const makeCtx = (id: string) => ({
        systemPrompt: "Test",
        runId: `run-${id}`,
        sessionId: `sess-${id}`,
        conversationId: `conv-${id}`,
        tools: { catalog: [], execute: async () => ({}) },
      });

      for (const [cli, driver, path] of [
        [dshCli, "deepseek", "/v1/chat/completions"],
        [dshCli, "deepseek", "/v1/responses"],
        [dshCli, "deepseek", "/v1/messages"],
        [ocCli, "opencode", "/v1/chat/completions"],
        [ocCli, "opencode", "/v1/messages"],
      ] as const) {
        if (!cli) continue;
        probe.hits.length = 0;
        const spec = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === driver);
        if (!spec) throw new Error(`缺少 ${driver} 驱动`);
        const anthropic = path === "/v1/messages";
        const apiKey = `kfw-${driver}-token`;
        const model =
          driver === "opencode" && anthropic
            ? "kenfutwork/review"
            : `org/kfw-${driver}-model`;
        const context = makeCtx(`${driver}-${path.split("/").at(-1)}`);
        const provider = createAcpHarnessProvider(spec, () => ({
          authMode: "host-provider",
          hostProvider: {
            baseUrl: anthropic ? new URL(probe.url).origin : probe.url,
            apiKey,
            headers: { "X-Kfw-Session": "{{sessionId}}" },
            model,
            protocol: anthropic ? "anthropic" : "openai-compatible",
            useResponsesApi: path === "/v1/responses",
          },
        }));
        const session = await provider.open(context);
        try {
          for await (const ev of session.stream({
            messages: [{ content: "Reply OK" }],
          })) {
            if (ev.type === "run.failed" || ev.type === "run.completed") break;
          }
        } finally {
          await session.release?.();
        }
        const hit = probe.hits[0];
        expect(hit?.url?.split("?")[0], driver).toBe(path);
        expect(hit?.session).toBe(context.sessionId);
        if (anthropic) expect(hit?.apiKeyHeader).toBe(apiKey);
        else expect(hit?.authorization).toBe(`Bearer ${apiKey}`);
        expect(JSON.parse(hit?.body ?? "{}").model).toBe(model);
      }
    } finally {
      await probe.close();
    }
  });

  it("真实 DeepSeek Harness 与 OpenCode 经宿主 MCP 工具桥完成 db_query 端到端往返调用", {
    timeout: 90_000,
  }, async ({ skip }) => {
    const dshCli = await findLocalCli({ names: ["dsh"], cacheTtlMs: 0 });
    const ocCli = await findLocalCli({ names: ["opencode"], cacheTtlMs: 0 });
    if (!dshCli && !ocCli) return skip("本机未安装 dsh 或 opencode");

    const targets = [
      ...(dshCli ? (["deepseek"] as const) : []),
      ...(ocCli ? (["opencode"] as const) : []),
    ];

    for (const driver of targets) {
      let step = 0;
      const hostCalls: Array<{ name: string; args: Record<string, unknown> }> =
        [];
      const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => {
          body += chunk.toString("utf8");
        });
        req.on("end", () => {
          const payload = JSON.parse(body) as {
            model: string;
            stream?: boolean;
            tools?: Array<{ function?: { name?: string }; name?: string }>;
            messages?: unknown[];
          };
          const toolNames =
            payload.tools?.map((t) => t.function?.name ?? t.name ?? "") ?? [];
          const dbTool = toolNames.find((name) => name.includes("db_query"));
          if (!dbTool) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                id: "c0",
                object: "chat.completion",
                model: payload.model,
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "NO_DB_TOOL" },
                    finish_reason: "stop",
                  },
                ],
              }),
            );
            return;
          }
          step += 1;
          const isStream = Boolean(payload.stream);
          if (step === 1) {
            const argsJson = JSON.stringify({ sql: "SELECT 42" });
            if (isStream) {
              res.writeHead(200, { "content-type": "text/event-stream" });
              res.write(
                `data: ${JSON.stringify({
                  id: "c1",
                  object: "chat.completion.chunk",
                  model: payload.model,
                  choices: [
                    {
                      index: 0,
                      delta: {
                        role: "assistant",
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_1",
                            type: "function",
                            function: { name: dbTool, arguments: argsJson },
                          },
                        ],
                      },
                      finish_reason: null,
                    },
                  ],
                })}\n\n`,
              );
              res.write(
                `data: ${JSON.stringify({
                  id: "c1",
                  object: "chat.completion.chunk",
                  model: payload.model,
                  choices: [
                    { index: 0, delta: {}, finish_reason: "tool_calls" },
                  ],
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              res.end();
            } else {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(
                JSON.stringify({
                  id: "c1",
                  object: "chat.completion",
                  model: payload.model,
                  choices: [
                    {
                      index: 0,
                      message: {
                        role: "assistant",
                        content: null,
                        tool_calls: [
                          {
                            id: "call_1",
                            type: "function",
                            function: { name: dbTool, arguments: argsJson },
                          },
                        ],
                      },
                      finish_reason: "tool_calls",
                    },
                  ],
                }),
              );
            }
          } else {
            const seen = JSON.stringify(payload.messages ?? []).includes(
              "MAGIC_42",
            );
            const text = seen ? "RESULT_OK:MAGIC_42" : "RESULT_MISSING";
            if (isStream) {
              res.writeHead(200, { "content-type": "text/event-stream" });
              res.write(
                `data: ${JSON.stringify({
                  id: "c2",
                  object: "chat.completion.chunk",
                  model: payload.model,
                  choices: [
                    {
                      index: 0,
                      delta: { role: "assistant", content: text },
                      finish_reason: null,
                    },
                  ],
                })}\n\n`,
              );
              res.write(
                `data: ${JSON.stringify({
                  id: "c2",
                  object: "chat.completion.chunk",
                  model: payload.model,
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                })}\n\n`,
              );
              res.write("data: [DONE]\n\n");
              res.end();
            } else {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(
                JSON.stringify({
                  id: "c2",
                  object: "chat.completion",
                  model: payload.model,
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: text },
                      finish_reason: "stop",
                    },
                  ],
                }),
              );
            }
          }
        });
      });

      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const address = server.address();
        if (!address || typeof address === "string") {
          throw new Error("无法获取回环端口");
        }
        const spec = OPENMAUSBOT_ACP_SPECS.find((item) => item.id === driver);
        if (!spec) throw new Error(`缺少 ${driver} 驱动`);
        const provider = createAcpHarnessProvider(spec, () => ({
          authMode: "host-provider",
          hostProvider: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: "kfw-bridge-key",
            model: "kfw-bridge-model",
            protocol: "openai-compatible",
          },
        }));
        const events: Array<Record<string, unknown>> = [];
        const session = await provider.open({
          systemPrompt: "test",
          runId: `run-bridge-${driver}`,
          sessionId: `sess-bridge-${driver}`,
          conversationId: `conv-bridge-${driver}`,
          externalNativeTools: true,
          tools: {
            catalog: [
              {
                name: "db_list_connections",
                description: "List DB connections",
                parameters: z.toJSONSchema(z.object({}).strict()) as Record<
                  string,
                  unknown
                >,
              },
              {
                name: "team_task_create",
                description: "Create team board task",
                parameters: z.toJSONSchema(
                  z
                    .object({
                      title: z.string().trim().min(1).max(200),
                      depends_on: z.array(z.uuid()).optional(),
                    })
                    .strict(),
                ) as Record<string, unknown>,
              },
              {
                name: "db_query",
                description: "Query DB",
                parameters: z.toJSONSchema(
                  z
                    .object({
                      sql: z.string().min(1),
                    })
                    .strict(),
                ) as Record<string, unknown>,
              },
            ],
            execute: async (name, args) => {
              hostCalls.push({ name, args });
              return { modelContent: [{ type: "text", text: "MAGIC_42" }] };
            },
          },
        });
        try {
          for await (const ev of session.stream({
            messages: [{ content: "query db" }],
          })) {
            events.push(ev as unknown as Record<string, unknown>);
            if (ev.type === "run.failed" || ev.type === "run.completed") break;
          }
        } finally {
          await session.release?.();
        }
        expect(hostCalls, driver).toEqual([
          { name: "db_query", args: { sql: "SELECT 42" } },
        ]);
        const reply = events
          .filter((ev) => ev.type === "message.delta")
          .map((ev) => String(ev.delta ?? ""))
          .join("");
        expect(reply, driver).toContain("MAGIC_42");
        expect(events.at(-1)?.type, driver).toBe("run.completed");
        // 宿主桥工具不得泄漏为重复的 external-native 工具事件。
        const leakedHostToolEvents = events.filter(
          (ev) =>
            (ev.type === "tool.started" || ev.type === "tool.completed") &&
            String(ev.toolName ?? "").includes("db_query"),
        );
        expect(leakedHostToolEvents, driver).toEqual([]);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });
});

describe("kenfutwork-local-agents 插件卸载/停用门控", () => {
  it("卸载或停用后撤销外部驱动与派发工具，保留历史读取并拒绝继续对话", async () => {
    const app = Fastify();
    const capabilities = new CapabilityRegistryImpl();
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const { ctx, state } = createFakeContext({
      app,
      capabilities,
      tools,
      pluginsInstalled: true,
      pluginsEnabled: true,
    });
    const plugin = createLocalAgentsPlugin();
    plugin.apply(ctx as never);
    // 等待异步启动库存检查提交。
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(
      findRegisteredHarnessProvider(
        capabilities
          .list<RegisteredHarnessProvider>(AGENT_HARNESS_PROVIDER_CAPABILITY)
          .map((item) => item.value),
        "deepseek:default",
      ),
    ).toBeDefined();

    const lifecycle = capabilities.list<PluginStateLifecycle>(
      PLUGIN_STATE_LIFECYCLE_CAPABILITY,
    )[0]?.value;
    expect(lifecycle).toBeDefined();

    const previousRecord = {
      id: "local__kenfutwork-local-agents",
      name: LOCAL_AGENTS_PLUGIN_BUNDLE_NAME,
      enabled: true,
    } as never;

    // 模拟卸载
    state.installed = false;
    state.enabled = false;
    await lifecycle?.onStateRevoking?.({
      reason: "uninstall",
      previous: previousRecord,
      current: null,
    });
    lifecycle?.afterStateChanged?.({
      reason: "uninstall",
      previous: previousRecord,
      current: null,
    });

    expect(
      capabilities.list<RegisteredHarnessProvider>(
        AGENT_HARNESS_PROVIDER_CAPABILITY,
      ),
    ).toHaveLength(0);

    // 模拟重新安装启用
    state.installed = true;
    state.enabled = true;
    lifecycle?.afterStateChanged?.({
      reason: "install",
      previous: null,
      current: previousRecord,
    });
    expect(
      findRegisteredHarnessProvider(
        capabilities
          .list<RegisteredHarnessProvider>(AGENT_HARNESS_PROVIDER_CAPABILITY)
          .map((item) => item.value),
        "opencode:default",
      ),
    ).toBeDefined();

    // 模拟停用
    state.enabled = false;
    await lifecycle?.onStateRevoking?.({
      reason: "disable",
      previous: previousRecord,
      current: {
        ...(previousRecord as object),
        enabled: false,
      } as never,
    });
    expect(
      capabilities.list<RegisteredHarnessProvider>(
        AGENT_HARNESS_PROVIDER_CAPABILITY,
      ),
    ).toHaveLength(0);

    await app.close();
  });

  it("群聊路由在插件禁用时保留历史列表、停止与删除，拒绝新建群聊、改绑与发消息", async () => {
    const app = Fastify();
    let enabled = false;
    let dispatched = 0;
    let deleted = false;
    const historyItem = {
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "22222222-2222-4222-8222-222222222222",
      title: "历史群聊",
      conversationKind: "group" as const,
      agentRef: null,
      groupAdminAgentRef: "deepseek:default",
      groupMembers: [
        {
          agentRef: "deepseek:default",
          displayName: "DeepSeek Harness",
          iconKind: "deepseek" as const,
          role: "admin" as const,
        },
        {
          agentRef: "opencode:default",
          displayName: "OpenCode",
          iconKind: "opencode" as const,
          role: "member" as const,
        },
      ],
      updatedAt: "2026-12-24T08:00:00.000Z",
    };
    const service: GroupChatService = {
      listConversations: async () => [historyItem],
      getConversation: async (_actor, id) =>
        id === historyItem.id ? historyItem : null,
      createGroupChat: async () => historyItem,
      setSingleConversationAgent: async () => historyItem,
      recordAndResolveGroupMessage: async () => ({
        id: "msg-1",
        sendId: "send-1",
        targets: ["deepseek:default"],
        replayed: false,
      }),
      deleteGroupChat: async () => {
        deleted = true;
        return true;
      },
      updateGroupChat: async (_actor, id, patch) =>
        id === historyItem.id
          ? {
              ...historyItem,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
              ...(patch.archived !== undefined
                ? { archived: patch.archived }
                : {}),
              ...(patch.unread !== undefined ? { unread: patch.unread } : {}),
            }
          : null,
    };
    registerGroupChatRoutes(app, {
      localAccess: {
        authenticate: async () => ({
          instanceId: "inst-1",
          accessClientId: "client-1",
        }),
      },
      service,
      ensureEnabled: () => enabled,
      dispatchTargets: async () => {
        dispatched += 1;
        return ["run-1"];
      },
    });

    const listRes = await app.inject({
      method: "GET",
      url: "/api/conversations/agents",
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().conversations).toHaveLength(1);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/group-chats",
      payload: {
        title: "新群聊",
        adminAgentRef: "deepseek:default",
        members: historyItem.groupMembers,
      },
    });
    expect(createRes.statusCode).toBe(409);
    expect(createRes.json().error.code).toBe("plugin_disabled");
    expect(createRes.json().error.message).toBe(
      LOCAL_AGENTS_PLUGIN_DISABLED_MESSAGE,
    );

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/conversations/${historyItem.id}/agent`,
      payload: { agentRef: "opencode:default" },
    });
    expect(patchRes.statusCode).toBe(409);
    expect(patchRes.json().error.code).toBe("plugin_disabled");

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/messages`,
      payload: { content: "继续聊" },
    });
    expect(msgRes.statusCode).toBe(409);
    expect(msgRes.json().error.code).toBe("plugin_disabled");
    expect(dispatched).toBe(0);

    const stopRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/stop`,
    });
    expect(stopRes.statusCode).toBe(200);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/group-chats/${historyItem.id}`,
    });
    expect(delRes.statusCode).toBe(200);
    expect(deleted).toBe(true);

    // 重新启用后恢复发消息
    enabled = true;
    const enabledMsgRes = await app.inject({
      method: "POST",
      url: `/api/group-chats/${historyItem.id}/messages`,
      payload: { content: "恢复后继续聊" },
    });
    expect(enabledMsgRes.statusCode).toBe(200);
    expect(dispatched).toBe(1);

    await app.close();
  });

  it("dispatch_group_member 真实消费成员 streamRun 并回传结果汇总，且支持取消联动", async () => {
    const app = Fastify();
    const capabilities = new CapabilityRegistryImpl();
    const tools = new ToolRegistryImpl(new AgentRunEventBus());
    const streamedRunIds: string[] = [];
    const canceledRunIds: string[] = [];
    const createdOptions: Array<Record<string, unknown>> = [];
    const groupId = "11111111-1111-4111-8111-111111111111";
    const members = [
      {
        agentRef: "claude-code:default",
        displayName: "Claude Code",
        iconKind: "claude-code" as const,
        role: "admin" as const,
      },
      {
        agentRef: "codex:default",
        displayName: "Codex",
        iconKind: "codex" as const,
        role: "member" as const,
      },
    ];
    const services: Record<string, unknown> = {
      capabilities,
      tools,
      localAccess: {
        authenticate: async () => ({
          instanceId: "inst-1",
          accessClientId: "client-1",
        }),
      },
      localInstance: {
        getContext: async () => ({
          instanceId: "inst-1",
          accessClientId: null,
        }),
      },
      persistence: {
        forInstance: () => ({
          query: async () => [],
          queryOne: async (sql: string) => {
            if (sql.includes("from public.code_ui_sessions")) {
              return {
                id: groupId,
                project_id: "22222222-2222-4222-8222-222222222222",
                state: { title: "测试群聊" },
                conversation_kind: "group",
                agent_ref: "claude-code:default",
                group_admin_agent_ref: "claude-code:default",
                group_members: members,
                updated_at: "2026-12-24T08:00:00.000Z",
              };
            }
            if (
              sql.includes("insert into public.group_chat_dispatch_receipts")
            ) {
              return {
                message_id: "msg-member-1",
                send_id: "grp_test_1",
                fingerprint: "fp",
                targets: ["codex:default"],
              };
            }
            return null;
          },
          execute: async () => {},
        }),
      },
      settings: {
        getInstanceSettings: async () => ({
          cliDriverPreferences: {},
          cliDriverProbeCacheTtlMs: 0,
          groupChatMaxActiveMembers: 4,
        }),
      },
      modelProviders: { resolveCredentials: async () => null },
      agentRuns: {
        createRun: (
          input: Record<string, unknown>,
          opts: Record<string, unknown>,
        ) => {
          createdOptions.push({ input, opts });
          return {
            runId: "member-run-1",
            sessionId: groupId,
            conversationId: groupId,
            status: "accepted",
          };
        },
        async *streamRun(runId: string) {
          streamedRunIds.push(runId);
          const ts = new Date().toISOString();
          yield {
            type: "run.started",
            runId,
            sessionId: groupId,
            conversationId: groupId,
            timestamp: ts,
          };
          yield {
            type: "tool.started",
            runId,
            toolCallId: "tc-1",
            toolName: "commandExecution",
            source: "external-native",
            timestamp: ts,
          };
          yield {
            type: "message.delta",
            runId,
            messageId: "m-1",
            delta: "Codex 已完成后端重构并通过测试。",
            timestamp: ts,
          };
          yield {
            type: "run.completed",
            runId,
            stopReason: "completed",
            timestamp: ts,
          };
        },
        cancelRun: (runId: string) => {
          canceledRunIds.push(runId);
        },
      },
    };
    const ctx = {
      app,
      env: {},
      get: (key: string) => services[key],
      tryGet: (key: string) => services[key],
      effect: () => {},
    };
    const plugin = createLocalAgentsPlugin();
    plugin.apply(ctx as never);

    const derivedRoles: Array<{ role: string; agentId?: string }> = [];
    const fakeScopeHandle = {
      role: "main",
      agentId: "main",
      derive: (role: string, agentId?: string) => {
        derivedRoles.push({ role, ...(agentId ? { agentId } : {}) });
        return {
          role,
          agentId: agentId ?? "worker",
          describe: fakeScopeHandle.describe,
        };
      },
      describe: () => ({
        instanceId: "inst-1",
        taskId: groupId,
        projectId: "22222222-2222-4222-8222-222222222222",
        rootDirectory: "/tmp/repo",
        additionalDirectories: [],
        sandboxMode: "workspace-write",
        generation: 1,
      }),
    };

    const resolved = tools.resolveRunTools({
      preset: "code",
      scopeHandle: fakeScopeHandle as never,
      backendFactory: () => ({}) as never,
    });
    const dispatchTool = resolved.find(
      (entry) => entry.name === "dispatch_group_member",
    );
    expect(dispatchTool).toBeDefined();
    if (!dispatchTool) throw new Error("缺少 dispatch_group_member 工具");

    // 子成员会话（delegationDepth > 0）不应暴露 dispatch_group_member，阻止无限递归派发
    const childResolved = tools.resolveRunTools({
      preset: "code",
      delegationDepth: 1,
      scopeHandle: fakeScopeHandle.derive("worker", "codex:default") as never,
      backendFactory: () => ({}) as never,
    });
    expect(
      childResolved.find((entry) => entry.name === "dispatch_group_member"),
    ).toBeUndefined();

    const result = (await dispatchTool.execute(
      {
        agentRef: "codex:default",
        prompt: "重构 auth 模块并跑测试",
      },
      {
        actor: { instanceId: "inst-1", accessClientId: "client-1" },
        scopeHandle: fakeScopeHandle as never,
      },
    )) as Record<string, unknown>;

    expect(streamedRunIds).toEqual(["member-run-1"]);
    expect(derivedRoles).toContainEqual({
      role: "worker",
      agentId: "codex:default",
    });
    expect(result).toMatchObject({
      dispatched: true,
      background: false,
      runId: "member-run-1",
      status: "completed",
      reply: "Codex 已完成后端重构并通过测试。",
      toolsUsed: ["commandExecution"],
    });
    expect(createdOptions[0]?.opts).toMatchObject({
      harnessId: "codex:default",
      threadId: `${groupId}:member:codex:default`,
      delegationDepth: 1,
    });
    const createdScope = (
      createdOptions[0]?.opts as {
        scopeHandle?: { role?: string; agentId?: string };
      }
    )?.scopeHandle;
    expect(createdScope?.role).toBe("worker");
    expect(createdScope?.agentId).toBe("codex:default");
    const roleInstructions = (
      createdOptions[0]?.opts as { roleInstructions?: string } | undefined
    )?.roleInstructions;
    expect(String(roleInstructions)).toContain("Codex");
    expect(canceledRunIds).toEqual([]);

    // 已取消的父信号必须立即阻断派发，不得启动新的成员 Run
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      dispatchTool.execute(
        {
          agentRef: "codex:default",
          prompt: "取消后不应执行",
        },
        {
          actor: { instanceId: "inst-1", accessClientId: "client-1" },
          scopeHandle: fakeScopeHandle as never,
          signal: aborted.signal,
        },
      ),
    ).rejects.toThrow();
    expect(streamedRunIds).toEqual(["member-run-1"]);

    await app.close();
  });
});
