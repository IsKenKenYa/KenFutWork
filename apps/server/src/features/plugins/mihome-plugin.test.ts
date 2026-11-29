import dgram from "node:dgram";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import { buildBundleManifest } from "./bundle-manifest.js";
import { validateBundleFiles } from "./compat-validator.js";
import {
  type BundledBundle,
  createPluginRegistryService,
} from "./plugin-registry-service.js";
import { createPersistentPluginStorage } from "./plugin-storage.test-fixture.js";

/**
 * 米家插件测试。分两层：
 *
 * 1. **纯函数**：nonce / signedNonce / RC4 / 签名字符串 / 规格→控件模型。
 *    这些用「资产向量（golden vector）+ 性质」锁行为，防的是**日后改坏**（协议细节本身
 *    无法在本机对着真米家云验证——没有账号，且接口是社区逆向的私有接口）。
 * 2. **全链路**：真的走门禁安装到临时目录，再用**假米家云**（服务端侧复算签名、RC4 解密
 *    请求、加密响应）跑通 登录 → 设备列表 → 控制，以及未连接 / 未登录 / 跨实例隔离等错误面。
 *
 * 假云与客户端共用同一份 crypto 原语，因此它验证的是**收发一致性**（签名口径、参数顺序、
 * 加解密方向），不构成对真实服务的验证——这一点在插件 README 与台账里都写明了。
 */

const REPO_ROOT = path.resolve(process.cwd(), "..", "..");
const MIHOME_DIR = path.join(REPO_ROOT, "plugins", "mihome");
const INSTANCE_ID = "b0ad3f92-036b-43d2-a3f4-9142c7ad48e1";
const INSTANCE_A = "68759604-4d15-45d7-80ba-e2909c06b2f6";
const INSTANCE_B = "288b9396-4bcf-4e57-8d74-ce05fa09c88d";

interface MicloudModule {
  MIHOME_SID: string;
  MIHOME_AUTH_VERSION: string;
  generateDeviceId: (random?: () => number, length?: number) => string;
  generatePassO: () => string;
  sessionCookies: (session: Record<string, unknown>) => Record<string, string>;
  apiCookieJar: (session: Record<string, unknown>) => Record<string, string>;
  generateNonce: (now?: number) => string;
  computeSignedNonce: (ssecurity: string, nonce: string) => string;
  rc4: (key: Uint8Array, data: Uint8Array) => Uint8Array;
  rc4EncryptBase64: (keyBase64: string, plaintext: string) => string;
  buildSignature: (input: {
    method: string;
    uri: string;
    params?: Record<string, string>;
    signedNonce: string;
  }) => string;
  parseAccountPayload: (text: string) => Record<string, unknown>;
  /** 区域主机归一：STS 主机要去掉 `sts.` 前缀（不然 /app/ 稳定 404）。 */
  normalizeApiHost: (host: string) => string;
}

interface QrRefreshModule {
  MAX_AUTO_REFRESHES: number;
  decideQrAction: (input: {
    now: number;
    deadline: number;
    status: "pending" | "expired" | "ok";
    autoRefreshes: number;
  }) => "scanned" | "poll" | "refresh" | "give-up";
}

interface DeviceModelModule {
  propertySlug: (type: string) => string;
  controlKindOf: (property: {
    writable: boolean;
    format?: string;
    valueRange?: unknown;
    valueList?: unknown;
  }) => string;
  selectProperties: (
    spec: unknown,
    options?: { limit?: number },
  ) => Array<Record<string, unknown>>;
  mergeValues: (
    properties: Array<Record<string, unknown>>,
    values: Array<{ siid: number; piid: number; value: unknown }>,
  ) => Array<Record<string, unknown>>;
  describeDevice: (raw: Record<string, unknown>) => Record<string, unknown>;
  describeCameraCapability: (
    spec: unknown,
    model?: string,
  ) => { isCamera: boolean; hasPtz: boolean };
  createSpecResolver: (options?: {
    fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
    failureTtlMs?: number;
  }) => {
    loadSpec: (
      model: string,
      options?: { force?: boolean },
    ) => Promise<{ services?: unknown[] }>;
  };
}

interface MissCryptoModule {
  generateKeyPair: () => {
    publicKey: Buffer;
    privateKey: Buffer;
    publicHex: string;
  };
  deriveSharedSecret: (privateKey32: Buffer, peerPublicHex: string) => Buffer;
  hsalsa20Core: (key32: Buffer, input16?: Buffer) => Buffer;
  computeSessionKey: (privateKey32: Buffer, peerPublicHex: string) => Buffer;
  encryptMissPayload: (
    key32: Buffer,
    plaintext: Buffer,
    tail8?: Buffer,
  ) => Buffer;
  decryptMissPayload: (key32: Buffer, payload: Buffer) => Buffer;
}

interface PpppModule {
  SERVER_PORT: number;
  RELAY_PORT: number;
  MSG: {
    MISS_SETUP: number;
    LIST_REQ1: number;
    RLY_HELLO: number;
    RLY_HELLO_ACK: number;
    RLY_PORT: number;
    RLY_PORT_ACK: number;
    RLY_REQ: number;
    RLY_REQ_ACK: number;
    RLY_TO: number;
    RLY_PKT: number;
    RLY_RDY: number;
    DRW: number;
    DRW_ACK: number;
    ALIVE: number;
    ALIVE_ACK: number;
    CLOSE: number;
  };
  decodeInitString: (encoded: string) => string[];
  encodeUid: (p2pId: string) => Buffer;
  encodeAddrBlock: (ip: string, port: number) => Buffer;
  decodeAddrBlock: (
    buf: Buffer,
    offset?: number,
  ) => { ip: string; port: number };
  compactAddrBlock: (ip: string, port: number) => Buffer;
  encodeFrame: (kind: number, payload?: Buffer) => Buffer;
  parseFrame: (buf: Buffer) => { kind: number; payload: Buffer } | null;
  isMissSetupRequest: (payload: Buffer) => boolean;
  createMissSetupReply: (
    request: Buffer,
    localIp: string,
    localPort: number,
  ) => Buffer;
  DataChannel: new (
    id: number,
  ) => {
    push: (seq: number, data: Buffer) => boolean;
    poll: () => Buffer | null;
  };
  LiveMediaQueue: new () => {
    push: (item: Buffer) => void;
    pop: (timeoutMs: number, signal?: AbortSignal) => Promise<Buffer | null>;
    close: () => void;
  };
  PpppConnection: new (opts: {
    socket: dgram.Socket;
    relayIp: string;
    relayPort: number;
    localIp: string;
    localPort: number;
    onError?: (err: Error) => void;
  }) => {
    sendCommand: (command: number, body?: Buffer) => void;
    nextCommand: (
      timeoutMs: number,
      signal?: AbortSignal,
    ) => Promise<Buffer | null>;
    nextMedia: (
      timeoutMs: number,
      signal?: AbortSignal,
    ) => Promise<Buffer | null>;
    close: () => void;
  };
  connectCs2Relay: (opts: {
    p2pId: string;
    servers: string[];
    timeoutMs?: number;
    signal?: AbortSignal;
    createSocket?: () => dgram.Socket;
    discoverLocalIp?: (serverIp: string) => Promise<string>;
    onProgress?: (message: string) => void;
  }) => Promise<InstanceType<PpppModule["PpppConnection"]>>;
}

interface MissClientModule {
  CMD: {
    AUTH_REQ: number;
    AUTH_RES: number;
    VIDEO_START: number;
    VIDEO_STOP: number;
    AUDIO_START: number;
    AUDIO_STOP: number;
    MOTOR: number;
    ENCODED: number;
  };
  CODEC: {
    H264: number;
    H265: number;
    PCMA: number;
    OPUS: number;
  };
  MOTOR_DIRECTION: {
    left: number;
    right: number;
    up: number;
    down: number;
  };
  videoStartPayload: (opts: {
    quality?: number;
    audio?: boolean;
    channel?: number;
  }) => string;
  parseMediaPacket: (
    message: Buffer,
    sessionKey: Buffer,
  ) => {
    codecId: number;
    sequence: number;
    flags: number;
    isKeyframe: boolean;
    isVideo: boolean;
    timestampMs: number;
    payload: Buffer;
  };
  createMissClient: (opts: {
    conn: InstanceType<PpppModule["PpppConnection"]>;
    sessionKey: Buffer;
  }) => {
    authenticate: (opts: {
      clientPublicHex: string;
      signHex: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    }) => Promise<string>;
    startVideo: (opts?: {
      quality?: number;
      audio?: boolean;
      channel?: number;
    }) => void;
    setAudio: (enabled: boolean) => void;
    stopVideo: () => void;
    motor: (directionOrOp: string | number) => void;
    nextMedia: (
      timeoutMs?: number,
      signal?: AbortSignal,
    ) => Promise<ReturnType<MissClientModule["parseMediaPacket"]> | null>;
    close: () => void;
  };
}

interface CameraStreamModule {
  STREAM_KIND: { VIDEO: number; AUDIO: number; INFO: number; ERROR: number };
  encodeStreamPacket: (opts: {
    kind: number;
    codecId?: number;
    flags?: number;
    timestampMs?: number;
    payload?: Buffer;
  }) => Buffer;
  extractProvisioning: (
    raw: unknown,
    keyPair: ReturnType<MissCryptoModule["generateKeyPair"]>,
  ) => {
    vendorId: number;
    p2pId: string;
    servers: string[];
    devicePublic: string;
    sign: string;
    clientPublicHex: string;
    sessionKey: Buffer;
  };
  CameraStreamError: new (
    message: string,
    status?: number,
    code?: string,
  ) => Error & { status: number; code: string };
  createCameraManager: (opts: {
    client: {
      getMissVendor: (
        session: Record<string, unknown>,
        opts: { did: string; appPubkey: string },
      ) => Promise<unknown>;
    };
    connectRelay?: PpppModule["connectCs2Relay"];
    createMiss?: MissClientModule["createMissClient"];
    generateKeys?: MissCryptoModule["generateKeyPair"];
    firstFrameTimeoutMs?: number;
    idleMediaTimeoutMs?: number;
  }) => {
    openStream: (opts: {
      instanceId: string;
      session: Record<string, unknown>;
      did: string;
      quality?: number;
      audio?: boolean;
      channel?: number;
      signal?: AbortSignal;
    }) => Promise<{ stream: Readable; dispose: () => void }>;
    controlActive: (opts: {
      instanceId: string;
      did: string;
      quality?: number;
      audio?: boolean;
    }) => { ok: boolean; quality: number; audio: boolean };
    movePtz: (opts: { instanceId: string; did: string; direction: string }) => {
      ok: boolean;
      direction: string;
    };
    disposeInstance: (instanceId: string) => void;
    disposeAll: () => void;
    activeCount: () => number;
  };
}

interface WebPlayerModule {
  STREAM_KIND: { VIDEO: number; AUDIO: number; INFO: number; ERROR: number };
  CODEC: { H264: number; H265: number; PCMA: number; OPUS: number };
  decodePcmaToFloat32: (bytes: Uint8Array) => Float32Array;
  StreamPacketReader: new () => {
    push: (chunk: Uint8Array) => Array<{
      kind: number;
      flags: number;
      isKeyframe: boolean;
      codecId: number;
      timestampMs: number;
      payload: Uint8Array;
    }>;
  };
  splitAnnexBNalus: (bytes: Uint8Array) => Uint8Array[];
  removeEmulationPrevention: (nal: Uint8Array) => Uint8Array;
  h264CodecFromSps: (spsNal: Uint8Array) => string;
  hevcCodecFromSps: (spsNal: Uint8Array) => string;
  h264DimensionsFromSps: (
    spsNal: Uint8Array,
  ) => { width: number; height: number } | null;
  hevcDimensionsFromSps: (
    spsNal: Uint8Array,
  ) => { width: number; height: number } | null;
  VideoFrameAssembler: new () => {
    seenKeyframe: boolean;
    vps: Uint8Array | null;
    sps: Uint8Array | null;
    pps: Uint8Array | null;
    configuredCodec: string | null;
    videoWidth: number;
    videoHeight: number;
    ingest: (
      codecId: number,
      isKeyframe: boolean,
      payload: Uint8Array,
    ) => {
      codec: string;
      width: number;
      height: number;
      isKeyframe: boolean;
      data: Uint8Array;
    } | null;
  };
}

async function loadPluginModule<ModuleShape>(
  relative: string,
): Promise<ModuleShape> {
  const url = pathToFileURL(path.join(MIHOME_DIR, relative)).href;
  return (await import(/* @vite-ignore */ url)) as ModuleShape;
}

function b64decode(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

// === 假米家云 ===

const FAKE_SSECURITY = Buffer.from(
  "fake-ssecurity-payload-32-bytes!!",
).toString("base64");

interface FakeCloudOptions {
  micloud: MicloudModule;
  /** 第一次轮询故意「未扫码」，用来覆盖 pending 分支。 */
  pollPendingFirst?: boolean;
  /** 家庭列表（空数组 = 模拟「没有家庭模型的老账号」，走经典接口兜底）。 */
  homes?: Array<Record<string, unknown>>;
  /** 空账号：新接口与经典接口都返回 0 台（覆盖「空列表确诊」分支）。 */
  emptyAccount?: boolean;
  /** 长轮询直接抛错（真机口径：120s 没人扫时 AbortSignal 到期）。 */
  pollThrows?: boolean;
  /** 额外设备（如摄像头）与自定义规格 / miss_get_vendor 响应。 */
  extraDevices?: Array<Record<string, unknown>>;
  extraSpecs?: Record<string, { type: string; spec: Record<string, unknown> }>;
  missVendorHandler?: (params: {
    did: string;
    app_pubkey: string;
    support_vendors: string;
  }) => Record<string, unknown>;
}

function fakeXiaomiCloud(options: FakeCloudOptions) {
  const { micloud } = options;
  const pollPendingFirst = options.pollPendingFirst ?? true;
  /** 家庭维度接口返回的设备（真实云端现用的口径）。 */
  const homeDevices = [
    {
      did: "d1",
      name: "客厅灯",
      model: "test.light",
      isOnline: true,
      room_name: "客厅",
    },
    { did: "d2", name: "卧室插座", model: "test.light", isOnline: false },
    { did: "d3", name: "未知型号设备", model: "ghost.model", isOnline: true },
    ...(options.extraDevices ?? []),
  ];
  const state = {
    polls: 0,
    signedRequests: 0,
    badSignature: 0,
    serviceSid: null as string | null,
    serviceCookie: "",
    serviceUserAgent: "",
    callbackCookie: "",
    callbackUserAgent: "",
    loginSid: null as string | null,
    loginUserAgent: "",
    loginHasLogo: null as string | null,
    loginQrSize: null as string | null,
    pollUserAgent: "",
    /** API CookieJar 缺关键项的请求数——应恒为 0。 */
    missingSessionCookie: 0,
    /** 最近一次 /app/ 请求实际使用的 cookie（锁兑换后的 jar）。 */
    lastApiCookie: "",
    /** 设备 API 请求实际打到的主机（锁「sid=mijia 会话只打 mijia 主机」这条口径）。 */
    apiHosts: [] as string[],
    /** 最近一次 /home/home_device_list 的参数（锁家庭维度口径）。 */
    lastHomeListParams: null as Record<string, string> | null,
    homes: options.homes ?? [{ id: 123, uid: 456, name: "我的家" }],
    emptyAccount: options.emptyAccount ?? false,
    setCalls: [] as Array<Record<string, unknown>>,
    missVendorCalls: [] as Array<Record<string, unknown>>,
    /** 设备属性真值：`did:siid.piid` → value */
    values: new Map<string, unknown>([
      ["d1:2.1", true],
      ["d1:2.2", 60],
      ["d1:3.1", 23.5],
      ["d2:2.1", false],
    ]),
  };

  function json(body: string, status = 200): Response {
    return new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  function accountJson(payload: unknown): Response {
    return json(`&&&START&&&${JSON.stringify(payload)}`);
  }

  /** 响应体与请求体用同一套 RC4 口径加密（服务端侧方向相反）。 */
  function encryptPayload(signedNonce: string, payload: unknown): string {
    return micloud.rc4EncryptBase64(signedNonce, JSON.stringify(payload));
  }

  function handleAppRequest(url: URL, init: RequestInit): Response {
    const params = new URLSearchParams(String(init.body ?? ""));
    // API CookieJar 必须匹配参考实现的完整键集，且用的是**扫码登录 callback 的那枚
    // serviceToken**（mijia）——兑换来的其他 sid 令牌云端不认（真机 code=2 auth error）。
    const headers = (init.headers ?? {}) as Record<string, string>;
    const cookie = headers.cookie ?? "";
    state.lastApiCookie = cookie;
    if (
      !cookie.includes("PassportDeviceId=") ||
      !cookie.includes("yetAnotherServiceToken=TOKEN-1") ||
      !cookie.includes("serviceToken=TOKEN-1") ||
      !cookie.includes("cUserId=C-1") ||
      !cookie.includes("channel=MI_APP_STORE") ||
      !cookie.includes("countryCode=CN") ||
      !cookie.includes("locale=zh_CN")
    ) {
      state.missingSessionCookie += 1;
    }
    const nonce = params.get("_nonce") ?? "";
    const signedNonce = micloud.computeSignedNonce(FAKE_SSECURITY, nonce);
    const cipher: Record<string, string> = {};
    const plain: Record<string, string> = {};
    for (const [key, value] of params) {
      if (key === "signature" || key === "ssecurity" || key === "_nonce")
        continue;
      cipher[key] = value;
      plain[key] = Buffer.from(
        micloud.rc4(b64decode(signedNonce), b64decode(value)),
      ).toString("utf8");
    }
    const uri = url.pathname.replace(/^\/app/, "");

    // 复算两个签名：rc4_hash__ 签的是明文业务参数，signature 签的是密文参数
    const hashInput: Record<string, string> = { ...plain };
    delete hashInput.rc4_hash__;
    const expectedHash = micloud.buildSignature({
      method: "POST",
      uri,
      params: hashInput,
      signedNonce,
    });
    const expectedSignature = micloud.buildSignature({
      method: "POST",
      uri,
      params: cipher,
      signedNonce,
    });
    state.signedRequests += 1;
    if (
      expectedHash !== plain.rc4_hash__ ||
      expectedSignature !== params.get("signature") ||
      params.get("ssecurity") !== FAKE_SSECURITY
    ) {
      state.badSignature += 1;
      // 真实云端在签名不符时回的是**明文** JSON（不是加密体）——解码顺序必须容得下这种响应
      return json(JSON.stringify({ code: 401, message: "签名不符" }));
    }

    if (uri === "/v2/homeroom/gethome_merged") {
      return json(
        encryptPayload(signedNonce, {
          code: 0,
          result: { homelist: state.homes },
        }),
      );
    }

    if (uri === "/home/home_device_list") {
      // 参考实现把整包业务参数放在**单个 `data` 字段**（JSON 字符串）里加密上传
      state.lastHomeListParams = JSON.parse(plain.data ?? "{}") as Record<
        string,
        string
      >;
      return json(
        encryptPayload(signedNonce, {
          code: 0,
          result: {
            device_info: state.emptyAccount
              ? []
              : state.homes.length > 0
                ? homeDevices
                : [],
            has_more: false,
            max_did: "",
          },
        }),
      );
    }

    // 经典接口：只有「没有家庭模型的老账号」才会走到（新流程拿不到设备时的兜底）
    if (uri === "/home/device_list") {
      return json(
        encryptPayload(signedNonce, {
          code: 0,
          result: {
            list: state.emptyAccount
              ? []
              : [
                  {
                    did: "c1",
                    name: "老账号设备",
                    model: "test.light",
                    isOnline: true,
                  },
                ],
          },
        }),
      );
    }

    if (uri === "/miotspec/prop/get") {
      const payload = JSON.parse(plain.data ?? "{}") as {
        params?: Array<{ did: string; siid: number; piid: number }>;
      };
      const wanted = payload.params ?? [];
      const result = wanted.map((item) => ({
        ...item,
        code: 0,
        value:
          state.values.get(`${item.did}:${item.siid}.${item.piid}`) ?? null,
      }));
      return json(encryptPayload(signedNonce, { code: 0, result }));
    }

    if (uri === "/v2/device/miss_get_vendor") {
      const payload = JSON.parse(plain.data ?? "{}") as {
        did: string;
        app_pubkey: string;
        support_vendors: string;
      };
      state.missVendorCalls.push(payload);
      const result = options.missVendorHandler
        ? options.missVendorHandler(payload)
        : { vendor: 1 };
      return json(encryptPayload(signedNonce, { code: 0, result }));
    }

    if (uri === "/miotspec/prop/set") {
      const payload = JSON.parse(plain.data ?? "{}") as {
        params?: Array<{
          did: string;
          siid: number;
          piid: number;
          value: unknown;
        }>;
      };
      const wanted = payload.params ?? [];
      for (const item of wanted) {
        state.setCalls.push(item);
        state.values.set(`${item.did}:${item.siid}.${item.piid}`, item.value);
      }
      return json(
        encryptPayload(signedNonce, {
          code: 0,
          result: wanted.map((item) => ({ ...item, code: 0 })),
        }),
      );
    }

    return json(encryptPayload(signedNonce, { code: -1, message: "未知端点" }));
  }

  const fetchImpl = async (
    input: string | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const url =
      typeof input === "string" ? new URL(input, "https://fake.local") : input;
    if (url.pathname === "/pass/serviceLogin") {
      const headers = (init.headers ?? {}) as Record<string, string>;
      state.serviceSid = url.searchParams.get("sid");
      state.serviceCookie = headers.cookie ?? "";
      state.serviceUserAgent = headers["user-agent"] ?? "";
      // 出码（sid=mijia）：未扫码 → 引导二维码（拿 location 里的 query 拼 loginUrl）
      return accountJson({
        code: 70016,
        location:
          "https://account.example/sts?sid=mijia&callback=https%3A%2F%2Fsts.api.io.mi.com%2Fsts&_locale=zh_CN",
      });
    }
    if (url.pathname === "/longPolling/loginUrl") {
      const loginHeaders = (init.headers ?? {}) as Record<string, string>;
      state.loginSid = url.searchParams.get("sid");
      state.loginUserAgent = loginHeaders["user-agent"] ?? "";
      state.loginHasLogo = url.searchParams.get("_hasLogo");
      state.loginQrSize = url.searchParams.get("_qrsize");
      return accountJson({
        code: 0,
        qr: "https://account.example/qr.png",
        loginUrl: "https://account.example/login/abc",
        lp: "https://account.example/lp/abc",
      });
    }
    if (url.pathname.startsWith("/lp/")) {
      const pollHeaders = (init.headers ?? {}) as Record<string, string>;
      state.pollUserAgent = pollHeaders["user-agent"] ?? "";
      state.polls += 1;
      if (options.pollThrows) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      if (pollPendingFirst && state.polls < 2) {
        return accountJson({ code: 0 });
      }
      return accountJson({
        code: 0,
        psecurity: "psecurity-1",
        nonce: "nonce-1",
        ssecurity: FAKE_SSECURITY,
        passToken: "P-1",
        userId: "u-1",
        cUserId: "C-1",
        location: "https://account.example/sts?sign=xyz",
      });
    }
    if (url.hostname === "account.example" && url.pathname === "/sts") {
      // 二维码 callback（mijia 登录换 serviceToken）：参考实现不手工带旧 Cookie
      const requestHeaders = (init.headers ?? {}) as Record<string, string>;
      state.callbackCookie = requestHeaders.cookie ?? "";
      state.callbackUserAgent = requestHeaders["user-agent"] ?? "";
      const headers = new Headers();
      headers.append("set-cookie", "serviceToken=TOKEN-1; Path=/");
      headers.append("set-cookie", "auxiliaryToken=AUX-1; Path=/");
      return new Response("ok", { status: 200, headers });
    }
    if (url.hostname === "miot-spec.org") {
      if (url.pathname === "/miot-spec-v2/instances") {
        const extraInstances = Object.entries(options.extraSpecs ?? {}).map(
          ([model, entry]) => ({ model, type: entry.type }),
        );
        return new Response(
          JSON.stringify({
            instances: [
              {
                model: "test.light",
                type: "urn:miot-spec-v2:device:light:0000A001:test-light:1",
              },
              ...extraInstances,
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const requestedType = url.searchParams.get("type");
      const matchedExtra = Object.values(options.extraSpecs ?? {}).find(
        (entry) => entry.type === requestedType,
      );
      if (matchedExtra) {
        return new Response(JSON.stringify(matchedExtra.spec), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          services: [
            {
              iid: 2,
              properties: [
                {
                  iid: 1,
                  type: "urn:miot-spec-v2:property:on:00000006:test-light:1",
                  description: "开关",
                  format: "bool",
                  access: ["read", "write"],
                },
                {
                  iid: 2,
                  type: "urn:miot-spec-v2:property:brightness:0000000E:test-light:1",
                  description: "亮度",
                  format: "uint8",
                  access: ["read", "write"],
                  "value-range": [1, 100, 1],
                },
              ],
            },
            {
              iid: 3,
              properties: [
                {
                  iid: 1,
                  type: "urn:miot-spec-v2:property:temperature:00000020:test-light:1",
                  description: "温度",
                  format: "float",
                  access: ["read"],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.pathname.startsWith("/app/")) {
      state.apiHosts.push(url.origin);
      return handleAppRequest(url, init);
    }
    return new Response("not found", { status: 404 });
  };

  return { fetchImpl, state };
}

function makeEnv(): ServerEnv {
  return {
    agentBackendMode: "state",
    agentModel: "test-model",
    port: 0,
    version: "test",
    webOrigin: "http://localhost:3000",
  } as ServerEnv;
}

// === 1. 纯函数 ===

describe("米家插件：云客户端原语", () => {
  it("nonce = 8 随机字节 + 分钟数（变长大端），每次不同且可解回分钟", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const now = 1_700_000_000_000; // 固定时刻
    const nonce = micloud.generateNonce(now);
    const bytes = b64decode(nonce);

    expect(bytes.length).toBeGreaterThanOrEqual(12 - 4 + 4);
    // 尾段是分钟数：用大端拼回来应与 Date.now()/60000 一致（忽略随机段）
    const minutes = Math.floor(now / 60000);
    const expectedTail: number[] = [];
    for (let shift = 24; shift >= 0; shift -= 8) {
      const byte = (minutes >>> shift) & 0xff;
      if (expectedTail.length > 0 || byte !== 0) expectedTail.push(byte);
    }
    expect([...bytes.slice(8)]).toEqual(expectedTail);
    expect(micloud.generateNonce(now)).not.toBe(nonce);
  });

  it("signedNonce = base64(sha256(b64decode(ssecurity) ‖ b64decode(nonce)))", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { createHash } = await import("node:crypto");
    const ssecurity = Buffer.from("ssecurity-bytes-for-test").toString(
      "base64",
    );
    const nonce = Buffer.from("nonce-bytes-for-test").toString("base64");
    const expected = Buffer.from(
      createHash("sha256")
        .update(
          Buffer.concat([
            Buffer.from(ssecurity, "base64"),
            Buffer.from(nonce, "base64"),
          ]),
        )
        .digest(),
    ).toString("base64");

    expect(micloud.computeSignedNonce(ssecurity, nonce)).toBe(expected);
  });

  it("RC4：加解密对称，且丢弃前 1024 字节（与不丢弃的实现不同）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const key = new Uint8Array(Buffer.from("rc4-key-32-bytes-padding-xxxxxxx"));
    const payload = new Uint8Array(Buffer.from("客厅灯 on=true", "utf8"));

    const cipher = micloud.rc4(key, payload);
    expect(Buffer.from(micloud.rc4(key, cipher)).toString("utf8")).toBe(
      "客厅灯 on=true",
    );
    expect(Buffer.from(cipher).toString("base64")).not.toBe("");

    // 标准 RC4（不丢字节）的输出与会丢字节的不同——若哪天有人「顺手简化」掉丢弃逻辑，这条会红
    const standard = standardRc4(key, payload);
    expect(Buffer.from(cipher).equals(standard)).toBe(false);
  });

  it("签名字符串：METHOD&uri&k=v…&signedNonce，按插入顺序不排序，空参数只留三段", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { createHash } = await import("node:crypto");
    const sha1 = (text: string) =>
      Buffer.from(createHash("sha1").update(text, "utf8").digest()).toString(
        "base64",
      );

    expect(
      micloud.buildSignature({
        method: "post",
        uri: "/home/device_list",
        params: { getVirtualModel: "true", getHuamiDevices: "1" },
        signedNonce: "SN",
      }),
    ).toBe(
      sha1("POST&/home/device_list&getVirtualModel=true&getHuamiDevices=1&SN"),
    );

    expect(
      micloud.buildSignature({
        method: "POST",
        uri: "/miotspec/prop/get",
        signedNonce: "SN",
      }),
    ).toBe(sha1("POST&/miotspec/prop/get&SN"));

    // 顺序敏感：换序结果必须不同（服务端按收到的顺序复算）
    expect(
      micloud.buildSignature({
        method: "POST",
        uri: "/x",
        params: { b: "2", a: "1" },
        signedNonce: "SN",
      }),
    ).not.toBe(
      micloud.buildSignature({
        method: "POST",
        uri: "/x",
        params: { a: "1", b: "2" },
        signedNonce: "SN",
      }),
    );
  });

  it("账号接口响应剥掉 &&&START&&& 前缀", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    expect(
      micloud.parseAccountPayload('&&&START&&&{"code":0,"result":"ok"}'),
    ).toEqual({ code: 0, result: "ok" });
    expect(() => micloud.parseAccountPayload("&&&START&&&")).toThrow(/非 JSON/);
  });

  it("区域主机归一：STS 主机去掉 sts. 前缀，其它区与坏地址各有去处", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    // 真机踩到：登录响应给的 location 是 https://sts.api.io.mi.com/sts?...，
    // 直接拿它当 API 主机 → /app/* 稳定 404
    expect(
      micloud.normalizeApiHost("https://sts.api.io.mi.com/sts?sign=x"),
    ).toBe("https://api.io.mi.com");
    // 其它区域本来就带区域前缀（没有 sts.）→ 原样
    expect(
      micloud.normalizeApiHost("https://de.api.io.mi.com/sts?sign=x"),
    ).toBe("https://de.api.io.mi.com");
    expect(micloud.normalizeApiHost("https://i2.api.io.mi.com/sts")).toBe(
      "https://i2.api.io.mi.com",
    );
    // 空/坏地址回落默认 CN 入口（不把坏地址带进后续请求）
    expect(micloud.normalizeApiHost("")).toBe("https://api.mijia.tech");
    expect(micloud.normalizeApiHost("不是地址")).toBe("https://api.mijia.tech");
  });

  it("现代米家登录与 API CookieJar：sid=mijia、设备身份稳定、两个 token cookie 同值", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    expect(micloud.MIHOME_SID).toBe("mijia");
    expect(micloud.MIHOME_AUTH_VERSION).toBe("mijia-v2");
    expect(micloud.generateDeviceId(() => 0)).toBe("A".repeat(16));
    expect(micloud.generatePassO()).toMatch(/^[a-f0-9]{16}$/);

    const cookies = micloud.apiCookieJar({
      cUserId: "C-1",
      serviceToken: "TOKEN-1",
      deviceId: "D123456789012345",
      locale: "zh_CN",
    });
    expect(cookies).toMatchObject({
      cUserId: "C-1",
      serviceToken: "TOKEN-1",
      yetAnotherServiceToken: "TOKEN-1",
      PassportDeviceId: "D123456789012345",
      channel: "MI_APP_STORE",
      countryCode: "CN",
      locale: "zh_CN",
    });
    expect(cookies.timezone_id).toEqual(expect.any(String));
    expect(cookies.timezone).toMatch(/^GMT[+-]\d{2}:\d{2}$/);
    expect(cookies).not.toHaveProperty("passToken");
    expect(cookies).not.toHaveProperty("userId");
    expect(cookies).not.toHaveProperty("deviceId");
  });
});

/** 标准 RC4（不丢弃密钥流字节），仅用于对照「我们确实丢了 1024 字节」。 */
function standardRc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = ((j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 0xff) | 0;
    const tmp = s[i] ?? 0;
    s[i] = s[j] ?? 0;
    s[j] = tmp;
  }
  let i = 0;
  j = 0;
  const out = Buffer.alloc(data.length);
  for (let n = 0; n < data.length; n += 1) {
    i = (i + 1) & 0xff;
    const a = s[i] ?? 0;
    j = (j + a) & 0xff;
    const b = s[j] ?? 0;
    s[i] = b;
    s[j] = a;
    out[n] = (data[n] ?? 0) ^ (s[(a + b) & 0xff] ?? 0);
  }
  return out;
}

describe("米家插件：二维码过期自动换码的判定", () => {
  it("未过期继续轮询；过期自动刷新；扫到就停；连换到上限才交回用户", async () => {
    const qr = await loadPluginModule<QrRefreshModule>("lib/qr-refresh.js");
    const base = {
      now: 1_000_000,
      deadline: 1_000_000 + 120_000,
      status: "pending" as const,
      autoRefreshes: 0,
    };

    // 还没过期：继续轮询
    expect(qr.decideQrAction(base)).toBe("poll");
    // 服务端说这码失效了（或本地过了截止时刻）→ 自动换新码
    expect(qr.decideQrAction({ ...base, status: "expired" })).toBe("refresh");
    expect(qr.decideQrAction({ ...base, now: 1_000_000 + 120_001 })).toBe(
      "refresh",
    );
    // 扫到了：停
    expect(qr.decideQrAction({ ...base, status: "ok" })).toBe("scanned");
    // 换到上限：停手，把决定权交回用户（不给无限循环）
    expect(
      qr.decideQrAction({
        ...base,
        status: "expired",
        autoRefreshes: qr.MAX_AUTO_REFRESHES,
      }),
    ).toBe("give-up");
    // 上限内还能接着换
    expect(
      qr.decideQrAction({
        ...base,
        status: "expired",
        autoRefreshes: qr.MAX_AUTO_REFRESHES - 1,
      }),
    ).toBe("refresh");
  });
});

describe("米家插件：规格 → 控件模型", () => {
  it("按属性类型 URN 识别语义段，可写的排前面，超限截断", async () => {
    const model = await loadPluginModule<DeviceModelModule>(
      "lib/device-model.js",
    );
    expect(
      model.propertySlug("urn:miot-spec-v2:property:on:00000006:x:1"),
    ).toBe("on");
    expect(model.propertySlug("not-a-urn")).toBe("");

    const spec = {
      services: [
        {
          iid: 2,
          properties: [
            {
              iid: 1,
              type: "urn:miot-spec-v2:property:on:00000006:x:1",
              description: "开关",
              format: "bool",
              access: ["read", "write"],
            },
            {
              iid: 2,
              type: "urn:miot-spec-v2:property:mode:00000008:x:1",
              description: "模式",
              format: "uint8",
              access: ["read", "write"],
              "value-list": [
                { value: 0, description: "自动" },
                { value: 1, description: "手动" },
              ],
            },
            {
              iid: 3,
              type: "urn:miot-spec-v2:property:firmware-revision:00000011:x:1",
              description: "固件版本",
              format: "string",
              access: ["read"],
            },
          ],
        },
        {
          iid: 3,
          properties: [
            {
              iid: 1,
              type: "urn:miot-spec-v2:property:temperature:00000020:x:1",
              description: "温度",
              format: "float",
              access: ["read"],
            },
          ],
        },
      ],
    };

    const picked = model.selectProperties(spec);
    expect(picked.map((item) => item.name)).toEqual(["开关", "模式", "温度"]);
    expect(picked.map((item) => item.kind)).toEqual([
      "toggle",
      "select",
      "read",
    ]);
    // 只读的固件版本既不可写、也不在读数白名单 → 不上屏
    expect(picked.some((item) => item.name === "固件版本")).toBe(false);
    expect(model.selectProperties(spec, { limit: 1 })).toHaveLength(1);
  });

  it("写不了或格式不支持的属性降级成读数（不放点了没用的控件）", async () => {
    const model = await loadPluginModule<DeviceModelModule>(
      "lib/device-model.js",
    );
    expect(model.controlKindOf({ writable: false, format: "bool" })).toBe(
      "read",
    );
    expect(model.controlKindOf({ writable: true, format: "bool" })).toBe(
      "toggle",
    );
    expect(
      model.controlKindOf({
        writable: true,
        format: "uint8",
        valueRange: [1, 100, 1],
      }),
    ).toBe("slider");
    expect(
      model.controlKindOf({ writable: true, format: "uint8", valueList: [] }),
    ).toBe("select");
    expect(model.controlKindOf({ writable: true, format: "string" })).toBe(
      "read",
    );
  });

  it("属性值合并回定义；器件条目按云端字段收敛（离线判定含字符串 true）", async () => {
    const model = await loadPluginModule<DeviceModelModule>(
      "lib/device-model.js",
    );
    const merged = model.mergeValues(
      [
        { siid: 2, piid: 1, name: "开关" },
        { siid: 2, piid: 2, name: "亮度" },
      ],
      [{ siid: 2, piid: 1, value: true }],
    );
    expect(merged[0]).toMatchObject({ value: true });
    expect(merged[1]).not.toHaveProperty("value");

    expect(
      model.describeDevice({
        did: "d1",
        name: "灯",
        model: "m",
        isOnline: "true",
        room_name: "客厅",
      }),
    ).toMatchObject({ did: "d1", online: true, room: "客厅" });
    expect(model.describeDevice({ did: "d2", isOnline: false })).toMatchObject({
      did: "d2",
      online: false,
      room: null,
    });
  });

  it("规格解析失败负缓存：TTL 内不重复试、force 强制重试、成功后才更新", async () => {
    const model = await loadPluginModule<DeviceModelModule>(
      "lib/device-model.js",
    );
    let instanceCalls = 0;
    let instanceStatus = 500;
    const resolver = model.createSpecResolver({
      failureTtlMs: 60_000,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/instances")) {
          return new Response(
            JSON.stringify({
              instances: [{ model: "m.fail", type: "urn:test:fail" }],
            }),
            { status: 200 },
          );
        }
        instanceCalls += 1;
        if (instanceStatus !== 200) {
          return new Response("boom", { status: instanceStatus });
        }
        return new Response(JSON.stringify({ services: [] }), { status: 200 });
      },
    });

    // 第一次失败 → 记住失败；第二次（面板每 5 秒轮询）不再打上游、错误文案照旧
    await expect(resolver.loadSpec("m.fail")).rejects.toThrow(/规格拉取失败/);
    expect(instanceCalls).toBe(1);
    await expect(resolver.loadSpec("m.fail")).rejects.toThrow(/规格拉取失败/);
    expect(instanceCalls).toBe(1);

    // 用户点「刷新」→ force 强制重试一次（失败则继续沿用负缓存）
    await expect(
      resolver.loadSpec("m.fail", { force: true }),
    ).rejects.toThrow();
    expect(instanceCalls).toBe(2);

    // 上游恢复：force 重试成功后清掉负缓存，后续走成功缓存（不再打上游）
    instanceStatus = 200;
    await expect(
      resolver.loadSpec("m.fail", { force: true }),
    ).resolves.toMatchObject({ services: [] });
    expect(instanceCalls).toBe(3);
    await expect(resolver.loadSpec("m.fail")).resolves.toMatchObject({
      services: [],
    });
    expect(instanceCalls).toBe(3);
  });
});

// === 2. 全链路（真门禁 + 假云） ===

let pluginsDir: string;
let localInstances: Map<string, LocalInstanceService>;

async function fixtureActor(instanceId: string): Promise<LocalActor> {
  const service = localInstances.get(instanceId);
  if (!service) throw new Error("夹具未定义该本地实例。");
  return service.serviceActor();
}

const kernels: Array<{ dispose(): void }> = [];
const realFetch = globalThis.fetch;

function installPlugin(
  micloud: MicloudModule,
  options: {
    pollPendingFirst?: boolean;
    homes?: Array<Record<string, unknown>>;
    emptyAccount?: boolean;
    pollThrows?: boolean;
    /** 随应用自带的 bundle（市场直接列出未装条目，一键安装）。 */
    bundledBundles?: BundledBundle[];
    extraDevices?: FakeCloudOptions["extraDevices"];
    extraSpecs?: FakeCloudOptions["extraSpecs"];
    missVendorHandler?: FakeCloudOptions["missVendorHandler"];
  } = {},
) {
  const kernel = composePlugins(makeEnv(), []);
  kernels.push(kernel);
  const cloud = fakeXiaomiCloud({
    micloud,
    pollPendingFirst: options.pollPendingFirst ?? true,
    ...(options.homes ? { homes: options.homes } : {}),
    ...(options.emptyAccount ? { emptyAccount: options.emptyAccount } : {}),
    ...(options.pollThrows ? { pollThrows: options.pollThrows } : {}),
    ...(options.extraDevices ? { extraDevices: options.extraDevices } : {}),
    ...(options.extraSpecs ? { extraSpecs: options.extraSpecs } : {}),
    ...(options.missVendorHandler
      ? { missVendorHandler: options.missVendorHandler }
      : {}),
  });
  globalThis.fetch = cloud.fetchImpl as typeof fetch;
  const store = createPersistentPluginStorage(
    path.join(pluginsDir, "test-session-storage.json"),
  );
  const service = createPluginRegistryService({
    pluginsDir,
    tools: kernel.get("tools"),
    subscribe: () => () => {},
    hostNodeMajor: 22,
    builtinCatalog: [],
    ...(options.bundledBundles
      ? { bundledBundles: options.bundledBundles }
      : {}),
    storage: store.storage,
  });
  return {
    kernel,
    service,
    cloud,
    store,
    /** 行视图（键=`[实例, 插件, 键]` 的 JSON），供用例直接篡改落库内容。 */
    storage: store.rows,
    purged: store.purged,
  };
}

async function dispatch(
  service: ReturnType<typeof createPluginRegistryService>,
  pluginId: string,
  request: {
    method?: "GET" | "POST";
    path: string;
    query?: Record<string, string>;
    body?: unknown;
    instanceId?: string;
    isAuthenticated?: boolean;
  },
) {
  const instance = request.instanceId
    ? localInstances.get(request.instanceId)
    : undefined;
  if (request.instanceId && !instance) {
    throw new Error("夹具未定义该本地实例。");
  }
  const actor = instance ? await instance.serviceActor() : null;
  const context = actor && instance ? await instance.resolve(actor) : null;
  const result = await service.dispatchRoute({
    pluginId,
    method: request.method ?? "GET",
    path: request.path,
    query: request.query ?? {},
    body: request.body ?? null,
    headers: {},
    isAuthenticated: request.isAuthenticated ?? true,
    ...(context ? { instanceId: context.instanceId } : {}),
  });
  return result;
}

/** 取派发结果的 body（先断言 status，再取字段；避免「可选链后直接访问」）。 */
function bodyOf<T>(result: { body?: unknown } | undefined): T {
  return (result?.body ?? {}) as T;
}

beforeEach(async () => {
  pluginsDir = await mkdtemp(path.join(tmpdir(), "kenfutwork-mihome-"));
  localInstances = new Map();
  for (const instanceId of [INSTANCE_ID, INSTANCE_A, INSTANCE_B]) {
    localInstances.set(
      instanceId,
      createLocalInstanceService({
        repository: { ensure: async () => instanceId },
        dataDir: path.join(pluginsDir, "instances", instanceId),
      }),
    );
  }
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const kernel of kernels.splice(0)) {
    kernel.dispose();
  }
  await rm(pluginsDir, { recursive: true, force: true });
});

describe("米家插件：安装与门禁", () => {
  it("通过门禁安装：能力声明含 storage，侧栏入口与工具都注册出来", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { kernel, service } = installPlugin(micloud);
    const { installed, report } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    expect(report.compatible).toBe(true);
    expect(report.supportedCapabilities).toEqual([
      "tools",
      "routes",
      "ui",
      "storage",
    ]);
    expect(installed.name).toBe("kenfutwork-mihome");
    expect(kernel.get("tools").get("mihome_devices")).toBeDefined();
    expect(kernel.get("tools").get("mihome_control")).toBeDefined();
    expect(
      service.listUiEntries().filter((entry) => entry.slot === "sidebar"),
    ).toEqual([
      {
        pluginId: installed.id,
        id: "mihome",
        title: "米家",
        slot: "sidebar",
        url: "assets/panel.html",
        icon: "assets/icon.svg",
      },
    ]);
  });

  it("静态资源按「bundle 根 + assets 前缀」口径托管（实测踩过的坑，锁死口径）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    // 清单 `ui.url` 里的 `assets/` 是**内核的 HTTP 路由前缀**（/api/plugins/<id>/assets/*），
    // 文件路径相对 bundle 根——面板文件必须放在插件根目录。
    const panel = await service.readAsset({
      pluginId: installed.id,
      relativePath: "panel.html",
    });
    expect(panel?.contentType).toContain("text/html");
    expect(panel?.content.toString("utf8")).toContain("米家");

    const script = await service.readAsset({
      pluginId: installed.id,
      relativePath: "panel.js",
    });
    expect(script?.contentType).toContain("text/javascript");

    // 放进 assets/ 子目录会 404（第一版就是这么写的，面板整页打不开）
    expect(
      await service.readAsset({
        pluginId: installed.id,
        relativePath: "assets/panel.html",
      }),
    ).toBeUndefined();
    // 越界路径与未知插件一律拒绝
    expect(
      await service.readAsset({
        pluginId: installed.id,
        relativePath: "../package.json",
      }),
    ).toBeUndefined();
    expect(
      await service.readAsset({
        pluginId: "ghost-plugin",
        relativePath: "panel.html",
      }),
    ).toBeUndefined();
  });

  it("私有路由：未登录一律 401（面板必须带宿主递进去的令牌）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const anonymous = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
      isAuthenticated: false,
    });
    expect(anonymous).toMatchObject({ status: 401 });
  });

  it("缺工作区上下文时报错可读（插件存储按工作区隔离，不凭空兜底）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const result = await dispatch(service, installed.id, { path: "devices" });
    expect(result?.status).toBe(500);
    expect(JSON.stringify(result?.body)).toContain("缺少实例上下文");
  });
});

describe("米家插件：登录 → 设备 → 控制（假云全链路）", () => {
  it("扫码登录把会话写进插件存储，重启后（新进程、无内存）仍能列设备", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const first = installPlugin(micloud);
    const { installed } = await first.service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    // 未连接时如实报错，而不是假装成功
    const before = await dispatch(first.service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(before?.status).toBe(401);
    expect(before?.body).toMatchObject({ code: "not_connected" });

    const qr = await dispatch(first.service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    expect(qr?.status).toBe(200);
    const qrBody = bodyOf<{
      sessionId: string;
      qrUrl: string;
      timeout: number;
    }>(qr);
    expect(qrBody.qrUrl).toBe("https://account.example/qr.png");
    expect(qrBody.timeout).toBe(120);

    // 第一次轮询还没扫码 → pending
    const pending = await dispatch(first.service, installed.id, {
      path: "login/poll",
      query: { sessionId: qrBody.sessionId },
      instanceId: INSTANCE_ID,
    });
    expect(pending?.body).toMatchObject({ status: "pending" });

    // 第二次 → ok，且会话已落存储（值里含 serviceToken，但绝不出 HTTP 面）
    const done = await dispatch(first.service, installed.id, {
      path: "login/poll",
      query: { sessionId: qrBody.sessionId },
      instanceId: INSTANCE_ID,
    });
    expect(done?.body).toMatchObject({ status: "ok" });
    const stored = [...first.storage.values()].join("");
    expect(stored).toContain("TOKEN-1");
    expect(
      readFileSync(path.join(pluginsDir, "test-session-storage.json"), "utf8"),
    ).toContain("TOKEN-1");

    const status = await dispatch(first.service, installed.id, {
      path: "status",
      instanceId: INSTANCE_ID,
    });
    expect(status?.body).toMatchObject({ connected: true, userId: "u-1" });
    // 状态接口不得回显令牌/ssecurity
    expect(JSON.stringify(status?.body)).not.toContain("TOKEN-1");
    expect(JSON.stringify(status?.body)).not.toContain(FAKE_SSECURITY);

    // 设备列表：规格驱动的属性 + 离线置灰 + 未知型号如实报规格错误
    const devices = await dispatch(first.service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(200);
    const view = devices?.body as {
      devices: Array<Record<string, unknown>>;
      specErrors: Array<Record<string, unknown>>;
      total: number;
    };
    expect(view.total).toBe(3);
    const light = view.devices.find((item) => item.did === "d1");
    expect(light).toMatchObject({
      name: "客厅灯",
      online: true,
      hasSpec: true,
    });
    expect(
      (light as { properties: Array<Record<string, unknown>> }).properties.map(
        (property) => [property.kind, property.value],
      ),
    ).toEqual([
      ["toggle", true],
      ["slider", 60],
      ["read", 23.5],
    ]);
    // 离线设备不读值（省云端心跳），但保留在列表里
    expect(view.devices.find((item) => item.did === "d2")).toMatchObject({
      online: false,
    });
    expect(
      view.specErrors.some((item) =>
        String(item.name).includes("未知型号设备"),
      ),
    ).toBe(true);

    // 模拟服务端重启：全新注册表实例 + 全新内存，但插件存储同一个 → 免扫码
    globalThis.fetch = realFetch;
    const second = installPlugin(micloud);
    await second.service.restore();
    const afterRestart = await dispatch(second.service, installed.id, {
      path: "status",
      instanceId: INSTANCE_ID,
    });
    expect(afterRestart?.body).toMatchObject({ connected: true });
    const devicesAgain = await dispatch(second.service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devicesAgain?.status).toBe(200);
  });

  it("云端回明文错误体时错误原因仍可读（真机实测：坏凭证下云端回明文 JSON）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const first = installPlugin(micloud);
    const { installed } = await first.service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(first.service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(first.service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    await dispatch(first.service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });

    // 篡改落库的 ssecurity（模拟坏凭证），并换一个新实例从存储读回（等同于服务端重启）
    for (const [key, raw] of first.storage) {
      if (!raw.includes("serviceToken")) continue;
      const session = JSON.parse(raw) as Record<string, unknown>;
      session.ssecurity = Buffer.from("wrong-ssecurity-bytes").toString(
        "base64",
      );
      first.storage.set(key, JSON.stringify(session));
    }
    globalThis.fetch = realFetch;
    const second = installPlugin(micloud);
    await second.service.restore();

    const devices = await dispatch(second.service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(500);
    const message = JSON.stringify(devices?.body);
    expect(message).toContain("code=401");
    expect(message).toContain("签名不符");
  });

  it("现代 mijia 登录 + 家庭维度设备接口 + 完整 API CookieJar", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service, cloud, storage } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });

    // serviceLogin → longPolling 的现代米家登录口径（旧 xiaomiio 码不再允许）
    expect(cloud.state.serviceSid).toBe("mijia");
    expect(cloud.state.serviceCookie).toMatch(/deviceId=[A-Za-z0-9_-]{16}/);
    expect(cloud.state.serviceCookie).toMatch(/pass_o=[a-f0-9]{16}/);
    expect(cloud.state.serviceCookie).toContain("uLocale=zh_CN");
    expect(cloud.state.loginSid).toBe("mijia");
    expect(cloud.state.loginHasLogo).toBe("false");
    expect(cloud.state.loginQrSize).toBe("480");
    // 四步登录复用同一个动态 App UA；callback 不手工带旧 Cookie
    expect(cloud.state.serviceUserAgent).toContain("SmartHome-MI_APP_STORE");
    expect(cloud.state.serviceUserAgent).toBe(cloud.state.loginUserAgent);
    expect(cloud.state.loginUserAgent).toBe(cloud.state.pollUserAgent);
    expect(cloud.state.pollUserAgent).toBe(cloud.state.callbackUserAgent);
    expect(cloud.state.callbackCookie).toBe("");

    const storedRaw = [...storage.values()].find((value) =>
      value.includes("serviceToken"),
    );
    const stored = JSON.parse(storedRaw ?? "{}") as Record<string, unknown>;
    expect(stored).toMatchObject({
      authVersion: "mijia-v2",
      sid: "mijia",
      userId: "u-1",
      cUserId: "C-1",
      passToken: "P-1",
      serviceToken: "TOKEN-1",
      psecurity: "psecurity-1",
      nonce: "nonce-1",
    });
    expect(stored.deviceId).toEqual(expect.any(String));

    const devices = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(200);
    const view = devices?.body as { devices: Array<Record<string, unknown>> };
    expect(view.devices.map((item) => item.did)).toEqual(["d1", "d2", "d3"]);

    // 家庭维度参数取自 gethome_merged（home_owner/home_id 不能是 0/空）；
    // `data` 包装里保留原始类型（数字/布尔），不再逐字段字符串化
    expect(cloud.state.lastHomeListParams).toMatchObject({
      home_owner: 456,
      home_id: 123,
      limit: 200,
      support_smart_home: true,
    });
    // API CookieJar 用的就是**扫码登录 callback 的那枚 serviceToken**（mijia），按白名单齐全；
    // 兑换出来的其他 sid 令牌云端不认（真机 code=2 auth error，第十九轮（七））
    expect(cloud.state.lastApiCookie).toContain("serviceToken=TOKEN-1");
    expect(cloud.state.lastApiCookie).toContain("cUserId=C-1");
    expect(cloud.state.lastApiCookie).toContain("PassportDeviceId=");
    expect(cloud.state.lastApiCookie).toContain("channel=MI_APP_STORE");
    expect(cloud.state.lastApiCookie).toContain(
      "yetAnotherServiceToken=TOKEN-1",
    );
    expect(cloud.state.missingSessionCookie).toBe(0);
    // 设备 API 只打 mijia 主机：`sid=mijia` 的令牌发到 api.io.mi.com 一律 auth error（真机实测）
    expect(new Set(cloud.state.apiHosts)).toEqual(
      new Set(["https://api.mijia.tech"]),
    );
    // 会话里没有也不需要任何「兑换产物」
    const storedApi = JSON.parse(
      storage.get(JSON.stringify([INSTANCE_ID, installed.id, "session"])) ??
        "{}",
    ) as Record<string, unknown>;
    expect(storedApi.apiCookies).toBeUndefined();
  });

  it("新接口拿不到设备时兜底走经典接口（没有家庭模型的老账号）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud, { homes: [] });
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });

    const devices = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(200);
    const view = devices?.body as { devices: Array<Record<string, unknown>> };
    expect(view.devices.map((item) => item.did)).toEqual(["c1"]);
    expect(view.devices[0]).toMatchObject({ name: "老账号设备" });
  });

  it("旧 xiaomiio 会话读取时自动失效并清库（不能伪装成已连接 + 0 设备）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service, storage } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const key = JSON.stringify([INSTANCE_ID, installed.id, "session"]);
    storage.set(
      key,
      JSON.stringify({
        userId: "u-legacy",
        cUserId: "c-legacy",
        serviceToken: "st-legacy",
        ssecurity: FAKE_SSECURITY,
        apiHost: "https://sts.api.io.mi.com",
        // 没有 authVersion：这是旧 sid=xiaomiio 会话，不能迁移。
      }),
    );

    const devices = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(401);
    expect(devices?.body).toMatchObject({ code: "not_connected" });
    expect(storage.has(key)).toBe(false);
  });

  it("mijia-v1 会话同样失效清库（设备 API 主机已从 api.io.mi.com 改到 api.mijia.tech）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service, storage } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const key = JSON.stringify([INSTANCE_ID, installed.id, "session"]);
    storage.set(
      key,
      JSON.stringify({
        authVersion: "mijia-v1",
        sid: "mijia",
        passToken: "P-1",
        ssecurity: FAKE_SSECURITY,
        apiHost: "https://api.io.mi.com",
        // 存量会话里存着旧主机——改口径只发生在新登录上，所以这里必须作废而不是就地改道。
      }),
    );

    const devices = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(401);
    expect(devices?.body).toMatchObject({ code: "not_connected" });
    expect(storage.has(key)).toBe(false);
  });

  it("长轮询超时/断线不算失败：回 expired 让面板自动换码（用户不用手点）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud, { pollThrows: true });
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    const poll = await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    // 不抛 500、也不把面板卡在轮询上：状态是 expired，面板据此换新码
    expect(poll?.status).toBe(200);
    expect(poll?.body).toMatchObject({ status: "expired" });
    // 该二维码会话已被丢弃：同一个 sessionId 再问一次是 410（面板不会复用过期码）
    const again = await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    expect(again?.status).toBe(410);
  });

  it("自带 bundle：未安装时市场直接列出，一键安装即生效（无需来源链接）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    // 把插件源目录整体读成「自带 bundle」的文件集合
    const files: Record<string, string> = {};
    const walk = (rel: string): void => {
      for (const item of readdirSync(path.join(MIHOME_DIR, rel), {
        withFileTypes: true,
      })) {
        const child = rel ? `${rel}/${item.name}` : item.name;
        if (item.isDirectory()) walk(child);
        else files[child] = readFileSync(path.join(MIHOME_DIR, child), "utf8");
      }
    };
    walk("");

    const bundled: BundledBundle = {
      id: "bundled__kenfutwork-mihome",
      name: "kenfutwork-mihome",
      files,
      manifest: buildBundleManifest(files).manifest,
      report: validateBundleFiles(files, {
        hostNodeMajor: 22,
        allowLifecycleScripts: false,
        fallbackName: "kenfutwork-mihome",
      }),
    };
    const { service } = installPlugin(micloud, {
      bundledBundles: [bundled],
    });

    // 未安装：市场显示真实安装与启用状态，运行入口为空，图标仍可读
    const listed = (await service.list()).find(
      (entry) => entry.source === "builtin",
    );
    expect(listed).toMatchObject({
      id: "bundled__kenfutwork-mihome",
      name: "kenfutwork-mihome",
      title: "米家",
      installed: false,
      enabled: false,
    });
    expect(listed?.ui).toEqual([]);
    // 未安装也能读自带资产（市场卡片图标的来源）
    const icon = await service.readAsset({
      pluginId: "bundled__kenfutwork-mihome",
      relativePath: "icon.svg",
    });
    expect(icon?.contentType).toBe("image/svg+xml");

    // 一键安装：无 url、直接按包名装；装完即装载（ui 入口带 icon），市场不再重复列出
    const result = await service.install({
      builtin: "kenfutwork-mihome",
      allowLifecycleScripts: false,
    });
    expect(result.installed.source).toBe("builtin");
    expect(
      service
        .listUiEntries()
        .find((entry) => entry.pluginId === "bundled__kenfutwork-mihome"),
    ).toMatchObject({ icon: "assets/icon.svg", slot: "sidebar" });
    // 安装后：市场不再出现「未安装」的自带条目（已安装的那条来自安装记录本身）
    expect(
      (await service.list()).filter(
        (entry) => entry.source === "builtin" && !entry.installed,
      ),
    ).toEqual([]);
  });
  it("空设备列表如实解释（家庭在、设备为零，不猜设备也不假装已连接）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud, { emptyAccount: true });
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });

    const devices = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    expect(devices?.status).toBe(200);
    const view = devices?.body as {
      devices: unknown[];
      homeCount: number;
      authHint: string | null;
    };
    expect(view.devices).toEqual([]);
    expect(view.homeCount).toBe(1);
    expect(view.authHint).toBe("该米家账号的家庭下没有设备。");
  });

  it("控制写入把值传给云端并读回真值（离线/跨实例另有隔离）", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service, cloud } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_A,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_A,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_A,
    });

    const controlled = await dispatch(service, installed.id, {
      method: "POST",
      path: "control",
      instanceId: INSTANCE_A,
      body: { did: "d1", siid: 2, piid: 1, value: false },
    });
    expect(controlled?.status).toBe(200);
    expect(controlled?.body).toMatchObject({ ok: true, value: false });
    expect(cloud.state.setCalls).toEqual([
      { did: "d1", siid: 2, piid: 1, value: false },
    ]);
    // 云端收到的每个 /app/ 请求签名都复算通过（收发一致性）
    expect(cloud.state.signedRequests).toBeGreaterThan(0);
    expect(cloud.state.badSignature).toBe(0);

    // 另一个实例没登录过 → 各自隔离
    const other = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_B,
    });
    expect(other?.status).toBe(401);
    expect(other?.body).toMatchObject({ code: "not_connected" });

    // 控制参数不完整 → 400（而不是把 undefined 发给云端）
    const bad = await dispatch(service, installed.id, {
      method: "POST",
      path: "control",
      instanceId: INSTANCE_A,
      body: { did: "d1" },
    });
    expect(bad?.status).toBe(400);

    // 断开后连接状态归零，且存储里的会话被清掉
    await dispatch(service, installed.id, {
      method: "POST",
      path: "disconnect",
      instanceId: INSTANCE_A,
    });
    const afterDisconnect = await dispatch(service, installed.id, {
      path: "status",
      instanceId: INSTANCE_A,
    });
    expect(afterDisconnect?.body).toMatchObject({ connected: false });
  });

  it("agent 工具：未连接时报可读错误；已连接时列出设备并可写入", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { kernel, service } = installPlugin(micloud);
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });
    const devicesTool = kernel.get("tools").require("mihome_devices");
    const controlTool = kernel.get("tools").require("mihome_control");

    await expect(
      devicesTool.execute(
        {},
        {
          actor: await fixtureActor(INSTANCE_ID),
          instanceId: INSTANCE_B,
        },
      ),
    ).rejects.toThrow("不属于同一本地实例");

    await expect(
      devicesTool.execute(
        {},
        { actor: await fixtureActor(INSTANCE_ID), instanceId: INSTANCE_ID },
      ),
    ).rejects.toThrow(/尚未连接米家账号/);

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    const sessionId = bodyOf<{ sessionId: string }>(qr).sessionId;
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId },
      instanceId: INSTANCE_ID,
    });

    const listed = (await devicesTool.execute(
      {},
      { actor: await fixtureActor(INSTANCE_ID) },
    )) as {
      devices: Array<Record<string, unknown>>;
    };
    const light = listed.devices.find((item) => item.did === "d1");
    expect(light).toMatchObject({ name: "客厅灯", online: true });
    expect(
      (light as { properties: Array<Record<string, unknown>> }).properties.map(
        (property) => [property.siid, property.piid, property.writable],
      ),
    ).toContainEqual([2, 1, true]);

    const written = (await controlTool.execute(
      { did: "d1", siid: 2, piid: 2, value: 80 },
      { actor: await fixtureActor(INSTANCE_ID), instanceId: INSTANCE_ID },
    )) as Record<string, unknown>;
    expect(written).toMatchObject({ ok: true, key: "2.2", value: 80 });
  });
});

describe("米家摄像头：MISS 加解密原语", () => {
  it("X25519 命中 NaCl 测试向量，HSalsa20 + ChaCha20 加解密对称且双方密钥一致", async () => {
    const cryptoMod =
      await loadPluginModule<MissCryptoModule>("lib/miss-crypto.js");

    // NaCl crypto_box_beforenm 官方测试向量
    const alicePriv = Buffer.from(
      "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
      "hex",
    );
    const bobPubHex =
      "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f";
    expect(
      cryptoMod.deriveSharedSecret(alicePriv, bobPubHex).toString("hex"),
    ).toBe("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");

    const kpClient = cryptoMod.generateKeyPair();
    const kpCamera = cryptoMod.generateKeyPair();
    const clientKey = cryptoMod.computeSessionKey(
      kpClient.privateKey,
      kpCamera.publicHex,
    );
    const cameraKey = cryptoMod.computeSessionKey(
      kpCamera.privateKey,
      kpClient.publicHex,
    );
    expect(clientKey.equals(cameraKey)).toBe(true);
    expect(clientKey.length).toBe(32);

    const plaintext = Buffer.from(
      "HEVC-KEYFRAME-PAYLOAD-\x00\x00\x00\x01",
      "latin1",
    );
    const tail8 = Buffer.from("1122334455667788", "hex");
    const cipher = cryptoMod.encryptMissPayload(clientKey, plaintext, tail8);
    expect(cipher.subarray(0, 8).equals(tail8)).toBe(true);
    expect(cipher.subarray(8).equals(plaintext)).toBe(false);
    expect(
      cryptoMod.decryptMissPayload(cameraKey, cipher).equals(plaintext),
    ).toBe(true);

    expect(() =>
      cryptoMod.deriveSharedSecret(Buffer.alloc(31), bobPubHex),
    ).toThrow("32 字节");
    expect(() => cryptoMod.deriveSharedSecret(alicePriv, "bad-hex")).toThrow(
      "64 位十六进制",
    );
    expect(() =>
      cryptoMod.decryptMissPayload(cameraKey, Buffer.alloc(7)),
    ).toThrow("不足 8 字节");
  });
});

describe("米家摄像头：PPPP 帧、通道重组与回环 UDP 中继", () => {
  const INIT_LUT = Buffer.from(
    "4959433db5bf6da347534f6165e371e9677f02030badb3892b2f35c16b8b95" +
      "9711e5a70deff1050783fb9d3bc5c713171d1f2529d3df",
    "hex",
  );

  function encodeInitString(plain: string): string {
    const src = Buffer.from(plain, "ascii");
    let running = 0x39;
    let out = "";
    for (let i = 0; i < src.length; i += 1) {
      const byte =
        running ^ (INIT_LUT[i % INIT_LUT.length] ?? 0) ^ (src[i] ?? 0);
      running ^= src[i] ?? 0;
      out +=
        String.fromCharCode(65 + (byte >> 4)) +
        String.fromCharCode(65 + (byte & 0x0f));
    }
    return out;
  }

  it("init_string / UID / 地址块 / 0x28 会话关联包编解码精确往返", async () => {
    const pppp = await loadPluginModule<PpppModule>("lib/pppp.js");
    const encoded = `${encodeInitString("192.0.2.10,192.0.2.20")}:0`;
    expect(pppp.decodeInitString(encoded)).toEqual([
      "192.0.2.10",
      "192.0.2.20",
    ]);
    expect(() => pppp.decodeInitString("A")).toThrow("格式异常");
    expect(() => pppp.decodeInitString("ZZ")).toThrow("非法字符");

    const uid = pppp.encodeUid("C700CM-123456-ABCDE");
    expect(uid.length).toBe(20);
    expect(uid.subarray(0, 6).toString("ascii")).toBe("C700CM");
    expect(uid.readUInt32BE(8)).toBe(123456);
    expect(uid.subarray(12, 17).toString("ascii")).toBe("ABCDE");
    expect(() => pppp.encodeUid("INVALID")).toThrow("无效的 P2P ID");

    const block = pppp.encodeAddrBlock("47.100.1.2", 32100);
    expect(pppp.decodeAddrBlock(block)).toEqual({
      ip: "47.100.1.2",
      port: 32100,
    });
    expect(pppp.compactAddrBlock("10.0.0.5", 45678)).toEqual(
      Buffer.from([0x02, 0x00, 0xb2, 0x6e, 10, 0, 0, 5]),
    );

    const frame = pppp.encodeFrame(pppp.MSG.RLY_HELLO, Buffer.from([1, 2]));
    expect(pppp.parseFrame(frame)).toMatchObject({ kind: pppp.MSG.RLY_HELLO });
    expect(pppp.parseFrame(Buffer.from([0x00, 0x70, 0x00, 0x00]))).toBeNull();

    const setupReq = Buffer.alloc(88);
    setupReq[0] = 0xa1;
    setupReq[1] = 0x01;
    setupReq[4] = 0x11;
    setupReq[5] = 0x22;
    setupReq[6] = 0x33;
    setupReq[7] = 0x44;
    pppp.encodeAddrBlock("1.2.3.4", 40000).copy(setupReq, 40);
    expect(pppp.isMissSetupRequest(setupReq)).toBe(true);
    const setupReply = pppp.createMissSetupReply(
      setupReq,
      "192.168.31.67",
      54321,
    );
    expect(setupReply[1]).toBe(0x02);
    expect([...setupReply.subarray(56, 64)]).toEqual([
      0xfe, 0xff, 0xff, 0xff, 0x44, 0x33, 0x22, 0x11,
    ]);
    expect(pppp.decodeAddrBlock(setupReply, 64)).toEqual({
      ip: "192.168.31.67",
      port: 54321,
    });
    expect(setupReply.subarray(80, 88)).toEqual(
      pppp.compactAddrBlock("1.2.3.4", 40000),
    );
  });

  it("DataChannel 乱序重排、重复丢弃、16 位序号回绕、超大帧拒绝与 LiveMediaQueue 丢旧保新", async () => {
    const pppp = await loadPluginModule<PpppModule>("lib/pppp.js");
    const ch = new pppp.DataChannel(0);

    const body = Buffer.from("hello-camera");
    const framed = Buffer.allocUnsafe(4 + body.length);
    framed.writeUInt32BE(body.length, 0);
    body.copy(framed, 4);

    // 乱序投递：1 与 2 先到，0 后到，且重复投递 seq=1
    expect(ch.push(1, framed.subarray(4, 10))).toBe(false);
    expect(ch.push(1, framed.subarray(4, 10))).toBe(false);
    expect(ch.push(2, framed.subarray(10))).toBe(false);
    expect(ch.poll()).toBeNull();
    expect(ch.push(0, framed.subarray(0, 4))).toBe(true);
    expect(ch.poll()?.toString("utf8")).toBe("hello-camera");

    // 推进到 65534 → 65535 → 0 回绕边界
    for (let seq = 3; seq < 65534; seq += 1) {
      ch.push(seq, Buffer.alloc(0));
    }
    const wrapMsg = Buffer.from("wrap!");
    const wrapFrame = Buffer.allocUnsafe(4 + wrapMsg.length);
    wrapFrame.writeUInt32BE(wrapMsg.length, 0);
    wrapMsg.copy(wrapFrame, 4);
    expect(ch.push(65535, wrapFrame.subarray(3))).toBe(false);
    expect(ch.push(65534, wrapFrame.subarray(0, 3))).toBe(true);
    expect(ch.poll()?.toString("utf8")).toBe("wrap!");

    const badLen = Buffer.allocUnsafe(4);
    badLen.writeUInt32BE(5 * 1024 * 1024, 0);
    expect(() => ch.push(0, badLen)).toThrow("越界");

    const queue = new pppp.LiveMediaQueue();
    const makeMediaItem = (
      id: number,
      codecId: number,
      isKeyframe: boolean,
    ) => {
      const buf = Buffer.alloc(36);
      buf.writeUInt32LE(codecId, 4);
      buf.writeUInt32LE(isKeyframe ? 1 : 0, 12);
      buf.writeUInt32LE(id, 32);
      return buf;
    };
    // 拥塞第一级：达到 32 帧先丢非视频帧，保留最早的视频帧
    for (let i = 0; i < 10; i += 1) {
      queue.push(makeMediaItem(i, 1032, false));
    }
    for (let i = 10; i < 33; i += 1) {
      queue.push(makeMediaItem(i, 5, false));
    }
    expect((await queue.pop(50))?.readUInt32LE(32)).toBe(10);
    // 拥塞第二级：纯视频仍满 32 帧时，丢弃旧 P 帧直接跳到最后一个关键帧（40）
    while (await queue.pop(0)) {
      // 清空队列准备纯视频测试
    }
    for (let i = 20; i < 53; i += 1) {
      queue.push(makeMediaItem(i, 5, i === 40));
    }
    expect((await queue.pop(50))?.readUInt32LE(32)).toBe(40);
    queue.close();
  });

  it("真实回环 UDP 跑通 CS2 云中继握手、0x28 关联、ALIVE 保活与 MISS 加密收发", async () => {
    const cryptoMod =
      await loadPluginModule<MissCryptoModule>("lib/miss-crypto.js");
    const pppp = await loadPluginModule<PpppModule>("lib/pppp.js");
    const missClientMod =
      await loadPluginModule<MissClientModule>("lib/miss-client.js");

    const sockets: dgram.Socket[] = [];
    const bindUdp = () =>
      new Promise<{ socket: dgram.Socket; port: number }>((resolve) => {
        const socket = dgram.createSocket("udp4");
        sockets.push(socket);
        socket.bind(0, "127.0.0.1", () => {
          resolve({ socket, port: socket.address().port });
        });
      });

    const dirRelay = await bindUdp();
    const sessionPeer = await bindUdp();

    const clientKeys = cryptoMod.generateKeyPair();
    const cameraKeys = cryptoMod.generateKeyPair();
    const cameraSessionKey = cryptoMod.computeSessionKey(
      cameraKeys.privateKey,
      clientKeys.publicHex,
    );
    const clientSessionKey = cryptoMod.computeSessionKey(
      clientKeys.privateKey,
      cameraKeys.publicHex,
    );

    const relayToken = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
    const sessionToken = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const peerChannel0 = new pppp.DataChannel(0);
    let peerSeq0 = 0;
    let peerSeq2 = 0;
    let clientRinfo: { address: string; port: number } | null = null;
    const observed = {
      missSetupReplies: [] as Buffer[],
      aliveAcks: 0,
      drwAcks: 0,
      closeFrames: 0,
      authCommand: null as Record<string, unknown> | null,
      decryptedCommands: [] as Array<{ cmd: number; json: string }>,
    };

    const sendPeerDrw = (channel: number, innerMsg: Buffer) => {
      if (!clientRinfo) return;
      const framed = Buffer.allocUnsafe(4 + 4 + innerMsg.length);
      framed[0] = 0xd1;
      framed[1] = channel;
      const seq = channel === 0 ? peerSeq0++ : peerSeq2++;
      framed.writeUInt16BE(seq, 2);
      framed.writeUInt32BE(innerMsg.length, 4);
      innerMsg.copy(framed, 8);
      sessionPeer.socket.send(
        pppp.encodeFrame(pppp.MSG.DRW, framed),
        clientRinfo.port,
        clientRinfo.address,
      );
    };

    dirRelay.socket.on("message", (buf, rinfo) => {
      const frame = pppp.parseFrame(buf);
      if (!frame) return;
      if (frame.kind === pppp.MSG.LIST_REQ1) {
        const payload = Buffer.concat([
          pppp.encodeAddrBlock("127.0.0.1", dirRelay.port),
          relayToken,
        ]);
        dirRelay.socket.send(
          pppp.encodeFrame(pppp.MSG.RLY_TO, payload),
          rinfo.port,
          rinfo.address,
        );
      } else if (frame.kind === pppp.MSG.RLY_HELLO) {
        dirRelay.socket.send(
          pppp.encodeFrame(pppp.MSG.RLY_HELLO_ACK),
          rinfo.port,
          rinfo.address,
        );
      } else if (frame.kind === pppp.MSG.RLY_PORT) {
        const ack = Buffer.allocUnsafe(6);
        sessionToken.copy(ack, 0);
        ack.writeUInt16BE(sessionPeer.port, 4);
        dirRelay.socket.send(
          pppp.encodeFrame(pppp.MSG.RLY_PORT_ACK, ack),
          rinfo.port,
          rinfo.address,
        );
      }
    });

    sessionPeer.socket.on("message", (buf, rinfo) => {
      clientRinfo = { address: rinfo.address, port: rinfo.port };
      const frame = pppp.parseFrame(buf);
      if (!frame) return;
      if (frame.kind === pppp.MSG.RLY_PKT) {
        sessionPeer.socket.send(
          pppp.encodeFrame(pppp.MSG.RLY_RDY),
          rinfo.port,
          rinfo.address,
        );
      } else if (frame.kind === pppp.MSG.MISS_SETUP) {
        observed.missSetupReplies.push(Buffer.from(frame.payload));
      } else if (frame.kind === pppp.MSG.ALIVE_ACK) {
        observed.aliveAcks += 1;
      } else if (frame.kind === pppp.MSG.DRW_ACK) {
        observed.drwAcks += 1;
      } else if (frame.kind === pppp.MSG.CLOSE) {
        observed.closeFrames += 1;
      } else if (frame.kind === pppp.MSG.DRW && frame.payload.length >= 4) {
        const seq = frame.payload.readUInt16BE(2);
        peerChannel0.push(seq, frame.payload.subarray(4));
        for (
          let msg = peerChannel0.poll();
          msg !== null;
          msg = peerChannel0.poll()
        ) {
          const cmd = msg.readUInt32BE(0);
          const body = msg.subarray(4);
          if (cmd === missClientMod.CMD.AUTH_REQ) {
            observed.authCommand = JSON.parse(body.toString("utf8")) as Record<
              string,
              unknown
            >;
            // 发 0x28 会话关联与 ALIVE 保活包，验证客户端应答行为
            const req28 = Buffer.alloc(88);
            req28[0] = 0xa1;
            req28[1] = 0x01;
            req28[4] = 0xaa;
            pppp.encodeAddrBlock("203.0.113.5", 33333).copy(req28, 40);
            sessionPeer.socket.send(
              pppp.encodeFrame(pppp.MSG.MISS_SETUP, req28),
              rinfo.port,
              rinfo.address,
            );
            sessionPeer.socket.send(
              pppp.encodeFrame(pppp.MSG.ALIVE),
              rinfo.port,
              rinfo.address,
            );

            const authJson = Buffer.from(
              JSON.stringify({ result: "success" }),
              "utf8",
            );
            const authRes = Buffer.allocUnsafe(4 + authJson.length);
            authRes.writeUInt32BE(missClientMod.CMD.AUTH_RES, 0);
            authJson.copy(authRes, 4);
            sendPeerDrw(0, authRes);
          } else if (cmd === missClientMod.CMD.ENCODED) {
            const plain = cryptoMod.decryptMissPayload(cameraSessionKey, body);
            const innerCmd = plain.readUInt32BE(0);
            const jsonText = plain.subarray(4).toString("utf8");
            observed.decryptedCommands.push({ cmd: innerCmd, json: jsonText });

            if (innerCmd === missClientMod.CMD.VIDEO_START) {
              const sendMedia = (
                codecId: number,
                flags: number,
                timestampMs: bigint,
                raw: Buffer,
              ) => {
                const enc = cryptoMod.encryptMissPayload(cameraSessionKey, raw);
                const hdr = Buffer.alloc(32);
                hdr.writeUInt32LE(raw.length, 0);
                hdr.writeUInt32LE(codecId, 4);
                hdr.writeUInt32LE(peerSeq2, 8);
                hdr.writeUInt32LE(flags, 12);
                hdr.writeBigUInt64LE(timestampMs, 16);
                sendPeerDrw(2, Buffer.concat([hdr, enc]));
              };
              sendMedia(
                missClientMod.CODEC.H265,
                1,
                123456n,
                Buffer.from([0, 0, 0, 1, 0x40, 0x01]),
              );
              sendMedia(
                missClientMod.CODEC.OPUS,
                0,
                123496n,
                Buffer.from([0x78, 0x56, 0x34]),
              );
            }
          }
        }
      }
    });

    try {
      const conn = await pppp.connectCs2Relay({
        p2pId: "C700CM-123456-ABCDE",
        servers: ["192.0.2.10"],
        timeoutMs: 4000,
        discoverLocalIp: async () => "127.0.0.1",
        createSocket: () => {
          const sock = dgram.createSocket("udp4");
          sockets.push(sock);
          const origSend = sock.send.bind(sock);
          sock.send = ((...args: unknown[]) => {
            const next = [...args];
            if (next[1] === pppp.SERVER_PORT || next[1] === pppp.RELAY_PORT) {
              next[1] = dirRelay.port;
            }
            if (next[2] === "192.0.2.10") {
              next[2] = "127.0.0.1";
            }
            return (origSend as (...params: unknown[]) => unknown)(...next);
          }) as typeof sock.send;
          return sock;
        },
      });

      const miss = missClientMod.createMissClient({
        conn,
        sessionKey: clientSessionKey,
      });
      const authText = await miss.authenticate({
        clientPublicHex: clientKeys.publicHex,
        signHex: "deadbeef",
        timeoutMs: 3000,
      });
      expect(authText).toContain("success");
      expect(observed.authCommand?.public_key).toBe(clientKeys.publicHex);

      miss.startVideo({ quality: 1, audio: true });
      miss.motor("up");

      const firstVideo = await miss.nextMedia(2000);
      const firstAudio = await miss.nextMedia(2000);
      expect(firstVideo).toMatchObject({
        codecId: missClientMod.CODEC.H265,
        isVideo: true,
        isKeyframe: true,
        timestampMs: 123456,
      });
      expect(firstVideo?.payload).toEqual(
        Buffer.from([0, 0, 0, 1, 0x40, 0x01]),
      );
      expect(firstAudio).toMatchObject({
        codecId: missClientMod.CODEC.OPUS,
        isVideo: false,
        timestampMs: 123496,
      });

      miss.close();
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(observed.missSetupReplies).toHaveLength(1);
      expect(observed.missSetupReplies[0]?.[1]).toBe(0x02);
      expect(observed.aliveAcks).toBeGreaterThanOrEqual(1);
      expect(observed.drwAcks).toBeGreaterThanOrEqual(2);
      expect(observed.closeFrames).toBeGreaterThanOrEqual(1);
      expect(observed.decryptedCommands).toContainEqual({
        cmd: missClientMod.CMD.VIDEO_START,
        json: JSON.stringify({ videoquality: 1, enableaudio: 1 }),
      });
      expect(observed.decryptedCommands).toContainEqual({
        cmd: missClientMod.CMD.AUDIO_START,
        json: "",
      });
      expect(observed.decryptedCommands).toContainEqual({
        cmd: missClientMod.CMD.MOTOR,
        json: JSON.stringify({ operation: 3 }),
      });
    } finally {
      for (const s of sockets) {
        try {
          s.close();
        } catch {
          // 忽略测试套接字清理错误
        }
      }
    }
  });
});

describe("米家摄像头：WebCodecs 前端播放器原语", () => {
  it("StreamPacketReader 支持任意 TCP 分块拆包、48 位时间戳与异常帧拦截", async () => {
    const camMod = await loadPluginModule<CameraStreamModule>(
      "lib/camera-stream.js",
    );
    const playerMod =
      await loadPluginModule<WebPlayerModule>("lib/web-player.js");

    const ts = 1_764_321_999_123;
    const p1 = camMod.encodeStreamPacket({
      kind: camMod.STREAM_KIND.INFO,
      payload: Buffer.from(JSON.stringify({ stage: "live" })),
    });
    const p2 = camMod.encodeStreamPacket({
      kind: camMod.STREAM_KIND.VIDEO,
      codecId: playerMod.CODEC.H265,
      flags: 1,
      timestampMs: ts,
      payload: Buffer.from([1, 2, 3, 4, 5]),
    });
    const combined = Buffer.concat([p1, p2]);
    const reader = new playerMod.StreamPacketReader();

    const parsed = [];
    for (let offset = 0; offset < combined.length; offset += 5) {
      parsed.push(...reader.push(combined.subarray(offset, offset + 5)));
    }
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.kind).toBe(playerMod.STREAM_KIND.INFO);
    expect(parsed[1]).toMatchObject({
      kind: playerMod.STREAM_KIND.VIDEO,
      isKeyframe: true,
      codecId: playerMod.CODEC.H265,
      timestampMs: ts,
    });
    expect(Buffer.from(parsed[1]?.payload ?? [])).toEqual(
      Buffer.from([1, 2, 3, 4, 5]),
    );

    const badReader = new playerMod.StreamPacketReader();
    expect(() => badReader.push(new Uint8Array(16).fill(0x55))).toThrow("魔数");
  });

  it("splitAnnexBNalus、SPS codec 推导、VideoFrameAssembler 关键帧门控与 PCMA 解码", async () => {
    const playerMod =
      await loadPluginModule<WebPlayerModule>("lib/web-player.js");

    // 混合 4 字节与 3 字节 Annex-B 起始码（锁 i += 2 多 NALU 提取修复）
    const h264Sps = new Uint8Array([0x67, 0x64, 0x00, 0x28, 0xac]);
    const h264Pps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
    const h264Idr = new Uint8Array([0x65, 0x88, 0x84, 0x21]);
    const h264Delta = new Uint8Array([0x41, 0x9a, 0x01]);
    const annexB = new Uint8Array([
      0,
      0,
      0,
      1,
      ...h264Sps,
      0,
      0,
      1,
      ...h264Pps,
      0,
      0,
      0,
      1,
      ...h264Idr,
    ]);
    const nalus = playerMod.splitAnnexBNalus(annexB);
    expect(nalus.map((n) => Array.from(n))).toEqual([
      Array.from(h264Sps),
      Array.from(h264Pps),
      Array.from(h264Idr),
    ]);
    expect(playerMod.h264CodecFromSps(h264Sps)).toBe("avc1.640028");

    // H.265 Main profile Tier Low Level 93 (3.1) -> hev1.1.6.L93.B0
    const hevcSps = new Uint8Array([
      0x42, 0x01, 0x01, 0x01, 0x60, 0x00, 0x00, 0x00, 0xb0, 0, 0, 0, 0, 0, 93,
    ]);
    expect(playerMod.hevcCodecFromSps(hevcSps)).toBe("hev1.1.6.L93.B0");

    const assembler = new playerMod.VideoFrameAssembler();
    // 首帧关键帧未到前应丢弃增量 P 帧
    expect(
      assembler.ingest(
        playerMod.CODEC.H264,
        false,
        new Uint8Array([0, 0, 0, 1, ...h264Delta]),
      ),
    ).toBeNull();
    // 缺 SPS/PPS 的孤立 IDR 同样丢弃
    expect(
      assembler.ingest(
        playerMod.CODEC.H264,
        true,
        new Uint8Array([0, 0, 0, 1, ...h264Idr]),
      ),
    ).toBeNull();
    // 含 SPS+PPS+IDR 的首个关键帧放行
    const first = assembler.ingest(playerMod.CODEC.H264, true, annexB);
    expect(first).toMatchObject({ codec: "avc1.640028", isKeyframe: true });
    // 后续缺参数集的 IDR 自动前置已缓存的 SPS/PPS
    const bareIdr = new Uint8Array([0, 0, 0, 1, ...h264Idr]);
    const nextKey = assembler.ingest(playerMod.CODEC.H264, true, bareIdr);
    expect(nextKey).not.toBeNull();
    expect((nextKey?.data.length ?? 0) > bareIdr.length).toBe(true);
    // 切换编码后清空旧参数集并重新等关键帧
    expect(
      assembler.ingest(
        playerMod.CODEC.H265,
        false,
        new Uint8Array([0, 0, 0, 1, 0x02, 0x01, 0xaa]),
      ),
    ).toBeNull();

    const pcm = playerMod.decodePcmaToFloat32(
      new Uint8Array([0xd5, 0x55, 0x2a]),
    );
    expect(pcm).toHaveLength(3);
    for (const sample of pcm) {
      expect(sample).toBeGreaterThanOrEqual(-1);
      expect(sample).toBeLessThanOrEqual(1);
    }

    // 真实 ffmpeg 编码出的 HEVC / H.264 SPS 分辨率与裁剪窗解析回归（防止 Edge WebCodecs 默认 1280x720 裁剪）
    const fromHex = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
    const realHevc2960Sps = fromHex(
      "4201010408000003009fa8000003000096a00172200689f265ba924caf016808000003000800000300c840",
    );
    const realHevc720Sps = fromHex(
      "4201010408000003009fa800000300005da00280802d165ba924caf016808000003008000000c84",
    );
    const realHevc1080Sps = fromHex(
      "4201010408000003009fa8000003000078a003c08010e596ea4932bc05a02000000300200000030321",
    );
    expect(playerMod.hevcDimensionsFromSps(realHevc2960Sps)).toEqual({
      width: 2960,
      height: 1666,
    });
    expect(playerMod.hevcDimensionsFromSps(realHevc1080Sps)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(playerMod.hevcDimensionsFromSps(realHevc720Sps)).toEqual({
      width: 1280,
      height: 720,
    });
    expect(
      playerMod.hevcDimensionsFromSps(new Uint8Array([0x42, 0x01])),
    ).toBeNull();

    const realH2642960Sps = fromHex(
      "67641032acb805c81a7f1180880000030008000003019020",
    );
    const realH2641080Sps = fromHex(
      "67641028acb80f0044fcb80880000003008000001902",
    );
    const realH264720Sps = fromHex(
      "6764101facb80a00b760220000030002000003006408",
    );
    expect(playerMod.h264DimensionsFromSps(realH2642960Sps)).toEqual({
      width: 2960,
      height: 1666,
    });
    expect(playerMod.h264DimensionsFromSps(realH2641080Sps)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(playerMod.h264DimensionsFromSps(realH264720Sps)).toEqual({
      width: 1280,
      height: 720,
    });
    expect(
      playerMod.h264DimensionsFromSps(new Uint8Array([0x67, 0x64])),
    ).toBeNull();

    // 分辨率切换（例如 720p -> 2960x1666）：assembler 更新宽高并清空 configuredCodec
    const hevcAssembler = new playerMod.VideoFrameAssembler();
    const hevcVps = new Uint8Array([0x40, 0x01, 0x0c, 0x01]);
    const hevcPps = new Uint8Array([0x44, 0x01, 0xc1]);
    const hevcIdr = new Uint8Array([0x26, 0x01, 0xaf]);
    const frame720 = hevcAssembler.ingest(
      playerMod.CODEC.H265,
      true,
      new Uint8Array([
        0,
        0,
        0,
        1,
        ...hevcVps,
        0,
        0,
        0,
        1,
        ...realHevc720Sps,
        0,
        0,
        0,
        1,
        ...hevcPps,
        0,
        0,
        0,
        1,
        ...hevcIdr,
      ]),
    );
    expect(frame720).toMatchObject({
      width: 1280,
      height: 720,
      isKeyframe: true,
    });
    hevcAssembler.configuredCodec = frame720?.codec ?? null;

    const frame2960 = hevcAssembler.ingest(
      playerMod.CODEC.H265,
      true,
      new Uint8Array([
        0,
        0,
        0,
        1,
        ...hevcVps,
        0,
        0,
        0,
        1,
        ...realHevc2960Sps,
        0,
        0,
        0,
        1,
        ...hevcPps,
        0,
        0,
        0,
        1,
        ...hevcIdr,
      ]),
    );
    expect(frame2960).toMatchObject({
      width: 2960,
      height: 1666,
      isKeyframe: true,
    });
    expect(hevcAssembler.configuredCodec).toBeNull();
  });
});

describe("米家摄像头：能力识别、流管理器与插件路由", () => {
  const C700_SPEC = {
    services: [
      {
        iid: 2,
        type: "urn:miot-spec-v2:service:camera-control:0000782F:chuangmi-81ac1:1",
        properties: [
          {
            iid: 1,
            type: "urn:miot-spec-v2:property:on:00000006:chuangmi-81ac1:1",
            access: ["read", "write"],
          },
        ],
      },
      {
        iid: 9,
        type: "urn:miot-spec-v2:service:p2p-stream:00007881:chuangmi-81ac1:1",
        properties: [],
      },
    ],
  };

  it("describeCameraCapability 按 p2p-stream 与型号后缀精确判定摄像机与云台能力", async () => {
    const modelMod = await loadPluginModule<DeviceModelModule>(
      "lib/device-model.js",
    );
    expect(
      modelMod.describeCameraCapability(C700_SPEC, "chuangmi.camera.81ac1"),
    ).toEqual({ isCamera: true, hasPtz: true });
    expect(
      modelMod.describeCameraCapability(
        {
          services: [
            {
              iid: 9,
              type: "urn:miot-spec-v2:service:p2p-stream:00007881:test:1",
              properties: [],
            },
            {
              iid: 2,
              type: "urn:miot-spec-v2:service:camera-control:0000782F:test:1",
              properties: [
                {
                  iid: 5,
                  type: "urn:miot-spec-v2:property:ptz-camera:00000066:test:1",
                },
              ],
            },
          ],
        },
        "custom.cam.v1",
      ),
    ).toEqual({ isCamera: true, hasPtz: true });
    expect(
      modelMod.describeCameraCapability(
        {
          services: [
            {
              iid: 2,
              type: "urn:miot-spec-v2:service:light:00007802:test:1",
              properties: [],
            },
          ],
        },
        "test.light",
      ),
    ).toEqual({ isCamera: false, hasPtz: false });
  });

  it("createCameraManager 支持开流、同台抢占、实时调画质/音频、云台、超时报错与按实例清理", async () => {
    const camMod = await loadPluginModule<CameraStreamModule>(
      "lib/camera-stream.js",
    );
    const playerMod =
      await loadPluginModule<WebPlayerModule>("lib/web-player.js");
    const cryptoMod =
      await loadPluginModule<MissCryptoModule>("lib/miss-crypto.js");
    const pppp = await loadPluginModule<PpppModule>("lib/pppp.js");
    expect(typeof pppp.decodeInitString).toBe("function");

    // 与 encodeInitString 一致的合法偶数长度 init_string（对应 192.0.2.10）
    const initLut = Buffer.from(
      "4959433db5bf6da347534f6165e371e9677f02030badb3892b2f35c16b8b95" +
        "9711e5a70deff1050783fb9d3bc5c713171d1f2529d3df",
      "hex",
    );
    const encodeServerList = (plain: string) => {
      const src = Buffer.from(plain, "ascii");
      let running = 0x39;
      let out = "";
      for (let i = 0; i < src.length; i += 1) {
        const b = running ^ (initLut[i % initLut.length] ?? 0) ^ (src[i] ?? 0);
        running ^= src[i] ?? 0;
        out +=
          String.fromCharCode(65 + (b >> 4)) +
          String.fromCharCode(65 + (b & 0x0f));
      }
      return out;
    };

    const actions: Array<{ id: number; type: string; arg?: unknown }> = [];
    let sessionSeq = 0;
    const manager = camMod.createCameraManager({
      firstFrameTimeoutMs: 120,
      client: {
        async getMissVendor(_session, { did }) {
          if (did === "tutk-cam") return { vendor: 1 };
          return {
            vendor: {
              vendor: 4,
              vendor_params: {
                p2p_id: "C700CM-123456-ABCDE",
                init_string: `${encodeServerList("192.0.2.10")}:0`,
              },
            },
            public_key: cryptoMod.generateKeyPair().publicHex,
            sign: "deadbeef",
          };
        },
      },
      connectRelay: async () =>
        ({}) as InstanceType<PpppModule["PpppConnection"]>,
      createMiss: () => {
        const id = ++sessionSeq;
        let sentFrame = false;
        return {
          async authenticate() {
            return '{"result":"success"}';
          },
          startVideo(opts) {
            actions.push({ id, type: "startVideo", arg: opts });
          },
          setAudio(enabled) {
            actions.push({ id, type: "setAudio", arg: enabled });
          },
          stopVideo() {
            actions.push({ id, type: "stopVideo" });
          },
          motor(dir) {
            if (
              dir !== "left" &&
              dir !== "right" &&
              dir !== "up" &&
              dir !== "down"
            ) {
              throw new Error(`不支持的云台方向：${String(dir)}`);
            }
            actions.push({ id, type: "motor", arg: dir });
          },
          async nextMedia() {
            if (id === 3) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              return null;
            }
            if (!sentFrame) {
              sentFrame = true;
              return {
                codecId: 5,
                sequence: 1,
                flags: 1,
                isKeyframe: true,
                isVideo: true,
                timestampMs: 42,
                payload: Buffer.from([0, 0, 0, 1, 0x26, 0x01]),
              };
            }
            await new Promise((resolve) => setTimeout(resolve, 40));
            return null;
          },
          close() {
            actions.push({ id, type: "close" });
          },
        };
      },
    });

    await expect(
      manager.openStream({
        instanceId: "inst-1",
        session: {},
        did: "tutk-cam",
      }),
    ).rejects.toMatchObject({ status: 422, code: "vendor_unsupported" });

    // 会话 1 出画 + 动态调清晰度与音频 + 云台
    const s1 = await manager.openStream({
      instanceId: "inst-1",
      session: {},
      did: "c700-1",
      quality: 2,
      audio: false,
    });
    const reader = new playerMod.StreamPacketReader();
    const gotPackets: Array<{ kind: number; payload: Uint8Array }> = [];
    s1.stream.on("data", (chunk: Buffer) => {
      gotPackets.push(...reader.push(chunk));
    });
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 2000;
      const timer = setInterval(() => {
        if (gotPackets.some((p) => p.kind === camMod.STREAM_KIND.VIDEO)) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(timer);
          reject(new Error("超时未收到测试视频帧"));
        }
      }, 15);
    });

    expect(
      manager.controlActive({
        instanceId: "inst-1",
        did: "c700-1",
        quality: 1,
        audio: true,
      }),
    ).toEqual({ ok: true, quality: 1, audio: true });
    expect(
      manager.movePtz({
        instanceId: "inst-1",
        did: "c700-1",
        direction: "left",
      }),
    ).toEqual({ ok: true, direction: "left" });
    expect(() =>
      manager.controlActive({
        instanceId: "inst-1",
        did: "c700-1",
        quality: 9,
      }),
    ).toThrow("画质档位");
    expect(() =>
      manager.movePtz({
        instanceId: "inst-1",
        did: "c700-1",
        direction: "diagonal",
      }),
    ).toThrow("云台方向");

    // 另一实例会话不被清理、同实例同台开启会抢占并停止旧会话
    const s2 = await manager.openStream({
      instanceId: "inst-2",
      session: {},
      did: "c700-1",
    });
    expect(manager.activeCount()).toBe(2);

    // 会话 3 同一实例开同台，抢占会话 1 且自身在 firstFrameTimeoutMs=120ms 超时写错误帧
    const s3 = await manager.openStream({
      instanceId: "inst-1",
      session: {},
      did: "c700-1",
    });
    expect(actions.some((a) => a.id === 1 && a.type === "stopVideo")).toBe(
      true,
    );
    const s3Reader = new playerMod.StreamPacketReader();
    const s3Packets: Array<{ kind: number; payload: Uint8Array }> = [];
    await new Promise<void>((resolve) => {
      s3.stream.on("data", (chunk: Buffer) => {
        s3Packets.push(...s3Reader.push(chunk));
      });
      s3.stream.once("end", resolve);
    });
    const errPkt = s3Packets.find((p) => p.kind === camMod.STREAM_KIND.ERROR);
    expect(errPkt).toBeDefined();
    expect(Buffer.from(errPkt?.payload ?? []).toString("utf8")).toContain(
      "超时未返回视频帧",
    );

    // inst-2 仍活跃，disposeAll 清理干净
    expect(manager.activeCount()).toBe(1);
    s2.dispose();
    expect(manager.activeCount()).toBe(0);
  });

  it("已安装插件经路由暴露摄像头能力标识并正确处理流/控制/云台鉴权与错误边界", async () => {
    const micloud = await loadPluginModule<MicloudModule>("lib/micloud.js");
    const { service } = installPlugin(micloud, {
      pollPendingFirst: false,
      extraDevices: [
        {
          did: "cam-c700",
          name: "客厅摄像机 C700",
          model: "chuangmi.camera.81ac1",
          isOnline: true,
        },
      ],
      extraSpecs: {
        "chuangmi.camera.81ac1": {
          type: "urn:miot-spec-v2:device:camera:0000A01C:chuangmi-81ac1:5",
          spec: C700_SPEC,
        },
      },
      missVendorHandler: () => ({ vendor: 1 }),
    });
    const { installed } = await service.install({
      url: path.join(MIHOME_DIR),
      allowLifecycleScripts: false,
    });

    const unauth = await dispatch(service, installed.id, {
      path: "camera/stream",
      query: { did: "cam-c700" },
      instanceId: INSTANCE_ID,
      isAuthenticated: false,
    });
    expect(unauth?.status).toBe(401);

    const qr = await dispatch(service, installed.id, {
      path: "login/qr",
      instanceId: INSTANCE_ID,
    });
    await dispatch(service, installed.id, {
      path: "login/poll",
      query: { sessionId: bodyOf<{ sessionId: string }>(qr).sessionId },
      instanceId: INSTANCE_ID,
    });

    const listed = await dispatch(service, installed.id, {
      path: "devices",
      instanceId: INSTANCE_ID,
    });
    const devs = bodyOf<{ devices: Array<Record<string, unknown>> }>(
      listed,
    ).devices;
    expect(devs.find((d) => d.did === "cam-c700")).toMatchObject({
      isCamera: true,
      hasPtz: true,
    });
    expect(devs.find((d) => d.did === "d1")).toMatchObject({
      isCamera: false,
      hasPtz: false,
    });

    const missingDid = await dispatch(service, installed.id, {
      path: "camera/stream",
      query: {},
      instanceId: INSTANCE_ID,
    });
    expect(missingDid?.status).toBe(400);

    const unsupportedVendor = await dispatch(service, installed.id, {
      path: "camera/stream",
      query: { did: "cam-c700" },
      instanceId: INSTANCE_ID,
    });
    expect(unsupportedVendor?.status).toBe(422);
    expect(unsupportedVendor?.body).toMatchObject({
      code: "vendor_unsupported",
    });

    const inactiveControl = await dispatch(service, installed.id, {
      method: "POST",
      path: "camera/control",
      body: { did: "cam-c700", quality: 1 },
      instanceId: INSTANCE_ID,
    });
    expect(inactiveControl?.status).toBe(409);

    const inactivePtz = await dispatch(service, installed.id, {
      method: "POST",
      path: "camera/ptz",
      body: { did: "cam-c700", direction: "left" },
      instanceId: INSTANCE_ID,
    });
    expect(inactivePtz?.status).toBe(409);
  });
});
