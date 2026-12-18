import {
  type WorkOfficeTool,
  type WorkOfficeToolInstallStatus,
  type WorkOfficeToolsResponse,
  workOfficeToolsResponseSchema,
} from "@kenfutwork/shared";
import { useCallback, useEffect, useState } from "react";
import { surfaceFetch, surfaceJson } from "./surfaceApi";

/** 安装进行中轮询间隔；一次性常量，与编辑器安装轮询同口径。 */
const INSTALL_POLL_MS = 2000;

function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`;
}

/** 解析办公工具清单；服务端返回与接口定义不符时按读取失败处理。 */
function parseOfficeTools(payload: unknown): WorkOfficeToolsResponse {
  const parsed = workOfficeToolsResponseSchema.safeParse(payload);
  if (!parsed.success) throw new Error("办公工具清单无法识别");
  return parsed.data;
}

/**
 * Work 引擎信息页的「办公工具」区：qpdf / Pandoc / Poppler / LibreOffice 的内置副本。
 * 每个工具一行，如实显示安装状态、版本与占用；装好后可以切换 Agent 用内置副本
 * 还是电脑上已安装的那一份，也可以删除。当前平台没有提供下载的工具只显示事实。
 */
export function WorkOfficeToolsSection({ active }: { active: boolean }) {
  const [data, setData] = useState<WorkOfficeToolsResponse | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (initial: boolean) => {
    try {
      setData(
        parseOfficeTools(
          await surfaceJson<unknown>("/api/work/host/office-tools"),
        ),
      );
      setNotice(null);
    } catch (error) {
      // 自动首载失败静默：引擎探针失败时页面顶部已给出可读原因
      if (!initial)
        setNotice(error instanceof Error ? error.message : "读取办公工具失败");
    }
  }, []);
  useEffect(() => {
    if (active) void load(true);
  }, [active, load]);

  const installing = Object.values(data?.install ?? {}).some(
    (snapshot) => snapshot.state === "installing",
  );
  useEffect(() => {
    if (!active || !installing) return;
    const timer = window.setInterval(() => void load(false), INSTALL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, installing, load]);

  const install = async (toolId: string) => {
    setBusy(toolId);
    try {
      const response = await surfaceFetch(
        `/api/work/host/office-tools/${encodeURIComponent(toolId)}/install`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error(await failureMessage(response));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "发起安装失败");
    } finally {
      setBusy(null);
    }
    void load(false);
  };

  const remove = async (toolId: string) => {
    setBusy(toolId);
    try {
      const response = await surfaceFetch(
        `/api/work/host/office-tools/${encodeURIComponent(toolId)}`,
        { method: "DELETE" },
      );
      if (!response.ok) throw new Error(await failureMessage(response));
      setData(parseOfficeTools(await response.json()));
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "删除失败");
    } finally {
      setBusy(null);
    }
  };

  const setPreferBundled = async (toolId: string, preferBundled: boolean) => {
    setBusy(toolId);
    try {
      const response = await surfaceFetch(
        "/api/work/host/office-tools/preferences",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            preferBundled: { [toolId]: preferBundled },
          }),
        },
      );
      if (!response.ok) throw new Error(await failureMessage(response));
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(null);
    }
    void load(false);
  };

  const tools = data?.tools ?? [];
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-border bg-card text-sm">
      <div className="grid grid-cols-[1fr_210px] items-center gap-3 border-b border-border px-4 py-2 text-xs text-foreground-subtle">
        <span className="text-center">办公工具</span>
        <span className="text-center">内置副本</span>
      </div>
      {tools.length === 0 ? (
        <p className="px-4 py-3 text-center text-xs text-foreground-subtle">
          读取中
        </p>
      ) : (
        tools.map((tool, index) => (
          <OfficeToolRow
            key={tool.id}
            tool={tool}
            className={
              index === tools.length - 1 ? "" : "border-b border-border"
            }
            snapshot={data?.install[tool.id] ?? { state: "idle", logTail: [] }}
            busy={busy === tool.id}
            onInstall={() => void install(tool.id)}
            onRemove={() => void remove(tool.id)}
            onPreferBundled={(next) => void setPreferBundled(tool.id, next)}
          />
        ))
      )}
      {notice ? (
        <p className="border-t border-border px-4 py-2 text-xs text-destructive">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

async function failureMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  return body.error?.message ?? `HTTP ${response.status}`;
}

function OfficeToolRow({
  tool,
  snapshot,
  busy,
  className,
  onInstall,
  onRemove,
  onPreferBundled,
}: {
  tool: WorkOfficeTool;
  snapshot: WorkOfficeToolInstallStatus;
  busy: boolean;
  className: string;
  onInstall: () => void;
  onRemove: () => void;
  onPreferBundled: (next: boolean) => void;
}) {
  const installMb = tool.pinned ? formatMb(tool.pinned.bytes) : null;
  return (
    <div
      className={`grid grid-cols-[1fr_210px] items-center gap-3 px-4 py-2.5 ${className}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className="truncate font-medium">{tool.title}</span>
          {snapshot.state === "installing" ? (
            <StatusBadge>安装中</StatusBadge>
          ) : tool.installed ? (
            <StatusBadge>已就绪</StatusBadge>
          ) : tool.pinned ? (
            <StatusBadge>未安装</StatusBadge>
          ) : (
            <StatusBadge>本平台未提供</StatusBadge>
          )}
          {!tool.installed && tool.systemAvailable ? (
            <StatusBadge>已安装于本机</StatusBadge>
          ) : null}
        </div>
        <p className="truncate text-center text-xs text-foreground-subtle">
          {tool.purpose}
          {tool.installed
            ? ` · 版本 ${tool.installedVersion ?? "—"} · 占用 ${formatMb(tool.diskBytes)}`
            : installMb
              ? ` · 下载 ${installMb}`
              : ""}
        </p>
        {snapshot.state === "installing" ? (
          <p className="truncate text-center text-xs text-foreground-subtle">
            {snapshot.receivedBytes !== undefined && snapshot.totalBytes
              ? `已下载 ${formatMb(snapshot.receivedBytes)} / ${formatMb(snapshot.totalBytes)}`
              : (snapshot.logTail.at(-1) ?? "安装中")}
          </p>
        ) : null}
        {snapshot.state === "error" ? (
          <p
            className="truncate text-center text-xs text-destructive"
            title={snapshot.error}
          >
            {snapshot.error}
          </p>
        ) : null}
      </div>
      <span className="flex shrink-0 items-center justify-center gap-2">
        {tool.installed ? (
          <>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground-subtle">
              <span>Agent 使用内置版本</span>
              <button
                type="button"
                role="switch"
                aria-checked={tool.preferBundled}
                aria-label={`Agent 使用内置版本 ${tool.title}`}
                disabled={busy}
                onClick={() => onPreferBundled(!tool.preferBundled)}
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                  tool.preferBundled ? "bg-primary" : "bg-muted-foreground/30"
                } ${busy ? "cursor-not-allowed opacity-50" : ""}`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-background transition-transform ${
                    tool.preferBundled ? "translate-x-4" : ""
                  }`}
                />
              </button>
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={onRemove}
              className="rounded-md border border-border px-2 py-1 text-xs text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-50"
            >
              删除
            </button>
          </>
        ) : tool.pinned ? (
          <button
            type="button"
            disabled={busy || snapshot.state === "installing"}
            onClick={onInstall}
            className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-foreground/30 disabled:opacity-50"
          >
            {snapshot.state === "error" ? "重试" : "安装"}
          </button>
        ) : null}
      </span>
    </div>
  );
}

function StatusBadge({ children }: { children: string }) {
  return (
    <span className="rounded-full bg-hover px-2 py-0.5 text-[11px] text-foreground-subtle">
      {children}
    </span>
  );
}
