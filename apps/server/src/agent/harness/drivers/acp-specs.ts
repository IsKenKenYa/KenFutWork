/**
 * 全部吸收自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/ 与使用 @cursor/sdk 的 grok-build/）的 ACP 驱动清单。
 *
 * 每个条目描述：CLI 名称、ACP 启动参数、原生登录态探测、登录目录白名单与宿主供应商注入映射。
 * 修改说明：统一收敛为 KenFutWork `AcpDriverSpec`，保留各 CLI 自带原生工具。
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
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

function deepseekWireValue(model: string): string {
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return model;
  return JSON.stringify([model.slice(0, slash), model.slice(slash + 1)]);
}

export const OPENMAUSBOT_ACP_SPECS: readonly AcpDriverSpec[] = [
  {
    id: "deepseek",
    displayName: "DeepSeek Harness",
    iconKind: "deepseek",
    cliNames: ["dsh"],
    spawnArgs: () => ["--profile", "acp"],
    isSignedIn: hasDeepSeekCredential,
    loginHint:
      "未检测到 DeepSeek Harness 凭据，请配置 DEEPSEEK_API_KEY 或完成 dsh 登录。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["DEEPSEEK_API_KEY"],
    nativeConfigDirs: [".dsh"],
    selectModelConfigId: "model",
    formatModelWireValue: deepseekWireValue,
    hostProviderEnv: ({ apiKey, baseUrl }) => ({
      ...(apiKey ? { DEEPSEEK_API_KEY: apiKey } : {}),
      ...(baseUrl ? { DEEPSEEK_BASE_URL: baseUrl } : {}),
    }),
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
    loginHint: "未检测到 OpenCode 登录态或配置，请先运行 opencode auth login。",
    authModes: ["native", "host-provider"],
    credentialEnv: ["OPENCODE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
    nativeConfigDirs: [".config/opencode", ".local/share/opencode"],
    selectModelConfigId: "model",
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
      "未登录 Command Code，请在终端运行 cmd login 或配置 COMMAND_CODE_API_KEY。",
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
    loginHint:
      "未检测到独立的 Antigravity ACP CLI（agy/antigravity）。桌面端应用已存在但不等于独立 ACP 二进制。",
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
    loginHint:
      "未登录 Qoder，请运行 qodercli login 或配置 QODER_PERSONAL_ACCESS_TOKEN。",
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
    loginHint: "请先配置 CLINE_API_KEY 或完成 Cline 登录。",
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
    loginHint: "请先完成 GitHub Copilot CLI 登录。",
    authModes: ["native"],
    nativeConfigDirs: [".copilot"],
  },
  {
    id: "devin",
    displayName: "Devin",
    iconKind: "devin",
    cliNames: ["devin"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先完成 Devin CLI 登录或配置 API Key。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "droid",
    displayName: "Droid",
    iconKind: "droid",
    cliNames: ["droid"],
    spawnArgs: () => ["exec", "-o", "acp"],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["FACTORY_API_KEY"]),
    loginHint: "请先配置 FACTORY_API_KEY 或完成 Droid 登录。",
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
    loginHint: "请先登录 Gemini CLI 或配置 GEMINI_API_KEY。",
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
    loginHint: "请先运行 grok login 完成登录。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "hermes",
    displayName: "Hermes",
    iconKind: "hermes",
    cliNames: ["hermes"],
    spawnArgs: () => ["acp"],
    loginHint: "请先安装并登录 Hermes CLI。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "kimi",
    displayName: "Kimi",
    iconKind: "kimi",
    cliNames: ["kimi"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 Kimi CLI 登录。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "kiro",
    displayName: "Kiro",
    iconKind: "kiro",
    cliNames: ["kiro-cli"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 Kiro CLI 登录。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "minimax-code",
    displayName: "MiniMax Code",
    iconKind: "minimax-code",
    cliNames: ["mcode"],
    spawnArgs: () => ["acp"],
    loginHint: "请先完成 MiniMax Code 登录。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "mistral-vibe",
    displayName: "Mistral (Vibe)",
    iconKind: "mistral-vibe",
    cliNames: ["vibe-acp"],
    spawnArgs: () => [],
    isSignedIn: (env) => hasNonEmptyEnv(env, ["MISTRAL_API_KEY"]),
    loginHint: "请先配置 MISTRAL_API_KEY。",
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
    loginHint: "请先完成 OMP CLI 配置。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "qwen",
    displayName: "Qwen",
    iconKind: "qwen",
    cliNames: ["qwen"],
    spawnArgs: () => ["--acp"],
    loginHint: "请先完成 Qwen CLI 登录。",
    authModes: ["native", "host-provider"],
  },
  {
    id: "custom-acp",
    displayName: "自定义 ACP",
    iconKind: "acp",
    cliNames: [],
    spawnArgs: () => [],
    loginHint: "请在设置中填写自定义 ACP 命令路径与参数。",
    authModes: ["native", "host-provider"],
  },
];
