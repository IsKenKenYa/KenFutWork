/**
 * 小米 MISS 协议媒体与指令加解密原语（零外部依赖，仅用 node:crypto）。
 *
 * 协议对应 NaCl 的 `crypto_box_beforenm` + ChaCha20：
 *   shared     = X25519(clientPrivate, cameraPublic)
 *   sessionKey = HSalsa20(shared, 16 字节全零)
 *   密文格式   = [8 字节 nonce 尾] + ChaCha20(key=sessionKey, nonce=[0,0,0,0, ...8字节尾], counter=0)
 *
 * 注意：必须走 HSalsa20 这一步，直接拿 X25519 共享密钥去解媒体包会悄无声息解出一堆乱码。
 */

import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";

const PKCS8_X25519_PREFIX = Buffer.from(
  "302e020100300506032b656e04220420",
  "hex",
);
const SPKI_X25519_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
const ZERO_INPUT_16 = Buffer.alloc(16);

function rotl32(value, shift) {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

/** 生成一对临时 X25519 密钥（32 字节原始标量与 32 字节公钥 hex）。 */
export function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  const rawPublic = Buffer.from(spki.subarray(spki.length - 32));
  const rawPrivate = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
  return {
    publicKey: rawPublic,
    privateKey: rawPrivate,
    publicHex: rawPublic.toString("hex"),
  };
}

/** 计算 X25519 原始共享密钥。 */
export function deriveSharedSecret(privateKey32, peerPublicHex) {
  if (!Buffer.isBuffer(privateKey32) || privateKey32.length !== 32) {
    throw new Error("客户端 X25519 私钥长度必须是 32 字节。");
  }
  const cleanHex = String(peerPublicHex ?? "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    throw new Error("摄像头 X25519 公钥必须是 64 位十六进制字符串。");
  }
  const privObj = createPrivateKey({
    key: Buffer.concat([PKCS8_X25519_PREFIX, privateKey32]),
    format: "der",
    type: "pkcs8",
  });
  const pubObj = createPublicKey({
    key: Buffer.concat([SPKI_X25519_PREFIX, Buffer.from(cleanHex, "hex")]),
    format: "der",
    type: "spki",
  });
  return diffieHellman({ privateKey: privObj, publicKey: pubObj });
}

/** HSalsa20 核心变换：20 轮双轮 Salsa20，不做前馈加法，输出 32 字节密钥。 */
export function hsalsa20Core(key32, input16 = ZERO_INPUT_16) {
  if (!Buffer.isBuffer(key32) || key32.length !== 32) {
    throw new Error("HSalsa20 输入密钥长度必须是 32 字节。");
  }
  if (!Buffer.isBuffer(input16) || input16.length !== 16) {
    throw new Error("HSalsa20 输入块长度必须是 16 字节。");
  }
  const x = new Uint32Array(16);
  x[0] = SIGMA[0];
  x[5] = SIGMA[1];
  x[10] = SIGMA[2];
  x[15] = SIGMA[3];
  x[1] = key32.readUInt32LE(0);
  x[2] = key32.readUInt32LE(4);
  x[3] = key32.readUInt32LE(8);
  x[4] = key32.readUInt32LE(12);
  x[11] = key32.readUInt32LE(16);
  x[12] = key32.readUInt32LE(20);
  x[13] = key32.readUInt32LE(24);
  x[14] = key32.readUInt32LE(28);
  x[6] = input16.readUInt32LE(0);
  x[7] = input16.readUInt32LE(4);
  x[8] = input16.readUInt32LE(8);
  x[9] = input16.readUInt32LE(12);

  for (let round = 0; round < 10; round += 1) {
    x[4] ^= rotl32((x[0] + x[12]) >>> 0, 7);
    x[8] ^= rotl32((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) >>> 0, 13);
    x[0] ^= rotl32((x[12] + x[8]) >>> 0, 18);

    x[9] ^= rotl32((x[5] + x[1]) >>> 0, 7);
    x[13] ^= rotl32((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) >>> 0, 13);
    x[5] ^= rotl32((x[1] + x[13]) >>> 0, 18);

    x[14] ^= rotl32((x[10] + x[6]) >>> 0, 7);
    x[2] ^= rotl32((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) >>> 0, 13);
    x[10] ^= rotl32((x[6] + x[2]) >>> 0, 18);

    x[3] ^= rotl32((x[15] + x[11]) >>> 0, 7);
    x[7] ^= rotl32((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) >>> 0, 13);
    x[15] ^= rotl32((x[11] + x[7]) >>> 0, 18);

    x[1] ^= rotl32((x[0] + x[3]) >>> 0, 7);
    x[2] ^= rotl32((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) >>> 0, 13);
    x[0] ^= rotl32((x[3] + x[2]) >>> 0, 18);

    x[6] ^= rotl32((x[5] + x[4]) >>> 0, 7);
    x[7] ^= rotl32((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) >>> 0, 13);
    x[5] ^= rotl32((x[4] + x[7]) >>> 0, 18);

    x[11] ^= rotl32((x[10] + x[9]) >>> 0, 7);
    x[8] ^= rotl32((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) >>> 0, 13);
    x[10] ^= rotl32((x[9] + x[8]) >>> 0, 18);

    x[12] ^= rotl32((x[15] + x[14]) >>> 0, 7);
    x[13] ^= rotl32((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) >>> 0, 13);
    x[15] ^= rotl32((x[14] + x[13]) >>> 0, 18);
  }

  const out = Buffer.alloc(32);
  const picks = [x[0], x[5], x[10], x[15], x[6], x[7], x[8], x[9]];
  for (let i = 0; i < picks.length; i += 1) {
    out.writeUInt32LE(picks[i], i * 4);
  }
  return out;
}

/** 推导 MISS 会话密钥（NaCl crypto_box_beforenm）。 */
export function computeSessionKey(privateKey32, peerPublicHex) {
  const shared = deriveSharedSecret(privateKey32, peerPublicHex);
  return hsalsa20Core(shared, ZERO_INPUT_16);
}

/** OpenSSL chacha20 接收 16 字节 IV：[4 字节小端 counter=0][4 字节零][8 字节 nonce 尾]。 */
function buildChachaIv(tail8) {
  const iv = Buffer.alloc(16);
  tail8.copy(iv, 8, 0, 8);
  return iv;
}

/** 加密 MISS 指令或媒体载荷：前 8 字节为 nonce 尾，后续为 ChaCha20 密文。 */
export function encryptMissPayload(key32, plaintext, tail8 = randomBytes(8)) {
  if (!Buffer.isBuffer(tail8) || tail8.length !== 8) {
    throw new Error("ChaCha20 nonce 尾必须是 8 字节。");
  }
  const cipher = createCipheriv("chacha20", key32, buildChachaIv(tail8));
  return Buffer.concat([tail8, cipher.update(plaintext), cipher.final()]);
}

/** 解密 MISS 媒体或指令载荷。 */
export function decryptMissPayload(key32, payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 8) {
    throw new Error("MISS 加密载荷长度不足 8 字节。");
  }
  const tail8 = payload.subarray(0, 8);
  const ciphertext = payload.subarray(8);
  const decipher = createDecipheriv("chacha20", key32, buildChachaIv(tail8));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
