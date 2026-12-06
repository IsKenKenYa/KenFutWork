/**
 * 小米 CS2 PPPP 云中继与 DRW 可靠数据通道（零外部依赖，仅用 node:dgram）。
 *
 * 协议说明（公开 CS2/PPPP 线协议 + 小米 0x28 会话关联步骤）：
 *   1. 解码 cloud 返回的 `init_string`，得到目录服务器列表（UDP `:32100`）；
 *   2. 向目录服务器发 `LIST_REQ1 (0x67)`，收集候选 Relay 服务器（`:25000`）与注册 token；
 *   3. 向 Relay 注册并挑选最先响应 `RLY_HELLO_ACK (0x71)` 的节点，请求 `RLY_PORT (0x72)` 分配会话端口；
 *   4. 向目录服务器发 `RLY_REQ (0x80)` 通知摄像头加入该 Relay 端口，同时向会话端口发包维持 NAT 映射，
 *      收到 `RLY_RDY (0x84)` 后即可开始收发可靠 DRW 帧；
 *   5. 收到 `0x28` 会话关联包立即按固定格式回写，并持续确认 `DRW (0xD0)` 与保活 `ALIVE (0xE0)`。
 */

import dgram from "node:dgram";

export const FRAME_MAGIC = 0xf1;
export const FRAME_HEADER_LEN = 4;
export const SERVER_PORT = 32100;
export const RELAY_PORT = 25000;
export const UID_LEN = 20;
export const ADDR_LEN = 16;
export const DRW_MAGIC = 0xd1;
export const CHANNEL_COMMAND = 0;
export const CHANNEL_MEDIA = 2;

export const MSG = {
  MISS_SETUP: 0x28,
  LIST_REQ1: 0x67,
  RLY_HELLO: 0x70,
  RLY_HELLO_ACK: 0x71,
  RLY_PORT: 0x72,
  RLY_PORT_ACK: 0x73,
  RLY_REQ: 0x80,
  RLY_REQ_ACK: 0x81,
  RLY_TO: 0x82,
  RLY_PKT: 0x83,
  RLY_RDY: 0x84,
  DRW: 0xd0,
  DRW_ACK: 0xd1,
  ALIVE: 0xe0,
  ALIVE_ACK: 0xe1,
  CLOSE: 0xf0,
};

const INIT_LUT = Buffer.from(
  "4959433db5bf6da347534f6165e371e9677f02030badb3892b2f35c16b8b95" +
    "9711e5a70deff1050783fb9d3bc5c713171d1f2529d3df",
  "hex",
);

const SEQ_MASK = 0xffff;
const SEQ_WINDOW = 0x8000;
const MAX_PENDING_FRAGMENTS = 512;
const MAX_DRW_MESSAGE_BYTES = 4 * 1024 * 1024;
const MEDIA_QUEUE_MAX = 32;
const MEDIA_QUEUE_MAX_AGE_MS = 750;

/** 解码 CS2 `init_string`，输出目录服务器 IP 列表。 */
export function decodeInitString(encoded) {
  const head = String(encoded ?? "").split(":")[0] ?? "";
  if (!head || head.length % 2 !== 0) {
    throw new Error("摄像头 init_string 格式异常（长度不是偶数或为空）。");
  }
  const out = Buffer.alloc(head.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const hi = head.charCodeAt(2 * i) - 65;
    const lo = head.charCodeAt(2 * i + 1) - 65;
    if (hi < 0 || hi >= 16 || lo < 0 || lo >= 16) {
      throw new Error("摄像头 init_string 包含非法字符。");
    }
    let running = 0x39;
    for (let j = 0; j < i; j += 1) {
      running ^= out[j];
    }
    out[i] = running ^ INIT_LUT[i % INIT_LUT.length] ^ (hi * 16 + lo);
  }
  return out
    .toString("ascii")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 编码 `PREFIX-SERIAL-CHECK` 形态的 20 字节 P2P UID。 */
export function encodeUid(p2pId) {
  const parts = String(p2pId ?? "")
    .trim()
    .split("-");
  if (parts.length !== 3) {
    throw new Error(`无效的 P2P ID 格式：${p2pId}`);
  }
  const serial = Number(parts[1]);
  if (!Number.isInteger(serial) || serial < 0 || serial > 0xffffffff) {
    throw new Error(`无效的 P2P ID 序列号：${p2pId}`);
  }
  const out = Buffer.alloc(UID_LEN);
  Buffer.from(parts[0], "ascii").copy(out, 0, 0, Math.min(parts[0].length, 8));
  out.writeUInt32BE(serial, 8);
  Buffer.from(parts[2], "ascii").copy(out, 12, 0, Math.min(parts[2].length, 8));
  return out;
}

function parseIpv4(ip) {
  const parts = String(ip ?? "")
    .trim()
    .split(".");
  if (parts.length !== 4) {
    throw new Error(`PPPP 仅支持 IPv4 地址，收到：${ip}`);
  }
  return parts.map((part) => {
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) {
      throw new Error(`非法 IPv4 地址：${ip}`);
    }
    return num;
  });
}

/** 编码 16 字节地址块：`00 02` + 小端端口 + 字节序反转的 IPv4 + 8 字节零。 */
export function encodeAddrBlock(ip, port) {
  const octets = parseIpv4(ip);
  const out = Buffer.alloc(ADDR_LEN);
  out[0] = 0x00;
  out[1] = 0x02;
  out.writeUInt16LE(port, 2);
  out[4] = octets[3];
  out[5] = octets[2];
  out[6] = octets[1];
  out[7] = octets[0];
  return out;
}

/** 解码 16 字节地址块为 `{ ip, port }`。 */
export function decodeAddrBlock(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + ADDR_LEN) {
    throw new Error("PPPP 地址块长度不足 16 字节。");
  }
  const port = buf.readUInt16LE(offset + 2);
  const ip = `${buf[offset + 7]}.${buf[offset + 6]}.${buf[offset + 5]}.${buf[offset + 4]}`;
  return { ip, port };
}

/** 编码 8 字节紧凑地址块：`02 00` + 大端端口 + 正序 IPv4。 */
export function compactAddrBlock(ip, port) {
  const octets = parseIpv4(ip);
  const out = Buffer.alloc(8);
  out[0] = 0x02;
  out[1] = 0x00;
  out.writeUInt16BE(port, 2);
  out[4] = octets[0];
  out[5] = octets[1];
  out[6] = octets[2];
  out[7] = octets[3];
  return out;
}

export function encodeFrame(kind, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const out = Buffer.allocUnsafe(FRAME_HEADER_LEN + body.length);
  out[0] = FRAME_MAGIC;
  out[1] = kind & 0xff;
  out.writeUInt16BE(body.length, 2);
  body.copy(out, FRAME_HEADER_LEN);
  return out;
}

export function parseFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < FRAME_HEADER_LEN) return null;
  if (buf[0] !== FRAME_MAGIC) return null;
  const length = buf.readUInt16BE(2);
  if (length > buf.length - FRAME_HEADER_LEN) return null;
  return {
    kind: buf[1],
    payload: buf.subarray(FRAME_HEADER_LEN, FRAME_HEADER_LEN + length),
  };
}

export function isMissSetupRequest(payload) {
  return (
    Buffer.isBuffer(payload) &&
    payload.length >= 88 &&
    payload[0] === 0xa1 &&
    payload[1] === 0x01
  );
}

/** 按抓包确定的重写规则生成 `0x28` 会话关联响应。 */
export function createMissSetupReply(request, localIp, localPort) {
  if (!isMissSetupRequest(request)) {
    throw new Error("无效的 0x28 会话关联请求。");
  }
  const out = Buffer.from(request);
  out[1] = 0x02;
  out[56] = 0xfe;
  out[57] = 0xff;
  out[58] = 0xff;
  out[59] = 0xff;
  for (let i = 0; i < 4; i += 1) {
    out[60 + i] = request[4 + 3 - i];
  }
  encodeAddrBlock(localIp, localPort).copy(out, 64);
  const external = decodeAddrBlock(request, 40);
  compactAddrBlock(external.ip, external.port).copy(out, 80);
  return out;
}

function isSeqBefore(a, b) {
  return ((b - a) & SEQ_MASK) < SEQ_WINDOW && a !== b;
}

/**
 * 单个 DRW 通道重组器：按 16 位循环序号重排乱序分片，切出 `[u32BE 长度][消息]` 完整帧。
 */
export class DataChannel {
  constructor(id) {
    this.id = id;
    this.pending = new Map();
    this.chunks = [];
    this.messages = [];
    this.expected = 0;
    this.head = 0;
    this.available = 0;
  }

  push(seq, data) {
    const masked = seq & SEQ_MASK;
    if (isSeqBefore(masked, this.expected)) {
      return false;
    }
    if (masked !== this.expected) {
      if (this.pending.size < MAX_PENDING_FRAGMENTS) {
        if (!this.pending.has(masked)) {
          this.pending.set(masked, Buffer.from(data));
        }
      }
      return false;
    }
    this.#append(data);
    this.expected = (this.expected + 1) & SEQ_MASK;
    while (this.pending.has(this.expected)) {
      const next = this.pending.get(this.expected);
      this.pending.delete(this.expected);
      this.#append(next);
      this.expected = (this.expected + 1) & SEQ_MASK;
    }
    this.#extractMessages();
    return true;
  }

  poll() {
    return this.messages.shift() ?? null;
  }

  #append(data) {
    if (data && data.length > 0) {
      this.chunks.push(Buffer.from(data));
      this.available += data.length;
    }
  }

  #extractMessages() {
    while (this.available >= 4) {
      const length = this.#peekUInt32BE();
      if (length > MAX_DRW_MESSAGE_BYTES) {
        throw new Error(`DRW 消息长度越界：${length}`);
      }
      if (this.available < 4 + length) return;
      this.#skip(4);
      this.messages.push(this.#read(length));
    }
  }

  #peekUInt32BE() {
    let value = 0;
    let remaining = 4;
    let offset = this.head;
    for (const chunk of this.chunks) {
      for (let i = offset; i < chunk.length && remaining > 0; i += 1) {
        value = ((value << 8) | chunk[i]) >>> 0;
        remaining -= 1;
      }
      if (remaining === 0) break;
      offset = 0;
    }
    return value;
  }

  #skip(count) {
    let left = count;
    while (left > 0 && this.chunks.length > 0) {
      const first = this.chunks[0];
      const inFirst = first.length - this.head;
      if (inFirst > left) {
        this.head += left;
        this.available -= left;
        return;
      }
      this.chunks.shift();
      this.head = 0;
      this.available -= inFirst;
      left -= inFirst;
    }
  }

  #read(count) {
    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count && this.chunks.length > 0) {
      const first = this.chunks[0];
      const inFirst = first.length - this.head;
      const take = Math.min(inFirst, count - written);
      first.copy(out, written, this.head, this.head + take);
      written += take;
      this.available -= take;
      if (take < inFirst) {
        this.head += take;
      } else {
        this.chunks.shift();
        this.head = 0;
      }
    }
    return out;
  }
}

/** 仅保最新直播前沿的媒体队列，防止浏览器消费慢时拉流延迟不断堆积。 */
export class LiveMediaQueue {
  constructor() {
    this.items = [];
    this.waiters = [];
    this.closed = false;
  }

  push(message) {
    if (this.closed) return;
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter.resolve(message);
      return;
    }
    const now = Date.now();
    this.items = this.items.filter(
      (entry) => now - entry.at <= MEDIA_QUEUE_MAX_AGE_MS,
    );
    if (this.items.length >= MEDIA_QUEUE_MAX) {
      this.items = this.items.filter((entry) => entry.isVideo);
    }
    if (this.items.length >= MEDIA_QUEUE_MAX) {
      let lastKey = -1;
      for (let i = this.items.length - 1; i >= 0; i -= 1) {
        if (this.items[i].isKeyframe) {
          lastKey = i;
          break;
        }
      }
      this.items = lastKey > 0 ? this.items.slice(lastKey) : [];
    }
    const codecId = message.length >= 8 ? message.readUInt32LE(4) : 0;
    const flags = message.length >= 16 ? message.readUInt32LE(12) : 0;
    this.items.push({
      at: now,
      message,
      isVideo: codecId === 4 || codecId === 5,
      isKeyframe: (flags & 1) !== 0,
    });
  }

  pop(timeoutMs, signal) {
    if (this.items.length > 0) {
      return Promise.resolve(this.items.shift().message);
    }
    if (this.closed || signal?.aborted) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const entry = {
        resolve: (value) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
      };
      const onAbort = () => {
        this.#removeWaiter(entry);
        resolve(null);
      };
      const timer = setTimeout(() => {
        this.#removeWaiter(entry);
        resolve(null);
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.push(entry);
    });
  }

  close() {
    this.closed = true;
    this.items = [];
    while (this.waiters.length > 0) {
      this.waiters.shift().resolve(null);
    }
  }

  #removeWaiter(target) {
    this.waiters = this.waiters.filter((item) => item !== target);
  }
}

/** 已建立的 CS2 Relay 连接，负责 DRW 收发、0x28 应答与保活。 */
export class PpppConnection {
  constructor({ socket, relayIp, relayPort, localIp, localPort, onError }) {
    this.socket = socket;
    this.relayIp = relayIp;
    this.relayPort = relayPort;
    this.localIp = localIp;
    this.localPort = localPort;
    this.onError = onError ?? (() => {});
    this.commandChannel = new DataChannel(CHANNEL_COMMAND);
    this.mediaChannel = new DataChannel(CHANNEL_MEDIA);
    this.commandQueue = [];
    this.commandWaiters = [];
    this.mediaQueue = new LiveMediaQueue();
    this.commandSeq = 0;
    this.closed = false;

    this.#onMessage = this.#handleMessage.bind(this);
    this.#onClose = () => this.close();
    this.#onSocketError = (error) => {
      if (!this.closed) this.onError(error);
    };
    this.socket.on("message", this.#onMessage);
    this.socket.on("error", this.#onSocketError);
    this.socket.once("close", this.#onClose);
  }

  #onMessage;
  #onClose;
  #onSocketError;

  sendRaw(datagram) {
    if (this.closed) return;
    try {
      this.socket.send(datagram, this.relayPort, this.relayIp, (error) => {
        if (error && !this.closed) this.onError(error);
      });
    } catch (error) {
      if (!this.closed) this.onError(error);
    }
  }

  sendCommand(command, body = Buffer.alloc(0)) {
    const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const total = 4 + bodyBuf.length;
    const drw = Buffer.allocUnsafe(4 + 8 + bodyBuf.length);
    drw[0] = DRW_MAGIC;
    drw[1] = CHANNEL_COMMAND;
    drw.writeUInt16BE(this.commandSeq, 2);
    this.commandSeq = (this.commandSeq + 1) & SEQ_MASK;
    drw.writeUInt32BE(total, 4);
    drw.writeUInt32BE(command >>> 0, 8);
    bodyBuf.copy(drw, 12);
    this.sendRaw(encodeFrame(MSG.DRW, drw));
  }

  nextCommand(timeoutMs, signal) {
    if (this.commandQueue.length > 0) {
      return Promise.resolve(this.commandQueue.shift());
    }
    if (this.closed || signal?.aborted) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const entry = {
        resolve: (value) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
      };
      const onAbort = () => {
        this.commandWaiters = this.commandWaiters.filter((w) => w !== entry);
        resolve(null);
      };
      const timer = setTimeout(() => {
        this.commandWaiters = this.commandWaiters.filter((w) => w !== entry);
        resolve(null);
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.commandWaiters.push(entry);
    });
  }

  nextMedia(timeoutMs, signal) {
    return this.mediaQueue.pop(timeoutMs, signal);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.socket.off("message", this.#onMessage);
    this.socket.off("error", this.#onSocketError);
    this.socket.off("close", this.#onClose);
    this.mediaQueue.close();
    while (this.commandWaiters.length > 0) {
      this.commandWaiters.shift().resolve(null);
    }
    const closeSocket = () => {
      try {
        this.socket.close();
      } catch {
        // socket 可能已关闭
      }
    };
    const timer = setTimeout(closeSocket, 50);
    timer.unref?.();
    try {
      this.socket.send(
        encodeFrame(MSG.CLOSE),
        this.relayPort,
        this.relayIp,
        () => {
          clearTimeout(timer);
          closeSocket();
        },
      );
    } catch {
      clearTimeout(timer);
      closeSocket();
    }
  }

  #pushCommand(message) {
    if (this.commandWaiters.length > 0) {
      this.commandWaiters.shift().resolve(message);
    } else {
      this.commandQueue.push(message);
    }
  }

  #handleMessage(buf, rinfo) {
    if (this.closed || rinfo.address !== this.relayIp) return;
    const frame = parseFrame(buf);
    if (!frame) return;
    if (frame.kind === MSG.DRW) {
      const payload = frame.payload;
      if (payload.length < 4 || payload[0] !== DRW_MAGIC) return;
      const channel = payload[1];
      const seq = payload.readUInt16BE(2);
      this.sendRaw(
        encodeFrame(
          MSG.DRW_ACK,
          Buffer.from([DRW_MAGIC, channel, 0, 1, payload[2], payload[3]]),
        ),
      );
      const target =
        channel === CHANNEL_COMMAND
          ? this.commandChannel
          : channel === CHANNEL_MEDIA
            ? this.mediaChannel
            : null;
      if (!target) return;
      try {
        target.push(seq, payload.subarray(4));
      } catch (error) {
        this.onError(error);
        this.close();
        return;
      }
      for (let msg = target.poll(); msg !== null; msg = target.poll()) {
        if (channel === CHANNEL_COMMAND) {
          this.#pushCommand(msg);
        } else {
          this.mediaQueue.push(msg);
        }
      }
      return;
    }
    if (frame.kind === MSG.ALIVE) {
      this.sendRaw(encodeFrame(MSG.ALIVE_ACK));
      return;
    }
    if (frame.kind === MSG.MISS_SETUP) {
      if (isMissSetupRequest(frame.payload)) {
        this.sendRaw(
          encodeFrame(
            MSG.MISS_SETUP,
            createMissSetupReply(frame.payload, this.localIp, this.localPort),
          ),
        );
      }
      return;
    }
    if (frame.kind === MSG.CLOSE) {
      this.close();
    }
  }
}

async function probeLocalIp(serverIp, createSocket) {
  const probe = createSocket();
  try {
    await new Promise((resolve) => {
      probe.once("error", () => resolve());
      probe.connect(SERVER_PORT, serverIp, () => resolve());
    });
    const addr = probe.address();
    return addr?.address && addr.address !== "0.0.0.0"
      ? addr.address
      : "0.0.0.0";
  } catch {
    return "0.0.0.0";
  } finally {
    try {
      probe.close();
    } catch {
      // 忽略探活句柄关闭错误
    }
  }
}

function waitFrames(socket, untilMs, onFrame, signal) {
  if (signal?.aborted) return Promise.resolve();
  const remaining = untilMs - Date.now();
  if (remaining <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.off("message", onMessage);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const onMessage = (buf, rinfo) => {
      const frame = parseFrame(buf);
      if (!frame) return;
      const stop = onFrame(frame, rinfo, (nextStopMs) => {
        const left = Math.max(0, nextStopMs - Date.now());
        clearTimeout(timer);
        timer = setTimeout(finish, left);
      });
      if (stop === true) finish();
    };
    let timer = setTimeout(finish, remaining);
    socket.on("message", onMessage);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function registrationPacket(token4, uidBytes) {
  const out = Buffer.alloc(28);
  token4.copy(out, 0, 0, 4);
  uidBytes.copy(out, 4, 0, UID_LEN);
  return encodeFrame(MSG.RLY_PKT, out);
}

/**
 * 建立 CS2 云中继会话，返回已就绪的 `PpppConnection`。
 */
export async function connectCs2Relay({
  p2pId,
  servers,
  timeoutMs = 30_000,
  signal,
  createSocket = () => dgram.createSocket("udp4"),
  discoverLocalIp = (ip) => probeLocalIp(ip, createSocket),
  onProgress = () => {},
}) {
  if (!Array.isArray(servers) || servers.length === 0) {
    throw new Error("摄像头未返回任何 CS2 调度服务器。");
  }
  const uidBytes = encodeUid(p2pId);
  const socket = createSocket();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, "0.0.0.0", () => {
      socket.off("error", reject);
      resolve();
    });
  });

  const closeSocket = () => {
    try {
      socket.close();
    } catch {
      // ignore
    }
  };

  try {
    const localIp = await discoverLocalIp(servers[0]);
    const localPort = socket.address().port;
    const deadline = Date.now() + timeoutMs;
    let lastReason = "等待小米中继响应超时";

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        throw new Error("已取消摄像头连接。");
      }

      onProgress("正在向小米调度服务器查询中继节点…");
      const candidates = new Map();
      const listReq = encodeFrame(MSG.LIST_REQ1, uidBytes);
      for (const server of servers) {
        socket.send(listReq, SERVER_PORT, server);
      }
      const hardStop = Math.min(Date.now() + 2500, deadline);
      await waitFrames(
        socket,
        hardStop,
        (frame, _rinfo, reschedule) => {
          if (frame.kind !== MSG.RLY_TO || frame.payload.length < 20) return;
          const addr = decodeAddrBlock(frame.payload, 0);
          const token = Buffer.from(frame.payload.subarray(16, 20));
          const key = `${addr.ip}:${addr.port}`;
          const entry = candidates.get(key) ?? {
            ip: addr.ip,
            port: addr.port,
            tokens: [],
          };
          if (!entry.tokens.some((existing) => existing.equals(token))) {
            entry.tokens.push(token);
          }
          candidates.set(key, entry);
          reschedule(Math.min(Date.now() + 600, hardStop));
        },
        signal,
      );

      if (candidates.size === 0) {
        lastReason =
          "调度服务器未返回可用中继候选（摄像头可能离线或 UDP 被拦截）";
        continue;
      }

      onProgress(`已发现 ${candidates.size} 个中继候选，正在握手…`);
      let chosenIp = null;
      for (
        let attempt = 0;
        attempt < 4 && Date.now() < deadline;
        attempt += 1
      ) {
        for (const candidate of candidates.values()) {
          for (const token of candidate.tokens) {
            const reg = registrationPacket(token, uidBytes);
            for (let repeat = 0; repeat < 4; repeat += 1) {
              socket.send(reg, candidate.port, candidate.ip);
            }
          }
          socket.send(encodeFrame(MSG.RLY_HELLO), candidate.port, candidate.ip);
        }
        await waitFrames(
          socket,
          Math.min(Date.now() + 2500, deadline),
          (frame, rinfo) => {
            if (frame.kind === MSG.RLY_HELLO_ACK) {
              chosenIp = rinfo.address;
              return true;
            }
          },
          signal,
        );
        if (chosenIp) break;
      }

      if (!chosenIp) {
        lastReason = "中继节点未响应注册请求（可能被防火墙或代理 TUN 拦截）";
        continue;
      }

      let sessionToken = null;
      let sessionPort = 0;
      for (
        let attempt = 0;
        attempt < 4 && Date.now() < deadline;
        attempt += 1
      ) {
        socket.send(encodeFrame(MSG.RLY_PORT), RELAY_PORT, chosenIp);
        await waitFrames(
          socket,
          Math.min(Date.now() + 2000, deadline),
          (frame) => {
            if (frame.kind === MSG.RLY_PORT_ACK && frame.payload.length >= 6) {
              sessionToken = Buffer.from(frame.payload.subarray(0, 4));
              sessionPort = frame.payload.readUInt16BE(4);
              return true;
            }
          },
          signal,
        );
        if (sessionToken && sessionPort > 0) break;
      }

      if (!sessionToken || sessionPort <= 0) {
        lastReason = "中继节点未分配会话端口";
        continue;
      }

      onProgress("正在等待摄像头加入中继会话…");
      const rlyReqPayload = Buffer.alloc(UID_LEN + ADDR_LEN + 4);
      uidBytes.copy(rlyReqPayload, 0);
      encodeAddrBlock(chosenIp, sessionPort).copy(rlyReqPayload, UID_LEN);
      sessionToken.copy(rlyReqPayload, UID_LEN + ADDR_LEN);
      const rlyReq = encodeFrame(MSG.RLY_REQ, rlyReqPayload);
      const keepAlive = registrationPacket(sessionToken, uidBytes);

      let joined = false;
      for (
        let attempt = 0;
        attempt < 6 && Date.now() < deadline;
        attempt += 1
      ) {
        for (const server of servers) {
          socket.send(rlyReq, SERVER_PORT, server);
        }
        // 对称 NAT 下必须主动向会话端口发包打通回包映射，否则永远收不到 RLY_RDY。
        for (let repeat = 0; repeat < 24; repeat += 1) {
          socket.send(keepAlive, sessionPort, chosenIp);
        }
        await waitFrames(
          socket,
          Math.min(Date.now() + 2000, deadline),
          (frame) => {
            if (frame.kind === MSG.RLY_RDY) {
              joined = true;
              return true;
            }
          },
          signal,
        );
        if (joined) break;
      }

      if (!joined) {
        lastReason =
          "摄像头未加入中继（若手机米家 App 正在看同一台画面，请先退出后再试）";
        continue;
      }

      return new PpppConnection({
        socket,
        relayIp: chosenIp,
        relayPort: sessionPort,
        localIp,
        localPort,
      });
    }

    throw new Error(lastReason);
  } catch (error) {
    closeSocket();
    throw error;
  }
}
