import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";

/**
 * OpenDesign 本地原生存储与预览引擎（默认承载，无需 Docker 容器）。
 *
 * 职责边界：
 * - 直接在 `<dataDir>/open-design-projects/` 目录读写设计项目、HTML/Markdown/二进制资源与文件版本历史；
 * - 提供与上游守护进程完全同构的进程内 `fetch` 接口（零 TCP/HTTP 回环开销），使
 *   `open-design-host.ts` 的全部路由与 agent 工具无需双份实现即可亚毫秒级运行；
 * - 为浏览器沙盒 iframe 提供带项目级 HMAC 签名令牌的只读静态预览读取方法，支持 ETag 缓存与路径越界拦截。
 */

/** 进程内分发用的固定虚拟源地址（只用于本地 fetch 路由解析，不对外发网络请求）。 */
export const OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN = "http://open-design.local";

/** 浏览器预览路由前缀（与 `open-design-host.ts` 注册的 Fastify 路由一致）。 */
export const OPEN_DESIGN_LOCAL_PREVIEW_PREFIX =
  "/api/open-design/host/local-preview";

const MAX_VERSIONS_PER_FILE = 100;
const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/u;

interface StoredProjectMeta {
  id: string;
  name: string;
  designSystemId: string | null;
  entryFile: string | null;
  pendingPrompt?: string;
  createdAt: number;
  updatedAt: number;
}

interface StoredVersionEntry {
  id: string;
  label: string;
  version: number;
  createdAt: number;
  size: number;
}

interface StoredDesignSystem {
  id: string;
  title: string;
  category: string | null;
  summary: string | null;
  swatches: string[];
  designMd?: string;
}

interface StoredExtraction {
  id: string;
  status: "ready" | "error";
  designSystemId: string | null;
  title: string | null;
  error: string | null;
}

interface StoredDeployConfig {
  providerId: string;
  token?: string | undefined;
  teamId?: string | undefined;
  teamSlug?: string | undefined;
  accountId?: string | undefined;
  target?: string | undefined;
}

export interface LocalPreviewFileResult {
  ok: true;
  bytes: Buffer;
  contentType: string;
  etag: string;
  isHtml: boolean;
}

export interface LocalPreviewFileError {
  ok: false;
  status: 400 | 403 | 404;
  message: string;
}

export interface LocalOpenDesignEngine {
  /** 进程内兼容 Fetch API 的调度器，替代向外部 Docker 容器发 HTTP 请求。 */
  fetch: typeof fetch;
  /** 读取带 HMAC 令牌校验的项目静态预览文件，供 Fastify 预览路由响应浏览器。 */
  readPreviewFile(input: {
    projectId: string;
    token: string;
    relativePath: string;
  }): LocalPreviewFileResult | LocalPreviewFileError;
  /** 计算项目级预览签名令牌（供测试与内部预览地址生成使用）。 */
  signPreviewToken(projectId: string): string;
  /** 本地数据根目录路径。 */
  readonly rootDir: string;
}

const BUILTIN_DESIGN_SYSTEMS: readonly StoredDesignSystem[] = [
  {
    id: "kfw-editorial-light",
    title: "清爽编辑风（默认亮色）",
    category: "通用网站",
    summary: "高对比中性灰与暖白留白，适合落地页、产品介绍与文档型界面。",
    swatches: ["#FFFFFF", "#F8FAFC", "#0F172A", "#2563EB", "#E2E8F0"],
  },
  {
    id: "kfw-studio-dark",
    title: "深邃工作台（暗色专业）",
    category: "开发者与工具",
    summary: "深炭底色配克制高亮边框，适合控制台、数据面板与技术产品。",
    swatches: ["#0B0F19", "#111827", "#F8FAFC", "#38BDF8", "#1F2937"],
  },
  {
    id: "kfw-warm-craft",
    title: "暖纸工艺（品牌展示）",
    category: "品牌与内容",
    summary: "暖米纸张底色搭配陶土点缀色，适合生活方式、餐饮与创意工作室。",
    swatches: ["#FAF7F2", "#F1EAE0", "#1C1917", "#C2410C", "#D6CFC2"],
  },
];

const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

function isSafeId(value: string): boolean {
  return SAFE_ID_PATTERN.test(value);
}

/**
 * 规范化并校验项目内相对路径：拒绝绝对路径、Windows 盘符、上级跳转与控制字符。
 */
function normalizeRelativePath(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/gu, "/");
  if (!normalized || normalized.startsWith("/")) return null;
  if (/^[a-zA-Z]:/u.test(normalized)) return null;
  for (const ch of normalized) {
    if ((ch.codePointAt(0) ?? 0) < 32) return null;
  }
  const segments = normalized.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return null;
  }
  return segments.join("/");
}

/** 校验目标路径在根目录内且不存在符号链接逃逸。 */
function resolveContainedPath(
  baseDir: string,
  relativePath: string,
): string | null {
  const safeRelative = normalizeRelativePath(relativePath);
  if (!safeRelative) return null;
  const resolvedBase = resolve(baseDir);
  const candidate = resolve(resolvedBase, safeRelative);
  if (
    candidate !== resolvedBase &&
    !candidate.startsWith(`${resolvedBase}${sep}`)
  ) {
    return null;
  }
  // 检查已存在的最近祖先目录与目标本身是否经符号链接跳出 baseDir。
  if (existsSync(resolvedBase)) {
    const realBase = realpathSync(resolvedBase);
    let probe = candidate;
    while (!existsSync(probe) && probe !== resolvedBase) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (existsSync(probe)) {
      const realProbe = realpathSync(probe);
      if (
        realProbe !== realBase &&
        !realProbe.startsWith(`${realBase}${sep}`)
      ) {
        return null;
      }
    }
  }
  return candidate;
}

function classifyFileKind(name: string): string {
  const lower = extname(name).toLowerCase();
  if (lower === ".html" || lower === ".htm") return "html";
  if (lower === ".md") return "document";
  if (
    lower === ".png" ||
    lower === ".jpg" ||
    lower === ".jpeg" ||
    lower === ".gif" ||
    lower === ".webp" ||
    lower === ".svg"
  ) {
    return "image";
  }
  if (lower === ".css") return "style";
  if (lower === ".js" || lower === ".mjs" || lower === ".ts") return "script";
  return "file";
}

function mimeTypeForPath(relativePath: string): string {
  return (
    MIME_BY_EXTENSION[extname(relativePath).toLowerCase()] ??
    "application/octet-stream"
  );
}

function atomicWriteFile(
  filePath: string,
  data: string | Uint8Array,
  mode?: number,
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, data, mode ? { mode } : undefined);
    renameSync(tempPath, filePath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(status: number, message: string): Response {
  return jsonResponse({ error: { message } }, status);
}

function encodePreviewPathSegments(relativePath: string): string {
  return relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function hashFileKey(relativePath: string): string {
  return createHash("sha256").update(relativePath).digest("hex").slice(0, 32);
}

function maskToken(token: string | undefined): string {
  if (!token) return "";
  if (token.length <= 6) return "******";
  return `${token.slice(0, 3)}***${token.slice(-3)}`;
}

function extractDesignSystemFromMarkdown(input: {
  designMd?: string;
  description?: string;
}): StoredDesignSystem {
  const source =
    (input.designMd ?? "").trim() || (input.description ?? "").trim();
  const headingMatch = /^#\s+(.+)$/mu.exec(source);
  const title =
    headingMatch?.[1]?.trim().slice(0, 80) ||
    source.split(/\r?\n/u)[0]?.trim().slice(0, 60) ||
    "自定义设计体系";
  const swatches = Array.from(
    new Set(
      (source.match(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/gu) ?? []).map(
        (hex) => hex.toUpperCase(),
      ),
    ),
  ).slice(0, 8);
  const summaryLines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const summary = summaryLines[0]?.slice(0, 160) ?? null;
  return {
    id: `local-ds-${randomUUID().slice(0, 12)}`,
    title,
    category: "本地设计体系",
    summary,
    swatches:
      swatches.length > 0 ? swatches : ["#FFFFFF", "#0F172A", "#2563EB"],
    ...(input.designMd ? { designMd: input.designMd } : {}),
  };
}

export function createLocalOpenDesignEngine(options: {
  /** 本机数据目录（数据保存在 `<dataDir>/open-design-projects/`）。 */
  dataDir: string;
  /** 用于签发预览访问令牌的本地密钥。 */
  previewTokenSecret: string;
  /** 可选变更回调（可用于向前端 SSE 推送即时刷新）。 */
  onMutate?: (event: {
    kind: "project" | "file";
    projectId: string;
    file?: string;
  }) => void;
}): LocalOpenDesignEngine {
  const rootDir = join(options.dataDir, "open-design-projects");
  const projectsRoot = join(rootDir, "projects");
  const extractionsRoot = join(rootDir, "extractions");
  const appConfigPath = join(rootDir, "app-config.json");
  const designSystemsPath = join(rootDir, "design-systems.json");
  const deployConfigPath = join(rootDir, "deploy-config.json");

  const signPreviewToken = (projectId: string): string =>
    createHmac("sha256", options.previewTokenSecret)
      .update(`kfw-od-preview:v1:${projectId}`)
      .digest("hex")
      .slice(0, 32);

  const verifyPreviewToken = (projectId: string, token: string): boolean => {
    if (!token || !isSafeId(projectId)) return false;
    const expected = signPreviewToken(projectId);
    const actualBuf = Buffer.from(token, "utf8");
    const expectedBuf = Buffer.from(expected, "utf8");
    if (actualBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(actualBuf, expectedBuf);
  };

  const projectDir = (projectId: string) => join(projectsRoot, projectId);
  const projectMetaPath = (projectId: string) =>
    join(projectDir(projectId), "meta.json");
  const projectFilesDir = (projectId: string) =>
    join(projectDir(projectId), "files");
  const fileVersionsDir = (projectId: string, relativePath: string) =>
    join(projectDir(projectId), "versions", hashFileKey(relativePath));

  const readProjectMeta = (projectId: string): StoredProjectMeta | null => {
    if (!isSafeId(projectId)) return null;
    return readJsonFile<StoredProjectMeta>(projectMetaPath(projectId));
  };

  const writeProjectMeta = (meta: StoredProjectMeta): void => {
    atomicWriteFile(
      projectMetaPath(meta.id),
      `${JSON.stringify(meta, null, 2)}\n`,
    );
  };

  const listProjectFiles = (
    projectId: string,
    meta: StoredProjectMeta,
  ): Array<{
    name: string;
    path: string;
    kind: string;
    size: number;
    updatedAt: number;
    artifactManifest?: { entry: string };
  }> => {
    const filesRoot = projectFilesDir(projectId);
    if (!existsSync(filesRoot)) return [];
    const collected: Array<{
      name: string;
      path: string;
      kind: string;
      size: number;
      updatedAt: number;
    }> = [];
    const walk = (dir: string, prefix: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.endsWith(".tmp")) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (entry.isFile()) {
          try {
            const stat = statSync(full);
            collected.push({
              name: rel,
              path: rel,
              kind: classifyFileKind(rel),
              size: stat.size,
              updatedAt: stat.mtimeMs,
            });
          } catch {
            // 并发删除时跳过
          }
        }
      }
    };
    walk(filesRoot, "");
    collected.sort((left, right) => left.name.localeCompare(right.name));
    const entryFile =
      (meta.entryFile && collected.some((file) => file.name === meta.entryFile)
        ? meta.entryFile
        : null) ??
      collected.find((file) => file.kind === "html")?.name ??
      null;
    return collected.map((file) => ({
      ...file,
      ...(entryFile && file.name === entryFile
        ? { artifactManifest: { entry: entryFile } }
        : {}),
    }));
  };

  const readVersionIndex = (
    projectId: string,
    relativePath: string,
  ): StoredVersionEntry[] => {
    const indexPath = join(
      fileVersionsDir(projectId, relativePath),
      "index.json",
    );
    const parsed = readJsonFile<StoredVersionEntry[]>(indexPath);
    return Array.isArray(parsed) ? parsed : [];
  };

  const recordVersion = (
    projectId: string,
    relativePath: string,
    bytes: Buffer,
    label?: string,
  ): StoredVersionEntry => {
    const versionsDir = fileVersionsDir(projectId, relativePath);
    mkdirSync(versionsDir, { recursive: true });
    const existing = readVersionIndex(projectId, relativePath);
    const nextNumber =
      existing.reduce((max, item) => Math.max(max, item.version), 0) + 1;
    const entry: StoredVersionEntry = {
      id: `v${nextNumber}-${randomUUID().slice(0, 8)}`,
      label: label?.trim() || `Version ${nextNumber}`,
      version: nextNumber,
      createdAt: Date.now(),
      size: bytes.byteLength,
    };
    atomicWriteFile(join(versionsDir, `${entry.id}.bin`), bytes);
    const updated = [entry, ...existing];
    if (updated.length > MAX_VERSIONS_PER_FILE) {
      const removed = updated.splice(MAX_VERSIONS_PER_FILE);
      for (const stale of removed) {
        rmSync(join(versionsDir, `${stale.id}.bin`), { force: true });
      }
    }
    atomicWriteFile(
      join(versionsDir, "index.json"),
      `${JSON.stringify(updated, null, 2)}\n`,
    );
    return entry;
  };

  const readAppConfig = (): Record<string, unknown> => {
    const saved = readJsonFile<Record<string, unknown>>(appConfigPath);
    return {
      agentId: "kenfutwork-local",
      onboardingCompleted: true,
      ...(saved ?? {}),
    };
  };

  const readDesignSystems = (): StoredDesignSystem[] => {
    const custom = readJsonFile<StoredDesignSystem[]>(designSystemsPath);
    const validCustom = Array.isArray(custom) ? custom : [];
    return [...validCustom, ...BUILTIN_DESIGN_SYSTEMS];
  };

  const readDeployConfigs = (): Record<string, StoredDeployConfig> => {
    const saved =
      readJsonFile<Record<string, StoredDeployConfig>>(deployConfigPath);
    return saved && typeof saved === "object" ? saved : {};
  };

  const readPreviewFile: LocalOpenDesignEngine["readPreviewFile"] = ({
    projectId,
    token,
    relativePath,
  }) => {
    if (!isSafeId(projectId)) {
      return { ok: false, status: 400, message: "画布 id 格式不正确。" };
    }
    if (!verifyPreviewToken(projectId, token)) {
      return { ok: false, status: 403, message: "预览令牌无效。" };
    }
    const meta = readProjectMeta(projectId);
    if (!meta) {
      return { ok: false, status: 404, message: "本地画布项目不存在。" };
    }
    const fullPath = resolveContainedPath(
      projectFilesDir(projectId),
      relativePath,
    );
    if (!fullPath) {
      return { ok: false, status: 400, message: "预览文件路径不合法。" };
    }
    if (!existsSync(fullPath)) {
      return { ok: false, status: 404, message: "预览文件不存在。" };
    }
    let stat: Stats;
    try {
      stat = statSync(fullPath);
    } catch {
      return { ok: false, status: 404, message: "预览文件不存在。" };
    }
    if (!stat.isFile()) {
      return { ok: false, status: 404, message: "预览目标不是文件。" };
    }
    const bytes = readFileSync(fullPath);
    const etag = `"od-${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    const contentType = mimeTypeForPath(relativePath);
    const lowerExt = extname(relativePath).toLowerCase();
    return {
      ok: true,
      bytes,
      contentType,
      etag,
      isHtml: lowerExt === ".html" || lowerExt === ".htm",
    };
  };

  const parseJsonBody = async (
    init?: RequestInit,
  ): Promise<Record<string, unknown>> => {
    const raw = init?.body;
    if (typeof raw !== "string" || !raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };

  const handleRequest = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const url = new URL(rawUrl, OPEN_DESIGN_LOCAL_INTERNAL_ORIGIN);
    const pathname = url.pathname;

    // 1. 进程内直接读取本地预览文件（供 open-design-host.ts 读正文/归档/同步，零网络开销）
    if (
      method === "GET" &&
      pathname.startsWith(`${OPEN_DESIGN_LOCAL_PREVIEW_PREFIX}/`)
    ) {
      const tail = pathname.slice(OPEN_DESIGN_LOCAL_PREVIEW_PREFIX.length + 1);
      const firstSlash = tail.indexOf("/");
      const secondSlash =
        firstSlash >= 0 ? tail.indexOf("/", firstSlash + 1) : -1;
      if (firstSlash < 0 || secondSlash < 0) {
        return errorResponse(400, "预览地址格式不正确。");
      }
      const projectId = decodeURIComponent(tail.slice(0, firstSlash));
      const token = decodeURIComponent(tail.slice(firstSlash + 1, secondSlash));
      const relativePath = tail
        .slice(secondSlash + 1)
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
      const result = readPreviewFile({ projectId, token, relativePath });
      if (!result.ok) return errorResponse(result.status, result.message);
      return new Response(new Uint8Array(result.bytes), {
        status: 200,
        headers: {
          "content-type": result.contentType,
          etag: result.etag,
        },
      });
    }

    // 2. 健康检查与引擎就绪信息
    if (method === "GET" && pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        mode: "local",
        engine: "kenfutwork-local",
      });
    }
    if (method === "GET" && pathname === "/api/agents") {
      return jsonResponse({
        agents: [{ id: "kenfutwork-local", available: true }],
      });
    }
    if (method === "GET" && pathname === "/api/app-config") {
      return jsonResponse({ config: readAppConfig() });
    }
    if (method === "PUT" && pathname === "/api/app-config") {
      const body = await parseJsonBody(init);
      const next = { ...readAppConfig(), ...body };
      atomicWriteFile(
        appConfigPath,
        `${JSON.stringify(next, null, 2)}\n`,
        0o600,
      );
      return jsonResponse({ ok: true, config: next });
    }

    // 3. 项目列表与新建项目
    if (method === "GET" && pathname === "/api/projects") {
      if (!existsSync(projectsRoot)) return jsonResponse({ projects: [] });
      const projects: StoredProjectMeta[] = [];
      for (const entry of readdirSync(projectsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isSafeId(entry.name)) continue;
        const meta = readProjectMeta(entry.name);
        if (meta) projects.push(meta);
      }
      projects.sort((left, right) => right.updatedAt - left.updatedAt);
      return jsonResponse({ projects });
    }
    if (method === "POST" && pathname === "/api/projects") {
      const body = await parseJsonBody(init);
      const requestedId =
        typeof body.id === "string" && body.id.trim()
          ? body.id.trim()
          : randomUUID();
      if (!isSafeId(requestedId)) {
        return errorResponse(400, "项目 id 格式不正确。");
      }
      const existing = readProjectMeta(requestedId);
      if (existing) {
        return jsonResponse({ project: existing }, 200);
      }
      const now = Date.now();
      const meta: StoredProjectMeta = {
        id: requestedId,
        name:
          typeof body.name === "string" && body.name.trim()
            ? body.name.trim()
            : "未命名设计",
        designSystemId:
          typeof body.designSystemId === "string" && body.designSystemId.trim()
            ? body.designSystemId.trim()
            : null,
        entryFile: null,
        ...(typeof body.pendingPrompt === "string" && body.pendingPrompt.trim()
          ? { pendingPrompt: body.pendingPrompt.trim() }
          : {}),
        createdAt: now,
        updatedAt: now,
      };
      mkdirSync(projectFilesDir(requestedId), { recursive: true });
      writeProjectMeta(meta);
      options.onMutate?.({ kind: "project", projectId: requestedId });
      return jsonResponse({ project: meta }, 201);
    }

    // 4. 设计体系与品牌提取
    if (method === "GET" && pathname === "/api/design-systems") {
      return jsonResponse({ designSystems: readDesignSystems() });
    }
    if (method === "POST" && pathname === "/api/brands") {
      const body = await parseJsonBody(init);
      const designMd =
        typeof body.designMd === "string" ? body.designMd.trim() : "";
      const description =
        typeof body.description === "string" ? body.description.trim() : "";
      const siteUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!designMd && !description && siteUrl) {
        return errorResponse(
          400,
          "本地直读模式请粘贴 DESIGN.md 或设计描述；如需自动抓取外部网站，请在设置中填写外置 OpenDesign 服务地址。",
        );
      }
      if (!designMd && !description) {
        return errorResponse(400, "请提供 DESIGN.md 或设计描述。");
      }
      const created = extractDesignSystemFromMarkdown({
        designMd,
        description,
      });
      const existingCustom =
        readJsonFile<StoredDesignSystem[]>(designSystemsPath) ?? [];
      atomicWriteFile(
        designSystemsPath,
        `${JSON.stringify([created, ...existingCustom], null, 2)}\n`,
      );
      const extraction: StoredExtraction = {
        id: `ext-${randomUUID().slice(0, 12)}`,
        status: "ready",
        designSystemId: created.id,
        title: created.title,
        error: null,
      };
      atomicWriteFile(
        join(extractionsRoot, `${extraction.id}.json`),
        `${JSON.stringify(extraction, null, 2)}\n`,
      );
      return jsonResponse(
        {
          id: extraction.id,
          status: extraction.status,
          designSystemId: extraction.designSystemId,
        },
        202,
      );
    }
    const brandMatch = /^\/api\/brands\/([^/]+)$/u.exec(pathname);
    if (method === "GET" && brandMatch?.[1]) {
      const id = decodeURIComponent(brandMatch[1]);
      if (!isSafeId(id)) return errorResponse(400, "提取任务 id 格式不正确。");
      const extraction = readJsonFile<StoredExtraction>(
        join(extractionsRoot, `${id}.json`),
      );
      if (!extraction) return errorResponse(404, "没有这条提取任务。");
      return jsonResponse({
        meta: {
          id: extraction.id,
          status: extraction.status,
          designSystemId: extraction.designSystemId,
          error: extraction.error,
        },
        brand: extraction.title ? { name: extraction.title } : null,
      });
    }

    // 5. 部署配置与记录（静态发布在未配置外部守护进程时明确提示）
    if (method === "GET" && pathname === "/api/deploy/config") {
      const providerId =
        url.searchParams.get("providerId") ?? "cloudflare-pages";
      const all = readDeployConfigs();
      const entry = all[providerId];
      return jsonResponse({
        providerId,
        configured: Boolean(entry?.token),
        tokenMask: maskToken(entry?.token),
        teamId: entry?.teamId ?? "",
        teamSlug: entry?.teamSlug ?? "",
        accountId: entry?.accountId ?? "",
        target: entry?.target ?? "",
      });
    }
    if (method === "PUT" && pathname === "/api/deploy/config") {
      const body = await parseJsonBody(init);
      const providerId =
        typeof body.providerId === "string" && body.providerId.trim()
          ? body.providerId.trim()
          : "cloudflare-pages";
      const all = readDeployConfigs();
      const previous = all[providerId] ?? { providerId };
      const next: StoredDeployConfig = {
        providerId,
        token:
          typeof body.token === "string" && body.token.trim()
            ? body.token.trim()
            : body.clearToken === true
              ? undefined
              : previous.token,
        teamId: typeof body.teamId === "string" ? body.teamId : previous.teamId,
        teamSlug:
          typeof body.teamSlug === "string" ? body.teamSlug : previous.teamSlug,
        accountId:
          typeof body.accountId === "string"
            ? body.accountId
            : previous.accountId,
        target: typeof body.target === "string" ? body.target : previous.target,
      };
      all[providerId] = next;
      atomicWriteFile(
        deployConfigPath,
        `${JSON.stringify(all, null, 2)}\n`,
        0o600,
      );
      return jsonResponse({
        providerId,
        configured: Boolean(next.token),
        tokenMask: maskToken(next.token),
        teamId: next.teamId ?? "",
        teamSlug: next.teamSlug ?? "",
        accountId: next.accountId ?? "",
        target: next.target ?? "",
      });
    }
    if (method === "GET" && pathname === "/api/deploy/cloudflare-pages/zones") {
      return errorResponse(
        503,
        "当前为本地直读模式，暂不支持直接查询云端托管域名；如需云端发布，请在设置中配置外置 OpenDesign 服务地址。",
      );
    }

    // 6. 单项目路由（/api/projects/:id/...）
    const projectBaseMatch = /^\/api\/projects\/([^/]+)(\/.*)?$/u.exec(
      pathname,
    );
    if (projectBaseMatch?.[1]) {
      const projectId = decodeURIComponent(projectBaseMatch[1]);
      const subpath = projectBaseMatch[2] ?? "";
      const meta = readProjectMeta(projectId);
      if (!meta) return errorResponse(404, "项目不存在。");

      if (subpath === "" && method === "GET") {
        return jsonResponse({ project: meta });
      }
      if (subpath === "" && method === "PATCH") {
        const body = await parseJsonBody(init);
        const updated: StoredProjectMeta = {
          ...meta,
          ...(typeof body.name === "string" && body.name.trim()
            ? { name: body.name.trim() }
            : {}),
          ...(body.designSystemId === null ||
          typeof body.designSystemId === "string"
            ? { designSystemId: body.designSystemId }
            : {}),
          updatedAt: Date.now(),
        };
        writeProjectMeta(updated);
        options.onMutate?.({ kind: "project", projectId });
        return jsonResponse({ project: updated });
      }
      if (subpath === "/files" && method === "GET") {
        return jsonResponse({ files: listProjectFiles(projectId, meta) });
      }
      if (subpath === "/files" && method === "POST") {
        const body = await parseJsonBody(init);
        const rawName = typeof body.name === "string" ? body.name : "";
        const normalizedName = normalizeRelativePath(rawName);
        if (!normalizedName) {
          return errorResponse(400, "文件名不合法。");
        }
        const targetPath = resolveContainedPath(
          projectFilesDir(projectId),
          normalizedName,
        );
        if (!targetPath) {
          return errorResponse(400, "文件路径越界。");
        }
        const content = typeof body.content === "string" ? body.content : "";
        const encoding =
          body.encoding === "base64" ? ("base64" as const) : ("utf8" as const);
        const bytes =
          encoding === "base64"
            ? Buffer.from(content, "base64")
            : Buffer.from(content, "utf8");
        atomicWriteFile(targetPath, bytes);
        const kind = classifyFileKind(normalizedName);
        const shouldRecordVersion =
          kind === "html" || typeof body.versionSource === "string";
        const version = shouldRecordVersion
          ? recordVersion(
              projectId,
              normalizedName,
              bytes,
              typeof body.versionLabel === "string"
                ? body.versionLabel
                : undefined,
            )
          : null;
        const nextMeta: StoredProjectMeta = {
          ...meta,
          ...(kind === "html" && !meta.entryFile
            ? { entryFile: normalizedName }
            : {}),
          updatedAt: Date.now(),
        };
        writeProjectMeta(nextMeta);
        options.onMutate?.({
          kind: "file",
          projectId,
          file: normalizedName,
        });
        return jsonResponse({
          file: { name: normalizedName, kind },
          ...(version ? { version } : {}),
        });
      }

      if (subpath === "/preview-url" && method === "GET") {
        const rawFile = url.searchParams.get("file") ?? "";
        const normalizedName = normalizeRelativePath(rawFile);
        if (!normalizedName) return errorResponse(400, "缺少合法文件名。");
        const targetPath = resolveContainedPath(
          projectFilesDir(projectId),
          normalizedName,
        );
        if (!targetPath || !existsSync(targetPath)) {
          return errorResponse(404, "文件不存在。");
        }
        const token = signPreviewToken(projectId);
        return jsonResponse({
          url: `${OPEN_DESIGN_LOCAL_PREVIEW_PREFIX}/${encodeURIComponent(projectId)}/${encodeURIComponent(token)}/${encodePreviewPathSegments(normalizedName)}`,
          iframeSandbox: "allow-scripts allow-forms",
          opaqueOrigin: true,
        });
      }

      if (subpath === "/deployments" && method === "GET") {
        return jsonResponse({ deployments: [] });
      }
      if (subpath === "/deploy" && method === "POST") {
        return errorResponse(
          503,
          "当前为本地直读模式，暂不支持直接云端部署；如需发布到 Cloudflare Pages 或 Vercel，请在设置中配置外置 OpenDesign 服务地址。",
        );
      }

      // 版本恢复：POST /api/projects/:id/files/:name/versions/:versionId/restore
      const restoreMatch =
        /^\/files\/([^/]+)\/versions\/([^/]+)\/restore$/u.exec(subpath);
      if (restoreMatch?.[1] && restoreMatch[2] && method === "POST") {
        const fileName = normalizeRelativePath(
          decodeURIComponent(restoreMatch[1]),
        );
        const versionId = decodeURIComponent(restoreMatch[2]);
        if (!fileName || !isSafeId(versionId)) {
          return errorResponse(400, "文件名或版本 id 不合法。");
        }
        const versions = readVersionIndex(projectId, fileName);
        const targetVersion = versions.find((item) => item.id === versionId);
        const contentPath = join(
          fileVersionsDir(projectId, fileName),
          `${versionId}.bin`,
        );
        if (!targetVersion || !existsSync(contentPath)) {
          return errorResponse(404, "历史版本不存在。");
        }
        const targetPath = resolveContainedPath(
          projectFilesDir(projectId),
          fileName,
        );
        if (!targetPath) return errorResponse(400, "文件路径越界。");
        const bytes = readFileSync(contentPath);
        atomicWriteFile(targetPath, bytes);
        recordVersion(
          projectId,
          fileName,
          bytes,
          `恢复到 ${targetVersion.label}`,
        );
        writeProjectMeta({ ...meta, updatedAt: Date.now() });
        options.onMutate?.({ kind: "file", projectId, file: fileName });
        return jsonResponse({ ok: true });
      }

      // 单版本正文：GET /api/projects/:id/files/:name/versions/:versionId
      const versionDetailMatch = /^\/files\/([^/]+)\/versions\/([^/]+)$/u.exec(
        subpath,
      );
      if (
        versionDetailMatch?.[1] &&
        versionDetailMatch[2] &&
        method === "GET"
      ) {
        const fileName = normalizeRelativePath(
          decodeURIComponent(versionDetailMatch[1]),
        );
        const versionId = decodeURIComponent(versionDetailMatch[2]);
        if (!fileName || !isSafeId(versionId)) {
          return errorResponse(400, "文件名或版本 id 不合法。");
        }
        const versions = readVersionIndex(projectId, fileName);
        const targetVersion = versions.find((item) => item.id === versionId);
        const contentPath = join(
          fileVersionsDir(projectId, fileName),
          `${versionId}.bin`,
        );
        if (!targetVersion || !existsSync(contentPath)) {
          return errorResponse(404, "历史版本不存在。");
        }
        return jsonResponse({
          version: {
            id: targetVersion.id,
            label: targetVersion.label,
            version: targetVersion.version,
            createdAt: targetVersion.createdAt,
          },
          content: readFileSync(contentPath, "utf8"),
        });
      }

      // 版本列表：GET /api/projects/:id/files/:name/versions
      const versionsListMatch = /^\/files\/([^/]+)\/versions$/u.exec(subpath);
      if (versionsListMatch?.[1] && method === "GET") {
        const fileName = normalizeRelativePath(
          decodeURIComponent(versionsListMatch[1]),
        );
        if (!fileName) return errorResponse(400, "文件名不合法。");
        const versions = readVersionIndex(projectId, fileName);
        return jsonResponse({
          versions: versions.map((item, index) => ({
            ...item,
            current: index === 0,
          })),
        });
      }

      // 删除文件：DELETE /api/projects/:id/files/:name
      const deleteFileMatch = /^\/files\/([^/]+)$/u.exec(subpath);
      if (deleteFileMatch?.[1] && method === "DELETE") {
        const fileName = normalizeRelativePath(
          decodeURIComponent(deleteFileMatch[1]),
        );
        if (!fileName) return errorResponse(400, "文件名不合法。");
        const targetPath = resolveContainedPath(
          projectFilesDir(projectId),
          fileName,
        );
        if (!targetPath || !existsSync(targetPath)) {
          return errorResponse(404, "文件不存在。");
        }
        rmSync(targetPath, { force: true });
        if (meta.entryFile === fileName) {
          writeProjectMeta({ ...meta, entryFile: null, updatedAt: Date.now() });
        } else {
          writeProjectMeta({ ...meta, updatedAt: Date.now() });
        }
        options.onMutate?.({ kind: "file", projectId, file: fileName });
        return jsonResponse({ ok: true });
      }
    }

    return errorResponse(404, `本地引擎未实现接口：${method} ${pathname}`);
  };

  return {
    fetch: handleRequest as typeof fetch,
    readPreviewFile,
    signPreviewToken,
    rootDir,
  };
}
