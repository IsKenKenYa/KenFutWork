import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CuaDriverClient, CuaDriverClientError } from "./cua-driver-client.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.pop();
    if (fn) await fn();
  }
});

async function startLoopbackDaemon(
  handler: (req: Record<string, unknown>) => Record<string, unknown>,
) {
  const dir = join(
    tmpdir(),
    `kfw-cua-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  const endpoint = join(dir, "d.sock");
  const server: Server = createServer((socket) => {
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buf += chunk;
      const idx = buf.indexOf("\n");
      if (idx === -1) return;
      const req = JSON.parse(buf.slice(0, idx)) as Record<string, unknown>;
      socket.write(`${JSON.stringify(handler(req))}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  cleanup.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });
  return { endpoint, client: new CuaDriverClient(endpoint) };
}

describe("CuaDriverClient 通信协议", () => {
  it("支持 metadata 与 call 往返并携带 session_id 与 client_kind", async () => {
    const seen: Record<string, unknown>[] = [];
    const { client } = await startLoopbackDaemon((req) => {
      seen.push(req);
      if (req.method === "metadata") {
        return {
          ok: true,
          result: { driver_version: "0.73.3", embedded: true },
        };
      }
      return {
        ok: true,
        result: {
          content: [{ type: "text", text: "clicked" }],
          structuredContent: { effect: "confirmed", route: "accessibility" },
        },
      };
    });

    const meta = await client.metadata();
    expect(meta.driver_version).toBe("0.73.3");
    const res = await client.call(
      "click",
      { pid: 10, element_token: "s00000001:2" },
      { sessionId: "run-42" },
    );
    expect(res.structuredContent?.effect).toBe("confirmed");
    expect(seen[1]).toMatchObject({
      method: "call",
      name: "click",
      session_id: "run-42",
      client_kind: "typescript_sdk",
    });
  });

  it("守护返回 ok=false 时抛出 daemon_error", async () => {
    const { client } = await startLoopbackDaemon(() => ({
      ok: false,
      error: "Unknown tool: nope",
      exit_code: 64,
    }));
    await expect(client.call("nope")).rejects.toMatchObject({
      name: "CuaDriverClientError",
      code: "daemon_error",
      exitCode: 64,
    });
  });

  it("AbortSignal 取消时立即中断并报 aborted", async () => {
    const { client } = await startLoopbackDaemon(() => ({
      ok: true,
      result: {},
    }));
    const controller = new AbortController();
    controller.abort("user_stop");
    await expect(
      client.call("list_apps", {}, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(CuaDriverClientError);
    await expect(
      client.call("list_apps", {}, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "aborted" });
  });
});
