import { z } from "zod";

/** 统一图标分类：覆盖内置引擎、Pi RPC 及吸收自 OpenMausBot Apache-2.0 的全部本机 CLI 驱动。 */
export const harnessIconKindSchema = z.enum([
  "first-party",
  "claude-code",
  "codex",
  "opencode",
  "deepseek",
  "command-code",
  "antigravity",
  "pi",
  "grok",
  "gemini",
  "qwen",
  "kimi",
  "kiro",
  "qoder",
  "cline",
  "copilot",
  "devin",
  "droid",
  "hermes",
  "minimax-code",
  "mistral-vibe",
  "muse-code",
  "omp",
  "acp",
  "generic",
]);
export type HarnessIconKind = z.infer<typeof harnessIconKindSchema>;

/** 群聊成员记录：与 `code_ui_sessions.group_members` jsonb 形状一致。 */
export const groupMemberSchema = z
  .object({
    agentRef: z.string().trim().min(1).max(160),
    displayName: z.string().trim().min(1).max(120),
    iconKind: harnessIconKindSchema,
    role: z.enum(["admin", "member"]),
  })
  .strict();
export type GroupMember = z.infer<typeof groupMemberSchema>;
