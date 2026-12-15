import net from "node:net";
import type { DatabaseSshConfigInput } from "@kenfutwork/shared";
import { DatabaseServiceError } from "./types.js";

/**
 * 纯 JS SSH 跳板机本地端口转发器（`ssh2` 懒加载，MIT）：
 * 仅在连接开启 `ssh.enabled` 时才动态 `import("ssh2")`，零冷启动开销；
 * 每次操作或短会话结束由 `close()` 释放本地监听端口与 SSH 隧道。
 */
export interface OpenSshTunnelResult {
  localHost: string;
  localPort: number;
  close(): Promise<void>;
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
