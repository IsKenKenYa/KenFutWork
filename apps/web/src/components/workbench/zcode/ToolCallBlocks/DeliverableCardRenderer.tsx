import { Button } from "@zui/components/ui/button.js";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "@zui/lib/fileDisplay.js";
import { getPathLeaf } from "@zui/lib/path.js";
import {
  isPlainRecord,
  readStringField,
  type ToolCallBlockRenderContext,
} from "@zui/ToolCallBlocks/fileSummaryTypes.js";
import { FallbackToolCallBlock } from "@zui/ToolCallBlocks/renderers/fallback.js";
import { ToolLayout } from "@zui/ToolCallBlocks/ToolLayout.js";
import { ExternalLinkIcon, PackageCheckIcon } from "lucide-react";
import { useCallback, useMemo } from "react";

export interface DeliverableCardData {
  title: string;
  summary?: string;
  fileName: string;
  path: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256Prefix?: string;
}

const DELIVERABLE_TOOL_ICON = (
  <PackageCheckIcon className="size-4 shrink-0 text-foreground-subtle" />
);

const UNSAFE_PATH_PROTOCOL_RE = /^\s*(?:file|javascript|data):/iu;

function isFailedToolStatus(status: string | null | undefined): boolean {
  return (
    status === "failed" ||
    status === "error" ||
    status === "stopped" ||
    status === "denied"
  );
}

export function isSafeDeliverablePath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  return !UNSAFE_PATH_PROTOCOL_RE.test(trimmed);
}

function normalizeToolToken(value: unknown): string {
  return typeof value === "string"
    ? value.toLowerCase().replace(/[^a-z0-9]/gu, "")
    : "";
}

export function isDeliverableToolCall(source: {
  toolName?: string | null;
  kind?: string | null;
  title?: string | null;
  raw?: unknown;
}): boolean {
  const rawNames = isPlainRecord(source.raw)
    ? [source.raw.toolName, source.raw.tool_name, source.raw.name]
    : [];
  return [source.toolName, source.kind, source.title, ...rawNames].some(
    (candidate) => normalizeToolToken(candidate) === "presentdeliverable",
  );
}

export function formatDeliverableBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function tryParseJsonObject(value: unknown): Record<string, unknown> | null {
  if (isPlainRecord(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractCandidateRecords(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): Record<string, unknown>[] {
  const candidates: unknown[] = [toolCall.output];
  if (isPlainRecord(toolCall.output)) {
    candidates.push(toolCall.output.text, toolCall.output.output);
  }
  if (isPlainRecord(toolCall.raw)) {
    candidates.push(toolCall.raw.rawOutput, toolCall.raw.output);
    if (isPlainRecord(toolCall.raw.rawOutput)) {
      candidates.push(
        toolCall.raw.rawOutput.text,
        toolCall.raw.rawOutput.output,
      );
    }
    if (Array.isArray(toolCall.raw.content)) {
      for (const item of toolCall.raw.content) {
        if (!isPlainRecord(item)) continue;
        candidates.push(item.text);
        if (isPlainRecord(item.content)) candidates.push(item.content.text);
      }
    }
  }
  const records: Record<string, unknown>[] = [];
  for (const item of candidates) {
    const parsed = tryParseJsonObject(item);
    if (parsed) records.push(parsed);
  }
  return records;
}

export function parseDeliverablePayload(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): DeliverableCardData | null {
  if (isFailedToolStatus(toolCall.status)) return null;

  for (const record of extractCandidateRecords(toolCall)) {
    const rawPath = readStringField(record, ["filePath", "path", "file_path"]);
    if (!rawPath || !isSafeDeliverablePath(rawPath)) continue;
    const path = rawPath.trim();
    const fileName =
      readStringField(record, ["fileName", "file_name"]) ?? getPathLeaf(path);
    const title = readStringField(record, ["title"]) ?? fileName;
    if (!fileName || !title) continue;

    const summary = readStringField(record, ["summary"]);
    const mimeType = readStringField(record, ["mimeType", "mime_type"]);
    const sha256Prefix = readStringField(record, [
      "sha256Prefix",
      "sha256_prefix",
    ]);
    const rawSize = record.sizeBytes ?? record.size_bytes;
    const sizeBytes =
      typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize >= 0
        ? rawSize
        : undefined;

    return {
      title,
      ...(summary ? { summary } : {}),
      fileName,
      path,
      ...(mimeType ? { mimeType } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(sha256Prefix ? { sha256Prefix } : {}),
    };
  }
  return null;
}

export function DeliverableCardRenderer(context: ToolCallBlockRenderContext) {
  const {
    toolCallNode,
    isRunning,
    statusLabel,
    errorText,
    workspacePath,
    onOpenFileLink,
    onOpenCodeViewer,
  } = context;
  const { toolCall } = toolCallNode;

  const failed = isFailedToolStatus(toolCall.status);

  const deliverable = useMemo(
    () => (failed ? null : parseDeliverablePayload(toolCall)),
    [failed, toolCall],
  );

  const descriptor = useMemo(() => {
    if (!deliverable) return null;
    return resolveFileDisplayDescriptor(
      deliverable.path || deliverable.fileName,
      {
        basePath: workspacePath,
      },
    );
  }, [deliverable, workspacePath]);

  const canOpenFile = Boolean(
    !failed &&
      deliverable?.path &&
      isSafeDeliverablePath(deliverable.path) &&
      (onOpenFileLink || onOpenCodeViewer),
  );

  const handleOpenFile = useCallback(() => {
    if (
      failed ||
      !deliverable?.path ||
      !isSafeDeliverablePath(deliverable.path)
    )
      return;
    if (onOpenFileLink) {
      onOpenFileLink({
        path: deliverable.path,
        label: deliverable.fileName,
        workspacePath,
      });
      return;
    }
    onOpenCodeViewer?.({
      type: "file",
      title: deliverable.fileName,
      path: deliverable.path,
    });
  }, [deliverable, failed, onOpenCodeViewer, onOpenFileLink, workspacePath]);

  if (!deliverable) {
    if (isRunning) {
      return (
        <ToolLayout
          toolId={toolCall.toolId}
          icon={DELIVERABLE_TOOL_ICON}
          showIcon={context.showIcon !== false}
          canToggle={false}
          kindLabel="交付物"
          sourceLabel={context.sourceLabel}
          primaryText={toolCall.title ?? "准备交付物"}
          statusLabel={statusLabel}
          isRunning
          content={null}
        />
      );
    }
    return <FallbackToolCallBlock {...context} kindLabelOverride="交付物" />;
  }

  return (
    <div
      data-testid="deliverable-card"
      className="rounded-xl border border-border bg-card p-3 text-foreground shadow-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface">
            {descriptor ? (
              <FileDisplayIcon
                src={descriptor.fileIconSrc}
                size={18}
                className="size-4.5 shrink-0"
              />
            ) : (
              DELIVERABLE_TOOL_ICON
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-ui-base font-medium text-foreground">
                {deliverable.title}
              </span>
              {deliverable.fileName !== deliverable.title ? (
                <span className="truncate text-ui-xs text-foreground-subtle">
                  {deliverable.fileName}
                </span>
              ) : null}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
              {deliverable.sizeBytes !== undefined ? (
                <span className="rounded bg-surface px-1.5 py-0.5 font-mono tabular-nums">
                  {formatDeliverableBytes(deliverable.sizeBytes)}
                </span>
              ) : null}
              {deliverable.mimeType ? (
                <span className="rounded bg-surface px-1.5 py-0.5 font-mono">
                  {deliverable.mimeType}
                </span>
              ) : null}
              {deliverable.sha256Prefix ? (
                <span className="rounded bg-surface px-1.5 py-0.5 font-mono">
                  #{deliverable.sha256Prefix}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {canOpenFile ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleOpenFile}
            className="h-7 shrink-0 gap-1 px-2.5 text-ui-xs"
          >
            <ExternalLinkIcon className="size-3.5" />
            打开文件
          </Button>
        ) : null}
      </div>
      {deliverable.summary ? (
        <p className="mt-2 border-t border-border pt-2 text-ui-sm text-foreground-subtle">
          {deliverable.summary}
        </p>
      ) : null}
      {toolCall.status === "failed" && errorText ? (
        <p role="alert" className="mt-2 text-ui-xs text-destructive">
          {errorText}
        </p>
      ) : null}
    </div>
  );
}
