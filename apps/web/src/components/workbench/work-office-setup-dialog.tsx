"use client";

import {
  type WorkEditor,
  type WorkHostEditorsResponse,
  type WorkOfficeEngine,
  type WorkOfficeTool,
  type WorkOfficeToolId,
  type WorkOfficeToolInstallStatus,
  type WorkOfficeToolsResponse,
  workHostEditorsResponseSchema,
  workOfficeToolsResponseSchema,
} from "@kenfutwork/shared";
import { Checkbox } from "@kenfutwork/ui";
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

/** 内置 Office 编辑器（Work 引擎页登记的办公三件套，按需下载）与界面显示名。 */
const BUILTIN_EDITOR_IDS: readonly string[] = [
  "wordcraft",
  "gridcraft",
  "deckcraft",
];

/** 市场里登记的编辑器名；未收录的按仓库名首字母大写兜底。 */
const EDITOR_DISPLAY_NAME: Record<string, string> = {
  wordcraft: "WordCraft",
  gridcraft: "GridCraft",
  deckcraft: "DeckCraft",
};

type Stage = "choose" | "installing" | "closed";

interface InstallItem {
  kind: "tool" | "editor";
  id: string;
}

function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`;
}

function editorDisplayName(editor: WorkEditor): string {
  const known = EDITOR_DISPLAY_NAME[editor.id];
  if (known) return known;
  const name = editor.repo.replace(/\/+$/u, "").split("/").pop() ?? "";
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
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
 * 安装 Work 插件后第一次进入时弹出：选 office 引擎（内置 LibreOffice、使用电脑上
 * 已安装的 LibreOffice，或内置 Office 编辑器 WordCraft / GridCraft / DeckCraft），
 * 并勾选要一并安装的编辑器与内置工具。只问一次；之后在「Work 引擎」页的办公工具区
 * 随时可以再装、切换或删除。
 */
export function WorkOfficeSetupDialog({ enabled }: { enabled: boolean }) {
  const [data, setData] = useState<WorkOfficeToolsResponse | null>(null);
  const [editorsData, setEditorsData] =
    useState<WorkHostEditorsResponse | null>(null);
  const [stage, setStage] = useState<Stage>("choose");
  const [engine, setEngine] = useState<WorkOfficeEngine>("bundled-libreoffice");
  const [selected, setSelected] = useState<
    Partial<Record<WorkOfficeToolId, boolean>>
  >({ qpdf: true, pandoc: true, poppler: true });
  const [selectedEditors, setSelectedEditors] = useState<
    Partial<Record<string, boolean>>
  >({ wordcraft: true, gridcraft: true, deckcraft: true });
  const [queue, setQueue] = useState<InstallItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // 按接口定义校验返回：服务端没给出合规清单（例如版本不匹配）时不弹窗，
      // 首启提示属于附加引导，不能因为它让工作台起不来。
      const [tools, editors] = await Promise.all([
        requestJson<unknown>("/api/work/host/office-tools").then((payload) =>
          workOfficeToolsResponseSchema.safeParse(payload),
        ),
        requestJson<unknown>("/api/work/host/editors")
          .then((payload) => workHostEditorsResponseSchema.safeParse(payload))
          .catch(() => null),
      ]);
      if (tools.success) setData(tools.data);
      if (editors?.success) setEditorsData(editors.data);
    } catch {
      // 读取失败时留待下次再读：弹窗不凭空猜偏好，也不显示半截清单
    }
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  const libreoffice = data?.tools.find((tool) => tool.id === "libreoffice");
  const canBundle = Boolean(libreoffice?.pinned);
  const builtinEditors: WorkEditor[] =
    editorsData?.editors.filter((editor) =>
      BUILTIN_EDITOR_IDS.includes(editor.id),
    ) ?? [];
  const allEditorsInstalled =
    builtinEditors.length > 0 && builtinEditors.every((e) => e.installed);
  const editorsPendingBytes = builtinEditors
    .filter((editor) => !editor.installed && editor.pinned)
    .reduce((sum, editor) => sum + (editor.pinned?.bytes ?? 0), 0);
  // 当前平台没有提供 LibreOffice 下载时，默认落到「使用已安装的」；清单还没读到时
  // 不做默认切换，避免把默认的「内置」误改掉。
  useEffect(() => {
    if (data && !canBundle && engine === "bundled-libreoffice")
      setEngine("system-libreoffice");
  }, [data, canBundle, engine]);

  const toolInstalling = Object.values(data?.install ?? {}).some(
    (snapshot) => snapshot.state === "installing",
  );
  const editorInstalling = Object.values(editorsData?.install ?? {}).some(
    (snapshot) => snapshot.state === "installing",
  );
  const installing =
    stage === "installing" && (toolInstalling || editorInstalling);
  useEffect(() => {
    if (!installing) return;
    const timer = window.setInterval(() => void load(), INSTALL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [installing, load]);

  if (!enabled || !data || stage === "closed") return null;
  if (data.preferences.setupDone && stage !== "installing") return null;

  const toolById = (id: WorkOfficeToolId): WorkOfficeTool | undefined =>
    data.tools.find((tool) => tool.id === id);
  const editorById = (id: string): WorkEditor | undefined =>
    editorsData?.editors.find((editor) => editor.id === id);

  const statusLine = (item: InstallItem): string => {
    if (item.kind === "editor") {
      const editor = editorById(item.id);
      const snapshot = editorsData?.install[item.id] ?? {
        state: "idle",
        logTail: [],
      };
      if (editor?.installed) return "已就绪";
      if (snapshot.state === "error") return snapshot.error ?? "安装失败";
      return snapshot.logTail.at(-1) ?? "安装中";
    }
    const tool = toolById(item.id as WorkOfficeToolId);
    const snapshot: WorkOfficeToolInstallStatus = data.install[item.id] ?? {
      state: "idle",
      logTail: [],
    };
    if (tool?.installed) return "已就绪";
    if (snapshot.state === "error") return snapshot.error ?? "安装失败";
    if (snapshot.receivedBytes !== undefined && snapshot.totalBytes)
      return `已下载 ${formatMb(snapshot.receivedBytes)} / ${formatMb(snapshot.totalBytes)}`;
    return snapshot.logTail.at(-1) ?? "安装中";
  };

  const finish = async (
    patch: Record<string, unknown>,
    items: InstallItem[],
  ) => {
    setNotice(null);
    try {
      await patchJson(patch);
      for (const item of items) {
        const path =
          item.kind === "editor"
            ? `/api/work/host/editors/${encodeURIComponent(item.id)}/install`
            : `/api/work/host/office-tools/${encodeURIComponent(item.id)}/install`;
        await requestJson(path, { method: "POST" });
      }
      await load();
      if (items.length > 0) {
        setQueue(items);
        setStage("installing");
      } else setStage("closed");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "保存失败");
    }
  };

  const chosenTools: WorkOfficeToolId[] = [];
  if (engine === "bundled-libreoffice" && canBundle)
    chosenTools.push("libreoffice");
  for (const id of OPTIONAL_TOOLS) if (selected[id]) chosenTools.push(id);
  const chosenEditors: string[] =
    engine === "builtin-editors"
      ? builtinEditors
          .filter(
            (editor) =>
              !editor.installed && editor.pinned && selectedEditors[editor.id],
          )
          .map((editor) => editor.id)
      : [];
  const installQueue: InstallItem[] = [
    ...chosenEditors.map((id): InstallItem => ({ kind: "editor", id })),
    ...chosenTools
      .filter((id) => !toolById(id)?.installed)
      .map((id): InstallItem => ({ kind: "tool", id })),
  ];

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
            {queue.map((item) => {
              const editor =
                item.kind === "editor" ? editorById(item.id) : null;
              const tool =
                item.kind === "tool"
                  ? toolById(item.id as WorkOfficeToolId)
                  : null;
              const title = editor
                ? `${editor.title} ${editorDisplayName(editor)}`
                : (tool?.title ?? item.id);
              return (
                <div
                  key={`${item.kind}:${item.id}`}
                  className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                >
                  <span className="min-w-0 truncate">{title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {statusLine(item)}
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
                  engine === "bundled-libreoffice"
                    ? "border-primary"
                    : "border-border"
                } ${canBundle ? "" : "cursor-not-allowed opacity-50"}`}
              >
                <input
                  type="radio"
                  name="office-engine"
                  disabled={!canBundle}
                  checked={engine === "bundled-libreoffice"}
                  onChange={() => setEngine("bundled-libreoffice")}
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
                  checked={engine === "system-libreoffice"}
                  onChange={() => setEngine("system-libreoffice")}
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
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 ${
                  engine === "builtin-editors"
                    ? "border-primary"
                    : "border-border"
                } ${
                  builtinEditors.length === 0
                    ? "cursor-not-allowed opacity-50"
                    : ""
                }`}
              >
                <input
                  type="radio"
                  name="office-engine"
                  disabled={builtinEditors.length === 0}
                  checked={engine === "builtin-editors"}
                  onChange={() => setEngine("builtin-editors")}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block font-medium">内置 Office 编辑器</span>
                  <span className="block text-xs text-muted-foreground">
                    {builtinEditors.length === 0
                      ? "未接入"
                      : allEditorsInstalled
                        ? "已就绪"
                        : editorsPendingBytes > 0
                          ? `文档 表格 演示 · 下载 ${formatMb(editorsPendingBytes)}`
                          : "本平台未提供"}
                  </span>
                </span>
              </label>
            </div>

            <div>
              <p className="mb-2 text-xs text-muted-foreground">同时安装</p>
              <div className="space-y-2">
                {engine === "builtin-editors"
                  ? builtinEditors.map((editor) => {
                      const disabled = editor.installed || !editor.pinned;
                      return (
                        <label
                          key={editor.id}
                          htmlFor={`work-office-editor-${editor.id}`}
                          className={`flex items-center gap-2.5 rounded-lg border border-border p-3 ${
                            disabled ? "cursor-not-allowed opacity-50" : ""
                          }`}
                        >
                          <Checkbox
                            id={`work-office-editor-${editor.id}`}
                            checked={
                              editor.installed ||
                              Boolean(selectedEditors[editor.id])
                            }
                            disabled={disabled}
                            onCheckedChange={(v) =>
                              setSelectedEditors((current) => ({
                                ...current,
                                [editor.id]: v === true,
                              }))
                            }
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {editor.title}
                            <span className="ml-2 text-xs text-muted-foreground">
                              {editorDisplayName(editor)}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {editor.installed
                              ? "已就绪"
                              : editor.pinned
                                ? `下载 ${formatMb(editor.pinned.bytes)}`
                                : "本平台未提供"}
                          </span>
                        </label>
                      );
                    })
                  : null}
                {OPTIONAL_TOOLS.map((id) => {
                  const tool = toolById(id);
                  if (!tool) return null;
                  const disabled = tool.installed || !tool.pinned;
                  return (
                    <label
                      key={id}
                      htmlFor={`work-office-tool-${id}`}
                      className={`flex items-center gap-2.5 rounded-lg border border-border p-3 ${
                        disabled ? "cursor-not-allowed opacity-50" : ""
                      }`}
                    >
                      <Checkbox
                        id={`work-office-tool-${id}`}
                        checked={tool.installed || Boolean(selected[id])}
                        disabled={disabled}
                        onCheckedChange={(v) =>
                          setSelected((current) => ({
                            ...current,
                            [id]: v === true,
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
                      officeEngine: engine,
                      preferBundled: {
                        libreoffice: engine === "bundled-libreoffice",
                      },
                    },
                    installQueue,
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
