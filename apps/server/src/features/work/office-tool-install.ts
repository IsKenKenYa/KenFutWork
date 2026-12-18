import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import type {
  WorkOfficePinnedPackage,
  WorkOfficeToolId,
  WorkOfficeToolInstallStatus,
} from "@kenfutwork/shared";
import { x as extractTar } from "tar";
import { extractZipPayload } from "./install.js";
import {
  measureDirBytes,
  officeToolDir,
  readOfficeToolMarker,
  writeOfficeToolMarker,
} from "./office-tools.js";

/**
 * 办公命令行工具的托管安装（WD-8，范式同编辑器扩展包与 flow 引擎安装）：
 * 上游锚定值（版本 / 字节数 / sha256）→ 流式下载到数据目录内的暂存区 → 逐项核验 →
 * 按包类型解包 → 原子放置（暂存目录改名，不留半截）→ 幂等（校验和一致即跳过）。
 *
 * 与编辑器安装的差别：办公工具的包有几百 MB（LibreOffice），所以下载直接写盘并
 * 带进度，不在内存里整包缓冲；解包方式按包类型分 zip / tar-gz / msi 三种。
 *
 * 状态机是内存单例（与编辑器同口径）：重启归零，`installed` 由数据目录里的安装标记
 * 重新计算，不丢真相。
 */

const LOG_TAIL_LIMIT = 20;
/**
 * 下载停顿多久判定为中断（期间一个字节都没收到）。整体下载不设总时长上限：
 * 几百 MB 的包在外网下可能要几分钟，只对「停住不动」报错。一次性局部常量，
 * 与 agent 治理数值无关。
 */
const DOWNLOAD_STALL_MS = 60_000;
/** 进度回写快照的最小间隔：避免每个数据块都更新一次。一次性局部常量。 */
const PROGRESS_UPDATE_MS = 250;
/** msiexec 解包几百 MB 安装包的等待上限。一次性局部常量。 */
const MSI_EXTRACT_TIMEOUT_MS = 20 * 60_000;

export type WorkOfficeToolInstallOptions = {
  toolsDir: string;
  toolId: WorkOfficeToolId;
  pinned: WorkOfficePinnedPackage;
};

/** 同一工具的安装正在进行中时，再次安装或删除会抛出这个错误（路由层回 409）。 */
export class OfficeToolBusyError extends Error {
  constructor(toolId: string, action: string) {
    super(`${toolId} 正在安装中，不能${action}。`);
    this.name = "OfficeToolBusyError";
  }
}

const snapshots = new Map<string, WorkOfficeToolInstallStatus>();
const inflight = new Map<string, Promise<void>>();
/** 各工具上一次回写下载进度的时刻（节流用）。 */
const progressAt = new Map<string, number>();

export function getOfficeToolInstallSnapshot(
  toolId: string,
): WorkOfficeToolInstallStatus {
  return snapshots.get(toolId) ?? { state: "idle", logTail: [] };
}

export function getOfficeToolInstallSnapshots(): Record<
  string,
  WorkOfficeToolInstallStatus
> {
  return Object.fromEntries(snapshots);
}

function pushLog(toolId: string, line: string): void {
  const current = getOfficeToolInstallSnapshot(toolId);
  snapshots.set(toolId, {
    ...current,
    logTail: [...current.logTail, line].slice(-LOG_TAIL_LIMIT),
  });
}

function settle(
  toolId: string,
  patch: Partial<WorkOfficeToolInstallStatus>,
): void {
  snapshots.set(toolId, {
    ...getOfficeToolInstallSnapshot(toolId),
    ...patch,
  });
}

function mb(bytes: number): number {
  return Math.max(1, Math.round(bytes / 1024 / 1024));
}

/** 发起安装（幂等）：同工具已在装 → 不重复发起；已安装且校验和一致 → 直接就绪。 */
export function startOfficeToolInstall(options: WorkOfficeToolInstallOptions): {
  started: boolean;
  snapshot: WorkOfficeToolInstallStatus;
} {
  const current = getOfficeToolInstallSnapshot(options.toolId);
  if (inflight.has(options.toolId))
    return { started: false, snapshot: current };
  snapshots.set(options.toolId, {
    state: "installing",
    receivedBytes: 0,
    totalBytes: options.pinned.bytes,
    logTail: [],
    startedAt: new Date().toISOString(),
  });
  const task = runInstall(options)
    .catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : String(error ?? "未知错误");
      settle(options.toolId, {
        state: "error",
        error: message,
        receivedBytes: undefined,
        totalBytes: undefined,
      });
      pushLog(options.toolId, `安装失败：${message}`);
    })
    .finally(() => {
      inflight.delete(options.toolId);
    });
  inflight.set(options.toolId, task);
  return {
    started: true,
    snapshot: getOfficeToolInstallSnapshot(options.toolId),
  };
}

/** 删除托管副本；安装进行中拒绝删除。未安装时什么也不做。 */
export async function removeOfficeTool(options: {
  toolsDir: string;
  toolId: WorkOfficeToolId;
}): Promise<void> {
  if (inflight.has(options.toolId))
    throw new OfficeToolBusyError(options.toolId, "删除");
  await rm(officeToolDir(options.toolsDir, options.toolId), {
    recursive: true,
    force: true,
  });
  snapshots.delete(options.toolId);
}

async function runInstall(
  options: WorkOfficeToolInstallOptions,
): Promise<void> {
  const { toolsDir, toolId, pinned } = options;
  const finalDir = officeToolDir(toolsDir, toolId);

  await mkdir(toolsDir, { recursive: true });
  const existing = await readOfficeToolMarker(toolsDir, toolId);
  if (
    existing?.sha256 === pinned.sha256 &&
    existsSync(join(finalDir, pinned.bin))
  ) {
    settle(toolId, {
      state: "ready",
      receivedBytes: undefined,
      totalBytes: undefined,
    });
    pushLog(toolId, `已安装（v${pinned.version}），跳过下载`);
    return;
  }

  // 暂存区放在工具目录内：与最终目录同一卷，最后一步改名才是原子的。
  const staging = await mkdtemp(join(toolsDir, `.${toolId}.staging-`));
  const archivePath = join(staging, "download");
  const payloadDir = join(staging, "payload");
  const trash = `${finalDir}.trash-${Date.now()}`;
  let diskBytes = 0;
  try {
    await mkdir(payloadDir);
    pushLog(toolId, `下载 ${pinned.asset}（${mb(pinned.bytes)} MB）`);
    const sha256 = await downloadToFile({
      url: pinned.url,
      target: archivePath,
      expectedBytes: pinned.bytes,
      onProgress: (receivedBytes) => {
        const now = Date.now();
        const last = progressAt.get(toolId) ?? 0;
        if (now - last < PROGRESS_UPDATE_MS) return;
        progressAt.set(toolId, now);
        settle(toolId, { receivedBytes });
      },
    });
    if (sha256 !== pinned.sha256)
      throw new Error("校验和不匹配：下载内容与锚定发布不一致，已丢弃。");
    pushLog(toolId, "校验和通过，解包中…");
    settle(toolId, { receivedBytes: undefined, totalBytes: undefined });
    await extractPackage(pinned, archivePath, payloadDir);
    if (!existsSync(join(payloadDir, pinned.bin)))
      throw new Error(`安装包里没有主程序 ${pinned.bin}，已丢弃。`);
    diskBytes = measureDirBytes(payloadDir);
    await writeOfficeToolMarker(payloadDir, {
      toolId,
      version: pinned.version,
      sha256,
      bin: pinned.bin,
      diskBytes,
      installedAt: new Date().toISOString(),
    });
    if (existsSync(finalDir)) await rename(finalDir, trash);
    await rename(payloadDir, finalDir);
  } finally {
    progressAt.delete(toolId);
    await rm(staging, { recursive: true, force: true });
    if (existsSync(trash)) await rm(trash, { recursive: true, force: true });
  }
  // 暂存区清理完才报告就绪：看到 ready 时工具目录里只剩已放置的副本。
  settle(toolId, { state: "ready" });
  pushLog(toolId, `已安装（v${pinned.version}，占用 ${mb(diskBytes)} MB）`);
}

async function downloadToFile(input: {
  url: string;
  target: string;
  expectedBytes: number;
  onProgress: (receivedBytes: number) => void;
}): Promise<string> {
  const controller = new AbortController();
  let stallTimer: NodeJS.Timeout | null = null;
  const armStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(), DOWNLOAD_STALL_MS);
  };
  armStallTimer();
  try {
    const response = await fetch(input.url, {
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok)
      throw new Error(`下载失败：HTTP ${response.status}（${input.url}）`);
    if (!response.body)
      throw new Error(`下载失败：${input.url} 没有返回内容。`);
    const hash = createHash("sha256");
    let received = 0;
    const handle = await open(input.target, "w");
    try {
      const body = response.body as import("node:stream/web").ReadableStream;
      for await (const chunk of Readable.fromWeb(body)) {
        armStallTimer();
        received += chunk.byteLength;
        if (received > input.expectedBytes)
          throw new Error(
            `下载体积超出锚定发布：已收到 ${received} 字节，锚定发布 ${input.expectedBytes} 字节。`,
          );
        hash.update(chunk);
        await handle.write(chunk);
        input.onProgress(received);
      }
    } finally {
      await handle.close();
    }
    if (received !== input.expectedBytes)
      throw new Error(
        `下载体积不符：实际 ${received} 字节，锚定发布 ${input.expectedBytes} 字节。`,
      );
    return hash.digest("hex");
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error(
        `下载中断：${DOWNLOAD_STALL_MS / 1000} 秒内没有收到数据。`,
      );
    throw error;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
}

async function extractPackage(
  pinned: WorkOfficePinnedPackage,
  archivePath: string,
  payloadDir: string,
): Promise<void> {
  if (pinned.kind === "zip") {
    await extractZipPayload(readFileSync(archivePath), payloadDir);
    await markExecutables(join(payloadDir, pinned.bin));
  } else if (pinned.kind === "tar-gz") {
    // tar 保留文件权限；上游包是「单顶层目录」结构，剥掉后主程序位于 payloadDir/bin。
    await extractTar({ file: archivePath, cwd: payloadDir, strip: 1 });
  } else {
    await extractMsi(archivePath, payloadDir);
  }
}

/** zip 不保留可执行权限：主程序所在目录里的文件在类 Unix 平台上补上执行位。 */
async function markExecutables(binPath: string): Promise<void> {
  if (process.platform === "win32") return;
  const dir = dirname(binPath);
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if (statSync(path).isFile()) await chmod(path, 0o755);
  }
}

/**
 * Windows 安装包用「管理安装」方式解包（`msiexec /a`）：只把文件展开到目标目录，
 * 不写注册表、不需要管理员权限，解出的目录可以直接运行。
 */
function extractMsi(archivePath: string, payloadDir: string): Promise<void> {
  if (process.platform !== "win32")
    return Promise.reject(new Error("msi 安装包只能在 Windows 上解包。"));
  return new Promise((resolve, reject) => {
    execFile(
      "msiexec.exe",
      ["/a", archivePath, "/qn", `TARGETDIR=${payloadDir}`],
      { timeout: MSI_EXTRACT_TIMEOUT_MS, windowsHide: true },
      (error) => {
        if (error)
          reject(
            new Error(
              `解包安装包失败（msiexec 退出码 ${error.code ?? "未知"}）。`,
            ),
          );
        else resolve();
      },
    );
  });
}
