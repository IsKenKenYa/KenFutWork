"use client";

import {
  type AppearanceChatFlowVariant,
  type AppearanceCustomTheme,
  type AppearancePanelChromeVariant,
  type AppearanceSettings,
  type AppearanceSidebarVariant,
  DEFAULT_APPEARANCE_SETTINGS,
  mergeAppearanceSettings,
} from "@kenfutwork/shared";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  ActionButton,
  ActionIcon,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  applyAppearanceToDocument,
  Badge,
  BUILTIN_STYLE_PACKS,
  Button,
  ButtonGroup,
  ButtonGroupItem,
  ButtonGroupSeparator,
  buildAgentThemePrompt,
  Checkbox,
  ConfirmDialog,
  DateReel,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  type DialogSize,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  dispatchGlassToast,
  EmptyState,
  evaluateResolvedThemeContrast,
  exportThemePackJson,
  FormField,
  findThemeById,
  GlassToasterHost,
  getBuiltinStylePack,
  Input,
  importThemePackJson,
  isWallpaperActive,
  Kbd,
  Label,
  LiquidGlassSurfaceOverlay,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Progress,
  type ResolvedColorScheme,
  registerLiquidGlassExtendedLoader,
  registerLiquidGlassLoader,
  resolveBuiltinStylePack,
  resolveCanvasThemeId,
  SearchField,
  SegmentedControl,
  Select,
  SelectContent,
  SelectField,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Skeleton,
  Slider,
  SlideToConfirm,
  Surface,
  Switch,
  TabBar,
  TabBarPanel,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  triggerPageSweep,
  useLiquidGlassRuntime,
  WallpaperBackdrop,
  WallpaperSelector,
} from "@kenfutwork/ui";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  BoxesIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SunIcon,
  UploadIcon,
  WrenchIcon,
} from "lucide-react";
import Link from "next/link";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { copyTextToClipboard } from "../../lib/chat-menu";

const LazyLiquidGlassLab = lazy(() => import("./LiquidGlassLab"));

registerLiquidGlassLoader(() => import("@kenfutwork/ui/liquid-glass"));
registerLiquidGlassExtendedLoader(
  () => import("@kenfutwork/ui/liquid-glass-lab"),
);

type PreviewMode = "code" | "design" | "flow";

/** 活体组件矩阵与主题包预览页：同步写入 documentElement，确保 Portal 浮层与主画布保持一致主题色。 */
export function DesignSystemShowcase() {
  const [scheme, setScheme] = useState<ResolvedColorScheme>("light");
  const [settings, setSettings] = useState<AppearanceSettings>(
    DEFAULT_APPEARANCE_SETTINGS,
  );
  const [previewMode, setPreviewMode] = useState<PreviewMode>("code");
  const [dialogSize, setDialogSize] = useState<DialogSize | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-4");
  const [selectedProvider, setSelectedProvider] = useState<string | null>(
    "anthropic",
  );
  const [sliderDemoValue, setSliderDemoValue] = useState(64);
  const [reelDateValue, setReelDateValue] = useState<string | null>(
    "2026-12-25",
  );
  const [tabBarSection, setTabBarSection] = useState<
    "overview" | "tokens" | "motion"
  >("overview");
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [autoFollowCanvas, setAutoFollowCanvas] = useState(true);
  const [strictContrast, setStrictContrast] = useState(true);
  const [providerUrl, setProviderUrl] = useState("https://api.example.test/v1");
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [glassLabExpanded, setGlassLabExpanded] = useState(false);
  const [previewLocalWallpaper, setPreviewLocalWallpaper] = useState<
    string | null
  >(null);

  const [packDialogMode, setPackDialogMode] = useState<"json" | "agent" | null>(
    null,
  );
  const [packJsonDraft, setPackJsonDraft] = useState("");
  const [packFeedback, setPackFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [agentNeed, setAgentNeed] = useState("");
  const [generatedPrompt, setGeneratedPrompt] = useState("");

  const activeThemeId =
    scheme === "dark" ? settings.darkThemeId : settings.lightThemeId;
  const resolvedTheme = findThemeById(activeThemeId, settings.customThemes);
  const activePack =
    resolvedTheme?.kind === "builtin"
      ? resolvedTheme.pack
      : resolveBuiltinStylePack(
          resolvedTheme?.theme.basePack ?? "kenfut-studio",
        );
  const activeThemeName =
    resolvedTheme?.kind === "builtin"
      ? resolvedTheme.pack.name
      : (resolvedTheme?.theme.name ?? activePack.name);

  // 将当前预览主题同步到 document.documentElement，保证 Radix Portal（Popover/Select/Dialog/Menu）与主视图共用同一主题令牌；离开页面时恢复原属性。
  useEffect(() => {
    const root = document.documentElement;
    const prevSnapshot = {
      className: root.className,
      style: root.getAttribute("style"),
      uiTheme: root.getAttribute("data-ui-theme"),
      kfRoot: root.getAttribute("data-kf-root"),
      kfScope: root.getAttribute("data-kf-scope"),
      kfPack: root.getAttribute("data-kf-pack"),
      kfSurface: root.getAttribute("data-kf-surface"),
      kfNeutral: root.getAttribute("data-kf-neutral"),
      kfRadius: root.getAttribute("data-kf-radius"),
      kfBorder: root.getAttribute("data-kf-border"),
      kfMotion: root.getAttribute("data-kf-motion"),
      kfDensity: root.getAttribute("data-kf-density"),
      kfSidebar: root.getAttribute("data-kf-sidebar"),
      kfChat: root.getAttribute("data-kf-chat"),
      kfChrome: root.getAttribute("data-kf-chrome"),
      kfWallpaper: root.getAttribute("data-kf-wallpaper"),
      kfWallpaperKind: root.getAttribute("data-kf-wallpaper-kind"),
      kfWallpaperId: root.getAttribute("data-kf-wallpaper-id"),
    };
    return () => {
      root.className = prevSnapshot.className;
      if (prevSnapshot.style === null) root.removeAttribute("style");
      else root.setAttribute("style", prevSnapshot.style);
      const pairs: Array<[string, string | null]> = [
        ["data-ui-theme", prevSnapshot.uiTheme],
        ["data-kf-root", prevSnapshot.kfRoot],
        ["data-kf-scope", prevSnapshot.kfScope],
        ["data-kf-pack", prevSnapshot.kfPack],
        ["data-kf-surface", prevSnapshot.kfSurface],
        ["data-kf-neutral", prevSnapshot.kfNeutral],
        ["data-kf-radius", prevSnapshot.kfRadius],
        ["data-kf-border", prevSnapshot.kfBorder],
        ["data-kf-motion", prevSnapshot.kfMotion],
        ["data-kf-density", prevSnapshot.kfDensity],
        ["data-kf-sidebar", prevSnapshot.kfSidebar],
        ["data-kf-chat", prevSnapshot.kfChat],
        ["data-kf-chrome", prevSnapshot.kfChrome],
        ["data-kf-wallpaper", prevSnapshot.kfWallpaper],
        ["data-kf-wallpaper-kind", prevSnapshot.kfWallpaperKind],
        ["data-kf-wallpaper-id", prevSnapshot.kfWallpaperId],
      ];
      for (const [attr, value] of pairs) {
        if (value === null) root.removeAttribute(attr);
        else root.setAttribute(attr, value);
      }
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.removeAttribute("data-ui-theme");
    applyAppearanceToDocument(settings, scheme, root, previewLocalWallpaper);
    root.setAttribute("data-kf-scope", scheme);
  }, [previewLocalWallpaper, settings, scheme]);

  const contrastReport = useMemo(
    () => evaluateResolvedThemeContrast(settings, scheme),
    [settings, scheme],
  );

  const canvasMappedTheme = useMemo(
    () => resolveCanvasThemeId(settings, scheme),
    [settings, scheme],
  );

  function patchSettings(patch: Parameters<typeof mergeAppearanceSettings>[1]) {
    setSettings((current) => mergeAppearanceSettings(current, patch));
  }

  function selectThemePack(themeId: string) {
    const pack = getBuiltinStylePack(themeId);
    if (themeId === "liquid-glass" || themeId === "frosted-glass") {
      setGlassLabExpanded(true);
    }
    patchSettings({
      lightThemeId: themeId,
      darkThemeId: themeId,
      accentOverride: null,
      neutralPalette: "auto",
      ...(pack
        ? {
            geometry: {
              radius: pack.defaultRadius,
              borderStyle: pack.defaultBorderStyle,
            },
          }
        : {}),
    });
  }

  function handleUrlChange(next: string) {
    setProviderUrl(next);
    if (!next.trim()) {
      setUrlError("请输入供应商地址");
    } else if (!/^https?:\/\//.test(next.trim())) {
      setUrlError("需以 http:// 或 https:// 开头");
    } else {
      setUrlError(undefined);
    }
  }

  function openExportDialog() {
    const exported: AppearanceCustomTheme =
      resolvedTheme && resolvedTheme.kind !== "builtin"
        ? resolvedTheme.theme
        : {
            schemaVersion: 1,
            id: `custom-${activePack.id}`,
            name: `${activePack.name} 变种`,
            tagline: activePack.tagline,
            basePack: activePack.id,
            surface:
              activePack.id === "liquid-glass"
                ? "liquid"
                : activePack.id === "frosted-glass"
                  ? "frosted"
                  : activePack.id === "kenfut-studio"
                    ? "gradient"
                    : "solid",
            swatches: {
              light: [...activePack.swatches.light] as [
                string,
                string,
                string,
                string,
              ],
              dark: [...activePack.swatches.dark] as [
                string,
                string,
                string,
                string,
              ],
            },
            zones: {
              canvas: {
                lightThemeId: activePack.canvasThemeMap.light,
                darkThemeId: activePack.canvasThemeMap.dark,
              },
            },
          };
    setPackJsonDraft(exportThemePackJson(exported));
    setPackFeedback(null);
    setPackDialogMode("json");
  }

  function handleApplyImportedJson() {
    try {
      const imported = importThemePackJson(packJsonDraft);
      const nextCustom = [
        ...settings.customThemes.filter((item) => item.id !== imported.id),
        imported,
      ];
      const nextSettings = mergeAppearanceSettings(settings, {
        customThemes: nextCustom,
        lightThemeId: imported.id,
        darkThemeId: imported.id,
        accentOverride: null,
        neutralPalette: "auto",
      });
      setSettings(nextSettings);
      setPackFeedback({ kind: "ok", text: `已导入并应用「${imported.name}」` });
    } catch (cause) {
      setPackFeedback({
        kind: "error",
        text: cause instanceof Error ? cause.message : "主题包 JSON 无效",
      });
    }
  }

  function openAgentThemeDialog() {
    const prompt = buildAgentThemePrompt({
      basePackId: activePack.id,
      basePackName: activeThemeName,
      requirement: agentNeed,
    });
    setGeneratedPrompt(prompt);
    setPackFeedback(null);
    setPackDialogMode("agent");
  }

  const sidebarIsRail = settings.layout.sidebar === "rail";
  const isFloatingChrome = settings.layout.panelChrome === "floating";
  const isHairlineChrome = settings.layout.panelChrome === "hairline";
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const wallpaperActive = isWallpaperActive(
    settings.wallpaper,
    previewLocalWallpaper,
  );

  return (
    <TooltipProvider>
      <GlassToasterHost side="bottom" align="end" />
      <WallpaperBackdrop
        wallpaper={settings.wallpaper}
        scheme={scheme}
        localDataUrl={previewLocalWallpaper}
      />
      <div
        className={`relative min-h-dvh text-[var(--kf-fg)] transition-[background-color,color] duration-[var(--kf-duration-base)] ${
          wallpaperActive ? "bg-transparent" : "bg-[var(--kf-bg)]"
        }`}
        style={{
          fontFamily: "var(--kf-font-sans)",
          ...(wallpaperActive
            ? {}
            : {
                backgroundImage: "var(--kf-bg-gradient)",
                backgroundAttachment: "fixed",
              }),
        }}
      >
        <a
          href="#ds-main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[var(--kf-radius-md)] focus:bg-[var(--kf-primary)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--kf-primary-fg)]"
        >
          跳至正文内容
        </a>

        <header className="sticky top-0 z-30 overflow-x-clip border-b border-[var(--kf-border)] bg-[var(--kf-panel)]/85 backdrop-blur-md">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-[var(--kf-radius-md)] border border-[var(--kf-border-strong)] bg-[var(--kf-card)] font-mono text-xs font-semibold">
                KF
              </div>
              <div className="min-w-0">
                <h1 className="kf-heading truncate text-sm font-semibold text-[var(--kf-fg)]">
                  KenFut DesignSystem
                </h1>
                <p className="truncate text-xs text-[var(--kf-fg-muted)]">
                  {activeThemeName} · {scheme === "dark" ? "深色" : "浅色"} ·
                  画布 {canvasMappedTheme}
                </p>
              </div>
            </div>

            <nav
              aria-label="预览操作"
              className="flex flex-wrap items-center gap-2"
            >
              <SegmentedControl
                ariaLabel="明暗模式"
                size="sm"
                value={scheme}
                onValueChange={(nextScheme) => {
                  if (nextScheme === scheme) return;
                  void triggerPageSweep({
                    from: "top",
                    change: () => setScheme(nextScheme),
                  });
                }}
                options={[
                  {
                    value: "light",
                    label: "浅色",
                    icon: <SunIcon className="size-3.5" />,
                  },
                  {
                    value: "dark",
                    label: "深色",
                    icon: <MoonIcon className="size-3.5" />,
                  },
                ]}
              />
              <ButtonGroup size="sm" aria-label="快捷操作">
                <ButtonGroupItem
                  onClick={() => {
                    setSettings(DEFAULT_APPEARANCE_SETTINGS);
                    setScheme("light");
                    setGlassLabExpanded(false);
                    setPreviewLocalWallpaper(null);
                  }}
                >
                  <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                  重置默认
                </ButtonGroupItem>
                <ButtonGroupSeparator />
                <ButtonGroupItem asChild>
                  <Link href="/workbench">返回工作台</Link>
                </ButtonGroupItem>
              </ButtonGroup>
            </nav>
          </div>
        </header>

        <main
          id="ds-main"
          tabIndex={-1}
          className="mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-6"
        >
          {/* ── 1. 主题包与壳层布局控制台（去重后仅保留主题包 + 3 项壳层开关） ── */}
          <section aria-labelledby="sec-controls" className="grid gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2
                  id="sec-controls"
                  className="kf-heading text-lg font-semibold"
                >
                  主题包与壳层布局
                </h2>
                <p className="text-xs text-[var(--kf-fg-muted)]">
                  配色圆角与材质统一归属主题包 · 预留分区规范
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {liquidGlassActive ? (
                  <Badge variant="info">WebGL2 光学折射已激活</Badge>
                ) : null}
                <Badge variant={contrastReport.passed ? "success" : "warning"}>
                  {contrastReport.passed
                    ? "WCAG 对比度全部通过"
                    : "存在低对比风险"}
                </Badge>
                <Button size="sm" onClick={openAgentThemeDialog}>
                  <SparklesIcon aria-hidden="true" className="size-3.5" />
                  <span>从 Agent 创建主题</span>
                </Button>
                <Button size="sm" variant="outline" onClick={openExportDialog}>
                  <UploadIcon aria-hidden="true" className="size-3.5" />
                  导入 / 导出主题包
                </Button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {BUILTIN_STYLE_PACKS.map((pack) => {
                const selected = pack.id === activeThemeId;
                const swatch = pack.swatches[scheme];
                const isGradientPack = pack.id === "kenfut-studio";
                const isGlassPack =
                  pack.id === "frosted-glass" || pack.id === "liquid-glass";
                return (
                  <button
                    key={pack.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectThemePack(pack.id)}
                    className={`group flex cursor-pointer flex-col gap-3 rounded-[var(--kf-radius-lg)] border p-3.5 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)] ${
                      selected
                        ? "border-[var(--kf-primary)] bg-[var(--kf-card)] shadow-[var(--kf-shadow-sm)]"
                        : "border-[var(--kf-border)] bg-[var(--kf-card)]/85 hover:border-[var(--kf-border-strong)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--kf-fg)]">
                        {pack.name}
                      </span>
                      {selected ? (
                        <CheckIcon
                          aria-hidden="true"
                          className="size-4 text-[var(--kf-primary)]"
                        />
                      ) : null}
                    </div>
                    <p className="line-clamp-2 text-xs text-[var(--kf-fg-muted)]">
                      {pack.tagline}
                    </p>
                    <div
                      aria-hidden="true"
                      className="mt-auto flex items-center gap-1.5 pt-1"
                    >
                      {(
                        [
                          ["bg", swatch[0]],
                          ["sidebar", swatch[1]],
                          ["card", swatch[2]],
                          ["accent", swatch[3]],
                        ] as const
                      ).map(([slot, hex]) => (
                        <span
                          key={`${pack.id}-${slot}`}
                          className="h-4 flex-1 rounded-[var(--kf-radius-xs)] border border-[var(--kf-border)]"
                          style={
                            slot === "bg" && isGradientPack
                              ? {
                                  backgroundImage:
                                    scheme === "dark"
                                      ? "linear-gradient(135deg, #1a2440 0%, #111317 100%)"
                                      : "linear-gradient(135deg, #eaf1ff 0%, #f7f8fa 100%)",
                                }
                              : slot === "card" && isGlassPack
                                ? {
                                    backgroundImage:
                                      scheme === "dark"
                                        ? "linear-gradient(135deg, rgba(255,255,255,0.20) 0%, rgba(26,33,46,0.72) 100%)"
                                        : "linear-gradient(135deg, rgba(255,255,255,0.98) 0%, rgba(236,241,248,0.82) 100%)",
                                  }
                                : { backgroundColor: hex }
                          }
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {settings.customThemes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[var(--kf-fg-muted)]">
                  已导入主题包
                </span>
                {settings.customThemes.map((custom) => (
                  <Button
                    key={custom.id}
                    size="sm"
                    variant={
                      activeThemeId === custom.id ? "default" : "outline"
                    }
                    onClick={() => selectThemePack(custom.id)}
                  >
                    {custom.name}
                  </Button>
                ))}
              </div>
            ) : null}

            {/* 仅保留 3 项壳层布局开关（单层条栏，不套叠卡片） */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-y border-[var(--kf-border)] py-3">
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  侧栏形态
                </span>
                <SegmentedControl
                  ariaLabel="侧栏形态"
                  size="sm"
                  value={settings.layout.sidebar}
                  onValueChange={(sidebar) =>
                    patchSettings({
                      layout: {
                        sidebar: sidebar as AppearanceSidebarVariant,
                      },
                    })
                  }
                  options={[
                    { value: "list", label: "完整列表" },
                    { value: "rail", label: "紧凑窄轨" },
                  ]}
                />
              </div>

              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  面板层次
                </span>
                <SegmentedControl
                  ariaLabel="面板层次"
                  size="sm"
                  value={settings.layout.panelChrome}
                  onValueChange={(panelChrome) =>
                    patchSettings({
                      layout: {
                        panelChrome:
                          panelChrome as AppearancePanelChromeVariant,
                      },
                    })
                  }
                  options={[
                    { value: "hairline", label: "描边" },
                    { value: "tonal", label: "色块" },
                    { value: "floating", label: "浮卡" },
                  ]}
                />
              </div>

              <div className="flex items-center gap-2.5">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  消息样式
                </span>
                <SegmentedControl
                  ariaLabel="消息样式"
                  size="sm"
                  value={settings.layout.chatFlow}
                  onValueChange={(chatFlow) =>
                    patchSettings({
                      layout: {
                        chatFlow: chatFlow as AppearanceChatFlowVariant,
                      },
                    })
                  }
                  options={[
                    { value: "document", label: "文档流" },
                    { value: "cards", label: "卡片气泡" },
                  ]}
                />
              </div>
            </div>

            <Surface padding="sm" className="grid gap-3">
              <WallpaperSelector
                wallpaper={settings.wallpaper}
                scheme={scheme}
                localDataUrl={previewLocalWallpaper}
                onLocalImageChange={setPreviewLocalWallpaper}
                onChange={(patch) => patchSettings({ wallpaper: patch })}
              />
            </Surface>
          </section>

          {/* ── 2. 真实工作台复刻预览（直接还原 KenFutWork 侧栏 + 会话 + 输入框） ── */}
          <section aria-labelledby="sec-workbench" className="grid gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="sec-workbench"
                className="kf-heading text-lg font-semibold"
              >
                工作台界面实时预览
              </h2>
              <span className="text-xs text-[var(--kf-fg-muted)]">
                会话流（
                {settings.layout.chatFlow === "document"
                  ? "文档流"
                  : "卡片气泡"}
                ）
              </span>
            </div>

            <div
              data-slot="workbench-live-preview"
              className={`grid min-h-[430px] overflow-hidden rounded-[var(--kf-radius-xl)] border border-[var(--kf-border)] ${
                wallpaperActive || liquidGlassActive
                  ? "bg-transparent shadow-[var(--kf-shadow-md)]"
                  : "bg-[var(--kf-bg-alt)]"
              } ${
                sidebarIsRail
                  ? "grid-cols-[56px_minmax(0,1fr)]"
                  : "grid-cols-1 sm:grid-cols-[236px_minmax(0,1fr)]"
              } ${isFloatingChrome || liquidGlassActive ? "gap-2.5 p-2.5" : ""}`}
              style={
                liquidGlassActive && !wallpaperActive
                  ? { backgroundImage: "var(--kf-bg-gradient)" }
                  : undefined
              }
            >
              {/* 左侧真实导航栏（遵循 Liquid Glass 控件挂玻璃、布局面板保持素净半透明原则） */}
              <aside
                aria-label="模拟工作台侧栏"
                className={`flex flex-col justify-between p-2.5 ${
                  liquidGlassActive
                    ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-sidebar)]/65 backdrop-blur-xl"
                    : isFloatingChrome
                      ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-sidebar)] shadow-[var(--kf-shadow-xs)]"
                      : isHairlineChrome
                        ? sidebarIsRail
                          ? "border-r border-[var(--kf-border)] bg-[var(--kf-sidebar)]"
                          : "border-b border-[var(--kf-border)] bg-[var(--kf-sidebar)] sm:border-r sm:border-b-0"
                        : "bg-[var(--kf-sidebar)]"
                }`}
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
                    {!sidebarIsRail ? (
                      <div className="flex items-center gap-2">
                        <span className="flex size-5 items-center justify-center rounded-[var(--kf-radius-xs)] bg-[var(--kf-primary)] font-mono text-[10px] font-bold text-[var(--kf-primary-fg)]">
                          K
                        </span>
                        <span className="text-sm font-semibold tracking-tight text-[var(--kf-fg)]">
                          KenFutWork
                        </span>
                      </div>
                    ) : null}
                    <ActionIcon
                      label="切换侧栏"
                      size="xs"
                      icon={<PanelLeftIcon className="size-3.5" />}
                      onClick={() =>
                        patchSettings({
                          layout: {
                            sidebar: sidebarIsRail ? "list" : "rail",
                          },
                        })
                      }
                    />
                  </div>

                  {!sidebarIsRail ? (
                    <SegmentedControl
                      ariaLabel="工作台模式预览"
                      size="sm"
                      value={previewMode}
                      onValueChange={setPreviewMode}
                      className="grid w-full grid-cols-3"
                      options={[
                        { value: "code", label: "Code" },
                        { value: "design", label: "Design" },
                        { value: "flow", label: "Flow" },
                      ]}
                    />
                  ) : null}

                  <div className="grid gap-0.5">
                    {[
                      { icon: BoxesIcon, label: "插件市场" },
                      { icon: SparklesIcon, label: "技能" },
                      { icon: WrenchIcon, label: "MCP 服务器" },
                    ].map(({ icon: Icon, label }) => (
                      <div
                        key={label}
                        className={`flex h-7 items-center gap-2 rounded-[var(--kf-radius-sm)] px-2 text-xs text-[var(--kf-fg-muted)] ${
                          sidebarIsRail ? "justify-center px-0" : ""
                        }`}
                      >
                        <Icon
                          aria-hidden="true"
                          className="size-3.5 shrink-0"
                        />
                        {!sidebarIsRail ? (
                          <span className="truncate">{label}</span>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  <Separator />

                  <div className="grid gap-0.5">
                    <div
                      className={`flex h-7 items-center justify-between rounded-[var(--kf-radius-sm)] px-2 text-xs text-[var(--kf-fg)] ${
                        sidebarIsRail ? "justify-center px-0" : ""
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <PlusIcon aria-hidden="true" className="size-3.5" />
                        {!sidebarIsRail ? "新建任务" : null}
                      </span>
                      {!sidebarIsRail ? (
                        <span className="font-mono text-[10px] text-[var(--kf-fg-subtle)]">
                          ⌘N
                        </span>
                      ) : null}
                    </div>
                    <div
                      className={`flex h-7 items-center justify-between rounded-[var(--kf-radius-sm)] px-2 text-xs text-[var(--kf-fg-muted)] ${
                        sidebarIsRail ? "justify-center px-0" : ""
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <SearchIcon aria-hidden="true" className="size-3.5" />
                        {!sidebarIsRail ? "搜索" : null}
                      </span>
                      {!sidebarIsRail ? (
                        <span className="font-mono text-[10px] text-[var(--kf-fg-subtle)]">
                          ⌘K
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {!sidebarIsRail ? (
                    <div className="grid gap-1 pt-1">
                      <span className="px-2 text-[11px] font-medium text-[var(--kf-fg-subtle)]">
                        项目
                      </span>
                      <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-[var(--kf-fg)]">
                        <FolderIcon
                          aria-hidden="true"
                          className="size-3.5 text-[var(--kf-fg-muted)]"
                        />
                        <span>KenFutWork</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-[var(--kf-radius-sm)] bg-[var(--kf-selected)] px-2.5 py-1.5 text-xs font-medium text-[var(--kf-fg)]">
                        <span className="truncate">设计系统组件统一</span>
                        <span className="shrink-0 text-[11px] text-[var(--kf-fg-subtle)]">
                          刚刚
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-[var(--kf-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--kf-fg-muted)]">
                        <span className="truncate">浅白液态玻璃动效调试</span>
                        <span className="shrink-0 text-[11px] text-[var(--kf-fg-subtle)]">
                          17分
                        </span>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div
                  className={`flex items-center justify-between border-t border-[var(--kf-border)] pt-2.5 ${
                    sidebarIsRail ? "justify-center" : "px-1"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="flex size-6 items-center justify-center rounded-full bg-[var(--kf-primary)] text-[11px] font-semibold text-[var(--kf-primary-fg)]">
                      K
                    </span>
                    {!sidebarIsRail ? (
                      <span className="text-xs font-medium text-[var(--kf-fg)]">
                        本地用户
                      </span>
                    ) : null}
                  </div>
                  {!sidebarIsRail ? (
                    <SettingsIcon
                      aria-hidden="true"
                      className="size-3.5 text-[var(--kf-fg-muted)]"
                    />
                  ) : null}
                </div>
              </aside>

              {/* 右侧真实会话区 + 底部输入作曲框 */}
              <div
                className={`flex min-w-0 flex-col justify-between ${
                  liquidGlassActive
                    ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-panel)]/55 backdrop-blur-md"
                    : isFloatingChrome
                      ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-panel)] shadow-[var(--kf-shadow-xs)]"
                      : "bg-[var(--kf-panel)]"
                }`}
              >
                <div className="flex items-center justify-between gap-3 border-b border-[var(--kf-border)] px-5 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-[var(--kf-fg)]">
                      设计系统组件统一
                    </span>
                    <Badge variant="secondary" size="sm">
                      {previewMode.toUpperCase()}
                    </Badge>
                  </div>
                  <Badge variant="success" size="sm">
                    运行完成
                  </Badge>
                </div>

                <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-5 py-5">
                  <div
                    className={
                      settings.layout.chatFlow === "cards"
                        ? "ml-auto max-w-md rounded-[var(--kf-radius-lg)] bg-[var(--kf-accent)] px-3.5 py-2.5 text-sm text-[var(--kf-accent-fg)]"
                        : "kf-prose border-l-2 border-[var(--kf-primary)] pl-3 text-sm text-[var(--kf-fg)]"
                    }
                  >
                    把全站基础控件收归 @kenfutwork/ui 并同步浅白液态玻璃主题
                  </div>
                  <div
                    className={
                      settings.layout.chatFlow === "cards"
                        ? "max-w-xl rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)] px-4 py-3 text-sm text-[var(--kf-fg)] shadow-[var(--kf-shadow-xs)]"
                        : "kf-prose text-sm leading-relaxed text-[var(--kf-fg)]"
                    }
                  >
                    已完成 18 组原语收口 · 当前主题 {activeThemeName}（
                    {scheme === "dark" ? "深色" : "浅色"}）
                  </div>
                </div>

                {/* 复刻真实工作台底部输入框 */}
                <div className="mx-auto w-full max-w-2xl px-5 pb-4">
                  <div
                    data-glass-host={liquidGlassActive ? "" : undefined}
                    className={`rounded-[var(--kf-radius-lg)] border border-[var(--kf-border-strong)] bg-[var(--kf-card)] shadow-[var(--kf-shadow-xs)] ${
                      liquidGlassActive
                        ? "relative isolate overflow-visible rounded-[22px]"
                        : "overflow-hidden"
                    }`}
                  >
                    {liquidGlassActive ? (
                      <LiquidGlassSurfaceOverlay
                        surface="frosted"
                        floating
                        swell={false}
                      />
                    ) : null}
                    <div className="flex items-center gap-3 border-b border-[var(--kf-border)] bg-[var(--kf-bg-alt)]/60 px-3.5 py-1.5 text-xs text-[var(--kf-fg-muted)]">
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--kf-fg)]">
                        <FolderIcon aria-hidden="true" className="size-3.5" />
                        KenFutWork
                        <ChevronDownIcon
                          aria-hidden="true"
                          className="size-3"
                        />
                      </span>
                      <span>媒体模型</span>
                    </div>
                    <div className="px-3.5 pt-2.5 pb-2">
                      <Input
                        aria-label="模拟对话输入"
                        placeholder="输入消息"
                        readOnly
                        className="h-8 border-0 bg-transparent px-0 text-sm focus-visible:bg-transparent"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
                      <div className="flex items-center gap-2 text-xs text-[var(--kf-fg-muted)]">
                        <span className="inline-flex size-6 items-center justify-center rounded-[var(--kf-radius-sm)] hover:bg-[var(--kf-surface-hover)]">
                          <PlusIcon aria-hidden="true" className="size-3.5" />
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-[var(--kf-radius-sm)] px-1.5 py-0.5 font-medium text-[var(--kf-warning)]">
                          自主 · 完全访问
                          <ChevronDownIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-xs text-[var(--kf-fg-muted)]">
                          Claude Sonnet 4
                          <ChevronDownIcon
                            aria-hidden="true"
                            className="size-3"
                          />
                        </span>
                        <Button
                          size="icon-sm"
                          aria-label="发送模拟消息"
                          className="rounded-full"
                        >
                          <ArrowUpIcon
                            aria-hidden="true"
                            className="size-3.5"
                          />
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* ── 3. Layer 1 基础原语活体矩阵（遵循「禁止容器套容器」与主次按钮光学规范） ── */}
          <section aria-labelledby="sec-primitives" className="grid gap-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="sec-primitives"
                className="kf-heading text-lg font-semibold"
              >
                Layer 1 基础原语矩阵
              </h2>
              <span className="text-xs text-[var(--kf-fg-muted)]">
                单层容器 · 统一控件高度 · 主次层级分明
              </span>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">按钮层级与光学一致性</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="default">主操作</Button>
                  <Button variant="outline">次要操作</Button>
                  <Button variant="ghost">无底色操作</Button>
                  <Button variant="destructive">危险删除</Button>
                  <Button variant="link">文本链接</Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="default">确认保存</Button>
                  <Button variant="outline">取消</Button>
                  <Button variant="outline">重置</Button>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="outline">悬停提示</Button>
                    </TooltipTrigger>
                    <TooltipContent>统一标准高度与等宽描边</TooltipContent>
                  </Tooltip>
                </div>
                <Separator />
                <div className="grid gap-2">
                  <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                    嵌套按钮组（相邻融合、图标展开与连体菜单）
                  </span>
                  <ButtonGroup
                    size="sm"
                    aria-label="嵌套液态按钮组示例"
                    className="flex-wrap"
                  >
                    <ButtonGroup size="sm">
                      <ButtonGroupItem
                        reveal="返回"
                        onClick={() => setDemoNotice("触发嵌套按钮组：返回")}
                      >
                        <ArrowLeftIcon aria-hidden="true" />
                      </ButtonGroupItem>
                    </ButtonGroup>
                    <ButtonGroup size="sm">
                      <ButtonGroupItem
                        onClick={() => setDemoNotice("触发嵌套按钮组：归档")}
                      >
                        归档
                      </ButtonGroupItem>
                      <ButtonGroupSeparator />
                      <ButtonGroupItem
                        onClick={() => setDemoNotice("触发嵌套按钮组：标记")}
                      >
                        标记
                      </ButtonGroupItem>
                    </ButtonGroup>
                    <ButtonGroup size="sm">
                      <ButtonGroupItem
                        reveal="稍后提醒"
                        onClick={() =>
                          setDemoNotice("触发嵌套按钮组：稍后提醒")
                        }
                      >
                        <ClockIcon aria-hidden="true" />
                      </ButtonGroupItem>
                    </ButtonGroup>
                    <DropdownMenu glassBehavior="stretch">
                      <ButtonGroup size="sm">
                        <DropdownMenuTrigger asChild>
                          <ButtonGroupItem aria-label="更多按钮组操作">
                            <MoreHorizontalIcon aria-hidden="true" />
                          </ButtonGroupItem>
                        </DropdownMenuTrigger>
                      </ButtonGroup>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={openExportDialog}>
                          导出主题包 JSON
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={openAgentThemeDialog}>
                          从 Agent 生成变种
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </ButtonGroup>
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">表单输入、选择与开关</h3>
                <FormField
                  label="网关地址"
                  hint="聚焦仅变化描边与底色"
                  error={urlError}
                  required
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      type="url"
                      autoComplete="off"
                      spellCheck={false}
                      value={providerUrl}
                      onChange={(e) => handleUrlChange(e.currentTarget.value)}
                      placeholder="https://api.example.test/v1"
                    />
                  )}
                </FormField>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                      默认模型选择
                    </span>
                    <Select
                      value={selectedModel}
                      onValueChange={setSelectedModel}
                    >
                      <SelectTrigger aria-label="默认模型">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="claude-sonnet-4">
                          Claude Sonnet 4
                        </SelectItem>
                        <SelectItem value="gpt-5.4">GPT-5.4</SelectItem>
                        <SelectItem value="gemini-2.5-pro">
                          Gemini 2.5 Pro
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* 开关与勾选框统一行高（h-8）且右侧控件同轴对齐 */}
                  <div className="grid gap-1 self-end">
                    <div className="flex h-8 items-center justify-between gap-3">
                      <Label
                        htmlFor="ds-canvas-follow"
                        className="cursor-pointer text-xs font-normal"
                      >
                        画布跟随主题
                      </Label>
                      <Switch
                        id="ds-canvas-follow"
                        checked={autoFollowCanvas}
                        onCheckedChange={setAutoFollowCanvas}
                      />
                    </div>
                    <div className="flex h-8 items-center justify-between gap-3">
                      <Label
                        htmlFor="ds-strict-contrast"
                        className="cursor-pointer text-xs font-normal"
                      >
                        开启对比度校验
                      </Label>
                      <Checkbox
                        id="ds-strict-contrast"
                        checked={strictContrast}
                        onCheckedChange={(checked) =>
                          setStrictContrast(checked === true)
                        }
                      />
                    </div>
                  </div>
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  统一弹窗规格（sm / md / lg / xl）与浮层
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => setDialogSize("md")}
                  >
                    Dialog · MD
                  </Button>
                  {(["sm", "lg", "xl"] as const).map((sz) => (
                    <Button
                      key={sz}
                      variant="outline"
                      size="sm"
                      onClick={() => setDialogSize(sz)}
                    >
                      Dialog · {sz.toUpperCase()}
                    </Button>
                  ))}
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => setConfirmOpen(true)}
                  >
                    ConfirmDialog
                  </Button>
                  <Sheet>
                    <SheetTrigger asChild>
                      <Button variant="outline" size="sm">
                        右侧 Sheet 抽屉
                      </Button>
                    </SheetTrigger>
                    <SheetContent side="right">
                      <SheetHeader>
                        <SheetTitle>属性检查器</SheetTitle>
                        <SheetDescription>
                          统一令牌 · 焦点管理 · 滚动隔离
                        </SheetDescription>
                      </SheetHeader>
                      <SheetBody>
                        <Textarea
                          aria-label="备注"
                          placeholder="输入节点说明…"
                        />
                      </SheetBody>
                      <SheetFooter showCloseButton />
                    </SheetContent>
                  </Sheet>
                </div>

                <Separator />

                <div className="flex flex-wrap items-center gap-2">
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm">
                        <SlidersHorizontalIcon
                          aria-hidden="true"
                          className="size-3.5"
                        />
                        Popover 参数浮层
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent>
                      <div className="grid gap-2">
                        <span className="text-xs font-semibold">
                          渲染与 DPI 采样
                        </span>
                        <Progress value={84} label="令牌覆盖率" />
                        <p className="text-xs text-[var(--kf-fg-muted)]">
                          1px 描边 · 进度条跟随主题色
                        </p>
                      </div>
                    </PopoverContent>
                  </Popover>

                  <DropdownMenu glassBehavior="grow">
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm">
                        <MoreHorizontalIcon
                          aria-hidden="true"
                          className="size-3.5"
                        />
                        DropdownMenu
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuLabel>主题包操作</DropdownMenuLabel>
                      <DropdownMenuItem onSelect={openExportDialog}>
                        导出 JSON
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={openAgentThemeDialog}>
                        从 Agent 创建变种
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive">
                        删除自定义主题
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  语义徽章、标签页与空态
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="default">主语义</Badge>
                  <Badge variant="secondary">中性</Badge>
                  <Badge variant="outline">描边</Badge>
                  <Badge variant="success">已通过</Badge>
                  <Badge variant="warning">待核验</Badge>
                  <Badge variant="destructive">已阻断</Badge>
                  <Badge variant="info">同步中</Badge>
                  <Badge flow variant="info">
                    New
                  </Badge>
                  <Kbd>⌘</Kbd>
                  <Kbd>K</Kbd>
                </div>

                <Tabs defaultValue="surfaces">
                  <TabsList>
                    <TabsTrigger value="surfaces">表面层级</TabsTrigger>
                    <TabsTrigger value="empty">规范空态</TabsTrigger>
                    <TabsTrigger value="skeleton">加载骨架</TabsTrigger>
                  </TabsList>
                  <TabsContent value="surfaces">
                    {/* 用平铺色块表达表面层级，避免在卡片内部再套带边框卡片 */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-[var(--kf-radius-md)] bg-[var(--kf-bg)] p-3 text-xs text-[var(--kf-fg)]">
                        Inset 底面
                      </div>
                      <div className="rounded-[var(--kf-radius-md)] bg-[var(--kf-bg-alt)] p-3 text-xs text-[var(--kf-fg)]">
                        Tonal 层次
                      </div>
                      <div className="kf-glass-surface rounded-[var(--kf-radius-md)] p-3 text-xs text-[var(--kf-fg)]">
                        Glass 材质
                      </div>
                    </div>
                  </TabsContent>
                  <TabsContent value="empty">
                    <EmptyState
                      plain
                      icon={<FolderOpenIcon className="size-5" />}
                      title="暂无保存的主题包"
                      description="导入标准 JSON 或交由 Agent 生成"
                      action={
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={openAgentThemeDialog}
                        >
                          <LayoutGridIcon
                            aria-hidden="true"
                            className="size-3.5"
                          />
                          新建主题包
                        </Button>
                      }
                    />
                  </TabsContent>
                  <TabsContent value="skeleton">
                    <div className="grid gap-2 py-2">
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-4 w-full" />
                      <Skeleton className="h-8 w-36" />
                    </div>
                  </TabsContent>
                </Tabs>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  异步动作、滑块、防误触与日期滚轮
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <ActionButton
                    pendingLabel="同步中"
                    successLabel="已同步"
                    resetAfter={2200}
                    onAction={async () => {
                      await new Promise((resolve) => setTimeout(resolve, 420));
                    }}
                  >
                    同步主题包
                  </ActionButton>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const dispatched = dispatchGlassToast({
                        title: `当前主题：${activeThemeName}`,
                        description: "多主题下自动适配对应通知外观",
                        variant: "success",
                        duration: 3000,
                      });
                      if (!dispatched) {
                        setDemoNotice(`已发送通知：${activeThemeName}`);
                      }
                    }}
                  >
                    触发通知
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setAlertOpen(true)}
                  >
                    AlertDialog
                  </Button>
                  <Popover glassBehavior="morph">
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm">
                        Morph 浮层
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent>
                      <PopoverHeader>
                        <PopoverTitle>光学变形浮层</PopoverTitle>
                        <PopoverDescription>
                          按钮融展 · 多主题适配
                        </PopoverDescription>
                      </PopoverHeader>
                      <div className="mt-3 flex justify-end">
                        <PopoverClose>完成</PopoverClose>
                      </div>
                    </PopoverContent>
                  </Popover>
                  <DropdownMenu glassBehavior="stretch">
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm">
                        Stretch 菜单
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onSelect={openExportDialog}>
                        导出配置
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={openAgentThemeDialog}>
                        生成主题指令
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {demoNotice ? (
                  <p
                    role="status"
                    className="text-xs text-[var(--kf-fg-muted)]"
                  >
                    {demoNotice}
                  </p>
                ) : null}

                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--kf-fg-muted)]">
                    <span>折射与采样精度</span>
                    <span className="font-mono tabular-nums">
                      {sliderDemoValue}%
                    </span>
                  </div>
                  <Slider
                    aria-label="折射与采样精度"
                    min={0}
                    max={100}
                    step={2}
                    value={sliderDemoValue}
                    onValueChange={setSliderDemoValue}
                  />
                </div>

                <SlideToConfirm
                  size="sm"
                  pendingLabel="清理中"
                  successLabel="已重置"
                  resetAfter={2200}
                  onConfirm={async () => {
                    await new Promise((resolve) => setTimeout(resolve, 360));
                  }}
                >
                  向右滑动重置演示状态
                </SlideToConfirm>

                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--kf-fg-muted)]">
                    <span>计划发布日期（DateReel）</span>
                    <span className="font-mono tabular-nums">
                      {reelDateValue ?? "未选择"}
                    </span>
                  </div>
                  <DateReel
                    mode="date"
                    aria-label="计划发布日期"
                    value={reelDateValue}
                    onValueChange={setReelDateValue}
                  />
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  多层搜索、分组选择、折叠面板与分区栏
                </h3>
                <SearchField
                  label="演示多层搜索"
                  placeholder="搜索风格包或快捷命令…"
                  onAction={(item, layer) => {
                    if (layer.value === "themes") {
                      selectThemePack(item.value);
                    } else if (item.value === "export") {
                      openExportDialog();
                    } else if (item.value === "agent") {
                      openAgentThemeDialog();
                    }
                  }}
                  layers={[
                    {
                      value: "themes",
                      label: "风格包",
                      icon: <SparklesIcon className="size-3.5" />,
                      items: BUILTIN_STYLE_PACKS.map((pack) => ({
                        value: pack.id,
                        label: pack.name,
                        description: pack.tagline,
                      })),
                    },
                    {
                      value: "actions",
                      label: "快捷操作",
                      icon: <WrenchIcon className="size-3.5" />,
                      items: [
                        {
                          value: "export",
                          label: "导出当前主题包 JSON",
                          keywords: ["json", "export"],
                        },
                        {
                          value: "agent",
                          label: "用 Agent 生成变种主题",
                          keywords: ["agent", "theme"],
                        },
                      ],
                    },
                  ]}
                />

                <SelectField
                  label="可搜索分组选择器"
                  placeholder="选择供应商"
                  search="筛选供应商"
                  value={selectedProvider}
                  onValueChange={setSelectedProvider}
                  options={[
                    { value: "anthropic", label: "Anthropic", group: "国际" },
                    { value: "openai", label: "OpenAI", group: "国际" },
                    { value: "deepseek", label: "DeepSeek", group: "国产" },
                    { value: "qwen", label: "通义千问", group: "国产" },
                  ]}
                />

                <Accordion type="single" collapsible defaultValue="ds-q1">
                  <AccordionItem value="ds-q1">
                    <AccordionTrigger>
                      如何保持多主题与液态玻璃兼容？
                    </AccordionTrigger>
                    <AccordionContent>
                      统一组件出口 · 按需加载 WebGL2
                    </AccordionContent>
                  </AccordionItem>
                  <AccordionItem value="ds-q2">
                    <AccordionTrigger>
                      如何自定义并分发主题包？
                    </AccordionTrigger>
                    <AccordionContent>
                      标准 JSON 导出 · Agent 生成变种
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>

                <TabBar
                  aria-label="设计系统分区"
                  value={tabBarSection}
                  onValueChange={setTabBarSection}
                  items={[
                    {
                      value: "overview",
                      label: "总览",
                      icon: <LayoutGridIcon className="size-4" />,
                    },
                    {
                      value: "tokens",
                      label: "令牌",
                      icon: <SlidersHorizontalIcon className="size-4" />,
                    },
                    {
                      value: "motion",
                      label: "动效",
                      icon: <SparklesIcon className="size-4" />,
                    },
                  ]}
                >
                  <TabBarPanel value="overview">
                    <p className="text-xs text-[var(--kf-fg-muted)]">
                      22 组多主题基础原语
                    </p>
                  </TabBarPanel>
                  <TabBarPanel value="tokens">
                    <p className="text-xs text-[var(--kf-fg-muted)]">
                      统一语义 CSS 令牌变量
                    </p>
                  </TabBarPanel>
                  <TabBarPanel value="motion">
                    <p className="text-xs text-[var(--kf-fg-muted)]">
                      明暗切换光带扫屏转场
                    </p>
                  </TabBarPanel>
                </TabBar>
              </Surface>
            </div>
          </section>

          {/* ── 3.5 可选液态玻璃光学组件实验室（按需懒加载） ── */}
          <section aria-labelledby="sec-liquid-glass" className="grid gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2
                  id="sec-liquid-glass"
                  className="kf-heading text-lg font-semibold"
                >
                  液态玻璃光学动效实验室
                </h2>
                <p className="text-xs text-[var(--kf-fg-muted)]">
                  <code className="font-mono">@kenfutwork/ui/liquid-glass</code>{" "}
                  按需加载
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activePack.id !== "liquid-glass" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      selectThemePack("liquid-glass");
                      setGlassLabExpanded(true);
                    }}
                  >
                    切换至液态玻璃风格
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant={glassLabExpanded ? "outline" : "default"}
                  onClick={() => setGlassLabExpanded((open) => !open)}
                >
                  {glassLabExpanded ? "收起光学实验室" : "加载液态玻璃组件预览"}
                </Button>
              </div>
            </div>

            {glassLabExpanded ? (
              <Suspense
                fallback={
                  <div className="grid gap-2 py-4">
                    <Skeleton className="h-5 w-48" />
                    <Skeleton className="h-44 w-full" />
                  </div>
                }
              >
                <LazyLiquidGlassLab scheme={scheme} />
              </Suspense>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)]/80 px-4 py-3 text-xs text-[var(--kf-fg-muted)]">
                <span>当前主题包：{activeThemeName} · 光学组件未加载</span>
                <Badge variant="outline" size="sm">
                  按需加载 · 0 KB 首屏占用
                </Badge>
              </div>
            )}
          </section>

          {/* ── 4. WCAG 对比度实时校验表 ── */}
          <section aria-labelledby="sec-contrast" className="grid gap-3">
            <h2 id="sec-contrast" className="kf-heading text-lg font-semibold">
              当前风格包 WCAG 2.1 对比度实测
            </h2>
            <Table regionLabel="WCAG 对比度检查表">
              <TableCaption>
                {activeThemeName}（{scheme === "dark" ? "深色" : "浅色"}）· 正文
                ≥ 4.5:1 · 控件 ≥ 3.0:1
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>语义配对</TableHead>
                  <TableHead>前景色</TableHead>
                  <TableHead>背景色</TableHead>
                  <TableHead className="text-right">实测比值</TableHead>
                  <TableHead className="text-right">底线</TableHead>
                  <TableHead>状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {contrastReport.checks.map((row) => (
                  <TableRow key={row.pair}>
                    <TableCell className="font-medium">{row.pair}</TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                        <span
                          aria-hidden="true"
                          className="size-3 rounded-[2px] border border-[var(--kf-border-strong)]"
                          style={{ backgroundColor: row.foreground }}
                        />
                        {row.foreground}
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                        <span
                          aria-hidden="true"
                          className="size-3 rounded-[2px] border border-[var(--kf-border-strong)]"
                          style={{ backgroundColor: row.background }}
                        />
                        {row.background}
                      </span>
                    </TableCell>
                    <TableCell numeric>{row.ratio.toFixed(2)}:1</TableCell>
                    <TableCell numeric>{row.minimum.toFixed(1)}:1</TableCell>
                    <TableCell>
                      <Badge
                        size="sm"
                        variant={row.passed ? "success" : "destructive"}
                      >
                        {row.passed ? "通过" : "低于底线"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </main>

        {/* ── 标准弹窗演示 ── */}
        <Dialog
          open={dialogSize !== null}
          onOpenChange={(open) => {
            if (!open) setDialogSize(null);
          }}
        >
          <DialogContent size={dialogSize ?? "md"}>
            <DialogHeader>
              <DialogTitle>
                标准弹窗规格：{(dialogSize ?? "md").toUpperCase()}
              </DialogTitle>
              <DialogDescription>
                共享 Header / Body / Footer 规格与滚动隔离
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <p className="text-sm text-[var(--kf-fg-muted)]">
                当前主题包：{activeThemeName}
              </p>
            </DialogBody>
            <DialogFooter showCloseButton>
              <Button onClick={() => setDialogSize(null)}>确认</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ── 主题包 JSON 导入 / 导出弹窗 ── */}
        <Dialog
          open={packDialogMode === "json"}
          onOpenChange={(open) => {
            if (!open) setPackDialogMode(null);
          }}
        >
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>导入 / 导出标准主题包</DialogTitle>
              <DialogDescription>
                支持 schemaVersion 1 与 zones 分区规范
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <Textarea
                rows={10}
                aria-label="标准主题包 JSON"
                value={packJsonDraft}
                onChange={(event) => setPackJsonDraft(event.target.value)}
                className="font-mono text-xs"
              />
              {packFeedback ? (
                <p
                  role={packFeedback.kind === "error" ? "alert" : "status"}
                  className={
                    packFeedback.kind === "error"
                      ? "text-xs text-[var(--kf-destructive)]"
                      : "text-xs text-[var(--kf-success)]"
                  }
                >
                  {packFeedback.text}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={async () => {
                  const ok = await copyTextToClipboard(packJsonDraft);
                  setPackFeedback(
                    ok
                      ? { kind: "ok", text: "已复制主题包 JSON" }
                      : {
                          kind: "error",
                          text: "复制失败 · 请从文本框手动复制",
                        },
                  );
                }}
              >
                <DownloadIcon aria-hidden="true" className="size-3.5" />
                复制 JSON
              </Button>
              <Button onClick={handleApplyImportedJson}>导入并应用</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ── 从 Agent 创建主题弹窗 ── */}
        <Dialog
          open={packDialogMode === "agent"}
          onOpenChange={(open) => {
            if (!open) setPackDialogMode(null);
          }}
        >
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>从 Agent 创建主题包</DialogTitle>
              <DialogDescription>
                基于「{activeThemeName}」生成标准主题创建指令
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <FormField label="风格描述">
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    value={agentNeed}
                    onChange={(event) => {
                      const next = event.target.value;
                      setAgentNeed(next);
                      setGeneratedPrompt(
                        buildAgentThemePrompt({
                          basePackId: activePack.id,
                          basePackName: activeThemeName,
                          requirement: next,
                        }),
                      );
                    }}
                    placeholder="例如：浅白液态玻璃配青灰强调色"
                  />
                )}
              </FormField>
              <Textarea
                rows={8}
                readOnly
                aria-label="Agent 主题创建指令"
                value={generatedPrompt}
                className="font-mono text-xs"
              />
              {packFeedback ? (
                <p
                  role={packFeedback.kind === "error" ? "alert" : "status"}
                  className={
                    packFeedback.kind === "error"
                      ? "text-xs text-[var(--kf-destructive)]"
                      : "text-xs text-[var(--kf-success)]"
                  }
                >
                  {packFeedback.text}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={() => setPackDialogMode(null)}>
                关闭
              </Button>
              <Button
                onClick={async () => {
                  const ok = await copyTextToClipboard(generatedPrompt);
                  setPackFeedback(
                    ok
                      ? { kind: "ok", text: "已复制 Agent 指令" }
                      : {
                          kind: "error",
                          text: "复制失败 · 请从文本框手动复制",
                        },
                  );
                }}
              >
                <CopyIcon aria-hidden="true" className="size-3.5" />
                复制指令
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="删除自定义主题包？"
          description="删除后恢复为当前默认风格包"
          confirmLabel="确认删除"
          cancelLabel="保留"
          destructive
          onConfirm={() => setConfirmOpen(false)}
        />

        <AlertDialog open={alertOpen} onOpenChange={setAlertOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>应用主题更改？</AlertDialogTitle>
              <AlertDialogDescription>
                弹窗与浮层即时同步当前主题
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction onClick={() => setAlertOpen(false)}>
                应用
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TooltipProvider>
  );
}
