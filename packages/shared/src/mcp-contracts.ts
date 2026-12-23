import {
  JSONRPCErrorResponseSchema,
  JSONRPCMessageSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { zcodeMcpListParamsSchema } from "@zcode/shared";
import { z } from "zod";
import { runIdSchema } from "./contracts.js";
import { applicationErrorResponseSchema } from "./http.js";

/** 原用户层读取只承接UI上下文；本机MCP由实例持有，不建立Project或Task。 */
export const codeUiMcpSettingsLoadRequestSchema = z
  .object({
    workspacePath: z.string().optional(),
  })
  .strict();
export const codeUiMcpSettingsReadRequestSchema = z
  .object({ hostRecordId: z.uuid() })
  .strict();
export const codeUiMcpStatusRequestSchema =
  codeUiMcpSettingsLoadRequestSchema.extend({
    workspaceIdentity: z.string().optional(),
    mode: zcodeMcpListParamsSchema.shape.mode,
    mcpServers: zcodeMcpListParamsSchema.shape.mcpServers,
  });

/** 标准MCP wire直接采用官方SDK契约；不另造工具、Task或身份DTO。 */
export const computerUseMcpMessageSchema = JSONRPCMessageSchema;
export const computerUseMcpQuerySchema = z.object({ runId: runIdSchema });
export const computerUseSnapshotQuerySchema = z.object({
  taskId: z.uuid(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
/** SDK HTTP层的解析/会话错误用null id；标准MCP消息的RequestId仍保持原SDK约束。 */
export const computerUseMcpTransportErrorSchema =
  JSONRPCErrorResponseSchema.extend({
    id: JSONRPCErrorResponseSchema.shape.id.nullable(),
  });
export const computerUseMcpErrorResponseSchema = z.union([
  computerUseMcpTransportErrorSchema,
  applicationErrorResponseSchema,
]);
export const computerUseMcpEventStreamSchema = z
  .string()
  .describe("标准MCP Streamable HTTP的SSE消息流；每个data帧是原JSON-RPC消息。");

/**
 * MCP server 管理契约（`/api/mcp/servers*`）。
 *
 * 密钥纪律：请求可携带 `env` 与 HTTP `headers`（含值），响应只回 `envKeys` / `headerKeys`。
 * 授权设置经原宿主按稳定记录 ID 读取凭据；目录、工具参数和事件不携带值。
 */

export const mcpServerSourceSchema = z.enum(["env", "managed", "plugin"]);
export type McpServerSource = z.infer<typeof mcpServerSourceSchema>;

export const mcpServerStatusSchema = z.enum(["connected", "error", "disabled"]);
export type McpServerStatusValue = z.infer<typeof mcpServerStatusSchema>;

export const mcpServerKindSchema = z.enum(["stdio", "http"]);
export type McpServerKind = z.infer<typeof mcpServerKindSchema>;

export const mcpServerViewSchema = z.object({
  /** 库内配置才有 id；来源为 env 的条目为 null（只读）。 */
  id: z.string().nullable(),
  name: z.string().min(1),
  source: mcpServerSourceSchema,
  enabled: z.boolean(),
  status: mcpServerStatusSchema,
  /** 传输类型：stdio = 本地子进程（command/args），http = 远程端点（url）。 */
  kind: mcpServerKindSchema.default("stdio"),
  /** http 类型的远程端点 URL。 */
  url: z.string().nullable(),
  command: z.string(),
  args: z.array(z.string()),
  /** 仅键名，值不外发。 */
  envKeys: z.array(z.string()),
  /** http 类型的自定义请求头，同样**只回键名**（如 Authorization）。 */
  headerKeys: z.array(z.string()),
  toolCount: z.number(),
  error: z.string().nullable(),
});
export type McpServerView = z.infer<typeof mcpServerViewSchema>;

export const mcpServerListResponseSchema = z.object({
  servers: z.array(mcpServerViewSchema),
});
export type McpServerListResponse = z.infer<typeof mcpServerListResponseSchema>;

const mcpEnvSchema = z.record(z.string(), z.string());

/**
 * http 类型的自定义请求头（HA 的 `POST /api/mcp` 一类端点靠 `Authorization` 鉴权）。
 *
 * 名按 HTTP token 收窄（Authorization / X-Api-Key 这类，不放任任意字节），值禁 CR/LF
 * ——拼进 `requestInit.headers` 前必须先挡住头注入。值等同密钥：普通目录仅下发键名。
 */
const mcpHeadersSchema = z.record(
  z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9-]+$/, "请求头名只允许字母数字与 -"),
  z
    .string()
    .max(4096)
    .refine((value) => !/[\r\n]/.test(value), "请求头值不能含换行"),
);

export const mcpServerCreateRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, "名称只允许字母数字与 - _"),
    kind: mcpServerKindSchema.default("stdio"),
    /** stdio：本地可执行命令。http：远程端点 URL（http/https）。 */
    command: z.string().trim().max(500).optional(),
    /** http 类型的远程端点 URL。 */
    url: z.string().trim().max(500).optional(),
    args: z.array(z.string().max(500)).max(50).default([]),
    env: mcpEnvSchema.default({}),
    /** http 类型的自定义请求头（值只写不读）。 */
    headers: mcpHeadersSchema.default({}),
    enabled: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "stdio" && !value.command?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["command"],
        message: "stdio 类型必须提供本地命令",
      });
    }
    if (value.kind === "stdio" && Object.keys(value.headers).length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["headers"],
        message: "stdio 类型用 env 传密钥，不支持自定义请求头",
      });
    }
    if (value.kind === "http") {
      if (value.command?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["command"],
          message: "http 类型不需要本地命令（用 url 表示远程端点）",
        });
      }
      const url = value.url?.trim();
      if (!url || !/^https?:\/\//.test(url)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["url"],
          message: "http 类型必须提供 http(s) 远程端点 URL",
        });
      }
    }
  });
export type McpServerCreateRequest = z.infer<
  typeof mcpServerCreateRequestSchema
>;

export const mcpServerUpdateRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, "名称只允许字母数字与 - _")
    .optional(),
  command: z.string().trim().min(1).max(500).optional(),
  /** http 类型的远程端点 URL（编辑 http 行时改它；kind 本身不支持就地切换）。 */
  url: z.string().trim().min(1).max(500).optional(),
  args: z.array(z.string().max(500)).max(50).optional(),
  env: mcpEnvSchema.optional(),
  /** http 类型的自定义请求头（提供时整体替换；值只写不读）。 */
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional(),
});
export type McpServerUpdateRequest = z.infer<
  typeof mcpServerUpdateRequestSchema
>;

/** 原配置表单的本机宿主写边界；原件不另建文件配置或安装数据。 */
export const codeUiMcpSettingsSaveRequestSchema = z
  .object({
    action: z.enum(["upsert", "delete", "set-enabled"]),
    source: z.literal("zcodeagentmcp"),
    name: mcpServerCreateRequestSchema.shape.name,
    hostRecordId: z.uuid().nullable(),
    projectPath: z.string().optional(),
    location: z.unknown().optional(),
    enabled: z.boolean().optional(),
    config: z
      .object({
        type: z.enum(["stdio", "http"]).optional(),
        command: z.string().optional(),
        url: z.string().optional(),
        args: z.array(z.string()).optional(),
        env: mcpEnvSchema.optional(),
        enable: z.boolean().optional(),
        headers: mcpHeadersSchema.optional(),
        oauth: z.unknown().optional(),
        timeoutMs: z.number().optional(),
        protocolVersion: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const mcpServerResponseSchema = z.object({
  server: mcpServerViewSchema,
});
export type McpServerResponse = z.infer<typeof mcpServerResponseSchema>;

// === 精选目录与官方注册表（MCP 市场） ===

export const mcpCuratedParamSchema = z.object({
  key: z.string(),
  label: z.string(),
  example: z.string(),
  required: z.boolean(),
});

export const mcpCuratedServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  command: z.string(),
  argsTemplate: z.array(z.string()),
  params: z.array(mcpCuratedParamSchema),
  envKeys: z.array(z.string()).optional(),
  requires: z.enum(["node", "python"]),
  homepage: z.string().optional(),
});
export type McpCuratedServer = z.infer<typeof mcpCuratedServerSchema>;

export const mcpCuratedListResponseSchema = z.object({
  servers: z.array(mcpCuratedServerSchema),
});
export type McpCuratedListResponse = z.infer<
  typeof mcpCuratedListResponseSchema
>;

export const mcpRegistryServerSchema = z.object({
  name: z.string(),
  description: z.string(),
  version: z.string(),
  repositoryUrl: z.string().nullable(),
  packages: z.array(
    z.object({
      registryType: z.string(),
      identifier: z.string(),
      version: z.string().optional(),
      transportType: z.string().optional(),
      runtimeHint: z.string().optional(),
    }),
  ),
  remotes: z.array(z.object({ type: z.string(), url: z.string().optional() })),
  /** 建议的接入类型：http = 远程端点（suggestedUrl），stdio = 本地包（suggestedCommand）。 */
  kind: mcpServerKindSchema.default("stdio"),
  installable: z.boolean(),
  unsupportedReason: z.string().nullable(),
  suggestedCommand: z.string().nullable(),
  suggestedArgs: z.array(z.string()),
  /** http 类型的建议端点 URL（stdio 为 null）。 */
  suggestedUrl: z.string().nullable(),
  suggestedName: z.string(),
  isLatest: z.boolean(),
});
export type McpRegistryServer = z.infer<typeof mcpRegistryServerSchema>;

export const mcpRegistrySearchResponseSchema = z.object({
  servers: z.array(mcpRegistryServerSchema),
  count: z.number(),
  nextCursor: z.string().nullable(),
});
export type McpRegistrySearchResponse = z.infer<
  typeof mcpRegistrySearchResponseSchema
>;

// === Claude Code 官方市场的 MCP 服务（`/api/mcp/claude-marketplace*`） ===

/**
 * Claude Code 的 MCP 服务随插件分发：官方市场仓库的 `marketplace.json` 列出插件，
 * 每个插件在 `.mcp.json` 或 `plugin.json` 里声明 `mcpServers`。服务端读完这些声明后
 * 换算成本项目可添加的形态；下面是交给界面的形状。
 */

/** 添加市场服务时要填的一个变量（`${VAR}`、`${VAR:-默认值}` 或 `user_config.*`）。 */
export const claudeMcpMarketplaceInputSchema = z.object({
  /** 变量名，提交时作为 `values` 的键。 */
  name: z.string().min(1),
  /** 展示名：插件 `userConfig` 的标题，没有就用变量名。 */
  label: z.string().min(1),
  description: z.string().nullable(),
  required: z.boolean(),
  /** 按密码框输入（插件标记 sensitive，或变量名像密钥）。 */
  secret: z.boolean(),
  /** 预填的默认值；没有为 null。 */
  default: z.string().nullable(),
});
export type ClaudeMcpMarketplaceInput = z.infer<
  typeof claudeMcpMarketplaceInputSchema
>;

export const claudeMcpMarketplaceServerSchema = z.object({
  /** 稳定标识：`<插件名>:<服务名>`，添加时按它取回定义。 */
  id: z.string().min(1),
  /** 服务名（插件里 `mcpServers` 的键）。 */
  serverName: z.string().min(1),
  /** 添加时建议的名称（只留字母数字与 - _）。 */
  suggestedName: z.string().min(1),
  plugin: z.string().min(1),
  pluginTitle: z.string().min(1),
  description: z.string(),
  author: z.string().nullable(),
  category: z.string().nullable(),
  homepage: z.string().nullable(),
  kind: mcpServerKindSchema,
  /** 来源市场源标识（official 或自定义源 id）；旧缓存缺失时由调用方视为 official。 */
  sourceId: z.string().min(1).optional(),
  /** 来源市场展示名。 */
  sourceName: z.string().min(1).optional(),
  /** 启动命令与参数，或远程地址；变量保留原样。 */
  summary: z.string().min(1),
  inputs: z.array(claudeMcpMarketplaceInputSchema),
  addable: z.boolean(),
  /** 不能添加的原因，`addable` 为 false 时有值，直接展示。 */
  unsupportedReason: z.string().nullable(),
});
export type ClaudeMcpMarketplaceServer = z.infer<
  typeof claudeMcpMarketplaceServerSchema
>;

export const claudeMcpMarketplaceSourceSchema = z.object({
  /** 来源稳定标识：official 或自定义来源 id。 */
  id: z.string().min(1),
  /** 来源展示名。 */
  name: z.string().min(1),
  kind: z.enum(["official", "custom"]),
  /** 自定义清单地址；官方市场为 null。 */
  url: z.string().nullable(),
  state: z.enum(["loading", "ready", "failed"]),
  /** 该来源当前已编译出的服务数。 */
  count: z.number().int().min(0),
  /** 读取失败时的可读原因。 */
  message: z.string().nullable(),
});
export type ClaudeMcpMarketplaceSource = z.infer<
  typeof claudeMcpMarketplaceSourceSchema
>;

export const claudeMcpMarketplaceSnapshotSchema = z.object({
  marketplace: z
    .object({ name: z.string().min(1), owner: z.string().min(1) })
    .nullable(),
  /**
   * loading：首次读取进行中，`servers` 是已读到的部分；
   * ready：有完整结果；failed：市场清单读不到，且没有旧结果可给。
   */
  state: z.enum(["loading", "ready", "failed"]),
  /** 正在后台重读，此时 `servers` 是上一次的完整结果。 */
  refreshing: z.boolean(),
  /** 已读取的插件数与可读取的插件总数。 */
  checked: z.number().int().min(0),
  total: z.number().int().min(0),
  /** 读取失败的插件数（网络、超时、文件损坏）。 */
  unreadable: z.number().int().min(0),
  /** 这份结果读完的时间（毫秒时间戳）；没读完过为 null。 */
  completedAt: z.number().nullable(),
  servers: z.array(claudeMcpMarketplaceServerSchema),
  /** 各市场源状态与条目统计（官方 + 自定义源）；旧缓存缺省时由前端回落。 */
  sources: z.array(claudeMcpMarketplaceSourceSchema).optional(),
  /** `state` 为 failed 时的原因。 */
  message: z.string().nullable(),
});
export type ClaudeMcpMarketplaceSnapshot = z.infer<
  typeof claudeMcpMarketplaceSnapshotSchema
>;

export const claudeMcpMarketplaceAddRequestSchema = z.object({
  id: z.string().min(1),
  name: mcpServerCreateRequestSchema.shape.name,
  /** 变量名到填写值的映射。 */
  values: z.record(z.string().min(1), z.string().max(4096)),
});
export type ClaudeMcpMarketplaceAddRequest = z.infer<
  typeof claudeMcpMarketplaceAddRequestSchema
>;

export const claudeMcpMarketplaceAddResponseSchema = mcpServerResponseSchema;
export type ClaudeMcpMarketplaceAddResponse = z.infer<
  typeof claudeMcpMarketplaceAddResponseSchema
>;

// === MCP OAuth 2.0（Authorization Code + PKCE）===

/**
 * 发起授权：受保护的 MCP 端点 + 本机回调地址。
 *
 * 端点缺省时服务端按 well-known 元数据发现；显式给出则直接使用（便于自托管
 * 授权服务器不在标准路径的情形）。`clientSecret` 属于凭据：只写不读，不回显。
 */
export const mcpOAuthAuthorizeRequestSchema = z.object({
  serverUrl: z.string().trim().min(1).max(2_000),
  redirectUri: z.string().trim().min(1).max(2_000),
  clientId: z.string().trim().max(200).optional(),
  clientSecret: z.string().max(4_096).optional(),
  /** 授权范围，空格分隔；缺省用授权服务器声明的 scopes。 */
  scope: z.string().trim().max(2_000).optional(),
  authorizationEndpoint: z.string().trim().max(2_000).optional(),
  tokenEndpoint: z.string().trim().max(2_000).optional(),
});
export type McpOAuthAuthorizeRequest = z.infer<
  typeof mcpOAuthAuthorizeRequestSchema
>;

/** 授权地址与一次性 state；浏览器打开 `authorizationUrl` 完成授权。 */
export const mcpOAuthAuthorizeResponseSchema = z.object({
  state: z.string().min(1),
  authorizationUrl: z.string().min(1),
  /** state 最终有效期（毫秒时间戳）；过期需重新发起。 */
  expiresAt: z.number().int(),
});
export type McpOAuthAuthorizeResponse = z.infer<
  typeof mcpOAuthAuthorizeResponseSchema
>;

/** 授权服务器回调的查询参数（`state` 一次性校验，`code` 用于换令牌）。 */
export const mcpOAuthCallbackQuerySchema = z.object({
  state: z.string().min(1),
  code: z.string().optional(),
  error: z.string().optional(),
});
export type McpOAuthCallbackQuery = z.infer<typeof mcpOAuthCallbackQuerySchema>;

/** 令牌交换结果：只透出非机密事实，令牌值永不下发。 */
export const mcpOAuthTokenResponseSchema = z.object({
  serverUrl: z.string().min(1),
  tokenType: z.string().min(1),
  /** 令牌绝对过期时间（毫秒时间戳）；null 表示上游未给 expires_in。 */
  expiresAt: z.number().int().nullable(),
  scope: z.string().nullable(),
});
export type McpOAuthTokenResponse = z.infer<typeof mcpOAuthTokenResponseSchema>;

export const mcpOAuthStatusQuerySchema = z.object({
  serverUrl: z.string().trim().min(1).max(2_000),
});
export type McpOAuthStatusQuery = z.infer<typeof mcpOAuthStatusQuerySchema>;

export const mcpOAuthStatusResponseSchema = z.object({
  serverUrl: z.string().min(1),
  authorized: z.boolean(),
  expiresAt: z.number().int().nullable(),
  scope: z.string().nullable(),
});
export type McpOAuthStatusResponse = z.infer<
  typeof mcpOAuthStatusResponseSchema
>;
