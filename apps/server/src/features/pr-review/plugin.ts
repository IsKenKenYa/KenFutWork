import { z } from "zod";
import type {
  PluginDefinition,
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import { createPullRequestService } from "./service.js";
import { PullRequestError, type PullRequestService } from "./types.js";

/**
 * PR / CI 闭环插件：把本机 `gh` CLI 的 PR 视图、创建与评论回写挂成 Code 工具。
 *
 * 只读的状态查询与写入的创建/评论分别声明 `access: "read"` / `"write"`，
 * 审批档位据此判定；执行目录只取 Task 主目录，模型参数里没有 cwd。
 */

const statusSchema = z.object({});

const createSchema = z.object({
  title: z.string().min(1).max(200).describe("PR 标题（单行）"),
  body: z.string().min(1).max(8_000).describe("PR 正文（Markdown）"),
  base: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("基准分支；缺省沿用仓库默认分支"),
  head: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("源分支；缺省沿用当前分支"),
  draft: z.boolean().optional().describe("是否创建为草稿 PR"),
});

const commentSchema = z.object({
  number: z
    .number()
    .int()
    .positive()
    .describe("PR 编号（GitHub 页面 /pull/ 后的数字）"),
  body: z.string().min(1).max(8_000).describe("评论正文（Markdown）"),
});

type ToolSuccess = {
  canonicalOutput: Record<string, unknown>;
  modelContent: Array<{ type: "text"; text: string }>;
};

type ToolFailure = ToolSuccess & {
  isError: true;
  errorCode: string;
};

function failure(error: PullRequestError): ToolFailure {
  const guidance = error.guidance ? `\n${error.guidance}` : "";
  return {
    isError: true,
    errorCode: error.code,
    canonicalOutput: {
      error: {
        code: error.code,
        message: error.message,
        ...(error.guidance ? { guidance: error.guidance } : {}),
      },
    },
    modelContent: [{ type: "text", text: `${error.message}${guidance}` }],
  };
}

function success(output: Record<string, unknown>, text: string): ToolSuccess {
  return {
    canonicalOutput: output,
    modelContent: [{ type: "text", text }],
  };
}

/** 参数不合法时的统一消息：逐项列出字段与原因，不把 zod 原样吐给模型。 */
function invalidArguments(error: z.ZodError): PullRequestError {
  const detail = error.issues
    .map((issue) => `${issue.path.join(".") || "参数"}: ${issue.message}`)
    .join("；");
  return new PullRequestError("invalid_arguments", `参数不合法：${detail}`);
}

function requireScope(context: ToolExecutionContext) {
  if (!context.scopeHandle)
    throw new PullRequestError(
      "invalid_arguments",
      "pr 系列工具必须绑定真实 Task 执行作用域，不能在缺少 Task 身份时调用。",
    );
  return context.scopeHandle;
}

export function createPrStatusTool(
  service: PullRequestService,
): ToolDefinition {
  return {
    name: "pr_status",
    description:
      "Inspect the pull request for the current branch: number, title, draft/merge state, reviews and CI check status. Read-only and bound to the current Task directory; requires the local GitHub CLI (gh).",
    scope: "code",
    access: "read",
    zodSchema: statusSchema,
    parameters: z.toJSONSchema(statusSchema),
    async execute(_args, context) {
      try {
        const view = await service.status(requireScope(context));
        const output = { ...view };
        return success(output, view.summary);
      } catch (error) {
        if (error instanceof PullRequestError) return failure(error);
        throw error;
      }
    },
  };
}

export function createPrCreateTool(
  service: PullRequestService,
): ToolDefinition {
  return {
    name: "pr_create",
    description:
      "Create a GitHub pull request from the current Task branch with title, body, optional base/head branches and draft flag. Fails with readable guidance when gh is missing or not logged in.",
    scope: "code",
    access: "write",
    zodSchema: createSchema,
    parameters: z.toJSONSchema(createSchema),
    async execute(args, context) {
      try {
        const parsed = createSchema.safeParse(args);
        if (!parsed.success) throw invalidArguments(parsed.error);
        const result = await service.create(requireScope(context), parsed.data);
        return success(
          { ...result },
          result.url
            ? `已创建 PR「${result.title}」：${result.url}`
            : `已创建 PR「${result.title}」，gh 未回传链接，请到 GitHub 页面确认。`,
        );
      } catch (error) {
        if (error instanceof PullRequestError) return failure(error);
        throw error;
      }
    },
  };
}

export function createPrCommentTool(
  service: PullRequestService,
): ToolDefinition {
  return {
    name: "pr_comment",
    description:
      "Write a comment on a GitHub pull request (review reply or change summary). Requires gh authenticated and the pull request to belong to the current repository.",
    scope: "code",
    access: "write",
    zodSchema: commentSchema,
    parameters: z.toJSONSchema(commentSchema),
    async execute(args, context) {
      try {
        const parsed = commentSchema.safeParse(args);
        if (!parsed.success) throw invalidArguments(parsed.error);
        const result = await service.comment(
          requireScope(context),
          parsed.data,
        );
        return success(
          { ...result },
          result.url
            ? `已在 PR #${result.number} 回写评论：${result.url}`
            : `已在 PR #${result.number} 回写评论。`,
        );
      } catch (error) {
        if (error instanceof PullRequestError) return failure(error);
        throw error;
      }
    },
  };
}

export function createPrReviewPlugin(): PluginDefinition {
  return {
    name: "pr-review",
    inject: ["settings"],
    apply(ctx) {
      const service = createPullRequestService({
        resolveLimits: async (scope) => {
          const instanceId = scope.describe().instanceId;
          const settings = await ctx
            .get("settings")
            .getInstanceSettings(
              { instanceId, accessClientId: null },
              instanceId,
            );
          return {
            timeoutMs: settings.executeTimeoutMs,
            maxOutputBytes: settings.processMaxOutputBytes,
          };
        },
      });
      const tools = ctx.get("tools");
      tools.register(createPrStatusTool(service));
      tools.register(createPrCreateTool(service));
      tools.register(createPrCommentTool(service));
    },
  };
}
