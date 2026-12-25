import path from "node:path";
import {
  AGENT_GOVERNANCE_LIMITS,
  type AppearanceCustomTheme,
  appearanceCustomThemeSchema,
  type BundleFormat,
  PLUGIN_UI_SLOTS,
  type PluginBundleManifest,
  type PluginCardDeclaration,
  type PluginUiSlot,
  pluginBundleManifestSchema,
  pluginCardDeclarationSchema,
} from "@kenfutwork/shared";

import {
  type ModuleScan,
  scanPiExtension,
  scanPluginModule,
} from "./module-scan.js";
import { parsePatch } from "./patch-parser.js";
import { readBundleAgents } from "./plugin-agent-definitions.js";

/**
 * `ctx.<成员>` → 规范能力名的别名表（其余成员与能力名同名）。
 *
 * 例：插件写 `ctx.promptFragments.register(...)`，对应能力名是 `systemPrompt`
 * （提示段能力）——不映射的话门禁会把它当成一项未识别能力而拒绝安装。
 */
const CTX_MEMBER_CAPABILITY_ALIASES: Record<string, string> = {
  promptFragments: "systemPrompt",
  // 部分上游插件用 uiPanels 表示面板入口，与本项目 ui 能力同一语义。
  uiPanels: "ui",
};

/**
 * bundle 清单归一化：把「一个插件的文件集合」收敛为 `PluginBundleManifest`。
 *
 * 支持四类生态产物（安装期统一归一化，运行差异只在加载入口）：
 * - dsh 原生：`package.json` 的 `dsh.bundle.patch` → `cordis.patch.yml`
 * - 本项目：`package.json` 的 `kenfutwork.bundle`（同形状，便于同一产物两端加载；
 *   旧名 `loomic.bundle` 仍接受）
 * - Pi 包：`package.json` 的 `pi` 声明（`pi.extensions` / `pi.skills` / `pi.prompts`）
 * - Claude Code 插件：`.claude-plugin/plugin.json` + 标准资产目录
 *   （`skills/`、`commands/`、`agents/`、`hooks/hooks.json`、`.mcp.json`）
 *
 * 技能、命令、钩子与 MCP 配置**不复制进清单**：它们由 `plugin-contributions.ts`
 * 从同一份文件集合读取，避免出现第二份解析规则。清单只保存装载必需的事实
 * （模块入口 / Pi 扩展入口列表 / 子代理定义）。
 *
 * 只有 `profile` 声明、没有 `bundle` 声明的包不是插件（dsh 的 profile 是组合清单，
 * 本项目不支持从上游导入 profile），按 `bundle_declaration_missing` 拒绝。
 */

/** 相对包根的文件路径 → 文本内容。二进制文件不进此结构。 */
export type BundleFiles = Record<string, string>;

export class BundleManifestError extends Error {
  constructor(
    message: string,
    readonly reason:
      | "manifest_missing"
      | "bundle_declaration_missing"
      | "manifest_invalid",
  ) {
    super(message);
    this.name = "BundleManifestError";
  }
}

const LIFECYCLE_SCRIPT_NAMES = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "prepublish",
  "prepublishOnly",
];

function normalizeBundleEntry(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.split("/").includes("..")
  ) {
    throw new BundleManifestError(
      `插件入口路径不合法：${raw}`,
      "manifest_invalid",
    );
  }
  const normalized = path.posix.normalize(trimmed.replace(/^\.\//, ""));
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new BundleManifestError(
      `插件入口路径越界：${raw}`,
      "manifest_invalid",
    );
  }
  return normalized;
}

function findFile(files: BundleFiles, target: string): string | undefined {
  const normalized = path.posix.normalize(target.replace(/^\.\//, ""));
  for (const [filePath, content] of Object.entries(files)) {
    if (path.posix.normalize(filePath.replace(/^\.\//, "")) === normalized)
      return content;
  }
  return undefined;
}

function resolveEntry(
  pkg: Record<string, unknown>,
  files: BundleFiles,
): string | null {
  const main = typeof pkg.main === "string" ? pkg.main : undefined;
  if (main) return normalizeBundleEntry(main);

  const exportsField = pkg.exports;
  if (typeof exportsField === "string")
    return normalizeBundleEntry(exportsField);
  if (typeof exportsField === "object" && exportsField !== null) {
    const root = (exportsField as Record<string, unknown>)["."];
    if (typeof root === "string") return normalizeBundleEntry(root);
    if (typeof root === "object" && root !== null) {
      const record = root as Record<string, unknown>;
      const candidate = record.import ?? record.default ?? record.require;
      if (typeof candidate === "string") return normalizeBundleEntry(candidate);
    }
  }

  // 无显式入口时退回约定文件名
  for (const fallback of [
    "index.js",
    "index.mjs",
    "src/index.ts",
    "index.ts",
  ]) {
    if (findFile(files, fallback) !== undefined) return fallback;
  }
  return null;
}

/**
 * 识别 bundle 声明。产物通常**双声明**（同时带 `dsh.bundle` 与 `kenfutwork.bundle`），
 * 此时按 dsh 识别——dsh 生态更大，约定以它为主格式；两条声明指向同一配置层，
 * 功能上等价，故顺序不影响判定结果。
 */
function detectBundleDeclaration(pkg: Record<string, unknown>): {
  format: BundleFormat;
  patchPath: string;
} | null {
  const dsh = pkg.dsh as Record<string, unknown> | undefined;
  const dshPatch = dsh?.bundle as Record<string, unknown> | undefined;
  const dshPatchPath = dshPatch?.patch;
  if (typeof dshPatchPath === "string" && dshPatchPath.trim()) {
    return { format: "dsh", patchPath: dshPatchPath.replace(/^\.\//, "") };
  }

  // 旧名兼容：品牌统一前发布过的 bundle 用 `loomic.bundle`，安装端继续认
  const legacy = pkg.loomic as Record<string, unknown> | undefined;
  const legacyPatch = legacy?.bundle as Record<string, unknown> | undefined;
  const legacyPatchPath = legacyPatch?.patch;
  if (typeof legacyPatchPath === "string" && legacyPatchPath.trim()) {
    return {
      format: "kenfutwork",
      patchPath: legacyPatchPath.replace(/^\.\//, ""),
    };
  }

  const kenfutwork = pkg.kenfutwork as Record<string, unknown> | undefined;
  const kenfutworkPatch = kenfutwork?.bundle as
    | Record<string, unknown>
    | undefined;
  const kenfutworkPatchPath = kenfutworkPatch?.patch;
  if (typeof kenfutworkPatchPath === "string" && kenfutworkPatchPath.trim()) {
    return {
      format: "kenfutwork",
      patchPath: kenfutworkPatchPath.replace(/^\.\//, ""),
    };
  }
  return null;
}

/** `package.json#pi` 声明：Pi 包可以只有技能/提示模板，也可以带多个扩展脚本。 */
function detectPiDeclaration(pkg: Record<string, unknown>): {
  extensions: string[];
} | null {
  const pi = asRecord(pkg.pi);
  if (!pi) return null;
  return {
    extensions: Array.isArray(pi.extensions)
      ? pi.extensions.filter(
          (item): item is string => typeof item === "string" && !!item.trim(),
        )
      : [],
  };
}

function asStringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

/** 从文件集合构建归一化清单；并返回模块扫描结果供门禁复用（避免重复解析）。 */
/** 只把对象当对象看（清单里的第三方字段可能是任意类型）。 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 声明里的 `*` 只按单段通配（Pi 生态 `extensions/*.ts` 的常见写法）。 */
function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const withWildcards = escaped
    .replace(/\\\*/gu, "[^/]*")
    .replace(/\\\?/gu, "[^/]");
  return new RegExp(`^${withWildcards}$`, "u");
}

/**
 * 把 Pi 的扩展脚本声明展开成具体文件路径。
 * 声明了但一个文件都匹配不到时 fail loud——否则装上的扩展实际一个都不会装载。
 */
function expandPiExtensions(
  patterns: readonly string[],
  files: BundleFiles,
): string[] {
  const includes: string[] = [];
  const excludes: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.replace(/^\.\//u, "").trim();
    if (!pattern) continue;
    if (pattern.startsWith("!")) {
      excludes.push(pattern.slice(1));
    } else {
      includes.push(pattern);
    }
  }
  const normalizedPaths = Object.keys(files).map((path) =>
    path.replace(/^\.\//u, ""),
  );
  const matches = (pattern: string) => {
    const regex = patternToRegExp(pattern);
    return normalizedPaths.filter((path) => regex.test(path));
  };
  const selected = new Set<string>();
  if (includes.length === 0) {
    // 只有排除项时按 Pi 约定目录发现扩展脚本
    for (const path of matches("extensions/*")) selected.add(path);
  }
  for (const pattern of includes) {
    const found = matches(pattern);
    if (found.length === 0) {
      throw new BundleManifestError(
        `package.json 的 pi.extensions 声明了 ${pattern}，但包里没有匹配的扩展脚本。请检查 pi.extensions 路径。`,
        "manifest_invalid",
      );
    }
    for (const path of found) selected.add(path);
  }
  for (const pattern of excludes) {
    for (const path of matches(pattern)) selected.delete(path);
  }
  return [...selected].sort((a, b) => a.localeCompare(b));
}

/** Pi 扩展源码扫描：能力面按注册接口判定，事件按 `pi.on` 判定，系统模块直连照旧拦截。 */
function scanPiExtensions(sources: readonly string[]): ModuleScan {
  const capabilities = new Set<string>();
  const events = new Set<string>();
  const unsafe = new Set<string>();
  for (const source of sources) {
    const scan = scanPiExtension(source);
    for (const capability of scan.capabilities) capabilities.add(capability);
    for (const event of scan.events) events.add(event);
    for (const module of scan.unsafeModules) unsafe.add(module);
  }
  return {
    declaredInject: [...capabilities],
    accessedMembers: [],
    subscribedEvents: [...events],
    hasDynamicAccess: false,
    unsafeModules: [...unsafe],
  };
}

/** 清单里 UI 面板/卡片/主题包/品牌字段的归一化（四种格式共用一块声明层）。 */
function readBrandDeclaration(kb: Record<string, unknown>, files: BundleFiles) {
  /** 是否托管 bundle 目录为静态资源（`kenfutwork.assets`）。 */
  const serveAssets = kb.assets === true;
  const declaredUi = Array.isArray(kb.ui)
    ? (kb.ui as unknown[])
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => Boolean(item))
        .map((item) => {
          const slot = String(item.slot ?? "sidebar");
          return {
            id: typeof item.id === "string" ? item.id : "",
            title: typeof item.title === "string" ? item.title : "",
            slot: (PLUGIN_UI_SLOTS as readonly string[]).includes(slot)
              ? (slot as PluginUiSlot)
              : "sidebar",
            url: typeof item.url === "string" ? item.url : "",
            icon: typeof item.icon === "string" && item.icon ? item.icon : null,
            configurable: item.configurable === true,
          };
        })
        .filter((item) => item.id && item.title && item.url)
    : [];
  // 声明式卡片：只接受纯数据（工具名、标题、键值行、状态），逐条校验并给出改法。
  const declaredCards: PluginCardDeclaration[] = Array.isArray(kb.cards)
    ? kb.cards.map((item, index) => {
        const parsed = pluginCardDeclarationSchema.safeParse(item);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const path = issue?.path.length ? issue.path.join(".") : "整体";
          throw new BundleManifestError(
            `插件卡片声明第 ${index + 1} 条不合法（${path}）：${issue?.message ?? "格式不符"}。请检查 package.json 的 kenfutwork.cards：tools 与 title 不能为空，fields 每行需有 label，value 只能是字符串或数字。`,
            "manifest_invalid",
          );
        }
        const maxFields = AGENT_GOVERNANCE_LIMITS.pluginCardMaxFields.max;
        if (parsed.data.fields.length > maxFields) {
          throw new BundleManifestError(
            `插件卡片声明第 ${index + 1} 条有 ${parsed.data.fields.length} 行键值，超过上限 ${maxFields} 行。请删减 kenfutwork.cards 的 fields。`,
            "manifest_invalid",
          );
        }
        return parsed.data;
      })
    : [];
  const declaredThemes: AppearanceCustomTheme[] = Array.isArray(kb.themes)
    ? kb.themes.map((item, index) => {
        let candidate: unknown = item;
        if (typeof item === "string") {
          const themePath = normalizeBundleEntry(item);
          const rawTheme = findFile(files, themePath);
          if (rawTheme === undefined) {
            throw new BundleManifestError(
              `插件主题声明第 ${index + 1} 条引用的文件不存在：${themePath}`,
              "manifest_invalid",
            );
          }
          try {
            candidate = JSON.parse(rawTheme);
          } catch (error) {
            throw new BundleManifestError(
              `插件主题文件 ${themePath} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
              "manifest_invalid",
            );
          }
        }
        const parsed = appearanceCustomThemeSchema.safeParse(candidate);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          const issuePath = issue?.path.length ? issue.path.join(".") : "整体";
          throw new BundleManifestError(
            `插件主题声明第 ${index + 1} 条不合法（${issuePath}）：${issue?.message ?? "格式不符"}。`,
            "manifest_invalid",
          );
        }
        return parsed.data;
      })
    : [];
  return {
    serveAssets,
    declaredUi,
    declaredCards,
    declaredThemes,
    title: typeof kb.title === "string" && kb.title ? kb.title : null,
    icon: typeof kb.icon === "string" && kb.icon ? kb.icon : null,
  };
}

/** 四种格式共用的包级事实（脚本、依赖、引擎、原生构建）。 */
function readPackageFacts(pkg: Record<string, unknown>) {
  const scripts = asStringRecord(pkg.scripts);
  const dependencies = asStringRecord(pkg.dependencies);
  const peerDependencies = asStringRecord(pkg.peerDependencies);
  const engines = asRecord(pkg.engines);
  return {
    version:
      typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0",
    description: typeof pkg.description === "string" ? pkg.description : "",
    license: typeof pkg.license === "string" ? pkg.license : null,
    repositoryUrl: readRepositoryUrl(pkg),
    homepage: typeof pkg.homepage === "string" ? pkg.homepage : null,
    enginesNode:
      engines && typeof engines.node === "string" ? engines.node : null,
    lifecycleScripts: LIFECYCLE_SCRIPT_NAMES.filter(
      (script) => typeof scripts[script] === "string",
    ),
    dshBaseDependencies: [
      ...Object.keys(dependencies),
      ...Object.keys(peerDependencies),
    ].filter((dep) => dep.startsWith("@deepseek-ai/")),
    hasNativeBuild:
      Boolean(pkg.gypfile) ||
      Object.keys(dependencies).some((dep) => dep.startsWith("node-gyp")),
    dependencies,
    peerDependencies,
  };
}

/**
 * Pi 包 → 统一清单。
 *
 * 能力面从扩展源码判定（Pi 没有 dsh 式 `inject` 数组）：调用了 `pi.registerTool` 即声明
 * `tools`，订阅 `before_agent_start` 即声明 `systemPrompt`。技能与提示模板由贡献层读取
 * （`skills/**\/SKILL.md`、`prompts/*.md`）。
 */
function buildPiBundle(input: {
  files: BundleFiles;
  pkg: Record<string, unknown>;
  name: string;
  pi: { extensions: string[] };
}): { manifest: PluginBundleManifest; scan: ModuleScan } {
  const { files, pkg, name, pi } = input;
  const extensions = expandPiExtensions(pi.extensions, files);
  const sources = extensions.map((path) => findFile(files, path) ?? "");
  if (sources.some((source) => !source.trim())) {
    throw new BundleManifestError(
      `Pi 扩展脚本内容是空的：${extensions.join("、")}`,
      "manifest_invalid",
    );
  }
  const scan = scanPiExtensions(sources);
  const kb = asRecord(pkg.kenfutwork) ?? {};
  const brand = readBrandDeclaration(kb, files);
  const facts = readPackageFacts(pkg);

  const manifest = pluginBundleManifestSchema.parse({
    name,
    ...facts,
    format: "pi",
    patchPath: null,
    entry: extensions[0] ?? null,
    piExtensions: extensions,
    requiredCapabilities: scan.declaredInject,
    scope: kb.scope ?? null,
    category:
      typeof kb.category === "string" && kb.category ? kb.category : null,
    title: brand.title,
    ui: brand.declaredUi,
    cards: brand.declaredCards,
    themes: brand.declaredThemes,
    assets: brand.serveAssets,
    icon: brand.icon,
    hasClientUi: false,
    agents: [],
    // Pi 包里的 `@deepseek-ai/*` 依赖不被 Pi 运行时提供，保持与 dsh 同一拦截口径。
    dshBaseDependencies: facts.dshBaseDependencies,
    hasNativeBuild:
      findFile(files, "binding.gyp") !== undefined ||
      Boolean(pkg.gypfile) ||
      Object.keys(facts.dependencies).some((dep) => dep.startsWith("node-gyp")),
  });
  return { manifest, scan };
}

/** `.claude-plugin/plugin.json` 的最小事实（其余资产由贡献层读取）。 */
function readClaudePluginManifest(raw: string, fallbackName: string) {
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    const record = asRecord(value);
    if (!record) {
      throw new BundleManifestError(
        ".claude-plugin/plugin.json 不是 JSON 对象。",
        "manifest_invalid",
      );
    }
    parsed = record;
  } catch (error) {
    if (error instanceof BundleManifestError) throw error;
    throw new BundleManifestError(
      `.claude-plugin/plugin.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      "manifest_invalid",
    );
  }
  const name =
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim()
      : fallbackName;
  if (!name) {
    throw new BundleManifestError(
      ".claude-plugin/plugin.json 缺少 name。",
      "manifest_invalid",
    );
  }
  return {
    name,
    version: typeof parsed.version === "string" ? parsed.version : "",
    description:
      typeof parsed.description === "string" ? parsed.description : "",
    license: typeof parsed.license === "string" ? parsed.license : null,
    homepage: typeof parsed.homepage === "string" ? parsed.homepage : null,
    repositoryUrl: readRepositoryUrl(parsed),
  };
}

/**
 * Claude Code 插件 → 统一清单。
 *
 * 该生态是纯声明式资产：没有可执行入口模块，技能/命令/子代理/钩子/MCP 全部从标准目录读取。
 * 只把子代理定义放进清单（派发时按名字拾取），其余资产由 `plugin-contributions.ts` 单一来源读取。
 */
function buildClaudeCodeBundle(input: {
  files: BundleFiles;
  pkg: Record<string, unknown>;
  pluginJson: string;
}): { manifest: PluginBundleManifest; scan: ModuleScan } {
  const { files, pkg, pluginJson } = input;
  const facts = readPackageFacts(pkg);
  const declared = readClaudePluginManifest(pluginJson, "");
  const kb = asRecord(pkg.kenfutwork) ?? {};
  const brand = readBrandDeclaration(kb, files);
  const agents = readBundleAgents(files).agents;

  const manifest = pluginBundleManifestSchema.parse({
    name: declared.name,
    version: declared.version || facts.version,
    description: declared.description || facts.description,
    license: declared.license ?? facts.license,
    repositoryUrl: declared.repositoryUrl ?? facts.repositoryUrl,
    homepage: declared.homepage ?? facts.homepage,
    format: "claude-code",
    patchPath: null,
    entry: null,
    piExtensions: [],
    agents,
    // Claude Code 的贡献全部是文件资产（技能/命令/子代理/钩子/MCP），不声明 ctx 能力面；
    // 子代理定义随清单保存，派发时由 agent 运行时按名拾取。
    requiredCapabilities: [],
    scope: kb.scope ?? null,
    category:
      typeof kb.category === "string" && kb.category ? kb.category : null,
    title: brand.title,
    ui: brand.declaredUi,
    cards: brand.declaredCards,
    themes: brand.declaredThemes,
    assets: brand.serveAssets,
    icon: brand.icon,
    enginesNode: facts.enginesNode,
    hasClientUi: false,
    lifecycleScripts: facts.lifecycleScripts,
    dshBaseDependencies: facts.dshBaseDependencies,
    hasNativeBuild:
      facts.hasNativeBuild || findFile(files, "binding.gyp") !== undefined,
    dependencies: facts.dependencies,
    peerDependencies: facts.peerDependencies,
  });
  return { manifest, scan: emptyScan() };
}

export function buildBundleManifest(files: BundleFiles): {
  manifest: PluginBundleManifest;
  scan: ModuleScan;
} {
  const rawManifest = findFile(files, "package.json");
  const claudePluginRaw = findFile(files, ".claude-plugin/plugin.json");
  if (rawManifest === undefined && claudePluginRaw === undefined) {
    throw new BundleManifestError(
      "bundle 根目录缺少 package.json 或 .claude-plugin/plugin.json。",
      "manifest_missing",
    );
  }

  let pkg: Record<string, unknown> = {};
  if (rawManifest !== undefined) {
    try {
      const parsed: unknown = JSON.parse(rawManifest);
      if (!asRecord(parsed)) {
        throw new BundleManifestError(
          "package.json 不是 JSON 对象。",
          "manifest_invalid",
        );
      }
      pkg = parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof BundleManifestError) throw error;
      throw new BundleManifestError(
        `package.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        "manifest_invalid",
      );
    }
  }

  const packageName = typeof pkg.name === "string" ? pkg.name.trim() : "";
  if (rawManifest !== undefined && !packageName) {
    throw new BundleManifestError(
      "package.json 缺少 name。",
      "manifest_invalid",
    );
  }

  const declaration = detectBundleDeclaration(pkg);
  if (!declaration) {
    const pi = detectPiDeclaration(pkg);
    if (pi) {
      return buildPiBundle({ files, pkg, name: packageName, pi });
    }
    if (claudePluginRaw !== undefined) {
      return buildClaudeCodeBundle({ files, pkg, pluginJson: claudePluginRaw });
    }
    throw new BundleManifestError(
      "包未声明 `dsh.bundle.patch`（dsh 原生）、`kenfutwork.bundle`（本项目；旧名 `loomic.bundle` 仍认）、`package.json#pi`（Pi 包）或 `.claude-plugin/plugin.json`（Claude Code 插件），不是可安装的插件 bundle。",
      "bundle_declaration_missing",
    );
  }

  const patchSource = findFile(files, declaration.patchPath);
  if (patchSource === undefined) {
    throw new BundleManifestError(
      `声明的配置层文件不存在：${declaration.patchPath}`,
      "manifest_invalid",
    );
  }
  // patch 非法时抛出 PatchParseError，由调用方转为门禁报告
  const patch = parsePatch(patchSource);

  const entry = resolveEntry(pkg, files);
  const entrySource = entry ? findFile(files, entry) : undefined;
  const scan = entrySource ? scanPluginModule(entrySource) : emptyScan();

  const facts = readPackageFacts(pkg);

  const requirementNames = new Set<string>([
    ...patch.rows.flatMap((row) => row.inject),
    ...patch.overrides.flatMap((row) => row.inject),
    ...scan.declaredInject,
    // ctx 成员名 → 规范能力名：多数同名（tools/routes/ui），例外在此列一行
    ...scan.accessedMembers.map(
      (member) => CTX_MEMBER_CAPABILITY_ALIASES[member] ?? member,
    ),
  ]);

  // UI 面板入口：`kenfutwork.ui`（本项目扩展；dsh 侧没有对应声明）。
  // 刻意放在厂商键下一级而不是 bundle 里：UI 不属于「配置层 patch」的概念。
  const kenfutworkBlock = asRecord(pkg.kenfutwork) ?? {};
  const brand = readBrandDeclaration(kenfutworkBlock, files);

  const manifest = pluginBundleManifestSchema.parse({
    name: packageName,
    version: facts.version,
    description: facts.description,
    license: facts.license,
    repositoryUrl: facts.repositoryUrl,
    homepage: facts.homepage,
    format: declaration.format,
    patchPath: declaration.patchPath,
    entry,
    piExtensions: [],
    agents: [],
    requiredCapabilities: [...requirementNames],
    scope: kenfutworkBlock.scope ?? null,
    category:
      typeof kenfutworkBlock.category === "string" && kenfutworkBlock.category
        ? kenfutworkBlock.category
        : null,
    title: brand.title,
    enginesNode: facts.enginesNode,
    ui: brand.declaredUi,
    cards: brand.declaredCards,
    themes: brand.declaredThemes,
    assets: brand.serveAssets,
    // 插件图标：与 `ui[].icon` 同口径（相对包根的静态资源路径），供没有面板的插件也能在市场里显示。
    icon: brand.icon,
    hasClientUi:
      typeof pkg.dsh === "object" &&
      pkg.dsh !== null &&
      "client" in (pkg.dsh as object),
    lifecycleScripts: facts.lifecycleScripts,
    dshBaseDependencies: facts.dshBaseDependencies,
    hasNativeBuild:
      facts.hasNativeBuild || findFile(files, "binding.gyp") !== undefined,
    dependencies: facts.dependencies,
    peerDependencies: facts.peerDependencies,
  });

  return { manifest, scan };
}

function emptyScan(): ModuleScan {
  return {
    declaredInject: [],
    accessedMembers: [],
    subscribedEvents: [],
    hasDynamicAccess: false,
    unsafeModules: [],
  };
}

function readRepositoryUrl(pkg: Record<string, unknown>): string | null {
  const repository = pkg.repository;
  if (typeof repository === "string") return repository;
  if (typeof repository === "object" && repository !== null) {
    const url = (repository as Record<string, unknown>).url;
    if (typeof url === "string") {
      return url.replace(/^git\+/, "").replace(/\.git$/, "");
    }
  }
  return null;
}

export { findFile };
