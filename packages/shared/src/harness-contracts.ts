import {
  type GroupMember,
  groupMemberSchema,
  harnessIconKindSchema,
} from "@zcode/shared/zcode-protocol-v4";
import { z } from "zod";
import type { ProviderChatApi } from "./provider-contracts.js";

export {
  type GroupMember,
  groupMemberSchema,
  type HarnessIconKind,
  harnessIconKindSchema,
} from "@zcode/shared/zcode-protocol-v4";

/** 本机多智能体与群聊自带插件包名（用于插件市场与侧边栏门控）。 */
export const LOCAL_AGENTS_PLUGIN_BUNDLE_NAME = "kenfutwork-local-agents";

/**
 * 可插拔 Harness 的跨端描述。服务端实际注册的驱动持有执行实现；
 * HTTP 只暴露列表所需的只读摘要，不返回 provider 对象或凭据。
 */
export const harnessAuthModeSchema = z.enum(["native", "host-provider"]);
export type HarnessAuthMode = z.infer<typeof harnessAuthModeSchema>;

/** 仅列出驱动能同时指定供应商地址、凭据和模型的对话接口。 */
export function localAgentChatApis(
  driverId: string,
  hasCustomHeaders = false,
): readonly ProviderChatApi[] {
  switch (driverId) {
    case "deepseek":
    case "pi-rpc":
      return ["completions", "responses", "anthropic"];
    case "opencode":
    case "kimi":
      return ["completions", "anthropic"];
    case "copilot":
      return hasCustomHeaders ? [] : ["completions", "anthropic"];
    case "qwen":
    case "minimax-code":
      return hasCustomHeaders ? [] : ["completions"];
    case "codex":
      return hasCustomHeaders ? [] : ["responses"];
    case "claude-code":
      return hasCustomHeaders ? [] : ["anthropic"];
    case "custom-acp":
      return hasCustomHeaders ? [] : ["completions", "responses", "anthropic"];
    default:
      return [];
  }
}

export const conversationKindSchema = z.enum(["single", "group"]);
export type ConversationKind = z.infer<typeof conversationKindSchema>;

/** 发言者标识：群聊消息携带，单人内置对话可省略。 */
export const messageSenderSchema = z
  .object({
    agentRef: z.string().trim().min(1).max(160),
    displayName: z.string().trim().min(1).max(120),
    iconKind: harnessIconKindSchema,
  })
  .strict();
export type MessageSender = z.infer<typeof messageSenderSchema>;

/** 本机 CLI 驱动的认证与模型偏好（写入 `instance_settings.cliDriverPreferences`）。 */
export const cliDriverPreferenceSchema = z
  .object({
    authMode: harnessAuthModeSchema.default("native"),
    /** 仅 `host-provider` 模式使用：引用 `modelProviders` 实例 ID。 */
    providerInstanceId: z.string().trim().min(1).max(120).optional(),
    /** 可选覆盖模型 ID。 */
    model: z.string().trim().min(1).max(200).optional(),
    /** 可选自定义 CLI 可执行文件路径（如未加入 PATH 的自定义安装）。 */
    cliPath: z.string().trim().min(1).max(512).optional(),
    /** 自定义 ACP 驱动专用启动参数。 */
    args: z.array(z.string().max(256)).max(32).optional(),
  })
  .strict();
export type CliDriverPreference = z.infer<typeof cliDriverPreferenceSchema>;

export const harnessCapabilitiesSchema = z
  .object({
    context: z.enum(["host", "native"]),
    compaction: z.boolean(),
    branch: z.boolean(),
    subagents: z.boolean(),
    nativeTools: z.boolean(),
  })
  .strict();

export const registeredHarnessProviderSummarySchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    displayName: z.string().trim().min(1).max(100),
    capabilities: harnessCapabilitiesSchema,
    /** 以下为扩展可选字段，保持旧版只读摘要响应向后兼容。 */
    providerId: z.string().trim().min(1).max(100).optional(),
    agentRef: z.string().trim().min(1).max(160).optional(),
    iconKind: harnessIconKindSchema.optional(),
    authMode: harnessAuthModeSchema.optional(),
    authModes: z.array(harnessAuthModeSchema).optional(),
    available: z.boolean().optional(),
    unavailableReason: z.string().max(500).optional(),
    version: z.string().max(100).optional(),
    binaryPath: z.string().max(512).optional(),
    supportsDirectInvocation: z.boolean().optional(),
    signedIn: z.boolean().optional(),
  })
  .strict();

export const harnessProviderListResponseSchema = z
  .object({
    providers: z.array(registeredHarnessProviderSummarySchema),
  })
  .strict();

/** 创建多 Agent 群聊请求。 */
export const groupChatCreateRequestSchema = z
  .object({
    projectId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200),
    members: z.array(groupMemberSchema).min(2).max(16),
    adminAgentRef: z.string().trim().min(1).max(160),
    rootDirectory: z.string().trim().min(1).max(1_024).optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.members.some((member) => member.agentRef === input.adminAgentRef),
    "群聊管理员必须是已选成员之一。",
  );
export type GroupChatCreateRequest = z.infer<
  typeof groupChatCreateRequestSchema
>;

export const groupChatSummarySchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    title: z.string(),
    conversationKind: conversationKindSchema,
    agentRef: z.string().nullable(),
    groupAdminAgentRef: z.string().nullable(),
    groupMembers: z.array(groupMemberSchema),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    unread: z.boolean().optional(),
    updatedAt: z.string(),
  })
  .strict();
export type GroupChatSummary = z.infer<typeof groupChatSummarySchema>;

/** 从正文中提取当前群聊成员，排除邮箱，优先匹配完整的较长名称。 */
export function extractMemberMentionsFromText(
  text: string,
  members: readonly GroupMember[],
): string[] {
  if (!text.includes("@")) return [];
  const names = members
    .flatMap(({ agentRef, displayName }) => [
      { name: agentRef, agentRef },
      { name: displayName, agentRef },
    ])
    .sort((a, b) => b.name.length - a.name.length);
  const hits = new Set<string>();
  for (const match of text.matchAll(/(?<![a-zA-Z0-9._%+-])@/gu)) {
    const start = match.index + 1;
    const member = names.find(
      ({ name }) =>
        text.startsWith(name, start) &&
        /^(?:$|[\s，。！？、；：,!?;:]|\p{Ps}|\p{Pe}|\.(?!\w))/u.test(
          text.slice(start + name.length),
        ),
    );
    if (member) hits.add(member.agentRef);
  }
  return members
    .map((member) => member.agentRef)
    .filter((ref) => hits.has(ref));
}

export const groupChatUpdateRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    unread: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined ||
      input.pinned !== undefined ||
      input.archived !== undefined ||
      input.unread !== undefined,
    "至少需要提供一个待更新字段。",
  );
export type GroupChatUpdateRequest = z.infer<
  typeof groupChatUpdateRequestSchema
>;

export const groupChatListResponseSchema = z
  .object({
    conversations: z.array(groupChatSummarySchema),
  })
  .strict();

/** 群聊消息发送请求：带 `mentions` 时跳过管理员直接唤起对应成员；`sendId` 作幂等键。 */
export const groupChatMessageRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(32_000),
    mentions: z.array(z.string().trim().min(1).max(160)).max(16).optional(),
    sendId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type GroupChatMessageRequest = z.infer<
  typeof groupChatMessageRequestSchema
>;

export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;
export type RegisteredHarnessProviderSummary = z.infer<
  typeof registeredHarnessProviderSummarySchema
>;
export type HarnessProviderListResponse = z.infer<
  typeof harnessProviderListResponseSchema
>;
