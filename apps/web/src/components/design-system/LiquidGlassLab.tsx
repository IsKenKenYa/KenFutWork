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
} from "@kenfutwork/ui/liquid-glass";
import {
  PauseIcon,
  PlayIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

export interface LiquidGlassLabProps {
  scheme: ResolvedColorScheme;
}

/**
 * 液态玻璃光学组件实验室（通过 React.lazy 按需加载 @kenfutwork/ui/liquid-glass）。
 * 底层使用克制的建筑网格与排印参考底图，便于在支持 WebGL2 的浏览器中直观观察边缘光学折射，
 * 在不支持 WebGL2 或开启降动效的环境中自动平稳回退至纯 CSS 磨砂材质。
 */
export default function LiquidGlassLab({ scheme }: LiquidGlassLabProps) {
  const [surface, setSurface] = useState<GlassSurface>("hybrid");
  const [playing, setPlaying] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [specularEnabled, setSpecularEnabled] = useState(true);
  const [adaptiveContrast, setAdaptiveContrast] = useState(true);
  const [zoomPreset, setZoomPreset] = useState("100%");

  const isDark = scheme === "dark";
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
        className={`relative overflow-hidden rounded-[var(--kf-radius-xl)] border border-[var(--kf-border)] p-5 sm:p-6 ${
          isDark ? "dark" : ""
        }`}
        style={{
          backgroundColor: isDark ? "#0d1522" : "#e5edf6",
          backgroundImage: isDark
            ? "radial-gradient(circle at 18% 22%, rgba(56, 130, 214, 0.28), transparent 46%), radial-gradient(circle at 84% 78%, rgba(28, 128, 118, 0.22), transparent 44%), linear-gradient(to right, rgba(237, 244, 252, 0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(237, 244, 252, 0.07) 1px, transparent 1px)"
            : "radial-gradient(circle at 18% 22%, rgba(0, 95, 204, 0.16), transparent 46%), radial-gradient(circle at 84% 78%, rgba(16, 122, 108, 0.14), transparent 44%), linear-gradient(to right, rgba(12, 23, 38, 0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(12, 23, 38, 0.07) 1px, transparent 1px)",
          backgroundSize: "100% 100%, 100% 100%, 28px 28px, 28px 28px",
        }}
      >
        {/* 光学折射参考排印层：真实文字与标尺线条穿过玻璃边缘时可直观验证折射与对比度 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-6 top-4 flex items-center justify-between font-mono text-[11px] tracking-[0.18em] uppercase opacity-35 select-none"
          style={{ color: isDark ? "#cfe2f7" : "#1a3352" }}
        >
          <span>OPTICAL REFRACTION GRID · 1.50 IOR</span>
          <span>WEBGL2 · FREE AT REST</span>
        </div>

        <div className="relative z-10 mt-5 grid gap-4 lg:grid-cols-2">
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
                  材质模式与基础按钮
                </span>
              </div>
              <GlassTabs<GlassSurface>
                aria-label="液态玻璃材质模式"
                size="sm"
                value={surface}
                onValueChange={setSurface}
                options={[
                  { value: "hybrid", label: "混合镜面" },
                  { value: "liquid", label: "纯液态折射" },
                  { value: "frosted", label: "柔和磨砂" },
                ]}
              />
            </div>

            <p className="text-xs text-[var(--kf-fg-muted)]">
              按住拖拽体验弹性拉伸 · 静止自动休眠
            </p>

            <div className="flex flex-wrap items-center gap-3">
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

              <GlassButton
                size="md"
                material="tinted"
                className="bg-[var(--kf-primary)] text-[var(--kf-primary-fg)]"
                onClick={() => setZoomPreset("100%")}
              >
                着色主按钮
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
                    焦点管理 · ESC 关闭 · 无 WebGL2 磨砂回退
                  </GlassDialogDescription>
                  <GlassDialogFooter>
                    <GlassDialogClose>关闭</GlassDialogClose>
                    <GlassDialogClose variant="solid">确认</GlassDialogClose>
                  </GlassDialogFooter>
                </GlassDialogContent>
              </GlassDialog>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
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
              <span className="font-mono text-xs text-[var(--kf-fg-muted)]">
                当前倍率：{zoomPreset}
              </span>
            </div>
          </GlassCard>

          <GlassCard
            surface={surface}
            adaptive={adaptiveContrast}
            {...(cardOptics ? { optics: cardOptics } : {})}
            className="flex flex-col justify-between gap-4 rounded-[22px] p-5"
          >
            <div className="grid gap-3">
              <h3 className="text-sm font-semibold text-[var(--kf-fg)]">
                液态输入与透镜控件
              </h3>
              <GlassInput
                aria-label="液态玻璃命令输入"
                clearLabel="清空输入"
                placeholder="输入搜索关键词体验液态清除按钮…"
                start={<SearchIcon className="size-4 opacity-70" />}
                value={commandQuery}
                onValueChange={setCommandQuery}
                className="w-full"
              />
            </div>

            <div className="grid gap-4 pt-1 sm:grid-cols-2">
              <GlassSwitch
                label="边缘镜面高光"
                description="指针靠近时沿边缘追光"
                theme={scheme}
                checked={specularEnabled}
                onChange={setSpecularEnabled}
              />
              <GlassCheckbox
                label="背景亮度自适应"
                description="按底图明暗切换前景字色"
                theme={scheme}
                checked={adaptiveContrast}
                onChange={setAdaptiveContrast}
              />
            </div>

            <p className="font-mono text-[11px] text-[var(--kf-fg-muted)]">
              材质={surface} · 状态={playing ? "播放中" : "已暂停"} · 高光=
              {specularEnabled ? "开" : "关"} · 自适应=
              {adaptiveContrast ? "开" : "关"}
            </p>
          </GlassCard>
        </div>
      </div>
    </GlassSurfaceProvider>
  );
}
