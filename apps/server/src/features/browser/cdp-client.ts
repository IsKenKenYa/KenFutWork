import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import WebSocket from "ws";

/**
 * 极简 CDP 客户端（R5-4「连接到 Chrome」+「自动截图」的执行面）。
 *
 * **为什么是 CDP 而不是浏览器扩展**：扩展要用户手动装、还要维护 manifest 与商店分发；
 * 而 Chrome/Edge 自带 `--remote-debugging-port`——用**独立 profile** 启动一个受我们控制的
 * 浏览器实例，就能拿到真实的渲染后 DOM、截图、点击与输入。设置页把这条路径如实写给用户：
 * 连接会**另起一个浏览器实例**（专用 profile，不动你日常那个窗口）。
 *
 * 依赖面：零新增——用 Node 的 `fetch` 打 `/json/version` 拿 WebSocket 地址，用已有依赖
 * `ws` 收发 CDP 消息（CDP 就是 JSON over WS）。
 */

/** 用户本机已打开调试浏览器的默认端口（Chrome/Edge 通用 `--remote-debugging-port=9222`）。 */
export const CDP_ATTACH_DEFAULT_PORT = 9222;
/** 单次页面等待动作上限（毫秒）：防模型传入过大等待时间导致运行无限挂起。 */
export const BROWSER_WAIT_MAX_MS = 30_000;
/** 等待选择器或文本出现时的默认超时（毫秒）。 */
export const BROWSER_WAIT_DEFAULT_MS = 10_000;
/** 节点轮询页面状态的默认间隔（毫秒）。 */
export const BROWSER_WAIT_POLL_MS = 100;

export interface CdpVersion {
  browser: string;
  protocolVersion: string;
  webSocketDebuggerUrl: string;
}

export interface DebugBrowserTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string | undefined;
}

export interface DebugBrowserDiscovery {
  endpoint: string;
  port: number;
  version: CdpVersion;
  targets: DebugBrowserTarget[];
}

export function formatRemoteDebuggingGuide(
  port = CDP_ATTACH_DEFAULT_PORT,
): string {
  return [
    `未检测到开启远程调试端口的本机浏览器（127.0.0.1:${port} 无响应）。`,
    "请按当前系统用调试端口启动 Chrome / Edge 后重试：",
    `- macOS："/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=${port}（若 Chrome 136+ 提示默认目录受限，可附加 --user-data-dir="$HOME/Library/Application Support/Google/Chrome-Debug"）`,
    `- Windows："C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=${port}`,
    `- Linux：google-chrome --remote-debugging-port=${port}`,
    "提示：若使用新版 Chrome，也可在地址栏打开 chrome://inspect/#remote-debugging 直接开启远程调试。",
  ].join("\n");
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

/** 校验调试 WebSocket 地址仅指向本机回环主机（127.0.0.1 / localhost / ::1）。 */
function assertLoopbackWebSocketUrl(rawUrl: string, source: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CdpError(
      "connect_failed",
      `调试 WebSocket 地址不是合法 URL（来源：${source}）：${rawUrl}`,
    );
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new CdpError(
      "connect_failed",
      `调试 WebSocket 地址协议非法（来源：${source}）：${parsed.protocol}`,
    );
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new CdpError(
      "connect_failed",
      `出于安全限制，拒绝非本机回环的调试 WebSocket 地址（来源：${source}）：${parsed.hostname}`,
    );
  }
  return rawUrl;
}

/** 解析并校验本机调试端点（仅允许本机回环地址）。 */
export function resolveDebugEndpoint(
  input: { endpoint?: string | undefined; port?: number | undefined } = {},
): { baseUrl: string; port: number } {
  const rawEndpoint = input.endpoint?.trim();
  if (rawEndpoint) {
    if (/^\d+$/.test(rawEndpoint)) {
      const port = Number(rawEndpoint);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new CdpError("connect_failed", `调试端口号无效：${rawEndpoint}`);
      }
      return { baseUrl: `http://127.0.0.1:${port}`, port };
    }
    let parsed: URL;
    try {
      parsed = new URL(
        /^[a-z]+:\/\//i.test(rawEndpoint)
          ? rawEndpoint
          : `http://${rawEndpoint}`,
      );
    } catch {
      throw new CdpError(
        "connect_failed",
        `调试地址不是合法 URL：${rawEndpoint}`,
      );
    }
    if (!isLoopbackHost(parsed.hostname)) {
      throw new CdpError(
        "connect_failed",
        `出于安全限制，仅允许附着本机回环地址（127.0.0.1 / localhost），收到：${parsed.hostname}`,
      );
    }
    const port = parsed.port ? Number(parsed.port) : CDP_ATTACH_DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new CdpError("connect_failed", `调试端口号无效：${parsed.port}`);
    }
    const host =
      parsed.hostname.includes(":") && !parsed.hostname.startsWith("[")
        ? `[${parsed.hostname}]`
        : parsed.hostname;
    return { baseUrl: `http://${host}:${port}`, port };
  }
  const port = input.port ?? CDP_ATTACH_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CdpError("connect_failed", `调试端口号无效：${String(port)}`);
  }
  return { baseUrl: `http://127.0.0.1:${port}`, port };
}

function parseCdpVersionPayload(raw: {
  Browser?: string;
  "Protocol-Version"?: string;
  browser?: string;
  protocolVersion?: string;
  webSocketDebuggerUrl?: string;
}): CdpVersion | null {
  if (!raw.webSocketDebuggerUrl) return null;
  return {
    browser: raw.Browser ?? raw.browser ?? "未知浏览器",
    protocolVersion: raw["Protocol-Version"] ?? raw.protocolVersion ?? "",
    webSocketDebuggerUrl: raw.webSocketDebuggerUrl,
  };
}

/**
 * 探测已打开的本机调试浏览器（`/json/version` + `/json/list`）。
 * 端口未监听或无法取得调试地址时抛出带中文启动指引的 CdpError。
 */
export async function discoverDebugBrowser(
  options: {
    endpoint?: string | undefined;
    port?: number | undefined;
    timeoutMs?: number | undefined;
    fetchImpl?: typeof fetch | undefined;
  } = {},
): Promise<DebugBrowserDiscovery> {
  const { baseUrl, port } = resolveDebugEndpoint({
    endpoint: options.endpoint,
    port: options.port,
  });
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let versionResponse: Response;
    try {
      versionResponse = await fetchImpl(`${baseUrl}/json/version`, {
        signal: controller.signal,
        redirect: "error",
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CdpError(
        "connect_failed",
        `${formatRemoteDebuggingGuide(port)}\n连接详情：${reason}`,
      );
    }
    if (versionResponse.status >= 300 && versionResponse.status < 400) {
      throw new CdpError(
        "connect_failed",
        `出于安全限制，拒绝调试端口 /json/version 重定向（HTTP ${versionResponse.status}）。`,
      );
    }
    if (!versionResponse.ok) {
      throw new CdpError(
        "connect_failed",
        `${formatRemoteDebuggingGuide(port)}\n连接详情：HTTP ${versionResponse.status}`,
      );
    }
    const rawVersion = (await versionResponse.json()) as Parameters<
      typeof parseCdpVersionPayload
    >[0];
    const version = parseCdpVersionPayload(rawVersion);
    if (!version) {
      throw new CdpError(
        "connect_failed",
        `${formatRemoteDebuggingGuide(port)}\n连接详情：/json/version 未返回 webSocketDebuggerUrl`,
      );
    }
    assertLoopbackWebSocketUrl(version.webSocketDebuggerUrl, "/json/version");

    let listResponse: Response;
    try {
      listResponse = await fetchImpl(`${baseUrl}/json/list`, {
        signal: controller.signal,
        redirect: "error",
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new CdpError(
        "connect_failed",
        `读取调试浏览器标签列表失败：${reason}`,
      );
    }
    if (listResponse.status >= 300 && listResponse.status < 400) {
      throw new CdpError(
        "connect_failed",
        `出于安全限制，拒绝调试端口 /json/list 重定向（HTTP ${listResponse.status}）。`,
      );
    }
    let targets: DebugBrowserTarget[] = [];
    if (listResponse.ok) {
      const rawTargets = (await listResponse.json()) as Array<{
        id?: unknown;
        targetId?: unknown;
        type?: unknown;
        title?: unknown;
        url?: unknown;
        webSocketDebuggerUrl?: unknown;
      }>;
      if (Array.isArray(rawTargets)) {
        targets = rawTargets
          .filter(
            (entry) =>
              entry.type === "page" &&
              typeof entry.url === "string" &&
              !entry.url.startsWith("devtools://"),
          )
          .map((entry) => {
            const wsUrl =
              typeof entry.webSocketDebuggerUrl === "string"
                ? assertLoopbackWebSocketUrl(
                    entry.webSocketDebuggerUrl,
                    "/json/list",
                  )
                : undefined;
            return {
              id:
                typeof entry.id === "string"
                  ? entry.id
                  : typeof entry.targetId === "string"
                    ? entry.targetId
                    : "",
              type: "page",
              title: typeof entry.title === "string" ? entry.title : "",
              url: typeof entry.url === "string" ? entry.url : "",
              ...(wsUrl !== undefined ? { webSocketDebuggerUrl: wsUrl } : {}),
            };
          })
          .filter((entry) => entry.id.length > 0);
      }
    }
    return { endpoint: baseUrl, port, version, targets };
  } finally {
    clearTimeout(timer);
  }
}

export class CdpError extends Error {
  readonly code:
    | "chrome_not_found"
    | "launch_failed"
    | "connect_failed"
    | "command_failed";
  constructor(code: CdpError["code"], message: string) {
    super(message);
    this.name = "CdpError";
    this.code = code;
  }
}

/** 可被受控启动的浏览器品牌（用户口径 2026-11-23：外部浏览器要能选 Edge / Chrome）。 */
export type BrowserBrand = "chrome" | "edge" | "chromium";

/** 每个品牌的候选可执行文件（按平台）。顺序即探测优先级。 */
function brandCandidates(brand: BrowserBrand): string[] {
  if (process.platform === "win32") {
    const roots = [
      process.env.PROGRAMFILES,
      process.env["PROGRAMFILES(X86)"],
      process.env.LOCALAPPDATA,
    ].filter((root): root is string => Boolean(root));
    const out: string[] = [];
    for (const root of roots) {
      if (brand === "chrome")
        out.push(join(root, "Google", "Chrome", "Application", "chrome.exe"));
      if (brand === "edge")
        out.push(join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
      if (brand === "chromium")
        out.push(join(root, "Chromium", "Application", "chrome.exe"));
    }
    return out;
  }
  if (process.platform === "darwin") {
    if (brand === "chrome")
      return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    if (brand === "edge")
      return ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
    return ["/Applications/Chromium.app/Contents/MacOS/Chromium"];
  }
  if (brand === "chrome")
    return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  if (brand === "edge") return ["/usr/bin/microsoft-edge"];
  return ["/usr/bin/chromium", "/usr/bin/chromium-browser"];
}

/**
 * 本机可用的浏览器（按品牌）。只报**确实存在**的，前端据此决定选项是否可选。
 *
 * 用户口径 2026-11-23：外部浏览器要能选 Edge 或 Chrome，所以不能只回「找到的第一个」。
 */
export function listAvailableBrowsers(): Array<{
  brand: BrowserBrand;
  executable: string;
}> {
  const brands: BrowserBrand[] = ["chrome", "edge", "chromium"];
  const out: Array<{ brand: BrowserBrand; executable: string }> = [];
  for (const brand of brands) {
    const found = brandCandidates(brand).find((candidate) =>
      existsSync(candidate),
    );
    if (found) out.push({ brand, executable: found });
  }
  return out;
}

/** 常见安装位置（可用 `KENFUTWORK_CHROME_PATH` 覆盖）。 */
export function findBrowserExecutable(
  explicit?: string | undefined,
  brand?: BrowserBrand | undefined,
): string | null {
  if (explicit && existsSync(explicit)) return explicit;
  const envPath = process.env.KENFUTWORK_CHROME_PATH;
  if (envPath && existsSync(envPath)) return envPath;

  // 指定了品牌就只在该品牌里找：用户选了 Edge 就不该悄悄起 Chrome。
  if (brand) {
    return (
      brandCandidates(brand).find((candidate) => existsSync(candidate)) ?? null
    );
  }

  const candidates = [
    ...brandCandidates("chrome"),
    ...brandCandidates("edge"),
    ...brandCandidates("chromium"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export interface LaunchedBrowser {
  child: ChildProcess;
  executable: string;
  port: number;
  profileDir: string;
}

/**
 * 用调试端口启动一个**独立实例**（专用 profile）。
 *
 * 独立 profile 是必须的：已经运行的 Chrome 会忽略 `--remote-debugging-port`，
 * 拿不到调试端口（那种情况下用户看到的「连接失败」其实就是这个原因，报错文案里写清）。
 */
export async function launchBrowserWithDebugPort(options: {
  executable: string;
  port: number;
  profileDir: string;
  headless?: boolean;
  initialUrl?: string;
}): Promise<LaunchedBrowser> {
  await mkdir(options.profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${options.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // 我们收残留实例是**强杀**（Chrome 对同一 profile 只许一个进程），下次启动会弹
    //「要恢复页面吗？Chrome 未正确关闭」——这条把它压掉（真机截图里就是那个弹窗）
    "--hide-crash-restore-bubble",
    "--disable-features=Translate",
    /**
     * **必须开**：Chrome 111+ 对带 Origin 的调试 WebSocket 做白名单校验，而 DevTools 前端
     * （`devtools://devtools/...`）正是这么连的——不开的话前端打开后会立刻
     * 「Debugging connection was closed / WebSocket disconnected」（真机踩到，截图就是这句）。
     * 这个实例是我们用**独立 profile** 起的本地调试实例，放开 Origin 的影响面仅限它。
     */
    "--remote-allow-origins=*",
    ...(options.headless ? ["--headless=new"] : []),
    options.initialUrl ?? "about:blank",
  ];
  try {
    const child = spawn(options.executable, args, {
      windowsHide: true,
      stdio: "ignore",
      detached: false,
    });
    return {
      child,
      executable: options.executable,
      port: options.port,
      profileDir: options.profileDir,
    };
  } catch (error) {
    throw new CdpError(
      "launch_failed",
      `启动浏览器失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 等 DevTools 端口就绪（Chrome 起进程到监听有一点延迟）。 */
/**
 * 收掉「用着我们自己 profile 的残留实例」。
 *
 * **真机踩到的坑**：修复（给启动参数加 `--remote-allow-origins`）之后用户那边仍然连不上——
 * 因为**旧的 Chrome 进程还活着**（用着同一个 `--user-data-dir`），新的一次启动会「交棒」给
 * 它并立刻退出，于是**参数永远加不上**，调试前端打开后立刻断（界面显示「调试连接已关闭」）。
 *
 * 只动**命令行里带我们 profile 目录**的进程：用户自己日常开的 Chrome 用的不是这个 profile，
 * 不会被碰到。收完等端口空出来（最多 5 秒）再让调用方启动新的。
 */
export async function killStaleProfileInstance(
  profileDir: string,
  port: number,
): Promise<boolean> {
  const answering = await fetch(`http://127.0.0.1:${port}/json/version`)
    .then((response) => response.ok)
    .catch(() => false);
  if (!answering) return false;

  if (process.platform === "win32") {
    /**
     * 按命令行匹配（我们自己的 profile 路径唯一）→ 收掉整棵进程树。
     * 注意：这一段是嵌在 PowerShell **单引号字符串**里的，反斜杠在那里就是字面量，
     * **不能**再重复转义——真机踩过：重复转义后 `-like` 匹配不上，残留实例纹丝不动。
     */
    const pattern = profileDir;
    await new Promise<void>((resolve) => {
      const killer = spawn(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${pattern}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ],
        { stdio: "ignore", windowsHide: true },
      );
      killer.on("exit", () => resolve());
      killer.on("error", () => resolve());
    });
  } else {
    await new Promise<void>((resolve) => {
      const killer = spawn("pkill", ["-f", profileDir], { stdio: "ignore" });
      killer.on("exit", () => resolve());
      killer.on("error", () => resolve());
    });
  }

  // 等端口释放（最多 5 秒），免得紧接着的启动又交棒给还没退干净的旧进程
  for (let i = 0; i < 20; i += 1) {
    const stillAlive = await fetch(`http://127.0.0.1:${port}/json/version`)
      .then((response) => response.ok)
      .catch(() => false);
    if (!stillAlive) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

export async function waitForDevtools(
  port: number,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<CdpVersion> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        /**
         * 字段名按 **Chrome 的原样输出**读（`Browser` / `Protocol-Version` 首字母大写）。
         * 直接把它当 `CdpVersion` 用会让 `browser` 恒为 undefined——真机实测：设置页
         * 「连接到 Chrome」状态里的浏览器名一直是空的。这里显式映射，并兼容驼峰写法。
         */
        const raw = (await response.json()) as {
          Browser?: string;
          "Protocol-Version"?: string;
          browser?: string;
          protocolVersion?: string;
          webSocketDebuggerUrl?: string;
        };
        if (raw.webSocketDebuggerUrl) {
          return {
            browser: raw.Browser ?? raw.browser ?? "未知浏览器",
            protocolVersion:
              raw["Protocol-Version"] ?? raw.protocolVersion ?? "",
            webSocketDebuggerUrl: raw.webSocketDebuggerUrl,
          };
        }
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new CdpError(
    "connect_failed",
    `连不上浏览器调试端口 ${port}（${lastError}）。若目标浏览器已经在运行，请先退出它——` +
      "已运行的实例会忽略调试端口参数；本功能用的是独立 profile 的新实例。",
  );
}

export interface CdpSessionTarget {
  targetId: string;
  sessionId: string;
}

export interface CdpClient {
  /** 原始命令（高级用法/测试）。 */
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>>;
  /**
   * 订阅 CDP **事件**（`method` 全名，如 `Page.screencastFrame`）；返回退订函数。
   *
   * 面板内实时视图要靠它：画面帧是事件推过来的（不是命令的返回值）。
   * 订阅者抛错被吞掉——一个订阅者出错不该影响命令通道。
   */
  on(
    method: string,
    handler: (
      params: Record<string, unknown>,
      sessionId?: string | undefined,
    ) => void,
  ): () => void;
  /** 开一个标签并附着（返回可用的 sessionId）。 */
  openTab(url: string): Promise<CdpSessionTarget>;
  /** 附着已存在的页面标签（保留标签内既有登录态与页面状态）。 */
  attachTarget(targetId: string): Promise<CdpSessionTarget>;
  listTargets(): Promise<
    Array<{ targetId: string; url: string; title: string }>
  >;
  closeTab(targetId: string): Promise<void>;
  close(): void;
}

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 连上 DevTools WebSocket，得到可发命令的客户端（带每命令超时与错误折叠）。 */
export function connectCdpClient(
  wsUrl: string,
  options: { commandTimeoutMs?: number } = {},
): CdpClient {
  const commandTimeoutMs = options.commandTimeoutMs ?? 15_000;
  const socket = new WebSocket(wsUrl);
  const pending = new Map<number, Pending>();
  /** 事件订阅表（按 CDP 方法名分组）。 */
  const listeners = new Map<
    string,
    Set<
      (params: Record<string, unknown>, sessionId?: string | undefined) => void
    >
  >();
  let nextId = 1;
  let closed = false;

  socket.on("message", (raw) => {
    let message: {
      id?: number;
      method?: string;
      params?: unknown;
      sessionId?: string;
      error?: { message?: string };
      result?: unknown;
    };
    try {
      message = JSON.parse(String(raw)) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id !== "number") {
      // 没有 id = 事件（如 Page.screencastFrame）→ 分发给订阅者
      const subscribers = message.method
        ? listeners.get(message.method)
        : undefined;
      if (!subscribers) return;
      for (const handler of subscribers) {
        try {
          handler(
            (message.params ?? {}) as Record<string, unknown>,
            message.sessionId,
          );
        } catch {
          // 订阅者自己的异常不影响命令通道
        }
      }
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      entry.reject(
        new CdpError("command_failed", message.error.message ?? "CDP 命令失败"),
      );
      return;
    }
    entry.resolve((message.result ?? {}) as Record<string, unknown>);
  });

  const failAll = (reason: string) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new CdpError("connect_failed", reason));
    }
  };
  socket.on("close", () => {
    closed = true;
    failAll("调试连接已断开（浏览器被关闭或断开连接）");
  });
  socket.on("error", (error) => {
    failAll(
      `调试连接出错：${error instanceof Error ? error.message : String(error)}`,
    );
  });

  const waitOpen = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new CdpError("connect_failed", "调试连接超时")),
      commandTimeoutMs,
    );
    socket.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(
        new CdpError(
          "connect_failed",
          `调试连接失败：${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    });
  });
  // 防止在尚未触发任何 send() 前主动 close() 产生未捕获的 Promise rejection
  waitOpen.catch(() => undefined);

  const send = async (
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> => {
    await waitOpen;
    if (closed) throw new CdpError("connect_failed", "调试连接已关闭");
    const id = nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new CdpError("command_failed", `${method} 超时`));
      }, commandTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  };

  return {
    send,
    on(method, handler) {
      const set = listeners.get(method) ?? new Set();
      set.add(handler);
      listeners.set(method, set);
      return () => {
        set.delete(handler);
        if (set.size === 0) listeners.delete(method);
      };
    },
    async openTab(url) {
      const created = (await send("Target.createTarget", { url })) as {
        targetId?: string;
      };
      if (!created.targetId) {
        throw new CdpError("command_failed", "开标签没有拿到 targetId");
      }
      const attached = (await send("Target.attachToTarget", {
        targetId: created.targetId,
        flatten: true,
      })) as { sessionId?: string };
      if (!attached.sessionId) {
        throw new CdpError("command_failed", "附着标签没有拿到 sessionId");
      }
      return { targetId: created.targetId, sessionId: attached.sessionId };
    },
    async attachTarget(targetId) {
      const attached = (await send("Target.attachToTarget", {
        targetId,
        flatten: true,
      })) as { sessionId?: string };
      if (!attached.sessionId) {
        throw new CdpError(
          "command_failed",
          `附着页面标签 ${targetId} 失败：未返回 sessionId`,
        );
      }
      return { targetId, sessionId: attached.sessionId };
    },
    async listTargets() {
      const result = (await send("Target.getTargets")) as {
        targetInfos?: Array<{
          targetId: string;
          type: string;
          url: string;
          title: string;
        }>;
      };
      return (result.targetInfos ?? [])
        .filter((info) => info.type === "page")
        .map((info) => ({
          targetId: info.targetId,
          url: info.url,
          title: info.title,
        }));
    },
    async closeTab(targetId) {
      await send("Target.closeTarget", { targetId });
    },
    close() {
      closed = true;
      failAll("客户端已关闭");
      try {
        socket.close();
      } catch {
        // 关不上就算了（进程退出时会一起没）
      }
    },
  };
}

/** 等页面加载完成（用 load 事件；超时按「先继续」处理，很多站点有长轮询）。 */
export async function waitForLoad(
  client: CdpClient,
  sessionId: string,
  timeoutMs = 15_000,
): Promise<void> {
  await client.send("Page.enable", {}, sessionId).catch(() => undefined);
  await client
    .send(
      "Runtime.evaluate",
      {
        expression: `new Promise((resolve) => {
          if (document.readyState === "complete") return resolve(1);
          window.addEventListener("load", () => resolve(1), { once: true });
          setTimeout(() => resolve(1), ${Math.max(1000, timeoutMs - 1000)});
        })`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
    )
    .catch(() => undefined);
}

/**
 * 页面里跑的元素描述片段（`readDom` 注入页面上下文执行）。
 *
 * 标签 + 可读文字 + 定位提示的唯一实现，避免多处各写一份后漂移。
 */
const PAGE_ELEMENT_HELPERS = `
  const cleanLabel = (value) => (value || "").replace(/\\s+/g, " ").trim().slice(0, 120);
  const cleanBodyText = (value) =>
    (value || "")
      .replace(/\\r\\n?/g, "\\n")
      .replace(/[ \\t]+\\n/g, "\\n")
      .replace(/\\n{3,}/g, "\\n\\n")
      .trim();
  const cssEsc = (value) =>
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(value)
      : String(value).replace(/([#.;?+*~':"!^$[\\]()=>|/@])/g, "\\\\$1");
  const uniqueCssPath = (el) => {
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 5; depth++) {
      const tag = cur.tagName.toLowerCase();
      if (tag === "html" || tag === "body") break;
      if (cur.id) {
        parts.unshift(tag + "#" + cssEsc(cur.id));
        break;
      }
      const testId = cur.getAttribute && cur.getAttribute("data-testid");
      if (testId) {
        parts.unshift(tag + '[data-testid="' + String(testId).replace(/"/g, '\\\\"') + '"]');
        break;
      }
      let seg = tag;
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) {
          seg += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(seg);
      cur = parent;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  };
  const hitHint = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id) return tag + "#" + cssEsc(el.id);
    if (el.getAttribute && el.getAttribute("data-testid")) {
      return tag + '[data-testid="' + String(el.getAttribute("data-testid")).replace(/"/g, '\\\\"') + '"]';
    }
    if (el.getAttribute && el.getAttribute("name")) {
      return tag + '[name="' + String(el.getAttribute("name")).replace(/"/g, '\\\\"') + '"]';
    }
    if (el.getAttribute && el.getAttribute("href")) {
      return tag + '[href="' + String(el.getAttribute("href")).slice(0, 120).replace(/"/g, '\\\\"') + '"]';
    }
    return uniqueCssPath(el);
  };
  const describeElement = (el) => {
    const tag = el.tagName.toLowerCase();
    let text = cleanLabel(el.innerText || el.textContent);
    if (!text && tag === "input") text = el.placeholder || el.name || "(" + (el.type || "text") + ")";
    if (!text && tag === "img") text = el.alt || "(图片)";
    if (!text && tag === "iframe") text = el.title || el.getAttribute("src") || "(iframe)";
    return { tag, text, hint: hitHint(el) };
  };
`;

/** 真实 DOM 读取：标题 / 正文 / 可交互元素（跨源、登录态页面都能拿到）。 */
export async function readDom(
  client: CdpClient,
  sessionId: string,
): Promise<{
  url: string;
  title: string;
  text: string;
  elements: Array<{ tag: string; text: string; hint: string }>;
}> {
  const result = await client.send(
    "Runtime.evaluate",
    {
      expression: `(() => {
        ${PAGE_ELEMENT_HELPERS}
        const elements = [];
        const seen = new Set();
        const isVisible = (el) => {
          if (el.tagName.toLowerCase() === "iframe") return true;
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 && rect.height <= 0) return false;
          const style = window.getComputedStyle(el);
          return style.visibility !== "hidden" && style.display !== "none";
        };
        const push = (el) => {
          if (elements.length >= 120) return;
          if (!isVisible(el)) return;
          const described = describeElement(el);
          if (!described.text) return;
          const key = described.tag + "|" + described.text + "|" + described.hint;
          if (seen.has(key)) return;
          seen.add(key);
          elements.push(described);
        };
        document
          .querySelectorAll(
            'h1,h2,h3,a,button,input,textarea,select,summary,[role="menuitem"],[role="tab"],[role="treeitem"],[role="button"],[role="link"],[aria-expanded],img[alt],iframe[src]',
          )
          .forEach(push);
        const textParts = [];
        const mainBody = cleanBodyText(document.body ? document.body.innerText : "");
        if (mainBody) textParts.push(mainBody);
        const iframeSources = [];
        document.querySelectorAll("iframe").forEach((frame) => {
          const src = frame.getAttribute("src");
          if (src) {
            try {
              iframeSources.push(new URL(src, location.href).toString());
            } catch {
              iframeSources.push(src);
            }
          }
          try {
            const doc = frame.contentDocument;
            const frameText = doc && doc.body ? cleanBodyText(doc.body.innerText) : "";
            if (frameText) textParts.push("[iframe 正文]\\n" + frameText);
          } catch {
            // 跨源 iframe 无法直接读 DOM，保留 src 供后续直接导航。
          }
        });
        if (iframeSources.length > 0) {
          textParts.push("[页面嵌入 iframe 链接]\\n" + iframeSources.join("\\n"));
        }
        return JSON.stringify({
          url: location.href,
          title: document.title,
          text: textParts.join("\\n\\n").slice(0, 24000),
          elements,
        });
      })()`,
      returnByValue: true,
    },
    sessionId,
  );
  const value = (result as { result?: { value?: string } }).result?.value;
  if (typeof value !== "string") {
    throw new CdpError("command_failed", "读取页面 DOM 失败");
  }
  return JSON.parse(value) as {
    url: string;
    title: string;
    text: string;
    elements: Array<{ tag: string; text: string; hint: string }>;
  };
}

/** 截图（PNG bytes）。 */
export async function captureScreenshot(
  client: CdpClient,
  sessionId: string,
): Promise<Uint8Array> {
  const result = (await client.send(
    "Page.captureScreenshot",
    { format: "png", captureBeyondViewport: false },
    sessionId,
  )) as { data?: string };
  if (!result.data) {
    throw new CdpError("command_failed", "截图没有返回数据");
  }
  return Buffer.from(result.data, "base64");
}

/** 截图（JPEG bytes）：右栏画面流的保底帧用，体积比 PNG 小一个量级。 */
export async function captureScreenshotJpeg(
  client: CdpClient,
  sessionId: string,
  quality: number,
): Promise<Buffer> {
  const result = (await client.send(
    "Page.captureScreenshot",
    { format: "jpeg", quality, captureBeyondViewport: false },
    sessionId,
  )) as { data?: string };
  if (!result.data) {
    throw new CdpError("command_failed", "截图没有返回数据");
  }
  return Buffer.from(result.data, "base64");
}

/** 点击：优先选择器，支持按可见文本定位，也支持直接给坐标。 */
export async function clickOn(
  client: CdpClient,
  sessionId: string,
  target: {
    selector?: string | undefined;
    text?: string | null | undefined;
    x?: number | undefined;
    y?: number | undefined;
  },
): Promise<void> {
  let { x, y } = target;
  if (typeof x !== "number" || typeof y !== "number") {
    const selector = target.selector?.trim() ?? "";
    const text = target.text?.trim() ?? "";
    if (!selector && !text) {
      throw new CdpError("command_failed", "点击需要 selector、text 或坐标");
    }
    const found = (await client.send(
      "Runtime.evaluate",
      {
        expression: `(() => {
          const isVisible = (el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            const style = window.getComputedStyle(el);
            return style.visibility !== "hidden" && style.display !== "none";
          };
          let el = null;
          const selector = ${JSON.stringify(selector)};
          const targetText = ${JSON.stringify(text)};
          if (selector) {
            try { el = document.querySelector(selector); } catch { el = null; }
          }
          if ((!el || !isVisible(el)) && targetText) {
            const norm = (s) => (s || "").replace(/\\s+/g, " ").trim().toLowerCase();
            const wanted = norm(targetText);
            const candidates = Array.from(
              document.querySelectorAll(
                'a,button,summary,[role="menuitem"],[role="tab"],[role="treeitem"],[role="button"],[role="link"],[aria-expanded],li,span,div',
              ),
            ).filter((node) => {
              if (!isVisible(node)) return false;
              const t = norm(node.innerText || node.textContent);
              return t === wanted || (t.length <= 160 && t.includes(wanted));
            });
            candidates.sort((a, b) => {
              const ta = norm(a.innerText || a.textContent);
              const tb = norm(b.innerText || b.textContent);
              const aExact = ta === wanted ? 0 : 1;
              const bExact = tb === wanted ? 0 : 1;
              if (aExact !== bExact) return aExact - bExact;
              return ta.length - tb.length;
            });
            el = candidates[0] || null;
          }
          if (!el) return null;
          el.scrollIntoView({ block: "center" });
          const rect = el.getBoundingClientRect();
          return JSON.stringify({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        })()`,
        returnByValue: true,
      },
      sessionId,
    )) as { result?: { value?: string | null } };
    const value = found.result?.value;
    if (!value) {
      throw new CdpError("command_failed", `页面上找不到 ${selector || text}`);
    }
    ({ x, y } = JSON.parse(value) as { x: number; y: number });
  }
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    await client.send(
      "Input.dispatchMouseEvent",
      { type, x, y, button: "left", clickCount: 1 },
      sessionId,
    );
  }
}

/** 在当前焦点输入文本（先点一下目标元素更稳，见 clickOn）。 */
export async function typeText(
  client: CdpClient,
  sessionId: string,
  text: string,
): Promise<void> {
  await client.send("Input.insertText", { text }, sessionId);
}

/**
 * 命名键表（虚拟键码 / `code` / 要顺带送的文本）。
 *
 * **只有一份**：agent 的 `pressKey`（按键名）与面板内的键盘转发（按 DOM 事件）共用它，
 * 免得两处各写一张表又慢慢漂移。可打印字符不走这里——那条路用 `Input.insertText`
 * （见 dispatchKey），中文输入法合成的结果也走它。
 */
const NAMED_KEYS: Record<string, { vk: number; code: string; text?: string }> =
  {
    Enter: { vk: 13, code: "Enter", text: "\r" },
    NumpadEnter: { vk: 13, code: "NumpadEnter", text: "\r" },
    Tab: { vk: 9, code: "Tab" },
    Escape: { vk: 27, code: "Escape" },
    Backspace: { vk: 8, code: "Backspace" },
    Delete: { vk: 46, code: "Delete" },
    Insert: { vk: 45, code: "Insert" },
    ArrowUp: { vk: 38, code: "ArrowUp" },
    ArrowDown: { vk: 40, code: "ArrowDown" },
    ArrowLeft: { vk: 37, code: "ArrowLeft" },
    ArrowRight: { vk: 39, code: "ArrowRight" },
    Home: { vk: 36, code: "Home" },
    End: { vk: 35, code: "End" },
    PageUp: { vk: 33, code: "PageUp" },
    PageDown: { vk: 34, code: "PageDown" },
    F5: { vk: 116, code: "F5" },
    F12: { vk: 123, code: "F12" },
    " ": { vk: 32, code: "Space", text: " " },
    Space: { vk: 32, code: "Space", text: " " },
  };

/** 按键（如 Enter / Tab / Escape，也接受单字符）。 */
export async function pressKey(
  client: CdpClient,
  sessionId: string,
  key: string,
): Promise<void> {
  if (NAMED_KEYS[key]) return dispatchKey(client, sessionId, { key });
  const isNamed = key.length > 1;
  await sendKeyPress(client, sessionId, {
    key,
    code: isNamed ? key : `Key${key.toUpperCase()}`,
    windowsVirtualKeyCode: isNamed ? 0 : key.toUpperCase().charCodeAt(0),
  });
}

/** 读取当前页面 URL 与标题摘要（动作完成后的状态回执）。 */
export async function readPageSummary(
  client: CdpClient,
  sessionId: string,
): Promise<{ url: string; title: string }> {
  const evaluated = (await client.send(
    "Runtime.evaluate",
    {
      expression:
        "JSON.stringify({ url: location.href || '', title: document.title || '' })",
      returnByValue: true,
    },
    sessionId,
  )) as { result?: { value?: unknown } };
  if (typeof evaluated.result?.value === "string") {
    try {
      const parsed = JSON.parse(evaluated.result.value) as {
        url?: unknown;
        title?: unknown;
      };
      return {
        url: typeof parsed.url === "string" ? parsed.url : "",
        title: typeof parsed.title === "string" ? parsed.title : "",
      };
    } catch {
      // 忽略异常回显，交给下方兜底
    }
  }
  return { url: "", title: "" };
}

export type ScrollDirection = "up" | "down" | "left" | "right";

/** 滚动页面或滚动到目标元素。 */
export async function scrollPage(
  client: CdpClient,
  sessionId: string,
  options: {
    direction?: ScrollDirection | undefined;
    amount?: number | undefined;
    selector?: string | undefined;
  },
): Promise<{ scrollX: number; scrollY: number; detail: string }> {
  const selector = options.selector?.trim();
  const direction = options.direction;
  if (!selector && !direction) {
    throw new CdpError(
      "command_failed",
      "scroll 需要提供 direction（up/down/left/right）或 selector。",
    );
  }
  if (
    direction !== undefined &&
    direction !== "up" &&
    direction !== "down" &&
    direction !== "left" &&
    direction !== "right"
  ) {
    throw new CdpError(
      "command_failed",
      `scroll 的 direction 只支持 up / down / left / right，收到：${String(direction)}`,
    );
  }
  const amount = options.amount ?? 400;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new CdpError("command_failed", "scroll 的 amount 必须是正数。");
  }
  const distance = Math.round(amount);
  const deltaX =
    direction === "left" ? -distance : direction === "right" ? distance : 0;
  const deltaY =
    direction === "up" ? -distance : direction === "down" ? distance : 0;

  const expression = selector
    ? `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return JSON.stringify({ found: false });
        const hasDirection = ${JSON.stringify(Boolean(direction))};
        if (hasDirection && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) {
          el.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: "instant" });
        } else {
          el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        }
        return JSON.stringify({ found: true, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) });
      })()`
    : `(() => {
        window.scrollBy({ left: ${deltaX}, top: ${deltaY}, behavior: "instant" });
        return JSON.stringify({ found: true, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) });
      })()`;

  const evaluated = (await client.send(
    "Runtime.evaluate",
    { expression, returnByValue: true },
    sessionId,
  )) as { result?: { value?: unknown } };
  const raw = evaluated.result?.value;
  if (typeof raw !== "string") {
    throw new CdpError("command_failed", "页面滚动执行失败。");
  }
  const parsed = JSON.parse(raw) as {
    found?: boolean;
    scrollX?: number;
    scrollY?: number;
  };
  if (selector && !parsed.found) {
    throw new CdpError(
      "command_failed",
      `页面上找不到要滚动到的元素：${selector}`,
    );
  }
  const scrollX = parsed.scrollX ?? 0;
  const scrollY = parsed.scrollY ?? 0;
  const detail = selector
    ? direction
      ? `已在元素 ${selector} 内向 ${direction} 滚动 ${distance}px`
      : `已滚动到元素 ${selector}`
    : `已向 ${direction} 滚动 ${distance}px（当前位置 ${scrollX}, ${scrollY}）`;
  return { scrollX, scrollY, detail };
}

/** 悬停到目标元素或坐标（触发下拉菜单、Tooltip 等 hover 态）。 */
export async function hoverOn(
  client: CdpClient,
  sessionId: string,
  target: {
    selector?: string | undefined;
    x?: number | undefined;
    y?: number | undefined;
  },
): Promise<{ x: number; y: number }> {
  let { x, y } = target;
  if (typeof x !== "number" || typeof y !== "number") {
    const selector = target.selector?.trim() ?? "";
    if (!selector) {
      throw new CdpError("command_failed", "hover 需要提供 selector 或坐标。");
    }
    const found = (await client.send(
      "Runtime.evaluate",
      {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const rect = el.getBoundingClientRect();
          return JSON.stringify({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        })()`,
        returnByValue: true,
      },
      sessionId,
    )) as { result?: { value?: string | null } };
    if (!found.result?.value) {
      throw new CdpError(
        "command_failed",
        `页面上找不到要悬停的元素：${selector}`,
      );
    }
    ({ x, y } = JSON.parse(found.result.value) as { x: number; y: number });
  }
  await dispatchMouse(client, sessionId, {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    buttons: 0,
  });
  return { x: Math.round(x), y: Math.round(y) };
}

/** 等待元素出现、文本出现或固定短等待（受上限护栏约束防无限挂起）。 */
export async function waitForPage(
  client: CdpClient,
  sessionId: string,
  options: {
    selector?: string | undefined;
    text?: string | undefined;
    ms?: number | undefined;
    pollIntervalMs?: number | undefined;
  },
): Promise<{ waitedMs: number; detail: string }> {
  const selector = options.selector?.trim() || undefined;
  const text = options.text?.trim() || undefined;
  const hasMs = options.ms !== undefined;

  if (!selector && !text && !hasMs) {
    throw new CdpError(
      "command_failed",
      "wait 需要提供 selector、text 或 ms（等待毫秒数）之一。",
    );
  }
  if (hasMs) {
    const ms = Number(options.ms);
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new CdpError("command_failed", "wait 的 ms 必须是大于 0 的数字。");
    }
    if (ms > BROWSER_WAIT_MAX_MS) {
      throw new CdpError(
        "command_failed",
        `单次等待时间 ${ms}ms 超过上限（最大 ${BROWSER_WAIT_MAX_MS}ms），已拦截以防无限挂起。`,
      );
    }
  }

  const startedAt = Date.now();
  if (!selector && !text) {
    const waitMs = Math.round(options.ms as number);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return { waitedMs: waitMs, detail: `已等待 ${waitMs}ms` };
  }

  const timeoutMs =
    options.ms !== undefined ? Math.round(options.ms) : BROWSER_WAIT_DEFAULT_MS;
  const pollMs = Math.max(
    10,
    Math.min(500, options.pollIntervalMs ?? BROWSER_WAIT_POLL_MS),
  );
  const deadline = startedAt + timeoutMs;

  const checkExpression = `(() => {
    const selector = ${JSON.stringify(selector ?? null)};
    const text = ${JSON.stringify(text ?? null)};
    const el = selector ? document.querySelector(selector) : null;
    if (selector && !el) return false;
    if (text) {
      const scopeText = el
        ? (el.innerText || el.textContent || "")
        : (document.body ? (document.body.innerText || document.body.textContent || "") : "");
      if (!scopeText.includes(text)) return false;
    }
    return true;
  })()`;

  while (true) {
    const evaluated = (await client.send(
      "Runtime.evaluate",
      { expression: checkExpression, returnByValue: true },
      sessionId,
    )) as { result?: { value?: unknown } };
    if (evaluated.result?.value === true) {
      const waitedMs = Date.now() - startedAt;
      const targetDesc = [
        selector ? `元素 ${selector}` : "",
        text ? `文本「${text}」` : "",
      ]
        .filter(Boolean)
        .join(" 且包含 ");
      return {
        waitedMs,
        detail: `已等到${targetDesc}出现（耗时 ${waitedMs}ms）`,
      };
    }
    if (Date.now() >= deadline) {
      const targetDesc = [
        selector ? `元素 ${selector}` : "",
        text ? `文本「${text}」` : "",
      ]
        .filter(Boolean)
        .join(" 且包含 ");
      throw new CdpError(
        "command_failed",
        `等待超时（${timeoutMs}ms）：页面未出现${targetDesc}。`,
      );
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))),
    );
  }
}

/** 向页面的 `input[type="file"]` 传入已校验通过的本地文件路径。 */
export async function uploadFiles(
  client: CdpClient,
  sessionId: string,
  options: { selector?: string | undefined; files: string[] },
): Promise<{ selector: string; files: string[] }> {
  if (options.files.length === 0) {
    throw new CdpError("command_failed", "upload 至少需要一个文件路径。");
  }
  const selector = options.selector?.trim() || 'input[type="file"]';
  const inspectResult = (await client.send(
    "Runtime.evaluate",
    {
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return JSON.stringify({ found: false });
        const isFileInput = el.tagName === "INPUT" && String(el.type || "").toLowerCase() === "file";
        return JSON.stringify({ found: true, isFileInput });
      })()`,
      returnByValue: true,
    },
    sessionId,
  )) as { result?: { value?: unknown } };
  const raw = inspectResult.result?.value;
  if (typeof raw !== "string") {
    throw new CdpError("command_failed", `检查文件上传元素失败：${selector}`);
  }
  const inspected = JSON.parse(raw) as {
    found?: boolean;
    isFileInput?: boolean;
  };
  if (!inspected.found) {
    throw new CdpError(
      "command_failed",
      `页面上找不到文件上传元素：${selector}`,
    );
  }
  if (!inspected.isFileInput) {
    throw new CdpError(
      "command_failed",
      `目标元素不是文件输入框（input[type="file"]）：${selector}`,
    );
  }

  const remote = (await client.send(
    "Runtime.evaluate",
    {
      expression: `document.querySelector(${JSON.stringify(selector)})`,
      returnByValue: false,
    },
    sessionId,
  )) as { result?: { objectId?: string } };
  const objectId = remote.result?.objectId;
  if (!objectId) {
    throw new CdpError("command_failed", `无法获取文件输入框引用：${selector}`);
  }
  try {
    await client.send("DOM.enable", {}, sessionId).catch(() => undefined);
    await client.send(
      "DOM.setFileInputFiles",
      { files: options.files, objectId },
      sessionId,
    );
    return { selector, files: options.files };
  } finally {
    await client
      .send("Runtime.releaseObject", { objectId }, sessionId)
      .catch(() => undefined);
  }
}

async function sendKeyPress(
  client: CdpClient,
  sessionId: string,
  base: Record<string, unknown>,
  text?: string,
) {
  await client.send(
    "Input.dispatchKeyEvent",
    { type: "keyDown", ...base, ...(text ? { text } : {}) },
    sessionId,
  );
  await client.send(
    "Input.dispatchKeyEvent",
    { type: "keyUp", ...base },
    sessionId,
  );
}

// ─────────────────────────── 面板内实时视图（画面流 + 交互转发）───────────────────────────
//
// 右栏浏览器面板显示的是**受控浏览器的画面**（而不是 iframe）：iframe 是跨源的，
// 既挂不上调试工具也注不进脚本。画面流走 CDP 的 `Page.startScreencast`，交互回填走
// `Input.dispatch*`——坐标一律是**视口 CSS px**（调用方按面板里的显示尺寸换算）。

/** 开始推画面帧（jpeg）。 */
export async function startScreencast(
  client: CdpClient,
  sessionId: string,
  options: {
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    everyNthFrame?: number;
  } = {},
): Promise<void> {
  // 先 enable：不 enable 时部分版本一条帧都不发
  await client.send("Page.enable", {}, sessionId).catch(() => undefined);
  await client.send(
    "Page.startScreencast",
    {
      format: "jpeg",
      quality: options.quality ?? 55,
      maxWidth: options.maxWidth ?? 1600,
      maxHeight: options.maxHeight ?? 1200,
      everyNthFrame: options.everyNthFrame ?? 1,
    },
    sessionId,
  );
}

export async function stopScreencast(
  client: CdpClient,
  sessionId: string,
): Promise<void> {
  await client
    .send("Page.stopScreencast", {}, sessionId)
    .catch(() => undefined);
}

/**
 * 确认收到一帧。
 *
 * **不 ack 就没有下一帧**（Chrome 的背压机制）：所以 ack 必须发生在**这一帧写完/发完之后**，
 * 否则要么丢帧、要么把内存堆爆。参数 `frameSessionId` 是帧事件自带的数字 `sessionId`
 * （与 CDP 会话 id 那个字符串同名不同物，别混）。
 */
export async function ackScreencastFrame(
  client: CdpClient,
  sessionId: string,
  frameSessionId: number,
): Promise<void> {
  await client
    .send("Page.screencastFrameAck", { sessionId: frameSessionId }, sessionId)
    .catch(() => undefined);
}

/** 视口 CSS 尺寸（坐标映射与「自由尺寸」都用它）。 */
export async function readViewport(
  client: CdpClient,
  sessionId: string,
): Promise<{ width: number; height: number; scale: number }> {
  /**
   * 交互坐标口径 = `innerWidth/innerHeight`（含滚动条宽度），与画面流和
   * `Input.dispatchMouseEvent` 同一坐标空间。不能用 layout metrics 的
   * `clientWidth`：它扣掉滚动条（百度页实测 909 vs 926），面板按 909/926 缩放
   * 会把点击整体左移最多 17px——小控件（18px 的控制台按钮）被点空，
   * 看起来像「按钮没反应/页面卡死」（真机取证：点击落到按钮条容器而非按钮）。
   */
  const evaluated = (await client.send(
    "Runtime.evaluate",
    {
      expression:
        "JSON.stringify({ w: window.innerWidth, h: window.innerHeight })",
      returnByValue: true,
    },
    sessionId,
  )) as { result?: { value?: unknown } };
  let width = 0;
  let height = 0;
  if (typeof evaluated.result?.value === "string") {
    try {
      const parsed = JSON.parse(evaluated.result.value) as {
        w?: number;
        h?: number;
      };
      width = Math.round(Number(parsed.w) || 0);
      height = Math.round(Number(parsed.h) || 0);
    } catch {
      // 读不到就退 layout metrics（下面兜底）
    }
  }
  if (width > 0 && height > 0) {
    return { width, height, scale: 1 };
  }
  const metrics = (await client.send(
    "Page.getLayoutMetrics",
    {},
    sessionId,
  )) as {
    cssVisualViewport?: {
      clientWidth: number;
      clientHeight: number;
      scale?: number;
    };
    cssLayoutViewport?: { clientWidth: number; clientHeight: number };
  };
  const viewport = metrics.cssVisualViewport ?? metrics.cssLayoutViewport;
  return {
    width: Math.round(viewport?.clientWidth ?? 0),
    height: Math.round(viewport?.clientHeight ?? 0),
    scale: metrics.cssVisualViewport?.scale ?? 1,
  };
}

/**
 * 真实改变页面视口尺寸（「自由尺寸」用它：900px 宽就是真的按 900px 排版，不是把图缩一下）。
 * 传 `null` 还原成窗口尺寸。
 */
export async function setViewportOverride(
  client: CdpClient,
  sessionId: string,
  size: { width: number; height: number } | null,
): Promise<void> {
  if (!size) {
    await client
      .send("Emulation.clearDeviceMetricsOverride", {}, sessionId)
      .catch(() => undefined);
    return;
  }
  await client.send(
    "Emulation.setDeviceMetricsOverride",
    {
      width: Math.round(size.width),
      height: Math.round(size.height),
      // 0 = 沿用当前缩放因子（不放大像素，画面仍是 1:1 CSS px）
      deviceScaleFactor: 0,
      mobile: false,
      screenWidth: Math.round(size.width),
      screenHeight: Math.round(size.height),
    },
    sessionId,
  );
}

/** 面板内鼠标（坐标是视口 CSS px）。`buttons` 位掩码：拖拽中要带 1，否则页面收不到 drag。 */
export async function dispatchMouse(
  client: CdpClient,
  sessionId: string,
  event: {
    type: "mousePressed" | "mouseReleased" | "mouseMoved";
    x: number;
    y: number;
    button?: "left" | "right" | "middle" | "none";
    buttons?: number;
    clickCount?: number;
    modifiers?: number;
  },
): Promise<void> {
  await client.send(
    "Input.dispatchMouseEvent",
    {
      type: event.type,
      x: Math.round(event.x),
      y: Math.round(event.y),
      button: event.button ?? "left",
      buttons: event.buttons ?? (event.type === "mouseReleased" ? 0 : 1),
      clickCount: event.clickCount ?? 1,
      modifiers: event.modifiers ?? 0,
    },
    sessionId,
  );
}

/** 面板内滚轮（坐标是视口 CSS px；`deltaY > 0` = 向下滚）。 */
export async function dispatchWheel(
  client: CdpClient,
  sessionId: string,
  event: { x: number; y: number; deltaX?: number; deltaY?: number },
): Promise<void> {
  await client.send(
    "Input.dispatchMouseEvent",
    {
      type: "mouseWheel",
      x: Math.round(event.x),
      y: Math.round(event.y),
      deltaX: event.deltaX ?? 0,
      deltaY: event.deltaY ?? 0,
    },
    sessionId,
  );
}

/** 面板内按键：命名键走虚拟键码，可打印字符走 insertText（中文输入法合成的结果也走它）。 */
export async function dispatchKey(
  client: CdpClient,
  sessionId: string,
  event: { key: string; code?: string; modifiers?: number },
): Promise<void> {
  const named = NAMED_KEYS[event.key];
  if (!named) {
    if (event.key.length > 0) {
      await typeText(client, sessionId, event.key);
    }
    return;
  }
  const base: Record<string, unknown> = {
    key: event.key === "Space" ? " " : event.key,
    code: event.code || named.code,
    windowsVirtualKeyCode: named.vk,
    nativeVirtualKeyCode: named.vk,
    modifiers: event.modifiers ?? 0,
  };
  // rawKeyDown 只派发按下事件；Enter 和空格需要字符才能激活原生按钮。
  await sendKeyPress(client, sessionId, base, named.text);
}
