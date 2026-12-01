/**
 * 真实 stdio LSP 测试服务器：按 `Content-Length` 字节分帧读写 JSON-RPC 2.0。
 * 由 `lsp.test.ts` 经 `child_process.spawn` 启动，覆盖客户端的分帧、握手、
 * 文档同步、六种查询、诊断推送、超时、进程退出与关闭回收。
 *
 * 行为用环境变量切换：
 * - LSP_FIXTURE_CHUNKED=1：每个响应帧分成三段写出，切点可能位于多字节字符内部；
 * - LSP_FIXTURE_COMBINE=1：诊断推送与日志通知放在同一次 write 中（验证粘包）；
 * - LSP_FIXTURE_HANG=1：带 id 的 textDocument 请求不响应（验证请求超时）；
 * - LSP_FIXTURE_DELAY_HOVER=1：悬停响应延迟 40ms（验证并发请求按 id 匹配）；
 * - LSP_FIXTURE_CRASH_ONCE_FILE=<路径>：首次启动写标记，首个查询请求时退出；
 *   第二个进程看到标记后正常响应（验证进程退出后的会话重建）；
 * - LSP_FIXTURE_IGNORE_SHUTDOWN=1：忽略 shutdown/exit/SIGTERM（验证强制回收）；
 * - LSP_FIXTURE_STALL_STDIN=1：收到 initialized 后不再读取 stdin（验证关闭不阻塞）；
 * - LSP_FIXTURE_NO_DIAGNOSTICS=1：不推送 publishDiagnostics；
 * - LSP_FIXTURE_SPAWN_HELPER=1：再派生一个长期运行的 helper（验证按进程组回收）；
 * - LSP_FIXTURE_PID_FILE / LSP_FIXTURE_HELPER_PID_FILE：追加进程 id；
 * - LSP_FIXTURE_SYNC_FILE：追加 didOpen/didChange 的真实文档快照；
 * - LSP_FIXTURE_EXIT_MARKER：追加 SHUTDOWN/EXIT/TERM 生命周期事件。
 */

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const chunked = process.env.LSP_FIXTURE_CHUNKED === "1";
const combine = process.env.LSP_FIXTURE_COMBINE === "1";
const hang = process.env.LSP_FIXTURE_HANG === "1";
const noDiagnostics = process.env.LSP_FIXTURE_NO_DIAGNOSTICS === "1";
const ignoreShutdown = process.env.LSP_FIXTURE_IGNORE_SHUTDOWN === "1";
const stallStdin = process.env.LSP_FIXTURE_STALL_STDIN === "1";
const pidFile = process.env.LSP_FIXTURE_PID_FILE;
const helperPidFile = process.env.LSP_FIXTURE_HELPER_PID_FILE;
const syncFile = process.env.LSP_FIXTURE_SYNC_FILE;
const exitMarker = process.env.LSP_FIXTURE_EXIT_MARKER;
const crashOnceFile = process.env.LSP_FIXTURE_CRASH_ONCE_FILE;

let crashNextTextDocumentRequest = false;
if (crashOnceFile !== undefined) {
  if (existsSync(crashOnceFile)) {
    // 第二个进程：标记已存在，正常服务。
  } else {
    writeFileSync(crashOnceFile, "crash-on-first-query\n");
    crashNextTextDocumentRequest = true;
  }
}

if (pidFile !== undefined) appendFileSync(pidFile, `${process.pid}\n`);

const helpers = [];
if (process.env.LSP_FIXTURE_SPAWN_HELPER === "1") {
  const helper = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    {
      stdio: "ignore",
    },
  );
  helpers.push(helper);
  if (helperPidFile !== undefined && helper.pid !== undefined)
    appendFileSync(helperPidFile, `${helper.pid}\n`);
}

process.on("SIGTERM", () => {
  mark("TERM");
  if (!ignoreShutdown) process.exit(0);
});

function mark(event) {
  if (exitMarker !== undefined) appendFileSync(exitMarker, `${event}\n`);
}

const documents = new Map();
let workspaceRoot = process.cwd();

let inputBuffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  for (;;) {
    const separator = inputBuffer.indexOf("\r\n\r\n");
    if (separator < 0) return;
    const header = inputBuffer.toString("ascii", 0, separator);
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) {
      inputBuffer = inputBuffer.subarray(separator + 4);
      continue;
    }
    const length = Number(match[1]);
    const bodyStart = separator + 4;
    if (inputBuffer.length < bodyStart + length) return;
    const body = inputBuffer.toString("utf8", bodyStart, bodyStart + length);
    inputBuffer = inputBuffer.subarray(bodyStart + length);
    handleMessage(JSON.parse(body));
  }
});

function encodeMessage(message) {
  const body = Buffer.from(
    JSON.stringify({ jsonrpc: "2.0", ...message }),
    "utf8",
  );
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
    body,
  ]);
}

/** 所有写出串行执行：分帧模式下多个帧交错写出会破坏帧边界。 */
let writeChain = Promise.resolve();
function queueFrames(frames, singleWrite = false) {
  if (!chunked) {
    if (singleWrite) process.stdout.write(Buffer.concat(frames));
    else for (const frame of frames) process.stdout.write(frame);
    return;
  }
  writeChain = writeChain.then(async () => {
    for (const frame of frames) {
      const first = Math.max(1, Math.floor(frame.length / 3));
      const second = Math.max(first + 1, Math.floor((frame.length * 2) / 3));
      process.stdout.write(frame.subarray(0, first));
      await delay(0);
      process.stdout.write(frame.subarray(first, second));
      await delay(0);
      process.stdout.write(frame.subarray(second));
      await delay(0);
    }
  });
}

/** 停止读取 stdin：后续写入不会再被消费（验证 close() 不等待 drain）。 */
function stallInput() {
  process.stdin.pause();
  process.stdin.removeAllListeners("data");
  // 不再读 stdin 后需要别的活动句柄，否则进程会自行退出。
  setInterval(() => {}, 1000);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function send(message) {
  queueFrames([encodeMessage(message)]);
}

function handleMessage(message) {
  const { id, method, params } = message;
  if (method === undefined) return;
  if (method === "initialize") {
    const folder = Array.isArray(params?.workspaceFolders)
      ? params.workspaceFolders[0]
      : undefined;
    if (typeof folder?.uri === "string") {
      workspaceRoot = fileURLToPath(folder.uri);
    }
    send({
      id,
      result: {
        capabilities: {
          positionEncoding: "utf-16",
          textDocumentSync: { openClose: true, change: 1 },
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
        },
        serverInfo: { name: "kfw-lsp-fixture", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "initialized") {
    if (stallStdin) stallInput();
    return;
  }
  if (method === "shutdown") {
    if (ignoreShutdown) return;
    mark("SHUTDOWN");
    send({ id, result: null });
    return;
  }
  if (method === "exit") {
    if (ignoreShutdown) return;
    mark("EXIT");
    process.exit(0);
  }
  if (method === "textDocument/didOpen") {
    const document = params?.textDocument;
    if (!document) return;
    documents.set(document.uri, document.text);
    recordSync({
      type: "open",
      uri: document.uri,
      languageId: document.languageId,
      version: document.version,
      text: document.text,
    });
    scheduleDiagnostics(document.uri, document.text, document.version);
    return;
  }
  if (method === "textDocument/didChange") {
    const document = params?.textDocument;
    const change = params?.contentChanges?.[0];
    if (!document || typeof change?.text !== "string") return;
    documents.set(document.uri, change.text);
    recordSync({
      type: "change",
      uri: document.uri,
      version: document.version,
      text: change.text,
    });
    scheduleDiagnostics(document.uri, change.text, document.version);
    return;
  }
  if (method === "textDocument/didClose") {
    const uri = params?.textDocument?.uri;
    if (typeof uri === "string") documents.delete(uri);
    return;
  }
  if (id === undefined) return;
  if (crashNextTextDocumentRequest && method.startsWith("textDocument/")) {
    crashNextTextDocumentRequest = false;
    process.exit(1);
  }
  if (hang && method.startsWith("textDocument/")) return;
  if (method === "textDocument/definition") {
    send({ id, result: [definitionLocation(), definitionLink()] });
    return;
  }
  if (method === "textDocument/references") {
    send({ id, result: references() });
    return;
  }
  if (method === "textDocument/hover") {
    const reply = {
      id,
      result: {
        contents: {
          kind: "markdown",
          value:
            "```ts\nhandleRequest(input: string): Promise<Response>\n```\n\n中文文档：处理请求并返回响应，支持 UTF-8 多字节内容。",
        },
        range: {
          start: { line: 0, character: 4 },
          end: { line: 0, character: 17 },
        },
      },
    };
    // 延迟悬停响应，配合补丁测试客户端的并发 id 匹配（符号响应先返回）。
    if (process.env.LSP_FIXTURE_DELAY_HOVER === "1")
      setTimeout(() => send(reply), 40);
    else send(reply);
    return;
  }
  if (method === "textDocument/documentSymbol") {
    send({
      id,
      result: [
        {
          name: "中文符号示例",
          kind: 5,
          range: {
            start: { line: 0, character: 0 },
            end: { line: 10, character: 0 },
          },
          selectionRange: {
            start: { line: 0, character: 6 },
            end: { line: 0, character: 12 },
          },
          children: [
            {
              name: "handleRequest",
              kind: 12,
              range: {
                start: { line: 1, character: 2 },
                end: { line: 3, character: 3 },
              },
              selectionRange: {
                start: { line: 1, character: 2 },
                end: { line: 1, character: 15 },
              },
              children: [],
            },
          ],
        },
      ],
    });
    return;
  }
  if (method === "workspace/symbol") {
    const query = typeof params?.query === "string" ? params.query : "";
    send({
      id,
      result: [
        {
          name: `命中-${query}`,
          kind: 12,
          location: {
            uri: fileUri("src/workspace-symbol.kfw"),
            range: {
              start: { line: 4, character: 2 },
              end: { line: 4, character: 20 },
            },
          },
        },
        {
          name: `类-${query}`,
          kind: 5,
          containerName: "模块",
          location: {
            uri: fileUri("src/workspace-class.kfw"),
            range: {
              start: { line: 8, character: 0 },
              end: { line: 8, character: 12 },
            },
          },
        },
      ],
    });
    return;
  }
  // 未知请求：明确返回 JSON-RPC 错误，避免测试服务器静默挂起。
  send({ id, error: { code: -32601, message: `fixture 不支持 ${method}` } });
}

function fileUri(relativePath) {
  return pathToFileURL(join(workspaceRoot, relativePath)).href;
}

function definitionLocation() {
  return {
    uri: fileUri("src/target.kfw"),
    range: {
      start: { line: 0, character: 0 },
      end: { line: 0, character: 12 },
    },
  };
}

function definitionLink() {
  return {
    targetUri: fileUri("src/link-target.kfw"),
    targetRange: {
      start: { line: 2, character: 0 },
      end: { line: 4, character: 0 },
    },
    targetSelectionRange: {
      start: { line: 2, character: 3 },
      end: { line: 2, character: 9 },
    },
  };
}

function references() {
  return [
    {
      uri: fileUri("src/current.kfw"),
      range: {
        start: { line: 1, character: 0 },
        end: { line: 1, character: 8 },
      },
    },
    {
      uri: fileUri("src/reference.kfw"),
      range: {
        start: { line: 12, character: 4 },
        end: { line: 12, character: 12 },
      },
    },
  ];
}

function recordSync(entry) {
  if (syncFile !== undefined)
    appendFileSync(syncFile, `${JSON.stringify(entry)}\n`);
}

function scheduleDiagnostics(uri, text, version) {
  if (noDiagnostics) return;
  setTimeout(() => {
    const diagnosticMessage = {
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        version,
        diagnostics: analyze(text),
      },
    };
    if (combine) {
      // 一次 write 写出两条完整消息，验证客户端能处理粘包。
      queueFrames(
        [
          encodeMessage(diagnosticMessage),
          encodeMessage({
            method: "window/logMessage",
            params: { type: 3, message: "fixture 诊断已推送" },
          }),
        ],
        true,
      );
      return;
    }
    send(diagnosticMessage);
  }, 5);
}

function analyze(text) {
  const diagnostics = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const badType = line.indexOf("BAD_TYPE");
    if (badType >= 0) {
      diagnostics.push({
        range: {
          start: { line: index, character: badType },
          end: { line: index, character: badType + "BAD_TYPE".length },
        },
        severity: 1,
        code: "bad_type",
        source: "kfw-lsp-fixture",
        message: "类型不匹配：字符串不能赋给数字。",
      });
    }
    const todo = line.indexOf("TODO_LSP");
    if (todo >= 0) {
      diagnostics.push({
        range: {
          start: { line: index, character: todo },
          end: { line: index, character: todo + "TODO_LSP".length },
        },
        severity: 2,
        source: "kfw-lsp-fixture",
        message: "这里有一个待办事项。",
      });
    }
  }
  return diagnostics;
}

process.stdin.resume();
