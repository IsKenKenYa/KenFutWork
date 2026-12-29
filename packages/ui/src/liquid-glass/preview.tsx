"use client";

import { GlassSlider as GlassRangeSlider } from "./controls/lenses.js";
import { GlassCheckbox, GlassSwitch } from "./controls/toggles.js";
import {
  GlassAccordion,
  GlassAccordionContent,
  GlassAccordionItem,
  GlassAccordionTrigger,
} from "./glass-accordion.js";
import { GlassActionButton } from "./glass-action-button.js";
import { GlassBadge } from "./glass-badge.js";
import { GlassButton } from "./glass-button.js";
import { GlassButtonGroup, GlassButtonGroupItem } from "./glass-button-group.js";
import { GlassCard } from "./glass-card.js";
import { GlassDateReel } from "./glass-date-reel.js";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
  GlassDialogTrigger,
} from "./glass-dialog.js";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuTrigger,
} from "./glass-dropdown-menu.js";
import { GlassInput } from "./glass-input.js";
import {
  GlassMenu,
  GlassMenuContent,
  GlassMenuItem,
  GlassMenuTrigger,
} from "./glass-menu.js";
import {
  GlassPopover,
  GlassPopoverClose,
  GlassPopoverContent,
  GlassPopoverDescription,
  GlassPopoverTitle,
  GlassPopoverTrigger,
} from "./glass-popover.js";
import { GlassSearch } from "./glass-search.js";
import { GlassSelect } from "./glass-select.js";
import { GlassSlideToConfirm } from "./glass-slide-to-confirm.js";
import { type GlassSurface, GlassSurfaceProvider } from "./glass-surface.js";
import { GlassTabBar } from "./glass-tab-bar.js";
import { GlassTabs } from "./glass-tabs.js";
import { GlassToaster, toast } from "./glass-toast.js";
import {
  LayersIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { type CSSProperties, useState } from "react";

interface LiquidGlassLabProps {
  scheme: "light" | "dark";
}

type CardSurfaceChoice = GlassSurface | "clear";
type CardTintChoice = "clear" | "default" | "tinted";

const presets = [
  { value: "studio", label: "创作工坊", icon: <SparklesIcon /> },
  { value: "code", label: "工程终端", icon: <SlidersHorizontalIcon /> },
  { value: "canvas", label: "无限画布", icon: <LayersIcon /> },
];
const zoomLevels = ["75%", "100%", "150%"];

const STAGE_COLOURS = [
  "#0a84ff",
  "#ff6b3d",
  "#30d158",
  "#ff375f",
  "#ffd60a",
  "#bf5af2",
];

const STAGE_EDGE_FADE = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 1" preserveAspectRatio="none"><linearGradient id="f"><stop offset="0" stop-opacity="0"/><stop offset=".1"/><stop offset=".9"/><stop offset="1" stop-opacity="0"/></linearGradient><rect width="100" height="1" fill="url(#f)"/></svg>',
)}")`;

const STAGE_FADE_STYLE: CSSProperties = {
  maskImage: STAGE_EDGE_FADE,
  WebkitMaskImage: STAGE_EDGE_FADE,
  maskSize: "100% 100%",
  WebkitMaskSize: "100% 100%",
  maskRepeat: "no-repeat",
  WebkitMaskRepeat: "no-repeat",
};

function ColourPillRow({
  shift,
  seconds,
  reverse = false,
  paused = false,
}: {
  shift: number;
  seconds: number;
  reverse?: boolean;
  paused?: boolean;
}) {
  const pills = [...STAGE_COLOURS, ...STAGE_COLOURS].map((_, slot) => ({
    id: `${shift}-${slot}`,
    colour: STAGE_COLOURS[(slot + shift) % STAGE_COLOURS.length],
  }));
  return (
    <div
      data-glass-marquee=""
      className="flex w-max"
      style={
        {
          "--glass-marquee-duration": `${seconds}s`,
          animationDirection: reverse ? "reverse" : undefined,
          animationPlayState: paused ? "paused" : "running",
        } as CSSProperties
      }
    >
      {[0, 1].map((half) => (
        <div key={half} className="flex gap-3 pr-3">
          {pills.map((pill) => (
            <span
              key={`${half}-${pill.id}`}
              className="h-12 w-24 shrink-0 rounded-full"
              style={{ background: pill.colour }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** 仅在用户展开原版组件预览时加载。 */
export default function LiquidGlassLab({ scheme }: LiquidGlassLabProps) {
  const [controlSurface, setControlSurface] = useState<GlassSurface>("hybrid");
  const [cardSurface, setCardSurface] = useState<CardSurfaceChoice>("frosted");
  const [cardTintAmount, setCardTintAmount] =
    useState<CardTintChoice>("default");
  const [adaptiveContrast, setAdaptiveContrast] = useState(true);
  // 默认静止展示，点击播放或手动切换「动态背景」后再启动持续实时重采样，避免进入预览页常驻空转。
  const [liveBackdrop, setLiveBackdrop] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [query, setQuery] = useState("");
  const [layer, setLayer] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>("2026-12-25");
  const [presetChannel, setPresetChannel] = useState("studio");
  const [zoomPreset, setZoomPreset] = useState("100%");
  const [sliderValue, setSliderValue] = useState(64);

  const isDark = scheme === "dark";
  const stageLive = liveBackdrop || playing;

  const scheduleItems = [
    { title: commandQuery || "设计评审", note: "10:00", colour: "#0a84ff" },
    { title: "交付作品", note: "14:30", colour: "#ff6b3d" },
  ];

  return (
    <div
      data-slot="liquid-glass-lab"
      className={`grid gap-5 rounded-[var(--kf-radius-xl)] border border-[var(--kf-border)] p-4 sm:p-6 ${
        isDark ? "dark" : ""
      }`}
      style={{
        backgroundColor: isDark ? "#0e121a" : "#f2f4f7",
      }}
    >
      {/* ── 1. GlassCard 实时折射舞台（frosted / clear / hybrid / liquid） ── */}
      <div
        data-slot="liquid-glass-refraction-stage"
        className="relative flex flex-col gap-4 overflow-hidden rounded-[24px] border border-[var(--kf-border)] px-4 py-6 sm:px-6"
        style={{
          backgroundColor: isDark ? "#131822" : "#eceff4",
        }}
      >
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <GlassBadge speed={playing ? 0.45 : 0}>v4.0.7</GlassBadge>
            <span className="text-sm font-semibold text-[var(--kf-fg)]">
              GlassCard 实时折射预览
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <GlassTabs<CardSurfaceChoice>
              aria-label="卡片玻璃材质"
              size="sm"
              value={cardSurface}
              onValueChange={setCardSurface}
              options={[
                { value: "frosted", label: "Frosted" },
                { value: "clear", label: "Clear" },
                { value: "hybrid", label: "Hybrid" },
                { value: "liquid", label: "Liquid" },
              ]}
            />
            {cardSurface === "frosted" ? (
              <GlassTabs<CardTintChoice>
                aria-label="磨砂浓度"
                size="sm"
                value={cardTintAmount}
                onValueChange={setCardTintAmount}
                options={[
                  { value: "clear", label: "轻透" },
                  { value: "default", label: "标准" },
                  { value: "tinted", label: "浓郁" },
                ]}
              />
            ) : null}
          </div>
        </div>

        <div className="@container relative flex w-full items-center justify-center gap-5 py-10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col justify-center gap-3 overflow-hidden"
            style={STAGE_FADE_STYLE}
          >
            <ColourPillRow shift={0} seconds={40} paused={!stageLive} />
            <ColourPillRow shift={3} seconds={48} reverse paused={!stageLive} />
          </div>

          <GlassCard
            surface={cardSurface}
            tintAmount={cardTintAmount}
            adaptive={adaptiveContrast}
            live={stageLive}
            className="flex size-44 flex-col justify-between p-4"
          >
            <div>
              <p className="flex items-center gap-1 text-[13px] font-semibold">
                KenFutWork
                <SparklesIcon aria-hidden="true" className="size-3" />
              </p>
              <p className="mt-0.5 text-[42px] leading-none font-light tracking-[-0.04em] tabular-nums">
                {sliderValue}%
              </p>
            </div>
            <div className="text-[12px] leading-snug font-semibold">
              <LayersIcon aria-hidden="true" className="mb-1 size-4" />
              <p>{cardSurface}</p>
              <p className="opacity-80">WebGL2 · {scheme}</p>
            </div>
          </GlassCard>

          <GlassCard
            surface={cardSurface}
            tintAmount={cardTintAmount}
            adaptive={adaptiveContrast}
            live={stageLive}
            className="hidden h-44 w-64 flex-col justify-between p-5 @min-[452px]:flex"
          >
            <div className="flex items-baseline justify-between">
              <p className="text-[14px] font-semibold">工作台日程</p>
              <p className="text-[32px] leading-none font-semibold tracking-[-0.05em] tabular-nums">
                {date?.slice(-2)}
              </p>
            </div>
            <ul className="flex flex-col gap-2">
              {scheduleItems.map((item) => (
                <li key={item.title} className="flex items-stretch gap-2.5">
                  <span
                    className="w-1 shrink-0 rounded-full"
                    style={{ background: item.colour }}
                  />
                  <span>
                    <span className="block text-[13px] leading-tight font-semibold">
                      {item.title}
                    </span>
                    <span className="block text-[11px] font-medium opacity-80">
                      {item.note}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </GlassCard>
        </div>
      </div>

      {/* ── 2. 原版交互控件矩阵（遵守单行等高、按钮最小 8px 间距、控件挂玻璃与素净底板规范） ── */}
      <GlassSurfaceProvider surface={controlSurface}>
        <div className="grid gap-4 rounded-[20px] border border-[var(--kf-border)] bg-[var(--kf-panel)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-semibold text-[var(--kf-fg)]">
              控件材质
            </span>
            <GlassTabs<GlassSurface>
              aria-label="液态玻璃材质模式"
              size="md"
              value={controlSurface}
              onValueChange={setControlSurface}
              options={[
                { value: "hybrid", label: "混合镜面" },
                { value: "liquid", label: "液态折射" },
                { value: "frosted", label: "柔和磨砂" },
              ]}
            />
          </div>

          {/* 40px 统一高度操作行：按钮间距 >= 8px，相关操作收束在 GlassButtonGroup */}
          <div className="flex flex-wrap items-center gap-2.5">
            <GlassButton
              size="md"
              icon={playing ? <PauseIcon /> : <PlayIcon />}
              iconPosition="start"
              onClick={() => setPlaying((prev) => !prev)}
            >
              {playing ? "暂停预览" : "播放预览"}
            </GlassButton>

            <GlassActionButton
              size="md"
              material="tinted"
              className="bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
              pendingLabel="切换中"
              successLabel="已切换"
              sweep
              onAction={() => setPlaying((value) => !value)}
              resetKey={controlSurface}
              resetAfter={2400}
            >
              扫光切换播放
            </GlassActionButton>

            <GlassButtonGroup aria-label="画布倍率快捷组" size="md">
              {zoomLevels.map((preset) => (
                <GlassButtonGroupItem
                  key={preset}
                  aria-pressed={zoomPreset === preset}
                  onClick={() => setZoomPreset(preset)}
                >
                  {preset}
                </GlassButtonGroupItem>
              ))}
            </GlassButtonGroup>
          </div>

          {/* 48px 统一高度表单与浮层行：GlassInput lg、GlassSelect、GlassPopover 与 GlassDialogTrigger lg 底边一致 */}
          <div className="flex flex-wrap items-end gap-2.5">
            <GlassInput
              size="lg"
              aria-label="日程名称"
              clearLabel="清空输入"
              placeholder="设计评审"
              start={<SearchIcon className="opacity-70" />}
              value={commandQuery}
              onValueChange={setCommandQuery}
              className="w-full sm:w-64"
            />

            <GlassSelect
              label="工作区预设"
              value={presetChannel}
              onValueChange={(next) => {
                if (next !== null) setPresetChannel(next);
              }}
              className="w-52"
              options={presets}
            />

            <GlassPopover>
              <GlassPopoverTrigger>浮层说明</GlassPopoverTrigger>
              <GlassPopoverContent>
                <GlassPopoverTitle>当前预设</GlassPopoverTitle>
                <GlassPopoverDescription>
                  {presets.find((item) => item.value === presetChannel)?.label} · {zoomPreset}
                </GlassPopoverDescription>
                <div className="mt-3 flex justify-end">
                  <GlassPopoverClose variant="solid">关闭</GlassPopoverClose>
                </div>
              </GlassPopoverContent>
            </GlassPopover>

            <GlassDialog>
              <GlassDialogTrigger
                size="lg"
                icon={<SlidersHorizontalIcon />}
                iconPosition="start"
              >
                玻璃弹窗
              </GlassDialogTrigger>
              <GlassDialogContent>
                <GlassDialogTitle>预览设置</GlassDialogTitle>
                <GlassDialogDescription>
                  {cardSurface} · {sliderValue}%
                </GlassDialogDescription>
                <GlassDialogFooter>
                  <GlassDialogClose variant="solid">关闭</GlassDialogClose>
                </GlassDialogFooter>
              </GlassDialogContent>
            </GlassDialog>
          </div>

          {/* 原版液态开关、复选框与滑块 */}
          <div className="grid gap-4 pt-1 sm:grid-cols-2">
            <div className="grid gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--kf-fg)]">
                <GlassSwitch.Root
                  checked={adaptiveContrast}
                  onCheckedChange={setAdaptiveContrast}
                  aria-label="背景亮度自适应"
                >
                  <GlassSwitch.Thumb />
                </GlassSwitch.Root>
                背景亮度自适应
              </div>
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--kf-fg)]">
                <GlassCheckbox.Root
                  checked={liveBackdrop}
                  onCheckedChange={(next) => setLiveBackdrop(next === true)}
                  aria-label="底图连续动态折射"
                >
                  <GlassCheckbox.Indicator />
                </GlassCheckbox.Root>
                底图连续动态折射
              </div>
            </div>
            <div className="flex flex-col justify-center gap-2">
              <GlassRangeSlider
                value={sliderValue}
                onValueChange={setSliderValue}
                min={0}
                max={100}
                step={1}
                aria-label="示例数值"
              />
              <span className="font-mono text-xs text-[var(--kf-fg-muted)]">
                倍率 {zoomPreset}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <GlassDropdownMenu>
            <GlassDropdownMenuTrigger>预览选项</GlassDropdownMenuTrigger>
            <GlassDropdownMenuContent>
              <GlassDropdownMenuItem onSelect={() => setZoomPreset("150%")}>
                放大到 150%
              </GlassDropdownMenuItem>
              <GlassDropdownMenuItem onSelect={() => setZoomPreset("75%")}>
                缩小到 75%
              </GlassDropdownMenuItem>
            </GlassDropdownMenuContent>
          </GlassDropdownMenu>
          <GlassMenu>
            <GlassMenuTrigger>更多操作</GlassMenuTrigger>
            <GlassMenuContent>
              <GlassMenuItem onSelect={() => setZoomPreset("100%")}>
                恢复原始倍率
              </GlassMenuItem>
              <GlassMenuItem onSelect={() => setCommandQuery("")}>
                清空日程名称
              </GlassMenuItem>
            </GlassMenuContent>
          </GlassMenu>
          <GlassButton onClick={() => toast(`当前倍率 ${zoomPreset}`)}>
            显示通知
          </GlassButton>
          <GlassToaster side="bottom" align="end" />
          <GlassSlideToConfirm
            onConfirm={() => setSliderValue(0)}
            successLabel="已归零"
            resetAfter={1200}
          >
            滑动归零
          </GlassSlideToConfirm>
        </div>
        <div className="grid items-start gap-4 md:grid-cols-2">
          <GlassSearch
            label="查找倍率"
            placeholder="查找倍率"
            query={query}
            onQueryChange={setQuery}
            layer={layer}
            onLayerChange={setLayer}
            layers={[{
              value: "zoom",
              label: "倍率",
              icon: <SearchIcon />,
              items: zoomLevels.map((value) => ({
                value,
                label: value,
                onSelect: () => {
                  setZoomPreset(value);
                  setQuery("");
                },
              })),
            }]}
          />
          <GlassAccordion variant="tiles">
            <GlassAccordionItem value="date">
              <GlassAccordionTrigger>日期与时间</GlassAccordionTrigger>
              <GlassAccordionContent>
                <GlassDateReel
                  aria-label="预览日期"
                  mode="date"
                  locale="zh-CN"
                  value={date}
                  onValueChange={setDate}
                />
              </GlassAccordionContent>
            </GlassAccordionItem>
          </GlassAccordion>
        </div>
        <GlassTabBar
          aria-label="工作区预设栏"
          className="justify-self-center"
          items={presets}
          value={presetChannel}
          onValueChange={setPresetChannel}
        />
      </GlassSurfaceProvider>
    </div>
  );
}
