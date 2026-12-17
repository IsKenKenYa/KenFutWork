import { Buffer } from "node:buffer";
import { registerHooks } from "node:module";

const BLOCKED_NETWORK_MSG =
  "驱动沙箱进程已断网，请使用 host.request() 访问已确认的地址。";
const WORKER_URL = import.meta.url;
const sendIpc =
  typeof process.send === "function" ? process.send.bind(process) : null;
const onIpc = process.on.bind(process);

function denied() {
  throw new Error(BLOCKED_NETWORK_MSG);
}

let allowedDriverUrl = null;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      !allowedDriverUrl ||
      specifier !== allowedDriverUrl ||
      context.parentURL !== WORKER_URL
    ) {
      throw new Error(BLOCKED_NETWORK_MSG);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!allowedDriverUrl || url !== allowedDriverUrl) {
      throw new Error(BLOCKED_NETWORK_MSG);
    }
    return nextLoad(url, context);
  },
});

function lockDownProperty(target, key) {
  Object.defineProperty(target, key, {
    value: denied,
    configurable: false,
    writable: false,
  });
}

function blockDirectNetwork() {
  for (const key of [
    "getBuiltinModule",
    "binding",
    "_linkedBinding",
    "dlopen",
  ]) {
    lockDownProperty(process, key);
  }
  for (const key of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) {
    lockDownProperty(globalThis, key);
  }
}

blockDirectNetwork();

let driverModulePromise = null;
let rpcCounter = 0;
const pendingRpc = new Map();

function sendRpc(type, payload) {
  return new Promise((resolve, reject) => {
    if (!sendIpc) {
      reject(new Error("缺少宿主 IPC 通道，拒绝执行。"));
      return;
    }
    const requestId = `rpc-${++rpcCounter}`;
    pendingRpc.set(requestId, { resolve, reject });
    sendIpc({ type, requestId, ...payload });
  });
}

function createHostContext(initMeta) {
  const config = Object.freeze({ ...(initMeta.connectionValues ?? {}) });
  const secretSet = new Set(initMeta.secretKeys ?? []);
  return Object.freeze({
    config,
    hasSecret(key) {
      return secretSet.has(key);
    },
    async request(url, init = {}) {
      const response = await sendRpc("host_request", {
        url: String(url),
        init: {
          method: init?.method ?? "GET",
          headers: init?.headers ?? {},
          body: init?.body ?? undefined,
          auth: init?.auth ?? undefined,
          timeoutMs: init?.timeoutMs ?? undefined,
        },
      });
      const rawBytes = response.bodyBase64
        ? Buffer.from(response.bodyBase64, "base64")
        : Buffer.alloc(0);
      const headers = new Headers(response.headers ?? {});
      return {
        ok: Boolean(response.ok),
        status: Number(response.status ?? 0),
        statusText: String(response.statusText ?? ""),
        headers,
        async text() {
          return rawBytes.toString("utf8");
        },
        async json() {
          return JSON.parse(rawBytes.toString("utf8"));
        },
        async arrayBuffer() {
          return rawBytes.buffer.slice(
            rawBytes.byteOffset,
            rawBytes.byteOffset + rawBytes.byteLength,
          );
        },
      };
    },
    async readMaterial(materialId) {
      return sendRpc("read_material", { materialId: String(materialId) });
    },
  });
}

let hostContext = null;

onIpc("message", async (message) => {
  if (!message || typeof message !== "object") return;

  if (message.type === "rpc_response") {
    const entry = pendingRpc.get(message.requestId);
    if (!entry) return;
    pendingRpc.delete(message.requestId);
    if (message.ok) entry.resolve(message.result);
    else {
      const err = new Error(message.error?.message ?? "宿主代理调用失败。");
      if (message.error?.code) err.code = message.error.code;
      if (message.error?.status) err.status = message.error.status;
      entry.reject(err);
    }
    return;
  }

  if (message.type === "init") {
    if (driverModulePromise !== null) {
      sendIpc?.({
        type: "init_error",
        message: "驱动模块已初始化，禁止重复加载。",
      });
      return;
    }
    try {
      const encoded = Buffer.from(
        String(message.compiledCode ?? ""),
        "utf8",
      ).toString("base64");
      const driverUrl = `data:text/javascript;base64,${encoded}`;
      allowedDriverUrl = driverUrl;
      driverModulePromise = import(driverUrl);
      await driverModulePromise;
      allowedDriverUrl = null;
      hostContext = createHostContext(message);
      sendIpc?.({ type: "init_ok" });
    } catch (error) {
      allowedDriverUrl = null;
      sendIpc?.({
        type: "init_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (message.type === "invoke") {
    const { callId, method, arg } = message;
    try {
      if (!driverModulePromise || !hostContext) {
        throw new Error("驱动模块尚未初始化。");
      }
      const mod = await driverModulePromise;
      const fn = mod[method];
      if (typeof fn !== "function") {
        throw new Error(`驱动未导出方法 ${method}。`);
      }
      const value = await fn(arg, hostContext);
      sendIpc?.({ type: "invoke_result", callId, ok: true, value });
    } catch (error) {
      sendIpc?.({
        type: "invoke_result",
        callId,
        ok: false,
        error: {
          code:
            error &&
            typeof error === "object" &&
            "code" in error &&
            typeof error.code === "string"
              ? error.code
              : "driver_execution_error",
          message: error instanceof Error ? error.message : String(error),
          status:
            error &&
            typeof error === "object" &&
            "status" in error &&
            typeof error.status === "number"
              ? error.status
              : undefined,
        },
      });
    }
  }
});
