import { useEffect, useMemo, useState } from "react";
import type { WorkspaceFileEntry } from "@zcode/shared";
import { useServices } from "@zui/hooks/useServices.js";
import { buildFileMentionMarkdown } from "@zui/mentions/mentionMarkdown.js";
import { WORKSPACE_FILE_SEARCH_DISPLAY_CAP } from "@zcode/shared/workspaceFileSearch";
import { getMentionGroupLimitForQuery } from "@zui/mentions/mentionSearch.js";
import type { MentionCategoryResult, MentionItem } from "@zui/mentions/mentionTypes.js";

function mapWorkspaceFileToMentionItem(entry: WorkspaceFileEntry): MentionItem {
  return {
    id: `file:${entry.relativePath}`,
    category: "files",
    label: entry.name,
    description: entry.relativePath,
    value: entry.relativePath,
    // 文件 mention 的标准转译格式需要保持 `[filename](path)`，
    // 之前这里误把整条 relativePath 当成链接文本，导致发送后回显和复制内容都退化成“长路径做标题”。
    // 这里恢复为只用 basename 做 label，路径只放在链接目标里，和输入框 node 样式保持一致。
    markdown: buildFileMentionMarkdown(entry.relativePath, entry.name, entry.type),
    keywords: [entry.relativePath, entry.path],
    data: {
      kind: entry.type,
      path: entry.path,
      relativePath: entry.relativePath,
    },
  };
}

export function useFileMentionProvider(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  query: string,
  enabled: boolean,
  emptyText: string,
  title: string,
  defaultPreviewLimit?: number,
): MentionCategoryResult {
  const { fileService } = useServices();
  const limit =
    getMentionGroupLimitForQuery(query, defaultPreviewLimit) ?? WORKSPACE_FILE_SEARCH_DISPLAY_CAP;
  // 连接实例也属于作用域：相同路径的远程重连不能接纳旧 Host 的查询结果。
  const request = useMemo(() => {
    if (!enabled) return null;
    const params = { rootPath: workspacePath, workspaceIdentity, query, limit };
    return { fileService, params };
  }, [enabled, fileService, workspacePath, workspaceIdentity, query, limit]);
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>;
    entries: WorkspaceFileEntry[];
    error: Error | null;
  } | null>(null);

  useEffect(() => {
    if (!request) return;
    let active = true;
    const search = async () => {
      try {
        const entries = await request.fileService.searchWorkspaceFiles(
          request.params,
        );
        if (active) setResult({ request, entries, error: null });
      } catch (error) {
        if (!active) return;
        setResult({
          request,
          entries: [],
          error: error instanceof Error ? error : new Error(String(error)),
        });
      }
    };
    void search();
    // 查询、工作区、连接或面板生命周期变化都使已发出的异步响应失效。
    return () => {
      active = false;
    };
  }, [request]);

  const current = result?.request === request ? result : null;
  const items = useMemo(
    () => (current ? current.entries.map(mapWorkspaceFileToMentionItem) : []),
    [current],
  );
  return {
    items,
    loading: enabled && !current,
    error: current?.error ?? null,
    emptyText,
    title,
  };
}
