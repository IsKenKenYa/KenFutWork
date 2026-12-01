import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CodeGitService,
  CodeGitWorktreeMergeResult,
} from "../features/code-git/code-git-service.js";
import { createConsumerLocalAccessService } from "../features/local-access/test-consumer-service.js";
import { registerCodeGitRoutes } from "./code-git.js";

const actor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "code-git-worktree-client",
};
const mergeUrl = "/api/code/git/worktrees/task/merge";
const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function fixture(merge: CodeGitWorktreeMergeResult) {
  const app = Fastify();
  apps.push(app);
  await registerCodeGitRoutes(app, {
    localAccess: createConsumerLocalAccessService(async () => actor),
    codeGitService: {
      mergeTaskWorktree: async () => merge,
    } as unknown as CodeGitService,
  });
  return app;
}

const cases = [
  {
    name: "merged",
    merge: {
      status: "merged",
      strategy: "fast_forward",
      head: "abcdef",
    },
  },
  {
    name: "up_to_date",
    merge: { status: "up_to_date", strategy: null, head: "abcdef" },
  },
  {
    name: "conflict",
    merge: {
      status: "blocked",
      strategy: null,
      reason: "conflict",
      conflictFiles: ["a.txt"],
      head: "abcdef",
      message: "合回中止：1 个文件冲突，目标分支与工作树保持原样。",
    },
  },
  {
    name: "blocked",
    merge: {
      status: "blocked",
      strategy: null,
      reason: "merge_in_progress",
      conflictFiles: [],
      head: "abcdef",
      message: "目标仓库存在未完成的合并，先处理后再合回。",
    },
  },
] as const satisfies ReadonlyArray<{
  name: string;
  merge: CodeGitWorktreeMergeResult;
}>;

describe("Task 工作树合回路由", () => {
  it.each(cases)("$name 合回结果返回 200 且响应原文一致", async ({ merge }) => {
    const app = await fixture(merge);
    const response = await app.inject({
      method: "POST",
      url: mergeUrl,
      payload: {
        taskId: "task-1",
        path: "/tmp/task-1-worktree",
        targetBranch: "main",
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ merge });
  });
});
