import { spawn } from "node:child_process";
import path from "node:path";

import type { PluginHookContribution } from "./plugin-contributions.js";

/**
 * 插件会话钩子（zcode `SessionStart` 的等价面）。
 *
 * 与用户级 turn-start 钩子的区别：插件钩子**会回灌模型**——脚本 stdout 的
 * `hookSpecificOutput.additionalContext` 作为本 run 的提示段注入系统提示，
 * 用来保证「规则在每次会话都生效」而不依赖模型主动加载技能。
 *
 * 边界：仅主 run 执行；失败/超时只记录、不阻断；不另起沙箱，沿用服务端进程身份，
 * cwd 为 run 的项目工作目录。
 */

export interface PluginHookRunResult {
  pluginId: string;
  pluginName: string;
  event: PluginHookContribution["event"];
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  durationMs: number;
}

export interface PluginHookOutcome {
  contexts: string[];
  results: PluginHookRunResult[];
}

/** zcode 钩子用 `node` 启动；开发/服务端进程本身即 node，直接用 execPath 避免 PATH 依赖。 */
function resolveCommand(command: string): string {
  if (command !== "node") return command;
  const base = path.basename(process.execPath).toLowerCase();
  return base === "node" || base === "node.exe" ? process.execPath : command;
}

/** 上游插件根目录占位符（zcode 与 Claude Code 各一套写法，都指向已安装包根）。 */
function expandPluginRoot(value: string, pluginRoot: string): string {
  return (
    value
      // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留上游插值占位符
      .replaceAll("${ZCODE_PLUGIN_ROOT}", pluginRoot)
      // biome-ignore lint/suspicious/noTemplateCurlyInString: 意图保留上游插值占位符
      .replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot)
      .replaceAll("$CLAUDE_PLUGIN_ROOT", pluginRoot)
  );
}

function expandArgs(hook: PluginHookContribution): string[] {
  return hook.args.map((arg) => expandPluginRoot(arg, hook.pluginRoot));
}

function parseAdditionalContext(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const context = (
      parsed as { hookSpecificOutput?: { additionalContext?: unknown } }
    ).hookSpecificOutput?.additionalContext;
    return typeof context === "string" && context.trim()
      ? context.trim()
      : null;
  } catch {
    return null;
  }
}

async function runOne(input: {
  hook: PluginHookContribution;
  cwd: string;
  signal: AbortSignal | undefined;
  previewMaxChars: number;
  hookInput: Record<string, unknown>;
}): Promise<{ result: PluginHookRunResult; context: string | null }> {
  const { hook, cwd, signal, previewMaxChars, hookInput } = input;
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Claude Code 的钩子是整条 shell 命令；zcode 的是 command + args，不开 shell。
    const command = hook.shell
      ? expandPluginRoot(hook.command, hook.pluginRoot)
      : resolveCommand(hook.command);
    const args = hook.shell ? [] : expandArgs(hook);
    const child = spawn(command, args, {
      cwd,
      shell: hook.shell === true,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        CLAUDE_PLUGIN_ROOT: hook.pluginRoot,
        CLAUDE_PROJECT_DIR: cwd,
      },
    });
    const finish = (exitCode: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      const raw = stdout.trim() || stderr.trim() || error || "";
      resolve({
        context: exitCode === 0 ? parseAdditionalContext(stdout) : null,
        result: {
          pluginId: hook.pluginId,
          pluginName: hook.pluginName,
          event: hook.event,
          command: [hook.command, ...hook.args].join(" "),
          exitCode,
          timedOut,
          output: raw.replace(/\s+/gu, " ").slice(0, previewMaxChars),
          durationMs: Date.now() - started,
        },
      });
    };
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, hook.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (code) => finish(code));
    child.stdin.end(
      JSON.stringify({
        ...hookInput,
        hook_event_name: hookEventName(hook.event),
        cwd,
      }),
    );
  });
}

/** 归一化事件名 → 上游钩子 stdin 里的事件名（zcode 与 Claude Code 共用一套）。 */
function hookEventName(event: PluginHookContribution["event"]): string {
  switch (event) {
    case "turn-start":
      return "SessionStart";
    case "tool-pre":
      return "PreToolUse";
    case "tool-post":
      return "PostToolUse";
    case "turn-stop":
      return "Stop";
  }
}

export async function runPluginHooks(input: {
  hooks: readonly PluginHookContribution[];
  /** 只执行该事件类的钩子；缺省执行全部（现有调用方按需收窄）。 */
  event?: PluginHookContribution["event"] | undefined;
  /** 传给钩子 stdin 的事件载荷（如工具名/参数）；归一化字段会覆盖同名键。 */
  hookInput?: Record<string, unknown> | undefined;
  cwd: string;
  signal?: AbortSignal | undefined;
  previewMaxChars?: number | undefined;
}): Promise<PluginHookOutcome> {
  const contexts: string[] = [];
  const results: PluginHookRunResult[] = [];
  for (const hook of input.hooks) {
    if (input.event && hook.event !== input.event) continue;
    if (input.signal?.aborted) break;
    const { result, context } = await runOne({
      hook,
      cwd: input.cwd,
      signal: input.signal,
      previewMaxChars: input.previewMaxChars ?? 2_000,
      hookInput: input.hookInput ?? { source: "startup" },
    });
    results.push(result);
    if (context) contexts.push(context);
  }
  return { contexts, results };
}
