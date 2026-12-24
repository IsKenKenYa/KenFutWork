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

function deepseekWireValue(model: string, authMode?: string): string {
  const slash = model.indexOf("/");
  if (slash > 0 && slash < model.length - 1) {
    return JSON.stringify([model.slice(0, slash), model.slice(slash + 1)]);
  }
  if (authMode === "host-provider") {
    return JSON.stringify(["deepseek-official", model]);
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
    hostProviderEnv: ({ apiKey, baseUrl }) => ({
      ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {}),
      ...(baseUrl ? { DEEPSEEK_BASE_URL: baseUrl } : {}),
    }),
    // dsh 的 ~/.dsh/settings.yaml 与 .credentials.yaml 优先级高于 env，
    // 切换 KenFutWork 模型时必须使用隔离临时 DSH_HOME，避免误打到用户自有配置端点。
    async prepareHostProviderLaunch({ apiKey, baseUrl, model, protocol }) {
      if (protocol === "anthropic") {
        throw new Error(
          "DeepSeek Harness 当前仅支持 OpenAI 兼容协议供应商，请切换供应商或使用内置引擎。",
        );
      }
      const effectiveModel = model?.trim();
      if (!effectiveModel) {
        throw new Error(
          "DeepSeek Harness 使用 KenFutWork 模型时缺少可用模型 ID，请先在供应商中选择模型。",
        );
      }
      const effectiveBaseUrl = baseUrl?.trim() || "https://api.deepseek.com";
      const tempHome = await mkdtemp(join(tmpdir(), "kenfutwork-dsh-"));
      const settingsYaml = [
        "agent-default-model:",
        "  provider: deepseek-official",
        `  model: ${JSON.stringify(effectiveModel)}`,
        "llm-deepseek:",
        `  baseURL: ${JSON.stringify(effectiveBaseUrl)}`,
        "  models:",
        `    - id: ${JSON.stringify(effectiveModel)}`,
        `      name: ${JSON.stringify(effectiveModel)}`,
        "      contextWindow: 128000",
        "      inputModalities:",
        "        - text",
        "",
      ].join("\n");
      await writeFile(join(tempHome, "settings.yaml"), settingsYaml, {
        encoding: "utf8",
        mode: 0o600,
      });
      return {
        env: {
          DSH_HOME: tempHome,
          DEEPSEEK_BASE_URL: effectiveBaseUrl,
          ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {}),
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
      authMode === "host-provider" && !model.startsWith("kenfutwork/")
        ? `kenfutwork/${model}`
        : model,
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
    prepareHostProviderLaunch({ apiKey, baseUrl, model, protocol }) {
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
      if (baseUrl?.trim()) options.baseURL = baseUrl.trim();
      if (apiKey?.trim()) options.apiKey = apiKey.trim();
      const content = {
        model: `kenfutwork/${effectiveModel}`,
        provider: {
          kenfutwork: {
            npm,
            name: "KenFutWork",
            options,
            models: {
              [effectiveModel]: { name: effectiveModel },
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
    loginHint: "请先运行 cmd login 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["COMMAND_CODE_API_KEY"],
    nativeConfigDirs: [".commandcode"],
    selectModelConfigId: "model",
    hostProviderEnv: ({ apiKey }) =>
      apiKey ? { COMMAND_CODE_API_KEY: apiKey } : {},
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
    displayName: "Google Gemini (Antigravity)",
    iconKind: "antigravity",
    cliNames:
      process.platform === "win32" ? ["agy.exe"] : ["agy", "antigravity"],
    spawnArgs: () => [],
    requireCompiledOutsideApp: true,
    loginHint: "请先安装可调用的 Antigravity 命令行程序。",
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
    loginHint: "请先运行 qodercli login 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["QODER_PERSONAL_ACCESS_TOKEN"],
    nativeConfigDirs: [".qoder", ".qoder-cn"],
    selectModelConfigId: "model",
    hostProviderEnv: ({ apiKey }) =>
      apiKey ? { QODER_PERSONAL_ACCESS_TOKEN: apiKey } : {},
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
    loginHint: "请先完成 Cline 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["CLINE_API_KEY"],
    nativeConfigDirs: [".cline"],
    hostProviderEnv: ({ apiKey }) => (apiKey ? { CLINE_API_KEY: apiKey } : {}),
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
    loginHint: "请先完成 GitHub Copilot 登录。",
    authModes: ["native"],
    nativeConfigDirs: [".copilot"],
  },
  {
    id: "devin",
    displayName: "Devin",
    iconKind: "devin",
    cliNames: ["devin"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先完成 Devin 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "droid",
    displayName: "Droid",
    iconKind: "droid",
    cliNames: ["droid"],
    spawnArgs: () => ["exec", "-o", "acp"],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["FACTORY_API_KEY"]),
    loginHint: "请先完成 Droid 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["FACTORY_API_KEY"],
    hostProviderEnv: ({ apiKey }) =>
      apiKey ? { FACTORY_API_KEY: apiKey } : {},
  },
  {
    id: "gemini",
    displayName: "Gemini",
    iconKind: "gemini",
    cliNames: ["gemini"],
    spawnArgs: ({ model }) => ["--acp", ...(model ? ["-m", model] : [])],
    isSignedIn: (env) =>
      hasNonEmptyEnv(env, ["GEMINI_API_KEY", "GOOGLE_API_KEY"]) ||
      existsSync(join(homeOf(env), ".gemini")),
    loginHint: "请先完成 Gemini 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    nativeConfigDirs: [".gemini"],
    hostProviderEnv: ({ apiKey }) => (apiKey ? { GEMINI_API_KEY: apiKey } : {}),
  },
  {
    id: "grok",
    displayName: "Grok (SuperGrok)",
    iconKind: "grok",
    cliNames: ["grok"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先运行 grok login，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "hermes",
    displayName: "Hermes",
    iconKind: "hermes",
    cliNames: ["hermes"],
    spawnArgs: () => ["acp"],
    loginHint: "请先安装并登录 Hermes。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "kimi",
    displayName: "Kimi",
    iconKind: "kimi",
    cliNames: ["kimi"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 Kimi 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "kiro",
    displayName: "Kiro",
    iconKind: "kiro",
    cliNames: ["kiro-cli"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 Kiro 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "minimax-code",
    displayName: "MiniMax Code",
    iconKind: "minimax-code",
    cliNames: ["mcode"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 MiniMax Code 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "mistral-vibe",
    displayName: "Mistral (Vibe)",
    iconKind: "mistral-vibe",
    cliNames: ["vibe-acp"],
    spawnArgs: () => [],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["MISTRAL_API_KEY"]),
    loginHint: "请先完成 Mistral 配置，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["MISTRAL_API_KEY"],
    hostProviderEnv: ({ apiKey }) =>
      apiKey ? { MISTRAL_API_KEY: apiKey } : {},
  },
  {
    id: "omp",
    displayName: "OMP",
    iconKind: "omp",
    cliNames: ["omp"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 OMP 配置，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "qwen",
    displayName: "Qwen",
    iconKind: "qwen",
    cliNames: ["qwen"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先完成 Qwen 登录，或改用 KenFutWork 模型。",
    authModes: ["native", "host-provider"],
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
