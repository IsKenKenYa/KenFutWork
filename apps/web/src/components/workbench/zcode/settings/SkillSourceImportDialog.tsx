import type { ISettingsSyncService } from "@zcode/services";
import type { IPlatformService } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { FileArchive, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type SkillSourceImportMode = "url" | "zip";

/**
 * 从 URL（git 仓库）或压缩包直接导入技能（支持 ZIP、RAR、TAR、TAR.GZ 等格式）：
 * 服务端先暂存来源，扫描出技能后导入全部可导入条目，关闭后释放暂存来源。
 */
export function SkillSourceImportDialog({
  open,
  onOpenChange,
  mode,
  workspacePath,
  workspaceIdentity,
  importSources,
  settingsSyncService,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: SkillSourceImportMode;
  workspacePath?: string | null;
  workspaceIdentity?: string;
  importSources?: IPlatformService["skillImportSources"];
  settingsSyncService?: ISettingsSyncService;
  onImported: () => Promise<void> | void;
}) {
  const { intl } = useZCodeIntl();
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setUrl("");
    setFile(null);
    setBusy(false);
    setError(null);
  }, [open]);

  const trimmedUrl = url.trim();
  const canSubmit =
    !busy && (mode === "url" ? trimmedUrl.length > 0 : file !== null);

  async function submit() {
    if (!canSubmit) return;
    if (!importSources) {
      setError(
        intl.formatMessage({ id: "settings.skills.import.unavailable" }),
      );
      return;
    }
    if (!settingsSyncService) {
      setError(
        intl.formatMessage({
          id: "settings.skills.import.serviceUnavailable",
        }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    let stagedId: string | null = null;
    try {
      const staged =
        mode === "url"
          ? await importSources.stageGit({ url: trimmedUrl })
          : await importSources.stageZip({ file: file as File });
      stagedId = staged.id;
      const agent = mode === "url" ? "gitRepository" : "zipArchive";
      const discovery = await settingsSyncService.detect({
        ...(workspacePath ? { workspacePath } : {}),
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        categories: ["skills"],
      });
      const roots = discovery.agents
        .filter((entry) => entry.agent === agent)
        .flatMap((entry) => entry.categories)
        .filter((category) => category.category === "skills")
        .flatMap((category) => category.sourceRoots ?? []);
      const matching = roots.filter(
        (root) =>
          root.path === staged.label ||
          root.path.startsWith(`${staged.label} (`),
      );
      const root =
        matching.at(-1) ?? (roots.length === 1 ? roots[0] : undefined);
      if (!root) {
        throw new Error(
          intl.formatMessage({ id: "settings.skills.import.scopeEmpty" }),
        );
      }
      const importable = (root.skills ?? [])
        .filter((skill) => skill.importable)
        .map((skill) => skill.path);
      if (importable.length === 0) {
        throw new Error(
          intl.formatMessage({
            id:
              (root.skills?.length ?? 0) > 0
                ? "settings.skills.import.existing"
                : "settings.skills.import.scopeEmpty",
          }),
        );
      }
      const result = await settingsSyncService.importSelected({
        ...(workspacePath ? { workspacePath } : {}),
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        selections: [
          {
            agent,
            category: "skills",
            targetScope: "global",
            importMode: "copy",
            skillPaths: importable,
          },
        ],
      });
      if (result.successCount <= 0) {
        throw new Error(
          intl.formatMessage({
            id:
              result.skippedCount > 0 && result.failedCount === 0
                ? "settings.skills.import.existing"
                : "settings.migration.importFailedTitle",
          }),
        );
      }
      await onImported();
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (stagedId) {
        await importSources.release({ id: stagedId }).catch(() => {});
      }
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && busy) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="w-[min(560px,calc(100vw-2rem))] max-w-none">
        <DialogHeader>
          <DialogTitle className="text-ui-lg font-medium text-foreground">
            {intl.formatMessage({
              id:
                mode === "url"
                  ? "settings.skills.importUrl.title"
                  : "settings.skills.importZip.title",
            })}
          </DialogTitle>
        </DialogHeader>
        {mode === "url" ? (
          <Input
            type="url"
            size="lg"
            autoFocus
            value={url}
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
            aria-label={intl.formatMessage({
              id: "settings.skills.importUrl.label",
            })}
            placeholder="https://github.com/owner/repo"
            data-testid="skill-import-url-input"
          />
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,.rar,.tar,.tar.gz,.tgz,application/zip,application/x-zip-compressed,application/vnd.rar,application/x-rar-compressed,application/x-tar,application/gzip,application/x-gzip,application/octet-stream"
              className="sr-only"
              data-testid="skill-import-zip-input"
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <FileArchive data-icon="inline-start" aria-hidden="true" />
              {intl.formatMessage({ id: "settings.skills.importZip.choose" })}
            </Button>
            <span className="min-w-0 truncate text-ui-base text-foreground-subtle">
              {file
                ? file.name
                : intl.formatMessage({ id: "settings.skills.importZip.none" })}
            </span>
          </div>
        )}
        {error ? (
          <p role="alert" className="text-ui-base text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="lg"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            variant="default"
            size="lg"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {busy ? (
              <Loader2
                data-icon="inline-start"
                className="animate-spin"
                aria-hidden="true"
              />
            ) : null}
            {intl.formatMessage({ id: "settings.resourceActions.import" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
