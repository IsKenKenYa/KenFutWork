import { z } from "zod";
import { providerToolResult } from "../engine/provider-events.js";
import type { EngineTool } from "../engine/types.js";
import type { FileBackend, SandboxBackend } from "./types.js";

export function createDesignBackendTools(backend: FileBackend): EngineTool[] {
  function tool<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    invoke: (input: z.output<T>) => unknown | Promise<unknown>,
  ): EngineTool {
    return {
      name,
      description,
      parameters: z.toJSONSchema(schema),
      async execute(args) {
        const result = await invoke(schema.parse(args));
        return {
          ...providerToolResult(result),
          ...(result &&
          typeof result === "object" &&
          "error" in result &&
          result.error
            ? { isError: true }
            : {}),
        };
      },
    };
  }
  const path = z.string().min(1);
  const tools = [
    tool(
      "ls",
      "列出目录内容。",
      z.object({ path: path.default("/") }),
      ({ path }) => backend.ls(path),
    ),
    tool(
      "glob",
      "按 glob 匹配文件。",
      z.object({ pattern: path, path: path.optional() }),
      ({ pattern, path }) => backend.glob(pattern, path),
    ),
    tool(
      "grep",
      "在文件内搜索文本。",
      z.object({
        pattern: path,
        path: path.optional(),
        glob: path.optional(),
        max_count: z.int().positive().optional(),
      }),
      ({ pattern, path, glob, max_count }) =>
        backend.grep(pattern, path, glob, max_count),
    ),
    tool(
      "read_file",
      "分页读取工作区文件。",
      z.object({
        file_path: path,
        offset: z.int().nonnegative().optional(),
        limit: z.int().positive().optional(),
      }),
      ({ file_path, offset, limit }) => backend.read(file_path, offset, limit),
    ),
    tool(
      "write_file",
      "创建工作区文件。",
      z.object({ file_path: path, content: z.string() }),
      ({ file_path, content }) => backend.write(file_path, content),
    ),
    tool(
      "edit_file",
      "编辑工作区文件中的精确文本。",
      z.object({
        file_path: path,
        old_string: path,
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      }),
      ({ file_path, old_string, new_string, replace_all }) =>
        backend.edit(file_path, old_string, new_string, replace_all),
    ),
  ];
  if ("execute" in backend && typeof backend.execute === "function")
    tools.push(
      tool(
        "execute",
        "在工作区执行命令。",
        z.object({ command: path }),
        ({ command }) => (backend as SandboxBackend).execute(command),
      ),
    );
  return tools;
}
