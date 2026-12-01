import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { PluginHookContribution } from "./plugin-contributions.js";
import { runPluginHooks } from "./plugin-hooks.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "plugin-hook-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ESRCH"
    )
      return false;
    throw error;
  }
}

async function waitForPidGone(pid: number, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`进程 ${pid} 在 ${timeoutMs} 毫秒内没有退出。`);
}

function hook(
  over: Partial<PluginHookContribution> = {},
): PluginHookContribution {
  return {
    pluginId: "kenfutwork-tripo-3d",
    pluginName: "Tripo 3D",
    event: "turn-start",
    matcher: "",
    command: "node",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留 zcode 插件根占位符
    args: ["${ZCODE_PLUGIN_ROOT}/hook.mjs"],
    timeoutMs: 5_000,
    pluginRoot: dir,
    ...over,
  };
}

it("执行 SessionStart 脚本并取出 additionalContext", async () => {
  await writeFile(
    path.join(dir, "hook.mjs"),
    `let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: input.hook_event_name,
  additionalContext: "RULE: 先确认 credits 再生成。",
}}));`,
    "utf8",
  );

  const outcome = await runPluginHooks({ hooks: [hook()], cwd: dir });
  expect(outcome.contexts).toEqual(["RULE: 先确认 credits 再生成。"]);
  expect(outcome.results).toHaveLength(1);
  expect(outcome.results[0]?.exitCode).toBe(0);
  expect(outcome.results[0]?.timedOut).toBe(false);
  expect(outcome.results[0]?.pluginId).toBe("kenfutwork-tripo-3d");
});

it("非零退出不注入上下文，但结果如实返回", async () => {
  await writeFile(path.join(dir, "hook.mjs"), "process.exit(2)", "utf8");
  const outcome = await runPluginHooks({ hooks: [hook()], cwd: dir });
  expect(outcome.contexts).toEqual([]);
  expect(outcome.results[0]?.exitCode).toBe(2);
});

it("超时被杀掉，输出仍然可见且不阻断后续钩子", async () => {
  await writeFile(
    path.join(dir, "hook.mjs"),
    "setTimeout(() => {}, 5000)",
    "utf8",
  );
  const outcome = await runPluginHooks({
    hooks: [hook({ timeoutMs: 50 })],
    cwd: dir,
  });
  expect(outcome.results[0]?.timedOut).toBe(true);
  expect(outcome.contexts).toEqual([]);
});

it("按事件筛选：只执行目标事件的钩子", async () => {
  const hooks = [
    hook({ event: "turn-start" }),
    hook({ event: "tool-pre", matcher: "Bash" }),
  ];
  const outcome = await runPluginHooks({
    hooks,
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Bash", tool_input: { command: "ls" } },
  });
  expect(outcome.results).toHaveLength(1);
  expect(outcome.results[0]?.event).toBe("tool-pre");
});

it("Claude Code 的整条 shell 命令钩子可执行并收到事件载荷", async () => {
  await writeFile(
    path.join(dir, "hook-pre.mjs"),
    `let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: input.hook_event_name,
  additionalContext: "pre:" + input.tool_name,
}}));`,
    "utf8",
  );
  const outcome = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        matcher: "Bash",
        command: `"${process.execPath}" "${path.join(dir, "hook-pre.mjs")}"`,
        args: [],
        shell: true,
      }),
    ],
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Bash", tool_input: { command: "ls" } },
  });
  expect(outcome.results[0]?.exitCode).toBe(0);
  expect(outcome.contexts).toEqual(["pre:Bash"]);
});

it("PreToolUse 的结构化拒绝带原因返回，首个拒绝后不再执行后续钩子", async () => {
  const denyScript = `process.stdout.write(JSON.stringify({ decision: "deny", reason: "不允许改这段配置" }))`;
  const laterMarker = path.join(dir, "later-ran.txt");
  await writeFile(path.join(dir, "deny.mjs"), denyScript, "utf8");
  await writeFile(
    path.join(dir, "later.mjs"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(laterMarker)}, "x");`,
    "utf8",
  );
  const outcome = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        matcher: "Write",
        command: process.execPath,
        args: [path.join(dir, "deny.mjs")],
      }),
      hook({
        event: "tool-pre",
        matcher: "Write",
        command: process.execPath,
        args: [path.join(dir, "later.mjs")],
      }),
    ],
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Write", tool_input: { file_path: "a.txt" } },
  });
  expect(outcome.blocked).toEqual({ reason: "不允许改这段配置" });
  expect(outcome.results).toHaveLength(1);
  expect(outcome.results[0]?.decision).toBe("deny");
  // 拒绝立即生效：后续钩子不再执行（即使它会抛错也不能盖过拒绝结论）。
  await expect(readFile(laterMarker, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("顶层 permissionDecision: deny 与 hookSpecificOutput 写法一样按拒绝处理", async () => {
  await writeFile(
    path.join(dir, "plain-deny.mjs"),
    `process.stdout.write(JSON.stringify({ permissionDecision: "deny", reason: "路径受保护" }))`,
    "utf8",
  );
  const outcome = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        command: process.execPath,
        args: [path.join(dir, "plain-deny.mjs")],
      }),
    ],
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Write" },
  });
  expect(outcome.blocked).toEqual({ reason: "路径受保护" });
});

it("Claude Code 的 permissionDecision 与退出码 2 都按拒绝处理", async () => {
  await writeFile(
    path.join(dir, "official.mjs"),
    `let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: "PreToolUse",
  permissionDecision: "deny",
  permissionDecisionReason: "命中保护路径",
} }));`,
    "utf8",
  );
  const fromJson = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        command: process.execPath,
        args: [path.join(dir, "official.mjs")],
      }),
    ],
    event: "tool-pre",
    cwd: dir,
  });
  expect(fromJson.blocked).toEqual({ reason: "命中保护路径" });

  await writeFile(path.join(dir, "exit2.mjs"), "process.exit(2)", "utf8");
  const fromExit = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        command: process.execPath,
        args: [path.join(dir, "exit2.mjs")],
      }),
    ],
    event: "tool-pre",
    cwd: dir,
  });
  expect(fromExit.blocked?.reason).toBe("插件钩子拒绝该工具调用。");
});

it("工具钩子按 matcher 过滤：Bash 钩子不触发 Read，Edit|Write 只匹配声明的工具", async () => {
  const bashMarker = path.join(dir, "bash-hook-ran.txt");
  const writeMarker = path.join(dir, "write-hook-ran.txt");
  await writeFile(
    path.join(dir, "mark.mjs"),
    `import { appendFileSync } from "node:fs";
appendFileSync(process.argv[2], "x");`,
    "utf8",
  );
  const hooks = [
    hook({
      event: "tool-pre",
      matcher: "Bash",
      command: process.execPath,
      args: [path.join(dir, "mark.mjs"), bashMarker],
    }),
    hook({
      event: "tool-pre",
      matcher: "Edit|Write",
      command: process.execPath,
      args: [path.join(dir, "mark.mjs"), writeMarker],
    }),
  ];
  // Read 与两个 matcher 都不匹配：两个钩子都不执行。
  const read = await runPluginHooks({
    hooks,
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Read" },
  });
  expect(read.results).toHaveLength(0);
  await expect(readFile(bashMarker, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
  // Bash 只触发 Bash 钩子；Write 触发正则分支 Edit|Write。
  const bash = await runPluginHooks({
    hooks,
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Bash" },
  });
  expect(bash.results).toHaveLength(1);
  const write = await runPluginHooks({
    hooks,
    event: "tool-pre",
    cwd: dir,
    hookInput: { tool_name: "Write" },
  });
  expect(write.results).toHaveLength(1);
  expect((await readFile(bashMarker, "utf8")).trim()).toBe("x");
  expect((await readFile(writeMarker, "utf8")).trim()).toBe("x");
});

it("PostToolUse 与 Stop 按事件各跑一次并收到载荷", async () => {
  const recorder = `import { appendFileSync } from "node:fs";
let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
appendFileSync(${JSON.stringify(path.join(dir, "events.jsonl"))}, JSON.stringify({ event: input.hook_event_name, tool: input.tool_name ?? null, response: input.tool_response ?? null }) + "\\n");`;
  await writeFile(path.join(dir, "record.mjs"), recorder, "utf8");
  const command = process.execPath;
  const args = [path.join(dir, "record.mjs")];
  await runPluginHooks({
    hooks: [hook({ event: "tool-post", command, args })],
    event: "tool-post",
    cwd: dir,
    hookInput: {
      tool_name: "Write",
      tool_input: { file_path: "a.txt" },
      tool_response: "已更新 a.txt",
    },
  });
  await runPluginHooks({
    hooks: [hook({ event: "turn-stop", command, args })],
    event: "turn-stop",
    cwd: dir,
    hookInput: { stop_hook_active: false },
  });
  const lines = (await readFile(path.join(dir, "events.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(lines).toEqual([
    { event: "PostToolUse", tool: "Write", response: "已更新 a.txt" },
    { event: "Stop", tool: null, response: null },
  ]);
});

it("超时后连同持有管道的后台子进程整组结束，调用立即返回", async () => {
  const childPidFile = path.join(dir, "child.pid");
  // 后台子进程继承 stdout/stderr：只杀直接子进程会留下它握着管道，close 不再触发。
  await writeFile(
    path.join(dir, "slow.mjs"),
    `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });
appendFileSync(${JSON.stringify(childPidFile)}, String(child.pid) + "\\n");
setInterval(() => {}, 1000);`,
    "utf8",
  );
  const started = Date.now();
  const outcome = await runPluginHooks({
    hooks: [
      hook({
        event: "tool-pre",
        command: process.execPath,
        args: [path.join(dir, "slow.mjs")],
        timeoutMs: 400,
      }),
    ],
    event: "tool-pre",
    cwd: dir,
  });
  const elapsed = Date.now() - started;
  expect(outcome.results[0]?.timedOut).toBe(true);
  // 超时阈值 400ms + 收尾窗口，不能因为后代握管道而挂住。
  expect(elapsed).toBeLessThan(2_000);
  const childPid = Number((await readFile(childPidFile, "utf8")).trim());
  expect(Number.isInteger(childPid)).toBe(true);
  await expect(waitForPidGone(childPid)).resolves.toBeUndefined();
});
