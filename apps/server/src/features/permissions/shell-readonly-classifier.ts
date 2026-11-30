/**
 * 严格只读 Shell 命令语义分类器（宁严勿漏）。
 *
 * 用途：在 Code `build` / `edit` 审批模式下，识别严格无副作用的只读查看/搜索命令
 * （例如 `ls ... 2>/dev/null`、`git status`、`rg`），避免纯观察操作反复弹出人审。
 * 任何未知命令、写文件重定向、命令替换、进程替换、多行注入或写标志一律返回 `false`。
 */

type OperatorToken = "|" | "||" | "&&" | ";";

type LexToken =
  | { kind: "word"; value: string; quoted: boolean }
  | { kind: "op"; value: OperatorToken };

/** 分词后的词元（不含操作符），供逐段语义判定使用。 */
type WordToken = Extract<LexToken, { kind: "word" }>;

const SIMPLE_READONLY_COMMANDS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "stat",
  "realpath",
  "dirname",
  "basename",
  "which",
  "echo",
  "uname",
  "true",
  "false",
  "id",
  "whoami",
  "grep",
  "egrep",
  "fgrep",
  "diff",
  "cmp",
  "cut",
  "tr",
  "nl",
]);

/** 未加引号的通配符：会被外层 Shell 展开成任意文件列表，交给 find 的参数就不再可控。 */
const FIND_UNQUOTED_WILDCARD = /[*?[]/u;

const FIND_FORBIDDEN_FLAGS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

const GIT_READONLY_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "describe",
  "shortlog",
  "ls-tree",
  "cat-file",
  "merge-base",
  "rev-list",
]);

const GIT_PRE_TWO_ARG_OPTIONS = new Set([
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
]);

const GIT_PRE_ONE_ARG_OPTIONS = new Set([
  "--no-pager",
  "-P",
  "--bare",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
]);

const GIT_PRE_PREFIX_OPTIONS = ["--git-dir=", "--work-tree=", "--namespace="];

const GIT_BRANCH_QUERY_VALUE_FLAGS = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
  "--color",
  "--abbrev",
  "--column",
]);

const GIT_BRANCH_QUERY_NO_VALUE_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
  "-i",
  "--ignore-case",
  "--omit-empty",
  "--no-color",
  "--no-abbrev",
  "--no-column",
  "-l",
  "--list",
]);

const GIT_TAG_QUERY_VALUE_FLAGS = new Set([
  "-n",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
  "--color",
  "--column",
]);

const GIT_TAG_QUERY_NO_VALUE_FLAGS = new Set([
  "-l",
  "--list",
  "-i",
  "--ignore-case",
  "--omit-empty",
  "--no-color",
  "--no-column",
]);

function isHorizontalWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isBoundaryChar(ch: string | undefined): boolean {
  return (
    ch === undefined ||
    isHorizontalWhitespace(ch) ||
    ch === "|" ||
    ch === "&" ||
    ch === ";"
  );
}

/** 读取重定向后的单个目标词（用于严格校验 `/dev/null`）。 */
function readRedirectTargetWord(
  input: string,
  startIndex: number,
): { value: string; nextIndex: number } | null {
  let index = startIndex;
  while (index < input.length) {
    const ch = input[index];
    if (ch === undefined || !isHorizontalWhitespace(ch)) break;
    index += 1;
  }
  if (index >= input.length) return null;
  let value = "";
  let hasContent = false;
  let mode: "normal" | "single" | "double" = "normal";

  while (index < input.length) {
    const ch = input[index];
    if (ch === undefined) break;
    if (mode === "single") {
      if (ch === "'") {
        mode = "normal";
        index += 1;
        continue;
      }
      value += ch;
      index += 1;
      continue;
    }
    if (mode === "double") {
      if (ch === '"') {
        mode = "normal";
        index += 1;
        continue;
      }
      if (ch === "`") return null;
      if (
        ch === "$" &&
        (input[index + 1] === "(" || input[index + 1] === "{")
      ) {
        return null;
      }
      if (ch === "\\") {
        const next = input[index + 1];
        if (next === undefined) return null;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          value += next;
          index += 2;
          continue;
        }
      }
      value += ch;
      index += 1;
      continue;
    }
    if (
      isBoundaryChar(ch) ||
      ch === "<" ||
      ch === ">" ||
      ch === "(" ||
      ch === ")"
    ) {
      break;
    }
    if (ch === "'") {
      hasContent = true;
      mode = "single";
      index += 1;
      continue;
    }
    if (ch === '"') {
      hasContent = true;
      mode = "double";
      index += 1;
      continue;
    }
    if (ch === "\\") {
      const next = input[index + 1];
      if (next === undefined) return null;
      hasContent = true;
      value += next;
      index += 2;
      continue;
    }
    if (
      ch === "`" ||
      (ch === "$" && (input[index + 1] === "(" || input[index + 1] === "{"))
    ) {
      return null;
    }
    hasContent = true;
    value += ch;
    index += 1;
  }

  if (mode !== "normal" || !hasContent) return null;
  return { value, nextIndex: index };
}

/**
 * 对单行 Shell 命令做引号感知分词，任何不安全语法结构立即返回 `null`。
 *
 * `platform` 只影响单引号内的判定：Windows 的 cmd.exe 不把单引号当引号，
 * 其中的 `&`、`|`、`<`、`>` 仍然是命令控制符。
 */
function tokenizeShellCommand(
  command: string,
  platform: string,
): LexToken[] | null {
  if (/[\r\n\0]/u.test(command)) return null;
  const tokens: LexToken[] = [];
  let index = 0;
  let current = "";
  let hasWord = false;
  let wordQuoted = false;
  let mode: "normal" | "single" | "double" = "normal";

  const flushWord = () => {
    if (!hasWord) return;
    tokens.push({ kind: "word", value: current, quoted: wordQuoted });
    current = "";
    hasWord = false;
    wordQuoted = false;
  };

  while (index < command.length) {
    const ch = command[index];
    if (ch === undefined) break;
    if (mode === "single") {
      if (ch === "'") {
        mode = "normal";
        index += 1;
        continue;
      }
      if (
        platform === "win32" &&
        (ch === "&" || ch === "|" || ch === "<" || ch === ">")
      ) {
        return null;
      }
      current += ch;
      index += 1;
      continue;
    }
    if (mode === "double") {
      if (ch === '"') {
        mode = "normal";
        index += 1;
        continue;
      }
      if (ch === "`") return null;
      if (
        ch === "$" &&
        (command[index + 1] === "(" || command[index + 1] === "{")
      ) {
        return null;
      }
      if (ch === "\\") {
        const next = command[index + 1];
        if (next === undefined) return null;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          index += 2;
          continue;
        }
      }
      current += ch;
      index += 1;
      continue;
    }

    if (isHorizontalWhitespace(ch)) {
      flushWord();
      index += 1;
      continue;
    }
    if (ch === "#" && !hasWord) {
      return null;
    }
    if (ch === "'") {
      hasWord = true;
      wordQuoted = true;
      mode = "single";
      index += 1;
      continue;
    }
    if (ch === '"') {
      hasWord = true;
      wordQuoted = true;
      mode = "double";
      index += 1;
      continue;
    }
    if (ch === "\\") {
      const next = command[index + 1];
      if (next === undefined) return null;
      hasWord = true;
      wordQuoted = true;
      current += next;
      index += 2;
      continue;
    }
    if (ch === "`") return null;
    if (
      ch === "$" &&
      (command[index + 1] === "(" || command[index + 1] === "{")
    ) {
      return null;
    }
    if ((ch === "<" || ch === ">") && command[index + 1] === "(") {
      return null;
    }
    if (ch === "(" || ch === ")") {
      return null;
    }
    if (ch === "<") {
      return null;
    }
    if (ch === ">") {
      // 仅允许未加引号的 `2>/dev/null`（支持 `2> /dev/null`）与 `2>&1`。
      if (
        hasWord &&
        !wordQuoted &&
        current === "2" &&
        command[index + 1] !== ">" &&
        command[index + 1] !== "|"
      ) {
        current = "";
        hasWord = false;
        wordQuoted = false;
        if (
          command[index + 1] === "&" &&
          command[index + 2] === "1" &&
          isBoundaryChar(command[index + 3])
        ) {
          index += 3;
          continue;
        }
        const target = readRedirectTargetWord(command, index + 1);
        if (target && target.value === "/dev/null") {
          index = target.nextIndex;
          continue;
        }
      }
      return null;
    }
    if (ch === "&") {
      if (command[index + 1] === "&") {
        flushWord();
        tokens.push({ kind: "op", value: "&&" });
        index += 2;
        continue;
      }
      // 拒绝后台符 `&` 与 `&>` 重定向。
      return null;
    }
    if (ch === "|") {
      if (command[index + 1] === "&") return null;
      flushWord();
      if (command[index + 1] === "|") {
        tokens.push({ kind: "op", value: "||" });
        index += 2;
      } else {
        tokens.push({ kind: "op", value: "|" });
        index += 1;
      }
      continue;
    }
    if (ch === ";") {
      flushWord();
      tokens.push({ kind: "op", value: ";" });
      index += 1;
      continue;
    }

    hasWord = true;
    current += ch;
    index += 1;
  }

  if (mode !== "normal") return null;
  flushWord();
  return tokens;
}

function splitSegments(tokens: readonly LexToken[]): WordToken[][] | null {
  const segments: WordToken[][] = [];
  let current: WordToken[] = [];
  for (const token of tokens) {
    if (token.kind === "op") {
      if (current.length === 0) return null;
      segments.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length === 0) return null;
  segments.push(current);
  return segments;
}

function hasShortFlagChar(arg: string, char: string): boolean {
  return arg.startsWith("-") && !arg.startsWith("--") && arg.includes(char);
}

function isSafeFindCommand(
  args: readonly string[],
  tokens: readonly WordToken[],
): boolean {
  for (const token of tokens) {
    if (!token.quoted && FIND_UNQUOTED_WILDCARD.test(token.value)) return false;
  }
  for (const arg of args) {
    if (FIND_FORBIDDEN_FLAGS.has(arg)) return false;
  }
  return true;
}

/** `file -C/--compile` 会写出 .mgc 魔法文件，属写盘副作用；短标志组合同样拒绝。 */
function isSafeFileCommand(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg.startsWith("--compile") || hasShortFlagChar(arg, "C")) return false;
  }
  return true;
}

function isSafeSortCommand(args: readonly string[]): boolean {
  let stopFlags = false;
  for (const arg of args) {
    if (stopFlags) continue;
    if (arg === "--") {
      stopFlags = true;
      continue;
    }
    // GNU 长选项接受无歧义缩写，`--o`、`--out`、`--outp` 都等价于 `--output`。
    if (
      arg === "-o" ||
      arg.startsWith("--o") ||
      arg === "--compress-program" ||
      arg.startsWith("--compress-program=") ||
      hasShortFlagChar(arg, "o")
    ) {
      return false;
    }
  }
  return true;
}

function isSafeUniqCommand(args: readonly string[]): boolean {
  let positionalCount = 0;
  let stopFlags = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!stopFlags && arg === "--") {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && arg.startsWith("-") && arg !== "-") {
      if (arg === "-f" || arg === "-s" || arg === "-w") {
        index += 1;
      }
      continue;
    }
    positionalCount += 1;
    if (positionalCount > 1) return false;
  }
  return true;
}

/** 仅允许明确只读的 `sed -n` 打印/定位脚本，禁止写文件(`w`/`W`)与执行(`e`)。 */
function isSafeReadOnlySedScript(script: string): boolean {
  const trimmed = script.trim();
  if (!trimmed) return false;
  const addressPart = String.raw`(?:\d+|\$|\.|\/(?:\\.|[^/\\])*\/)`;
  const rangePart = String.raw`(?:${addressPart}(?:\s*,\s*(?:${addressPart}|\+\d+))?)`;
  const statementPart = String.raw`(?:${rangePart}?\s*[p=q])`;
  const fullPattern = new RegExp(
    `^${statementPart}(?:\\s*;\\s*${statementPart})*\\s*;?$`,
    "u",
  );
  return fullPattern.test(trimmed);
}

function isSafeSedCommand(args: readonly string[]): boolean {
  let hasQuiet = false;
  let expectScriptValue = false;
  const scripts: string[] = [];
  let positionalAfterScript = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    if (expectScriptValue) {
      scripts.push(arg);
      expectScriptValue = false;
      continue;
    }
    if (arg === "--") {
      // `--` 之后如果没有 `-e`，第一个参数是脚本，后面是文件；均需严格检查
      for (let rest = index + 1; rest < args.length; rest += 1) {
        const restArg = args[rest];
        if (
          restArg !== undefined &&
          scripts.length === 0 &&
          !positionalAfterScript
        ) {
          scripts.push(restArg);
          positionalAfterScript = true;
        }
      }
      break;
    }
    if (arg.startsWith("--")) {
      if (
        arg === "--in-place" ||
        arg.startsWith("--in-place=") ||
        arg === "--file" ||
        arg.startsWith("--file=")
      ) {
        return false;
      }
      if (arg === "--quiet" || arg === "--silent") {
        hasQuiet = true;
        continue;
      }
      if (arg === "--expression") {
        expectScriptValue = true;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        scripts.push(arg.slice("--expression=".length));
        continue;
      }
      if (arg === "--regexp-extended" || arg === "--posix") {
        continue;
      }
      return false;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      if (hasShortFlagChar(arg, "i") || hasShortFlagChar(arg, "f")) {
        return false;
      }
      if (hasShortFlagChar(arg, "n")) {
        hasQuiet = true;
      }
      if (arg === "-e") {
        expectScriptValue = true;
        continue;
      }
      if (arg.startsWith("-e") && arg.length > 2) {
        scripts.push(arg.slice(2));
        continue;
      }
      // 只放行纯标志组合（如 -n、-En、-rn、-ne 等），遇到未知带参短标志保守拒绝
      const flags = arg.slice(1);
      if (!/^[nErzu]+$/u.test(flags)) return false;
      continue;
    }
    if (scripts.length === 0 && !positionalAfterScript) {
      scripts.push(arg);
      positionalAfterScript = true;
    }
  }

  if (expectScriptValue || !hasQuiet || scripts.length === 0) return false;
  return scripts.every(isSafeReadOnlySedScript);
}

function isSafeGitBranch(args: readonly string[]): boolean {
  let hasListFlag = false;
  let stopFlags = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!stopFlags && arg === "--") {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && arg.startsWith("-") && arg !== "-") {
      if (arg === "-l" || arg === "--list") {
        hasListFlag = true;
        continue;
      }
      if (GIT_BRANCH_QUERY_NO_VALUE_FLAGS.has(arg)) {
        continue;
      }
      if (GIT_BRANCH_QUERY_VALUE_FLAGS.has(arg)) {
        index += 1;
        if (index >= args.length) return false;
        continue;
      }
      if (
        [...GIT_BRANCH_QUERY_VALUE_FLAGS].some((flag) =>
          arg.startsWith(`${flag}=`),
        )
      ) {
        continue;
      }
      // 仅允许只读短标志组合（如 -av / -rvv）
      if (!arg.startsWith("--") && /^-[arvi]+$/u.test(arg)) {
        continue;
      }
      return false;
    }
    if (!hasListFlag) {
      return false;
    }
  }
  return true;
}

function isSafeGitTag(args: readonly string[]): boolean {
  let hasListFlag = false;
  let stopFlags = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    if (!stopFlags && arg === "--") {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && arg.startsWith("-") && arg !== "-") {
      if (arg === "-l" || arg === "--list") {
        hasListFlag = true;
        continue;
      }
      if (GIT_TAG_QUERY_NO_VALUE_FLAGS.has(arg)) {
        continue;
      }
      if (GIT_TAG_QUERY_VALUE_FLAGS.has(arg)) {
        index += 1;
        if (index >= args.length) return false;
        continue;
      }
      if (/^-n\d+$/u.test(arg)) {
        continue;
      }
      if (
        [...GIT_TAG_QUERY_VALUE_FLAGS].some((flag) =>
          arg.startsWith(`${flag}=`),
        )
      ) {
        continue;
      }
      return false;
    }
    if (!hasListFlag) {
      return false;
    }
  }
  return true;
}

function isSafeGitRemote(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  if (args.length === 1 && (args[0] === "-v" || args[0] === "--verbose")) {
    return true;
  }
  // `git remote show <name>` 会连远端查询，属网络副作用；只留本地读取。
  const subcommand = args[0];
  if (subcommand === "get-url") return args.length >= 2;
  return false;
}

function isSafeGitCommand(args: readonly string[]): boolean {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === undefined || !arg.startsWith("-") || arg === "-") break;
    if (GIT_PRE_TWO_ARG_OPTIONS.has(arg)) {
      index += 2;
      if (index > args.length) return false;
      continue;
    }
    if (
      GIT_PRE_ONE_ARG_OPTIONS.has(arg) ||
      GIT_PRE_PREFIX_OPTIONS.some((prefix) => arg.startsWith(prefix))
    ) {
      index += 1;
      continue;
    }
    return false;
  }

  const subcommand = args[index];
  if (subcommand === undefined) return false;
  const rest = args.slice(index + 1);

  if (GIT_READONLY_SUBCOMMANDS.has(subcommand)) {
    for (const arg of rest) {
      if (
        arg === "--output" ||
        arg.startsWith("--output=") ||
        arg === "--ext-diff"
      ) {
        return false;
      }
    }
    return true;
  }
  if (subcommand === "branch") return isSafeGitBranch(rest);
  if (subcommand === "tag") return isSafeGitTag(rest);
  if (subcommand === "remote") return isSafeGitRemote(rest);
  return false;
}

function isSafeSimpleSegment(segment: readonly WordToken[]): boolean {
  const [commandToken, ...argTokens] = segment;
  if (!commandToken) return false;
  const command = commandToken.value;
  const args = argTokens.map((token) => token.value);
  if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(command)) return false;

  if (SIMPLE_READONLY_COMMANDS.has(command)) {
    return true;
  }
  if (command === "file") {
    return isSafeFileCommand(args);
  }
  if (command === "printf") {
    return !args.some((arg) => arg === "-v" || arg.startsWith("-v"));
  }
  if (command === "date") {
    return !args.some(
      (arg) => arg === "-s" || arg === "--set" || arg.startsWith("--set="),
    );
  }
  if (command === "tree") {
    return !args.some(
      (arg) =>
        arg === "-o" ||
        arg === "--output" ||
        arg.startsWith("--output=") ||
        hasShortFlagChar(arg, "o"),
    );
  }
  if (command === "rg") {
    return !args.some((arg) => arg === "--pre" || arg.startsWith("--pre="));
  }
  if (command === "sort") {
    return isSafeSortCommand(args);
  }
  if (command === "uniq") {
    return isSafeUniqCommand(args);
  }
  if (command === "find") {
    return isSafeFindCommand(args, argTokens);
  }
  if (command === "sed") {
    return isSafeSedCommand(args);
  }
  if (command === "git") {
    return isSafeGitCommand(args);
  }
  return false;
}

/**
 * 判断一条 Shell 命令是否严格无副作用且只读。
 *
 * 保守白名单策略：只对可确定无文件写入、无命令替换、无非受控重定向与子命令修改的
 * 纯观察命令返回 `true`，其余一律返回 `false`。
 */
export function isStrictReadOnlyShellCommand(
  command: string,
  platform: string = process.platform,
): boolean {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed) return false;
  const tokens = tokenizeShellCommand(trimmed, platform);
  if (!tokens) return false;
  const segments = splitSegments(tokens);
  if (!segments) return false;
  return segments.every(isSafeSimpleSegment);
}
