"use client";

import { useGlass } from "@kenfutwork/ui";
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
import { requestWorkSave } from "./hostBridge";
import { surfaceFetch } from "./surfaceApi";

const formats = [
  { format: "markdown", title: "导出 Markdown", suffix: ".md", Icon: FileText },
  { format: "json", title: "导出 JSON", suffix: ".json", Icon: FileJson },
] as const;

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
  const menu = useGlass()?.DropdownMenu;
  const Root = menu?.Root ?? Popover;
  const Content = menu?.Content ?? PopoverContent;
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const exportSession = useCallback(
    async ({ format, suffix }: (typeof formats)[number]) => {
      setExporting(true);
      setExportError(null);
      try {
        const path = `/api/agent/sessions/${encodeURIComponent(sessionId)}/export?format=${format}`;
        const response = await surfaceFetch(path);
        if (!response.ok) {
          setExportError("请重新打开会话后导出");
          return;
        }
        const saved = await requestWorkSave({
          saveId: crypto.randomUUID(),
          fileName: `session-${sessionId}${suffix}`,
          mimeType:
            response.headers.get("content-type") ?? "application/octet-stream",
          bytes: await response.arrayBuffer(),
        });
        if (saved.ok) setExportOpen(false);
        else setExportError("请检查下载目录后重试");
      } catch {
        setExportError("请检查连接后重新导出");
      } finally {
        setExporting(false);
      }
    },
    [sessionId],
  );

  const trigger = {
    "aria-label": "导出会话",
    title: "导出会话",
    className: cn(
      "text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
      menu && "size-7! px-0!",
      useWindowsCaptionSpacing && WINDOWS_CAPTION_CONTROL_CLASS,
      exportOpen && "!bg-selected text-foreground",
    ),
  };
  return (
    <Root
      open={exportOpen}
      onOpenChange={(nextOpen) => {
        setExportOpen(nextOpen);
        if (!nextOpen) setExportError(null);
      }}
    >
      {menu ? (
        <menu.Trigger {...trigger}>
          <Download className="size-4" />
        </menu.Trigger>
      ) : (
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon-md" {...trigger}>
            <Download className="size-4" />
          </Button>
        </PopoverTrigger>
      )}
      <Content
        align="end"
        side="bottom"
        sideOffset={6}
        className={
          menu
            ? "z-50 w-52 text-ui-base!"
            : "w-48 rounded-xl border border-border/60 bg-menu p-1.5 text-foreground shadow-md"
        }
      >
        <div className="px-2 py-1 text-xs font-medium text-foreground-subtle">
          导出当前会话
        </div>
        {formats.map((option) => {
          const { format, title, suffix, Icon } = option;
          const item = (
            <>
              <span className="inline-flex items-center gap-2">
                <Icon
                  className="size-3.5 text-foreground-subtle"
                  aria-hidden="true"
                />
                {title}
              </span>
              <span className="font-mono text-[11px] text-foreground-subtlest">
                {suffix}
              </span>
            </>
          );
          const run = () => void exportSession(option);
          return menu ? (
            <menu.Item
              key={format}
              disabled={exporting}
              closeOnSelect={false}
              className="justify-between"
              onSelect={run}
            >
              {item}
            </menu.Item>
          ) : (
            <button
              key={format}
              type="button"
              disabled={exporting}
              onClick={run}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ui-base text-foreground transition-colors hover:bg-menu-hover disabled:opacity-50"
            >
              {item}
            </button>
          );
        })}
        {exportError ? (
          <div
            role="alert"
            className="mt-1 rounded-md bg-destructive/5 px-2 py-1 text-xs text-destructive"
          >
            {exportError}
          </div>
        ) : null}
      </Content>
    </Root>
  );
}
