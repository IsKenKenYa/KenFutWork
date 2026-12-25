import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { faceOf, HYBRID } from "./glass-surface";
import * as coreExports from "./index";
import {
  computeAdaptiveGlassDpr,
  GlassBadge,
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassCard,
  GlassCheckbox,
  GlassInput,
  type GlassSurface,
  GlassSurfaceProvider,
  GlassSwitch,
  GlassTabs,
  MAX_GLASS_VIEW_PIXELS,
  useGlassSurface,
} from "./lab";

afterEach(() => {
  cleanup();
});

function SurfaceProbe() {
  const surface = useGlassSurface();
  return <span data-testid="glass-surface-probe">{surface}</span>;
}

describe("@kenfutwork/ui/liquid-glass 可选液态玻璃光学组件", () => {
  it("GlassSurfaceProvider 向子树传播 hybrid / liquid / frosted 材质选择", () => {
    const { rerender } = render(
      <GlassSurfaceProvider surface="hybrid">
        <SurfaceProbe />
      </GlassSurfaceProvider>,
    );
    expect(screen.getByTestId("glass-surface-probe").textContent).toBe(
      "hybrid",
    );

    rerender(
      <GlassSurfaceProvider surface="liquid">
        <SurfaceProbe />
      </GlassSurfaceProvider>,
    );
    expect(screen.getByTestId("glass-surface-probe").textContent).toBe(
      "liquid",
    );

    rerender(
      <GlassSurfaceProvider surface="frosted">
        <SurfaceProbe />
      </GlassSurfaceProvider>,
    );
    expect(screen.getByTestId("glass-surface-probe").textContent).toBe(
      "frosted",
    );
  });

  it("在无 WebGL2 环境下完整降级渲染，且按钮/标签/输入/开关/复选框真实交互正常", async () => {
    const user = userEvent.setup();
    const onPlay = vi.fn();

    function Harness() {
      const [surface, setSurface] = useState<GlassSurface>("hybrid");
      const [query, setQuery] = useState("");
      const [enabled, setEnabled] = useState(false);
      const [accepted, setAccepted] = useState(false);

      return (
        <GlassSurfaceProvider surface={surface}>
          <GlassCard className="p-4">
            <GlassBadge>OPTICAL</GlassBadge>
            <GlassTabs<GlassSurface>
              aria-label="液态玻璃材质模式"
              value={surface}
              onValueChange={setSurface}
              options={[
                { value: "hybrid", label: "混合" },
                { value: "liquid", label: "纯液态" },
                { value: "frosted", label: "毛玻璃" },
              ]}
            />
            <GlassButton onClick={onPlay}>播放预览</GlassButton>
            <GlassButtonGroup aria-label="视图操作组">
              <GlassButtonGroupItem>缩放</GlassButtonGroupItem>
              <GlassButtonGroupItem>复位</GlassButtonGroupItem>
            </GlassButtonGroup>
            <GlassInput
              aria-label="光学测试输入"
              clearLabel="清除"
              placeholder="输入命令…"
              value={query}
              onValueChange={setQuery}
            />
            <GlassSwitch
              label="启用镜面高光"
              checked={enabled}
              onChange={setEnabled}
            />
            <GlassCheckbox
              label="跟随系统降动效"
              checked={accepted}
              onChange={setAccepted}
            />
            <output data-testid="lg-state">
              {`${surface}|${query}|${String(enabled)}|${String(accepted)}`}
            </output>
          </GlassCard>
        </GlassSurfaceProvider>
      );
    }

    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "播放预览" }));
    expect(onPlay).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("radio", { name: "纯液态" }));
    const input = screen.getByRole("textbox", { name: "光学测试输入" });
    await user.type(input, "glass");

    await user.click(screen.getByRole("switch", { name: "启用镜面高光" }));
    await user.click(screen.getByRole("checkbox", { name: "跟随系统降动效" }));

    expect(screen.getByTestId("lg-state").textContent).toBe(
      "liquid|glass|true|true",
    );
  });

  it("GlassBadge 在 speed=0 时停用跑马灯回退以支持暂停状态", () => {
    const { container, rerender } = render(
      <GlassBadge speed={0}>PAUSED</GlassBadge>,
    );
    const fallbacks = container.querySelectorAll("[data-glass-fallback]");
    expect(fallbacks).toHaveLength(2);
    expect(fallbacks[0]?.className).toContain("hidden");
    expect(fallbacks[1]?.className).toContain("block");

    rerender(<GlassBadge speed={0.4}>PLAYING</GlassBadge>);
    expect(fallbacks[0]?.className).toContain("flex");
    expect(fallbacks[1]?.className).toContain("hidden");
  });

  it("大屏自适应 DPR 像素预算保护：中小控件保持 2x 锐度，巨型浮层平滑降采样且不低于 1x", () => {
    expect(computeAdaptiveGlassDpr(220, 40, 2)).toBe(2);
    expect(computeAdaptiveGlassDpr(320, 120, 2)).toBe(2);
    expect(computeAdaptiveGlassDpr(220, 40, 3)).toBe(2);

    const largeDialogDpr = computeAdaptiveGlassDpr(1020, 840, 2);
    expect(largeDialogDpr).toBeLessThan(1.5);
    expect(largeDialogDpr).toBeGreaterThanOrEqual(1);
    expect(
      Math.round(1020 * largeDialogDpr) * Math.round(840 * largeDialogDpr),
    ).toBeLessThanOrEqual(MAX_GLASS_VIEW_PIXELS * 1.02);

    expect(computeAdaptiveGlassDpr(1600, 1200, 2)).toBe(1);
  });

  it("核心子包仅导出运行时原语（排除实验室包装组件），且 hybrid 材质启用 RGB 色散与增强深色高光", () => {
    expect("GlassLayer" in coreExports).toBe(true);
    expect("GlassLens" in coreExports).toBe(true);
    expect("GlassSwitch" in coreExports).toBe(true);
    expect("GlassCheckbox" in coreExports).toBe(true);
    expect("GlassDialog" in coreExports).toBe(false);
    expect("GlassPopover" in coreExports).toBe(false);
    expect("GlassButton" in coreExports).toBe(false);

    const darkHybrid = faceOf("hybrid", 280, 48, true);
    expect(darkHybrid.split).toBe(HYBRID.split);
    expect(darkHybrid.shine).toBeGreaterThan(0.45);
    expect(darkHybrid.sheen).toBeGreaterThan(0.1);
  });

  it("构建产物 index.js 与 lab.js 经代码分割共享同一 GlassSurfaceProvider，不产生双引擎与双 Context", async () => {
    const coreDist = await import("../../dist/liquid-glass/index.js");
    const labDist = await import("../../dist/liquid-glass/lab.js");
    expect(coreDist.GlassSurfaceProvider).toBe(labDist.GlassSurfaceProvider);
    expect(coreDist.useGlassSurface).toBe(labDist.useGlassSurface);
    expect(coreDist.GlassLayer).toBe(labDist.GlassLayer);
    expect("GlassDialog" in coreDist).toBe(false);
    expect("GlassDialog" in labDist).toBe(true);
  });
});
