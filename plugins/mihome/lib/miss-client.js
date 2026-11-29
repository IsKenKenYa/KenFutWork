/**
 * 小米 MISS（Mi Secure Streaming）应用层会话客户端。
 *
 * 跑在已建立的 CS2 `PpppConnection` 之上：
 *   - 通道 0：明文认证 `0x100` → 加密信令 `0x1001`（开流 `0x102`、停流 `0x103`、云台 `0x112`）
 *   - 通道 2：32 字节明文小端头 + ChaCha20 加密音视频帧（H.264 / H.265 / PCMA / Opus）
 */

import { randomUUID } from "node:crypto";
import { decryptMissPayload, encryptMissPayload } from "./miss-crypto.js";

export const CMD = {
  AUTH_REQ: 0x100,
  AUTH_RES: 0x101,
  VIDEO_START: 0x102,
  VIDEO_STOP: 0x103,
  AUDIO_START: 0x104,
  AUDIO_STOP: 0x105,
  MOTOR: 0x112,
  ENCODED: 0x1001,
};

export const CODEC = {
  H264: 4,
  H265: 5,
  PCMA: 1027,
  OPUS: 1032,
};

export const MOTOR_DIRECTION = {
  left: 1,
  right: 2,
  up: 3,
  down: 4,
};

export function videoStartPayload({ quality = 2, audio = false, channel = 0 }) {
  const enableaudio = audio ? 1 : 0;
  if (channel > 0) {
    return JSON.stringify({
      videoquality: -1,
      videoquality2: quality,
      enableaudio,
    });
  }
  return JSON.stringify({ videoquality: quality, enableaudio });
}

export function parseMediaPacket(message, sessionKey) {
  if (!Buffer.isBuffer(message) || message.length < 32) {
    throw new Error("MISS 媒体数据包长度不足 32 字节。");
  }
  const codecId = message.readUInt32LE(4);
  const sequence = message.readUInt32LE(8);
  const flags = message.readUInt32LE(12);
  const timestampMs = Number(message.readBigUInt64LE(16));
  const payload = decryptMissPayload(sessionKey, message.subarray(32));
  return {
    codecId,
    sequence,
    flags,
    isKeyframe: (flags & 1) !== 0,
    isVideo: codecId === CODEC.H264 || codecId === CODEC.H265,
    timestampMs,
    payload,
  };
}

export function createMissClient({ conn, sessionKey }) {
  function sendEncrypted(command, jsonText) {
    const body = Buffer.from(jsonText, "utf8");
    const inner = Buffer.allocUnsafe(4 + body.length);
    inner.writeUInt32BE(command >>> 0, 0);
    body.copy(inner, 4);
    conn.sendCommand(CMD.ENCODED, encryptMissPayload(sessionKey, inner));
  }

  async function authenticate({
    clientPublicHex,
    signHex,
    timeoutMs = 10_000,
    signal,
  }) {
    const body = Buffer.from(
      JSON.stringify({
        public_key: clientPublicHex,
        sign: signHex,
        uuid: randomUUID(),
        support_encrypt: 15,
      }),
      "utf8",
    );
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !signal?.aborted) {
      conn.sendCommand(CMD.AUTH_REQ, body);
      const msg = await conn.nextCommand(
        Math.min(2000, Math.max(200, deadline - Date.now())),
        signal,
      );
      if (!msg || msg.length < 4) continue;
      const cmdId = msg.readUInt32BE(0);
      if (cmdId !== CMD.AUTH_RES) continue;
      const text = msg.subarray(4).toString("utf8");
      if (!text.includes('"result":"success"')) {
        throw new Error(`摄像头拒绝了会话认证：${text}`);
      }
      return text;
    }
    throw new Error("摄像头会话认证超时（未收到认证响应）。");
  }

  function startVideo(options = {}) {
    const quality = Number(options.quality ?? 2);
    const audio = Boolean(options.audio);
    const channel = Number(options.channel ?? 0);
    sendEncrypted(
      CMD.VIDEO_START,
      videoStartPayload({ quality, audio, channel }),
    );
    if (audio) {
      sendEncrypted(CMD.AUDIO_START, "");
    }
  }

  function setAudio(enabled) {
    sendEncrypted(enabled ? CMD.AUDIO_START : CMD.AUDIO_STOP, "");
  }

  function stopVideo() {
    sendEncrypted(CMD.VIDEO_STOP, "");
  }

  function motor(directionOrOp) {
    const op =
      typeof directionOrOp === "number"
        ? directionOrOp
        : MOTOR_DIRECTION[String(directionOrOp ?? "")];
    if (!op || op < 1 || op > 4) {
      throw new Error(`不支持的云台方向：${String(directionOrOp)}`);
    }
    sendEncrypted(CMD.MOTOR, JSON.stringify({ operation: op }));
  }

  async function nextMedia(timeoutMs = 250, signal) {
    const msg = await conn.nextMedia(timeoutMs, signal);
    if (!msg) return null;
    return parseMediaPacket(msg, sessionKey);
  }

  return {
    authenticate,
    sendEncrypted,
    startVideo,
    setAudio,
    stopVideo,
    motor,
    nextMedia,
    close: () => conn.close(),
  };
}
