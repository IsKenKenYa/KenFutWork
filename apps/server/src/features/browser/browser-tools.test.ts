import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import { loadServerEnv } from "../../config/env.js";
import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import type { StoredExecutionScope } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createBrowserPlugin } from "./plugin.js";

/**
 * 开发者工具数据给 agent 读的两个工具（`browser_console` / `browser_network`）。
 *
 * 这里锁三件事：① **门控**（「允许 AI 读取开发者工具数据」关掉时如实拒绝、指路，不静默给空结果）；
 * ② 过滤与条数（level / filter / limit / since）；③ 没有数据时说清楚「是这一页没输出」而不是
 * 让人以为工具坏了。
 */
function buildPluginTools(options: {
  devtoolsRead?: boolean;
  browserControl?: boolean;
  /** 「允许 AI 在页面执行脚本」（browser_eval 的门；默认关）。 */
  evalEnabled?: boolean;
  /** 页面内执行脚本的替身返回（缺省成功回 42）。 */
  evalResult?:
    | { ok: true; value: unknown; type: string }
    | { ok: false; error: string };
  messages?: Array<{
    seq: number;
    level: "log" | "info" | "warn" | "error";
    text: string;
    at: string;
    source: "console" | "exception" | "log" | "input";
  }>;
  /** 网络请求替身（形状与 network-log 的 NetworkRequest 一致，字段可缺）。 */
  requests?: ReadonlyArray<{
    seq: number;
    method: string;
    url: string;
    type?: string;
    status?: number;
    failed?: string;
    at: string;
    mimeType?: string;
    durationMs?: number;
    requestBody?: string;
    responseBody?: string;
  }>;
  /** 网络安全域名规则的裁决替身（未提供即规则未命中）。 */
  urlPolicy?: (
    url: string,
  ) => { decision: "allow" } | { decision: "deny"; reason: string } | undefined;
}) {
  const tools = new Map<string, ToolDefinition>();
  const cdp = {
    messages: vi.fn(async () => ({
      messages: options.messages ?? [],
      nextSeq: (options.messages ?? []).at(-1)?.seq ?? 0,
    })),
    requests: vi.fn(async () => ({
      // 复制一份：只读元组不能直接当可变数组用（也不需要它可变）
      requests: [...(options.requests ?? [])],
      nextSeq: 9,
    })),
    evaluateValue: vi.fn(
      async () =>
        options.evalResult ?? { ok: true as const, value: 42, type: "number" },
    ),
    click: vi.fn(async () => undefined),
    type: vi.fn(async () => undefined),
    key: vi.fn(async () => undefined),
    scroll: vi.fn(async () => ({
      scrollX: 0,
      scrollY: 400,
      detail: "已向 down 滚动 400px（当前位置 0, 400）",
    })),
    hover: vi.fn(async () => ({ x: 100, y: 200 })),
    wait: vi.fn(async () => ({
      waitedMs: 120,
      detail: "已等到元素 #ready 出现（耗时 120ms）",
    })),
    upload: vi.fn(async (input: { selector?: string; files: string[] }) => ({
      selector: input.selector ?? 'input[type="file"]',
      files: input.files,
    })),
    pageSummary: vi.fn(async () => ({
      url: "https://example.com/form",
      title: "表单页",
    })),
    discoverDebugBrowsers: vi.fn(async () => ({
      endpoint: "http://127.0.0.1:9222",
      port: 9222,
      version: {
        browser: "Chrome/146",
        protocolVersion: "1.3",
        webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/1",
      },
      targets: [
        {
          id: "T-LOGIN",
          type: "page",
          title: "已登录页面",
          url: "https://example.com/home",
        },
      ],
    })),
    attach: vi.fn(async () => ({
      status: "connected" as const,
      browser: "Chrome/146",
      port: 9222,
      tabs: 1,
      currentUrl: "https://example.com/home",
      owned: false,
      headless: false,
    })),
  };
  const services = new Map<string, unknown>();
  // 插件挂载时注册浏览器提示段；这里只要一个能接收注册的替身。
  services.set("systemPrompt", { register: () => () => {} });
  const settings = {
    browserControlEnabled: options.browserControl ?? true,
    browserDevtoolsReadEnabled: options.devtoolsRead ?? true,
    browserAutoScreenshot: false,
    browserEvalEnabled: options.evalEnabled ?? false,
  };
  const ctx = {
    env: loadServerEnv({
      desktopDataDir: join(tmpdir(), "kfw-browser-tools-test"),
    }),
    register(key: string, factory: () => unknown) {
      services.set(key, factory());
    },
    get(key: string) {
      if (key === "tools") {
        return {
          register(tool: ToolDefinition) {
            tools.set(tool.name, tool);
            return () => tools.delete(tool.name);
          },
        };
      }
      const value = services.get(key);
      if (value === undefined) throw new Error(`没有提供 ${key}`);
      return value;
    },
    tryGet(key: string) {
      if (key === "permissions")
        return {
          getSettings: () => settings,
          checkUrlPolicy: (url: string) => options.urlPolicy?.(url),
        };
      return services.get(key);
    },
    effect: () => undefined,
    on: () => () => {},
  };
  createBrowserPlugin().apply(ctx as never);
  // 插件自己会注册 browser 服务（内部建的是真会话）：这里按 kernel 的「overrides 优先」口径
  // 换成替身，工具从 ctx.get("browser") 取的就是它
  services.set("browser", { cdp });
  return { tools, cdp, settings };
}

const call = (
  tools: Map<string, ToolDefinition>,
  name: string,
  args = {},
  execCtx: ToolExecutionContext = {},
) => {
  const tool = tools.get(name);
  if (!tool) throw new Error(`没有注册 ${name}`);
  return tool.execute(args, execCtx);
};

const SAMPLE = [
  {
    seq: 1,
    level: "log" as const,
    text: "你好",
    at: "2026-09-18T00:00:01.000Z",
    source: "console" as const,
  },
  {
    seq: 2,
    level: "warn" as const,
    text: "注意",
    at: "2026-09-18T00:00:02.000Z",
    source: "console" as const,
  },
  {
    seq: 3,
    level: "error" as const,
    text: "ReferenceError: nope",
    at: "2026-09-18T00:00:03.000Z",
    source: "exception" as const,
  },
];

describe("browser_console", () => {
  it("默认给全部；带 level=error 只给错误；带 level=warn 给 warn + error（含更严重的）", async () => {
    const { tools } = buildPluginTools({ messages: SAMPLE });
    const all = (await call(tools, "browser_console")) as {
      messages: Array<{ level: string }>;
      nextSeq: number;
    };
    expect(all.messages.map((m) => m.level)).toEqual(["log", "warn", "error"]);
    expect(all.nextSeq).toBe(3);

    const errors = (await call(tools, "browser_console", {
      level: "error",
    })) as {
      messages: Array<{ text: string }>;
    };
    expect(errors.messages.map((m) => m.text)).toEqual([
      "ReferenceError: nope",
    ]);

    const warns = (await call(tools, "browser_console", { level: "warn" })) as {
      messages: Array<{ level: string }>;
    };
    expect(warns.messages.map((m) => m.level)).toEqual(["warn", "error"]);
  });

  it("limit 取**最后** N 条（最近的更重要）", async () => {
    const { tools } = buildPluginTools({ messages: SAMPLE });
    const limited = (await call(tools, "browser_console", { limit: 2 })) as {
      messages: Array<{ text: string }>;
    };
    expect(limited.messages.map((m) => m.text)).toEqual([
      "注意",
      "ReferenceError: nope",
    ]);
  });

  it("since 透给会话（只看新增）；没有新消息时说清楚", async () => {
    const { tools, cdp } = buildPluginTools({ messages: [] });
    const result = (await call(tools, "browser_console", { since: 12 })) as {
      messages: unknown[];
      note?: string;
    };
    expect(cdp.messages).toHaveBeenCalledWith(12);
    expect(result.messages).toEqual([]);
    expect(result.note).toContain("没有新的控制台输出");
  });

  it("开关关掉：**如实拒绝**并指路（不返回空结果冒充「页面没问题」）", async () => {
    const { tools, cdp } = buildPluginTools({ devtoolsRead: false });
    await expect(call(tools, "browser_console")).rejects.toThrow(
      /允许 AI 读取开发者工具数据/,
    );
    expect(cdp.messages).not.toHaveBeenCalled();
  });

  it("浏览器控制关掉：先被控制门拦下（两条门各说各的原因）", async () => {
    const { tools } = buildPluginTools({ browserControl: false });
    await expect(call(tools, "browser_console")).rejects.toThrow(
      /浏览器控制未开启/,
    );
  });
});

describe("browser_network", () => {
  // as const：下标取到的就是这一条（不开 noUncheckedIndexedAccess 的 undefined 分支）
  const REQUESTS = [
    { seq: 1, method: "GET", url: "https://a.com/ok", status: 200, at: "t" },
    {
      seq: 2,
      method: "POST",
      url: "https://a.com/boom",
      status: 500,
      at: "t",
    },
    {
      seq: 3,
      method: "GET",
      url: "https://a.com/dead",
      failed: "ERR_CONNECTION_REFUSED",
      at: "t",
    },
    { seq: 4, method: "GET", url: "https://a.com/pending", at: "t" },
  ] as const;

  it("默认给全部（含进行中的）；filter=failed 只给失败与 4xx/5xx", async () => {
    const { tools } = buildPluginTools({ requests: REQUESTS });
    const all = (await call(tools, "browser_network")) as {
      requests: Array<{ url: string }>;
      nextSeq: number;
    };
    expect(all.requests).toHaveLength(4);
    expect(all.nextSeq).toBe(9);

    const failed = (await call(tools, "browser_network", {
      filter: "failed",
    })) as { requests: Array<{ url: string }> };
    expect(failed.requests.map((entry) => entry.url)).toEqual([
      "https://a.com/boom",
      "https://a.com/dead",
    ]);
  });

  it("没有失败请求时说清楚（而不是让人以为工具坏了）", async () => {
    const { tools } = buildPluginTools({ requests: [REQUESTS[0]] });
    const result = (await call(tools, "browser_network", {
      filter: "failed",
    })) as { requests: unknown[]; note?: string };
    expect(result.requests).toEqual([]);
    expect(result.note).toContain("没有失败");
  });

  it("开关关掉：同样如实拒绝", async () => {
    const { tools, cdp } = buildPluginTools({
      devtoolsRead: false,
      requests: REQUESTS,
    });
    await expect(call(tools, "browser_network")).rejects.toThrow(
      /允许 AI 读取开发者工具数据/,
    );
    expect(cdp.requests).not.toHaveBeenCalled();
  });

  it("耗时与响应 MIME 默认就带（判「慢在哪 / 回来的是什么」）", async () => {
    const { tools } = buildPluginTools({
      requests: [
        {
          seq: 1,
          method: "POST",
          url: "https://a.com/api",
          status: 200,
          at: "t",
          mimeType: "application/json",
          durationMs: 132,
        },
      ],
    });
    const result = (await call(tools, "browser_network")) as {
      requests: Array<Record<string, unknown>>;
    };
    expect(result.requests[0]).toMatchObject({
      mimeType: "application/json",
      durationMs: 132,
    });
  });

  it("请求体/响应体默认不带（结果保持紧凑），bodies=true 才带上", async () => {
    const { tools } = buildPluginTools({
      requests: [
        {
          seq: 1,
          method: "POST",
          url: "https://a.com/api",
          status: 200,
          at: "t",
          mimeType: "application/json",
          requestBody: '{"a":1}',
          responseBody: '{"ok":true}',
        },
      ],
    });
    const compact = (await call(tools, "browser_network")) as {
      requests: Array<Record<string, unknown>>;
    };
    expect(compact.requests[0]).not.toHaveProperty("requestBody");
    expect(compact.requests[0]).not.toHaveProperty("responseBody");

    const withBodies = (await call(tools, "browser_network", {
      bodies: true,
    })) as { requests: Array<Record<string, unknown>> };
    expect(withBodies.requests[0]).toMatchObject({
      requestBody: '{"a":1}',
      responseBody: '{"ok":true}',
    });
  });
});

/**
 * `browser_eval`：在页面里执行任意 JS（默认**关**，设置 → 浏览器显式打开）。
 * 门控必须如实拒绝并指路；执行本身把「值 / 类型」与「抛错文本」分开回，
 * 不把页面里的异常伪装成工具失败（模型要能看到真实报错原文）。
 */
describe("browser_eval", () => {
  it("默认关：如实拒绝并指路，不执行任何脚本", async () => {
    const { tools, cdp } = buildPluginTools({ evalEnabled: false });
    await expect(
      call(tools, "browser_eval", { expression: "1 + 1" }),
    ).rejects.toThrow(/允许 AI 在页面执行脚本/);
    expect(cdp.evaluateValue).not.toHaveBeenCalled();
  });

  it("浏览器控制关掉：先被控制门拦下", async () => {
    const { tools } = buildPluginTools({
      browserControl: false,
      evalEnabled: true,
    });
    await expect(
      call(tools, "browser_eval", { expression: "1 + 1" }),
    ).rejects.toThrow(/浏览器控制未开启/);
  });

  it("打开后：透传表达式，回「值 + 类型」", async () => {
    const { tools, cdp } = buildPluginTools({ evalEnabled: true });
    const result = (await call(tools, "browser_eval", {
      expression: "document.title",
    })) as { ok: boolean; type?: string; value?: unknown };
    expect(cdp.evaluateValue).toHaveBeenCalledWith("document.title");
    expect(result).toMatchObject({ ok: true, type: "number", value: 42 });
  });

  it("页面里抛错：回错误文本（ok=false），不伪装成工具失败", async () => {
    const { tools } = buildPluginTools({
      evalEnabled: true,
      evalResult: { ok: false, error: "ReferenceError: nope" },
    });
    const result = (await call(tools, "browser_eval", {
      expression: "nope()",
    })) as { ok: boolean; error?: string };
    expect(result.ok).toBe(false);
    expect(result.error).toContain("ReferenceError");
  });

  it("空表达式：拒绝并说明需要 expression", async () => {
    const { tools, cdp } = buildPluginTools({ evalEnabled: true });
    await expect(
      call(tools, "browser_eval", { expression: "   " }),
    ).rejects.toThrow(/需要 expression/);
    expect(cdp.evaluateValue).not.toHaveBeenCalled();
  });
});

describe("browser_act 高频动作面与上传安全红线", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup();
    }
  });

  async function createTaskScope() {
    const baseDir = await mkdtemp(join(tmpdir(), "kfw-browser-upload-"));
    cleanups.push(() => rm(baseDir, { recursive: true, force: true }));
    const workDir = join(baseDir, "work");
    const outsideDir = join(baseDir, "outside");
    await mkdir(workDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const root = await realpath(workDir);
    const outside = await realpath(outsideDir);
    const stored: StoredExecutionScope = {
      preset: "code",
      state: "ready",
      branchGeneration: 1,
      scope: {
        instanceId: "00000000-0000-4000-8000-000000000001",
        projectId: "00000000-0000-4000-8000-000000000002",
        taskId: "00000000-0000-4000-8000-000000000003",
        generation: 1,
        rootDirectory: root,
        additionalDirectories: [],
        sandboxMode: "workspace-write",
      },
    };
    const scopes = createExecutionScopes({
      repository: { load: async () => structuredClone(stored) },
      localInstance: createRuntimeTestInstance(stored.scope.instanceId),
    });
    const scopeHandle = await scopes.openTask(
      { instanceId: stored.scope.instanceId, accessClientId: null },
      stored.scope.taskId,
    );
    return { root, outside, scopeHandle };
  }

  it("scroll / hover / wait / click 均返回页面 URL、标题与执行结果摘要", async () => {
    const { tools, cdp } = buildPluginTools({});

    const scrollRes = (await call(tools, "browser_act", {
      action: "scroll",
      direction: "down",
      amount: 400,
    })) as Record<string, unknown>;
    expect(cdp.scroll).toHaveBeenCalledWith({
      direction: "down",
      amount: 400,
      selector: undefined,
    });
    expect(scrollRes).toMatchObject({
      ok: true,
      action: "scroll",
      url: "https://example.com/form",
      title: "表单页",
    });
    expect(String(scrollRes.result)).toContain("down");

    const hoverRes = (await call(tools, "browser_act", {
      action: "hover",
      selector: ".menu-btn",
    })) as Record<string, unknown>;
    expect(cdp.hover).toHaveBeenCalledWith({
      selector: ".menu-btn",
      x: undefined,
      y: undefined,
    });
    expect(String(hoverRes.result)).toContain(".menu-btn");

    const waitRes = (await call(tools, "browser_act", {
      action: "wait",
      selector: "#ready",
      ms: 2_000,
    })) as Record<string, unknown>;
    expect(cdp.wait).toHaveBeenCalledWith({
      selector: "#ready",
      text: undefined,
      ms: 2_000,
    });
    expect(String(waitRes.result)).toContain("#ready");
  });

  it("upload：允许上传 Task 授权目录内的普通文件；拒绝无 scopeHandle、越界路径、符号链接逃逸与目录", async () => {
    const { tools, cdp } = buildPluginTools({});
    const { root, outside, scopeHandle } = await createTaskScope();

    const allowedFile = join(root, "avatar.png");
    await writeFile(allowedFile, "png", "utf8");
    const subDir = join(root, "subdir");
    await mkdir(subDir, { recursive: true });
    const secretFile = join(outside, "id_rsa");
    await writeFile(secretFile, "SECRET", "utf8");
    const escapeLink = join(root, "leak.txt");
    await symlink(secretFile, escapeLink);

    // 正常上传相对路径
    const okRes = (await call(
      tools,
      "browser_act",
      {
        action: "upload",
        selector: "#file-input",
        filePath: "avatar.png",
      },
      { scopeHandle },
    )) as Record<string, unknown>;
    expect(cdp.upload).toHaveBeenCalledWith({
      selector: "#file-input",
      files: [allowedFile],
    });
    expect(String(okRes.result)).toContain("上传 1 个文件");

    // 缺少 scopeHandle：直接拒绝
    await expect(
      call(tools, "browser_act", {
        action: "upload",
        filePath: "avatar.png",
      }),
    ).rejects.toThrow(/scopeHandle/);

    // 越界路径（.. 与目录外绝对路径与符号链接）
    await expect(
      call(
        tools,
        "browser_act",
        { action: "upload", filePath: "../outside/id_rsa" },
        { scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);
    await expect(
      call(
        tools,
        "browser_act",
        { action: "upload", filePath: secretFile },
        { scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);
    await expect(
      call(
        tools,
        "browser_act",
        { action: "upload", filePath: "leak.txt" },
        { scopeHandle },
      ),
    ).rejects.toThrow(/授权目录/);

    // 目录与不存在文件
    await expect(
      call(
        tools,
        "browser_act",
        { action: "upload", filePath: "subdir" },
        { scopeHandle },
      ),
    ).rejects.toThrow(/普通文件/);
    await expect(
      call(
        tools,
        "browser_act",
        { action: "upload", filePath: "missing.txt" },
        { scopeHandle },
      ),
    ).rejects.toThrow(/找不到要上传的本地文件/);
  });

  it("browser_attach 支持仅列举标签与附着指定端口浏览器", async () => {
    const { tools, cdp } = buildPluginTools({});

    const listed = (await call(tools, "browser_attach", {
      port: 9222,
      listOnly: true,
    })) as { mode: string; targets: unknown[] };
    expect(cdp.discoverDebugBrowsers).toHaveBeenCalledWith({
      endpoint: undefined,
      port: 9222,
    });
    expect(listed.mode).toBe("list");
    expect(listed.targets).toHaveLength(1);

    const attached = (await call(tools, "browser_attach", {
      port: 9222,
      targetId: "T-LOGIN",
    })) as { mode: string; cdp: { owned: boolean } };
    expect(cdp.attach).toHaveBeenCalledWith({
      endpoint: undefined,
      port: 9222,
      targetId: "T-LOGIN",
      urlMatch: undefined,
    });
    expect(attached.mode).toBe("attach");
    expect(attached.cdp.owned).toBe(false);
  });
});
