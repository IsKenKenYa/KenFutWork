"use client";

import { sessionSearchResponseSchema } from "@kenfutwork/shared";
import { Download, Search } from "lucide-react";
import { useCallback, useState } from "react";
import { surfaceFetch } from "./surfaceApi";

type SearchHit = ReturnType<
  typeof sessionSearchResponseSchema.parse
>["matches"][number];

interface SessionQueryControlsProps {
  sessionId: string;
  onSelectSession?: (sessionId: string) => void;
}

/**
 * 跨会话全文搜索与会话导出入口（Phase B3 前端接线）。
 * 挂载在 `SessionPane` 顶栏，与分支树控件并排，点击即开不阻塞主线程。
 */
export function SessionQueryControls({
  sessionId,
  onSelectSession,
}: SessionQueryControlsProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const runSearch = useCallback(async (keyword: string) => {
    const trimmed = keyword.trim();
    if (!trimmed) {
      setHits([]);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const path = `/api/agent/sessions/search?q=${encodeURIComponent(trimmed)}&limit=20`;
      const response = await surfaceFetch(path);
      if (!response.ok) {
        setSearchError("搜索失败");
        return;
      }
      const parsed = sessionSearchResponseSchema.safeParse(
        await response.json(),
      );
      if (!parsed.success) {
        setSearchError("搜索结果格式异常");
        return;
      }
      setHits(parsed.data.matches);
    } catch {
      setSearchError("搜索请求失败");
    } finally {
      setSearching(false);
    }
  }, []);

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
    <div className="relative ml-auto inline-flex shrink-0 items-center gap-1">
      <button
        type="button"
        aria-label="跨会话搜索"
        title="跨会话搜索"
        onClick={() => {
          setExportOpen(false);
          setSearchOpen((open) => !open);
        }}
        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Search className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        aria-label="导出会话"
        title="导出会话"
        onClick={() => {
          setSearchOpen(false);
          setExportOpen((open) => !open);
        }}
        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <Download className="h-3.5 w-3.5" />
      </button>

      {searchOpen ? (
        <div
          role="dialog"
          aria-label="跨会话搜索"
          className="absolute right-0 top-8 z-50 w-80 rounded-lg border border-border bg-popover p-2.5 text-popover-foreground shadow-lg"
        >
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void runSearch(query);
            }}
          >
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索历史会话"
              className="h-7 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={searching}
              className="h-7 rounded-md bg-primary px-2.5 text-xs text-primary-foreground disabled:opacity-50"
            >
              搜索
            </button>
          </form>
          {searchError ? (
            <div className="mt-2 text-xs text-destructive">{searchError}</div>
          ) : null}
          <div className="mt-2 max-h-60 space-y-1 overflow-y-auto">
            {hits.map((hit) => (
              <button
                key={`${hit.sessionId}-${hit.seq ?? hit.eventId ?? hit.matchedField}`}
                type="button"
                onClick={() => {
                  onSelectSession?.(hit.sessionId);
                  setSearchOpen(false);
                }}
                className="block w-full rounded-md border border-border/50 px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
              >
                <div className="truncate font-medium text-foreground">
                  {hit.title || hit.sessionId}
                </div>
                <div className="mt-0.5 line-clamp-2 text-muted-foreground">
                  {hit.snippet}
                </div>
              </button>
            ))}
            {!searching && !searchError && query.trim() && hits.length === 0 ? (
              <div className="py-2 text-center text-xs text-muted-foreground">
                未找到匹配会话
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {exportOpen ? (
        <div
          role="dialog"
          aria-label="导出会话"
          className="absolute right-0 top-8 z-50 w-44 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          <button
            type="button"
            disabled={exporting}
            onClick={() => void exportSession("markdown")}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50"
          >
            导出 Markdown
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void exportSession("json")}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent disabled:opacity-50"
          >
            导出 JSON
          </button>
          {exportError ? (
            <div className="px-2 py-1 text-xs text-destructive">
              {exportError}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
