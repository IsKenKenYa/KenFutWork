import {
  COMPONENT_GROUP_LABELS,
  COMPONENT_THEMES,
  type ThemeComponentGroup,
} from "@kenfutwork/ui";
import { Badge } from "@zui/components/ui/badge.js";
import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import type { CreateTaskRequest } from "@zui/app-shell/types.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import { Checkbox } from "@zui/components/ui/checkbox.js";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { toast } from "@zui/components/ui/toast.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { SETTINGS_LARGE_DIALOG_CLASSNAME } from "@zui/settings/SettingsPageParts.js";
import { SettingsSearchInput } from "@zui/settings/SettingsSearchInput.js";
import { Copy, Download, Trash2, Upload, WandSparkles, X } from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { copyTextToClipboard } from "../lib/clipboard";
import {
  createThemesZip,
  extractThemeJsonFilesFromZip,
  triggerBrowserDownload,
} from "../lib/themeZip";
import {
  parseUiThemePackJson,
  serializeThemePackJson,
  type UiThemeDefinition,
} from "../lib/uiThemes";

const CONTROL_ADD_BUTTON =
  "bg-black text-white hover:bg-black/85 hover:text-white";
const CONTROL_BUTTON_SURFACE = "bg-input";

const SOURCE_LABELS: Record<
  NonNullable<UiThemeDefinition["source"]>,
  string
> = {
  builtin: "内置",
  custom: "自定",
  plugin: "插件",
};

const COMPONENT_INHERIT_VALUE = "__kfw_component_inherit__";

const COMPONENT_GROUPS = Object.keys(
  COMPONENT_GROUP_LABELS,
) as ThemeComponentGroup[];

function buildDuplicateIdAndName(
  source: UiThemeDefinition,
  existingIds: ReadonlySet<string>,
): { id: string; name: string } {
  const baseId = `${source.id}-copy`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  let candidateId = baseId || "custom-copy";
  let suffix = 2;
  while (existingIds.has(candidateId)) {
    candidateId = `${(baseId || "custom-copy").slice(0, 36)}-${suffix}`;
    suffix++;
  }
  const baseName = source.name.endsWith(" 副本")
    ? source.name
    : `${source.name} 副本`;
  return {
    id: candidateId,
    name:
      suffix === 2
        ? baseName.slice(0, 32)
        : `${baseName.slice(0, 28)} ${suffix - 1}`,
  };
}

function buildCreateThemeAgentPrompt(baseTheme: UiThemeDefinition | undefined) {
  const baseId = baseTheme?.basePack ?? "zcode-classic";
  const baseName = baseTheme?.name ?? "ZCode 经典";
  return [
    `请帮我创建一套新的 KenFutWork 主题（参考「${baseName}」，basePack: "${baseId}"）。`,
    "",
    "要求：",
    "1. 先调用 appearance_read 读取当前外观配置。",
    "2. 按 schemaVersion: 1 规范生成深浅双色方案，确保正文与背景对比度 >= 4.5:1、控件描边 >= 3.0:1。",
    "3. 通过 appearance_update 保存到 customThemes 并应用；完成后向我简要说明配色特点。",
  ].join("\n");
}

function buildModifyThemeAgentPrompt(theme: UiThemeDefinition) {
  return [
    `请帮我修改主题「${theme.name}」（id: "${theme.id}"）。`,
    "",
    "当前主题定义 JSON：",
    "```json",
    serializeThemePackJson(theme),
    "```",
    "",
    "要求：",
    "1. 先调用 appearance_read 确认当前外观配置。",
    "2. 询问我想调整的方向（或根据我补充的描述直接修改），保持深浅双色对比度满足 WCAG 2.1（正文 >= 4.5:1，控件描边 >= 3.0:1）。",
    "3. 若为内置主题，请另存为新的自定义主题（勿覆盖内置 ID）；修改后调用 appearance_update 保存并应用。",
  ].join("\n");
}

export interface ThemeManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  themes: UiThemeDefinition[];
  activeThemeId: string;
  onSelectTheme: (theme: UiThemeDefinition) => void;
  onDuplicateTheme: (
    source: UiThemeDefinition,
    nextId: string,
    nextName: string,
  ) => void;
  onUpdateTheme?: (theme: UiThemeDefinition) => void;
  onImportThemes: (packs: ReturnType<typeof parseUiThemePackJson>[]) => void;
  onDeleteTheme: (id: string) => void;
  onCreateTask?: ((request?: CreateTaskRequest) => void) | undefined;
}

/**
 * 主题管理弹窗（与权限页「高危命令」弹窗保持统一大尺寸、工具条与列表样式）：
 * - 用 Agent 创建（统一使用 WandSparkles 图标，与插件/技能入口一致）；
 * - 导入/导出支持单个 `.json` 与多个 `.zip`；
 * - 每行提供勾选框、导出、复制、用 Agent 修改与删除（仅自定义主题）。
 */
export function ThemeManagerDialog({
  open,
  onOpenChange,
  themes,
  activeThemeId,
  onSelectTheme,
  onDuplicateTheme,
  onUpdateTheme,
  onImportThemes,
  onDeleteTheme,
  onCreateTask,
}: ThemeManagerDialogProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const visibleThemes = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return themes;
    return themes.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.id.toLowerCase().includes(query),
    );
  }, [searchQuery, themes]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const validSelectedThemes = useMemo(
    () => themes.filter((item) => selectedSet.has(item.id)),
    [selectedSet, themes],
  );
  const allVisibleSelected =
    visibleThemes.length > 0 &&
    visibleThemes.every((item) => selectedSet.has(item.id));
  const someVisibleSelected =
    !allVisibleSelected &&
    visibleThemes.some((item) => selectedSet.has(item.id));

  const toggleAllVisible = (checked: boolean) => {
    const visibleIdSet = new Set(visibleThemes.map((item) => item.id));
    if (checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIdSet])));
    } else {
      setSelectedIds((prev) => prev.filter((id) => !visibleIdSet.has(id)));
    }
  };

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) =>
      checked
        ? prev.includes(id)
          ? prev
          : [...prev, id]
        : prev.filter((entry) => entry !== id),
    );
  };

  const launchAgentPrompt = async (prompt: string, fallbackNotice: string) => {
    if (onCreateTask) {
      onOpenChange(false);
      onCreateTask({
        provider: ZCODE_AGENT_PROVIDER,
        initialPrompt: prompt,
        executionMode: "creative",
      });
      return;
    }
    const copied = await copyTextToClipboard(prompt);
    toast(copied ? fallbackNotice : "未能启动 Agent 任务", {
      variant: copied ? "default" : "warning",
    });
  };

  const handleExportThemes = (targets: UiThemeDefinition[]) => {
    if (targets.length === 0) return;
    setErrorMessage(null);
    try {
      if (targets.length === 1 && targets[0]) {
        const target = targets[0];
        triggerBrowserDownload(
          `${target.id}.json`,
          serializeThemePackJson(target),
          "application/json",
        );
        return;
      }
      const seenNames = new Set<string>();
      const entries = targets.map((item) => {
        const safeBase = item.id.replace(/[^a-z0-9-]+/gi, "-") || "theme";
        let filename = `${safeBase}.json`;
        let counter = 2;
        while (seenNames.has(filename)) {
          filename = `${safeBase}-${counter}.json`;
          counter++;
        }
        seenNames.add(filename);
        return {
          name: filename,
          content: serializeThemePackJson(item),
        };
      });
      const zipBytes = createThemesZip(entries);
      triggerBrowserDownload(
        "kenfutwork-themes.zip",
        zipBytes,
        "application/zip",
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "导出失败");
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;
    setErrorMessage(null);
    try {
      const imported: ReturnType<typeof parseUiThemePackJson>[] = [];
      for (const file of files) {
        if (file.name.toLowerCase().endsWith(".zip")) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const jsonEntries = await extractThemeJsonFilesFromZip(bytes);
          for (const entry of jsonEntries) {
            imported.push(parseUiThemePackJson(entry.content));
          }
        } else {
          const text = await file.text();
          imported.push(parseUiThemePackJson(text));
        }
      }
      if (imported.length === 0) {
        throw new Error("未找到可导入的主题文件");
      }
      const unique = [...new Map(imported.map((pack) => [pack.id, pack])).values()];
      onImportThemes(unique);
      toast(`已导入 ${unique.length} 个主题`, { variant: "default" });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "导入失败");
    }
  };

  const handleDuplicate = (source: UiThemeDefinition) => {
    setErrorMessage(null);
    const existingIds = new Set(themes.map((item) => item.id));
    const { id, name } = buildDuplicateIdAndName(source, existingIds);
    onDuplicateTheme(source, id, name);
    toast(`已复制「${name}」`, { variant: "default" });
  };

  const activeTheme = themes.find((item) => item.id === activeThemeId);
  const updateComponentTheme = (
    group: ThemeComponentGroup,
    value: string,
  ) => {
    if (!activeTheme || activeTheme.source !== "custom" || !onUpdateTheme) {
      return;
    }
    const nextComponents = { ...activeTheme.components };
    if (value) nextComponents[group] = value;
    else delete nextComponents[group];
    onUpdateTheme({
      ...activeTheme,
      ...(Object.keys(nextComponents).length > 0
        ? { components: nextComponents }
        : { components: undefined }),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          SETTINGS_LARGE_DIALOG_CLASSNAME,
        )}
      >
        <DialogHeader className="relative flex-row items-center justify-between space-y-0 border-b border-border px-5 py-3 pr-12">
          <DialogTitle className="flex min-w-0 items-center gap-2 text-base font-medium">
            <span className="min-w-0 truncate">管理主题</span>
          </DialogTitle>
          <DialogClose
            className="absolute top-1/2 right-2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md border border-transparent text-foreground transition-colors hover:bg-muted"
            aria-label="关闭"
            title="关闭"
          >
            <X className="size-[18px]" strokeWidth={1.4} aria-hidden="true" />
          </DialogClose>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.zip,application/json,application/zip"
            multiple
            className="sr-only"
            aria-label="选择主题文件"
            onChange={(event) => void handleFileChange(event)}
          />
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="lg"
                onClick={() =>
                  void launchAgentPrompt(
                    buildCreateThemeAgentPrompt(activeTheme),
                    "已复制创建指令",
                  )
                }
                className={CONTROL_ADD_BUTTON}
              >
                <WandSparkles className="size-4" aria-hidden="true" />用 Agent
                创建
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => fileInputRef.current?.click()}
                className={CONTROL_BUTTON_SURFACE}
              >
                <Download className="size-4" aria-hidden="true" />
                导入
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={validSelectedThemes.length === 0}
                onClick={() => handleExportThemes(validSelectedThemes)}
                className={CONTROL_BUTTON_SURFACE}
              >
                <Upload className="size-4" aria-hidden="true" />
                {validSelectedThemes.length > 0
                  ? `导出 (${validSelectedThemes.length})`
                  : "导出"}
              </Button>
            </div>
            <SettingsSearchInput
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
              placeholder="搜索"
              aria-label="搜索主题"
              containerClassName="w-64"
              clearLabel="清空搜索"
              onClear={() => setSearchQuery("")}
            />
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="shrink-0 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-ui-sm text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="w-full overflow-hidden rounded-xl border border-border bg-card">
              <div className="grid grid-cols-[48px_minmax(0,1fr)_minmax(140px,0.55fr)_minmax(220px,0.85fr)] items-center gap-3 bg-surface/50 px-4 py-3 text-ui-sm font-medium text-foreground-subtle">
                <span className="flex items-center justify-center">
                  <Checkbox
                    aria-label="全选主题"
                    className="size-3.5 [&_svg]:size-2.5"
                    checked={
                      allVisibleSelected
                        ? true
                        : someVisibleSelected
                          ? "indeterminate"
                          : false
                    }
                    onCheckedChange={(checked) =>
                      toggleAllVisible(checked === true)
                    }
                  />
                </span>
                <span className="text-center">主题名称</span>
                <span className="text-center">来源</span>
                <span className="text-center">操作</span>
              </div>

              {visibleThemes.length === 0 ? (
                <div className="border-t border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
                  没有匹配的主题
                </div>
              ) : (
                visibleThemes.map((item) => {
                  const sourceKey = item.source ?? "builtin";
                  const checked = selectedSet.has(item.id);
                  const isCurrent = item.id === activeThemeId;
                  return (
                    <div
                      key={item.id}
                      className="grid grid-cols-[48px_minmax(0,1fr)_minmax(140px,0.55fr)_minmax(220px,0.85fr)] items-center gap-3 border-t border-border px-4 py-3.5 text-ui-base transition-colors hover:bg-surface-hover/60"
                    >
                      <span className="flex items-center justify-center">
                        <Checkbox
                          aria-label={`选择主题 ${item.name}`}
                          className="size-3.5 [&_svg]:size-2.5"
                          checked={checked}
                          onCheckedChange={(next) =>
                            toggleOne(item.id, next === true)
                          }
                        />
                      </span>
                      <Button
                        bare
                        type="button"
                        onClick={() => onSelectTheme(item)}
                        className="flex min-w-0 items-center justify-center gap-2.5 text-center hover:underline"
                      >
                        <span className="truncate text-ui-base font-medium text-foreground">
                          {item.name}
                        </span>
                        {isCurrent ? (
                          <Badge
                            variant="plain"
                            className="shrink-0 rounded bg-selected px-1.5 py-0.5 text-ui-xs text-foreground"
                          >
                            当前
                          </Badge>
                        ) : null}
                      </Button>
                      <span className="text-center text-ui-sm text-foreground-subtle">
                        {SOURCE_LABELS[sourceKey]}
                      </span>
                      <span className="flex items-center justify-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`导出主题 ${item.name}`}
                          title="导出"
                          onClick={() => handleExportThemes([item])}
                          className="text-foreground-subtle hover:text-foreground"
                        >
                          <Upload className="size-3.5" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`复制主题 ${item.name}`}
                          title="复制"
                          onClick={() => handleDuplicate(item)}
                          className="text-foreground-subtle hover:text-foreground"
                        >
                          <Copy className="size-3.5" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`用 Agent 修改 ${item.name}`}
                          title="用 Agent 修改"
                          onClick={() =>
                            void launchAgentPrompt(
                              buildModifyThemeAgentPrompt(item),
                              "已复制修改指令",
                            )
                          }
                          className="text-foreground-subtle hover:text-foreground"
                        >
                          <WandSparkles
                            className="size-3.5"
                            aria-hidden="true"
                          />
                        </Button>
                        {item.source === "custom" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`删除主题 ${item.name}`}
                            title="删除"
                            onClick={() => {
                              setSelectedIds((prev) =>
                                prev.filter((id) => id !== item.id),
                              );
                              onDeleteTheme(item.id);
                            }}
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            {activeTheme?.source === "custom" && onUpdateTheme ? (
              <div className="mt-3 rounded-xl border border-border bg-card p-4">
                <div className="mb-3 text-ui-sm font-medium text-foreground">
                  组件样式
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {COMPONENT_GROUPS.map((group) => {
                    const value = activeTheme.components?.[group];
                    return (
                      <div
                        key={group}
                        className="grid grid-cols-[minmax(0,1fr)_minmax(140px,0.9fr)] items-center gap-3"
                      >
                        <span className="text-ui-sm text-foreground-subtle">
                          {COMPONENT_GROUP_LABELS[group]}
                        </span>
                        <Select
                          value={value || COMPONENT_INHERIT_VALUE}
                          onValueChange={(next) =>
                            updateComponentTheme(
                              group,
                              next === COMPONENT_INHERIT_VALUE ? "" : next,
                            )
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={COMPONENT_GROUP_LABELS[group]}
                            className="w-full justify-between"
                          >
                            <SelectValue placeholder="继承主题" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={COMPONENT_INHERIT_VALUE}>
                              继承主题
                            </SelectItem>
                            {COMPONENT_THEMES.filter(({ groups }) =>
                              groups.includes(group),
                            ).map(({ id, name }) => (
                              <SelectItem key={id} value={id}>
                                {name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
