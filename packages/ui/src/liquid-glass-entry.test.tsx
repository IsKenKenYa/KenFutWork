import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as coreExports from "./liquid-glass-entry";
import {
  GlassActionButton,
  GlassBadge,
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassCard,
  GlassCheckbox,
  GlassInput,
  GlassRangeSlider,
  type GlassSurface,
  GlassSurfaceProvider,
  GlassSwitch,
  GlassTabs,
  useGlassSurface,
} from "./liquid-glass-lab";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof Element !== "undefined") {
    if (typeof Element.prototype.setPointerCapture !== "function") {
      Element.prototype.setPointerCapture = () => {};
    }
    if (typeof Element.prototype.releasePointerCapture !== "function") {
      Element.prototype.releasePointerCapture = () => {};
    }
  }
});

afterEach(() => {
  cleanup();
});

function SurfaceProbe() {
  const surface = useGlassSurface();
  return <span data-testid="glass-surface-probe">{surface}</span>;
}

describe("@kenfutwork/ui/liquid-glass 液态玻璃组件集成", () => {
  it("深色工作台浮层跟随混合材质控件使用灰色着色", () => {
    expect(coreExports.SURFACE_CARD.optics.dark).toMatchObject({
      tintColor: "#333333",
      tint: 0.7,
    });
  });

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

  it("原版 GlassCard、GlassActionButton、GlassTabs、GlassInput、GlassSwitch、GlassCheckbox 与 RangeSlider 在无 WebGL2 环境下完整可交互", async () => {
    const user = userEvent.setup();
    const onPlay = vi.fn();
    const onDeploy = vi.fn(() => Promise.resolve());

    function Harness() {
      const [surface, setSurface] = useState<GlassSurface>("hybrid");
      const [query, setQuery] = useState("");
      const [enabled, setEnabled] = useState(false);
      const [accepted, setAccepted] = useState(false);
      const [level, setLevel] = useState(50);

      return (
        <GlassSurfaceProvider surface={surface}>
          <GlassCard className="p-4">
            <GlassBadge>v4.0</GlassBadge>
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
            <GlassActionButton
              pendingLabel="发布中"
              successLabel="已发布"
              onAction={onDeploy}
            >
              发布
            </GlassActionButton>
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
            <GlassRangeSlider
              label="折射示例"
              value={level}
              onChange={setLevel}
              min={0}
              max={100}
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

    await user.click(screen.getByRole("button", { name: "发布" }));
    await waitFor(() => {
      expect(onDeploy).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole("radio", { name: "纯液态" }));
    const input = screen.getByRole("textbox", { name: "光学测试输入" });
    await user.type(input, "glass");

    await user.click(screen.getByRole("switch", { name: "启用镜面高光" }));
    await user.click(screen.getByRole("checkbox", { name: "跟随系统降动效" }));

    expect(screen.getByTestId("lg-state").textContent).toBe(
      "liquid|glass|true|true",
    );
  });

  it("核心入口仅导出运行时原语，构建产物 index.js 与 lab.js 共享同一 GlassSurfaceProvider 与 GlassCard", async () => {
    expect("GlassLayer" in coreExports).toBe(true);
    expect("GlassLens" in coreExports).toBe(true);
    expect("GlassCard" in coreExports).toBe(true);
    expect("GlassSwitch" in coreExports).toBe(true);
    expect("GlassCheckbox" in coreExports).toBe(true);
    expect("GlassDialog" in coreExports).toBe(false);
    expect("GlassAccordion" in coreExports).toBe(false);
    expect("sweepPage" in coreExports).toBe(false);

    const coreDist = await import("../dist/liquid-glass/index.js");
    const labDist = await import("../dist/liquid-glass/lab.js");
    expect(coreDist.GlassSurfaceProvider).toBe(labDist.GlassSurfaceProvider);
    expect(coreDist.useGlassSurface).toBe(labDist.useGlassSurface);
    expect(coreDist.GlassLayer).toBe(labDist.GlassLayer);
    expect(coreDist.GlassCard).toBe(labDist.GlassCard);
    expect("GlassDialog" in coreDist).toBe(false);
    expect("GlassDialog" in labDist).toBe(true);
    expect("GlassActionButton" in labDist).toBe(true);
    expect("GlassDateReel" in labDist).toBe(true);
  });

  it("组件目录只包含注册表中的 42 个文件且业务原语不覆盖光学常数", () => {
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const upstreamDir = resolve(srcDir, "liquid-glass");
    const files: string[] = [];
    const walk = (dir: string, prefix = "") => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(resolve(dir, entry.name), rel);
        } else {
          files.push(rel);
        }
      }
    };
    walk(upstreamDir);

    expect(files).toHaveLength(42);
    expect(existsSync(resolve(upstreamDir, "overlay-engine.ts"))).toBe(false);
    expect(existsSync(resolve(upstreamDir, "overlay-math.ts"))).toBe(false);
    expect(existsSync(resolve(upstreamDir, "glass-lab-helpers.tsx"))).toBe(
      false,
    );
    expect(
      existsSync(
        resolve(upstreamDir, "controls/glass/useUnifiedControlGlass.ts"),
      ),
    ).toBe(false);

    const bridgeSource = readFileSync(
      resolve(srcDir, "primitives/liquid-glass-bridge.tsx"),
      "utf8",
    );
    expect(bridgeSource).not.toContain("LIQUID_GLASS_OVERLAY_OPTICS");
    expect(bridgeSource).not.toContain("LIQUID_GLASS_FIELD_OPTICS");
    expect(bridgeSource).not.toContain("LIQUID_GLASS_BUTTON_CLEAR_OPTICS");

    // 校验手工维护的 lab.d.ts 与 liquid-glass-lab.ts 导出完全一致，防止声明漂移
    const labSrc = readFileSync(resolve(srcDir, "liquid-glass-lab.ts"), "utf8");
    const labDts = readFileSync(
      resolve(srcDir, "liquid-glass-types/liquid-glass-lab.d.ts"),
      "utf8",
    );
    const normalizeExports = (text: string) =>
      text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^"use client";\s*/m, "")
        .replace(/\.js";/g, '";')
        .trim();
    expect(normalizeExports(labDts)).toBe(normalizeExports(labSrc));
  });
});
