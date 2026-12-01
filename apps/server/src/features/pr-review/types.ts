import type { ExecutionScopeHandle } from "../execution/scope-service.js";

/**
 * PR / CI 闭环插件的内部接口（能力缝 Definition）。
 *
 * Provider 是 `service.ts` 的本机 `gh` CLI 适配，Consumer 是 `plugin.ts` 注册的
 * `pr_status` / `pr_create` / `pr_comment` 三个工具。所有操作绑定 Task 主目录
 * （经 `ExecutionScopeHandle.resolvePath` 核对），不接受模型自带的工作目录。
 */

/** CI 检查的归一档位：客户端只看四档，原始状态保留在 `state`。 */
export type PullRequestCheckBucket = "pass" | "fail" | "pending" | "skipped";

export interface PullRequestCheck {
  name: string;
  /** CI 供应商原始状态（SUCCESS / FAILURE / PENDING / …）。 */
  state: string;
  bucket: PullRequestCheckBucket;
  link?: string | undefined;
}

export interface PullRequestReview {
  author: string;
  /** APPROVED / CHANGES_REQUESTED / COMMENTED / DISMISSED / PENDING。 */
  state: string;
  submittedAt?: string | undefined;
  body?: string | undefined;
}

/** 当前分支对应 PR 的只读视图。 */
export interface PullRequestView {
  /** 当前分支是否已存在 PR；false 时 `guidance` 说明下一步。 */
  found: boolean;
  number?: number | undefined;
  title?: string | undefined;
  url?: string | undefined;
  state?: string | undefined;
  isDraft?: boolean | undefined;
  baseRefName?: string | undefined;
  headRefName?: string | undefined;
  mergeable?: string | undefined;
  reviewDecision?: string | undefined;
  reviews: PullRequestReview[];
  checks: PullRequestCheck[];
  /** 面向模型的单段摘要（中文）。 */
  summary: string;
}

export interface PullRequestCreateInput {
  title: string;
  body: string;
  /** 基准分支；缺省沿用仓库默认分支。 */
  base?: string | undefined;
  /** 源分支；缺省沿用当前分支。 */
  head?: string | undefined;
  draft?: boolean | undefined;
}

export interface PullRequestCreateResult {
  title: string;
  /** `gh` 输出的 PR 链接；旧版本只输出摘要时缺省。 */
  url?: string | undefined;
  /** 解析出的 PR 编号；`gh` 输出不含编号时缺省。 */
  number?: number | undefined;
}

export interface PullRequestCommentInput {
  number: number;
  body: string;
}

export interface PullRequestCommentResult {
  number: number;
  /** `gh` 回写的评论链接；旧版本只输出摘要时缺省。 */
  url?: string | undefined;
}

/** PR / CI 闭环服务：只读状态、创建 PR、回写评论。 */
export interface PullRequestService {
  status(scope: ExecutionScopeHandle): Promise<PullRequestView>;
  create(
    scope: ExecutionScopeHandle,
    input: PullRequestCreateInput,
  ): Promise<PullRequestCreateResult>;
  comment(
    scope: ExecutionScopeHandle,
    input: PullRequestCommentInput,
  ): Promise<PullRequestCommentResult>;
}

/** 失败分类：工具层据此给出中文安装/登录指引，而不是抛出未归类错误。 */
export type PullRequestErrorCode =
  | "gh_missing"
  | "gh_unauthenticated"
  | "gh_failed"
  | "invalid_arguments"
  | "no_pull_request"
  | "repo_outside_scope";

export class PullRequestError extends Error {
  constructor(
    readonly code: PullRequestErrorCode,
    message: string,
    /** 用户可执行的下一步；缺省表示没有额外指引。 */
    readonly guidance?: string,
  ) {
    super(message);
    this.name = "PullRequestError";
  }
}
