import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";

import type { PluginHookContribution } from "./plugin-contributions.js";

/**
 * 插件会话钩子（zcode `SessionStart` 的等价面）。
 *
 * 与用户级 turn-start 钩子的区别：插件钩子**会回灌模型**——脚本 stdout 的
 * `hookSpecificOutput.additionalContext` 作为本 run 的提示段注入系统提示，
 * 用来保证「规则在每次会话都生效」而不依赖模型主动加载技能。
 *
 * 工具钩子（Claude Code `PreToolUse` / `PostToolUse` / `Stop`）另外两条输出：
 * - 结构化决策（`{ decision: "block" | "deny", reason }`、顶层 `permissionDecision`
 *   或 `hookSpecificOutput.permissionDecision`）与退出码 2 表示拒绝；
 * - 其余输出只作旁路记录，不影响工具执行。
 *
 * 边界：仅主 run 执行；失败/超时只记录、不阻断（`PreToolUse` 的显式拒绝除外）；
 * 不另起沙箱，沿用服务端进程身份，cwd 为 run 的项目工作目录。
 */

/** 钩子进程被杀后的收尾等待上限：后代可能还握着 stdout/stderr，不能无限等 close。 */
const KILL_SETTLE_GRACE_MS = 300;
/** 钩子单次执行超时上限（毫秒）：避免恶意或错误配置无限占住主运行。 */
const MAX_HOOK_TIMEOUT_MS = 60_000;
const IS_WINDOWS = process.platform === "win32";

/** 钩子子进程可继承的最小环境变量白名单：禁止透传供应商 API key 与数据库凭据。 */
const HOOK_ENV_ALLOWLIST = [
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "COMSPEC",
] as const;

function buildHookEnv(pluginRoot: string, cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const key of HOOK_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.CLAUDE_PLUGIN_ROOT = pluginRoot;
  env.CLAUDE_PROJECT_DIR = cwd;
  return env;
}

export interface PluginHookRunResult {
  pluginId: string;
  pluginName: string;
  event: PluginHookContribution["event"];
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  durationMs: number;
  /** 钩子给出的决策：`block`/`deny` 视为拒绝；缺省按放行处理。 */
  decision: "allow" | "deny";
  /** 拒绝原因（决策为 deny 时尽量给出可读文本）。 */
  reason: string | null;
}

export interface PluginHookOutcome {
  contexts: string[];
  results: PluginHookRunResult[];
  /** 首个拒绝原因；null 表示全部放行。 */
  blocked: { reason: string } | null;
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseJsonOutput(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return asRecord(JSON.parse(trimmed)) ?? null;
  } catch {
    return null;
  }
}

function parseAdditionalContext(output: Record<string, unknown> | null) {
  const context = asRecord(output?.hookSpecificOutput)?.additionalContext;
  return typeof context === "string" && context.trim() ? context.trim() : null;
}

/**
 * 读取钩子决策。上游生态的三种写法本适配层都认：
 * - 顶层 `{ decision: "block" | "deny", reason }`（本仓与部分插件服务用）；
 * - 顶层 `permissionDecision: "deny"`（Claude Code 官方精简写法）；
 * - `hookSpecificOutput.permissionDecision: "deny" | "block"`（Claude Code 完整写法）。
 * 退出码 2 是 Claude Code 约定的「阻塞错误」：即使没有 JSON 也按拒绝处理。
 */
function parseDecision(input: {
  output: Record<string, unknown> | null;
  exitCode: number | null;
}): { decision: "allow" | "deny"; reason: string | null } {
  const { output, exitCode } = input;
  const specific = asRecord(output?.hookSpecificOutput);
  const rawDecision =
    asString(output?.decision) ||
    asString(output?.permissionDecision) ||
    asString(specific?.permissionDecision);
  const denied = ["block", "deny", "denied"].includes(
    rawDecision.trim().toLowerCase(),
  );
  if (denied) {
    return {
      decision: "deny",
      reason:
        asString(output?.reason).trim() ||
        asString(specific?.permissionDecisionReason).trim() ||
        asString(output?.permissionDecisionReason).trim() ||
        asString(specific?.blockReason).trim() ||
        "插件钩子拒绝该工具调用。",
    };
  }
  if (exitCode === 2) {
    return {
      decision: "deny",
      reason:
        asString(output?.reason).trim() ||
        asString(specific?.permissionDecisionReason).trim() ||
        null,
    };
  }
  return { decision: "allow", reason: null };
}

/**
 * 工具钩子的 matcher 匹配（Claude Code 口径：正则，`Edit|Write` 这种写法也支持）。
 * 空 matcher 或 `*` 表示匹配所有工具；工具名缺失时不做通配放行。
 */
function matchesToolMatcher(matcher: string, toolName: string): boolean {
  const pattern = matcher.trim();
  if (!pattern || pattern === "*") return true;
  if (!toolName) return false;
  try {
    return new RegExp(`^(?:${pattern})$`).test(toolName);
  } catch {
    // 不是合法正则时按 `|` 分隔的工具名精确匹配。
    return pattern.split("|").some((name) => name.trim() === toolName);
  }
}

/**
 * 整组结束子进程：POSIX 用进程组（`detached: true` 让子进程成为组长），
 * Windows 用 `taskkill /T /F` 连根拔掉。只杀直接子进程会留下持有 stdout/stderr
 * 的后代，`close` 永远不来，调用方一直等不到结果——工具钩子超时必须整组回收。
 */
function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (IS_WINDOWS) {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    }).on("error", () => {
      // taskkill 不可用时退回直接结束子进程。
      try {
        child.kill("SIGKILL");
      } catch {
        // 进程已退出。
      }
    });
    return;
  }
  try {
    // 负号表示进程组：组长与全部后代一起收到信号。
    process.kill(-pid, "SIGKILL");
  } catch {
    // 进程组已不存在或未被授权：退回单进程结束。
    try {
      child.kill("SIGKILL");
    } catch {
      // 进程已退出。
    }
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
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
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
      // POSIX：独立进程组，超时与取消能整组结束（含后代）。
      detached: !IS_WINDOWS,
      env: buildHookEnv(hook.pluginRoot, cwd),
    });
    const finish = (exitCode: number | null, error?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (settleTimer) clearTimeout(settleTimer);
      signal?.removeEventListener("abort", abort);
      const raw = stdout.trim() || stderr.trim() || error || "";
      const output = parseJsonOutput(stdout);
      const decision = parseDecision({ output, exitCode });
      resolve({
        context:
          decision.decision === "allow" ? parseAdditionalContext(output) : null,
        result: {
          pluginId: hook.pluginId,
          pluginName: hook.pluginName,
          event: hook.event,
          command: [hook.command, ...hook.args].join(" "),
          exitCode,
          timedOut,
          output: raw.replace(/\s+/gu, " ").slice(0, previewMaxChars),
          durationMs: Date.now() - started,
          decision: decision.decision,
          reason: decision.reason,
        },
      });
    };
    /** 结束整组并给 close 一个短窗口：后代握着管道时也要能返回。 */
    const terminate = (reason: "timeout" | "abort") => {
      timedOut = reason === "timeout";
      killProcessGroup(child);
      // 主动释放管道，避免等待不再可读的流。
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (settleTimer) return;
      settleTimer = setTimeout(
        () => finish(null, "钩子进程被强制结束。"),
        KILL_SETTLE_GRACE_MS,
      );
      settleTimer.unref();
    };
    const abort = () => terminate("abort");
    signal?.addEventListener("abort", abort, { once: true });
    const effectiveTimeoutMs = Math.min(
      Math.max(100, hook.timeoutMs),
      MAX_HOOK_TIMEOUT_MS,
    );
    timer = setTimeout(() => terminate("timeout"), effectiveTimeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(null, error.message));
    child.on("close", (code) => finish(code));
    // stdin 已关闭：钩子读取结束即继续；EPIPE 只在子进程提前退出时出现。
    child.stdin?.on("error", () => {});
    child.stdin?.end(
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
  let blocked: { reason: string } | null = null;
  const toolName =
    typeof input.hookInput?.tool_name === "string"
      ? input.hookInput.tool_name
      : "";
  for (const hook of input.hooks) {
    if (input.event && hook.event !== input.event) continue;
    // 工具钩子按 matcher 匹配当前工具名：`Bash` 钩子不能被 `Read` 触发。
    if (
      (hook.event === "tool-pre" || hook.event === "tool-post") &&
      !matchesToolMatcher(hook.matcher, toolName)
    )
      continue;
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
    if (result.decision === "deny") {
      // 明确拒绝立即生效：不再执行后续钩子，也不能让后续异常盖过本结论。
      blocked = { reason: result.reason ?? "插件钩子拒绝该工具调用。" };
      break;
    }
  }
  return { contexts, results, blocked };
}
