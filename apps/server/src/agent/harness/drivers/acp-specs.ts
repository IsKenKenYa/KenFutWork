/**
 * 全部吸收自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/ 与使用 @cursor/sdk 的 grok-build/）的 ACP 驱动清单。
 *
 * 每个条目描述：CLI 名称、ACP 启动参数、原生登录态探测、登录目录白名单与宿主供应商注入映射。
 * 修改说明：统一收敛为 KenFutWork `AcpDriverSpec`，保留各 CLI 自带原生工具。
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { dump as dumpYaml } from "js-yaml";
import { ClientFacingRunError } from "../../../utils/error-sanitizer.js";
import type { AcpDriverSpec } from "../acp-client.js";

function homeOf(env: Record<string, string | undefined>): string {
  return env.USERPROFILE || env.HOME || homedir();
}

function hasNonEmptyEnv(
  env: Record<string, string | undefined>,
  keys: readonly string[],
): boolean {
  return keys.some((key) => Boolean(env[key]?.trim()));
}

function hasJsonField(filePath: string, key: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<
      string,
      unknown
    >;
    const value = parsed[key];
    return typeof value === "string" && value.trim().length > 0;
  } catch {
    return false;
  }
}

function hasDeepSeekCredential(
  env: Record<string, string | undefined>,
): boolean {
  if (hasNonEmptyEnv(env, ["DEEPSEEK_API_KEY"])) return true;
  const dshDir = env.DSH_HOME?.trim() || join(homeOf(env), ".dsh");
  if (
    existsSync(join(dshDir, "cordis.patch.yml")) ||
    existsSync(join(dshDir, "profiles", "acp", "cordis.patch.yml"))
  )
    return true;
  const credPath = join(dshDir, ".credentials.yaml");
  try {
    const content = readFileSync(credPath, "utf8");
    return (
      /DEEPSEEK_API_KEY\s*:\s*\S+/u.test(content) || content.trim().length > 0
    );
  } catch {
    return existsSync(join(dshDir, "settings.yaml"));
  }
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function normalizeEndpoint(baseUrl: string, protocol?: string): string {
  const endpoint = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "anthropic" && endpoint && !endpoint.endsWith("/v1")) {
    return `${endpoint}/v1`;
  }
  return endpoint;
}

function deepseekWireValue(model: string, authMode?: string): string {
  if (authMode === "host-provider")
    return JSON.stringify(["kenfutwork", model]);
  const slash = model.indexOf("/");
  if (slash > 0 && slash < model.length - 1) {
    return JSON.stringify([model.slice(0, slash), model.slice(slash + 1)]);
  }
  return model;
}

export const OPENMAUSBOT_ACP_SPECS: readonly AcpDriverSpec[] = [
  {
    id: "deepseek",
    displayName: "DeepSeek Harness",
    iconKind: "deepseek",
    cliNames: ["dsh"],
    spawnArgs: () => ["--profile", "acp"],
    isSignedIn: hasDeepSeekCredential,
    loginHint: "请先完成 dsh 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["DEEPSEEK_API_KEY"],
    nativeConfigDirs: [".dsh"],
    selectModelConfigId: "model",
    formatModelWireValue: deepseekWireValue,
    // 使用 DSH 自带的 llm-pi-ai 路由，宿主密钥只交给本次选定的供应商。
    async prepareHostProviderLaunch({
      apiKey,
      baseUrl,
      headers,
      model,
      protocol,
      useResponsesApi,
    }) {
      const effectiveModel = model?.trim();
      if (!effectiveModel) {
        throw new ClientFacingRunError(
          "请在智能体设置中为 DeepSeek Harness 选择对话模型。",
        );
      }
      if (protocol !== "anthropic" && protocol !== "openai-compatible") {
        throw new ClientFacingRunError(
          "请为 DeepSeek Harness 选择 OpenAI 或 Anthropic 兼容的聊天模型。",
        );
      }
      if (!baseUrl?.trim())
        throw new ClientFacingRunError("请在供应商设置中填写模型接口地址。");
      const api =
        protocol === "anthropic"
          ? "anthropic-messages"
          : useResponsesApi
            ? "openai-responses"
            : "openai-completions";
      const settingsYaml = dumpYaml([
        {
          id: "acp",
          config: { provider: "kenfutwork", model: effectiveModel },
        },
        {
          id: "llm-pi-ai",
          config: {
            providers: {
              kenfutwork: {
                api,
                apiKeyEnv: "KENFUTWORK_DSH_API_KEY",
                baseURL: baseUrl.trim(),
                ...(headers ? { headers } : {}),
                models: [{ id: effectiveModel }],
              },
            },
          },
        },
      ]);
      const tempHome = await mkdtemp(join(tmpdir(), "kenfutwork-dsh-"));
      await writeFile(join(tempHome, "cordis.patch.yml"), settingsYaml, {
        encoding: "utf8",
        mode: 0o600,
      });
      return {
        env: {
          DSH_HOME: tempHome,
          KENFUTWORK_DSH_API_KEY: apiKey,
        },
        cleanup: () => rm(tempHome, { recursive: true, force: true }),
      };
    },
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    iconKind: "opencode",
    cliNames: ["opencode"],
    spawnArgs: () => ["acp"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, [
        "OPENCODE_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
      ]) ||
      existsSync(
        join(homeOf(env), ".local", "share", "opencode", "auth.json"),
      ) ||
      existsSync(join(homeOf(env), ".config", "opencode", "opencode.jsonc")) ||
      existsSync(join(homeOf(env), ".config", "opencode", "opencode.json")),
    loginHint: "请先运行 opencode auth login，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["OPENCODE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
    nativeConfigDirs: [".config/opencode", ".local/share/opencode"],
    selectModelConfigId: "model",
    formatModelWireValue: (model, authMode) =>
      authMode === "host-provider" ? `kenfutwork/${model}` : model,
    hostProviderEnv: ({ apiKey, baseUrl, protocol }) =>
      protocol === "anthropic"
        ? {
            ...(apiKey ? { ANTHROPIC_API_KEY: apiKey } : {}),
            ...(baseUrl ? { ANTHROPIC_BASE_URL: baseUrl } : {}),
          }
        : {
            ...(apiKey
              ? { OPENCODE_API_KEY: apiKey, OPENAI_API_KEY: apiKey }
              : {}),
            ...(baseUrl ? { OPENAI_BASE_URL: baseUrl } : {}),
          },
    // OpenCode v1.18+ 通过 OPENCODE_CONFIG_CONTENT 注入自定义供应商；
    // 同时清理继承的 API Key / BASE_URL 环境变量，确保严格使用宿主选择的供应商与模型。
    prepareHostProviderLaunch({ apiKey, baseUrl, model, protocol, headers }) {
      const effectiveModel = model?.trim();
      if (!effectiveModel) {
        throw new Error(
          "OpenCode 使用 KenFutWork 模型时缺少可用模型 ID，请先在供应商中选择模型。",
        );
      }
      const npm =
        protocol === "anthropic"
          ? "@ai-sdk/anthropic"
          : "@ai-sdk/openai-compatible";
      const options: Record<string, string> = {};
      // Anthropic SDK 在网关根地址追加 /v1/messages，OpenCode 的 AI SDK 仅追加 /messages。
      const endpoint = baseUrl?.trim().replace(/\/+$/, "");
      if (endpoint)
        options.baseURL =
          protocol === "anthropic" && !endpoint.endsWith("/v1")
            ? `${endpoint}/v1`
            : endpoint;
      if (apiKey?.trim()) options.apiKey = apiKey.trim();
      const content = {
        model: `kenfutwork/${effectiveModel}`,
        provider: {
          kenfutwork: {
            npm,
            name: "KenFutWork",
            options,
            models: {
              [effectiveModel]: {
                name: effectiveModel,
                tool_call: true,
                reasoning: true,
                ...(headers ? { headers } : {}),
              },
            },
          },
        },
      };
      return {
        unsetEnv: [
          "OPENCODE_API_KEY",
          "OPENAI_API_KEY",
          "ANTHROPIC_API_KEY",
          "OPENAI_BASE_URL",
          "ANTHROPIC_BASE_URL",
        ],
        env: {
          OPENCODE_CONFIG_CONTENT: JSON.stringify(content),
        },
      };
    },
  },
  {
    id: "command-code",
    displayName: "Command Code",
    iconKind: "command-code",
    cliNames: ["command-code", "cmdc", "commandcode"],
    spawnArgs: () => ["acp"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["COMMAND_CODE_API_KEY"]) ||
      hasJsonField(join(homeOf(env), ".commandcode", "auth.json"), "apiKey"),
    loginHint:
      process.platform === "win32"
        ? "请先在终端运行 cmdc login 登录（Command Code 的 ACP 模式暂要求先登录账号，无法跳过登录直接注入模型）。"
        : "请先运行 cmd login 登录（Command Code 的 ACP 模式暂要求先登录账号，无法跳过登录直接注入模型）。",
    authModes: ["native"],
    credentialEnv: ["COMMAND_CODE_API_KEY"],
    nativeConfigDirs: [".commandcode"],
    selectModelConfigId: "model",
    buildPromptText: ({ systemPrompt, historyText, userText }) => {
      const blocks: string[] = [];
      if (systemPrompt.trim()) {
        blocks.push(
          `<kfw_assistant_instructions>\n${systemPrompt.trim()}\n</kfw_assistant_instructions>`,
        );
      }
      if (historyText.trim()) {
        blocks.push(`[Earlier Conversation]\n${historyText.trim()}`);
      }
      blocks.push(`<kfw_person_message>\n${userText}\n</kfw_person_message>`);
      return blocks.join("\n\n");
    },
  },
  {
    id: "antigravity",
    displayName: "Google Antigravity",
    iconKind: "antigravity",
    cliNames:
      process.platform === "win32" ? ["agy.exe"] : ["agy", "antigravity"],
    spawnArgs: () => ["acp"],
    requireCompiledOutsideApp: true,
    loginHint: "请先安装并运行 agy acp --login 登录。",
    authModes: ["native"],
    nativeConfigDirs: [".gemini/antigravity"],
  },
  {
    id: "qoder",
    displayName: "Qoder",
    iconKind: "qoder",
    cliNames: ["qodercli", "qoderclicn"],
    spawnArgs: () => ["--acp"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["QODER_PERSONAL_ACCESS_TOKEN"]) ||
      existsSync(join(homeOf(env), ".qoder", ".auth", "user")),
    loginHint: "请先运行 qodercli login 登录。",
    authModes: ["native"],
    credentialEnv: ["QODER_PERSONAL_ACCESS_TOKEN"],
    nativeConfigDirs: [".qoder", ".qoder-cn"],
    selectModelConfigId: "model",
  },
  {
    id: "cline",
    displayName: "Cline",
    iconKind: "cline",
    cliNames: ["cline"],
    spawnArgs: () => ["--acp", "--auto-approve", "false"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["CLINE_API_KEY"]) ||
      existsSync(join(homeOf(env), ".cline")),
    loginHint: "请先完成 Cline 登录。",
    authModes: ["native"],
    credentialEnv: ["CLINE_API_KEY"],
    nativeConfigDirs: [".cline"],
  },
  {
    id: "copilot",
    displayName: "GitHub Copilot",
    iconKind: "copilot",
    cliNames: ["copilot"],
    spawnArgs: () => ["--acp"],
    // VS Code 自带的 copilot-shim\copilot.exe 在未安装真实 Copilot CLI 时 --version 返回退出码 127。
    validateDetected: (detected) => {
      if (detected.version?.trim()) return { ok: true };
      const isVsCodeShim = /copilot-shim/iu.test(detected.binaryPath);
      return {
        ok: false,
        reason: isVsCodeShim
          ? "未安装 GitHub Copilot CLI（检测到 VS Code 占位启动器，请在终端运行 copilot 完成安装）。"
          : "未安装可用的 GitHub Copilot CLI。",
      };
    },
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, [
        "COPILOT_GITHUB_TOKEN",
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "COPILOT_PROVIDER_BASE_URL",
      ]) || existsSync(join(homeOf(env), ".copilot")),
    loginHint: "请先完成 GitHub Copilot 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
    nativeConfigDirs: [".copilot"],
    // GitHub Copilot CLI 官方 BYOK 环境变量：设置后可直接使用自定义 OpenAI/Anthropic 兼容端点，无需 GitHub 登录。
    prepareHostProviderLaunch({ apiKey, baseUrl, model, protocol }) {
      const effectiveModel = model?.trim();
      if (!effectiveModel) {
        throw new ClientFacingRunError(
          "请在智能体设置中为 GitHub Copilot 选择对话模型。",
        );
      }
      if (protocol !== "anthropic" && protocol !== "openai-compatible") {
        throw new ClientFacingRunError(
          "请为 GitHub Copilot 选择 OpenAI 或 Anthropic 兼容的聊天模型。",
        );
      }
      if (!baseUrl?.trim()) {
        throw new ClientFacingRunError("请在供应商设置中填写模型接口地址。");
      }
      return {
        unsetEnv: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
        env: {
          COPILOT_PROVIDER_BASE_URL: baseUrl.trim().replace(/\/+$/, ""),
          COPILOT_PROVIDER_TYPE:
            protocol === "anthropic" ? "anthropic" : "openai",
          COPILOT_MODEL: effectiveModel,
          ...(apiKey?.trim()
            ? { COPILOT_PROVIDER_API_KEY: apiKey.trim() }
            : {}),
        },
      };
    },
  },
  {
    id: "devin",
    displayName: "Devin",
    iconKind: "devin",
    cliNames: ["devin"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先完成 Devin 登录。",
    authModes: ["native"],
  },
  {
    id: "droid",
    displayName: "Droid",
    iconKind: "droid",
    cliNames: ["droid"],
    spawnArgs: () => ["exec", "-o", "acp"],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["FACTORY_API_KEY"]),
    loginHint: "请先完成 Droid 登录。",
    authModes: ["native"],
    credentialEnv: ["FACTORY_API_KEY"],
  },
  {
    id: "gemini",
    displayName: "Gemini CLI",
    iconKind: "gemini",
    cliNames: ["gemini"],
    spawnArgs: ({ model }) => ["--acp", ...(model ? ["-m", model] : [])],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["GEMINI_API_KEY", "GOOGLE_API_KEY"]) ||
      existsSync(join(homeOf(env), ".gemini")),
    loginHint: "请先运行 gemini 完成登录，或设置 GEMINI_API_KEY。",
    authModes: ["native"],
    credentialEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    nativeConfigDirs: [".gemini"],
  },
  {
    id: "grok",
    displayName: "Grok (SuperGrok)",
    iconKind: "grok",
    cliNames: ["grok"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先运行 grok login 完成登录。",
    authModes: ["native"],
  },
  {
    id: "hermes",
    displayName: "Hermes",
    iconKind: "hermes",
    cliNames: ["hermes"],
    spawnArgs: () => ["acp"],
    loginHint: "请先安装并登录 Hermes。",
    authModes: ["native"],
  },
  {
    id: "kimi",
    displayName: "Kimi Code",
    iconKind: "kimi",
    cliNames: ["kimi"],
    spawnArgs: () => ["acp"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["KIMI_API_KEY", "MOONSHOT_API_KEY"]) ||
      existsSync(join(homeOf(env), ".kimi-code", "config.toml")) ||
      existsSync(join(homeOf(env), ".kimi", "config.toml")),
    loginHint: "请先完成 Kimi Code 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
    nativeConfigDirs: [".kimi-code", ".kimi"],
    // Kimi Code CLI 不从普通环境变量读取密钥，需通过隔离的 KIMI_CODE_HOME/config.toml 注入自定义供应商与模型。
    async prepareHostProviderLaunch({
      apiKey,
      baseUrl,
      headers,
      model,
      protocol,
    }) {
      const effectiveModel = model?.trim();
      if (!effectiveModel) {
        throw new ClientFacingRunError(
          "请在智能体设置中为 Kimi Code 选择对话模型。",
        );
      }
      if (protocol !== "anthropic" && protocol !== "openai-compatible") {
        throw new ClientFacingRunError(
          "请为 Kimi Code 选择 OpenAI 或 Anthropic 兼容的聊天模型。",
        );
      }
      if (!baseUrl?.trim()) {
        throw new ClientFacingRunError("请在供应商设置中填写模型接口地址。");
      }
      const modelAlias = `kenfutwork/${effectiveModel}`;
      const providerType =
        protocol === "anthropic" ? "anthropic" : "openai_legacy";
      const lines = [
        `default_model = ${tomlString(modelAlias)}`,
        "",
        "[providers.kenfutwork]",
        `type = ${tomlString(providerType)}`,
        `base_url = ${tomlString(normalizeEndpoint(baseUrl, protocol))}`,
        `api_key = ${tomlString(apiKey ?? "")}`,
      ];
      if (headers && Object.keys(headers).length > 0) {
        lines.push("", "[providers.kenfutwork.custom_headers]");
        for (const [headerName, headerValue] of Object.entries(headers)) {
          lines.push(`${tomlString(headerName)} = ${tomlString(headerValue)}`);
        }
      }
      lines.push(
        "",
        `[models.${tomlString(modelAlias)}]`,
        'provider = "kenfutwork"',
        `model = ${tomlString(effectiveModel)}`,
        "max_context_size = 128000",
        "",
      );
      const tempHome = await mkdtemp(join(tmpdir(), "kenfutwork-kimi-"));
      await writeFile(join(tempHome, "config.toml"), lines.join("\n"), {
        encoding: "utf8",
        mode: 0o600,
      });
      return {
        env: { KIMI_CODE_HOME: tempHome },
        cleanup: () => rm(tempHome, { recursive: true, force: true }),
      };
    },
  },
  {
    id: "kiro",
    displayName: "Kiro",
    iconKind: "kiro",
    cliNames: ["kiro-cli"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 Kiro 登录。",
    authModes: ["native"],
  },
  {
    id: "minimax-code",
    displayName: "MiniMax Code",
    iconKind: "minimax-code",
    cliNames: ["mcode"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 MiniMax Code 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    hostProviderEnv: ({ apiKey, baseUrl, model }) => ({
      ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}),
      ...(baseUrl ? { OPENAI_BASE_URL: baseUrl } : {}),
      ...(model ? { OPENAI_MODEL: model } : {}),
    }),
  },
  {
    id: "mistral-vibe",
    displayName: "Mistral (Vibe)",
    iconKind: "mistral-vibe",
    cliNames: ["vibe-acp"],
    spawnArgs: () => [],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["MISTRAL_API_KEY"]),
    loginHint: "请先完成 Mistral 配置。",
    authModes: ["native"],
    credentialEnv: ["MISTRAL_API_KEY"],
  },
  {
    id: "omp",
    displayName: "OMP",
    iconKind: "omp",
    cliNames: ["omp"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 OMP 配置。",
    authModes: ["native"],
  },
  {
    id: "qwen",
    displayName: "Qwen",
    iconKind: "qwen",
    cliNames: ["qwen"],
    spawnArgs: () => ["--acp"],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, [
        "OPENAI_API_KEY",
        "DASHSCOPE_API_KEY",
        "QWEN_API_KEY",
      ]) ||
      existsSync(join(homeOf(env), ".qwen", "settings.json")) ||
      existsSync(join(homeOf(env), ".qwen", "oauth_creds.json")),
    loginHint: "请先完成 Qwen 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["OPENAI_API_KEY", "DASHSCOPE_API_KEY", "QWEN_API_KEY"],
    nativeConfigDirs: [".qwen"],
    hostProviderEnv: ({ apiKey, baseUrl, model }) => ({
      ...(apiKey ? { OPENAI_API_KEY: apiKey } : {}),
      ...(baseUrl ? { OPENAI_BASE_URL: baseUrl } : {}),
      ...(model ? { OPENAI_MODEL: model } : {}),
    }),
  },
  {
    id: "custom-acp",
    displayName: "通用",
    iconKind: "acp",
    cliNames: [],
    spawnArgs: () => [],
    loginHint: "请填写程序路径与启动参数。",
    authModes: ["native", "host-provider"],
  },
];
