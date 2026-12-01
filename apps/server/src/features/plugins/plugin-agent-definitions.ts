import { posix } from "node:path";

import type { PluginAgentDefinition } from "@kenfutwork/shared";

/**
 * 插件子代理定义解析（Claude Code `agents/*.md`）。
 *
 * 清单归一化与贡献读取共用本文件：两处都从同一份文件集合解析，避免出现第二份
 * frontmatter 解析规则。文件格式保持上游原样（YAML frontmatter + 正文）：
 *
 * ```md
 * ---
 * name: code-reviewer
 * description: 审查改动
 * tools: Read, Grep, Glob
 * model: inherit
 * ---
 * 你是代码审查员……
 * ```
 *
 * 边界：`model` 只作声明保留——实际模型仍由本次运行的 BYOK 模型目录裁决，
 * 插件不能借声明把运行切到别的供应商。
 */

export interface AgentParseIssue {
  path: string;
  message: string;
}

interface Frontmatter {
  fields: Record<string, string>;
  body: string;
}

function splitFrontmatter(content: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/u.exec(content);
  if (!match) return { fields: {}, body: content.trim() };
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/u)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!key) continue;
    fields[key] = value.replace(/^["'](.*)["']$/u, "$1");
  }
  return { fields, body: content.slice(match[0].length).trim() };
}

/** `tools: Read, Grep` / `tools: [Read, Grep]` / 跨行 `- Read` 三种写法都接受。 */
function parseToolList(fields: Record<string, string>): string[] {
  const declared = fields.tools;
  if (!declared) return [];
  const bracket = /^(?:\[|\{)([\s\S]*)(?:\]|\})$/u.exec(declared);
  const body = bracket ? (bracket[1] ?? "") : declared;
  return body
    .split(/[,\n]/u)
    .map((item) => item.trim().replace(/^["'](.*)["']$/u, "$1"))
    .map((item) => item.replace(/^-\s*/u, "").trim())
    .filter(Boolean)
    .filter((item) => item !== "*");
}

export function readBundleAgents(files: Record<string, string>): {
  agents: PluginAgentDefinition[];
  issues: AgentParseIssue[];
} {
  const agents: PluginAgentDefinition[] = [];
  const issues: AgentParseIssue[] = [];
  const seen = new Map<string, string>();
  for (const [path, content] of Object.entries(files).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!path.startsWith("agents/") || !path.endsWith(".md")) continue;
    if (posix.dirname(path) !== "agents") continue;
    if (posix.basename(path).toLowerCase() === "readme.md") continue;
    const parsed = splitFrontmatter(content);
    const name =
      parsed.fields.name?.trim() || posix.basename(path, ".md").trim();
    if (!name) {
      issues.push({ path, message: "子代理缺少 name" });
      continue;
    }
    const duplicate = seen.get(name.toLowerCase());
    if (duplicate) {
      issues.push({
        path,
        message: `子代理名与 ${duplicate} 重复：${name}`,
      });
      continue;
    }
    if (!parsed.body) {
      issues.push({ path, message: `子代理 ${name} 缺少正文（系统提示）` });
      continue;
    }
    seen.set(name.toLowerCase(), path);
    agents.push({
      name,
      description: parsed.fields.description?.trim() ?? "",
      tools: parseToolList(parsed.fields),
      model: parsed.fields.model?.trim() || null,
      systemPrompt: parsed.body,
    });
  }
  return { agents, issues };
}
