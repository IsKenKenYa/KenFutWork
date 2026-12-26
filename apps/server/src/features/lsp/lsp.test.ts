import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import type {
  EngineRunContext,
  EngineToolResult,
} from "../../agent/engine/types.js";
import type { AgentRunExtension } from "../../agent/run-extension.js";
import { loadServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { CapabilityRegistryImpl } from "../../kernel/context.js";
import type { ToolDefinition } from "../../kernel/types.js";
import { createCodeFileTools } from "../code-tools/tool-definitions.js";
import {
  createExecutionScopes,
  type ExecutionScopeHandle,
} from "../execution/scope-service.js";
import {
  formatAutomaticDiagnostics,
  resolveAutoDiagnosticsLimits,
  writtenFilePaths,
} from "./diagnostics-extension.js";
import { createLspDiagnosticsInbox } from "./diagnostics-inbox.js";
import {
  encodeMessage,
  JsonRpcClient,
  LspMessageDecoder,
} from "./jsonrpc-client.js";
import { createLspPlugin } from "./plugin.js";
import {
  BUILTIN_LSP_SERVER_PROVIDERS,
  languageServerSpawnSpec,
  resolveLanguageServer,
  windowsProcessTreeKillArgs,
} from "./providers.js";
import { createStdioLspService, type StdioLspTimings } from "./service.js";
import { canUseWorkspaceBin } from "./tool.js";
import {
  LSP_LANGUAGE_PROVIDER_CAPABILITY,
  LSP_SERVICE_CAPABILITY,
  LSP_STDIO_SERVICE_ID,
  LspError,
  type LspServerProvider,
  type LspService,
} from "./types.js";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/lsp-server-fixture.mjs", import.meta.url),
);
const INSTANCE_ID = "2cdb5c27-a1f7-4109-9927-40e0b0822956";
const PROJECT_ID = "c15b75a5-b7ef-46b5-8b0c-d543dd7769d5";
const TASK_ID = "0432143f-e2b8-4ea6-adea-01f706f537d3";
const ACTOR = { instanceId: INSTANCE_ID, accessClientId: null };

/** 测试只保留一个空 PATH：内置语言服务器探测不到，夹具用绝对 node 路径启动。 */
const EMPTY_PATH_ENV: NodeJS.ProcessEnv = { PATH: "" };

interface WorkspaceFixture {
  parent: string;
  root: string;
  handle: ExecutionScopeHandle;
}

async function withWorkspace(
  run: (fixture: WorkspaceFixture) => Promise<void>,
  sandboxMode: CodeExecutionScope["sandboxMode"] = "workspace-write",
): Promise<void> {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "kfw-lsp-")));
  const root = join(parent, "root");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(parent, "outside-dir"), { recursive: true });
  await writeFile(
    join(root, "src", "main.kfw"),
    'const BAD_TYPE = "text";\n// TODO_LSP 待处理\n',
  );
  await writeFile(join(parent, "outside.kfw"), "outside\n");
  await writeFile(join(parent, "outside-dir", "private.kfw"), "private\n");
  // 真实 Task 作用域会对符号链接做 realpath；这里验证不能经链接越界。
  await symlink(join(parent, "outside-dir"), join(root, "escape"));
  const snapshot: CodeExecutionScope = {
    instanceId: INSTANCE_ID,
    projectId: PROJECT_ID,
    taskId: TASK_ID,
    generation: 0,
    rootDirectory: root,
    additionalDirectories: [],
    sandboxMode,
  };
  const scopes = createExecutionScopes({
    repository: {
      load: async () => ({
        preset: "code" as const,
        scope: snapshot,
        state: "ready" as const,
        branchGeneration: 1,
      }),
    },
    localInstance: {
      resolve: async () => ({ instanceId: INSTANCE_ID, dataDir: root }),
    },
  });
  const handle = await scopes.openTask(ACTOR, TASK_ID);
  try {
    await run({ parent, root, handle });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

function fixtureProvider(options: {
  id: string;
  languageId: string;
  extension: string;
  env?: Record<string, string>;
}): LspServerProvider {
  return {
    id: options.id,
    languageId: options.languageId,
    displayName: "测试语言服务器",
    extensionToLanguage: { [options.extension]: options.languageId },
    commands: [
      {
        command: process.execPath,
        args: [FIXTURE],
        installHint: "测试自带语言服务器，不需要安装。",
        ...(options.env ? { env: options.env } : {}),
      },
    ],
  };
}

function composeFixtureKernel(options: {
  providers: LspServerProvider[];
  timings?: StdioLspTimings;
}) {
  const kernel = composePlugins(loadServerEnv({}, {}), [
    createLspPlugin({
      ambientEnv: EMPTY_PATH_ENV,
      ...(options.timings ? { timings: options.timings } : {}),
    }),
  ]);
  const capabilities = kernel.get("capabilities");
  for (const provider of options.providers)
    capabilities.register(LSP_LANGUAGE_PROVIDER_CAPABILITY, {
      id: provider.id,
      value: provider,
    });
  return kernel;
}

type ToolResult = {
  isError?: boolean;
  modelContent?: Array<{ type: string; text: string }>;
};

async function runLsp(
  tool: ToolDefinition,
  handle: ExecutionScopeHandle | undefined,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return (await tool.execute(args, {
    ...(handle ? { scopeHandle: handle } : {}),
    signal: AbortSignal.timeout(20_000),
  })) as ToolResult;
}

function textOf(result: ToolResult): string {
  return (result.modelContent ?? []).map((part) => part.text).join("\n");
}

function createService(
  providers: LspServerProvider[],
  timings: StdioLspTimings,
): LspService {
  const registry = new CapabilityRegistryImpl();
  for (const provider of providers)
    registry.register(LSP_LANGUAGE_PROVIDER_CAPABILITY, {
      id: provider.id,
      value: provider,
    });
  return createStdioLspService({
    capabilities: registry,
    ambientEnv: EMPTY_PATH_ENV,
    timings,
  });
}

/** 在项目 node_modules/.bin 安装一个启动测试夹具的服务器脚本。 */
async function installWorkspaceLanguageServer(
  root: string,
  command: string,
): Promise<void> {
  const bin = join(root, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const script = join(bin, command);
  await writeFile(
    script,
    `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}"\n`,
  );
  await chmod(script, 0o755);
}

/** 只有 PATH 找不到时才允许回退项目 node_modules/.bin 的测试 provider。 */
function workspaceBinProvider(options: {
  id: string;
  extension: string;
  command: string;
  env: Record<string, string>;
}): LspServerProvider {
  return {
    id: options.id,
    languageId: options.id,
    displayName: "项目内安装的测试语言服务器",
    extensionToLanguage: { [options.extension]: options.id },
    commands: [
      {
        command: options.command,
        args: [],
        installHint: "在项目目录执行 npm install -D 安装。",
        preferWorkspaceBin: true,
        env: options.env,
      },
    ],
  };
}

async function readPids(path: string): Promise<number[]> {
  try {
    const content = await readFile(path, "utf8");
    return content
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => Number(line));
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return [];
    throw error;
  }
}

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

it("Content-Length 按 UTF-8 字节分帧：多字节文本、粘包与分包都能解码", () => {
  const message = {
    jsonrpc: "2.0",
    id: 1,
    result: { contents: "中文😀内容" },
  };
  const frame = encodeMessage(message);
  const separator = frame.indexOf("\r\n\r\n");
  const header = frame.subarray(0, separator).toString("ascii");
  const declared = Number(/content-length:\s*(\d+)/i.exec(header)?.[1]);
  const body = JSON.stringify(message);
  expect(declared).toBe(Buffer.byteLength(body, "utf8"));
  expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan([...body].length);

  // 在“中”字的 UTF-8 三字节内部切一刀，验证解码按字节而不是字符。
  const bodyStart = separator + 4;
  const charsetIndex = body.indexOf("中");
  const cutInsideCharacter =
    bodyStart + Buffer.byteLength(body.slice(0, charsetIndex), "utf8") + 1;
  const decoder = new LspMessageDecoder();
  const pieces = [
    frame.subarray(0, 3),
    frame.subarray(3, bodyStart + 1),
    frame.subarray(bodyStart + 1, cutInsideCharacter),
    frame.subarray(cutInsideCharacter),
  ];
  expect(pieces.flatMap((piece) => decoder.push(piece))).toEqual([message]);

  const twoFrames = Buffer.concat([
    encodeMessage(message),
    encodeMessage({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri: "file:///tmp/a.kfw", diagnostics: [] },
    }),
  ]);
  const decoded = new LspMessageDecoder().push(twoFrames);
  expect(decoded).toHaveLength(2);

  const missingLength = encodeMessage(message).subarray(
    "Content-Length: ".length,
  );
  expect(() => new LspMessageDecoder().push(missingLength)).toThrow(LspError);
});

it("并发请求按 JSON-RPC id 匹配乱序响应", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kfw-lsp-ids-")));
  const client = new JsonRpcClient({
    command: process.execPath,
    args: [FIXTURE],
    cwd: root,
    env: { PATH: "", LSP_FIXTURE_DELAY_HOVER: "1" },
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 500,
    killGraceMs: 500,
  });
  try {
    await client.request("initialize", {
      processId: null,
      rootUri: pathToFileURL(root).href,
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: "workspace" }],
      capabilities: {},
    });
    await client.notify("initialized", {});
    const document = {
      textDocument: { uri: pathToFileURL(join(root, "virtual.kfw")).href },
    };
    const hover = client.request("textDocument/hover", {
      ...document,
      position: { line: 0, character: 0 },
    });
    const symbols = client.request("textDocument/documentSymbol", document);
    const [hoverResult, symbolResult] = await Promise.all([hover, symbols]);
    expect(hoverResult).toMatchObject({
      contents: { kind: "markdown" },
    });
    expect(Array.isArray(symbolResult)).toBe(true);
    expect((symbolResult as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: "中文符号示例",
      kind: 5,
    });
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("诊断缓存按 URI 上限淘汰最旧条目，长会话不无限累积", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kfw-lsp-cache-")));
  const client = new JsonRpcClient({
    command: process.execPath,
    args: [FIXTURE],
    cwd: root,
    env: { PATH: "" },
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 500,
    killGraceMs: 500,
  });
  try {
    await client.request("initialize", {
      processId: null,
      rootUri: pathToFileURL(root).href,
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: "workspace" }],
      capabilities: {},
    });
    await client.notify("initialized", {});
    const documentUri = (index: number) =>
      pathToFileURL(join(root, `doc-${index}.txt`)).href;
    const openings: Promise<void>[] = [];
    for (let index = 0; index < 210; index += 1)
      openings.push(
        client.notify("textDocument/didOpen", {
          textDocument: {
            uri: documentUri(index),
            languageId: "plaintext",
            version: 1,
            text: "ok",
          },
        }),
      );
    await Promise.all(openings);
    // 最后一个文档的推送到了，说明此前的推送都已处理。
    expect(
      await client.waitForDiagnostics(documentUri(209), 0, 2_000),
    ).not.toBeNull();
    const cache = (
      client as unknown as { diagnosticsByUri: Map<string, unknown> }
    ).diagnosticsByUri;
    expect(cache.size).toBe(200);
    expect(client.latestDiagnostics(documentUri(9))).toBeUndefined();
    expect(client.latestDiagnostics(documentUri(10))).toBeDefined();
    expect(client.latestDiagnostics(documentUri(209))).toBeDefined();
    // 旧文档再次推送时移到最新位置，并淘汰下一条最旧记录。
    await client.notify("textDocument/didOpen", {
      textDocument: {
        uri: documentUri(0),
        languageId: "plaintext",
        version: 1,
        text: "ok",
      },
    });
    expect(
      await client.waitForDiagnostics(documentUri(0), 0, 2_000),
    ).not.toBeNull();
    expect(cache.size).toBe(200);
    expect(client.latestDiagnostics(documentUri(0))).toBeDefined();
    expect(client.latestDiagnostics(documentUri(10))).toBeUndefined();
    expect(client.latestDiagnostics(documentUri(11))).toBeDefined();
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("语言服务器停止读 stdin 时 close() 仍在有界时间内强杀回收", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kfw-lsp-stall-")));
  const pidFile = join(root, "stall.pids");
  const client = new JsonRpcClient({
    command: process.execPath,
    args: [FIXTURE],
    cwd: root,
    env: {
      PATH: "",
      LSP_FIXTURE_STALL_STDIN: "1",
      LSP_FIXTURE_PID_FILE: pidFile,
    },
    requestTimeoutMs: 2_000,
    shutdownTimeoutMs: 300,
    killGraceMs: 300,
  });
  try {
    await client.request("initialize", {
      processId: null,
      rootUri: pathToFileURL(root).href,
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: "workspace" }],
      capabilities: {},
    });
    await client.notify("initialized", {});
    // 服务器已停止读 stdin；大帧会让管道保持满管，写回调不再触发。
    await expect(
      client.request(
        "textDocument/hover",
        {
          textDocument: { uri: pathToFileURL(join(root, "stall.kfw")).href },
          position: { line: 0, character: 0 },
          padding: "x".repeat(4 * 1024 * 1024),
        },
        { timeoutMs: 50 },
      ),
    ).rejects.toMatchObject({ code: "request_timeout" });
    const startedAt = Date.now();
    await client.close();
    expect(Date.now() - startedAt).toBeLessThan(4_000);
    const pids = await readPids(pidFile);
    expect(pids).toHaveLength(1);
    await waitForPidGone(pids[0] as number);
  } finally {
    await client.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it("语言服务器探测先 PATH 后项目 node_modules/.bin，只读模式只用 PATH", async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "kfw-lsp-bin-")));
  try {
    const workspaceRoot = join(parent, "workspace");
    const globalDir = join(parent, "global-bin");
    const bin = join(workspaceRoot, "node_modules", ".bin");
    await mkdir(globalDir, { recursive: true });
    await mkdir(bin, { recursive: true });
    const globalScript = join(globalDir, "typescript-language-server");
    const workspaceScript = join(bin, "typescript-language-server");
    await writeFile(globalScript, "#!/bin/sh\nexit 0\n");
    await writeFile(workspaceScript, "#!/bin/sh\nexit 0\n");
    await chmod(globalScript, 0o755);
    await chmod(workspaceScript, 0o755);
    const typescript = BUILTIN_LSP_SERVER_PROVIDERS.find(
      (provider) => provider.languageId === "typescript",
    );
    expect(typescript).toBeDefined();
    // PATH 中的全局语言服务器优先，项目内同名程序不能覆盖它。
    const globalPathEnv = { PATH: globalDir };
    expect(
      (
        await resolveLanguageServer(
          typescript as LspServerProvider,
          workspaceRoot,
          globalPathEnv,
        )
      )?.executable,
    ).toBe(globalScript);
    // 默认关闭 allowWorkspaceBin（Secure-by-Default），不传参数时不得执行项目 node_modules/.bin。
    expect(
      await resolveLanguageServer(
        typescript as LspServerProvider,
        workspaceRoot,
        EMPTY_PATH_ENV,
      ),
    ).toBeNull();
    // 显式允许 allowWorkspaceBin=true 时，PATH 找不到才回退项目 node_modules/.bin（写入模式的体验）。
    expect(
      (
        await resolveLanguageServer(
          typescript as LspServerProvider,
          workspaceRoot,
          EMPTY_PATH_ENV,
          { allowWorkspaceBin: true },
        )
      )?.executable,
    ).toBe(workspaceScript);
    // 只读 Task 仅使用 PATH 中的系统语言服务器。
    expect(
      await resolveLanguageServer(
        typescript as LspServerProvider,
        workspaceRoot,
        EMPTY_PATH_ENV,
        { allowWorkspaceBin: false },
      ),
    ).toBeNull();
    expect(
      (
        await resolveLanguageServer(
          typescript as LspServerProvider,
          workspaceRoot,
          globalPathEnv,
          { allowWorkspaceBin: false },
        )
      )?.executable,
    ).toBe(globalScript);
    // 相对路径与指向工作区内部的绝对路径在 allowWorkspaceBin=false 时一律拒绝。
    expect(
      await resolveLanguageServer(
        {
          id: "rel-provider",
          languageId: "typescript",
          displayName: "Rel",
          extensionToLanguage: { ".ts": "typescript" },
          commands: [
            {
              command: "./node_modules/.bin/typescript-language-server",
              args: [],
              installHint: "",
              preferWorkspaceBin: true,
            },
            {
              command: workspaceScript,
              args: [],
              installHint: "",
            },
          ],
        },
        workspaceRoot,
        EMPTY_PATH_ENV,
        { allowWorkspaceBin: false },
      ),
    ).toBeNull();
    // 非 npm 安装的服务器不信任工作目录里的同名程序，只查 PATH。
    await writeFile(join(bin, "gopls"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "gopls"), 0o755);
    const go = BUILTIN_LSP_SERVER_PROVIDERS.find(
      (provider) => provider.languageId === "go",
    );
    expect(go).toBeDefined();
    expect(
      await resolveLanguageServer(
        go as LspServerProvider,
        workspaceRoot,
        EMPTY_PATH_ENV,
      ),
    ).toBeNull();
    expect(
      await resolveLanguageServer(
        {
          id: "missing",
          languageId: "missing",
          displayName: "缺失服务器",
          extensionToLanguage: { ".missing": "missing" },
          commands: [
            {
              command: "kfw-lsp-never-installed",
              args: [],
              installHint: "测试用，不会安装。",
            },
          ],
        },
        parent,
        EMPTY_PATH_ENV,
      ),
    ).toBeNull();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it("Windows 上 .cmd 语言服务器经 cmd.exe 启动，进程树用 taskkill 回收", () => {
  const shim = "C:\\Users\\me\\node_modules\\.bin\\pyright-langserver.cmd";
  const spec = languageServerSpawnSpec(
    shim,
    ["--stdio", "--path", "C:\\Program Files\\lib"],
    "win32",
    {},
  );
  expect(spec.command).toBe("cmd.exe");
  expect(spec.windowsVerbatimArguments).toBe(true);
  expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
  const commandLine = spec.args[3] as string;
  expect(commandLine.startsWith('"')).toBe(true);
  expect(commandLine.endsWith('"')).toBe(true);
  expect(commandLine).toContain("pyright-langserver.cmd");
  expect(commandLine).toContain('"C:\\Program Files\\lib"');
  expect(spec.args[3]).toContain("--stdio");
  // ComSpec 存在时用它启动命令解释器。
  expect(
    languageServerSpawnSpec("npm.cmd", [], "win32", {
      ComSpec: "C:\\Windows\\system32\\cmd.exe",
    }).command,
  ).toBe("C:\\Windows\\system32\\cmd.exe");
  // 非 Windows 与普通可执行文件保持直调。
  expect(languageServerSpawnSpec(shim, ["--stdio"], "linux", {})).toEqual({
    command: shim,
    args: ["--stdio"],
    windowsVerbatimArguments: false,
  });
  expect(
    languageServerSpawnSpec("C:\\tools\\gopls.exe", [], "win32", {}),
  ).toEqual({
    command: "C:\\tools\\gopls.exe",
    args: [],
    windowsVerbatimArguments: false,
  });
  expect(windowsProcessTreeKillArgs(4321)).toEqual([
    "/pid",
    "4321",
    "/T",
    "/F",
  ]);
});

it("真实 stdio LSP：六种查询、诊断推送与文档版本同步", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "server.pids");
    const syncFile = join(root, "sync.jsonl");
    const kernel = composeFixtureKernel({
      providers: [
        fixtureProvider({
          id: "fixture",
          languageId: "fixture-lsp",
          extension: ".kfw",
          env: {
            LSP_FIXTURE_CHUNKED: "1",
            LSP_FIXTURE_PID_FILE: pidFile,
            LSP_FIXTURE_SYNC_FILE: syncFile,
          },
        }),
      ],
    });
    try {
      const tool = kernel.get("tools").require("Lsp");
      const definition = await runLsp(tool, handle, {
        action: "definition",
        file_path: "src/main.kfw",
        line: 1,
        character: 1,
      });
      expect(definition.isError).not.toBe(true);
      expect(textOf(definition)).toContain("src/target.kfw:1:1");
      expect(textOf(definition)).toContain("src/link-target.kfw:3:4");
      expect(textOf(definition)).toContain("2 处");

      const references = await runLsp(tool, handle, {
        action: "references",
        file_path: "src/main.kfw",
        line: 1,
        character: 1,
      });
      expect(textOf(references)).toContain("引用位置（含声明）（2 处）");
      expect(textOf(references)).toContain("src/reference.kfw:13:5");

      const hover = await runLsp(tool, handle, {
        action: "hover",
        file_path: "src/main.kfw",
        line: 1,
        character: 1,
      });
      expect(textOf(hover)).toContain("handleRequest(input: string)");
      expect(textOf(hover)).toContain("中文文档");
      expect(textOf(hover)).toContain("UTF-8 多字节内容");

      const symbols = await runLsp(tool, handle, {
        action: "document_symbols",
        file_path: "src/main.kfw",
      });
      expect(textOf(symbols)).toContain("[Class] 中文符号示例");
      expect(textOf(symbols)).toContain(
        "[Function] 中文符号示例.handleRequest",
      );

      const workspaceSymbols = await runLsp(tool, handle, {
        action: "workspace_symbols",
        query: "handler",
      });
      expect(textOf(workspaceSymbols)).toContain("[Function] 命中-handler");
      expect(textOf(workspaceSymbols)).toContain("[Class] 模块.类-handler");

      const diagnostics = await runLsp(tool, handle, {
        action: "diagnostics",
        file_path: "src/main.kfw",
      });
      expect(diagnostics.isError).not.toBe(true);
      expect(textOf(diagnostics)).toContain("类型不匹配");
      expect(textOf(diagnostics)).toContain("待办事项");
      expect(textOf(diagnostics)).toContain("src/main.kfw:1:7");
      expect(textOf(diagnostics)).not.toContain("等待窗口");

      await writeFile(
        join(root, "src", "main.kfw"),
        'const BAD_TYPE = "text";\n// TODO_LSP 待处理\n// 第三行\n',
      );
      const hoverAfterChange = await runLsp(tool, handle, {
        action: "hover",
        file_path: "src/main.kfw",
        line: 3,
        character: 1,
      });
      expect(textOf(hoverAfterChange)).toContain("类型文档");

      const sync = (await readFile(syncFile, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(sync.filter((entry) => entry.type === "open")).toHaveLength(1);
      const change = sync.find((entry) => entry.type === "change");
      expect(change).toMatchObject({ version: 2 });
      expect(String(change?.text)).toContain("第三行");

      const pids = await readPids(pidFile);
      expect(pids).toHaveLength(1);
      await kernel.dispose();
      await waitForPidGone(pids[0] as number);
    } finally {
      await kernel.dispose().catch(() => undefined);
    }
  });
});

it("粘包：一次 write 中的诊断推送与日志通知都能分帧", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "combined.pids");
    const kernel = composeFixtureKernel({
      providers: [
        fixtureProvider({
          id: "fixture-combined",
          languageId: "fixture-combined",
          extension: ".kfw",
          env: {
            LSP_FIXTURE_COMBINE: "1",
            LSP_FIXTURE_PID_FILE: pidFile,
          },
        }),
      ],
    });
    try {
      const tool = kernel.get("tools").require("Lsp");
      const diagnostics = await runLsp(tool, handle, {
        action: "diagnostics",
        file_path: "src/main.kfw",
      });
      expect(textOf(diagnostics)).toContain("类型不匹配");
      expect(textOf(diagnostics)).not.toContain("等待窗口");
    } finally {
      await kernel.dispose();
      const pids = await readPids(pidFile);
      for (const pid of pids) await waitForPidGone(pid);
    }
  });
});

it("越界路径与符号链接逃逸在启动进程前被 Task 作用域拒绝", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "rejected.pids");
    const kernel = composeFixtureKernel({
      providers: [
        fixtureProvider({
          id: "fixture-reject",
          languageId: "fixture-reject",
          extension: ".kfw",
          env: { LSP_FIXTURE_PID_FILE: pidFile },
        }),
      ],
    });
    try {
      const tool = kernel.get("tools").require("Lsp");
      const outside = await runLsp(tool, handle, {
        action: "definition",
        file_path: "../outside.kfw",
        line: 1,
        character: 1,
      });
      expect(outside.isError).toBe(true);
      expect(textOf(outside)).toContain("文件不在授权目录内，请检查路径。");
      const symlinkEscape = await runLsp(tool, handle, {
        action: "definition",
        file_path: "escape/private.kfw",
        line: 1,
        character: 1,
      });
      expect(symlinkEscape.isError).toBe(true);
      expect(textOf(symlinkEscape)).toContain(
        "文件不在授权目录内，请检查路径。",
      );
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await kernel.dispose();
    }
  });
});

it("未安装语言服务器时返回可读的中文安装提示", async () => {
  await withWorkspace(async ({ root, handle }) => {
    await writeFile(join(root, "probe.absent"), "absent\n");
    const pidFile = join(root, "absent.pids");
    const kernel = composeFixtureKernel({
      providers: [
        {
          id: "fixture-absent",
          languageId: "fixture-absent",
          displayName: "缺失语言服务器示例",
          extensionToLanguage: { ".absent": "fixture-absent" },
          commands: [
            {
              command: "kfw-lsp-fixture-not-installed",
              args: [],
              installHint:
                "执行 npm install -g kfw-lsp-fixture-not-installed。",
              env: { LSP_FIXTURE_PID_FILE: pidFile },
            },
          ],
        },
      ],
    });
    try {
      const tool = kernel.get("tools").require("Lsp");
      const result = await runLsp(tool, handle, {
        action: "hover",
        file_path: "probe.absent",
        line: 1,
        character: 1,
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("kfw-lsp-fixture-not-installed");
      expect(textOf(result)).toContain("缺失语言服务器示例");
      expect(textOf(result)).toContain("安装");
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await kernel.dispose();
    }
  });
});

it("只读 Task 只用 PATH 中的语言服务器，写入 Task 才回退项目 node_modules/.bin", async () => {
  const command = "kfw-lsp-workspace-install";
  const extension = ".workspace";
  const probe = "probe.workspace";
  const timings: StdioLspTimings = {
    requestTimeoutMs: 2_000,
    initializeTimeoutMs: 2_000,
    diagnosticsWaitMs: 200,
    shutdownTimeoutMs: 300,
    killGraceMs: 300,
  };
  const providerFor = (id: string, pidFile: string) =>
    workspaceBinProvider({
      id,
      extension,
      command,
      env: { LSP_FIXTURE_PID_FILE: pidFile },
    });

  await withWorkspace(async ({ root, handle }) => {
    await installWorkspaceLanguageServer(root, command);
    await writeFile(join(root, probe), "const value = 1;\n");
    const pidFile = join(root, "readonly.pids");
    const service = createService(
      [providerFor("fixture-readonly", pidFile)],
      timings,
    );
    try {
      await expect(
        service.hover(
          { scopeHandle: handle, filePath: probe },
          { line: 0, character: 0 },
        ),
      ).rejects.toMatchObject({ code: "server_missing" });
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      await service.close();
    }
  }, "read-only");

  await withWorkspace(async ({ root, handle }) => {
    await installWorkspaceLanguageServer(root, command);
    await writeFile(join(root, probe), "const value = 1;\n");
    const pidFile = join(root, "writable.pids");
    const service = createService(
      [providerFor("fixture-writable", pidFile)],
      timings,
    );
    try {
      const hover = await service.hover(
        { scopeHandle: handle, filePath: probe },
        { line: 0, character: 0 },
      );
      expect(hover?.contents).toContain("中文文档");
      const pids = await readPids(pidFile);
      expect(pids).toHaveLength(1);
      await service.close();
      await waitForPidGone(pids[0] as number);
    } finally {
      await service.close().catch(() => undefined);
    }
  });
});

it("缺少 Task 执行作用域时工具明确拒绝", async () => {
  const kernel = composeFixtureKernel({ providers: [] });
  try {
    const tool = kernel.get("tools").require("Lsp");
    const result = await runLsp(tool, undefined, {
      action: "definition",
      file_path: "src/main.kfw",
      line: 1,
      character: 1,
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("必须绑定真实 Task 执行作用域");
  } finally {
    await kernel.dispose();
  }
});

it("请求超时只拒绝当前调用，关闭后不留下语言服务器进程", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "hang.pids");
    await writeFile(join(root, "probe.hang"), "const value = 1;\n");
    const service = createService(
      [
        fixtureProvider({
          id: "fixture-hang",
          languageId: "fixture-hang",
          extension: ".hang",
          env: { LSP_FIXTURE_HANG: "1", LSP_FIXTURE_PID_FILE: pidFile },
        }),
      ],
      {
        requestTimeoutMs: 300,
        initializeTimeoutMs: 2_000,
        diagnosticsWaitMs: 200,
        shutdownTimeoutMs: 300,
        killGraceMs: 300,
      },
    );
    try {
      await expect(
        service.hover(
          { scopeHandle: handle, filePath: "probe.hang" },
          { line: 0, character: 0 },
        ),
      ).rejects.toMatchObject({ code: "request_timeout" });
      const pids = await readPids(pidFile);
      expect(pids).toHaveLength(1);
      await service.close();
      await waitForPidGone(pids[0] as number);
    } finally {
      await service.close();
    }
  });
});

it("语言服务器崩溃后自动重建一次，只读查询成功", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "crash.pids");
    const marker = join(root, "crash-once.marker");
    await writeFile(join(root, "probe.crash"), "const value = 1;\n");
    const service = createService(
      [
        fixtureProvider({
          id: "fixture-crash",
          languageId: "fixture-crash",
          extension: ".crash",
          env: {
            LSP_FIXTURE_CRASH_ONCE_FILE: marker,
            LSP_FIXTURE_PID_FILE: pidFile,
          },
        }),
      ],
      {
        requestTimeoutMs: 2_000,
        initializeTimeoutMs: 2_000,
        diagnosticsWaitMs: 200,
        shutdownTimeoutMs: 300,
        killGraceMs: 300,
      },
    );
    try {
      const hover = await service.hover(
        { scopeHandle: handle, filePath: "probe.crash" },
        { line: 0, character: 0 },
      );
      expect(hover?.contents).toContain("中文文档");
      const pids = await readPids(pidFile);
      expect(pids).toHaveLength(2);
      await service.close();
      for (const pid of pids) await waitForPidGone(pid);
    } finally {
      await service.close();
    }
  });
});

it("close() 优雅退出并在服务器忽略关闭时按进程组强制回收", async () => {
  await withWorkspace(async ({ root, handle }) => {
    await writeFile(join(root, "probe.grace"), "const value = 1;\n");
    await writeFile(join(root, "probe.hold"), "const value = 2;\n");
    const gracefulPids = join(root, "graceful.pids");
    const gracefulMarker = join(root, "graceful.events");
    const holdPids = join(root, "hold.pids");
    const holdHelpers = join(root, "hold-helpers.pids");
    const holdMarker = join(root, "hold.events");
    const service = createService(
      [
        fixtureProvider({
          id: "fixture-graceful",
          languageId: "fixture-graceful",
          extension: ".grace",
          env: {
            LSP_FIXTURE_PID_FILE: gracefulPids,
            LSP_FIXTURE_EXIT_MARKER: gracefulMarker,
          },
        }),
        fixtureProvider({
          id: "fixture-hold",
          languageId: "fixture-hold",
          extension: ".hold",
          env: {
            LSP_FIXTURE_IGNORE_SHUTDOWN: "1",
            LSP_FIXTURE_SPAWN_HELPER: "1",
            LSP_FIXTURE_PID_FILE: holdPids,
            LSP_FIXTURE_HELPER_PID_FILE: holdHelpers,
            LSP_FIXTURE_EXIT_MARKER: holdMarker,
          },
        }),
      ],
      {
        requestTimeoutMs: 2_000,
        initializeTimeoutMs: 2_000,
        diagnosticsWaitMs: 200,
        shutdownTimeoutMs: 300,
        killGraceMs: 300,
      },
    );
    try {
      await service.hover(
        { scopeHandle: handle, filePath: "probe.grace" },
        { line: 0, character: 0 },
      );
      await service.hover(
        { scopeHandle: handle, filePath: "probe.hold" },
        { line: 0, character: 0 },
      );
      const graceful = await readPids(gracefulPids);
      const held = await readPids(holdPids);
      const helpers = await readPids(holdHelpers);
      expect(graceful).toHaveLength(1);
      expect(held).toHaveLength(1);
      expect(helpers).toHaveLength(1);
      await service.close();
      const graceEvents = await readFile(gracefulMarker, "utf8");
      expect(graceEvents).toContain("SHUTDOWN");
      expect(graceEvents).toContain("EXIT");
      const holdEvents = await readFile(holdMarker, "utf8");
      expect(holdEvents).toContain("TERM");
      expect(holdEvents).not.toContain("EXIT");
      for (const pid of [...graceful, ...held, ...helpers])
        await waitForPidGone(pid);
      await expect(service.close()).resolves.toBeUndefined();
    } finally {
      await service.close();
    }
  });
});

it("空闲超时回收会话，下一次查询重新启动服务器", async () => {
  await withWorkspace(async ({ root, handle }) => {
    const pidFile = join(root, "idle.pids");
    await writeFile(join(root, "probe.idle"), "const value = 1;\n");
    const service = createService(
      [
        fixtureProvider({
          id: "fixture-idle",
          languageId: "fixture-idle",
          extension: ".idle",
          env: { LSP_FIXTURE_PID_FILE: pidFile },
        }),
      ],
      {
        requestTimeoutMs: 2_000,
        initializeTimeoutMs: 2_000,
        idleTimeoutMs: 120,
        idleSweepIntervalMs: 40,
        shutdownTimeoutMs: 300,
        killGraceMs: 300,
      },
    );
    try {
      expect(
        (
          await service.hover(
            { scopeHandle: handle, filePath: "probe.idle" },
            { line: 0, character: 0 },
          )
        )?.contents,
      ).toContain("中文文档");
      const first = (await readPids(pidFile))[0] as number;
      await waitForPidGone(first);
      const second = await service.hover(
        { scopeHandle: handle, filePath: "probe.idle" },
        { line: 0, character: 0 },
      );
      expect(second?.contents).toContain("中文文档");
      const pids = await readPids(pidFile);
      expect(pids).toHaveLength(2);
      expect(pids[1]).not.toBe(pids[0]);
      await service.close();
      await waitForPidGone(pids[1] as number);
    } finally {
      await service.close();
    }
  });
});

it("插件注册只读 Lsp 工具与 Code 模式提示段", async () => {
  const kernel = composeFixtureKernel({ providers: [] });
  try {
    const tool = kernel.get("tools").get("Lsp");
    expect(tool).toBeDefined();
    expect(tool?.scope).toBe("code");
    expect(tool?.access).toBe("read");
    const prompt = await kernel.get("systemPrompt").compose({
      preset: "code",
    });
    expect(prompt).toContain("代码智能（Lsp）");
    const designPrompt = await kernel.get("systemPrompt").compose({
      preset: "design",
    });
    expect(designPrompt).toBe("");
    const capability = kernel
      .get("capabilities")
      .get<LspService>(LSP_SERVICE_CAPABILITY, LSP_STDIO_SERVICE_ID);
    expect(capability).toBeDefined();
    expect(typeof capability?.close).toBe("function");
  } finally {
    await kernel.dispose();
  }
});

/** 引擎上下文替身：只维护消息数组与 append 记录，不请求模型。 */
function fakeEngineContext() {
  const messages: Array<{
    role: string;
    id?: string;
    content: unknown;
  }> = [];
  const appended: Array<{ role: string; id?: string; content: unknown }> = [];
  const context = {
    threadId: "thread-lsp",
    instanceId: INSTANCE_ID,
    messages,
    append: async (event: {
      type: "system_note";
      payload: { role: "user"; id?: string; content: unknown };
    }) => {
      appended.push(event.payload);
      messages.push(event.payload);
    },
    emit: () => {},
    complete: async () => {
      throw new Error("自动诊断测试不请求模型。");
    },
    eventStore: {} as unknown as EngineRunContext["eventStore"],
    llm: {} as unknown as EngineRunContext["llm"],
  } as unknown as EngineRunContext;
  return { context, appended };
}

it("写文件后自动拉取诊断并注入上下文，修复后诊断清零不再注入", async () => {
  await withWorkspace(async ({ handle, root }) => {
    const kernel = composeFixtureKernel({
      providers: [
        fixtureProvider({
          id: "kfw-auto-diag",
          languageId: "kfw",
          extension: ".kfw",
        }),
      ],
      timings: {
        requestTimeoutMs: 5_000,
        initializeTimeoutMs: 5_000,
        diagnosticsWaitMs: 3_000,
        idleTimeoutMs: 120,
        idleSweepIntervalMs: 40,
        shutdownTimeoutMs: 300,
        killGraceMs: 300,
      },
    });
    await writeFile(join(root, "src", "auto.kfw"), "const VALUE = 1;\n");
    try {
      const extension = kernel
        .get("capabilities")
        .require<AgentRunExtension>(
          "agent-run-extension",
          "lsp:auto-diagnostics",
        );
      const built = extension.createEngineExtension?.(
        {},
        {
          registry: kernel.get("tools"),
          resolution: {
            preset: "code",
            scopeHandle: handle,
            backendFactory: () => handle.backend,
          },
          execution: {
            scopeHandle: handle,
            runId: "run-lsp-auto",
            signal: AbortSignal.timeout(30_000),
          },
        },
        {
          resolveInvocation: async () => {
            throw new Error("测试不切换模型。");
          },
        },
      );
      expect(built?.plugin).toBeDefined();
      const plugin = built?.plugin;
      if (!plugin) throw new Error("自动诊断引擎插件未创建。");

      // 真实文件写工具（与 Code 模式同一套实现）写入含类型错误的文件。
      const tools = createCodeFileTools({
        backend: handle.backend,
        modelCapabilities: { image: false, pdf: false },
      });
      const writeTool = tools.find((definition) => definition.name === "Write");
      const readTool = tools.find((definition) => definition.name === "Read");
      if (!writeTool || !readTool) throw new Error("缺少 Read/Write 工具。");
      // 覆盖写入前必须先完整读一次（与 Code 模式同一套观察版本护栏）。
      await readTool.execute(
        { file_path: "src/auto.kfw" },
        { scopeHandle: handle, signal: AbortSignal.timeout(10_000) },
      );
      const broken = 'const BAD_TYPE = "text";\n';
      const writeArgs = { file_path: "src/auto.kfw", content: broken };
      const writeResult = (await writeTool.execute(writeArgs, {
        scopeHandle: handle,
        signal: AbortSignal.timeout(10_000),
      })) as EngineToolResult | unknown;
      expect(writeResult).toBeTruthy();
      const { context, appended } = fakeEngineContext();
      await plugin.afterToolCall?.(
        {
          type: "toolCall",
          id: "call-write",
          name: "Write",
          arguments: writeArgs,
        },
        { content: "已更新 src/auto.kfw" },
        context,
      );
      const request = { systemPrompt: "", messages: context.messages };
      await plugin.beforeModelRequest?.(request, context);
      expect(appended).toHaveLength(1);
      expect(String(appended[0]?.content)).toContain("src/auto.kfw:1");
      expect(String(appended[0]?.content)).toContain("错误");
      expect(String(appended[0]?.content)).toContain("类型不匹配");

      // 修好同一个文件：下一次请求前没有新的错误/警告，不再注入。
      const fixedArgs = {
        file_path: "src/auto.kfw",
        content: "const VALUE = 2;\n",
      };
      await readTool.execute(
        { file_path: "src/auto.kfw" },
        { scopeHandle: handle, signal: AbortSignal.timeout(10_000) },
      );
      await writeTool.execute(fixedArgs, {
        scopeHandle: handle,
        signal: AbortSignal.timeout(10_000),
      });
      await plugin.afterToolCall?.(
        {
          type: "toolCall",
          id: "call-fix",
          name: "Write",
          arguments: fixedArgs,
        },
        { content: "已更新 src/auto.kfw" },
        context,
      );
      await plugin.beforeModelRequest?.(request, context);
      expect(appended).toHaveLength(1);
    } finally {
      await kernel.dispose();
    }
  });
});

it("自动诊断按 run 隔离：消费后清空、run 结束清空、单 run 有上限", () => {
  const inbox = createLspDiagnosticsInbox();
  inbox.record({
    runId: "run-a",
    filePaths: ["src/a.kfw", "src/b.kfw"],
    toolName: "Write",
  });
  inbox.record({ runId: "run-b", filePaths: ["src/c.kfw"], toolName: "Edit" });
  expect(inbox.pendingRuns()).toBe(2);
  expect(inbox.take("run-a", 1)).toEqual([
    {
      filePath: "src/a.kfw",
      toolName: "Write",
      recordedAt: expect.any(Number),
    },
  ]);
  // 未取走的下一次继续保留；取空即删除该 run 的记录。
  expect(inbox.take("run-a", 10)).toEqual([
    {
      filePath: "src/b.kfw",
      toolName: "Write",
      recordedAt: expect.any(Number),
    },
  ]);
  expect(inbox.take("run-a", 10)).toEqual([]);
  inbox.clear("run-b");
  expect(inbox.pendingRuns()).toBe(0);

  // 单 run 只保留最近修改的 50 个文件。
  for (let index = 0; index < 60; index += 1)
    inbox.record({
      runId: "run-c",
      filePaths: [`src/file-${index}.kfw`],
      toolName: "Write",
    });
  const kept = inbox.take("run-c", 100);
  expect(kept).toHaveLength(50);
  expect(kept[0]?.filePath).toBe("src/file-10.kfw");
});

it("run 记录上限 128：超出按先进先出淘汰最旧项，新登记把该 run 移到最新位置", () => {
  const inbox = createLspDiagnosticsInbox();
  for (let index = 0; index < 130; index += 1)
    inbox.record({
      runId: `run-${index}`,
      filePaths: [`src/f-${index}.kfw`],
      toolName: "Write",
    });
  expect(inbox.pendingRuns()).toBe(128);
  // 最旧的两个 run 已被淘汰。
  expect(inbox.take("run-0", 10)).toEqual([]);
  expect(inbox.take("run-1", 10)).toEqual([]);
  // 重新登记已有 run 会把该 run 排到最后，不提前淘汰自己。
  inbox.record({
    runId: "run-2",
    filePaths: ["src/again.kfw"],
    toolName: "Edit",
  });
  inbox.record({
    runId: "run-130",
    filePaths: ["src/new.kfw"],
    toolName: "Write",
  });
  expect(inbox.pendingRuns()).toBe(128);
  expect(inbox.take("run-3", 10)).toEqual([]);
  expect(inbox.take("run-2", 10)).toHaveLength(2);
});

it("写工具参数 → 待诊断路径：Write/Edit 取 file_path，ApplyPatch 只取 Update/Add 文件头", () => {
  expect(writtenFilePaths("Write", { file_path: "src/a.ts" })).toEqual([
    "src/a.ts",
  ]);
  expect(writtenFilePaths("Edit", { file_path: "src/b.ts" })).toEqual([
    "src/b.ts",
  ]);
  expect(
    writtenFilePaths("ApplyPatch", {
      patch_text:
        "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** Add File: src/c.ts\n+新文件\n*** Delete File: src/old.ts\n*** End Patch",
    }),
  ).toEqual(["src/a.ts", "src/c.ts"]);
  // 其它工具与缺参不产生待诊断路径。
  expect(writtenFilePaths("Read", { file_path: "src/a.ts" })).toEqual([]);
  expect(writtenFilePaths("Write", {})).toEqual([]);
});

it("诊断块只保留错误与警告，并受字符上限约束", () => {
  const make = (
    severity: number,
    severityName: string,
    message: string,
    line = 0,
  ) => ({
    uri: "file:///work/src/a.ts",
    range: {
      start: { line, character: 0 },
      end: { line, character: 1 },
    },
    severity,
    severityName,
    message,
    source: "fixture",
    code: "bad_type",
  });
  const limits = resolveAutoDiagnosticsLimits();
  // 只有信息与提示：不注入任何内容。
  expect(
    formatAutomaticDiagnostics({
      limits,
      files: [
        {
          filePath: "src/a.ts",
          diagnostics: [make(3, "信息", "说明"), make(4, "提示", "建议")],
        },
      ],
    }),
  ).toBeNull();
  const block = formatAutomaticDiagnostics({
    limits,
    files: [
      {
        filePath: "src/a.ts",
        diagnostics: [
          make(1, "错误", "类型不匹配"),
          make(2, "警告", "未使用变量"),
        ],
      },
    ],
  });
  expect(block).toContain("src/a.ts:1:1 错误：类型不匹配");
  expect(block).toContain("src/a.ts:1:1 警告：未使用变量");
  expect(block).toContain("</lsp-diagnostics>");

  // 极小预算：要么给出放得下的块，要么不注入（不能撑爆上下文）。
  const tight = resolveAutoDiagnosticsLimits({ maxChars: 160 });
  const many = Array.from({ length: 40 }, (_item, index) =>
    make(1, "错误", `第 ${index} 条很长很长的诊断消息，带源与代码后缀`),
  );
  const truncated = formatAutomaticDiagnostics({
    limits: tight,
    files: [{ filePath: "src/many.ts", diagnostics: many }],
  });
  expect(truncated === null || truncated.length <= 160).toBe(true);
});

it("canUseWorkspaceBin 在 plan 或只读沙箱的任一条件下返回 false，普通写入模式返回 true", () => {
  const makeScope = (sandboxMode: "read-only" | "workspace-write") =>
    ({
      describe: () => ({ sandboxMode }),
    }) as never;

  expect(
    canUseWorkspaceBin({
      executionMode: "plan",
      scopeHandle: makeScope("workspace-write"),
    }),
  ).toBe(false);
  expect(
    canUseWorkspaceBin({
      approvedExecutionMode: "plan",
      scopeHandle: makeScope("workspace-write"),
    }),
  ).toBe(false);
  expect(
    canUseWorkspaceBin({
      codeApproval: { ceiling: "plan" },
      scopeHandle: makeScope("workspace-write"),
    } as never),
  ).toBe(false);
  expect(
    canUseWorkspaceBin({
      executionMode: "agent",
      scopeHandle: makeScope("read-only"),
    }),
  ).toBe(false);
  expect(
    canUseWorkspaceBin({
      executionMode: "agent",
      approvedExecutionMode: "agent",
      codeApproval: { ceiling: "agent" },
      scopeHandle: makeScope("workspace-write"),
    } as never),
  ).toBe(true);
});
