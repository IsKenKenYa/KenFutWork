import {
  type InstanceContext,
  instanceResponseSchema,
} from "@kenfutwork/shared";
import { dedupeRequest } from "./dedupe-request";
import { getServerBaseUrl } from "./env";

export const LOCAL_ACCESS_LOST_EVENT = "kenfutwork:local-access-lost";

export class LocalAccessError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LocalAccessError";
  }
}

export function bearerHeaders(token?: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 本机浏览器凭据由 HttpOnly cookie 持有，应用代码不读写令牌。 */
export async function serverFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const response = await fetch(input, { ...init, credentials: "include" });
  if (response.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_ACCESS_LOST_EVENT));
  }
  return response;
}

async function assertConnected(response: Response) {
  if (response.ok) return;
  const payload = await response.json().catch(() => null);
  throw new LocalAccessError(
    response.status,
    payload?.error?.message ?? `本机服务请求失败（HTTP ${response.status}）。`,
  );
}

export function loadLocalInstance(options?: {
  /** 可选聚合首包加载器：在 /workbench 路由把 /api/instance 与 /api/workbench/bootstrap 合并为单次往返。 */
  tryBootstrapInstance?: (
    redeemedTicket: boolean,
  ) => Promise<InstanceContext | null>;
}): Promise<InstanceContext> {
  return dedupeRequest("local-instance-bootstrap", () =>
    connectLocalInstance(options?.tryBootstrapInstance),
  );
}

function stripConnectFragment(): void {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (!fragment.has("connect")) return;
  fragment.delete("connect");
  const hash = fragment.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}${hash ? `#${hash}` : ""}`,
  );
}

async function connectLocalInstance(
  tryBootstrapInstance?: (
    redeemedTicket: boolean,
  ) => Promise<InstanceContext | null>,
): Promise<InstanceContext> {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const ticket = fragment.get("connect");
  let ticketError: LocalAccessError | null = null;
  let redeemedTicket = false;
  if (ticket) {
    const response = await fetch(
      `${getServerBaseUrl()}/api/local-access/connect`,
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket }),
      },
    );
    if (response.ok) {
      stripConnectFragment();
      redeemedTicket = true;
    } else {
      const payload = await response.json().catch(() => null);
      const error = new LocalAccessError(
        response.status,
        payload?.error?.message ??
          `本机服务请求失败（HTTP ${response.status}）。`,
      );
      // 票据已消费或过期（401）时立即清掉地址栏作废的 #connect=，避免点「重新连接」死循环，
      // 并继续检查浏览器是否已持有有效本机会话 Cookie；非 401（如 503）保留票据并直接报错。
      if (response.status === 401) {
        stripConnectFragment();
        ticketError = error;
      } else {
        throw error;
      }
    }
  }
  if (!ticketError && tryBootstrapInstance) {
    const bootstrapped = await tryBootstrapInstance(redeemedTicket).catch(
      () => null,
    );
    if (bootstrapped) return bootstrapped;
  }
  const response = await fetch(`${getServerBaseUrl()}/api/instance`, {
    credentials: "include",
  });
  if (!response.ok) {
    // 无有效 Cookie 时优先透出刚才的票据失效原因，不掩盖原始提示。
    if (response.status === 401 && ticketError) throw ticketError;
    await assertConnected(response);
  }
  return instanceResponseSchema.parse(await response.json());
}
