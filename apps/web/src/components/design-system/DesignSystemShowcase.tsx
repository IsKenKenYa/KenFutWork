"use client";

import {
  type AppearanceBorderStyle,
  type AppearanceChatFlowVariant,
  type AppearanceDensityLevel,
  type AppearanceMotionLevel,
  type AppearanceNeutralPalette,
  type AppearancePanelChromeVariant,
  type AppearanceRadiusScale,
  type AppearanceSettings,
  type AppearanceSidebarVariant,
  DEFAULT_APPEARANCE_SETTINGS,
  mergeAppearanceSettings,
  type StylePackId,
} from "@kenfutwork/shared";
import {
  ActionIcon,
  applyAppearanceToDocument,
  Badge,
  BUILTIN_STYLE_PACKS,
  Button,
  Checkbox,
  ConfirmDialog,
  CURATED_ACCENT_PRESETS,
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
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  EmptyState,
  evaluatePaletteContrast,
  FormField,
  getBuiltinStylePack,
  Input,
  Kbd,
  Label,
  NEUTRAL_PALETTE_OPTIONS,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  type ResolvedColorScheme,
  resolveBuiltinStylePack,
  resolveCanvasThemeId,
  SegmentedControl,
  Select,
  SelectContent,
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
  Surface,
  Switch,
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
} from "@kenfutwork/ui";
import {
  CheckIcon,
  Code2Icon,
  CommandIcon,
  FolderOpenIcon,
  LayersIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  RotateCcwIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  SunIcon,
  TerminalIcon,
} from "lucide-react";
import Link from "next/link";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

const LazyLiquidGlassLab = lazy(() => import("./LiquidGlassLab"));

/** 活体组件矩阵与五维风格实验室：所有改动即时作用到预览根容器，便于人工视觉验收与对比度巡检。 */
export function DesignSystemShowcase() {
  const [scheme, setScheme] = useState<ResolvedColorScheme>("light");
  const [settings, setSettings] = useState<AppearanceSettings>(
    DEFAULT_APPEARANCE_SETTINGS,
  );
  const [dialogSize, setDialogSize] = useState<DialogSize | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-4");
  const [autoFollowCanvas, setAutoFollowCanvas] = useState(true);
  const [strictContrast, setStrictContrast] = useState(true);
  const [providerUrl, setProviderUrl] = useState("https://api.example.test/v1");
  const [urlError, setUrlError] = useState<string | undefined>(undefined);
  const [glassLabExpanded, setGlassLabExpanded] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const activePackId = (
    scheme === "dark" ? settings.darkThemeId : settings.lightThemeId
  ) as StylePackId;
  const activePack = resolveBuiltinStylePack(activePackId);

  useEffect(() => {
    if (!stageRef.current) return;
    applyAppearanceToDocument(settings, scheme, stageRef.current);
    stageRef.current.setAttribute("data-kf-scope", scheme);
  }, [settings, scheme]);

  const contrastReport = useMemo(() => {
    const base = activePack.palettes[scheme];
    return evaluatePaletteContrast({
      ...base,
      ...(settings.accentOverride ? { primary: settings.accentOverride } : {}),
    });
  }, [activePack, scheme, settings.accentOverride]);

  const canvasMappedTheme = useMemo(
    () => resolveCanvasThemeId(settings, scheme),
    [settings, scheme],
  );

  function patchSettings(patch: Parameters<typeof mergeAppearanceSettings>[1]) {
    setSettings((current) => mergeAppearanceSettings(current, patch));
  }

  function selectPack(packId: StylePackId) {
    const pack = getBuiltinStylePack(packId);
    if (packId === "liquid-glass") {
      setGlassLabExpanded(true);
    }
    patchSettings({
      lightThemeId: packId,
      darkThemeId: packId,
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
      setUrlError("请输入供应商网关地址。");
    } else if (!/^https?:\/\//.test(next.trim())) {
      setUrlError("地址必须以 http:// 或 https:// 开头。");
    } else {
      setUrlError(undefined);
    }
  }

  return (
    <TooltipProvider>
      <div
        ref={stageRef}
        data-kf-root="true"
        data-kf-scope={scheme}
        data-kf-pack={activePack.id}
        className="min-h-dvh bg-[var(--kf-bg)] text-[var(--kf-fg)] transition-[background-color,color] duration-[var(--kf-duration-base)]"
        style={{ fontFamily: "var(--kf-font-sans)" }}
      >
        <a
          href="#ds-main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[var(--kf-radius-md)] focus:bg-[var(--kf-primary)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--kf-primary-fg)]"
        >
          跳至正文内容
        </a>

        <header className="sticky top-0 z-30 border-b border-[var(--kf-border)] bg-[var(--kf-panel)]/95 backdrop-blur-sm">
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
                  {activePack.name} · {scheme === "dark" ? "深色" : "浅色"} ·
                  画布联动 {canvasMappedTheme}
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
                onValueChange={setScheme}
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
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSettings(DEFAULT_APPEARANCE_SETTINGS);
                  setScheme("light");
                  setGlassLabExpanded(false);
                }}
              >
                <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                重置默认
              </Button>
              <Button variant="secondary" size="sm" asChild>
                <Link href="/workbench">返回工作台</Link>
              </Button>
            </nav>
          </div>
        </header>

        <main
          id="ds-main"
          tabIndex={-1}
          className="mx-auto grid max-w-7xl gap-8 px-4 py-8 sm:px-6"
        >
          {/* ── 1. 五维风格控制台 ── */}
          <section aria-labelledby="sec-controls" className="grid gap-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2
                  id="sec-controls"
                  className="kf-heading text-lg font-semibold"
                >
                  五维风格与结构变体控制台
                </h2>
                <p className="text-xs text-[var(--kf-fg-muted)]">
                  CSS 令牌单帧驱动 · 4 项壳层变体
                </p>
              </div>
              <Badge variant={contrastReport.passed ? "success" : "warning"}>
                {contrastReport.passed
                  ? "WCAG 对比度全部通过"
                  : "当前强调色存在低对比风险"}
              </Badge>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {BUILTIN_STYLE_PACKS.map((pack) => {
                const selected = pack.id === activePack.id;
                const swatch = pack.swatches[scheme];
                return (
                  <button
                    key={pack.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectPack(pack.id)}
                    className={`group flex cursor-pointer flex-col gap-3 rounded-[var(--kf-radius-lg)] border p-3.5 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)] ${
                      selected
                        ? "border-[var(--kf-primary)] bg-[var(--kf-card)] shadow-[var(--kf-shadow-sm)]"
                        : "border-[var(--kf-border)] bg-[var(--kf-card)]/80 hover:border-[var(--kf-border-strong)]"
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
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <Surface padding="md" className="grid gap-4 lg:grid-cols-3">
              <div className="grid gap-3">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  中性灰阶与克制强调色
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {NEUTRAL_PALETTE_OPTIONS.map((item) => {
                    const active = settings.neutralPalette === item.id;
                    return (
                      <Button
                        key={item.id}
                        size="xs"
                        variant={active ? "default" : "outline"}
                        onClick={() =>
                          patchSettings({
                            neutralPalette: item.id as AppearanceNeutralPalette,
                          })
                        }
                      >
                        <span
                          aria-hidden="true"
                          className="size-2.5 rounded-full border border-black/20"
                          style={{ backgroundColor: item.preview[scheme] }}
                        />
                        {item.label}
                      </Button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant={
                      settings.accentOverride === null ? "secondary" : "ghost"
                    }
                    onClick={() => patchSettings({ accentOverride: null })}
                  >
                    随风格包
                  </Button>
                  {CURATED_ACCENT_PRESETS.map((preset) => {
                    const color = preset[scheme];
                    const active = settings.accentOverride === color;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-label={`强调色：${preset.label}`}
                        aria-pressed={active}
                        onClick={() => patchSettings({ accentOverride: color })}
                        className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform hover:scale-105 ${
                          active
                            ? "border-[var(--kf-fg)] ring-2 ring-[var(--kf-focus-ring)]"
                            : "border-[var(--kf-border-strong)]"
                        }`}
                        style={{ backgroundColor: color }}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-3">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  几何、边框与动效强度
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <SegmentedControl
                    ariaLabel="圆角刻度"
                    size="sm"
                    value={settings.geometry.radius}
                    onValueChange={(radius) =>
                      patchSettings({
                        geometry: { radius: radius as AppearanceRadiusScale },
                      })
                    }
                    options={[
                      { value: "sharp", label: "零圆角" },
                      { value: "compact", label: "紧凑" },
                      { value: "default", label: "标准" },
                      { value: "soft", label: "柔和" },
                    ]}
                  />
                  <SegmentedControl
                    ariaLabel="边框风格"
                    size="sm"
                    value={settings.geometry.borderStyle}
                    onValueChange={(borderStyle) =>
                      patchSettings({
                        geometry: {
                          borderStyle: borderStyle as AppearanceBorderStyle,
                        },
                      })
                    }
                    options={[
                      { value: "hairline", label: "发丝描边" },
                      { value: "contrast", label: "高对比" },
                      { value: "borderless", label: "无框" },
                    ]}
                  />
                  <SegmentedControl
                    ariaLabel="动效强度"
                    size="sm"
                    value={settings.geometry.motion}
                    onValueChange={(motion) =>
                      patchSettings({
                        geometry: { motion: motion as AppearanceMotionLevel },
                      })
                    }
                    options={[
                      { value: "standard", label: "标准" },
                      { value: "reduced", label: "克制" },
                      { value: "none", label: "关闭" },
                    ]}
                  />
                </div>
              </div>

              <div className="grid gap-3">
                <span className="text-xs font-medium text-[var(--kf-fg-muted)]">
                  四项工作台壳层变体
                </span>
                <div className="flex flex-wrap items-center gap-2">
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
                  <SegmentedControl
                    ariaLabel="对话流风格"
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
                  <SegmentedControl
                    ariaLabel="信息密度"
                    size="sm"
                    value={settings.layout.density}
                    onValueChange={(density) =>
                      patchSettings({
                        layout: { density: density as AppearanceDensityLevel },
                      })
                    }
                    options={[
                      { value: "compact", label: "紧凑" },
                      { value: "default", label: "标准" },
                      { value: "spacious", label: "舒展" },
                    ]}
                  />
                </div>
              </div>
            </Surface>
          </section>

          {/* ── 2. 迷你工作台实景预览（直观验证四项壳层变体） ── */}
          <section aria-labelledby="sec-workbench" className="grid gap-3">
            <h2 id="sec-workbench" className="kf-heading text-lg font-semibold">
              工作台壳层实时预览
            </h2>
            <div
              className={`grid min-h-[260px] overflow-hidden rounded-[var(--kf-radius-xl)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] ${
                settings.layout.panelChrome === "floating" ? "gap-2 p-2" : ""
              }`}
              style={{
                gridTemplateColumns:
                  settings.layout.sidebar === "rail"
                    ? "56px minmax(0, 1fr)"
                    : "220px minmax(0, 1fr)",
              }}
            >
              <aside
                aria-label="模拟侧栏"
                className={`flex flex-col gap-2 bg-[var(--kf-sidebar)] p-2.5 ${
                  settings.layout.panelChrome === "floating"
                    ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)]"
                    : settings.layout.panelChrome === "hairline"
                      ? "border-r border-[var(--kf-border)]"
                      : ""
                }`}
              >
                <div className="flex items-center justify-between px-1">
                  {settings.layout.sidebar === "list" ? (
                    <span className="text-xs font-semibold text-[var(--kf-fg)]">
                      项目任务
                    </span>
                  ) : null}
                  <ActionIcon
                    label="切换侧栏"
                    size="xs"
                    icon={<PanelLeftIcon className="size-3.5" />}
                    onClick={() =>
                      patchSettings({
                        layout: {
                          sidebar:
                            settings.layout.sidebar === "list"
                              ? "rail"
                              : "list",
                        },
                      })
                    }
                  />
                </div>
                {[
                  { icon: Code2Icon, label: "设计系统迁移", active: true },
                  { icon: LayersIcon, label: "画布节点联动", active: false },
                  { icon: TerminalIcon, label: "服务端门禁", active: false },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.label}
                      className={`flex items-center gap-2 rounded-[var(--kf-radius-sm)] px-2 py-1.5 text-xs ${
                        item.active
                          ? "bg-[var(--kf-selected)] font-medium text-[var(--kf-fg)]"
                          : "text-[var(--kf-fg-muted)]"
                      }`}
                    >
                      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                      {settings.layout.sidebar === "list" ? (
                        <span className="truncate">{item.label}</span>
                      ) : null}
                    </div>
                  );
                })}
              </aside>

              <div
                className={`flex min-w-0 flex-col justify-between bg-[var(--kf-card)] p-4 ${
                  settings.layout.panelChrome === "floating"
                    ? "rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] shadow-[var(--kf-shadow-xs)]"
                    : ""
                }`}
              >
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--kf-border)] pb-2.5">
                    <div className="flex items-center gap-2">
                      <MessageSquareIcon
                        aria-hidden="true"
                        className="size-4 text-[var(--kf-primary)]"
                      />
                      <span className="text-sm font-medium">
                        会话流（
                        {settings.layout.chatFlow === "document"
                          ? "文档流"
                          : "卡片气泡"}
                        ）
                      </span>
                    </div>
                    <Badge variant="info" size="sm">
                      运行完成
                    </Badge>
                  </div>

                  <div className="grid gap-3">
                    <div
                      className={
                        settings.layout.chatFlow === "cards"
                          ? "ml-auto max-w-md rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] px-3.5 py-2.5 text-sm"
                          : "kf-prose border-l-2 border-[var(--kf-primary)] pl-3 text-sm"
                      }
                    >
                      统一弹窗 sm / md / lg / xl 规格与 WCAG 对比度门禁
                    </div>
                    <div
                      className={
                        settings.layout.chatFlow === "cards"
                          ? "max-w-xl rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-panel)] px-3.5 py-2.5 text-sm shadow-[var(--kf-shadow-xs)]"
                          : "kf-prose text-sm text-[var(--kf-fg)]"
                      }
                    >
                      Dialog / ConfirmDialog / Sheet 已收敛 · 6 套风格包全部达标
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-[var(--kf-border)] pt-3">
                  <Input
                    aria-label="模拟对话输入"
                    placeholder="输入指令或按 ⌘K 唤起命令…"
                    readOnly
                  />
                  <Button size="sm">发送</Button>
                </div>
              </div>
            </div>
          </section>

          {/* ── 3. Layer 1 基础原语活体矩阵 ── */}
          <section aria-labelledby="sec-primitives" className="grid gap-4">
            <h2
              id="sec-primitives"
              className="kf-heading text-lg font-semibold"
            >
              Layer 1 基础原语矩阵
            </h2>

            <div className="grid gap-4 lg:grid-cols-2">
              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">操作按钮与图标动作</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="default">主操作</Button>
                  <Button variant="outline">描边操作</Button>
                  <Button variant="secondary">次要操作</Button>
                  <Button variant="ghost">幽灵操作</Button>
                  <Button variant="destructive">危险删除</Button>
                  <Button variant="link">文本链接</Button>
                </div>
                <Separator />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="xs">XS</Button>
                  <Button size="sm">SM</Button>
                  <Button size="default">Default</Button>
                  <Button size="lg">LG</Button>
                  <ActionIcon
                    label="打开设置"
                    icon={<SettingsIcon className="size-4" />}
                    variant="outline"
                  />
                  <ActionIcon
                    label="命令面板"
                    icon={<CommandIcon className="size-4" />}
                    active
                  />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="outline" size="sm">
                        悬停或聚焦提示
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      快捷打开命令面板 <Kbd>⌘K</Kbd>
                    </TooltipContent>
                  </Tooltip>
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  表单字段、选择与开关（无障碍语义关联）
                </h3>
                <FormField
                  label="网关地址"
                  hint="提示位于输入框上方"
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
                      placeholder="https://api.example.test/v1…"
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

                  <div className="grid gap-2.5 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <Label
                        htmlFor="ds-canvas-follow"
                        className="cursor-pointer text-xs font-normal"
                      >
                        画布跟随工作台主题
                      </Label>
                      <Switch
                        id="ds-canvas-follow"
                        checked={autoFollowCanvas}
                        onCheckedChange={setAutoFollowCanvas}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="ds-strict-contrast"
                        checked={strictContrast}
                        onCheckedChange={(checked) =>
                          setStrictContrast(checked === true)
                        }
                      />
                      <Label
                        htmlFor="ds-strict-contrast"
                        className="cursor-pointer text-xs font-normal"
                      >
                        强制执行 WCAG 4.5:1 对比度检查
                      </Label>
                    </div>
                  </div>
                </div>
              </Surface>

              <Surface padding="md" className="grid gap-4">
                <h3 className="text-sm font-semibold">
                  统一弹窗规格（sm / md / lg / xl）与浮层
                </h3>
                <p className="text-xs text-[var(--kf-fg-muted)]">
                  Dialog 四档尺寸 · ConfirmDialog · Sheet
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {(["sm", "md", "lg", "xl"] as const).map((sz) => (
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
                      <Button variant="secondary" size="sm">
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
                          1px 描边 · overscroll-behavior: contain
                        </p>
                      </div>
                    </PopoverContent>
                  </Popover>

                  <DropdownMenu>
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
                      <DropdownMenuItem>
                        导出 JSON
                        <DropdownMenuShortcut>⌘E</DropdownMenuShortcut>
                      </DropdownMenuItem>
                      <DropdownMenuItem>复制当前色板</DropdownMenuItem>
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
                  语义状态徽章、标签页、进度与空态
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="default">主语义</Badge>
                  <Badge variant="secondary">中性</Badge>
                  <Badge variant="outline">描边</Badge>
                  <Badge variant="success">已通过</Badge>
                  <Badge variant="warning">待核验</Badge>
                  <Badge variant="destructive">已阻断</Badge>
                  <Badge variant="info">同步中</Badge>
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
                    <div className="grid grid-cols-3 gap-2">
                      <Surface variant="inset" padding="sm" className="text-xs">
                        Inset 底面
                      </Surface>
                      <Surface
                        variant="default"
                        padding="sm"
                        className="text-xs"
                      >
                        Default 卡片
                      </Surface>
                      <Surface variant="glass" padding="sm" className="text-xs">
                        Glass 材质
                      </Surface>
                    </div>
                  </TabsContent>
                  <TabsContent value="empty">
                    <EmptyState
                      icon={<FolderOpenIcon className="size-5" />}
                      title="暂无保存的主题包"
                      description="从内置风格包自定义或导入 JSON"
                      action={
                        <Button size="sm" variant="outline">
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
                    <div className="grid gap-2">
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-4 w-full" />
                      <Skeleton className="h-8 w-36" />
                    </div>
                  </TabsContent>
                </Tabs>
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
                  液态玻璃光学组件实验室（可选样式）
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
                      selectPack("liquid-glass");
                      setGlassLabExpanded(true);
                    }}
                  >
                    切换至液态玻璃风格
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant={glassLabExpanded ? "secondary" : "default"}
                  onClick={() => setGlassLabExpanded((open) => !open)}
                >
                  {glassLabExpanded ? "收起光学实验室" : "加载液态玻璃组件预览"}
                </Button>
              </div>
            </div>

            {glassLabExpanded ? (
              <Suspense
                fallback={
                  <Surface padding="md" className="grid gap-2">
                    <Skeleton className="h-5 w-48" />
                    <Skeleton className="h-44 w-full" />
                  </Surface>
                }
              >
                <LazyLiquidGlassLab scheme={scheme} />
              </Suspense>
            ) : (
              <Surface
                variant="inset"
                padding="md"
                className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--kf-fg-muted)]"
              >
                <span>当前风格包：{activePack.name} · 光学组件未加载</span>
                <Badge variant="outline" size="sm">
                  按需加载 · 0 KB 首屏占用
                </Badge>
              </Surface>
            )}
          </section>

          {/* ── 4. WCAG 对比度实时校验表 ── */}
          <section aria-labelledby="sec-contrast" className="grid gap-3">
            <h2 id="sec-contrast" className="kf-heading text-lg font-semibold">
              当前风格包 WCAG 2.1 对比度实测
            </h2>
            <Table regionLabel="WCAG 对比度检查表">
              <TableCaption>
                {activePack.name}（{scheme === "dark" ? "深色" : "浅色"}）· 正文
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
                风格包：{activePack.name} · 圆角：{settings.geometry.radius}
              </p>
            </DialogBody>
            <DialogFooter showCloseButton>
              <Button onClick={() => setDialogSize(null)}>确认</Button>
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
      </div>
    </TooltipProvider>
  );
}
