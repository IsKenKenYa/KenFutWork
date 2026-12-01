import { describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import { ConnectionManager } from "./connection-manager.js";

function fakeSocket() {
  // ws内部服务端构造确实接收3参数；@types/ws的null重载只声明1参数。
  // 显式构造器契约保持真实WebSocket，不以类型断言或伪socket掩盖差异。
  const ServerSocket: new (
    address: null,
    protocols: undefined,
    options: { autoPong: boolean },
  ) => WebSocket = WebSocket;
  const socket = new ServerSocket(null, undefined, { autoPong: true });
  let open = true;
  const sent: string[] = [];
  const closed: Array<{ code?: number; reason?: string }> = [];
  Object.defineProperty(socket, "readyState", {
    get: () => (open ? WebSocket.OPEN : WebSocket.CLOSED),
  });
  vi.spyOn(socket, "send").mockImplementation((data) => {
    sent.push(String(data));
  });
  vi.spyOn(socket, "close").mockImplementation((code, reason) => {
    open = false;
    closed.push({
      ...(code === undefined ? {} : { code }),
      ...(reason === undefined ? {} : { reason: String(reason) }),
    });
    socket.emit("close", code ?? 1000, Buffer.from(reason ?? ""));
  });
  vi.spyOn(socket, "terminate").mockImplementation(() => {
    open = false;
    socket.emit("close", 1006, Buffer.alloc(0));
  });
  return Object.assign(socket, { sent, closed });
}

/**
 * 回归：connectionId 由客户端提供且重连时**复用**（handler 查询参数）。
 * 曾经的坑：新 socket 用同一 id 重新 register 后，旧 socket 迟到的 close 事件
 * 调 remove(connectionId) 把**新注册**删掉——连接活着但 map entry 没了，
 * run 的 ack/流式事件全部 delivered=false（消息进得来、推送出不去，实测整轮假失败）。
 */
describe("ConnectionManager 画布RPC绑定", () => {
  it("文档更新发给实例全部已鉴权连接，无文档绑定也接收且不发往另一实例", () => {
    const manager = new ConnectionManager();
    const own = fakeSocket(),
      another = fakeSocket(),
      foreign = fakeSocket();
    manager.register("own", "instance-A", own);
    manager.register("another", "instance-A", another);
    manager.register("foreign", "instance-B", foreign);
    const message = {
      type: "canvas.document.updated" as const,
      canvasId: "canvas",
      projectId: "project",
      deleted: false,
    };
    expect(
      manager.sendCanvasDocumentUpdatedToInstance("instance-A", message),
    ).toBe(true);
    expect(own.sent.map((value) => JSON.parse(value))).toEqual([message]);
    expect(another.sent.map((value) => JSON.parse(value))).toEqual([message]);
    expect(foreign.sent).toEqual([]);
    manager.dispose();
  });
  it("后台画布同步显式过滤实例，另一实例即使绑定相同ID也不能接收", () => {
    const manager = new ConnectionManager();
    const own = fakeSocket(),
      foreign = fakeSocket();
    manager.register("own", "instance-A", own);
    manager.register("foreign", "instance-B", foreign);
    manager.bindCanvas("own", "canvas");
    manager.bindCanvas("foreign", "canvas");
    manager.pushToCanvas(
      "canvas",
      {
        type: "canvas.sync",
        runId: "actual-job",
        timestamp: new Date().toISOString(),
      },
      "instance-A",
    );
    expect(own.sent).toHaveLength(1);
    expect(foreign.sent).toHaveLength(0);
    manager.dispose();
  });
  it("只向同实例且绑定目标画布的在线连接发送RPC", async () => {
    const manager = new ConnectionManager();
    const foreignInstance = fakeSocket();
    const wrongCanvas = fakeSocket();
    const target = fakeSocket();
    manager.register("foreign", "instance-B", foreignInstance);
    manager.register("other-canvas", "instance-A", wrongCanvas);
    manager.register("target", "instance-A", target);
    manager.bindCanvas("foreign", "canvas-A");
    manager.bindCanvas("other-canvas", "canvas-B");
    manager.bindCanvas("target", "canvas-A");

    const response = manager.rpcCanvas(
      "instance-A",
      "canvas-A",
      "canvas.screenshot",
      { mode: "full" },
    );
    expect(target.sent).toHaveLength(1);
    expect(foreignInstance.sent).toHaveLength(0);
    expect(wrongCanvas.sent).toHaveLength(0);
    const request = JSON.parse(target.sent[0] ?? "null") as { id: string };
    manager.handleRpcResponse("foreign", {
      type: "rpc.response",
      id: request.id,
      result: "forged",
    });
    manager.handleRpcResponse("target", {
      type: "rpc.response",
      id: request.id,
      result: { ok: true },
    });
    await expect(response).resolves.toEqual({ ok: true });
  });

  it("没有匹配的Canvas连接时拒绝", async () => {
    const manager = new ConnectionManager();
    await expect(
      manager.rpcCanvas("instance-A", "canvas-A", "canvas.screenshot", {}),
    ).rejects.toThrow("目标画布未连接");
  });
});

describe("ConnectionManager 重连身份校验", () => {
  it("旧 socket 迟到的 close 不得删除新 socket 的注册", () => {
    const manager = new ConnectionManager();
    const oldSocket = fakeSocket();
    const newSocket = fakeSocket();

    manager.register("conn-reused", "user-1", oldSocket);
    // 重连：同一 id 的新 socket 顶掉旧注册
    manager.register("conn-reused", "user-1", newSocket);

    // 旧 socket 的 close 迟到触发 remove —— 必须因 socket 身份不匹配而 no-op
    manager.remove("conn-reused", oldSocket);
    expect(manager.sendTo("conn-reused", { type: "probe" })).toBe(true);
    expect(newSocket.sent).toEqual(['{"type":"probe"}']);

    // 新 socket 自己 close 才真正删除
    manager.remove("conn-reused", newSocket);
    expect(manager.sendTo("conn-reused", { type: "probe" })).toBe(false);
  });

  it("不带 socket 的 remove 保持旧语义（无身份校验直接删）", () => {
    const manager = new ConnectionManager();
    const socket = fakeSocket();
    manager.register("conn-plain", "user-1", socket);
    manager.remove("conn-plain");
    expect(manager.sendTo("conn-plain", { type: "probe" })).toBe(false);
  });

  it("外来client或instance不能抢同connectionId，原连接和索引不受影响", () => {
    const manager = new ConnectionManager();
    const owner = fakeSocket();
    const foreign = fakeSocket();
    manager.register("shared-id", "instance-A", owner, "client-A");
    manager.bindCanvas("shared-id", "canvas-A");
    expect(() =>
      manager.register("shared-id", "instance-A", foreign, "client-B"),
    ).toThrow("不能接管");
    expect(() =>
      manager.register("shared-id", "instance-B", foreign, "client-A"),
    ).toThrow("不能接管");
    expect(manager.get("shared-id")).toBe(owner);
    expect(manager.getEntry("shared-id")?.canvasId).toBe("canvas-A");
    expect(owner.closed).toHaveLength(0);
    expect(manager.sendTo("shared-id", { type: "still-owned" })).toBe(true);
  });

  it("同client重连关闭旧socket，迟到close不误删新entry；close抛错仍保留新entry", () => {
    const manager = new ConnectionManager();
    const oldSocket = fakeSocket();
    const next = fakeSocket();
    manager.register("same-id", "instance-A", oldSocket, "client-A");
    oldSocket.once("close", () => manager.remove("same-id", oldSocket));
    manager.register("same-id", "instance-A", next, "client-A");
    expect(oldSocket.closed).toEqual([
      { code: 4000, reason: "同一本机客户端已重新连接" },
    ]);
    expect(manager.get("same-id")).toBe(next);
    const replacement = fakeSocket();
    vi.spyOn(next, "close").mockImplementation(() => {
      throw new Error("transport close failed");
    });
    manager.register("same-id", "instance-A", replacement, "client-A");
    expect(manager.get("same-id")).toBe(replacement);
    expect(next.terminate).toHaveBeenCalledOnce();
  });

  it("同client多socket撤权时一个关闭失败仍关闭全部，索引清空并可读报告失败", () => {
    const manager = new ConnectionManager();
    const failed = fakeSocket();
    const second = fakeSocket();
    const other = fakeSocket();
    manager.register("failed", "instance-A", failed, "client-A");
    manager.register("second", "instance-A", second, "client-A");
    manager.register("other", "instance-A", other, "client-B");
    vi.spyOn(failed, "close").mockImplementation(() => {
      throw new Error("transport close failed");
    });
    expect(() => manager.revokeClient("client-A")).toThrow(
      "部分WebSocket关闭尚未确认",
    );
    expect(second.closed[0]?.code).toBe(4001);
    expect(manager.get("failed")).toBeUndefined();
    expect(manager.get("second")).toBeUndefined();
    expect(manager.get("other")).toBe(other);
  });

  it("任务状态推送给实例全部连接：单个断连不影响其他订阅者", () => {
    const manager = new ConnectionManager();
    const broken = fakeSocket(),
      healthy = fakeSocket(),
      foreign = fakeSocket();
    manager.register("broken", "instance-A", broken);
    manager.register("healthy", "instance-A", healthy);
    manager.register("foreign", "instance-B", foreign);
    vi.spyOn(broken, "send").mockImplementation(() => {
      throw new Error("socket already closed");
    });
    const message = {
      type: "job.status" as const,
      jobId: "11111111-1111-4111-8111-111111111111",
      requestId: "req-1",
      jobType: "image_generation" as const,
      status: "running" as const,
      progress: 50,
      updatedAt: "2026-12-02T10:00:00.000Z",
    };
    expect(manager.sendJobStatusToInstance("instance-A", message)).toBe(true);
    expect(healthy.sent.map((value) => JSON.parse(value))).toEqual([message]);
    expect(foreign.sent).toEqual([]);
    expect(manager.sendJobStatusToInstance("instance-C", message)).toBe(false);
    manager.dispose();
  });
});
