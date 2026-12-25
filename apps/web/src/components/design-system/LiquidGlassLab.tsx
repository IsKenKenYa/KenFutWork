"use client";

import type { ResolvedColorScheme } from "@kenfutwork/ui";
import {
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
  type GlassSurface,
  GlassSurfaceProvider,
  GlassSwitch,
  GlassTabs,
} from "@kenfutwork/ui/liquid-glass-lab";
import {
  BellIcon,
  CompassIcon,
  HomeIcon,
  LayersIcon,
  MessageSquareIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  UserIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

export interface LiquidGlassLabProps {
  scheme: ResolvedColorScheme;
}

type DockTabId = "home" | "canvas" | "discover" | "profile";

/**
 * 液态玻璃光学组件实验室（通过 React.lazy 按需加载 @kenfutwork/ui/liquid-glass）。
 * 重点演示浅白珠光悬浮通知卡与底部折射透镜胶囊栏（按住拖动可观察图标透镜畸变与弹性形变）。
 */
export default function LiquidGlassLab({ scheme }: LiquidGlassLabProps) {
  const [surface, setSurface] = useState<GlassSurface>("hybrid");
  const [playing, setPlaying] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [specularEnabled, setSpecularEnabled] = useState(true);
  const [adaptiveContrast, setAdaptiveContrast] = useState(true);
  const [zoomPreset, setZoomPreset] = useState("100%");
  const [activeDockTab, setActiveDockTab] = useState<DockTabId>("discover");
  const [bannerExpanded, setBannerExpanded] = useState(false);
  const [stageShift, setStageShift] = useState(0);

  const isDark = scheme === "dark";
  const bannerSurface = surface === "liquid" ? "clear" : surface;
  const dockSurface: GlassSurface =
    surface === "frosted" ? "frosted" : "hybrid";
  const cardOptics = useMemo(
    () =>
      specularEnabled
        ? undefined
        : {
            cursorLight: false,
            mirror: 0,
            rim: 0.25,
          },
    [specularEnabled],
  );

  return (
    <GlassSurfaceProvider surface={surface}>
      <div
        data-slot="liquid-glass-lab"
        className={`relative overflow-hidden rounded-[var(--kf-radius-xl)] border border-[var(--kf-border)] p-3 sm:p-5 lg:p-6 ${
          isDark ? "dark" : ""
        }`}
        style={{
          backgroundColor: isDark ? "#0e121a" : "#edf0f5",
          backgroundImage: isDark
            ? "radial-gradient(circle at 18% 16%, rgba(190, 210, 240, 0.16), transparent 46%), radial-gradient(circle at 82% 80%, rgba(120, 184, 168, 0.14), transparent 44%), linear-gradient(to right, rgba(242, 245, 250, 0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(242, 245, 250, 0.05) 1px, transparent 1px)"
            : "radial-gradient(circle at 16% 14%, rgba(255, 255, 255, 0.92), transparent 46%), radial-gradient(circle at 84% 78%, rgba(206, 224, 242, 0.56), transparent 48%), linear-gradient(to right, rgba(18, 23, 33, 0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(18, 23, 33, 0.05) 1px, transparent 1px)",
          backgroundSize: "100% 100%, 100% 100%, 28px 28px, 28px 28px",
        }}
      >
        <div className="relative z-10 grid gap-5 lg:grid-cols-12">
          {/* ── 左侧：悬浮浅白毛玻璃通知 + 底部透镜胶囊导航栏（按住拖动折射底层内容） ── */}
          <div
            data-slot="liquid-glass-refraction-stage"
            className="relative flex min-h-[340px] flex-col justify-between overflow-hidden rounded-[22px] border border-[var(--kf-border)] p-3 sm:p-4 lg:col-span-7"
            style={{
              backgroundColor: isDark ? "#141923" : "#f8f9fb",
            }}
          >
            {/* 底层高对比彩色图文内容，拖动滑块或点击下方胶囊即可直接观察透明玻璃边缘折射与色散 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex flex-col justify-between p-4 transition-transform duration-200 select-none"
              style={{ transform: `translateY(${stageShift}px)` }}
            >
              <div className="mt-2 grid grid-cols-4 gap-2.5">
                {[
                  { label: "对话", bg: "#1c2432", fg: "#ffffff" },
                  { label: "画布", bg: "#2e63fa", fg: "#ffffff" },
                  { label: "技能", bg: "#15803d", fg: "#ffffff" },
                  { label: "插件", bg: "#c2410c", fg: "#ffffff" },
                ].map((tile) => (
                  <div
                    key={tile.label}
                    className="flex flex-col items-center gap-1.5 rounded-xl border border-black/5 bg-white/85 py-3 dark:border-white/10 dark:bg-white/10"
                  >
                    <span
                      className="flex size-8 items-center justify-center rounded-lg text-xs font-semibold"
                      style={{ backgroundColor: tile.bg, color: tile.fg }}
                    >
                      {tile.label.slice(0, 1)}
                    </span>
                    <span className="text-[11px] font-medium text-[var(--kf-fg-muted)]">
                      {tile.label}
                    </span>
                  </div>
                ))}
              </div>

              <div className="my-3 rounded-2xl bg-[linear-gradient(120deg,#b91c1c_0%,#dc2626_55%,#991b1b_100%)] px-5 py-6 text-white shadow-sm">
                <div className="text-[11px] font-medium tracking-widest uppercase opacity-80">
                  OPTICAL REFRACTION STAGE
                </div>
                <div className="mt-1 text-xl font-bold tracking-tight">
                  浅白液态玻璃 · 真实折射与透镜动效
                </div>
                <div className="mt-1 text-xs opacity-85">
                  拖动下方胶囊或移动背景观察玻璃边缘弯曲
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pb-12 text-xs font-semibold text-white">
                <div className="rounded-xl bg-[#0284c7] px-3 py-2.5 text-center">
                  IOR 1.50
                </div>
                <div className="rounded-xl bg-[#0f766e] px-3 py-2.5 text-center">
                  边缘色散
                </div>
                <div className="rounded-xl bg-[#b45309] px-3 py-2.5 text-center">
                  凝胶回弹
                </div>
              </div>
            </div>

            {/* 顶部悬浮液态玻璃通知卡片（live 模式跟随底层位移实时渲染边缘光学折射） */}
            <div className="relative z-10 flex flex-col gap-2">
              <GlassCard
                surface={bannerSurface}
                tintAmount={surface === "frosted" ? "default" : "clear"}
                adaptive={adaptiveContrast}
                live={stageShift !== 0}
                {...(cardOptics ? { optics: cardOptics } : {})}
                className="rounded-[22px] px-4 py-3"
              >
                <button
                  type="button"
                  onClick={() => setBannerExpanded((prev) => !prev)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 text-left"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--kf-primary)] text-[var(--kf-primary-fg)]">
                      <BellIcon aria-hidden="true" className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-[var(--kf-fg)]">
                        KenFutWork 助手
                      </div>
                      <div className="truncate text-xs text-[var(--kf-fg-muted)]">
                        {bannerExpanded
                          ? "全站原语已切换至 WebGL2 光学液态玻璃"
                          : "按住拖拽任意按钮或胶囊栏体验透镜形变"}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-[var(--kf-fg-muted)]">
                    刚刚
                  </span>
                </button>
              </GlassCard>
              <div className="flex items-center justify-end gap-1.5">
                <GlassButton
                  size="sm"
                  surface={dockSurface}
                  onClick={() =>
                    setStageShift((prev) =>
                      prev === 0 ? -48 : prev === -48 ? 36 : 0,
                    )
                  }
                >
                  移动背景看折射
                </GlassButton>
              </div>
            </div>

            {/* 底部悬浮折射透镜导航栏（点击或按住拖动触发 WebGL2 透镜滑动，窄屏自动收敛紧凑尺寸） */}
            <div className="relative z-10 flex max-w-full items-center justify-center gap-1.5 pt-2 sm:gap-2.5">
              <GlassTabs<DockTabId>
                aria-label="液态玻璃透镜导航栏"
                size="sm"
                surface={dockSurface}
                value={activeDockTab}
                onValueChange={setActiveDockTab}
                className="max-w-full sm:[&_button]:h-9 sm:[&_button]:px-3.5 sm:[&_button]:text-[13px]"
                options={[
                  {
                    value: "home",
                    "aria-label": "首页",
                    label: (
                      <span className="hidden min-[440px]:inline">首页</span>
                    ),
                    icon: <HomeIcon aria-hidden="true" className="size-4" />,
                  },
                  {
                    value: "canvas",
                    "aria-label": "画布",
                    label: (
                      <span className="hidden min-[440px]:inline">画布</span>
                    ),
                    icon: <LayersIcon aria-hidden="true" className="size-4" />,
                  },
                  {
                    value: "discover",
                    "aria-label": "发现",
                    label: (
                      <span className="hidden min-[440px]:inline">发现</span>
                    ),
                    icon: <CompassIcon aria-hidden="true" className="size-4" />,
                  },
                  {
                    value: "profile",
                    "aria-label": "我的",
                    label: (
                      <span className="hidden min-[440px]:inline">我的</span>
                    ),
                    icon: <UserIcon aria-hidden="true" className="size-4" />,
                  },
                ]}
              />
              <GlassButton
                size="sm"
                className="shrink-0 sm:h-9 sm:w-9"
                aria-label="快速新建"
                icon={<PlusIcon aria-hidden="true" className="size-4" />}
                onClick={() =>
                  setActiveDockTab((prev) =>
                    prev === "home" ? "discover" : "home",
                  )
                }
              />
            </div>
          </div>

          {/* ── 右侧：材质切换与液态光学控件 ── */}
          <div className="grid gap-4 lg:col-span-5">
            <GlassCard
              surface={surface}
              adaptive={adaptiveContrast}
              {...(cardOptics ? { optics: cardOptics } : {})}
              className="flex flex-col gap-4 rounded-[22px] p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GlassBadge
                    speed={playing ? 0.4 : 0}
                    className="bg-[var(--kf-primary)] text-xs font-medium text-[var(--kf-primary-fg)]"
                  >
                    LIQUID GLASS
                  </GlassBadge>
                  <span className="text-sm font-semibold text-[var(--kf-fg)]">
                    材质与光学交互
                  </span>
                </div>
                <GlassTabs<GlassSurface>
                  aria-label="液态玻璃材质模式"
                  size="sm"
                  value={surface}
                  onValueChange={setSurface}
                  options={[
                    { value: "liquid", label: "液态折射" },
                    { value: "hybrid", label: "混合镜面" },
                    { value: "frosted", label: "柔和磨砂" },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <GlassButton
                  size="md"
                  icon={
                    playing ? (
                      <PauseIcon className="size-4" />
                    ) : (
                      <PlayIcon className="size-4" />
                    )
                  }
                  iconPosition="start"
                  onClick={() => setPlaying((prev) => !prev)}
                >
                  {playing ? "暂停预览" : "播放预览"}
                </GlassButton>

                <GlassDialog>
                  <GlassDialogTrigger
                    size="sm"
                    icon={<SlidersHorizontalIcon className="size-3.5" />}
                    iconPosition="start"
                  >
                    玻璃弹窗
                  </GlassDialogTrigger>
                  <GlassDialogContent>
                    <GlassDialogTitle>液态玻璃浮层</GlassDialogTitle>
                    <GlassDialogDescription>
                      焦点管理 · ESC 关闭 · 无 WebGL2 自动回退纯 CSS 磨砂
                    </GlassDialogDescription>
                    <GlassDialogFooter>
                      <GlassDialogClose>关闭</GlassDialogClose>
                      <GlassDialogClose variant="solid">确认</GlassDialogClose>
                    </GlassDialogFooter>
                  </GlassDialogContent>
                </GlassDialog>
              </div>

              <GlassInput
                aria-label="液态玻璃命令输入"
                clearLabel="清空输入"
                placeholder="输入指令搜索…"
                start={<SearchIcon className="size-4 opacity-70" />}
                value={commandQuery}
                onValueChange={setCommandQuery}
                className="w-full"
              />

              <div className="grid gap-3 pt-1">
                <GlassSwitch
                  label="边缘镜面高光"
                  description="指针靠近时沿玻璃边缘追光"
                  theme={scheme}
                  checked={specularEnabled}
                  onChange={setSpecularEnabled}
                />
                <GlassCheckbox
                  label="背景亮度自适应"
                  description="按底图明暗自动调节前景清晰度"
                  theme={scheme}
                  checked={adaptiveContrast}
                  onChange={setAdaptiveContrast}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <GlassButtonGroup aria-label="画布倍率快捷组" size="sm">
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
                <span className="inline-flex items-center gap-1 font-mono text-xs text-[var(--kf-fg-muted)]">
                  <MessageSquareIcon aria-hidden="true" className="size-3.5" />
                  {zoomPreset} · {activeDockTab}
                </span>
              </div>
            </GlassCard>
          </div>
        </div>
      </div>
    </GlassSurfaceProvider>
  );
}
