import { exec } from "node:child_process";
import {
  glob,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  matchesGlob,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";
import type { AgentKvStore } from "../persistence/kv-store.js";
import type { FileBackend, FileInfo, SandboxBackend } from "./types.js";

export interface BackendRuntime {
  store?: AgentKvStore;
}
const execAsync = promisify(exec);
const textError = (error: unknown) => ({
  error: error instanceof Error ? error.message : String(error),
});
const within = (root: string, file: string) => {
  const diff = relative(root, file);
  return (
    diff === "" ||
    (!isAbsolute(diff) && diff !== ".." && !diff.startsWith(`..${sep}`))
  );
};

export class FilesystemBackend implements FileBackend {
  private readonly root: string;
  constructor(options: { rootDir: string; virtualMode?: boolean }) {
    this.root = resolve(options.rootDir);
  }
  private async path(path: string, create = false) {
    const root = await realpath(this.root);
    const target = resolve(root, path.replace(/^[/\\]+/u, ""));
    if (!within(root, target)) throw new Error("路径超出文件工作区。");
    let parent = target;
    for (;;) {
      try {
        if (!within(root, await realpath(parent)))
          throw new Error("路径超出文件工作区。");
        break;
      } catch (error) {
        if (
          !create ||
          (error as NodeJS.ErrnoException).code !== "ENOENT" ||
          parent === root
        )
          throw error;
        parent = dirname(parent);
      }
    }
    return target;
  }
  private view(path: string) {
    return `/${relative(this.root, path).split(sep).join("/")}`;
  }
  async ls(path: string) {
    try {
      const root = await this.path(path);
      const files: FileInfo[] = [];
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const full = join(root, entry.name);
        const info = await stat(full);
        files.push({
          path: this.view(full),
          is_dir: info.isDirectory(),
          size: info.size,
          modified_at: info.mtime.toISOString(),
        });
      }
      return { files };
    } catch (error) {
      return textError(error);
    }
  }
  async glob(
    pattern: string,
    path = "/",
  ): Promise<{ error?: string; files?: FileInfo[]; truncated?: boolean }> {
    try {
      const cwd = await this.path(path);
      const files: FileInfo[] = [];
      for await (const matched of glob(pattern, {
        cwd,
        withFileTypes: false,
      })) {
        const file = await this.path(this.view(join(cwd, matched)));
        const info = await stat(file);
        if (!info.isFile()) continue;
        files.push({
          path: this.view(file),
          size: info.size,
          is_dir: false,
          modified_at: info.mtime.toISOString(),
        });
        if (files.length >= 1000) return { files, truncated: true };
      }
      return { files };
    } catch (error) {
      return textError(error);
    }
  }
  async grep(
    pattern: string,
    path?: string | null,
    filter?: string | null,
    maxCount?: number | null,
  ) {
    try {
      const expression = new RegExp(pattern, "u");
      const found = await this.glob(filter ?? "**/*", path ?? "/");
      if (found.error) return { error: found.error };
      const matches: { path: string; line: number; text: string }[] = [];
      for (const file of found.files ?? []) {
        const raw = await this.readRaw(file.path);
        if (!raw.data || !Array.isArray(raw.data.content)) continue;
        for (const [index, text] of raw.data.content.entries()) {
          if (expression.test(text))
            matches.push({ path: file.path, line: index + 1, text });
          if (matches.length >= (maxCount ?? 1000))
            return { matches, truncated: true };
        }
      }
      return { matches, truncated: found.truncated ?? false };
    } catch (error) {
      return textError(error);
    }
  }
  async readRaw(path: string): Promise<{
    error?: string;
    data?: { content: string[]; created_at: string; modified_at: string };
  }> {
    try {
      const file = await this.path(path);
      const info = await stat(file);
      const bytes = await readFile(file);
      const content = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .split(/\r?\n/u);
      return {
        data: {
          content,
          created_at: info.birthtime.toISOString(),
          modified_at: info.mtime.toISOString(),
        },
      };
    } catch (error) {
      return textError(error);
    }
  }
  async read(path: string, offset = 0, limit = 2000) {
    const result = await this.readRaw(path);
    if (!result.data) return { error: result.error ?? "文件不存在" };
    const lines = result.data.content;
    return {
      content: lines.slice(offset, offset + limit).join("\n"),
      totalLines: lines.length,
      startLine: offset + 1,
      endLine: Math.min(offset + limit, lines.length),
      ...(offset + limit < lines.length ? { nextOffset: offset + limit } : {}),
    };
  }
  async write(path: string, content: string) {
    try {
      const file = await this.path(path, true);
      await mkdir(dirname(file), { recursive: true });
      await this.path(path, true);
      await writeFile(file, content, { flag: "wx" });
      return { path };
    } catch (error) {
      return textError(error);
    }
  }
  async edit(
    path: string,
    oldString: string,
    newString: string,
    replaceAll = false,
  ) {
    try {
      if (!oldString) throw new Error("查找文本不能为空");
      const file = await this.path(path);
      const text = await readFile(file, "utf8");
      const occurrences = text.split(oldString).length - 1;
      if (!occurrences || (!replaceAll && occurrences !== 1))
        throw new Error("查找文本未唯一匹配。");
      await writeFile(
        file,
        replaceAll
          ? text.replaceAll(oldString, () => newString)
          : text.replace(oldString, () => newString),
      );
      return { path, occurrences };
    } catch (error) {
      return textError(error);
    }
  }
}

export class LocalShellBackend
  extends FilesystemBackend
  implements SandboxBackend
{
  readonly id = crypto.randomUUID();
  constructor(
    private readonly options: {
      rootDir: string;
      virtualMode?: boolean;
      timeout: number;
      maxOutputBytes: number;
      env: Record<string, string>;
    },
  ) {
    super(options);
  }
  async execute(command: string) {
    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd: this.options.rootDir,
        env: this.options.env as NodeJS.ProcessEnv,
        timeout: this.options.timeout * 1000,
        maxBuffer: this.options.maxOutputBytes,
      });
      return { output: stdout + stderr, exitCode: 0, truncated: false };
    } catch (error) {
      const result = error as {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        message?: string;
      };
      return {
        output: [result.stdout, result.stderr, result.message]
          .filter(Boolean)
          .join("\n"),
        exitCode: typeof result.code === "number" ? result.code : null,
        truncated: result.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      };
    }
  }
}

export class StoreBackend implements FileBackend {
  constructor(
    private readonly runtime: BackendRuntime,
    private readonly options: { namespace: string[] },
  ) {}
  private get store() {
    if (!this.runtime.store) throw new Error("文件键值存储未装配。");
    return this.runtime.store;
  }
  async readRaw(path: string) {
    const item = await this.store.get(this.options.namespace, path);
    const data = item?.value;
    return data &&
      Array.isArray(data.content) &&
      typeof data.created_at === "string" &&
      typeof data.modified_at === "string"
      ? {
          data: {
            content: data.content as string[],
            created_at: data.created_at,
            modified_at: data.modified_at,
          },
        }
      : { error: "文件不存在" };
  }
  async read(path: string, offset = 0, limit = 2000) {
    const result = await this.readRaw(path);
    return result.data
      ? {
          content: result.data.content.slice(offset, offset + limit).join("\n"),
          totalLines: result.data.content.length,
        }
      : { error: result.error ?? "文件不存在" };
  }
  async write(path: string, content: string) {
    if (await this.store.get(this.options.namespace, path))
      return { error: "文件已存在" };
    const now = new Date().toISOString();
    await this.store.put(this.options.namespace, path, {
      content: content.split("\n"),
      created_at: now,
      modified_at: now,
    });
    return { path };
  }
  async edit(
    path: string,
    oldString: string,
    newString: string,
    replaceAll = false,
  ) {
    const result = await this.readRaw(path);
    if (!result.data) return { error: result.error ?? "文件不存在" };
    const text = result.data.content.join("\n");
    const occurrences = oldString ? text.split(oldString).length - 1 : 0;
    if (!occurrences || (!replaceAll && occurrences !== 1))
      return { error: "查找文本未唯一匹配" };
    await this.store.put(this.options.namespace, path, {
      ...result.data,
      content: (replaceAll
        ? text.replaceAll(oldString, () => newString)
        : text.replace(oldString, () => newString)
      ).split("\n"),
      modified_at: new Date().toISOString(),
    });
    return { path, occurrences };
  }
  async glob(pattern: string, path = "/") {
    const files: FileInfo[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await this.store.search(this.options.namespace, {
        limit: 100,
        offset,
      });
      for (const item of page) {
        if (
          item.key.startsWith(path) &&
          matchesGlob(item.key.slice(path.length).replace(/^\//u, ""), pattern)
        )
          files.push({ path: item.key, is_dir: false });
      }
      if (page.length < 100) break;
    }
    return { files };
  }
  async ls(path: string) {
    return this.glob("**/*", path);
  }
  async grep(
    pattern: string,
    path?: string | null,
    filter?: string | null,
    maxCount?: number | null,
  ) {
    const expression = new RegExp(pattern, "u");
    const { files } = await this.glob(filter ?? "**/*", path ?? "/");
    const matches: { path: string; line: number; text: string }[] = [];
    for (const file of files) {
      const result = await this.readRaw(file.path);
      for (const [index, text] of (result.data?.content ?? []).entries()) {
        if (expression.test(text))
          matches.push({ path: file.path, line: index + 1, text });
        if (matches.length >= (maxCount ?? 1000))
          return { matches, truncated: true };
      }
    }
    return { matches };
  }
}

export class CompositeBackend implements SandboxBackend {
  readonly id: string;
  constructor(
    private readonly base: SandboxBackend,
    private readonly routes: Record<string, FileBackend>,
  ) {
    this.id = base.id;
  }
  private route(path: string): [FileBackend, string, string] {
    for (const [prefix, backend] of Object.entries(this.routes))
      if (path === prefix.slice(0, -1) || path.startsWith(prefix))
        return [backend, `/${path.slice(prefix.length)}`, prefix.slice(0, -1)];
    return [this.base, path, ""];
  }
  async ls(path: string) {
    const [backend, p, prefix] = this.route(path);
    const result = await backend.ls(p);
    return {
      ...result,
      ...(result.files
        ? {
            files: result.files.map((file) => ({
              ...file,
              path: prefix + file.path,
            })),
          }
        : {}),
    };
  }
  async glob(pattern: string, path = "/") {
    const [backend, p, prefix] = this.route(path);
    const result = await backend.glob(pattern, p);
    return {
      ...result,
      ...(result.files
        ? {
            files: result.files.map((file) => ({
              ...file,
              path: prefix + file.path,
            })),
          }
        : {}),
    };
  }
  async grep(
    pattern: string,
    path?: string | null,
    filter?: string | null,
    maxCount?: number | null,
  ) {
    const [backend, p, prefix] = this.route(path ?? "/");
    const result = await backend.grep(pattern, p, filter, maxCount);
    return {
      ...result,
      ...(result.matches
        ? {
            matches: result.matches.map((match) => ({
              ...match,
              path: prefix + match.path,
            })),
          }
        : {}),
    };
  }
  read(path: string, offset?: number, limit?: number) {
    const [backend, p] = this.route(path);
    return backend.read(p, offset, limit);
  }
  readRaw(path: string) {
    const [backend, p] = this.route(path);
    return backend.readRaw(p);
  }
  write(path: string, content: string) {
    const [backend, p] = this.route(path);
    return backend.write(p, content);
  }
  edit(
    path: string,
    oldString: string,
    newString: string,
    replaceAll?: boolean,
  ) {
    const [backend, p] = this.route(path);
    return backend.edit(p, oldString, newString, replaceAll);
  }
  execute(command: string) {
    return this.base.execute(command);
  }
}
