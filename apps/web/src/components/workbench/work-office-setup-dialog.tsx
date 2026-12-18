"use client";

import {
  type WorkOfficeTool,
  type WorkOfficeToolId,
  type WorkOfficeToolsResponse,
  workOfficeToolsResponseSchema,
} from "@kenfutwork/shared";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { getServerBaseUrl } from "@/lib/env";
import { serverFetch } from "@/lib/local-access";

/** 安装进行中轮询间隔；一次性常量。 */
const INSTALL_POLL_MS = 2000;

/** 弹窗里可以勾选安装的工具；LibreOffice 跟随 office 引擎的选择。 */
const OPTIONAL_TOOLS: readonly WorkOfficeToolId[] = [
  "qpdf",
  "pandoc",
  "poppler",
];

type OfficeEngine = "bundled" | "system";
type Stage = "choose" | "installing" | "closed";

function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await serverFetch(`${getServerBaseUrl()}${path}`, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(body.error?.message ?? `HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

function patchJson(patch: Record<string, unknown>): Promise<unknown> {
  return requestJson("/api/work/host/office-tools/preferences", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/**
 * 安装 Work 插件后第一次进入时弹出：选 office 引擎（内置 LibreOffice，或使用电脑上
 * 已安装的 LibreOffice），并勾选要一并安装的内置工具。只问一次；之后在「Work 引擎」
 * 页的办公工具区随时可以再装、切换或删除。
 */
export function WorkOfficeSetupDialog({ enabled }: { enabled: boolean }) {
  const [data, setData] = useState<WorkOfficeToolsResponse | null>(null);
  const [stage, setStage] = useState<Stage>("choose");
  const [engine, setEngine] = useState<OfficeEngine>("bundled");
  const [selected, setSelected] = useState<
    Partial<Record<WorkOfficeToolId, boolean>>
  >({ qpdf: true, pandoc: true, poppler: true });
  const [installingIds, setInstallingIds] = useState<WorkOfficeToolId[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // 按接口定义校验返回：服务端没给出合规清单（例如版本不匹配）时不弹窗，
      // 首启提示属于附加引导，不能因为它让工作台起不来。
      const next = workOfficeToolsResponseSchema.safeParse(
        await requestJson<unknown>("/api/work/host/office-tools"),
      );
      if (next.success) setData(next.data);
    } catch {
      // 读取失败时留待下次再读：弹窗不凭空猜偏好，也不显示半截清单
    }
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  const libreoffice = data?.tools.find((tool) => tool.id === "libreoffice");
  const canBundle = Boolean(libreoffice?.pinned);
  // 当前平台没有提供 LibreOffice 下载时，只剩「使用已安装的」一个选项；
  // 清单还没读到时不做默认切换，避免把默认的「内置」误改掉。
  useEffect(() => {
    if (data && !canBundle) setEngine("system");
  }, [data, canBundle]);

  const installing =
    stage === "installing" &&
    Object.values(data?.install ?? {}).some(
      (snapshot) => snapshot.state === "installing",
    );
  useEffect(() => {
    if (!installing) return;
    const timer = window.setInterval(() => void load(), INSTALL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [installing, load]);

  if (!enabled || !data || stage === "closed") return null;
  if (data.preferences.setupDone && stage !== "installing") return null;

  const toolById = (id: WorkOfficeToolId): WorkOfficeTool | undefined =>
    data.tools.find((tool) => tool.id === id);

  const finish = async (
    patch: Record<string, unknown>,
    installIds: WorkOfficeToolId[],
  ) => {
    setNotice(null);
    try {
      await patchJson(patch);
      for (const toolId of installIds)
        await requestJson(`/api/work/host/office-tools/${toolId}/install`, {
          method: "POST",
        });
      await load();
      if (installIds.length > 0) {
        setInstallingIds(installIds);
        setStage("installing");
      } else setStage("closed");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "保存失败");
    }
  };

  const chosenTools: WorkOfficeToolId[] = [];
  if (engine === "bundled" && canBundle) chosenTools.push("libreoffice");
  for (const id of OPTIONAL_TOOLS) if (selected[id]) chosenTools.push(id);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && stage === "choose") void finish({ setupDone: true }, []);
      }}
    >
      <DialogContent
        className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (stage === "installing") event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (stage === "installing") event.preventDefault();
        }}
      >
        <div className="flex items-center gap-3 border-b px-5 py-3 pr-12">
          <DialogTitle className="text-base font-medium">
            {stage === "installing" ? "安装办公工具" : "选择 office 引擎"}
          </DialogTitle>
          {installing ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          ) : null}
        </div>

        {stage === "installing" ? (
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-5 text-sm">
            {installingIds.map((id) => {
              const tool = toolById(id);
              const snapshot = data.install[id] ?? {
                state: "idle",
                logTail: [],
              };
              return (
                <div
                  key={id}
                  className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                >
                  <span className="min-w-0 truncate">{tool?.title ?? id}</span>
                  <span
                    className={`shrink-0 text-xs ${
                      snapshot.state === "error"
                        ? "text-destructive"
                        : "text-muted-foreground"
                    }`}
                    title={snapshot.error ?? snapshot.logTail.at(-1)}
                  >
                    {tool?.installed
                      ? "已就绪"
                      : snapshot.state === "error"
                        ? snapshot.error
                        : snapshot.receivedBytes !== undefined &&
                            snapshot.totalBytes
                          ? `已下载 ${formatMb(snapshot.receivedBytes)} / ${formatMb(snapshot.totalBytes)}`
                          : (snapshot.logTail.at(-1) ?? "安装中")}
                  </span>
                </div>
              );
            })}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={installing}
                onClick={() => setStage("closed")}
                className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm">
            <div
              role="radiogroup"
              aria-label="office 引擎"
              className="space-y-2"
            >
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 ${
                  engine === "bundled" ? "border-primary" : "border-border"
                } ${canBundle ? "" : "cursor-not-allowed opacity-50"}`}
              >
                <input
                  type="radio"
                  name="office-engine"
                  disabled={!canBundle}
                  checked={engine === "bundled"}
                  onChange={() => setEngine("bundled")}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-medium">内置 LibreOffice</span>
                  <span className="block text-xs text-muted-foreground">
                    {libreoffice?.installed
                      ? "已就绪"
                      : libreoffice?.pinned
                        ? `下载 ${formatMb(libreoffice.pinned.bytes)}`
                        : "本平台未提供"}
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3">
                <input
                  type="radio"
                  name="office-engine"
                  checked={engine === "system"}
                  onChange={() => setEngine("system")}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-medium">
                    使用已安装的 LibreOffice
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {libreoffice?.systemAvailable ? "已检测到" : "未检测到"}
                  </span>
                </span>
              </label>
            </div>

            <div>
              <p className="mb-2 text-xs text-muted-foreground">同时安装</p>
              <div className="space-y-2">
                {OPTIONAL_TOOLS.map((id) => {
                  const tool = toolById(id);
                  if (!tool) return null;
                  const disabled = tool.installed || !tool.pinned;
                  return (
                    <label
                      key={id}
                      className={`flex items-center gap-2.5 rounded-lg border border-border p-3 ${
                        disabled ? "cursor-not-allowed opacity-50" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={tool.installed || Boolean(selected[id])}
                        disabled={disabled}
                        onChange={(event) =>
                          setSelected((current) => ({
                            ...current,
                            [id]: event.target.checked,
                          }))
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {tool.title}
                        <span className="ml-2 text-xs text-muted-foreground">
                          {tool.purpose}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {tool.installed
                          ? "已就绪"
                          : tool.pinned
                            ? `下载 ${formatMb(tool.pinned.bytes)}`
                            : "本平台未提供"}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {notice ? (
              <p className="text-xs text-destructive">{notice}</p>
            ) : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  void finish(
                    {
                      setupDone: true,
                      preferBundled: { libreoffice: engine === "bundled" },
                    },
                    chosenTools.filter((id) => !toolById(id)?.installed),
                  )
                }
                className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
              >
                安装所选
              </button>
              <button
                type="button"
                onClick={() => void finish({ setupDone: true }, [])}
                className="rounded-lg border border-border px-3.5 py-1.5 text-xs transition-colors hover:bg-accent"
              >
                暂不设置
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
