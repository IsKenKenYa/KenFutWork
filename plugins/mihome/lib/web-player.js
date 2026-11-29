/**
 * 米家摄像头纯前端播放器原语（无外部依赖，保持 ESM 以便宿主单测与面板共用）。
 *
 * 负责：
 * - 增量拆解服务端下发的 `KF` 二进制媒体流帧；
 * - 切分 H.264 / H.265 Annex-B NALU，缓存参数集（VPS/SPS/PPS）并推导 WebCodecs codec 字符串；
 * - G.711 A-law（PCMA）查表解码为 Float32 PCM；
 * - 驱动浏览器 `VideoDecoder` + `<canvas>` 与 `AudioDecoder` / `AudioContext` 实时播放。
 */

export const STREAM_MAGIC_0 = 0x4b;
export const STREAM_MAGIC_1 = 0x46;
export const STREAM_HEADER_LEN = 16;

export const STREAM_KIND = {
  VIDEO: 1,
  AUDIO: 2,
  INFO: 3,
  ERROR: 4,
};

export const CODEC = {
  H264: 4,
  H265: 5,
  PCMA: 1027,
  OPUS: 1032,
};

const PCMA_LUT = (() => {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const input = i ^ 0x55;
    const sign = input & 0x80;
    const exponent = (input & 0x70) >> 4;
    const mantissa = input & 0x0f;
    let sample = mantissa << 4;
    sample += 8;
    if (exponent !== 0) sample += 0x100;
    if (exponent > 1) sample <<= exponent - 1;
    const linear = sign === 0 ? sample : -sample;
    table[i] = linear / 32768;
  }
  return table;
})();

/** 把 G.711 A-law 字节流转为 WebAudio 可播放的 Float32 PCM（范围 -1..1）。 */
export function decodePcmaToFloat32(bytes) {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = PCMA_LUT[bytes[i]];
  }
  return out;
}

/** 增量读取 `KF` 帧封装，兼容任意 TCP/HTTP 分块边界。 */
export class StreamPacketReader {
  constructor() {
    this.buffer = new Uint8Array(0);
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return [];
    const next = new Uint8Array(this.buffer.length + chunk.length);
    next.set(this.buffer, 0);
    next.set(chunk, this.buffer.length);
    this.buffer = next;

    const packets = [];
    let offset = 0;
    while (this.buffer.length - offset >= STREAM_HEADER_LEN) {
      if (
        this.buffer[offset] !== STREAM_MAGIC_0 ||
        this.buffer[offset + 1] !== STREAM_MAGIC_1
      ) {
        throw new Error("媒体流帧魔数不匹配，数据可能已损坏。");
      }
      const view = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset + offset,
        STREAM_HEADER_LEN,
      );
      const kind = this.buffer[offset + 2];
      const flags = this.buffer[offset + 3];
      const codecId = view.getUint16(4, false);
      const payloadLen = view.getUint32(6, false);
      if (payloadLen > 8 * 1024 * 1024) {
        throw new Error(`媒体流单帧体积超限：${payloadLen}`);
      }
      if (this.buffer.length - offset < STREAM_HEADER_LEN + payloadLen) {
        break;
      }
      const hi = view.getUint16(10, false);
      const lo = view.getUint32(12, false);
      const timestampMs = hi * 0x1_0000_0000 + lo;
      const payload = this.buffer.slice(
        offset + STREAM_HEADER_LEN,
        offset + STREAM_HEADER_LEN + payloadLen,
      );
      packets.push({
        kind,
        flags,
        isKeyframe: (flags & 1) !== 0,
        codecId,
        timestampMs,
        payload,
      });
      offset += STREAM_HEADER_LEN + payloadLen;
    }
    if (offset > 0) {
      this.buffer = this.buffer.slice(offset);
    }
    return packets;
  }
}

/** 按 00 00 01 / 00 00 00 01 起始码切分 Annex-B NALU，返回纯 NALU 切片数组。 */
export function splitAnnexBNalus(bytes) {
  const starts = [];
  for (let i = 0; i + 2 < bytes.length; i += 1) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      const startOffset = i > 0 && bytes[i - 1] === 0 ? i - 1 : i;
      starts.push({ startOffset, dataOffset: i + 3 });
      i += 2;
    }
  }
  const nalus = [];
  for (let idx = 0; idx < starts.length; idx += 1) {
    const start = starts[idx];
    const end =
      idx + 1 < starts.length ? starts[idx + 1].startOffset : bytes.length;
    if (end > start.dataOffset) {
      nalus.push(bytes.subarray(start.dataOffset, end));
    }
  }
  return nalus;
}

export function withStartCode(nal) {
  const out = new Uint8Array(4 + nal.length);
  out[3] = 1;
  out.set(nal, 4);
  return out;
}

export function concatUint8Arrays(arrays) {
  let total = 0;
  for (const item of arrays) total += item.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const item of arrays) {
    out.set(item, offset);
    offset += item.length;
  }
  return out;
}

/** 剥除防竞争字节 `00 00 03` → `00 00`，便于准确读取 SPS 字段。 */
export function removeEmulationPrevention(nal) {
  const out = [];
  for (let i = 0; i < nal.length; i += 1) {
    if (
      i + 2 < nal.length &&
      nal[i] === 0 &&
      nal[i + 1] === 0 &&
      nal[i + 2] === 3
    ) {
      out.push(0, 0);
      i += 2;
    } else {
      out.push(nal[i]);
    }
  }
  return new Uint8Array(out);
}

function hexByte(n) {
  return (n & 0xff).toString(16).padStart(2, "0").toUpperCase();
}

function reverseBits32(value) {
  let out = 0;
  for (let i = 0; i < 32; i += 1) {
    out = ((out << 1) | ((value >>> i) & 1)) >>> 0;
  }
  return out;
}

/** 从 H.264 SPS NALU 推导 `avc1.PPCCLL`。 */
export function h264CodecFromSps(spsNal) {
  const rbsp = removeEmulationPrevention(spsNal);
  if (rbsp.length < 4) return "avc1.42E01E";
  return `avc1.${hexByte(rbsp[1])}${hexByte(rbsp[2])}${hexByte(rbsp[3])}`;
}

/** 从 H.265 SPS NALU 推导 `hev1.*` 字符串（WebCodecs Annex-B 模式用 `hev1`）。 */
export function hevcCodecFromSps(spsNal) {
  const rbsp = removeEmulationPrevention(spsNal);
  if (rbsp.length < 15) return "hev1.1.6.L93.B0";
  const profileByte = rbsp[3];
  const space = ["", "A", "B", "C"][(profileByte >> 6) & 0x03] ?? "";
  const tier = (profileByte & 0x20) !== 0 ? "H" : "L";
  const profileIdc = profileByte & 0x1f;
  const compatRaw =
    ((rbsp[4] << 24) | (rbsp[5] << 16) | (rbsp[6] << 8) | rbsp[7]) >>> 0;
  const compatHex = reverseBits32(compatRaw).toString(16).toUpperCase();
  const levelIdc = rbsp[14];
  const constraints = [];
  for (let i = 8; i < 14; i += 1) constraints.push(rbsp[i]);
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) {
    constraints.pop();
  }
  const constraintSuffix = constraints
    .map((b) => b.toString(16).toUpperCase())
    .join(".");
  return `hev1.${space}${profileIdc}.${compatHex}.${tier}${levelIdc}.${constraintSuffix}`;
}

/**
 * 维护 H.264/H.265 参数集并把摄像头 Annex-B 包标准化为可喂给 `VideoDecoder` 的访问单元。
 */
export class VideoFrameAssembler {
  constructor() {
    this.codecId = 0;
    this.vps = null;
    this.sps = null;
    this.pps = null;
    this.configuredCodec = null;
    this.seenKeyframe = false;
  }

  reset(codecId = 0) {
    this.codecId = codecId;
    this.vps = null;
    this.sps = null;
    this.pps = null;
    this.configuredCodec = null;
    this.seenKeyframe = false;
  }

  ingest(codecId, isKeyframe, payload) {
    if (this.codecId !== codecId) {
      this.reset(codecId);
    }
    const nalus = splitAnnexBNalus(payload);
    if (nalus.length === 0) return null;

    let hasVps = false;
    let hasSps = false;
    let hasPps = false;
    let hasIdr = false;
    let hasSlice = false;

    for (const nal of nalus) {
      if (codecId === CODEC.H264) {
        const type = nal[0] & 0x1f;
        if (type === 7) {
          this.sps = nal;
          hasSps = true;
        } else if (type === 8) {
          this.pps = nal;
          hasPps = true;
        } else if (type === 5) {
          hasIdr = true;
          hasSlice = true;
        } else if (type >= 1 && type <= 4) {
          hasSlice = true;
        }
      } else if (codecId === CODEC.H265) {
        const type = (nal[0] >> 1) & 0x3f;
        if (type === 32) {
          this.vps = nal;
          hasVps = true;
        } else if (type === 33) {
          this.sps = nal;
          hasSps = true;
        } else if (type === 34) {
          this.pps = nal;
          hasPps = true;
        } else if (type >= 16 && type <= 21) {
          hasIdr = true;
          hasSlice = true;
        } else if (type >= 0 && type <= 9) {
          hasSlice = true;
        }
      }
    }

    if (!hasSlice) {
      return null;
    }

    const key = isKeyframe || hasIdr;
    if (!this.seenKeyframe) {
      if (!key) return null;
      if (codecId === CODEC.H264 && (!this.sps || !this.pps)) return null;
      if (codecId === CODEC.H265 && (!this.vps || !this.sps || !this.pps)) {
        return null;
      }
      this.seenKeyframe = true;
    }

    let codecString = this.configuredCodec;
    if (!codecString) {
      codecString =
        codecId === CODEC.H264
          ? h264CodecFromSps(this.sps)
          : hevcCodecFromSps(this.sps);
    }

    let data = payload;
    if (key) {
      const prefix = [];
      if (codecId === CODEC.H265 && !hasVps && this.vps) {
        prefix.push(withStartCode(this.vps));
      }
      if (!hasSps && this.sps) prefix.push(withStartCode(this.sps));
      if (!hasPps && this.pps) prefix.push(withStartCode(this.pps));
      if (prefix.length > 0) {
        prefix.push(payload);
        data = concatUint8Arrays(prefix);
      }
    }

    return {
      codec: codecString,
      isKeyframe: key,
      data,
    };
  }
}

/** 驱动 `<canvas>` 与 WebAudio 播放服务端下发的实时流。 */
export function createLivePlayer({
  canvas,
  onStatus = () => {},
  onError = () => {},
  onStats = () => {},
}) {
  let controller = null;
  let videoDecoder = null;
  let audioDecoder = null;
  let audioCtx = null;
  let nextAudioTime = 0;
  let currentCodec = null;
  let audioMuted = true;
  let frameCount = 0;
  let fpsTimer = null;
  let lastWidth = 0;
  let lastHeight = 0;

  const assembler = new VideoFrameAssembler();

  function closeDecoders() {
    if (fpsTimer) {
      clearInterval(fpsTimer);
      fpsTimer = null;
    }
    try {
      if (videoDecoder && videoDecoder.state !== "closed") videoDecoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioDecoder && audioDecoder.state !== "closed") audioDecoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioCtx && audioCtx.state !== "closed") void audioCtx.close();
    } catch {
      // ignore
    }
    videoDecoder = null;
    audioDecoder = null;
    audioCtx = null;
    nextAudioTime = 0;
    currentCodec = null;
    assembler.reset(0);
  }

  function stop() {
    if (controller) {
      controller.abort();
      controller = null;
    }
    closeDecoders();
  }

  function ensureAudioContext() {
    if (audioMuted) return null;
    if (!audioCtx && typeof AudioContext !== "undefined") {
      audioCtx = new AudioContext();
      nextAudioTime = audioCtx.currentTime;
    }
    if (audioCtx && audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    return audioCtx;
  }

  function schedulePcm(samples, sampleRate, channels = 1) {
    const ctx = ensureAudioContext();
    if (!ctx || samples.length === 0) return;
    const frames = Math.floor(samples.length / channels);
    if (frames <= 0) return;
    const buf = ctx.createBuffer(channels, frames, sampleRate);
    if (channels === 1) {
      buf.getChannelData(0).set(samples.subarray(0, frames));
    } else {
      for (let ch = 0; ch < channels; ch += 1) {
        const channelData = buf.getChannelData(ch);
        for (let i = 0; i < frames; i += 1) {
          channelData[i] = samples[i * channels + ch];
        }
      }
    }
    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.connect(ctx.destination);
    const now = ctx.currentTime;
    if (nextAudioTime < now || nextAudioTime - now > 0.35) {
      nextAudioTime = now + 0.04;
    }
    source.start(nextAudioTime);
    nextAudioTime += buf.duration;
  }

  function handleAudioPacket(packet) {
    if (audioMuted) return;
    if (packet.codecId === CODEC.PCMA) {
      schedulePcm(decodePcmaToFloat32(packet.payload), 8000, 1);
      return;
    }
    if (packet.codecId === CODEC.OPUS && typeof AudioDecoder !== "undefined") {
      if (!audioDecoder) {
        audioDecoder = new AudioDecoder({
          output: (audioData) => {
            try {
              const ctx = ensureAudioContext();
              if (!ctx) return;
              const channels = audioData.numberOfChannels;
              const frames = audioData.numberOfFrames;
              const pcm = new Float32Array(frames * channels);
              if (channels === 1) {
                audioData.copyTo(pcm, { planeIndex: 0, format: "f32" });
                schedulePcm(pcm, audioData.sampleRate, 1);
              } else {
                const buf = ctx.createBuffer(
                  channels,
                  frames,
                  audioData.sampleRate,
                );
                for (let ch = 0; ch < channels; ch += 1) {
                  audioData.copyTo(buf.getChannelData(ch), {
                    planeIndex: ch,
                    format: "f32-planar",
                  });
                }
                const source = ctx.createBufferSource();
                source.buffer = buf;
                source.connect(ctx.destination);
                const now = ctx.currentTime;
                if (nextAudioTime < now || nextAudioTime - now > 0.35) {
                  nextAudioTime = now + 0.04;
                }
                source.start(nextAudioTime);
                nextAudioTime += buf.duration;
              }
            } finally {
              audioData.close();
            }
          },
          error: () => {
            // 音频解码异常不中断视频主画面
          },
        });
        audioDecoder.configure({
          codec: "opus",
          sampleRate: 48000,
          numberOfChannels: 1,
        });
      }
      if (audioDecoder.state === "configured") {
        audioDecoder.decode(
          new EncodedAudioChunk({
            type: "key",
            timestamp: packet.timestampMs * 1000,
            data: packet.payload,
          }),
        );
      }
    }
  }

  async function ensureVideoDecoder(codecCandidate, packetCodecId) {
    if (typeof VideoDecoder === "undefined") {
      throw new Error(
        "当前浏览器环境不支持 WebCodecs VideoDecoder，无法播放实时视频。",
      );
    }
    if (videoDecoder && currentCodec) return;
    const candidates =
      packetCodecId === CODEC.H265
        ? [
            codecCandidate,
            "hev1.1.6.L93.B0",
            "hev1.1.6.L120.B0",
            "hev1.1.6.L150.B0",
          ]
        : [codecCandidate, "avc1.42E01E", "avc1.640028"];
    let picked = null;
    for (const candidate of candidates) {
      try {
        const res = await VideoDecoder.isConfigSupported({
          codec: candidate,
          optimizeForLatency: true,
        });
        if (res.supported) {
          picked = candidate;
          break;
        }
      } catch {
        // try next candidate
      }
    }
    if (!picked) {
      throw new Error(
        packetCodecId === CODEC.H265
          ? "当前浏览器/显卡环境不支持 H.265 (HEVC) 硬件解码；可在系统启用 HEVC 解码扩展或使用 Edge/桌面壳打开。"
          : `浏览器不支持视频编码格式：${codecCandidate}`,
      );
    }
    currentCodec = picked;
    assembler.configuredCodec = picked;
    const ctx2d = canvas.getContext("2d");
    videoDecoder = new VideoDecoder({
      output: (frame) => {
        try {
          if (
            canvas.width !== frame.displayWidth ||
            canvas.height !== frame.displayHeight
          ) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
          }
          lastWidth = frame.displayWidth;
          lastHeight = frame.displayHeight;
          ctx2d?.drawImage(frame, 0, 0, canvas.width, canvas.height);
          frameCount += 1;
        } finally {
          frame.close();
        }
      },
      error: (err) => {
        onError(
          `视频解码失败：${err instanceof Error ? err.message : String(err)}`,
        );
      },
    });
    videoDecoder.configure({
      codec: picked,
      optimizeForLatency: true,
    });
  }

  async function start(url, { muted = true } = {}) {
    stop();
    audioMuted = muted;
    frameCount = 0;
    lastWidth = 0;
    lastHeight = 0;
    const active = new AbortController();
    controller = active;

    fpsTimer = setInterval(() => {
      const fps = frameCount;
      frameCount = 0;
      if (lastWidth > 0 && lastHeight > 0) {
        const codecLabel = currentCodec?.startsWith("hev1") ? "H.265" : "H.264";
        onStats(`${codecLabel} · ${lastWidth}×${lastHeight} · ${fps} fps`);
      }
    }, 1000);

    try {
      const response = await fetch(url, {
        credentials: "include",
        signal: active.signal,
      });
      if (!response.ok) {
        const errPayload = await response.json().catch(() => ({}));
        throw new Error(
          errPayload?.error?.message ??
            errPayload?.error ??
            `拉流请求失败（HTTP ${response.status}）`,
        );
      }
      if (!response.body) {
        throw new Error("服务端未返回媒体流通道。");
      }
      const reader = response.body.getReader();
      const parser = new StreamPacketReader();
      const decoder = new TextDecoder();

      while (!active.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        const packets = parser.push(value);
        for (const packet of packets) {
          if (packet.kind === STREAM_KIND.INFO) {
            try {
              const info = JSON.parse(decoder.decode(packet.payload));
              if (info?.message) onStatus(info.message);
            } catch {
              // ignore non-json info
            }
            continue;
          }
          if (packet.kind === STREAM_KIND.ERROR) {
            let errMessage = "摄像头视频连接失败。";
            try {
              const err = JSON.parse(decoder.decode(packet.payload));
              if (err?.error) errMessage = err.error;
            } catch {
              // ignore
            }
            throw new Error(errMessage);
          }
          if (packet.kind === STREAM_KIND.AUDIO) {
            handleAudioPacket(packet);
            continue;
          }
          if (packet.kind === STREAM_KIND.VIDEO) {
            const unit = assembler.ingest(
              packet.codecId,
              packet.isKeyframe,
              packet.payload,
            );
            if (!unit) continue;
            await ensureVideoDecoder(unit.codec, packet.codecId);
            if (active.signal.aborted || !videoDecoder) break;
            if (videoDecoder.state === "configured") {
              if (videoDecoder.decodeQueueSize > 8 && !unit.isKeyframe) {
                continue;
              }
              videoDecoder.decode(
                new EncodedVideoChunk({
                  type: unit.isKeyframe ? "key" : "delta",
                  timestamp: packet.timestampMs * 1000,
                  data: unit.data,
                }),
              );
            }
          }
        }
      }
    } catch (error) {
      if (!active.signal.aborted) {
        onError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (controller === active) {
        controller = null;
        closeDecoders();
      }
    }
  }

  function setMuted(muted) {
    audioMuted = muted;
    if (muted && audioCtx && audioCtx.state === "running") {
      void audioCtx.suspend();
    } else if (!muted) {
      ensureAudioContext();
    }
  }

  return { start, stop, setMuted };
}
