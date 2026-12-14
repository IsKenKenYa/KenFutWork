import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  type Dirent,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from "node:http";
import { createServer as createTcpServer } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { Client } from "pg";

import { ensureStackEnvFile } from "./engine/install.js";

/**
 * flow 运行时托管（免手配）：插件安装后由宿主自动准备配置、数据库、网关与前端，
 * 应用重启或电脑重启后由同一条路径重新拉起。
 *
 * 边界：
 * - 只在本机实例（有 `databaseUrl`）且未显式配置外部 flow 地址时接管；
 * - 配置落在数据目录 `flow/flow-runtime.json`（0600），端口与密钥重启复用；
 * - 网关用 flow 自带构建产物 `dist/main.js`，前端用构建产物静态托管，
 *   不再依赖手工启动 `pnpm run start:dev` / `rsbuild dev`；
 * - 构建产物缺失时才构建；前端构建按网关地址校验，网关地址变化会重建。
 */

const CONFIG_FILE = "flow-runtime.json";
const ENV_FILE = "flow-runtime.env";
const FRONTEND_BUILD_MARKER = "frontend-build.json";
const GATEWAY_LOG = "gateway.log";
const GATEWAY_PID_FILE = "gateway.pid";
const GATEWAY_BUILD_LOG = "gateway-build.log";
const FRONTEND_BUILD_LOG = "frontend-build.log";

export const DEFAULT_FLOW_GATEWAY_PORT = 15010;
export const DEFAULT_FLOW_FRONTEND_PORT = 8190;

const DB_NAME = "futureflow";
/** 构建/启动的兜底等待：只在失败时生效，正常路径远小于它。 */
const BUILD_TIMEOUT_MS = 10 * 60_000;
const GATEWAY_READY_TIMEOUT_MS = 120_000;

export interface FlowManagedConfig {
  version: 1;
  sharedSecret: string;
  jwtSecret: string;
  encryptionSecret: string;
  /** 应用库没有口令时用于满足网关校验；本机 trust 形态下不参与认证。 */
  dbPassword: string;
  gatewayPort: number;
  frontendPort: number;
  createdAt: string;
}

export type FlowRuntimeState = "starting" | "ready" | "error" | "stopped";

export interface FlowRuntimeSnapshot {
  state: FlowRuntimeState;
  detail?: string;
  gatewayUrl: string;
  frontendUrl: string;
}

export function flowRuntimeDir(dataDir: string): string {
  return join(dataDir, "flow");
}

export function flowGatewayUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

export function flowFrontendUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

function randomSecret(): string {
  return randomBytes(32).toString("hex");
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const server = createTcpServer();
    server.unref();
    server.once("error", () => resolvePort(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolvePort(true));
    });
  });
}

async function pickFreePort(
  preferred: number,
  isFree: (port: number) => Promise<boolean>,
): Promise<number> {
  for (let offset = 0; offset < 50; offset += 1) {
    const candidate = preferred + offset;
    if (candidate > 65_535) break;
    if (await isFree(candidate)) return candidate;
  }
  throw new Error(`找不到空闲端口（从 ${preferred} 起试了 50 个）。`);
}

function parseConfig(file: string): FlowManagedConfig | null {
  if (!existsSync(file)) return null;
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object") return null;
  const config = parsed as Partial<FlowManagedConfig>;
  if (
    config.version !== 1 ||
    typeof config.sharedSecret !== "string" ||
    typeof config.jwtSecret !== "string" ||
    typeof config.encryptionSecret !== "string" ||
    typeof config.dbPassword !== "string" ||
    !Number.isInteger(config.gatewayPort) ||
    !Number.isInteger(config.frontendPort)
  )
    return null;
  return config as FlowManagedConfig;
}

/**
 * 读取本机 flow 运行配置；没有就按默认端口生成一份。坏文件只改名保留，不覆盖
 * （便于排查），随后重新生成。同步实现：插件装配期就要拿到端口与密钥去注册路由。
 */
export function loadOrCreateFlowManagedConfig(input: {
  dataDir: string;
  preferredGatewayPort?: number | undefined;
  preferredFrontendPort?: number | undefined;
}): FlowManagedConfig {
  const dir = flowRuntimeDir(input.dataDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, CONFIG_FILE);
  let existing: FlowManagedConfig | null = null;
  try {
    existing = parseConfig(file);
  } catch {
    const moved = `${file}.corrupt-${Date.now()}`;
    renameSync(file, moved);
    console.warn(`[flow] 运行配置损坏，已保留为 ${moved} 并重新生成。`);
  }
  if (existing) return existing;
  const config: FlowManagedConfig = {
    version: 1,
    sharedSecret: randomSecret(),
    jwtSecret: randomSecret(),
    encryptionSecret: randomSecret(),
    dbPassword: randomSecret(),
    gatewayPort: input.preferredGatewayPort ?? DEFAULT_FLOW_GATEWAY_PORT,
    frontendPort: input.preferredFrontendPort ?? DEFAULT_FLOW_FRONTEND_PORT,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return config;
}

/** 配置被端口冲突改写后落盘（前端端口变化不影响构建产物）。 */
export function writeFlowManagedConfig(
  dataDir: string,
  config: FlowManagedConfig,
): void {
  mkdirSync(flowRuntimeDir(dataDir), { recursive: true });
  writeFileSync(
    join(flowRuntimeDir(dataDir), CONFIG_FILE),
    `${JSON.stringify(config, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

/** 应用库连接串 → flow 独立库连接参数（同实例、独立 database）。 */
export function resolveFlowDatabase(databaseUrl: string): {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
} {
  const url = new URL(databaseUrl);
  return {
    host: url.hostname,
    port: url.port ? Number.parseInt(url.port, 10) : 5432,
    user: decodeURIComponent(url.username) || "postgres",
    password: decodeURIComponent(url.password),
    database: DB_NAME,
  };
}

/** 在应用库里准备 flow 独立数据库（幂等）。 */
export async function ensureFlowDatabase(
  databaseUrl: string,
  deps: { connect?: (url: string) => Client } = {},
): Promise<void> {
  const url = new URL(databaseUrl);
  url.pathname = "/postgres";
  const client =
    deps.connect?.(url.toString()) ??
    new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const existing = await client.query(
      "select 1 from pg_database where datname = $1",
      [DB_NAME],
    );
    if (existing.rowCount === 0) {
      await client.query(`create database "${DB_NAME.replaceAll('"', '""')}"`);
    }
  } catch (error) {
    throw new Error(
      `创建 flow 数据库失败：${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await client.end();
  }
}

/** 卸载清理 flow 插件引擎后，移除 `futureflow.dify_integrations` 中失效的默认控制面授权行（幂等、尽力而为）。 */
export async function clearFlowDifyDefaultAuthorization(
  databaseUrl: string,
  deps: { connect?: (url: string) => Client } = {},
): Promise<void> {
  const url = new URL(databaseUrl);
  url.pathname = `/${DB_NAME}`;
  const client =
    deps.connect?.(url.toString()) ??
    new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    await client.query(
      "DELETE FROM dify_integrations WHERE name = 'default' AND \"workflowId\" IS NULL",
    );
  } catch {
    // 库或表尚未创建时忽略，不阻断卸载流程。
  } finally {
    await client.end().catch(() => undefined);
  }
}

function readEnvFile(file: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/u)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/u.exec(line);
    if (match?.[1] !== undefined) values[match[1]] = match[2] ?? "";
  }
  return values;
}

/** 老的本机 flow 安装（flow/.env）里已有的 Dify 加密密钥；没有则 undefined。 */
function legacyEncryptionSecret(flowDir: string): string | undefined {
  for (const file of [
    join(flowDir, ".futureflow.runtime.env"),
    join(flowDir, ".env"),
  ]) {
    const value = readEnvFile(file).DIFY_KEY_ENCRYPTION_SECRET?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * 网关注入环境：端口/密钥/数据库/宿主回调地址全部由宿主生成，
 * Dify 管理员凭据与应用库连通性来自数据目录里的同一份安装状态。
 */
export function buildFlowGatewayEnv(input: {
  config: FlowManagedConfig;
  dataDir: string;
  database: Parameters<typeof resolveFlowDatabase>[0];
  serverPort: number;
  webOrigin: string;
}): Record<string, string> {
  const database = resolveFlowDatabase(input.database);
  const stackEnvFile = ensureStackEnvFile(input.dataDir);
  const stackEnv = readEnvFile(stackEnvFile);
  const frontendOrigin = flowFrontendUrl(input.config.frontendPort);
  const serverOrigin = `http://127.0.0.1:${input.serverPort}`;
  const hostOrigins = [
    input.webOrigin,
    frontendOrigin,
    frontendOrigin.replace("127.0.0.1", "localhost"),
    "http://tauri.localhost",
  ];
  const password = database.password || input.config.dbPassword;
  return {
    NODE_ENV: "development",
    GATEWAY_HOST: "127.0.0.1",
    GATEWAY_PORT: String(input.config.gatewayPort),
    GATEWAY_JWT_SECRET: input.config.jwtSecret,
    GATEWAY_BOOTSTRAP_ADMIN_ENABLED: "false",
    POSTGRES_HOST: database.host,
    POSTGRES_PORT: String(database.port),
    POSTGRES_DB: database.database,
    POSTGRES_USER: database.user,
    POSTGRES_PASSWORD: password,
    CORS_ORIGIN: [...new Set([input.webOrigin, frontendOrigin])].join(","),
    HOST_MODE: "embedded",
    HOST_SHARED_SECRET: input.config.sharedSecret,
    HOST_IDENTITY_VERIFY_URL: `${serverOrigin}/api/flow/host/identity`,
    HOST_CREDENTIALS_URL: `${serverOrigin}/api/flow/host/credentials`,
    HOST_PROJECT_FILES_URL: `${serverOrigin}/api/flow/host/project-files`,
    HOST_ALLOWED_ORIGINS: [...new Set(hostOrigins)].join(","),
    DIFY_API_BASE: stackEnv.DIFY_API_BASE ?? "http://127.0.0.1:15001/v1",
    DIFY_CONSOLE_BASE:
      stackEnv.DIFY_CONSOLE_BASE ?? "http://127.0.0.1:15001/console/api",
    // 启动期由实际探测决定：Dify 没就绪时不强行自动授权，否则网关会在
    // 重试 30 次后拒绝启动（首次安装镜像还没拉完时必然发生）。
    DIFY_AUTO_BOOTSTRAP: "false",
    DIFY_SYNC_LLM_PROVIDER: "false",
    DIFY_KEY_ENCRYPTION_SECRET: input.config.encryptionSecret,
    MEDIA_CREDENTIAL_ENCRYPTION_SECRET: input.config.encryptionSecret,
    DIFY_MEDIA_GATEWAY_URL: `http://host.docker.internal:${input.serverPort}`,
    DIFY_MEDIA_GATEWAY_HOST: "host.docker.internal",
    DIFY_MEDIA_GATEWAY_PORT: String(input.serverPort),
    DIFY_ADMIN_EMAIL: stackEnv.DIFY_ADMIN_EMAIL ?? "admin@kenfutwork.local",
    DIFY_ADMIN_PASSWORD: stackEnv.DIFY_ADMIN_PASSWORD ?? "",
    DIFY_INIT_PASSWORD: stackEnv.DIFY_INIT_PASSWORD ?? "",
    DIFY_ADMIN_API_KEY: stackEnv.DIFY_ADMIN_API_KEY ?? "",
    DIFY_SECRET_KEY: stackEnv.DIFY_SECRET_KEY ?? "",
    DIFY_DB_PASSWORD: stackEnv.DIFY_DB_PASSWORD ?? "",
    DIFY_SANDBOX_API_KEY: stackEnv.DIFY_SANDBOX_API_KEY ?? "",
  };
}

function writeEnvFile(file: string, env: Record<string, string>): string {
  const lines = Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
  const content = `${lines.join("\n")}\n`;
  // 内容没变就不落盘：开发态 `node --watch` 对仓库内文件的写入很敏感，
  // 每次启动重写同一个文件会把服务端拖进「重启→重写→再重启」的循环。
  if (existsSync(file) && readFileSync(file, "utf8") === content) return file;
  writeFileSync(file, content, { encoding: "utf8", mode: 0o600 });
  return file;
}

/** 写运行时 env 文件：管理员凭据同源的落点（引擎安装会补写这里）。 */
export function writeFlowRuntimeEnv(
  dataDir: string,
  env: Record<string, string>,
): string {
  const dir = flowRuntimeDir(dataDir);
  mkdirSync(dir, { recursive: true });
  return writeEnvFile(join(dir, ENV_FILE), env);
}

/** 托管网关的工作目录：env 与运行期相对路径都落在数据目录，不写仓库。 */
export function flowGatewayRuntimeDir(dataDir: string): string {
  return join(flowRuntimeDir(dataDir), "gateway-runtime");
}

/**
 * 网关自己的最高优先级 env 文件。
 *
 * Nest 的 `ConfigModule` 会先读 env 文件、再读进程环境；只把值放进 spawn env
 * 会被 flow 开发目录里遗留的 `.env` 覆盖（实测连错数据库、拿旧密钥解密失败）。
 * 这里让网关**以数据目录为工作目录**启动，`.futureflow.runtime.env` 就是它读到的
 * 第一份配置；同时避免向仓库写文件触发开发态 `node --watch` 重启。
 */
export function writeGatewayRuntimeEnv(
  dataDir: string,
  env: Record<string, string>,
): string {
  const dir = flowGatewayRuntimeDir(dataDir);
  mkdirSync(dir, { recursive: true });
  return writeEnvFile(join(dir, ".futureflow.runtime.env"), env);
}

async function probeHttp(
  url: string,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(1500),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** 目录内最新文件时间（毫秒）；用于判断构建产物是否落后于源码。 */
function newestMtime(dir: string): number {
  let newest = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(path));
    else if (entry.isFile()) newest = Math.max(newest, statSync(path).mtimeMs);
  }
  return newest;
}

function readTail(file: string, lines = 20): string {
  try {
    return readFileSync(file, "utf8").split(/\r?\n/u).slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/** 执行一次构建（输出落日志，失败带日志尾部）。 */
function runBuild(input: {
  script: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  logFile: string;
  label: string;
}): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    const stream = createWriteStream(input.logFile, { flags: "w" });
    const child = spawn(process.execPath, [input.script, ...input.args], {
      cwd: input.cwd,
      env: input.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      child.kill();
      stream.end();
      rejectBuild(
        new Error(
          `${input.label}超时（超过 ${Math.round(BUILD_TIMEOUT_MS / 60000)} 分钟），日志：${input.logFile}`,
        ),
      );
    }, BUILD_TIMEOUT_MS);
    child.stdout?.pipe(stream, { end: false });
    child.stderr?.pipe(stream, { end: false });
    child.on("error", (error) => {
      clearTimeout(timer);
      stream.end();
      rejectBuild(new Error(`${input.label}无法启动：${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      stream.end();
      if (code === 0) return resolveBuild();
      rejectBuild(
        new Error(
          `${input.label}失败（退出码 ${code}）：${readTail(input.logFile, 12)}`,
        ),
      );
    });
  });
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function startFrontendServer(
  distDir: string,
  port: number,
): Promise<HttpServer> {
  const root = resolve(distDir);
  const index = join(root, "index.html");
  const server = createHttpServer((request, response) => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(
        new URL(request.url ?? "/", "http://127.0.0.1").pathname,
      );
    } catch {
      response.writeHead(400).end("bad request");
      return;
    }
    const target = resolve(root, `.${pathname}`);
    const inside = target === root || target.startsWith(`${root}${sep}`);
    if (!inside) {
      response.writeHead(403).end("forbidden");
      return;
    }
    let file = target;
    if (existsSync(file) && statSync(file).isDirectory()) file = index;
    if (!existsSync(file)) {
      // SPA 路由：无扩展名的路径回 index.html；资源缺失保持 404。
      file = extname(pathname) ? file : index;
    }
    if (!existsSync(file)) {
      response.writeHead(404).end("not found");
      return;
    }
    response.setHeader("x-kenfutwork-flow", "1");
    response.setHeader(
      "content-type",
      CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    );
    response.setHeader(
      "cache-control",
      extname(file) === ".html"
        ? "no-cache"
        : "public, max-age=31536000, immutable",
    );
    createReadStream(file).pipe(response);
  });
  return new Promise((resolveServer, rejectServer) => {
    server.once("error", rejectServer);
    server.listen(port, "127.0.0.1", () => resolveServer(server));
  });
}

export interface FlowStackSupervisor {
  ensure(): Promise<void>;
  stop(): Promise<void>;
  /** 引擎就绪后重新探测 Dify 并以最新凭据重启网关与补授权（无需重启应用）。 */
  refreshGateway(): Promise<void>;
  /** 触发一次与当前运行中网关的 Dify 控制面补授权（幂等，成功返回 true）。 */
  reauthorizeDify(): Promise<boolean>;
  snapshot(): FlowRuntimeSnapshot;
  /** 宿主生成的全部托管运行时 env 文件（`dify-stack.env` 单向同步落点）。 */
  gatewayEnvFiles(): string[];
}

/**
 * 托管一套 flow 运行时。`ensure` 幂等：并发调用共享同一次启动；
 * 已就绪时直接返回，失败后再次调用会重新尝试。
 */
export function createFlowStackSupervisor(deps: {
  flowDir: string;
  dataDir: string;
  databaseUrl: string;
  serverPort: number;
  webOrigin: string;
  fetchImpl?: typeof fetch | undefined;
  spawnImpl?: typeof spawn | undefined;
  isPortFree?: ((port: number) => Promise<boolean>) | undefined;
  /** 测试注入：跳过真实建库。 */
  ensureDatabaseImpl?: ((url: string) => Promise<void>) | undefined;
}): FlowStackSupervisor {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const spawnImpl = deps.spawnImpl ?? spawn;
  const isFree = deps.isPortFree ?? isPortFree;
  const ensureDatabase = deps.ensureDatabaseImpl ?? ensureFlowDatabase;
  let state: FlowRuntimeState = "stopped";
  let detail: string | undefined;
  // 装配期就读取/生成配置：状态端点与工具注册要立刻拿到稳定端口和密钥。
  let config: FlowManagedConfig = loadOrCreateFlowManagedConfig({
    dataDir: deps.dataDir,
  });
  let child: ChildProcess | undefined;
  let frontendServer: HttpServer | undefined;
  let startedByUs = false;
  let pending: Promise<void> | undefined;
  let reauthorizeInflight: Promise<boolean> | undefined;

  const gatewayUrl = () => flowGatewayUrl(config.gatewayPort);
  const frontendUrl = () => flowFrontendUrl(config.frontendPort);
  const gatewayPidFile = () =>
    join(flowRuntimeDir(deps.dataDir), GATEWAY_PID_FILE);

  function readTrackedGatewayPid(): number | null {
    try {
      const pid = Number.parseInt(
        readFileSync(gatewayPidFile(), "utf8").trim(),
        10,
      );
      return Number.isInteger(pid) && pid > 0 && pid !== process.pid
        ? pid
        : null;
    } catch {
      return null;
    }
  }

  function writeTrackedGatewayPid(pid: number | undefined): void {
    if (!pid || !Number.isInteger(pid) || pid <= 0) return;
    try {
      mkdirSync(flowRuntimeDir(deps.dataDir), { recursive: true });
      writeFileSync(gatewayPidFile(), `${pid}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // PID 文件写失败不阻断网关启动。
    }
  }

  function clearTrackedGatewayPid(): void {
    rmSync(gatewayPidFile(), { force: true });
  }

  function terminateManagedGateway(): boolean {
    let killed = false;
    if (child) {
      const target = child;
      child = undefined;
      startedByUs = false;
      try {
        target.kill();
        killed = true;
      } catch {
        // 进程已退出。
      }
      clearTrackedGatewayPid();
      return killed;
    }
    const stalePid = readTrackedGatewayPid();
    if (stalePid !== null) {
      try {
        process.kill(stalePid);
        killed = true;
      } catch {
        // 进程已不存在或无权操作。
      }
      clearTrackedGatewayPid();
    }
    return killed;
  }

  async function waitForGatewayDown(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (
      Date.now() < deadline &&
      (await probeHttp(`${gatewayUrl()}/healthz`, fetchImpl))
    ) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    }
  }

  function snapshot(): FlowRuntimeSnapshot {
    return {
      state,
      ...(detail ? { detail } : {}),
      gatewayUrl: gatewayUrl(),
      frontendUrl: frontendUrl(),
    };
  }

  function prepare(): FlowManagedConfig {
    return config;
  }

  async function buildGateway(env: NodeJS.ProcessEnv): Promise<void> {
    const gatewayDir = join(deps.flowDir, "gateway");
    const nestCli = join(
      gatewayDir,
      "node_modules",
      "@nestjs",
      "cli",
      "bin",
      "nest.js",
    );
    if (!existsSync(nestCli))
      throw new Error(
        "flow 网关依赖未安装：请先在 flow 目录执行 pnpm install（或安装 flow 插件时缺少依赖）。",
      );
    await runBuild({
      script: nestCli,
      args: ["build"],
      cwd: gatewayDir,
      env,
      logFile: join(flowRuntimeDir(deps.dataDir), GATEWAY_BUILD_LOG),
      label: "flow 网关构建",
    });
  }

  async function ensureFrontendBuild(env: NodeJS.ProcessEnv): Promise<void> {
    const frontendDir = join(deps.flowDir, "frontend");
    const distIndex = join(frontendDir, "dist", "index.html");
    const markerFile = join(
      flowRuntimeDir(deps.dataDir),
      FRONTEND_BUILD_MARKER,
    );
    const expectedGateway = gatewayUrl();
    let marker: { gatewayUrl?: string } = {};
    try {
      marker = JSON.parse(readFileSync(markerFile, "utf8")) as {
        gatewayUrl?: string;
      };
    } catch {
      marker = {};
    }
    const fresh =
      existsSync(distIndex) &&
      marker.gatewayUrl === expectedGateway &&
      newestMtime(join(frontendDir, "src")) <= statSync(markerFile).mtimeMs;
    if (fresh) return;
    const rsbuild = join(
      frontendDir,
      "node_modules",
      "@rsbuild",
      "core",
      "bin",
      "rsbuild.js",
    );
    if (!existsSync(rsbuild))
      throw new Error(
        "flow 前端依赖未安装：请先在 flow 目录执行 pnpm install（或安装 flow 插件时缺少依赖）。",
      );
    await runBuild({
      script: rsbuild,
      args: ["build"],
      cwd: frontendDir,
      env: {
        ...env,
        MODE: "app",
        NODE_ENV: "production",
        PUBLIC_GATEWAY_URL: expectedGateway,
      },
      logFile: join(flowRuntimeDir(deps.dataDir), FRONTEND_BUILD_LOG),
      label: "flow 前端构建",
    });
    writeFileSync(
      markerFile,
      `${JSON.stringify({ gatewayUrl: expectedGateway, builtAt: new Date().toISOString() }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  async function startGateway(env: Record<string, string>): Promise<void> {
    // 若数据目录记录了上次宿主拉起但未回收的遗留网关 PID，先回收再用最新 env 重拉，
    // 防止旧网关带着过期 DIFY_ADMIN_PASSWORD / HOST_SHARED_SECRET 常驻导致补授权一直 401/503。
    if (!child && readTrackedGatewayPid() !== null) {
      terminateManagedGateway();
      await waitForGatewayDown(5_000);
    }
    const url = gatewayUrl();
    if (await probeHttp(`${url}/healthz`, fetchImpl)) return;
    const distMain = join(deps.flowDir, "gateway", "dist", "main.js");
    const envWithNode = env as NodeJS.ProcessEnv;
    const stale =
      existsSync(distMain) &&
      newestMtime(join(deps.flowDir, "gateway", "src")) >
        statSync(distMain).mtimeMs;
    if (!existsSync(distMain) || stale) await buildGateway(envWithNode);
    const logFile = join(flowRuntimeDir(deps.dataDir), GATEWAY_LOG);
    const fd = openSync(logFile, "a");
    const spawned = spawnImpl(process.execPath, [distMain], {
      // 数据目录作为工作目录：网关读取这里的 .futureflow.runtime.env，
      // 相对运行路径也落在数据目录，不向仓库写文件。
      cwd: flowGatewayRuntimeDir(deps.dataDir),
      env: { ...process.env, ...env },
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    closeSync(fd);
    child = spawned;
    startedByUs = true;
    writeTrackedGatewayPid(spawned.pid);
    spawned.on("exit", (code, signal) => {
      if (child !== spawned) return;
      child = undefined;
      clearTrackedGatewayPid();
      if (state === "ready" || state === "starting") {
        state = "error";
        detail = `flow 网关已退出（${signal ?? `退出码 ${code}`}）。${readTail(logFile, 8)}`;
      }
    });
    spawned.on("error", (error) => {
      if (child !== spawned) return;
      child = undefined;
      clearTrackedGatewayPid();
      state = "error";
      detail = `flow 网关无法启动：${error.message}`;
    });
    const deadline = Date.now() + GATEWAY_READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (state === "error") throw new Error(detail ?? "flow 网关启动失败。");
      if (await probeHttp(`${url}/healthz`, fetchImpl)) return;
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
    throw new Error(
      `flow 网关启动超时（${url}/healthz）。${readTail(logFile, 12)}`,
    );
  }

  /**
   * 启动后补一次 Dify 控制面授权：网关以「不自动授权」启动后，这一步用宿主
   * 共享密钥让网关按当前管理员凭据重新登录并落库。失败只记录，不影响画布可用。
   * 单飞去重：并发触发共享同一轮请求，避免对 Dify 形成重复登录/初始化风暴。
   */
  function reauthorizeDify(options?: {
    attempts?: number;
    timeoutMs?: number;
    quiet?: boolean;
  }): Promise<boolean> {
    if (reauthorizeInflight) return reauthorizeInflight;
    const maxAttempts = options?.attempts ?? 3;
    const timeoutMs = options?.timeoutMs ?? 15_000;
    const quiet = options?.quiet ?? false;
    const task = (async (): Promise<boolean> => {
      const url = new URL(
        "/host/ff-embed/v1/dify/reauthorize",
        gatewayUrl(),
      ).toString();
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const response = await fetchImpl(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${config.sharedSecret}`,
              "x-ff-embed-protocol": "v1",
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
          await response.body?.cancel();
          if (response.ok) return true;
          if (attempt === maxAttempts && !quiet) {
            console.warn(
              `[flow] Dify 授权刷新失败（HTTP ${response.status}），画布可用，引擎就绪后将自动补授权。`,
            );
          }
        } catch (error) {
          if (attempt === maxAttempts) {
            if (!quiet) {
              console.warn(
                `[flow] Dify 授权刷新失败：${error instanceof Error ? error.message : String(error)}`,
              );
            }
            return false;
          }
        }
        if (attempt < maxAttempts) {
          await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
        }
      }
      return false;
    })().finally(() => {
      if (reauthorizeInflight === task) {
        reauthorizeInflight = undefined;
      }
    });
    reauthorizeInflight = task;
    return task;
  }

  async function startFrontend(): Promise<void> {
    const url = frontendUrl();
    const existing = await fetchImpl(`${url}/`, {
      signal: AbortSignal.timeout(1500),
    }).catch(() => null);
    // 端口上已有服务也不能复用：它可能是上一次进程遗留的 Flow 前端（或被别的
    // 程序占着）。复用会让本进程以为运行时 ready，但那个监听随旧进程退出就消失，
    // 工作台随即打开一个空 iframe。这里一律由本进程重新启动，占用则换端口。
    await existing?.body?.cancel().catch(() => undefined);
    if (existing) {
      const nextPort = await pickFreePort(config.frontendPort + 1, isFree);
      config = { ...config, frontendPort: nextPort };
      writeFlowManagedConfig(deps.dataDir, config);
      console.warn(
        `[flow] 前端端口 ${url} 已被${
          existing.headers.get("x-kenfutwork-flow") === "1"
            ? "遗留的 Flow 前端"
            : "其它服务"
        }占用，已改用 ${frontendUrl()}。`,
      );
    }
    const server = await startFrontendServer(
      join(deps.flowDir, "frontend", "dist"),
      config.frontendPort,
    );
    frontendServer = server;
  }

  /**
   * 生成并落盘一份网关注入环境。托管形态一律关闭网关启动期的 Dify 自动授权：
   * 账号未建好/授权过期都会让网关在重试后拒绝启动。画布与编排先可用，
   * 引擎装好后由 `refreshGateway` 重启网关并调用授权端点补上控制面授权。
   */
  async function prepareGatewayEnv(): Promise<Record<string, string>> {
    const managed = prepare();
    await ensureDatabase(deps.databaseUrl);
    const env = buildFlowGatewayEnv({
      config: managed,
      dataDir: deps.dataDir,
      database: deps.databaseUrl,
      serverPort: deps.serverPort,
      webOrigin: deps.webOrigin,
    });
    // 自动授权失败会让网关拒绝启动（账号未建好/授权过期都会走到那条路）。
    // 托管形态一律先保证网关可用，Dify 授权由引擎装好后的 refresh + 授权端点补。
    env.DIFY_AUTO_BOOTSTRAP = "false";
    writeFlowRuntimeEnv(deps.dataDir, env);
    writeGatewayRuntimeEnv(deps.dataDir, env);
    return env;
  }

  async function runEnsure(): Promise<void> {
    state = "starting";
    detail = undefined;
    try {
      const managed = prepare();
      const gatewayOrigin = flowGatewayUrl(managed.gatewayPort);
      const env = await prepareGatewayEnv();
      const frontendEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ...env,
        FRONTEND_PORT: String(managed.frontendPort),
        PUBLIC_GATEWAY_URL: gatewayOrigin,
      };
      await ensureFrontendBuild(frontendEnv);
      await startFrontend();
      try {
        await startGateway(env);
      } catch (error) {
        // 迁移老的本机 flow 安装：库里已有用旧密钥加密的 Dify 授权，
        // 随机生成的新密钥解不开。沿用老密钥重试一次，避免用户重装/重授权。
        const legacy = legacyEncryptionSecret(deps.flowDir);
        const message = error instanceof Error ? error.message : String(error);
        // 崩溃栈可能出现在日志更早的位置：错误摘要里未必带着这句话，
        // 所以要读完整日志确认，不能只匹配异常消息。
        const decryptFailure = (() => {
          try {
            return readFileSync(
              join(flowRuntimeDir(deps.dataDir), GATEWAY_LOG),
              "utf8",
            ).includes("无法解密已保存的 Dify 凭据");
          } catch {
            return false;
          }
        })();
        if (
          !legacy ||
          legacy === env.DIFY_KEY_ENCRYPTION_SECRET ||
          (!message.includes("无法解密已保存的 Dify 凭据") && !decryptFailure)
        )
          throw error;
        console.warn(
          "[flow] 检测到旧的本机 Dify 加密密钥：沿用旧密钥重试一次。",
        );
        config = { ...config, encryptionSecret: legacy };
        writeFlowManagedConfig(deps.dataDir, config);
        env.DIFY_KEY_ENCRYPTION_SECRET = legacy;
        env.MEDIA_CREDENTIAL_ENCRYPTION_SECRET = legacy;
        writeFlowRuntimeEnv(deps.dataDir, env);
        writeGatewayRuntimeEnv(deps.dataDir, env);
        state = "starting";
        detail = undefined;
        await startGateway(env);
      }
      // 启动期只做一次短超时尝试：若 Dify 尚未安装/未启动则立刻放行画布与引擎页，
      // 引擎安装完成后由 onReady 走完整重试路径补授权，不拖慢 Flow 首次打开。
      await reauthorizeDify({ attempts: 1, timeoutMs: 3_000, quiet: true });
      state = "ready";
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
      await stopRuntime();
      state = "error";
      detail = error instanceof Error ? error.message : String(error);
    }
  }

  async function stopRuntime(): Promise<void> {
    const server = frontendServer;
    frontendServer = undefined;
    if (server) {
      // 长连接（iframe 资源/keep-alive）会让 close 一直等：先断开再关闭监听。
      server.closeAllConnections();
      await new Promise<void>((resolveClose) =>
        server.close(() => resolveClose()),
      ).catch(() => undefined);
    }
    if (startedByUs || readTrackedGatewayPid() !== null) {
      terminateManagedGateway();
    }
    startedByUs = false;
    if (state !== "error") {
      state = "stopped";
      detail = undefined;
    }
  }

  async function refreshGateway(): Promise<void> {
    if (pending) await pending.catch(() => undefined);
    terminateManagedGateway();
    await waitForGatewayDown(10_000);
    const env = await prepareGatewayEnv();
    state = "starting";
    detail = undefined;
    await startGateway(env);
    await reauthorizeDify();
    state = "ready";
  }

  return {
    async ensure() {
      if (state === "ready") return;
      pending ??= runEnsure().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    stop: stopRuntime,
    refreshGateway,
    reauthorizeDify,
    snapshot,
    gatewayEnvFiles() {
      return [
        join(flowGatewayRuntimeDir(deps.dataDir), ".futureflow.runtime.env"),
        join(flowRuntimeDir(deps.dataDir), ENV_FILE),
      ];
    },
  };
}
