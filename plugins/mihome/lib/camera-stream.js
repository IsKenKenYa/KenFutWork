/**
 * 米家摄像头实时流会话管理（CS2 云中继 → MISS 解密 → 二进制帧流）。
 *
 * 帧封装（固定 16 字节头，供面板端 `fetch().body.getReader()` 增量拆包）：
 *   0..2   魔数 `"KF"` (`0x4B, 0x46`)
 *   2      帧类型：`1=video`, `2=audio`, `3=info(JSON)`, `4=error(JSON)`
 *   3      标志位：`bit0=1` 表示视频关键帧
 *   4..6   codecId（大端 u16：4=H264, 5=H265, 1027=PCMA, 1032=OPUS）
 *   6..10  payloadLen（大端 u32）
 *   10..16 timestampMs（大端 48 位无符号整数）
 */

import { PassThrough } from "node:stream";
import { createMissClient } from "./miss-client.js";
import { computeSessionKey, generateKeyPair } from "./miss-crypto.js";
import { connectCs2Relay, decodeInitString } from "./pppp.js";

export const STREAM_MAGIC_0 = 0x4b;
export const STREAM_MAGIC_1 = 0x46;
export const STREAM_HEADER_LEN = 16;

export const STREAM_KIND = {
  VIDEO: 1,
  AUDIO: 2,
  INFO: 3,
  ERROR: 4,
};

const VENDOR_NAMES = {
  1: "TUTK",
  3: "Agora",
  4: "CS2",
  6: "MTP",
};

const FIRST_FRAME_TIMEOUT_MS = 30_000;
const IDLE_MEDIA_TIMEOUT_MS = 30_000;

export function encodeStreamPacket({
  kind,
  codecId = 0,
  flags = 0,
  timestampMs = 0,
  payload = Buffer.alloc(0),
}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const packet = Buffer.allocUnsafe(STREAM_HEADER_LEN + body.length);
  packet[0] = STREAM_MAGIC_0;
  packet[1] = STREAM_MAGIC_1;
  packet[2] = kind & 0xff;
  packet[3] = flags & 0xff;
  packet.writeUInt16BE(codecId & 0xffff, 4);
  packet.writeUInt32BE(body.length >>> 0, 6);
  const ts = Math.max(0, Math.floor(Number(timestampMs) || 0));
  const hi = Math.floor(ts / 0x1_0000_0000) & 0xffff;
  const lo = ts >>> 0;
  packet.writeUInt16BE(hi, 10);
  packet.writeUInt32BE(lo, 12);
  body.copy(packet, STREAM_HEADER_LEN);
  return packet;
}

export function extractProvisioning(raw, keyPair) {
  const vendorObj =
    raw?.vendor && typeof raw.vendor === "object" ? raw.vendor : raw;
  const vendorId = Number(vendorObj?.vendor ?? raw?.vendor);
  if (!Number.isInteger(vendorId)) {
    throw new Error("米家云未返回摄像头的 P2P 协议类型（请确认设备在线）。");
  }
  if (vendorId !== 4) {
    const label = VENDOR_NAMES[vendorId] ?? `vendor=${vendorId}`;
    throw new Error(
      `当前远程拉流仅支持 CS2 摄像头，该设备使用的是 ${label} 协议。`,
    );
  }
  const params = vendorObj?.vendor_params ?? raw?.vendor_params ?? {};
  const p2pId = String(params?.p2p_id ?? raw?.p2p_id ?? "").trim();
  const initString = String(
    params?.init_string ?? raw?.init_string ?? "",
  ).trim();
  const devicePublic = String(
    raw?.public_key ?? vendorObj?.public_key ?? "",
  ).trim();
  const sign = String(raw?.sign ?? vendorObj?.sign ?? "").trim();
  if (!p2pId || !initString || !devicePublic || !sign) {
    throw new Error(
      "米家云返回的远程视频授权参数不完整，请确认摄像头在线及账号权限后重试。",
    );
  }
  const servers = decodeInitString(initString);
  if (servers.length === 0) {
    throw new Error("摄像头调度服务器列表为空，无法发起中继连接。");
  }
  const sessionKey = computeSessionKey(keyPair.privateKey, devicePublic);
  return {
    vendorId,
    p2pId,
    servers,
    devicePublic,
    sign,
    clientPublicHex: keyPair.publicHex,
    sessionKey,
  };
}

export class CameraStreamError extends Error {
  constructor(message, status = 502, code = "camera_stream_failed") {
    super(message);
    this.name = "CameraStreamError";
    this.status = status;
    this.code = code;
  }
}

export function createCameraManager({
  client,
  connectRelay = connectCs2Relay,
  createMiss = createMissClient,
  generateKeys = generateKeyPair,
  firstFrameTimeoutMs = FIRST_FRAME_TIMEOUT_MS,
  idleMediaTimeoutMs = IDLE_MEDIA_TIMEOUT_MS,
  logger,
}) {
  /** 键 = `${instanceId}:${did}` -> 活跃会话 */
  const activeSessions = new Map();

  function sessionKeyOf(instanceId, did) {
    return `${instanceId}:${did}`;
  }

  function closeSession(key) {
    const existing = activeSessions.get(key);
    if (!existing) return;
    activeSessions.delete(key);
    existing.dispose();
  }

  async function openStream({
    instanceId,
    session,
    did,
    quality = 2,
    audio = false,
    channel = 0,
    signal,
  }) {
    const cleanDid = String(did ?? "").trim();
    if (!cleanDid) {
      throw new CameraStreamError("缺少摄像头 did。", 400, "invalid_request");
    }

    const key = sessionKeyOf(instanceId, cleanDid);
    closeSession(key);

    const keyPair = generateKeys();
    let provisioningRaw;
    try {
      provisioningRaw = await client.getMissVendor(session, {
        did: cleanDid,
        appPubkey: keyPair.publicHex,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new CameraStreamError(
        `获取摄像头视频授权失败：${msg}`,
        502,
        "provisioning_failed",
      );
    }

    let prov;
    try {
      prov = extractProvisioning(provisioningRaw, keyPair);
    } catch (error) {
      throw new CameraStreamError(
        error instanceof Error ? error.message : String(error),
        422,
        "vendor_unsupported",
      );
    }

    const stream = new PassThrough();
    const internalAbort = new AbortController();
    let miss = null;
    let conn = null;
    let closed = false;

    const writeInfo = (payload) => {
      if (closed || stream.destroyed || stream.writableEnded) return;
      stream.write(
        encodeStreamPacket({
          kind: STREAM_KIND.INFO,
          payload: Buffer.from(JSON.stringify(payload), "utf8"),
        }),
      );
    };

    const writeErrorAndEnd = (message) => {
      if (closed || stream.destroyed || stream.writableEnded) return;
      stream.write(
        encodeStreamPacket({
          kind: STREAM_KIND.ERROR,
          payload: Buffer.from(JSON.stringify({ error: message }), "utf8"),
        }),
      );
      stream.end();
    };

    const dispose = () => {
      if (closed) return;
      closed = true;
      internalAbort.abort();
      signal?.removeEventListener("abort", onExternalAbort);
      try {
        miss?.stopVideo?.();
      } catch {
        // ignore
      }
      try {
        miss?.close?.();
      } catch {
        // ignore
      }
      try {
        conn?.close?.();
      } catch {
        // ignore
      }
      if (!stream.destroyed && !stream.writableEnded) {
        stream.end();
      }
      if (activeSessions.get(key)?.dispose === dispose) {
        activeSessions.delete(key);
      }
    };

    const onExternalAbort = () => dispose();
    if (signal?.aborted) {
      dispose();
      return { stream, dispose };
    }
    signal?.addEventListener("abort", onExternalAbort, { once: true });
    stream.once("close", dispose);

    const record = {
      did: cleanDid,
      quality,
      audio,
      channel,
      miss: null,
      dispose,
    };
    activeSessions.set(key, record);

    void (async () => {
      try {
        writeInfo({
          stage: "relay",
          message: "正在连接小米公网中继服务器…",
        });
        conn = await connectRelay({
          p2pId: prov.p2pId,
          servers: prov.servers,
          timeoutMs: 30_000,
          signal: internalAbort.signal,
          onProgress: (message) => writeInfo({ stage: "relay", message }),
        });
        if (internalAbort.signal.aborted) return;

        writeInfo({ stage: "auth", message: "正在建立 MISS 加密会话…" });
        miss = createMiss({ conn, sessionKey: prov.sessionKey });
        record.miss = miss;
        await miss.authenticate({
          clientPublicHex: prov.clientPublicHex,
          signHex: prov.sign,
          timeoutMs: 10_000,
          signal: internalAbort.signal,
        });
        if (internalAbort.signal.aborted) return;

        writeInfo({ stage: "starting", message: "正在请求摄像头出画…" });
        miss.startVideo({
          quality: record.quality,
          audio: record.audio,
          channel: record.channel,
        });

        let gotFirstVideo = false;
        let lastMediaAt = Date.now();
        let lastHeartbeatAt = Date.now();

        while (!internalAbort.signal.aborted && !closed) {
          const packet = await miss.nextMedia(500, internalAbort.signal);
          if (internalAbort.signal.aborted || closed) break;
          const now = Date.now();
          if (!packet) {
            const waitLimit = gotFirstVideo
              ? idleMediaTimeoutMs
              : firstFrameTimeoutMs;
            if (now - lastMediaAt >= waitLimit) {
              throw new Error(
                gotFirstVideo
                  ? "摄像头视频流长时间无新帧，连接已断开。"
                  : "已连接中继并完成认证，但摄像头超时未返回视频帧（请确认镜头未关闭或未被手机米家占用）。",
              );
            }
            if (now - lastHeartbeatAt >= 5000) {
              lastHeartbeatAt = now;
              writeInfo({ stage: gotFirstVideo ? "live" : "starting" });
            }
            continue;
          }

          lastMediaAt = now;
          if (packet.isVideo) {
            if (!gotFirstVideo) {
              gotFirstVideo = true;
              writeInfo({
                stage: "live",
                codecId: packet.codecId,
                message: "已出画",
              });
            }
            stream.write(
              encodeStreamPacket({
                kind: STREAM_KIND.VIDEO,
                codecId: packet.codecId,
                flags: packet.isKeyframe ? 1 : 0,
                timestampMs: packet.timestampMs,
                payload: packet.payload,
              }),
            );
          } else {
            stream.write(
              encodeStreamPacket({
                kind: STREAM_KIND.AUDIO,
                codecId: packet.codecId,
                flags: 0,
                timestampMs: packet.timestampMs,
                payload: packet.payload,
              }),
            );
          }
        }
      } catch (error) {
        if (!internalAbort.signal.aborted && !closed) {
          const message =
            error instanceof Error ? error.message : String(error);
          logger?.warn?.(`米家摄像头 ${cleanDid} 拉流失败：`, message);
          writeErrorAndEnd(message);
        }
      } finally {
        dispose();
      }
    })();

    return { stream, dispose };
  }

  function controlActive({ instanceId, did, quality, audio }) {
    const record = activeSessions.get(sessionKeyOf(instanceId, String(did)));
    if (!record?.miss) {
      throw new CameraStreamError(
        "当前没有进行中的摄像头会话，请先打开实时画面。",
        409,
        "stream_not_active",
      );
    }
    if (quality !== undefined) {
      const q = Number(quality);
      if (!Number.isInteger(q) || q < 0 || q > 3) {
        throw new CameraStreamError(
          "无效的画质档位（需为 0..3）。",
          400,
          "invalid_request",
        );
      }
      record.quality = q;
      record.miss.startVideo({
        quality: record.quality,
        audio: record.audio,
        channel: record.channel,
      });
    }
    if (audio !== undefined) {
      record.audio = Boolean(audio);
      record.miss.setAudio(record.audio);
    }
    return {
      ok: true,
      quality: record.quality,
      audio: record.audio,
    };
  }

  function movePtz({ instanceId, did, direction }) {
    const record = activeSessions.get(sessionKeyOf(instanceId, String(did)));
    if (!record?.miss) {
      throw new CameraStreamError(
        "请先打开摄像头实时画面再操作云台。",
        409,
        "stream_not_active",
      );
    }
    try {
      record.miss.motor(direction);
    } catch (error) {
      throw new CameraStreamError(
        error instanceof Error ? error.message : String(error),
        400,
        "invalid_request",
      );
    }
    return { ok: true, direction };
  }

  function disposeInstance(instanceId) {
    const prefix = `${instanceId}:`;
    for (const key of [...activeSessions.keys()]) {
      if (key.startsWith(prefix)) closeSession(key);
    }
  }

  function disposeAll() {
    for (const key of [...activeSessions.keys()]) {
      closeSession(key);
    }
  }

  return {
    openStream,
    controlActive,
    movePtz,
    disposeInstance,
    disposeAll,
    activeCount: () => activeSessions.size,
  };
}
