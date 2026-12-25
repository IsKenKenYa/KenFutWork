"use client";

import { useLiquidGlassRuntime } from "@kenfutwork/ui";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@zui/components/ui/popover.js";
import { WINDOWS_CAPTION_CONTROL_CLASS } from "@zui/windowCaptionControls.js";
import { Download, FileJson, FileText } from "lucide-react";
import { useCallback, useState } from "react";
import { surfaceFetch } from "./surfaceApi";

interface SessionQueryControlsProps {
  sessionId: string;
  useWindowsCaptionSpacing?: boolean;
  onSelectSession?: (sessionId: string) => void;
}

/**
 * 当前会话导出入口（挂载在顶栏右侧操作区，与分支切换、终端与侧栏按钮风格一致）。
 */
export function SessionQueryControls({
  sessionId,
  useWindowsCaptionSpacing = false,
}: SessionQueryControlsProps) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const exportSession = useCallback(
    async (format: "markdown" | "json") => {
      setExporting(true);
      setExportError(null);
      try {
        const path = `/api/agent/sessions/${encodeURIComponent(sessionId)}/export?format=${format}`;
        const response = await surfaceFetch(path);
        if (!response.ok) {
          setExportError("导出失败");
          return;
        }
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = `session-${sessionId}.${format === "markdown" ? "md" : "json"}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(objectUrl);
        setExportOpen(false);
      } catch {
        setExportError("导出请求失败");
      } finally {
        setExporting(false);
      }
    },
    [sessionId],
  );

  return (
    <Popover
      glassBehavior="morph"
      open={exportOpen}
      onOpenChange={(nextOpen) => {
        setExportOpen(nextOpen);
        if (!nextOpen) setExportError(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          aria-label="导出会话"
          title="导出会话"
          className={cn(
            "text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
            useWindowsCaptionSpacing && WINDOWS_CAPTION_CONTROL_CLASS,
            exportOpen && "!bg-selected text-foreground",
          )}
        >
          <Download className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        {...(!liquidGlassActive ? { sideOffset: 6 } : {})}
        className={
          liquidGlassActive
            ? "w-52! p-2!"
            : "w-48 rounded-xl border border-border/60 bg-menu p-1.5 text-foreground shadow-md"
        }
      >
        <div className="px-2 py-1 text-xs font-medium text-foreground-subtle">
          导出当前会话
        </div>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void exportSession("markdown")}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ui-base text-foreground transition-colors hover:bg-menu-hover disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-2">
            <FileText
              className="size-3.5 text-foreground-subtle"
              aria-hidden="true"
            />
            导出 Markdown
          </span>
          <span className="font-mono text-[11px] text-foreground-subtlest">
            .md
          </span>
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={() => void exportSession("json")}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ui-base text-foreground transition-colors hover:bg-menu-hover disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-2">
            <FileJson
              className="size-3.5 text-foreground-subtle"
              aria-hidden="true"
            />
            导出 JSON
          </span>
          <span className="font-mono text-[11px] text-foreground-subtlest">
            .json
          </span>
        </button>
        {exportError ? (
          <div className="mt-1 rounded-md bg-destructive/5 px-2 py-1 text-xs text-destructive">
            {exportError}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
