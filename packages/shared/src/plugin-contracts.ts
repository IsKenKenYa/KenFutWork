import { z } from "zod";
import { appearanceCustomThemeSchema } from "./appearance-contracts.js";
import {
  codeWorkDirectoryTargetSchema,
  visualWorkDirectoryTargetSchema,
} from "./execution-contracts.js";

/**
 * 插件互操作契约（HTTP + bundle 产物）。
 *
 * 设计前提：KenFutWork kernel 与 deepseek-harness（dsh）的插件接口形状同源——
 * 都是 `{ name, inject, apply(ctx) }`，差异只在**能力命名**与**组合文件**。
 * 因此一份 bundle 可以同时被两端加载，本文件即该产物的规范化定义：
 *
 * - `dshBundle`：dsh 原生格式（`package.json` 的 `dsh.bundle.patch` + `cordis.patch.yml`）
 * - `kenfutworkBundle`：本项目格式（同名字段 + 能力绑定表）
 *
 * 兼容性判定见 `compatReportSchema`：**门禁是产品的一部分**，未通过即拒绝安装。
 */

// === 能力命名（互操作的语言） ===

/**
 * 规范能力名：以 dsh 的 ctx key 作为互操作通用语（dsh 生态更大，向其对齐成本更低）。
 * 我方 kernel 的 `ServiceKey` 是封闭联合，两者的映射表在服务端
 * `features/plugins/capability-binding.ts`（唯一属主）。
 */
export const CANONICAL_CAPABILITIES = [
  "tools",
  "settings",
  "llm",
  "sessions",
  "commands",
  "jobs",
  "systemPrompt",
  "fs",
  "subprocess",
  "sandbox",
  "agents",
  /** 本项目扩展：插件自带 HTTP 路由（`/api/plugins/<id>/…`，默认要求登录）。 */
  "routes",
  /** 本项目扩展：插件贡献 UI 面板入口（侧栏条目 + 面板渲染其 URL）。 */
  "ui",
  /** 本项目扩展：插件贡献主题包（符合 KenFut DesignSystem appearanceCustomThemeSchema 规范）。 */
  "themes",
  /**
   * 本项目扩展：插件键值存储（按工作区隔离、值加密落库）。
   *
   * 补齐「插件没有任何持久化手段」这块空白：需要跨重启存活状态的插件（第三方集成的
   * 会话凭证等）此前无路可走——门禁禁止插件直连文件系统，也不给 DB 面。
   * 工作区由调用方显式传入（路由取请求上下文、工具取执行上下文）。
   */
  "storage",
] as const;
export const canonicalCapabilitySchema = z.enum(CANONICAL_CAPABILITIES);
export type CanonicalCapability = z.infer<typeof canonicalCapabilitySchema>;

/**
 * 可安装产物的来源生态：
 * - `kenfutwork`：本项目 bundle（`kenfutwork.bundle` + 配置层 patch）；
 * - `dsh`：deepseek-harness bundle（`dsh.bundle.patch` + `cordis.patch.yml`）；
 * - `pi`：Pi 扩展/包（`package.json#pi` 声明扩展脚本、技能与提示模板）；
 * - `claude-code`：Claude Code 插件（`.claude-plugin/plugin.json` + 技能/命令/子代理/钩子/MCP 资产）。
 *
 * 四种格式在安装期统一归一化为同一种清单；运行差异只集中在加载入口。
 */
export const BUNDLE_FORMATS = [
  "kenfutwork",
  "dsh",
  "pi",
  "claude-code",
] as const;
export const bundleFormatSchema = z.enum(BUNDLE_FORMATS);
export type BundleFormat = z.infer<typeof bundleFormatSchema>;

// === Bundle 规范化清单 ===

/**
 * 由 `package.json` + `cordis.patch.yml` 归一化得到的清单。
 * 两种来源格式都收敛到这里，后续校验/安装只看本结构。
 */
/**
 * 插件 UI 面板槽位——四个槽位各对应一处渲染位置：
 * - `sidebar`：工作台左侧栏条目（Code / Design 共用同一条侧栏）；
 * - `conversation`：对话界面（Code 的工作台对话标题行 / Design 的画布内对话面板）；
 * - `canvas`：画布页顶部栏；
 * - `settings`：设置弹窗里的「插件面板」页。
 */
export const PLUGIN_UI_SLOTS = [
  "sidebar",
  "conversation",
  "canvas",
  "settings",
] as const;
export const pluginUiSlotSchema = z.enum(PLUGIN_UI_SLOTS);
export type PluginUiSlot = z.infer<typeof pluginUiSlotSchema>;

/**
 * 插件 UI 面板入口：清单 `kenfutwork.ui` 与运行时 `ctx.ui.register` **同一形状**
 * （两处都映射到这个 schema，避免槽位集合各写一份）。
 */
export const pluginUiEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  slot: pluginUiSlotSchema.default("sidebar"),
  url: z.string().min(1),
  /**
   * 入口图标（可选，相对插件根的静态资源路径，如 `assets/icon.svg`）。
   * 宿主解析成 `/api/plugins/<id>/assets/…` 后**按单色渲染**（CSS mask，跟随菜单/卡片的文字色，
   * 与其它菜单图标同一套语言）——请提供单色线条或纯色形状的 SVG；缺省用宿主的通用图标。
   */
  icon: z.string().nullable().default(null),
  /**
   * 面板有自己的配置视图：宿主面板弹层标题栏出「配置」按钮（× 左边），
   * 点击经 postMessage（kenfutwork:plugin-panel-toggle-config）通知面板切换视图。
   */
  configurable: z.boolean().default(false),
});
export type PluginUiEntry = z.infer<typeof pluginUiEntrySchema>;

/**
 * 插件声明式卡片：只允许纯数据，不承载正文、Markdown 或 HTML。
 * 工具输出已由 Code 宿主的工具卡呈现，插件再带正文会让同一内容出现两处。
 * `tools` 是匹配的工具名清单；命中后宿主用声明的标题、键值行与状态显示卡片，
 * 没有命中则回退到既有工具卡。
 */
export const PLUGIN_CARD_STATUSES = [
  "success",
  "failure",
  "in_progress",
] as const;
export const pluginCardStatusSchema = z.enum(PLUGIN_CARD_STATUSES);
export type PluginCardStatus = z.infer<typeof pluginCardStatusSchema>;

export const pluginCardFieldSchema = z.object({
  label: z.string().min(1),
  value: z.union([z.string(), z.number()]),
});
export type PluginCardField = z.infer<typeof pluginCardFieldSchema>;

export const pluginCardDeclarationSchema = z.object({
  /** 命中的工具名（与工具卡实际工具名逐字比较）。 */
  tools: z.array(z.string().min(1)).min(1),
  title: z.string().min(1),
  fields: z.array(pluginCardFieldSchema).min(1),
  /** 可选状态标记；缺省不显示。 */
  status: pluginCardStatusSchema.nullable().default(null),
});
export type PluginCardDeclaration = z.infer<typeof pluginCardDeclarationSchema>;

/**
 * 插件子代理定义（Claude Code `agents/*.md` 归一化结果）。
 *
 * `tools` 保留上游声明的工具名（Claude Code 的 Read/Grep/Glob 与本内核宿主工具同名），
 * 派发时按名拾取；`model` 只作声明保留，实际模型仍由本次运行的模型目录裁决。
 */
export const pluginAgentDefinitionSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  tools: z.array(z.string()).default([]),
  model: z.string().nullable().default(null),
  systemPrompt: z.string().default(""),
});
export type PluginAgentDefinition = z.infer<typeof pluginAgentDefinitionSchema>;

export const pluginBundleManifestSchema = z.object({
  /** 包名（npm 语义；也可作为插件稳定 id） */
  name: z.string().min(1),
  version: z.string().min(1),
  /** 展示名（`kenfutwork.title`，如「米家」）；缺省回落包名 */
  title: z.string().nullable().default(null),
  description: z.string().default(""),
  license: z.string().nullable().default(null),
  repositoryUrl: z.string().nullable().default(null),
  homepage: z.string().nullable().default(null),
  /** 产物格式：四类生态之一 */
  format: bundleFormatSchema,
  /** 配置层文件（相对包根）；dsh 为 `dsh.bundle.patch` 指向的文件 */
  patchPath: z.string().nullable().default(null),
  /** 插件模块入口（相对包根） */
  entry: z.string().nullable().default(null),
  /**
   * Pi 扩展脚本入口列表（`package.json#pi.extensions` 按文件集合展开后的相对路径）。
   * Pi 一个包可以带多个扩展，故入口是列表；非 Pi 包为空。
   */
  piExtensions: z.array(z.string()).default([]),
  /** 插件子代理定义（Claude Code `agents/*.md` 归一化；技能/命令/钩子/MCP 仍从文件读取）。 */
  agents: z.array(pluginAgentDefinitionSchema).default([]),
  /**
   * 插件声明所需能力（**原始名**，取自 patch 行 inject 与模块静态扫描的并集）。
   * 可能含未知名——由门禁归入不支持并给出理由，故此处不做 canonical 收窄。
   */
  requiredCapabilities: z.array(z.string()).default([]),
  /** 声明的作用域（仅本项目格式有意义） */
  scope: z.enum(["design", "code", "shared"]).nullable().default(null),
  /**
   * 市场分类（第三方插件在 package.json 的 `kenfutwork.category` 里声明；缺省归「其他」）。
   * 它只影响市场里的分组筛选，不参与能力门禁。
   */
  category: z.string().nullable().default(null),
  enginesNode: z.string().nullable().default(null),
  /** 是否携带 dsh web 客户端 UI（`dsh.client`） */
  hasClientUi: z.boolean().default(false),
  /**
   * 是否把 bundle 目录（除 node_modules）当作**静态资源**托管在
   * `/api/plugins/<id>/assets/…`（只读、限体积）。开了插件就能自带页面/样式，
   * 不必自己起 HTTP 服务。
   */
  assets: z.boolean().default(false),
  /**
   * 插件图标（相对包根的静态资源路径，如 `assets/icon.svg`），**不需要 `ui` 入口**。
   *
   * 为什么单列一个字段：市场卡片、已安装条目、侧栏都要按插件身份显示同一枚图标，而
   * 只有真带面板的插件才有 `ui`。此前只能借 `ui[].icon`，于是「有图标、没面板」的插件
   * （CAD、Flow、Work…）在市场里只能退化成字母头像。
   *
   * 渲染口径与 `ui[].icon` 完全一致：宿主解析成 `/api/plugins/<id>/assets/…` 后按单色渲染
   * （CSS mask，跟随文字色）。请提供单色线条或纯色形状的 SVG；需要 `assets: true`。
   */
  icon: z.string().nullable().default(null),
  /**
   * 本项目 UI 面板入口（`kenfutwork.ui`，与 bundle 同级）：按 `slot` 出现在四处之一，
   * 点开在面板里以 iframe 渲染 `url`（通常是插件自己的路由或由本项目托管的资源）。
   */
  ui: z.array(pluginUiEntrySchema).default([]),
  /** 声明式卡片（`kenfutwork.cards`）：只允许纯数据，命中工具名后在工具卡位置显示。 */
  cards: z.array(pluginCardDeclarationSchema).default([]),
  /** 主题包声明（`kenfutwork.themes`）：按 KenFut DesignSystem 规范校验后的主题包列表。 */
  themes: z.array(appearanceCustomThemeSchema).default([]),
  /** 安装期会执行的包生命周期脚本（危险面） */
  lifecycleScripts: z.array(z.string()).default([]),
  /** 依赖的 in-box dsh bundle（`@deepseek-ai/dsh-*`），需要 dsh 运行时 */
  dshBaseDependencies: z.array(z.string()).default([]),
  /** 是否声明原生构建（binding.gyp / .node） */
  hasNativeBuild: z.boolean().default(false),
  dependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
});
export type PluginBundleManifest = z.infer<typeof pluginBundleManifestSchema>;

// === 兼容性报告（门禁输出） ===

export const COMPAT_ISSUE_CODES = [
  /** 缺 package.json 或不可解析 */
  "manifest_missing",
  /** package.json 不是合法 JSON，或缺少 name / 声明的配置层文件不存在 */
  "manifest_invalid",
  /** 既非 dsh bundle 也非本项目 bundle（无 patch 声明） */
  "bundle_declaration_missing",
  /** patch 文件缺失或不是合法 YAML 行数组 */
  "patch_invalid",
  /** 依赖 dsh in-box base bundle（`@deepseek-ai/dsh-*`）——需要 dsh 运行时 */
  "requires_dsh_runtime",
  /** 携带 dsh web 客户端 UI */
  "requires_dsh_client",
  /** 依赖我方 kernel 未提供的能力 */
  "capability_unsupported",
  /** 订阅了本内核不派发的事件（订阅也不会触发） */
  "event_unsupported",
  /** 安装期生命周期脚本会执行任意代码（需显式授权） */
  "lifecycle_script_present",
  /** 声明原生构建 */
  "native_build_required",
  /** 模块直连系统能力（child_process / worker_threads / fs 等），绕过能力面 */
  "unsafe_module_require",
  /** 使用动态属性访问上下文（`ctx[...]`），所需能力无法静态判定 */
  "dynamic_context_access",
  /** Node 引擎不满足 */
  "engines_incompatible",
  /** 声明了无法安全求值的配置表达式（dsh `!!js`） */
  "config_expression_unsupported",
  /** 未声明任何能力（纯副作用插件，无法保证行为） */
  "capability_undeclared",
] as const;
export const compatIssueCodeSchema = z.enum(COMPAT_ISSUE_CODES);
export type CompatIssueCode = z.infer<typeof compatIssueCodeSchema>;

export const compatIssueSchema = z.object({
  code: compatIssueCodeSchema,
  /** blocker 阻止安装；warning 提示但放行 */
  severity: z.enum(["blocker", "warning"]),
  message: z.string().min(1),
  detail: z.string().optional(),
});
export type CompatIssue = z.infer<typeof compatIssueSchema>;

export const compatReportSchema = z.object({
  /** 全部门禁通过才为 true；false 即拒绝安装 */
  compatible: z.boolean(),
  format: bundleFormatSchema,
  name: z.string(),
  version: z.string(),
  requiredCapabilities: z.array(canonicalCapabilitySchema),
  supportedCapabilities: z.array(canonicalCapabilitySchema),
  unsupportedCapabilities: z.array(canonicalCapabilitySchema),
  issues: z.array(compatIssueSchema),
  checkedAt: z.iso.datetime({ offset: true }),
});
export type CompatReport = z.infer<typeof compatReportSchema>;

// === 市场与已安装条目 ===

export const pluginMarketSourceSchema = z.enum(["builtin", "registry", "url"]);
export type PluginMarketSource = z.infer<typeof pluginMarketSourceSchema>;

/** 宿主包图标只接受已声明资产路径；不携带接入凭据或任意服务器地址。 */
export function isPluginIconResourceReference(
  value: string | undefined,
  pluginId?: string,
): value is string {
  const match = value?.match(
    /^\/api\/plugins\/([^/?#]+)\/assets\/([^?#\\]+)$/u,
  );
  const encodedId = match?.[1];
  const path = match?.[2];
  if (!encodedId || !path) return false;
  const safePart = (part: string) =>
    part !== "" &&
    !part.includes("/") &&
    !part.includes("\\") &&
    [...part].every(
      (character) =>
        character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
    );
  try {
    const id = decodeURIComponent(encodedId);
    if (!safePart(id) || (pluginId !== undefined && id !== pluginId))
      return false;
    return path.split("/").every((part) => {
      const decoded = decodeURIComponent(part);
      return !decoded.startsWith(".") && safePart(decoded);
    });
  } catch {
    return false;
  }
}

/** 清单图标的assets前缀指向已有包资源端点，其余路径必须符合同一引用契约。 */
export function createPluginIconResourceReference(
  pluginId: string,
  declaredPath: string,
): string | undefined {
  const relative = declaredPath.replace(/^assets\//u, "");
  const resource = `/api/plugins/${encodeURIComponent(pluginId)}/assets/${relative.split("/").map(encodeURIComponent).join("/")}`;
  return isPluginIconResourceReference(resource, pluginId)
    ? resource
    : undefined;
}

export const pluginMarketEntrySchema = z.object({
  /** 市场条目 id：内置为插件名，第三方为 `owner/repo` */
  id: z.string().min(1),
  name: z.string().min(1),
  title: z.string(),
  description: z.string(),
  source: pluginMarketSourceSchema,
  /** 第三方条目的仓库地址 */
  repositoryUrl: z.string().nullable().default(null),
  /** 第三方条目的精确提交（安装前固定，防上游漂移） */
  headSha: z.string().nullable().default(null),
  /** 上游可安装性标注（如 skillhub 的 verified） */
  installability: z.string().nullable().default(null),
  category: z.string().nullable().default(null),
  /** 内核必需插件，不可卸载 */
  system: z.boolean().default(false),
  installed: z.boolean().default(false),
  /** 安装与启用是独立事实；停用不能伪装成卸载。 */
  enabled: z.boolean(),
  scope: z.enum(["design", "code", "shared"]).nullable(),
  /** 插件贡献的 UI 面板入口（仅已安装且启用时非空）。 */
  ui: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        slot: z.string().default("sidebar"),
        url: z.string().min(1),
        icon: z.string().nullable().default(null),
        /** 面板有自己的配置视图：宿主标题栏出「配置」按钮（postMessage 通知面板切换）。 */
        configurable: z.boolean().default(false),
      }),
    )
    .default([]),
  /** 插件声明式卡片（仅已安装且启用时非空；键值行按治理上限截断）。 */
  cards: z.array(pluginCardDeclarationSchema).default([]),
  themes: z.array(appearanceCustomThemeSchema).default([]),
});
export type PluginMarketEntry = z.infer<typeof pluginMarketEntrySchema>;

export const pluginThemeContributionSchema = appearanceCustomThemeSchema.extend(
  {
    pluginId: z.string().min(1),
    pluginName: z.string().min(1),
  },
);
export type PluginThemeContribution = z.infer<
  typeof pluginThemeContributionSchema
>;

export const pluginThemesResponseSchema = z.object({
  themes: z.array(pluginThemeContributionSchema),
});
export type PluginThemesResponse = z.infer<typeof pluginThemesResponseSchema>;

export interface PluginPanelEntry {
  id: string;
  entryId: string;
  pluginId: string;
  title: string;
  slot: string;
  url: string;
  icon: string | null;
  /** 宿主标题栏「配置」按钮（面板声明 configurable 才出现）。 */
  configurable: boolean;
}

/** 同一安装库存供各工作区消费；空作用域沿既有通用插件语义。 */
export function projectPluginPanels(
  plugins: PluginMarketEntry[],
  slot: string,
  mode?: "code" | "design" | "flow",
): PluginPanelEntry[] {
  return plugins
    .filter((plugin) => plugin.installed && plugin.enabled)
    .filter(
      (plugin) =>
        !mode ||
        !plugin.scope ||
        plugin.scope === "shared" ||
        plugin.scope === mode,
    )
    .flatMap((plugin) =>
      plugin.ui
        .filter((entry) => entry.slot === slot)
        .map((entry) => ({
          ...entry,
          id: `${plugin.id}:${entry.id}`,
          entryId: entry.id,
          pluginId: plugin.id,
        })),
    );
}

export const installedPluginSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  source: pluginMarketSourceSchema,
  repositoryUrl: z.string().nullable().default(null),
  /** 固定的提交；`url` 来源安装必须非空 */
  headSha: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  manifest: pluginBundleManifestSchema,
  report: compatReportSchema,
  installedAt: z.iso.datetime({ offset: true }),
});
export type InstalledPlugin = z.infer<typeof installedPluginSchema>;

// === 请求 / 响应 ===

/** 直接填 GitHub 仓库链接安装；`ref` 为分支/tag/commit，省略时锁默认分支 HEAD。 */
export const pluginInstallRequestSchema = z.object({
  url: z.string().trim().min(1),
  ref: z.string().trim().min(1).optional(),
  /** 显式授权安装期生命周期脚本（默认拒绝，见门禁 lifecycle_script_present） */
  allowLifecycleScripts: z.boolean().default(false),
});
export type PluginInstallRequest = z.infer<typeof pluginInstallRequestSchema>;

/** 安装**随应用自带的 bundle**（市场里点「安装」即可，无需找来源链接）。 */
export const pluginInstallBuiltinRequestSchema = z.object({
  /** 自带 bundle 的包名（如 `kenfutwork-mihome`） */
  builtin: z.string().trim().min(1),
  allowLifecycleScripts: z.boolean().default(false),
});
export type PluginInstallBuiltinRequest = z.infer<
  typeof pluginInstallBuiltinRequestSchema
>;

/**
 * 从已授权工作目录安装插件 bundle。
 *
 * `canvasId` 决定沙箱目录（与技能/agent 同一处解析）；`path` 是相对沙箱根的
 * bundle 目录（其 package.json 需声明 kenfutwork.bundle / dsh.bundle；旧名
 * loomic.bundle 仍被接受）。服务端校验
 * 画布归属与路径不越界，不信任前端传来的路径。
 */
export const sandboxPluginInstallRequestSchema = z.union([
  codeWorkDirectoryTargetSchema.extend({ path: z.string().min(1) }),
  visualWorkDirectoryTargetSchema.extend({ path: z.string().min(1) }),
]);
export type SandboxPluginInstallRequest = z.infer<
  typeof sandboxPluginInstallRequestSchema
>;

/** 工作目录里扫到的插件 bundle 候选。 */
export const sandboxPluginBundleSchema = z.object({
  path: z.string(),
  name: z.string(),
  version: z.string(),
  declaredBy: z.enum(["kenfutwork", "dsh"]),
});
export type SandboxPluginBundle = z.infer<typeof sandboxPluginBundleSchema>;

export const sandboxPluginBundleListResponseSchema = z.object({
  bundles: z.array(sandboxPluginBundleSchema),
});
export type SandboxPluginBundleListResponse = z.infer<
  typeof sandboxPluginBundleListResponseSchema
>;

/** 导入本地/远端 bundle 目录（不安装，仅校验并返回报告）。 */
export const pluginInspectRequestSchema = z.object({
  url: z.string().trim().min(1),
  ref: z.string().trim().min(1).optional(),
});
export type PluginInspectRequest = z.infer<typeof pluginInspectRequestSchema>;

/** 导出的目标格式：dsh 原生 bundle 或本项目 bundle。 */
export const pluginExportRequestSchema = z.object({
  name: z.string().trim().min(1),
  // 导出只产出两种宿主可装的骨架；Pi / Claude Code 产物直接使用上游生态自己的工具链。
  format: z.enum(["dsh", "kenfutwork"]).default("dsh"),
});
export type PluginExportRequest = z.infer<typeof pluginExportRequestSchema>;

/** 导出产物：可直接落盘为 npm 包的文件集合。 */
export const pluginExportArtifactSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  format: bundleFormatSchema,
  /** 相对包根的文件路径 → 文本内容 */
  files: z.record(z.string(), z.string()),
  /** 该产物在目标宿主的安装命令（人类可读指引） */
  installHint: z.string(),
});
export type PluginExportArtifact = z.infer<typeof pluginExportArtifactSchema>;

export const pluginMarketListResponseSchema = z.object({
  plugins: z.array(pluginMarketEntrySchema),
});
export type PluginMarketListResponse = z.infer<
  typeof pluginMarketListResponseSchema
>;
export const pluginToggleRequestSchema = z.object({ enabled: z.boolean() });
export const pluginToggleResponseSchema = z.object({
  id: z.string().min(1),
  installed: z.literal(true),
  enabled: z.boolean(),
});

export const pluginInspectResponseSchema = z.object({
  manifest: pluginBundleManifestSchema,
  report: compatReportSchema,
});
export type PluginInspectResponse = z.infer<typeof pluginInspectResponseSchema>;

/** 插件路由声明（`ctx.routes.register`；服务端据此把请求派发给插件）。 */
export const pluginRouteSpecSchema = z.object({
  method: z.enum(["GET", "POST"]).default("GET"),
  path: z.string().min(1),
  /**
   * 是否公开（默认 false = 需要登录）。UI 面板 iframe 无法带 Authorization 头，
   * 面板页面本身通常声明 public: true，数据接口仍保持登录门。
   */
  public: z.boolean().default(false),
});
export type PluginRouteSpec = z.infer<typeof pluginRouteSpecSchema>;

export const pluginInstallResponseSchema = z.object({
  installed: installedPluginSchema,
  report: compatReportSchema,
});
export type PluginInstallResponse = z.infer<typeof pluginInstallResponseSchema>;

/**
 * 门禁拦截响应（HTTP 422）：安装被拒时**必须回传完整报告**，
 * 让用户看到是哪条判定拦下的，而不是一句笼统的「安装失败」。
 */
export const pluginIncompatibleResponseSchema = z.object({
  error: z.object({
    code: z.literal("plugin_incompatible"),
    message: z.string(),
  }),
  report: compatReportSchema,
});
export type PluginIncompatibleResponse = z.infer<
  typeof pluginIncompatibleResponseSchema
>;

// === 外部插件市场源 ===

/** 三种外部生态：Claude Code 市场 / Pi 包 / DSH 插件清单。 */
export const pluginMarketSourceKindSchema = z.enum(["claude", "pi", "dsh"]);
export type PluginMarketSourceKind = z.infer<
  typeof pluginMarketSourceKindSchema
>;

/**
 * 一条市场源条目（归一化后的可安装事实）。
 * `installUrl` 不是可安装地址（清单只给了名字）时为 null。
 */
export const pluginMarketSourceEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  version: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  installUrl: z.string().nullable(),
});
export type PluginMarketSourceEntry = z.infer<
  typeof pluginMarketSourceEntrySchema
>;

/** 一个市场源的当前快照：读取失败如实报错，不静默返回空列表。 */
export const pluginMarketSourceSnapshotSchema = z.object({
  id: z.string().min(1),
  /** 清单展示名（缺省回落 hostname 或 id）。 */
  name: z.string().min(1).optional(),
  /** 清单说明（可选）。 */
  description: z.string().nullable().optional(),
  url: z.string().min(1),
  /** 声明的生态；null 表示按清单形状识别。 */
  declaredKind: pluginMarketSourceKindSchema.nullable(),
  /** 实际使用的生态（识别结果）；未启用或读取失败时可能为 null。 */
  kind: pluginMarketSourceKindSchema.nullable(),
  enabled: z.boolean(),
  /** 用户通过界面添加的来源可移除；环境变量配置源只读。 */
  removable: z.boolean().optional(),
  state: z.enum(["ready", "error", "disabled"]),
  entries: z.array(pluginMarketSourceEntrySchema),
  /** state=error 时的可读原因；ready 时为 null。 */
  message: z.string().nullable(),
  /** 本轮读取完成时间（毫秒时间戳）；未读过为 null。 */
  checkedAt: z.number().int().nullable(),
});
export type PluginMarketSourceSnapshot = z.infer<
  typeof pluginMarketSourceSnapshotSchema
>;

export const pluginMarketSourcesResponseSchema = z.object({
  sources: z.array(pluginMarketSourceSnapshotSchema),
});
export type PluginMarketSourcesResponse = z.infer<
  typeof pluginMarketSourcesResponseSchema
>;
