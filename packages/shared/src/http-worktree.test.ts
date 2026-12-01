import { describe, expect, it } from "vitest";
import { codeGitWorktreeMergeResponseSchema } from "./http.js";

describe("Task 工作树合回响应契约", () => {
  it.each([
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
        message: "合回中止：1 个文件冲突。",
      },
    },
    {
      name: "blocked",
      merge: {
        status: "blocked",
        strategy: null,
        reason: "dirty_target",
        conflictFiles: [],
        head: "abcdef",
        message: "目标分支有未提交改动。",
      },
    },
  ] as const)("$name 响应通过 schema 校验", ({ merge }) => {
    expect(codeGitWorktreeMergeResponseSchema.parse({ merge })).toEqual({
      merge,
    });
  });

  it("成功合回不要求 blocked 专用字段", () => {
    expect(
      codeGitWorktreeMergeResponseSchema.safeParse({
        merge: { status: "merged", strategy: "three_way", head: "abcdef" },
      }).success,
    ).toBe(true);
    expect(
      codeGitWorktreeMergeResponseSchema.safeParse({
        merge: { status: "up_to_date", strategy: null, head: "abcdef" },
      }).success,
    ).toBe(true);
  });
});
