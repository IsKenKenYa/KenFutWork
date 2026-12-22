import { useRef, useState, type KeyboardEvent } from "react";
import { FileArchive, Loader2, Plus } from "lucide-react";
import { Button } from "@zui/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import {
  isSamePluginSource,
  type PluginSourceSelection,
} from "@zui/host/usePluginSourceInstallation.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { isImeComposingKeyEvent } from "@zui/lib/imeComposition.js";

export type PluginSourceDialogMode = "marketplace" | "url" | "zip";

/**
 * 插件来源对话框：添加市场源、从 URL（GitHub 仓库）安装插件、从本地压缩包安装插件。
 *
 * URL 与压缩包都先「检查」再「安装」；安装前必须看到匹配来源的兼容结果。
 * 压缩包支持 ZIP、TAR、TAR.GZ、TAR.BR、TAR.ZST 等格式。
 * 失败保留输入与弹层，便于按上方错误修正后重试。
 */
export function AddMarketplaceSourceDialog({
  open,
  onOpenChange,
  onAddMarketplace,
  operationId,
  error,
  mode = "marketplace",
  unavailable = false,
  inspection,
  inspecting = false,
  installing = false,
  onInspectSource,
  onInstallSource,
  onSourceChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAddMarketplace: (source: string) => Promise<boolean>;
  operationId: string | null;
  error?: string | null;
  mode?: PluginSourceDialogMode;
  unavailable?: boolean;
  inspection?: {
    selection: PluginSourceSelection;
    name: string;
    compatible: boolean;
    messages: string[];
  } | null;
  inspecting?: boolean;
  installing?: boolean;
  onInspectSource?: (selection: PluginSourceSelection) => void;
  onInstallSource?: (selection: PluginSourceSelection) => Promise<boolean>;
  onSourceChange?: () => void;
}) {
  const { intl } = useZCodeIntl();
  const [source, setSource] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const trimmedSource = source.trim();
  const selection: PluginSourceSelection | null =
    mode === "url"
      ? trimmedSource
        ? { kind: "url", url: trimmedSource }
        : null
      : mode === "zip"
        ? file
          ? { kind: "zip", file }
          : null
        : null;
  const adding =
    installing ||
    (mode === "marketplace" && operationId === `marketplace:add:${trimmedSource}`);
  const activeInspection =
    selection && inspection && isSamePluginSource(inspection.selection, selection)
      ? inspection
      : null;
  const canSubmit =
    !unavailable &&
    !adding &&
    !inspecting &&
    (mode === "marketplace"
      ? trimmedSource.length > 0
      : Boolean(selection && activeInspection?.compatible));
  // 本地输入法 composition 态：部分平台 isComposing 会提前翻 false，靠 ref 兜底，避免候选确认误触发添加。
  const compositionActiveRef = useRef(false);
  // 防重复提交：Enter 与点击共用，避免 store 回写前的窗口里重复发起同一来源的安装或添加。
  const pendingRef = useRef(false);
  const episodeRef = useRef({ open, version: 0 });
  if (episodeRef.current.open !== open) {
    episodeRef.current = { open, version: episodeRef.current.version + 1 };
    pendingRef.current = false;
  }

  const handleSubmit = async () => {
    if (!canSubmit || pendingRef.current) return;
    const episode = episodeRef.current.version;
    pendingRef.current = true;
    try {
      const added =
        mode === "marketplace"
          ? await onAddMarketplace(trimmedSource)
          : selection
            ? ((await onInstallSource?.(selection)) ?? false)
            : false;
      // 失败时保留输入、文件与弹层，让用户结合上方错误提示修正来源后重试。
      if (added && episode === episodeRef.current.version && episodeRef.current.open) {
        if (mode === "zip") setFile(null);
        else setSource("");
        onOpenChange(false);
      }
    } finally {
      if (episode === episodeRef.current.version) pendingRef.current = false;
    }
  };

  const handleInspect = () => {
    if (!selection || adding || inspecting) return;
    onInspectSource?.(selection);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    if (
      isImeComposingKeyEvent({
        compositionActive: compositionActiveRef.current,
        nativeEvent: event.nativeEvent,
      })
    ) {
      return;
    }
    event.preventDefault();
    if (mode === "marketplace" || activeInspection?.compatible) {
      void handleSubmit();
    }
  };

  const title =
    mode === "url"
      ? "从 URL 安装插件"
      : mode === "zip"
        ? "从压缩包安装插件"
        : intl.formatMessage({ id: "settings.plugins.marketplaces.add" });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="plugin-store-add-source-dialog"
        className="w-[min(640px,calc(100vw-2rem))] max-w-none"
      >
        <DialogTitle className="text-ui-lg font-medium text-foreground">
          {title}
        </DialogTitle>
        {unavailable ? (
          <p role="status" className="text-ui-base text-foreground-subtle">
            外部市场源未接入
          </p>
        ) : null}
        {error ? (
          <div
            className="max-h-[min(240px,40vh)] min-w-0 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base whitespace-pre-wrap break-words text-destructive"
            data-testid="plugin-store-add-source-error"
            role="alert"
          >
            {error}
          </div>
        ) : null}
        {mode === "zip" ? (
          <div className="flex min-w-0 items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.tar,.tar.gz,.tgz,.tar.br,.tbr,.tar.zst,.tzst,application/zip,application/x-zip-compressed,application/x-tar,application/gzip,application/x-gzip,application/zstd,application/x-zstd,application/octet-stream"
              className="sr-only"
              data-testid="plugin-store-add-source-file-input"
              onChange={(event) => {
                const next = event.target.files?.[0] ?? null;
                setFile(next);
                onSourceChange?.();
                // 允许失败后再次选择同一个文件，不因 input 值未变而漏掉 change。
                event.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={unavailable || adding}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileArchive data-icon="inline-start" aria-hidden="true" />
              选择压缩包
            </Button>
            <span
              data-testid="plugin-store-add-source-file-name"
              className="min-w-0 truncate text-ui-base text-foreground-subtle"
            >
              {file ? file.name : "未选择压缩包"}
            </span>
          </div>
        ) : (
          <Input
            type="text"
            data-testid="plugin-store-add-source-input"
            size="lg"
            autoFocus
            aria-label={
              mode === "url"
                ? "GitHub 仓库链接"
                : intl.formatMessage({
                    id: "settings.plugins.marketplaces.source",
                  })
            }
            value={source}
            disabled={unavailable || adding}
            onChange={(event) => {
              setSource(event.target.value);
              onSourceChange?.();
            }}
            onCompositionStart={() => {
              compositionActiveRef.current = true;
            }}
            onCompositionEnd={() => {
              compositionActiveRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              mode === "url"
                ? "https://github.com/owner/repo"
                : intl.formatMessage({
                    id: "settings.plugins.marketplaces.source",
                  })
            }
          />
        )}
        {mode !== "marketplace" && activeInspection ? (
          <div role="status" className="text-ui-base text-foreground-subtle">
            <span>{activeInspection.name}</span>
            <span>
              {" · "}
              {activeInspection.compatible ? "兼容" : "不兼容"}
            </span>
            {activeInspection.messages.map((message, index) => (
              <p key={`${index}:${message}`}>{message}</p>
            ))}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          {mode !== "marketplace" ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={unavailable || !selection || adding || inspecting}
              onClick={handleInspect}
            >
              {inspecting ? (
                <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />
              ) : null}
              检查
            </Button>
          ) : null}
          <Button
            type="button"
            data-testid="plugin-store-add-source-submit"
            variant="default"
            size="lg"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {adding ? (
              <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />
            ) : (
              <Plus data-icon="inline-start" aria-hidden="true" />
            )}
            {mode === "marketplace"
              ? intl.formatMessage({ id: "settings.plugins.marketplaces.add" })
              : "安装"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
