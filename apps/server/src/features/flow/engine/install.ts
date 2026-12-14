import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";

import type { FlowEnginePathId } from "@kenfutwork/shared";
import {
  bootstrapDifyStackWithRetry,
  type DifyBootstrapRetryOptions,
} from "./bootstrap.js";
import {
  createProcessRunCommand,
  decodeCommandText,
  type RunCommand,
} from "./exec.js";

/**
 * Dify 无头栈的**托管安装状态机**（FORM-11 探测后的「下载 → 确认 → 托管」流程）。
 *
 * 职责：flow 插件启用且承载路径可用时，把 `docker/dify/docker-compose.dify.yml --profile dify`
 * 拉起来（镜像 ~8.3GB 随 up 自动拉取）。安装是**长任务**（拉镜像分钟级）——
 * detached spawn + 日志落文件 + 状态轮询，不占请求连接。
 *
 * 承载目标（`EngineLaunch`）：宿主 docker（默认）或 **WSL2 发行版内 docker**
 * （Windows 优先档，§3.5.1 双 Provider）。选定后**落盘**（`dify-stack.runtime.json`）——
 * 停止/查询必须用同一个目标，否则 `down` 找不到另一侧起的容器。
 *
 * 三个口径（§9.1 已拍板，见《flow插件集成规划》§9.1）：
 *  - 首次安装自动生成密钥（SECRET_KEY / ADMIN_API_KEY）落到数据目录的 env 文件，之后复用；
 *  - 引擎数据在容器卷里（不在主仓数据目录；WSL2 档落 distro 内的命名卷）；
 *  - 停止默认 `down` 保留数据卷，显式选择全删才 `down --volumes`（见 stopEngineStack）；
 *    flow 插件**卸载**走 purge：`down --volumes --rmi all` + 清本地 env/日志/记录——
 *    下次安装重新拉镜像即可（用户口径：卸载就把 dify 那些删掉，代码保留才能二次安装）。
 *
 * 边界：compose 文件与数据目录由调用方解析传入（开发=仓库根 `docker/dify/`，打包=资源根 `dify/`）。
 */

export type EngineInstallState = "idle" | "installing" | "ready" | "error";

export interface EngineInstallSnapshot {
  state: EngineInstallState;
  /** 安装日志尾部（最后 N 行），排障用。 */
  logTail: string[];
  /** 错误摘要（state=error 时）。 */
  error?: string;
  /** startedAt ISO（installing/error 时有）。 */
  startedAt?: string;
}

const LOG_LINES_KEEP = 50;
// 只保留本次安装的末尾输出用于识别错误，完整内容仍写入安装日志。
const INSTALL_OUTPUT_TAIL_CHARS = 16_384;

/** 进程内单例状态（服务重启后按 compose ps 重新探测，不持久化状态本身）。 */
let current: {
  state: EngineInstallState;
  error?: string;
  startedAt?: string;
  logFile?: string;
  child?: ReturnType<typeof spawn>;
} = { state: "idle" };
let stopInProgress = false;

export function getEngineInstallSnapshot(): EngineInstallSnapshot {
  const logTail = readLogTail(current.logFile);
  const snapshot: EngineInstallSnapshot = {
    state: current.state,
    logTail,
  };
  if (current.error) snapshot.error = current.error;
  if (current.startedAt) snapshot.startedAt = current.startedAt;
  return snapshot;
}

function readLogTail(logFile?: string): string[] {
  if (!logFile || !existsSync(logFile)) return [];
  try {
    const lines = readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.slice(-LOG_LINES_KEEP);
  } catch {
    return [];
  }
}

/**
 * 数据目录里的安装日志尾部（进程重启后仍可读）。
 * 安装状态快照是进程内的，`current.logFile` 只在本次进程发起过安装时才存在；
 * 引擎页要看历史失败原因时必须按标准文件名直接读盘。
 */
export function readStackLogTail(dataDir: string): string[] {
  return readLogTail(join(dataDir, STACK_LOG_FILE));
}

/** 栈凭据键（宿主一次生成、重启复用；不再要求用户在 flow/.env 里手填）。 */
const STACK_ENV_KEYS = [
  "DIFY_SECRET_KEY",
  "DIFY_INIT_PASSWORD",
  "DIFY_ADMIN_API_KEY",
  "DIFY_ADMIN_EMAIL",
  "DIFY_ADMIN_PASSWORD",
  "DIFY_DB_PASSWORD",
  "DIFY_SANDBOX_API_KEY",
] as const;

/** Flow 网关需要同源的键：init/setup 建的管理员与网关自动授权必须用同一份。 */
const GATEWAY_SHARED_KEYS = [
  "DIFY_ADMIN_EMAIL",
  "DIFY_ADMIN_PASSWORD",
  "DIFY_INIT_PASSWORD",
  "DIFY_ADMIN_API_KEY",
  "DIFY_SECRET_KEY",
] as const;

/** 托管模式下由宿主单向同步到运行时 env 的全部栈凭据键。 */
const MANAGED_GATEWAY_SYNC_KEYS = [
  ...GATEWAY_SHARED_KEYS,
  "DIFY_DB_PASSWORD",
  "DIFY_SANDBOX_API_KEY",
] as const;

const PASSWORD_UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const PASSWORD_LOWER = "abcdefghijkmnopqrstuvwxyz";
const PASSWORD_DIGITS = "23456789";
const PASSWORD_ALPHABET = `${PASSWORD_UPPER}${PASSWORD_LOWER}${PASSWORD_DIGITS}`;

/**
 * 生成必定满足 Dify 口令策略（同时含大写、小写、数字，且不含易冲突符号）的随机密码。
 * `base64url` 有概率不含数字且带 `-`/`_`，在 Dify `/setup` 校验下会偶发被拒。
 */
export function generateCompliantPassword(length = 24): string {
  const safeLength = Math.max(length, 12);
  const bytes = randomBytes(safeLength * 2);
  const pick = (alphabet: string, byte: number | undefined) =>
    alphabet.charAt((byte ?? 0) % alphabet.length);
  const chars: string[] = [
    pick(PASSWORD_UPPER, bytes[0]),
    pick(PASSWORD_LOWER, bytes[1]),
    pick(PASSWORD_DIGITS, bytes[2]),
  ];
  for (let i = 3; i < safeLength; i += 1) {
    chars.push(pick(PASSWORD_ALPHABET, bytes[i]));
  }
  // Fisher-Yates 洗牌，避免固定前三位字符类别顺序。
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = (bytes[safeLength + (i % safeLength)] ?? 0) % (i + 1);
    const currentChar = chars[i] ?? "";
    const swapChar = chars[j] ?? "";
    chars[i] = swapChar;
    chars[j] = currentChar;
  }
  return chars.join("");
}

function envKeySet(content: string): Set<string> {
  return new Set(
    [...content.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)]
      .map((match) => match[1])
      .filter((key): key is string => typeof key === "string"),
  );
}

/** 首次安装的密钥文件（数据目录内，gitignore 覆盖；存在即复用并补齐缺键）。 */
export function ensureStackEnvFile(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true });
  const envFile = join(dataDir, STACK_ENV_FILE);
  const random = (bytes: number) => randomBytes(bytes).toString("base64url");
  const generated: Record<string, string> = {
    DIFY_SECRET_KEY: random(32),
    DIFY_INIT_PASSWORD: generateCompliantPassword(16),
    DIFY_ADMIN_API_KEY: `kfw-admin-${random(24)}`,
    DIFY_ADMIN_EMAIL: "admin@kenfutwork.local",
    DIFY_ADMIN_PASSWORD: generateCompliantPassword(24),
    DIFY_DB_PASSWORD: generateCompliantPassword(24),
    DIFY_SANDBOX_API_KEY: `kfw-sandbox-${random(18)}`,
  };
  if (!existsSync(envFile)) {
    const content = [
      "# Dify 无头栈环境（宿主首次安装时自动生成；删除即下次重新生成——SECRET_KEY 变更会使已有加密数据不可读）",
      ...STACK_ENV_KEYS.map((key) => `${key}=${generated[key]}`),
      "",
    ].join("\n");
    try {
      // 独占创建：并发触发（ensureFlowStack + startEngineInstall）时只允许首个写入者生效，
      // 避免双方同时生成两份不同密码导致容器与网关凭据分裂。
      writeFileSync(envFile, content, { flag: "wx", mode: 0o600 });
      return envFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
    }
  }

  // 旧版本 env 缺管理员账号等键：只补齐，绝不轮换已有值
  // （SECRET_KEY 一变，Dify 里已加密的数据就不可读）。
  const existing = readFileSync(envFile, "utf8");
  const present = envKeySet(existing);
  const missing = STACK_ENV_KEYS.filter((key) => !present.has(key));
  if (missing.length === 0) return envFile;
  const suffix = existing.endsWith("\n") ? "" : "\n";
  const appended = [
    "",
    "# 宿主补齐（零手工初始化）：管理员账号与栈凭据由本机生成，重启复用同一份",
    ...missing.map((key) => `${key}=${generated[key]}`),
    "",
  ].join("\n");
  writeFileSync(envFile, `${existing}${suffix}${appended}`);
  return envFile;
}

/**
 * 管理员凭据键：Dify 栈重建后 bootstrap 会用它们重新创建管理员，
 * 必须与 Flow 网关 `loginConsole` 的登录凭据逐字同源。
 */
const ADMIN_CREDENTIAL_KEYS = [
  "DIFY_ADMIN_EMAIL",
  "DIFY_ADMIN_PASSWORD",
] as const;

function upsertEnvValue(content: string, key: string, value: string): string {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  if (pattern.test(content)) return content.replace(pattern, `${key}=${value}`);
  return `${content}${content.endsWith("\n") ? "" : "\n"}${key}=${value}\n`;
}

/**
 * 把管理员凭据同源补进 Flow 网关 env：只补缺失键，绝不覆盖用户显式配置的值。
 * 网关 `onModuleInit` 的自动授权与 init/setup 建号必须用同一份口令。
 *
 * 反向对齐：若网关 env 已显式配置了管理员账号/密码（例如上次安装留下的），
 * 以它为准写回栈 env，而不是拿栈 env 随机生成的新口令去建管理员。否则 Dify
 * 卷重建后管理员被换成新密码，网关仍持旧密码，`onReady` 补控制面授权必然
 * 401/503（实测 `Dify Console 授权无效`）。网关 env 本身始终不被覆盖。
 */
export function syncGatewayCredentials(
  envFile: string,
  gatewayEnvFiles: readonly string[],
): void {
  let source = readFileSync(envFile, "utf8");
  const values = new Map(
    [...source.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((match) => [
      match[1],
      match[2],
    ]),
  );

  // 按网关 envFilePath 的优先级取第一个含管理员凭据的文件；没有凭据的
  // 文件不能提前 break，否则会漏看真正生效的那份（如 runtime env 缺键）。
  let changed = false;
  for (const key of ADMIN_CREDENTIAL_KEYS) {
    let authoritative: string | null = null;
    for (const file of gatewayEnvFiles) {
      if (!existsSync(file)) continue;
      const value = readFileSync(file, "utf8").match(
        new RegExp(`^${key}=(.*)$`, "m"),
      )?.[1];
      if (value !== undefined) {
        authoritative = value;
        break;
      }
    }
    if (authoritative === null || values.get(key) === authoritative) continue;
    source = upsertEnvValue(source, key, authoritative);
    values.set(key, authoritative);
    changed = true;
  }
  if (changed) writeFileSync(envFile, source);

  for (const file of gatewayEnvFiles) {
    if (!existsSync(file)) continue;
    const original = readFileSync(file, "utf8");
    const present = envKeySet(original);
    const missing = GATEWAY_SHARED_KEYS.filter(
      (key) => !present.has(key) && values.has(key),
    );
    if (missing.length === 0) continue;
    const suffix = original.endsWith("\n") ? "" : "\n";
    const appended = [
      "",
      "# 由宿主安装引擎时自动补齐（与 dify-stack.env 同源）",
      ...missing.map((key) => `${key}=${values.get(key)}`),
      "",
    ].join("\n");
    writeFileSync(file, `${original}${suffix}${appended}`);
  }
}

/**
 * 托管模式单向同步：以 `dify-stack.env` 为唯一真相源，更新所有宿主生成的运行时 env 文件中的
 * 栈凭据键（避免重装后残留的旧运行时缓存反过来污染新生成的 `dify-stack.env`）。
 */
export function syncManagedGatewayCredentials(
  envFile: string,
  managedEnvFiles: readonly string[],
): void {
  const source = readFileSync(envFile, "utf8");
  const values = new Map(
    [...source.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((match) => [
      match[1],
      match[2],
    ]),
  );
  for (const file of managedEnvFiles) {
    if (!existsSync(file)) continue;
    let content = readFileSync(file, "utf8");
    const original = content;
    for (const key of MANAGED_GATEWAY_SYNC_KEYS) {
      const nextValue = values.get(key);
      if (nextValue === undefined) continue;
      content = upsertEnvValue(content, key, nextValue);
    }
    if (content !== original) {
      writeFileSync(file, content, { encoding: "utf8", mode: 0o600 });
    }
  }
}

export interface EngineInstallOptions {
  /** docker compose 文件的绝对路径。 */
  composeFile: string;
  /** env 文件目录（数据目录）。 */
  dataDir: string;
  /** 额外注入的环境（如 DIFY_PORT）。 */
  extraEnv?: Record<string, string>;
  /** 承载目标；缺省 host（读落盘记录由调用方完成）。 */
  launch?: EngineLaunch;
  /** 外部模式 Flow 网关 env：安装时反向对齐管理员凭据并补齐缺失键（不覆盖用户手工配置）。 */
  gatewayEnvFiles?: string[];
  /** 本机托管模式 Flow 运行时 env：由宿主生成，`dify-stack.env` 单向覆盖同步，卸载时一并清理。 */
  managedGatewayEnvFiles?: string[];
  /** 引擎栈就绪前执行：通知 Flow 网关补一次控制面授权（装完即可用）。 */
  onReady?: () => Promise<void>;
  /** 安装进程 ready 前执行 Dify 初始化；设置由宿主按库值 ?? env ?? 默认解析。 */
  bootstrap?: () => Promise<
    Pick<
      DifyBootstrapRetryOptions,
      | "consoleBase"
      | "attempts"
      | "retryDelayMs"
      | "requestTimeoutMs"
      | "credentialEnvFiles"
    >
  >;
}

/** 引擎承载目标（FORM-11 双 Provider）：宿主 docker 或 WSL2 发行版内 docker。 */
export type EngineLaunch = { kind: "host" } | { kind: "wsl2"; distro: string };
export type EngineRuntime = EngineLaunch & { stoppedByUser?: true };

/** 承载记录文件名（数据目录内）：安装时写，停止/查询读。 */
export const STACK_RUNTIME_FILE = "dify-stack.runtime.json";

/** 安装日志文件名（数据目录内）。 */
export const STACK_LOG_FILE = "dify-stack-install.log";

/** 密钥 env 文件名（数据目录内）。 */
export const STACK_ENV_FILE = "dify-stack.env";

/**
 * Windows 路径 → WSL 内路径（`C:\a\b` → `/mnt/c/a/b`）。
 * 非盘符路径（已是 POSIX / UNC）原样返回——UNC 不受支持，交给命令自己报错。
 */
export function toWslPath(winPath: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(winPath);
  if (!match) return winPath;
  const [, drive, rest] = match;
  return `/mnt/${(drive ?? "").toLowerCase()}/${(rest ?? "").replace(/\\/g, "/")}`;
}

/**
 * compose 命令（含承载目标）：host → `docker compose …`；
 * wsl2 → `wsl.exe -d <distro> -- docker compose …`（compose/env 路径换成 /mnt/…）。
 */
export function composeCommand(
  options: Pick<EngineInstallOptions, "composeFile" | "launch"> & {
    /** 存在才带上 `--env-file`（只读查询路径不创建它）。 */
    envFile?: string | undefined;
  },
  args: string[],
): { command: string; args: string[] } {
  const launch = options.launch ?? { kind: "host" };
  const inWsl = launch.kind === "wsl2";
  const envFile =
    options.envFile === undefined
      ? undefined
      : inWsl
        ? toWslPath(options.envFile)
        : options.envFile;
  const composeFile = inWsl
    ? toWslPath(options.composeFile)
    : options.composeFile;
  const composeArgs = [
    "compose",
    ...(envFile === undefined ? [] : ["--env-file", envFile]),
    "-f",
    composeFile,
    ...args,
  ];
  if (launch.kind === "wsl2") {
    return {
      command: "wsl.exe",
      args: ["-d", launch.distro, "--", "docker", ...composeArgs],
    };
  }
  return { command: "docker", args: composeArgs };
}

/** 写承载记录（安装时调用；下次停止/查询按它执行）。 */
export function writeStackRuntime(
  dataDir: string,
  runtime: EngineRuntime,
): void {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, STACK_RUNTIME_FILE);
  const pending = `${path}.${randomBytes(8).toString("hex")}`;
  try {
    writeFileSync(pending, `${JSON.stringify(runtime, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
}

/** 读承载记录；无记录/坏文件一律回落 `host`（fail-safe，不猜）。 */
export function readStackRuntime(dataDir: string): EngineRuntime {
  try {
    const raw = JSON.parse(
      readFileSync(join(dataDir, STACK_RUNTIME_FILE), "utf8"),
    ) as unknown;
    if (raw && typeof raw === "object") {
      const stopped =
        (raw as { stoppedByUser?: unknown }).stoppedByUser === true
          ? { stoppedByUser: true as const }
          : {};
      const kind = (raw as { kind?: unknown }).kind;
      if (kind === "host") return { kind: "host", ...stopped };
      if (kind === "wsl2") {
        const distro = (raw as { distro?: unknown }).distro;
        if (typeof distro === "string" && distro.trim()) {
          return { kind: "wsl2", distro: distro.trim(), ...stopped };
        }
      }
    }
  } catch {
    // 没有记录（从未安装）/ JSON 坏了：都按宿主 docker 处理
  }
  return { kind: "host" };
}

/**
 * 「装上即用」的安装决策：把判据集中一处，产品口径钉在测试里而不是散在装配里。
 *
 * 栈在不在取 **docker 报的运行期事实**，不看 `dify-stack.env` 存不存在：删过容器/卷的
 * 用户库里仍留着那份 env，按 env 判会永远跳过重装（本机实测：容器 0 个、安装状态停在
 * idle，用户只能自己去「引擎」页点按钮）。
 * 承载是 `remote`（用户自管 Dify）或压根没探到承载时不动：前者是主动选择，
 * 后者装了也没地方跑。
 */
export function planEngineAutoInstall(input: {
  installState: EngineInstallSnapshot["state"];
  stackContainerCount: number | null;
  recommended: FlowEnginePathId | null;
  stoppedByUser?: true | undefined;
}): { action: "install" } | { action: "skip"; reason: string } {
  if (input.stoppedByUser)
    return { action: "skip", reason: "用户已手动停止引擎" };
  if (input.installState === "installing")
    return { action: "skip", reason: "已有安装任务在跑" };
  // 无法读取容器清单时不能贸然拉起安装：承载可能可达但清单查询失败，
  // 盲装会盖掉用户正在排查的真实故障。容器清单成功且已有容器时仍补跑幂等初始化。
  if (input.stackContainerCount === null)
    return { action: "skip", reason: "无法读取容器清单" };
  // 容器已在也要再跑一次：上次可能在 compose up 之后、Dify 初始化之前被中断
  // （应用重启/进程被杀），只跳过会留下「容器在、管理员没建」的半装栈。
  // compose up 与 bootstrap 都是幂等的，已在就绪状态时只做检查。
  if ((input.stackContainerCount ?? 0) > 0) return { action: "install" };
  if (input.recommended !== "wsl2" && input.recommended !== "container") {
    return {
      action: "skip",
      reason: "本机 docker 承载不可用（自管地址或未探到承载）",
    };
  }
  return { action: "install" };
}

export function explainEngineStartFailure(output: string): string {
  const daemonUnavailable =
    /cannot connect to the docker daemon|failed to connect to the docker api/iu;
  if (daemonUnavailable.test(output)) {
    return "无法连接 Docker，请启动 Docker 后重试。";
  }
  const imagePullFailed =
    /failed to resolve reference|failed to pull|error pulling/iu;
  const timedOut =
    /context deadline exceeded|i\/o timeout|connection timed out/iu;
  const imageTimeout = output
    .split(/\r?\n/u)
    .some((line) => imagePullFailed.test(line) && timedOut.test(line));
  if (imageTimeout) return "下载引擎镜像超时，请检查 Docker 的网络连接后重试。";
  return "无法启动引擎，请查看安装日志后重试。";
}

const DB_PASSWORD_MISMATCH_PATTERN = /password authentication failed/iu;
const DIFY_PG_VOLUME_NAME = "kenfutwork_dify_pg";

function dockerCommand(
  launch: EngineLaunch,
  args: string[],
): { command: string; args: string[] } {
  if (launch.kind === "wsl2") {
    return {
      command: "wsl.exe",
      args: ["-d", launch.distro, "--", "docker", ...args],
    };
  }
  return { command: "docker", args };
}

/**
 * 在完整 `compose up -d` 之前快速检查残留的旧 Postgres 卷：
 * - 若不存在 `kenfutwork_dify_pg` 卷（首次全新安装）：直接跳过，零阻塞；
 * - 若已有旧卷：先单独拉起 `db_postgres` 并核验口令，一旦失配立刻 `down --volumes`，
 *   避免 `worker`/`worker_beat` 等 `api` `service_healthy` 时被坏口令拖满整个健康检查窗口。
 */
async function precheckExistingDbVolumeBeforeUp(
  options: Pick<EngineInstallOptions, "composeFile" | "launch"> & {
    envFile: string;
  },
  deps: {
    run: RunCommand;
    appendLog?: (text: string) => void;
    isStillActive: () => boolean;
  },
): Promise<{ checked: boolean }> {
  const launch = options.launch ?? { kind: "host" };
  const inspectCmd = dockerCommand(launch, [
    "volume",
    "inspect",
    DIFY_PG_VOLUME_NAME,
  ]);
  const inspect = await deps.run(inspectCmd.command, inspectCmd.args);
  if (inspect.code !== 0 || !deps.isStillActive()) return { checked: false };

  const pgUpCmd = composeCommand(options, [
    "--profile",
    "dify",
    "up",
    "-d",
    "--wait",
    "db_postgres",
  ]);
  const pgUp = await deps.run(pgUpCmd.command, pgUpCmd.args);
  if (pgUp.code !== 0 || !deps.isStillActive()) return { checked: false };

  await recoverStaleDbVolumeIfMismatched(options, {
    run: deps.run,
    skipUp: true,
    ...(deps.appendLog ? { appendLog: deps.appendLog } : {}),
  });
  return { checked: true };
}

/**
 * 校验 `db_postgres` 容器内持久化卷的口令是否与当前 `dify-stack.env` 一致；
 * 若重装/清空数据目录后遗留了旧 `kenfutwork_dify_pg` 命名卷，Postgres 会忽略新的
 * `POSTGRES_PASSWORD` 导致 `dify-api` 与 `plugin_daemon` 永久 28P01 认证失败。
 *
 * 仅在桥接 IP 直连（命中 `scram-sha-256`，绕开 `127.0.0.1` 的 `trust`）明确返回
 * `password authentication failed` 时才执行 `down --volumes` 并重新 `up -d`；
 * 正常匹配或网络/启动类错误一律不触碰数据卷。
 */
export async function recoverStaleDbVolumeIfMismatched(
  options: Pick<EngineInstallOptions, "composeFile" | "launch"> & {
    envFile: string;
  },
  deps: {
    run: RunCommand;
    appendLog?: (text: string) => void;
    /** 仅清卷不在此处补拉全栈（由外层主 `compose up -d` 统一带日志拉起）。 */
    skipUp?: boolean;
  },
): Promise<{ recovered: boolean }> {
  const probeCmd = composeCommand(options, [
    "exec",
    "-T",
    "db_postgres",
    "sh",
    "-c",
    'set -- $(hostname -i) && PGPASSWORD="$POSTGRES_PASSWORD" psql -h "$1" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT 1"',
  ]);
  const probe = await deps.run(probeCmd.command, probeCmd.args);
  if (probe.code === 0) return { recovered: false };
  const stderr = decodeCommandText(probe.stderr);
  if (!DB_PASSWORD_MISMATCH_PATTERN.test(stderr)) return { recovered: false };

  const notice =
    "[flow] 检测到旧引擎 Postgres 数据卷与当前 dify-stack.env 凭据不匹配（password authentication failed），正在自动清理残留卷并重新初始化全新引擎栈…";
  console.warn(notice);
  deps.appendLog?.(`\n${notice}\n`);

  const downCmd = composeCommand(options, [
    "--profile",
    "dify",
    "down",
    "--volumes",
  ]);
  const down = await deps.run(downCmd.command, downCmd.args);
  if (down.code !== 0) {
    const detail = decodeCommandText(down.stderr).split("\n")[0]?.trim();
    throw new Error(
      `清理凭据不匹配的旧引擎数据卷失败（退出码 ${down.code}）${detail ? `：${detail.slice(0, 200)}` : ""}`,
    );
  }

  if (deps.skipUp) return { recovered: true };

  const upCmd = composeCommand(options, ["--profile", "dify", "up", "-d"]);
  const up = await deps.run(upCmd.command, upCmd.args);
  if (up.code !== 0) {
    const upOut = `${decodeCommandText(up.stdout)}\n${decodeCommandText(up.stderr)}`;
    deps.appendLog?.(`\n${upOut}\n`);
    throw new Error(
      `清理残留旧卷后重新拉起引擎栈失败（退出码 ${up.code}）：${explainEngineStartFailure(upOut)}`,
    );
  }
  return { recovered: true };
}

/**
 * 启动安装（幂等）：已在安装中 → 409 由调用方处理；本函数只在 idle/error 时拉起。
 * detached spawn：node 重启不杀安装进程，但状态归零——重启后按 compose ps 重新探测（后续增量）。
 */
export function startEngineInstall(
  options: EngineInstallOptions,
  /** spawn/run 可注入（测试断言命令构造与自愈逻辑；生产不传）。 */
  deps: {
    spawn?: typeof spawn;
    run?: RunCommand;
    bootstrapStack?: typeof bootstrapDifyStackWithRetry;
  } = {},
): {
  started: boolean;
  snapshot: EngineInstallSnapshot;
} {
  if (stopInProgress) {
    return {
      started: false,
      snapshot: {
        state: "error",
        logTail: [],
        error: "引擎正在停止，请稍后再启动。",
      },
    };
  }
  if (current.state === "installing") {
    return { started: false, snapshot: getEngineInstallSnapshot() };
  }

  if (!existsSync(options.composeFile)) {
    current = {
      state: "error",
      error: `找不到 compose 文件：${options.composeFile}`,
    };
    return { started: false, snapshot: getEngineInstallSnapshot() };
  }

  const envFile = ensureStackEnvFile(options.dataDir);
  if (
    options.managedGatewayEnvFiles &&
    options.managedGatewayEnvFiles.length > 0
  ) {
    syncManagedGatewayCredentials(envFile, options.managedGatewayEnvFiles);
  }
  if (options.gatewayEnvFiles && options.gatewayEnvFiles.length > 0) {
    syncGatewayCredentials(envFile, options.gatewayEnvFiles);
  }
  const logFile = join(options.dataDir, STACK_LOG_FILE);
  // 承载目标落盘：停止/查询必须用同一个目标（否则 down 找不到另一侧起的容器）
  const runtime = readStackRuntime(options.dataDir);
  const target = options.launch ?? runtime;
  const launch: EngineLaunch =
    target.kind === "wsl2"
      ? { kind: "wsl2", distro: target.distro }
      : { kind: "host" };
  writeStackRuntime(
    options.dataDir,
    runtime.stoppedByUser ? { ...launch, stoppedByUser: true } : launch,
  );
  current = {
    state: "installing",
    startedAt: new Date().toISOString(),
    logFile,
  };

  const installation = current;
  let recentOutput = "";

  const append = (chunk: Buffer | string): void => {
    const text = String(chunk);
    recentOutput = (recentOutput + text).slice(-INSTALL_OUTPUT_TAIL_CHARS);
    try {
      writeFileSync(logFile, text, { flag: "a" });
    } catch {
      // 日志写失败不影响安装本身
    }
  };

  const spawnComposeUp = (alreadyPrecheckedDb: boolean): void => {
    if (current !== installation || current.state !== "installing") return;
    const command = composeCommand({ ...options, launch, envFile }, [
      "--profile",
      "dify",
      "up",
      "-d",
    ]);
    const child = (deps.spawn ?? spawn)(command.command, command.args, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...options.extraEnv },
      windowsHide: true,
    });
    installation.child = child;
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => {
      if (current !== installation) return;
      current.state = "error";
      current.error = error.message;
    });
    child.on("close", (code) => {
      void (async () => {
        if (current !== installation || current.state !== "installing") return;
        if (code !== 0) {
          current.state = "error";
          current.error = explainEngineStartFailure(recentOutput);
          append(`\nDocker Compose 退出码：${code ?? "进程中断"}\n`);
          return;
        }
        try {
          // 生产路径（若未在 up 前预检）或显式注入 run 的测试在初始化前核验 Postgres 数据卷口令，
          // 防止重装/清空数据目录后遗留旧卷导致 dify-api 与 plugin_daemon 持续 28P01 失败。
          const verifyRun = alreadyPrecheckedDb
            ? undefined
            : (deps.run ??
              (deps.spawn
                ? undefined
                : createProcessRunCommand({ timeoutMs: 180_000 })));
          if (verifyRun) {
            await recoverStaleDbVolumeIfMismatched(
              { composeFile: options.composeFile, launch, envFile },
              { run: verifyRun, appendLog: append },
            );
            if (current !== installation || current.state !== "installing") {
              return;
            }
          }
          if (options.bootstrap) {
            const bootstrap = await options.bootstrap();
            try {
              await (deps.bootstrapStack ?? bootstrapDifyStackWithRetry)(
                { envFile, ...bootstrap },
                {},
              );
            } catch (error) {
              throw new Error(
                `Dify 初始化失败：${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
              );
            }
          }
          // 装完再补一次网关控制面授权：网关 onModuleInit 只有启动期窗口，晚装的
          // 窗口早过。补授权失败不谎报 ready，但也不能说成「Dify 没装好」——栈其实
          // 已经起来，缺的是网关那一段，报错必须指到网关去。
          try {
            await options.onReady?.();
          } catch (error) {
            throw new Error(
              `引擎已装好，但 Flow 网关控制面补授权失败：${
                error instanceof Error ? error.message : String(error)
              }`,
              { cause: error },
            );
          }
          if (current === installation && current.state === "installing") {
            if (runtime.stoppedByUser)
              writeStackRuntime(options.dataDir, launch);
            current.state = "ready";
          }
        } catch (error) {
          if (current !== installation || current.state !== "installing")
            return;
          current.state = "error";
          current.error =
            error instanceof Error ? error.message : String(error);
        }
      })();
    });
  };

  if (deps.spawn) {
    spawnComposeUp(false);
  } else {
    void (async () => {
      let prechecked = false;
      try {
        const precheckRun =
          deps.run ?? createProcessRunCommand({ timeoutMs: 60_000 });
        const result = await precheckExistingDbVolumeBeforeUp(
          { composeFile: options.composeFile, launch, envFile },
          {
            run: precheckRun,
            appendLog: append,
            isStillActive: () =>
              current === installation && current.state === "installing",
          },
        );
        prechecked = result.checked;
      } catch (error) {
        if (current !== installation || current.state !== "installing") return;
        current.state = "error";
        current.error = error instanceof Error ? error.message : String(error);
        return;
      }
      spawnComposeUp(prechecked);
    })();
  }

  return { started: true, snapshot: getEngineInstallSnapshot() };
}

/**
 * 取消进行中的安装（协作式）：终止 `up` 子进程；已拉取的镜像层保留（可重放），
 * 半创建的容器由停止（`stopEngineStack`）清理——取消本身不假装栈已不存在。
 */
export function cancelEngineInstall(): EngineInstallSnapshot {
  if (current.state !== "installing") return getEngineInstallSnapshot();
  current.child?.kill();
  current = { state: "idle" };
  return getEngineInstallSnapshot();
}

export interface EngineStopResult {
  ok: boolean;
  /** 失败时的可读原因（命令退出码 + stderr 摘要）。 */
  error?: string;
}

/** flow 引擎托管的宿主侧服务（ctx key `flowEngine`）：插件卸载时的引擎清理钩子。 */
export interface FlowEngineHostService {
  /**
   * 插件卸载钩子：仅对 flow 产品插件（`kenfutwork-flow`）执行引擎 purge
   * （删容器/卷/镜像 + 本地 env/日志/记录），其余插件返回 ok 且不动引擎。
   */
  purgeForPlugin(pluginId: string): Promise<EngineStopResult>;
}

/**
 * 停止引擎栈（FORM-11 生命周期）：`docker compose down`；`deleteData` 时追加
 * `--volumes`（全删容器卷，含 Dify 库与文件——**显式选择才动数据**，§9.1③）。
 * 安装中先取消：`up` 还在跑时 `down` 会互相打架。
 */
type StopEngineOptions = EngineInstallOptions & {
  deleteData?: boolean;
  /** 连镜像一起删（`--rmi all`；卸载 purge 用，普通停止不动镜像）。 */
  purgeImages?: boolean;
};

export async function stopEngineStack(
  options: StopEngineOptions,
  deps: { run?: RunCommand } = {},
): Promise<EngineStopResult> {
  if (stopInProgress) return { ok: false, error: "引擎正在停止，请稍后刷新。" };
  stopInProgress = true;
  try {
    return await stopAndRecordEngineStack(options, deps.run);
  } finally {
    stopInProgress = false;
  }
}

async function stopAndRecordEngineStack(
  options: StopEngineOptions,
  runCommand?: RunCommand,
): Promise<EngineStopResult> {
  if (current.state === "installing") cancelEngineInstall();
  // 停止是交互式操作（用户点了按钮）：超时只作兜底，给 compose 收尾留足时间。
  const run = runCommand ?? createProcessRunCommand({ timeoutMs: 120_000 });
  const envFile = ensureStackEnvFile(options.dataDir);
  const launch = options.launch ?? readStackRuntime(options.dataDir);
  const command = composeCommand({ ...options, launch, envFile }, [
    "--profile",
    "dify",
    "down",
    ...(options.deleteData ? ["--volumes"] : []),
    ...(options.purgeImages ? ["--rmi", "all"] : []),
  ]);
  const result = await run(command.command, command.args);
  if (result.code !== 0) {
    const detail = decodeCommandText(result.stderr).split("\n")[0]?.trim();
    return {
      ok: false,
      error:
        `docker compose down 失败（退出码 ${result.code}）` +
        (detail ? `：${detail.slice(0, 200)}` : ""),
    };
  }
  writeStackRuntime(options.dataDir, { ...launch, stoppedByUser: true });
  /**
   * WSL2 承载：栈停掉之后回收发行版（§9-② 的「不用 flow 时零常驻」）。
   *
   * 用 `--terminate <distro>` 而不是方案文档写的 `wsl --shutdown`：后者会把用户
   * **所有**发行版（含 Docker Desktop 自己的）一起停掉，爆炸半径远超本功能的需要；
   * terminate 只停这套栈所在的那个发行版。**尽力而为**——回收失败不影响「栈已停」
   * 的结论（下次启动会自行把发行版拉起来），故只吞错误、不改判返回。
   */
  if (launch.kind === "wsl2") {
    await run("wsl.exe", ["--terminate", launch.distro]).catch(() => undefined);
  }
  current = { state: "idle" };
  return { ok: true };
}

/**
 * 卸载清理（flow 插件卸载专用，用户口径）：
 * **删引擎本体**——`down --volumes --rmi all`（容器 + 卷 + 镜像，下次安装重新下载）
 * + 清本地 env / 安装日志 / 承载记录；**不碰插件代码**（`plugins/flow` 与 compose 资源
 * 留在原处，才能二次安装）。
 */
export async function purgeEngineStack(
  options: EngineInstallOptions,
  deps: { run?: RunCommand } = {},
): Promise<EngineStopResult> {
  // 从未安装（没有密钥 env、也没有承载记录）或 compose 资源缺失：没有可清的引擎，
  // 直接成功——不让「卸载一个从没装过引擎的插件」被 docker 的报错卡住。
  const everInstalled =
    existsSync(join(options.dataDir, STACK_ENV_FILE)) ||
    existsSync(join(options.dataDir, STACK_RUNTIME_FILE));
  if (everInstalled && existsSync(options.composeFile)) {
    const result = await stopEngineStack(
      { ...options, deleteData: true, purgeImages: true },
      deps,
    );
    if (!result.ok) return result;
  }
  for (const name of [STACK_ENV_FILE, STACK_LOG_FILE, STACK_RUNTIME_FILE]) {
    rmSync(join(options.dataDir, name), { force: true });
  }
  // 清理数据目录内由宿主生成的托管运行时 env 与 pid，避免二次安装时残留旧凭据造成分裂；
  // 绝不触碰数据目录外的用户外部配置文件（如仓库内的 flow/.env）。
  const dataRoot = resolve(options.dataDir);
  const insideDataDir = (target: string): boolean => {
    const resolved = resolve(target);
    return resolved.startsWith(`${dataRoot}${sep}`);
  };
  const cleanupFiles = new Set<string>([
    join(options.dataDir, "flow", "flow-runtime.env"),
    join(options.dataDir, "flow", "gateway-runtime", ".futureflow.runtime.env"),
    join(options.dataDir, "flow", "gateway.pid"),
    ...(options.managedGatewayEnvFiles ?? []),
    ...(options.gatewayEnvFiles ?? []),
  ]);
  for (const file of cleanupFiles) {
    if (insideDataDir(file)) rmSync(file, { force: true });
  }
  return { ok: true };
}
