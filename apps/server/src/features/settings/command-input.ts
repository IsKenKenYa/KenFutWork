import type { InstanceSettings } from "@kenfutwork/shared";
import { resolveBuiltinCommandPrompt } from "../commands/builtin.js";
import { expandCustomCommandPrompt } from "./zcode-command-expansion.js";

export type ConfiguredCommand = InstanceSettings["commands"][number];

/** `/name 参数`：名字按命令名规则收窄，参数保留原文（空串表示没有参数）。 */
export interface ParsedSlashCommand {
  name: string;
  args: string;
}

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const match = /^\/([a-zA-Z0-9][a-zA-Z0-9-]*)(?:\s+([\s\S]*))?$/.exec(
    input.trimStart(),
  );
  if (!match) return null;
  return { name: match[1] ?? "", args: match[2] ?? "" };
}

/** 声明式提示词命令 → 本轮模型输入（参数按命令模板展开）。 */
function expandCommand(command: ConfiguredCommand, args: string): string {
  return expandCustomCommandPrompt({
    args,
    command: {
      content: command.prompt,
      metadata: {
        name: command.name,
        scope: "user",
        source: "zcode",
        skills: [],
      },
    },
  }).prompt;
}

/**
 * 派发期的命令解析：内置命令与实例命令优先（实例同名覆盖插件命令），
 * 插件命令先跑真实代码处理器（Pi `registerCommand` 的 handler），
 * 没有输出时改用插件声明的提示词。
 *
 * 处理器返回的文本原样成为本轮模型输入；处理器抛错带上可读原因，
 * 由运行时透给用户（命令执行失败与普通提示词展开失败口径一致）。
 */
export async function resolveRunCommandPrompt(input: {
  input: string;
  instanceCommands: readonly ConfiguredCommand[];
  pluginCommands: readonly ConfiguredCommand[];
  executePluginCommand?: (
    request: ParsedSlashCommand,
  ) => Promise<string | null>;
}): Promise<string> {
  const parsed = parseSlashCommand(input.input);
  if (!parsed) return input.input;
  const builtin = resolveBuiltinCommandPrompt(parsed.name, parsed.args);
  if (builtin !== null) return builtin;
  const matches = (entry: ConfiguredCommand) =>
    entry.name.toLowerCase() === parsed.name.toLowerCase();
  const instance = input.instanceCommands.find(matches);
  if (instance) return expandCommand(instance, parsed.args);
  const plugin = input.pluginCommands.find(matches);
  if (!plugin) return input.input;
  const executed = input.executePluginCommand
    ? await input.executePluginCommand(parsed)
    : null;
  if (executed) return executed;
  return expandCommand(plugin, parsed.args);
}
