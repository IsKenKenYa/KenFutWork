import net from "node:net";
import type { DatabaseSshConfigInput } from "@kenfutwork/shared";
import {
  createIdleResourceCache,
  DEFAULT_IDLE_RESOURCE_MS,
  hashResourceKey,
} from "./pool-cache.js";
import { DatabaseServiceError } from "./types.js";

/**
 * 纯 JS SSH 跳板机本地端口转发器（`ssh2` 懒加载，MIT）：
 * - 仅在连接开启 `ssh.enabled` 时才动态 `import("ssh2")`，零冷启动开销；
 * - 同目标 SSH 隧道经空闲缓存复用（默认 60 秒无请求自动关闭），避免每次查询重复握手，
 *   并保持 `localPort` 稳定以便上层 PG/MySQL/Redis 连接池一并命中；
 * - 隧道异常断开时立即失效剔除，服务退出时由 `disposeAllSshTunnels()` 统一清理。
 */
export interface OpenSshTunnelResult {
  localHost: string;
  localPort: number;
  close(): Promise<void>;
}

const sshTunnelCache = createIdleResourceCache<OpenSshTunnelResult>({
  idleMs: DEFAULT_IDLE_RESOURCE_MS,
  onDispose: (tunnel) => tunnel.close(),
});

export async function disposeAllSshTunnels(): Promise<void> {
  await sshTunnelCache.disposeAll();
}

export async function openSshTunnel(input: {
  ssh: DatabaseSshConfigInput;
  targetHost: string;
  targetPort: number;
  timeoutMs: number;
}): Promise<OpenSshTunnelResult> {
  if (!input.ssh.host.trim() || !input.ssh.username.trim()) {
    throw new DatabaseServiceError(
      "invalid_input",
      "SSH 隧道已启用，但未填写跳板机主机或用户名。",
    );
  }

  const key = hashResourceKey({
    host: input.ssh.host.trim(),
    port: input.ssh.port,
    username: input.ssh.username.trim(),
    authType: input.ssh.authType,
    password: input.ssh.password ?? "",
    privateKey: input.ssh.privateKey ?? "",
    passphrase: input.ssh.passphrase ?? "",
    targetHost: input.targetHost,
    targetPort: input.targetPort,
  });

  const lease = await sshTunnelCache.acquire(key, (invalidate) =>
    createRawSshTunnel(input, invalidate),
  );
  return {
    localHost: lease.value.localHost,
    localPort: lease.value.localPort,
    async close() {
      lease.release();
    },
  };
}

async function createRawSshTunnel(
  input: {
    ssh: DatabaseSshConfigInput;
    targetHost: string;
    targetPort: number;
    timeoutMs: number;
  },
  invalidate: () => void,
): Promise<OpenSshTunnelResult> {
  const { Client } = await import("ssh2");
  const sshClient = new Client();

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      sshClient.end();
      reject(
        new DatabaseServiceError(
          "service_unavailable",
          `SSH 跳板机连接超时（${input.ssh.host}:${input.ssh.port}）。`,
        ),
      );
    }, input.timeoutMs);

    sshClient
      .once("ready", () => {
        clearTimeout(timer);
        resolve();
      })
      .once("error", (err) => {
        clearTimeout(timer);
        reject(
          new DatabaseServiceError(
            "service_unavailable",
            `SSH 跳板机认证或连接失败：${err.message}`,
          ),
        );
      })
      .connect({
        host: input.ssh.host,
        port: input.ssh.port,
        username: input.ssh.username,
        readyTimeout: input.timeoutMs,
        ...(input.ssh.authType === "privateKey"
          ? {
              privateKey: input.ssh.privateKey ?? "",
              ...(input.ssh.passphrase
                ? { passphrase: input.ssh.passphrase }
                : {}),
            }
          : { password: input.ssh.password ?? "" }),
      });
  });

  const sockets = new Set<net.Socket>();
  const server = net.createServer((localSocket) => {
    sockets.add(localSocket);
    localSocket.once("close", () => sockets.delete(localSocket));
    sshClient.forwardOut(
      "127.0.0.1",
      0,
      input.targetHost,
      input.targetPort,
      (err, stream) => {
        if (err) {
          localSocket.destroy(err);
          return;
        }
        localSocket.pipe(stream).pipe(localSocket);
        stream.once("error", () => localSocket.destroy());
        localSocket.once("error", () => stream.destroy());
      },
    );
  });

  const localPort = await new Promise<number>((resolve, reject) => {
    server.once("error", (err) => {
      sshClient.end();
      reject(err);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        sshClient.end();
        reject(new Error("无法分配 SSH 隧道回环端口"));
        return;
      }
      resolve(addr.port);
    });
  });

  sshClient.on("close", invalidate);
  sshClient.on("end", invalidate);
  sshClient.on("error", invalidate);
  server.on("close", invalidate);
  server.on("error", invalidate);

  let closed = false;
  return {
    localHost: "127.0.0.1",
    localPort,
    async close() {
      if (closed) return;
      closed = true;
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      sshClient.end();
    },
  };
}
