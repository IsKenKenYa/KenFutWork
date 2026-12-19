/**
 * 静态网页抓取与元素提取（`browser_open` 工具的执行面，R5-4「允许 AI 控制浏览器」）。
 *
 * **为什么是服务端抓取而不是读 iframe 的 DOM**：目标页面与工作台跨源，读不到 DOM；
 * 只有 CDP / 浏览器扩展能拿到渲染后的 DOM。这一版做的是**静态快照**：
 * 服务端把页面 HTML 抓回来，提取纯文本与可交互元素（链接/按钮/输入/图片/标题）。
 * 边界如实写在工具描述里：脚本渲染出来的内容、登录态页面、提交后的表单都看不到。
 *
 * 安全口径（这是唯一一处「服务端替用户访问任意 URL」的地方，故逐条写死）：
 * - 只允许 http/https；
 * - 只拦**云元数据地址**（169.254.169.254 / 100.100.100.200），不拦内网——
 *   自托管/桌面形态下「抓本机 dev server」正是主要用法；
 * - 8 秒超时、512KB 上限、最多 3 次重定向（超出即报错而不是继续跟）。
 */

export const BROWSER_FETCH_TIMEOUT_MS = 8_000;
export const BROWSER_FETCH_MAX_BYTES = 512 * 1024;
export const BROWSER_FETCH_MAX_REDIRECTS = 3;

/**
 * 抓取请求的 UA（单一出处）：搜索插件的网页通道（Bing RSS）与这里的快照抓取
 * 用同一张脸，免得两条功能对同一站点表现不一致。
 */
export const BROWSER_FETCH_USER_AGENT =
  "KenFutWork/1.0 (+local agent workspace)";

/** 云元数据地址：抓它没有任何产品价值，只有 SSRF 风险。 */
const BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "100.100.100.200",
  "metadata.google.internal",
]);

export interface PageElement {
  tag: string;
  /** 元素上能看到的文字（按钮/链接/标题）；输入类给 placeholder 或 name。 */
  text: string;
  /** 定位提示（**不是**严格 CSS 选择器）：id/href/name/type 这类稳定属性。 */
  hint: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
}

/**
 * 浏览器能力的 **Service Definition**（能力缝三元组：定义 + 提供者 + 消费方）。
 * 静态抓取的消费方是 search 插件的网页通道（经 ctx 借同一份限流与拦截）；
 * `browser_open` 工具直接用 `fetchPageSnapshot`；面板数据面走 `cdp` 会话。
 */
export interface BrowserService {
  /**
   * 静态快照（无需浏览器）：抓 HTML 提元素。
   *
   * 选项与 `fetchPageSnapshot` 同一形状。`hostPolicy` 由服务构造方注入，
   * 调用方不需要也不应该自己传。
   */
  snapshot(url: string, options?: FetchPageOptions): Promise<PageSnapshot>;
  /** CDP 会话（「连接到 Chrome」/「自动截图」/ 元素选择器的执行面；未连接时各方法抛可读错误）。 */
  cdp: import("./cdp-session.js").CdpBrowserSession;
}

/**
 * 浏览器服务：`snapshot` 是服务端替用户访问任意地址的唯一出口，
 * 因此网络安全规则（`hostPolicy`）由构造方注入，所有消费方（`browser_open`、
 * `web_search` 网页通道）自动同一条裁决，不需要各自接一遍。
 */
export function createBrowserService(
  cdp: import("./cdp-session.js").CdpBrowserSession,
  hostPolicy?: FetchPageOptions["hostPolicy"],
  /** 「SSL 证书校验」开关（设置 → 权限 → 网络安全）；缺省校验。 */
  tlsVerification?: () => boolean,
): BrowserService {
  return {
    snapshot: (url, options) => {
      const verify = tlsVerification?.();
      return fetchPageSnapshot(url, {
        ...(options ?? {}),
        ...(hostPolicy ? { hostPolicy } : {}),
        ...(verify === false ? { tlsVerification: false } : {}),
      });
    },
    cdp,
  };
}

export class BrowserFetchError extends Error {
  readonly code: "invalid_url" | "blocked_host" | "fetch_failed" | "too_large";
  constructor(code: BrowserFetchError["code"], message: string) {
    super(message);
    this.name = "BrowserFetchError";
    this.code = code;
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  middot: "·",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
};

/** HTML 实体还原（与前端 search-results 同一套常见实体；未知实体原样保留）。 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g,
    (match, body: string) => {
      if (body.startsWith("#")) {
        const isHex = body[1] === "x" || body[1] === "X";
        const code = Number.parseInt(
          body.slice(isHex ? 2 : 1),
          isHex ? 16 : 10,
        );
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return ENTITIES[body.toLowerCase()] ?? match;
    },
  );
}

/**
 * 剥掉不会作为「正文」呈现的三段：脚本、样式、注释。
 * 漏掉这一步时正文里会混进 JS 源码（实测 `var x = 1;` 出现在页面文本里）。
 */
function stripNonContent(html: string): string {
  let result = html;
  let previous: string;
  do {
    previous = result;
    result = result
      .replace(/<script\b[\s\S]*?<\/script[^>]*>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style[^>]*>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ");
  } while (result !== previous);
  return result;
}

function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 取一个属性的值（双引号 / 单引号 / 裸值三种写法都吃）。
 *
 * **必须用 String.raw**：写成普通模板字符串时 `\b`、`\s` 会被当成转义（`\b` = 退格符），
 * 拼出来的正则根本不匹配属性——实测「所有链接的定位提示都退化成 `a`」。
 */
function attr(tag: string, name: string): string | null {
  const pattern = String.raw`\b${name}\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))`;
  const match = new RegExp(pattern, "i").exec(tag);
  if (!match) return null;
  return decodeEntities(match[2] ?? match[3] ?? match[4] ?? "").trim() || null;
}

/**
 * 从 HTML 里提取「可交互元素」。
 *
 * 顺序即文档顺序（界面按这个顺序列），每类各取前 {@link limit} 条：
 * 链接 / 按钮 / 输入 / 图片 / 标题。**不做 DOM 解析**（服务端没有 DOM）——
 * 正则够用，且结果里给的是「文字 + 提示」，不承诺严格选择器（见 PageElement.hint 注释）。
 */
export function extractElements(html: string, limit = 40): PageElement[] {
  const cleaned = stripNonContent(html);
  const elements: PageElement[] = [];
  const push = (element: PageElement) => {
    if (elements.length < limit && element.text) elements.push(element);
  };

  for (const match of cleaned.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    const text = stripTags(match[0].replace(tag, "")).slice(0, 120);
    const href = attr(tag, "href");
    push({
      tag: "a",
      text,
      hint: href ? `a[href="${href}"]` : "a",
    });
  }
  for (const match of cleaned.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/gi)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    const text = stripTags(match[0].replace(tag, "")).slice(0, 120);
    const id = attr(tag, "id");
    push({ tag: "button", text, hint: id ? `button#${id}` : "button" });
  }
  for (const match of cleaned.matchAll(/<input\b[^>]*\/?>/gi)) {
    const tag = match[0];
    const type = attr(tag, "type") ?? "text";
    const name = attr(tag, "name");
    const placeholder = attr(tag, "placeholder");
    push({
      tag: "input",
      text: placeholder ?? name ?? `(${type})`,
      hint: `input[type="${type}"]${name ? `[name="${name}"]` : ""}`,
    });
  }
  for (const match of cleaned.matchAll(/<img\b[^>]*\/?>/gi)) {
    const tag = match[0];
    const alt = attr(tag, "alt");
    push({
      tag: "img",
      text: alt ?? "(图片)",
      hint: attr(tag, "src") ? "img" : "img",
    });
  }
  for (const match of cleaned.matchAll(/<h([1-6])\b[^>]*>[\s\S]*?<\/h\1>/gi)) {
    const level = match[1];
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    push({
      tag: `h${level}`,
      text: stripTags(match[0].replace(tag, "")).slice(0, 120),
      hint: `h${level}`,
    });
  }
  return elements;
}

/** 页面标题（<title>；没有就回落首个 h1）。 */
export function extractTitle(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (title) {
    const text = stripTags(title[1] ?? "");
    if (text) return text.slice(0, 200);
  }
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return h1 ? stripTags(h1[1] ?? "").slice(0, 200) : "";
}

export interface FetchPageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * 提取多少个元素（缺省 40）。
   *
   * 为什么需要调大：`extractElements` 是**从头截取**的，而搜索引擎结果页的头部导航
   * 本身就有二三十个链接——用默认 40 条抓 Bing，结果链接根本进不了列表
   * （2026-09-20 实测：`web_search` 网页通道恒返回 0 条）。搜索通道因此要显式调大。
   */
  elementLimit?: number;
  /**
   * 域名规则裁决（网络安全，参考 WorkBuddy 安全中心）。
   *
   * 这里是服务端替用户访问任意地址的**唯一出口**（`browser_open` 与 `web_search`
   * 的网页通道都走它），所以网络访问规则必须在抓取之前判。裁决由 permissions 插件
   * 提供（`checkUrlPolicy`），返回 `undefined` 表示规则未命中、按原行为放行。
   */
  hostPolicy?: (
    url: URL,
  ) => { decision: "allow" } | { decision: "deny"; reason: string } | undefined;
  /**
   * 是否校验目标站点的证书链（网络安全里的「SSL 证书校验」）。
   *
   * 缺省 `true`。关闭后允许抓取自签 / 内网证书站点——做法是给这个请求单独挂一个
   * 不校验证书的 undici dispatcher，不动进程级 TLS 设置（那会波及模型请求）。
   */
  tlsVerification?: boolean;
  /** 测试注入。 */
  fetchImpl?: typeof fetch;
}

/** 网络规则拒绝时抛的错误码（与 URL 本身的非法/被拦区分开）。 */
export class BrowserPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserPolicyError";
  }
}

/**
 * 不校验证书的 dispatcher（「SSL 证书校验」关闭时用）。
 *
 * 只作用于本模块的抓取请求：`fetch(url, { dispatcher })` 的 per-request 覆盖，
 * 不动全局 `NODE_TLS_REJECT_UNAUTHORIZED` —— 那会让进程里所有请求（含模型 API）
 * 一起失去证书校验。懒加载并在成功后缓存复用。
 */
let insecureDispatcher: unknown | null = null;
async function insecureTlsDispatcher(): Promise<unknown> {
  if (insecureDispatcher) return insecureDispatcher;
  const { Agent } = await import("undici");
  insecureDispatcher = new Agent({ connect: { rejectUnauthorized: false } });
  return insecureDispatcher;
}

function validateFetchTarget(url: URL, options: FetchPageOptions): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BrowserFetchError("invalid_url", "只支持 http / https 地址。");
  }
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase())) {
    throw new BrowserFetchError(
      "blocked_host",
      "这是云元数据地址（169.254.169.254 一类），不抓取。",
    );
  }
  // 网络访问规则（设置 → 权限 → 网络安全）：用户配的域名三态规则先于抓取。
  const policy = options.hostPolicy?.(url);
  if (policy?.decision === "deny") {
    throw new BrowserPolicyError(policy.reason);
  }
}

/**
 * 抓取一个 http/https 页面并给出快照（标题 + 正文文本 + 可交互元素）。
 * 失败一律抛 {@link BrowserFetchError}（可读原因，不返回半截结果）。
 */
export async function fetchPageSnapshot(
  rawUrl: string,
  options: FetchPageOptions = {},
): Promise<PageSnapshot> {
  let currentUrl: URL;
  try {
    currentUrl = new URL(rawUrl.trim());
  } catch {
    throw new BrowserFetchError("invalid_url", "地址不是合法 URL。");
  }
  validateFetchTarget(currentUrl, options);

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? BROWSER_FETCH_TIMEOUT_MS,
  );
  const dispatcher =
    options.tlsVerification === false && !options.fetchImpl
      ? await insecureTlsDispatcher()
      : undefined;
  let response: Response;
  try {
    let redirects = 0;
    while (true) {
      response = await fetchImpl(currentUrl.toString(), {
        redirect: "manual",
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
        headers: {
          // 明确的 UA：不少站点对无 UA 的请求直接回兜底页
          "user-agent": BROWSER_FETCH_USER_AGENT,
          accept: "text/html,application/xhtml+xml",
        },
      } as RequestInit);
      const isRedirect =
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308;
      if (!isRedirect) break;
      const location = response.headers.get("location");
      if (!location) break;
      if (redirects >= BROWSER_FETCH_MAX_REDIRECTS) {
        throw new BrowserFetchError(
          "fetch_failed",
          `重定向次数过多（> ${BROWSER_FETCH_MAX_REDIRECTS} 次）。`,
        );
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new BrowserFetchError("invalid_url", "重定向目标不是合法 URL。");
      }
      // 每次 3xx 跳转都重新执行协议、云元数据与域名策略校验，防止重定向绕过。
      validateFetchTarget(nextUrl, options);
      currentUrl = nextUrl;
      redirects += 1;
    }
  } catch (error) {
    clearTimeout(timer);
    if (
      error instanceof BrowserFetchError ||
      error instanceof BrowserPolicyError
    ) {
      throw error;
    }
    const reason =
      error instanceof Error && error.name === "AbortError"
        ? `抓取超时（> ${options.timeoutMs ?? BROWSER_FETCH_TIMEOUT_MS}ms）`
        : error instanceof Error
          ? error.message
          : String(error);
    throw new BrowserFetchError("fetch_failed", `抓取失败：${reason}`);
  }
  clearTimeout(timer);

  const finalUrl = response.url || currentUrl.toString();
  if (!response.ok) {
    throw new BrowserFetchError(
      "fetch_failed",
      `目标返回 HTTP ${response.status}（${finalUrl}）`,
    );
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const maxBytes = options.maxBytes ?? BROWSER_FETCH_MAX_BYTES;
  if (buffer.byteLength > maxBytes) {
    throw new BrowserFetchError(
      "too_large",
      `页面超过上限（${Math.round(buffer.byteLength / 1024)}KB > ${Math.round(maxBytes / 1024)}KB）。`,
    );
  }
  const html = buffer.toString("utf8");
  return {
    url: finalUrl,
    title: extractTitle(html),
    text: stripTags(stripNonContent(html)).slice(0, 20_000),
    elements: extractElements(html, options.elementLimit ?? 40),
  };
}
