import type { ComputerUseControlStatusResponse } from "@kenfutwork/shared";
import { getSurfaceApiBase } from "../host/surfaceApi.js";

async function requestJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T | null> {
  try {
    const response = await fetch(`${getSurfaceApiBase()}${path}`, {
      ...init,
      credentials: "include",
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function fetchComputerUseControlStatus() {
  return requestJson<ComputerUseControlStatusResponse>(
    "/api/computer-use/control/status",
    { method: "GET" },
  );
}

export function pauseComputerUseControl(reason = "用户在界面暂停接管") {
  return requestJson<ComputerUseControlStatusResponse>(
    "/api/computer-use/control/pause",
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}

export function resumeComputerUseControl() {
  return requestJson<ComputerUseControlStatusResponse>(
    "/api/computer-use/control/resume",
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export function cancelComputerUseControl(reason = "用户在界面停止桌面控制") {
  return requestJson<{
    cancelled?: boolean;
    state?: ComputerUseControlStatusResponse;
  }>("/api/computer-use/control/cancel", {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}
