"use client";

import type { ResolvedColorScheme } from "@kenfutwork/ui";
import {
  GlassActionButton,
  GlassBadge,
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassCard,
  GlassCheckbox,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
  GlassDialogTrigger,
  GlassInput,
  GlassPopover,
  GlassPopoverClose,
  GlassPopoverContent,
  GlassPopoverDescription,
  GlassPopoverTitle,
  GlassPopoverTrigger,
  GlassRangeSlider,
  GlassSelect,
  type GlassSurface,
  GlassSurfaceProvider,
  GlassSwitch,
  GlassTabs,
} from "@kenfutwork/ui/liquid-glass-lab";
import {
  LayersIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";
import { type CSSProperties, useState } from "react";

export interface LiquidGlassLabProps {
  scheme: ResolvedColorScheme;
}

type CardSurfaceChoice = GlassSurface | "clear";
type CardTintChoice = "clear" | "default" | "tinted";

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
  const pills = [...STAGE_COLOURS, ...STAGE_COLOURS].map(
    (_, index) => STAGE_COLOURS[(index + shift) % STAGE_COLOURS.length],
  );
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
          {pills.map((colour, index) => (
            <span
              key={`${half}-${index}`}
              className="h-12 w-24 shrink-0 rounded-full"
              style={{ background: colour }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * 液态玻璃光学组件实验室（按需懒加载 `@kenfutwork/ui/liquid-glass-lab`）。
 * 严格使用上游 `bilalgursen/liquid-glass` v4.0.0 原版组件与文档化属性，不覆盖光学常数或控件高度。
 */
export default function LiquidGlassLab({ scheme }: LiquidGlassLabProps) {
  const [controlSurface, setControlSurface] = useState<GlassSurface>("hybrid");
  const [cardSurface, setCardSurface] = useState<CardSurfaceChoice>("frosted");
  const [cardTintAmount, setCardTintAmount] =
    useState<CardTintChoice>("default");
  const [adaptiveContrast, setAdaptiveContrast] = useState(true);
  const [liveBackdrop, setLiveBackdrop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [presetChannel, setPresetChannel] = useState("studio");
  const [zoomPreset, setZoomPreset] = useState("100%");
  const [sliderValue, setSliderValue] = useState(64);

  const isDark = scheme === "dark";
  const stageLive = liveBackdrop || playing;

  const scheduleItems = [
    { title: "工作台组件同步", note: "10:00 · UI", colour: "#0a84ff" },
    { title: "画布联动验收", note: "14:30 · Design", colour: "#ff6b3d" },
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
      {/* ── 1. 原版 GlassCard v4.0 实时折射舞台（frosted / clear / hybrid / liquid） ── */}
      <div
        data-slot="liquid-glass-refraction-stage"
        className="relative flex flex-col gap-4 overflow-hidden rounded-[24px] border border-[var(--kf-border)] px-4 py-6 sm:px-6"
        style={{
          backgroundColor: isDark ? "#131822" : "#eceff4",
        }}
      >
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <GlassBadge speed={playing ? 0.45 : 0}>v4.0</GlassBadge>
            <span className="text-sm font-semibold text-[var(--kf-fg)]">
              GlassCard 原版实时折射预览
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
                25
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
              全局控件材质（GlassSurfaceProvider）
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
              pendingLabel="同步中"
              successLabel="已同步"
              resetAfter={2400}
              onAction={() => wait(600)}
            >
              同步配置
            </GlassActionButton>

            <GlassButtonGroup aria-label="画布倍率快捷组" size="md">
              {(["75%", "100%", "150%"] as const).map((preset) => (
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
              aria-label="液态玻璃命令输入"
              clearLabel="清空输入"
              placeholder="输入指令搜索…"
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
              options={[
                { value: "studio", label: "创作工坊" },
                { value: "code", label: "工程终端" },
                { value: "canvas", label: "无限画布" },
              ]}
            />

            <GlassPopover>
              <GlassPopoverTrigger>浮层说明</GlassPopoverTrigger>
              <GlassPopoverContent>
                <GlassPopoverTitle>原版液态浮层</GlassPopoverTitle>
                <GlassPopoverDescription>
                  浮层直接从触发按钮融展而出，不覆盖上游光学常数。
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
                <GlassDialogTitle>应用液态玻璃主题？</GlassDialogTitle>
                <GlassDialogDescription>
                  所有桌面端与浏览器窗口均使用同一套原版 React 液态玻璃组件，无
                  WebGL2 时自动呈现纯 CSS 磨砂外观。
                </GlassDialogDescription>
                <GlassDialogFooter>
                  <GlassDialogClose>取消</GlassDialogClose>
                  <GlassDialogClose variant="solid">确认</GlassDialogClose>
                </GlassDialogFooter>
              </GlassDialogContent>
            </GlassDialog>
          </div>

          {/* 原版液态开关、复选框与滑块 */}
          <div className="grid gap-4 pt-1 sm:grid-cols-2">
            <div className="grid gap-3">
              <GlassSwitch
                label="背景亮度自适应"
                description="按底图明暗自动调节卡片文字与遮罩"
                theme={scheme}
                checked={adaptiveContrast}
                onChange={setAdaptiveContrast}
              />
              <GlassCheckbox
                label="底图连续动态折射"
                description="关闭后静止底图仅在变更时重绘，零空转开销"
                theme={scheme}
                checked={liveBackdrop}
                onChange={setLiveBackdrop}
              />
            </div>
            <div className="flex flex-col justify-center gap-2">
              <GlassRangeSlider
                label="示例数值"
                value={sliderValue}
                onChange={setSliderValue}
                min={0}
                max={100}
                step={1}
                theme={scheme}
              />
              <span className="font-mono text-xs text-[var(--kf-fg-muted)]">
                倍率 {zoomPreset} · 预设 {presetChannel}
              </span>
            </div>
          </div>
        </div>
      </GlassSurfaceProvider>
    </div>
  );
}
