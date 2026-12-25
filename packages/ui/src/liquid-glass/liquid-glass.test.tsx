import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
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
  getGlassEngineStats,
  MAX_GLASS_VIEW_PIXELS,
  useGlassSurface,
} from "./lab";
import {
  createOverlayGlassEngine,
  detectHostMergeGroup,
  detectHostStackingLayer,
  resolveHostStackZIndex,
} from "./overlay-engine";
import {
  classifyGlassTone,
  computeDualKawasePyramidLevels,
  computeOverlayViewportDpr,
  computeSdfGroupBatches,
  computeVisibleClipRect,
  isElementDarkScheme,
  MAX_OVERLAY_VIEWPORT_PIXELS,
  sampleLuminanceGrid,
} from "./overlay-math";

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

  it("Phase 4 单屏零回读引擎体积门禁：核心运行时 raw <= 56 KB、brotli <= 19 KB、gzip <= 21.5 KB，且零 dom-snapshot 与零二次运行时", () => {
    const distDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../dist/liquid-glass",
    );
    const visited = new Set<string>();
    const trace = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      const src = readFileSync(resolve(distDir, file), "utf8");
      for (const match of src.matchAll(
        /from\s*["']\.\/([^"']+\.js)["']|import\(["']\.\/([^"']+\.js)["']\)/g,
      )) {
        const next = match[1] || match[2];
        if (next) trace(next);
      }
    };
    trace("index.js");

    let rawBytes = 0;
    let gzipBytes = 0;
    let brotliBytes = 0;
    let combined = "";
    for (const file of visited) {
      const buf = readFileSync(resolve(distDir, file));
      rawBytes += buf.length;
      gzipBytes += gzipSync(buf).length;
      brotliBytes += brotliCompressSync(buf).length;
      combined += buf.toString("utf8");
    }

    expect(rawBytes).toBeLessThanOrEqual(56 * 1024);
    expect(gzipBytes).toBeLessThanOrEqual(21.5 * 1024);
    expect(brotliBytes).toBeLessThanOrEqual(19 * 1024);
    expect(combined).not.toContain("drawAround");
    expect(combined).not.toContain("drawDom");
    expect(combined).not.toContain("textBehind");
    expect(combined).not.toContain("Liquid glass renderer unavailable");

    const stats = getGlassEngineStats();
    expect(stats.readbackCount).toBe(0);
    expect(stats.domSnapshotCount).toBe(0);
  });

  it("Phase 4 图形算法门禁：Dual-Kawase 金字塔尺寸、16×16 亮度采样滞回与同组 SDF 分层合批", () => {
    const levels = computeDualKawasePyramidLevels(1024, 576, 4);
    expect(levels).toEqual([
      { level: 1, width: 512, height: 288 },
      { level: 2, width: 256, height: 144 },
      { level: 3, width: 128, height: 72 },
      { level: 4, width: 64, height: 36 },
    ]);
    const tiny = computeDualKawasePyramidLevels(40, 24, 4);
    expect(tiny.every((l) => l.width >= 16 && l.height >= 16)).toBe(true);

    const grid = new Float32Array(16 * 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        grid[y * 16 + x] = x < 8 ? 0.12 : 0.88;
      }
    }
    const leftLuma = sampleLuminanceGrid(
      grid,
      16,
      { left: 0, top: 0, right: 200, bottom: 200 },
      1000,
      800,
    );
    const rightLuma = sampleLuminanceGrid(
      grid,
      16,
      { left: 700, top: 0, right: 980, bottom: 200 },
      1000,
      800,
    );
    expect(leftLuma).toBeLessThan(0.2);
    expect(rightLuma).toBeGreaterThan(0.8);
    expect(classifyGlassTone(leftLuma)).toBe("dark");
    expect(classifyGlassTone(rightLuma)).toBe("light");
    // 滞回区间防止临界亮度闪烁
    expect(classifyGlassTone(0.52, "dark")).toBe("dark");
    expect(classifyGlassTone(0.48, "light")).toBe("light");

    const clip = { left: 0, top: 0, right: 1280, bottom: 800 };
    const batches = computeSdfGroupBatches([
      { id: 1, groupId: "toolbar", layer: 0, clipRect: clip },
      { id: 2, groupId: "toolbar", layer: 0, clipRect: clip },
      { id: 3, groupId: "toolbar", layer: 1, clipRect: clip },
      { id: 4, groupId: null, layer: 0, clipRect: clip },
    ]);
    // layer=0 同组两项合并为 1 批；layer=1 不与 layer=0 混批；独立项单独成批
    expect(batches).toHaveLength(3);
    expect(batches.find((b) => b.length === 2)?.map((i) => i.id)).toEqual([
      1, 2,
    ]);

    // 1920×1080 Retina 2x（8.29M 物理像素）按预算平滑降至 ~1.12x，4K 100% 缩放不低于 1x
    const dprRetina = computeOverlayViewportDpr(1920, 1080, 2);
    expect(dprRetina).toBeGreaterThanOrEqual(1);
    expect(dprRetina).toBeLessThan(1.5);
    expect(
      Math.round(1920 * dprRetina) * Math.round(1080 * dprRetina),
    ).toBeLessThanOrEqual(MAX_OVERLAY_VIEWPORT_PIXELS * 1.05);
    expect(computeOverlayViewportDpr(3840, 2160, 2)).toBe(1);
  });

  it("Phase 4 堆叠层、滚动祖先裁剪（含 fixed 逃逸与包含块）及局部明暗作用域识别正确", () => {
    const scrollBox = document.createElement("div");
    scrollBox.style.overflow = "hidden";
    scrollBox.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 50,
        right: 400,
        bottom: 350,
        width: 300,
        height: 300,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;

    const child = document.createElement("button");
    scrollBox.appendChild(child);

    const fixedChild = document.createElement("div");
    fixedChild.style.position = "fixed";
    scrollBox.appendChild(fixedChild);

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogBtn = document.createElement("button");
    dialog.appendChild(dialogBtn);

    const mergeWrap = document.createElement("div");
    mergeWrap.setAttribute("data-glass-merge-group", "dock-actions");
    const mergeBtn = document.createElement("button");
    mergeWrap.appendChild(mergeBtn);

    const darkScope = document.createElement("div");
    darkScope.setAttribute("data-kf-scope", "dark");
    const scopedLight = document.createElement("div");
    scopedLight.setAttribute("data-kf-scope", "light");
    darkScope.appendChild(scopedLight);

    document.body.append(scrollBox, dialog, mergeWrap, darkScope);
    try {
      expect(computeVisibleClipRect(child, 1280, 800)).toEqual({
        left: 100,
        top: 50,
        right: 400,
        bottom: 350,
      });
      // 普通 overflow:hidden 不裁剪 position:fixed 后代
      expect(computeVisibleClipRect(fixedChild, 1280, 800)).toEqual({
        left: 0,
        top: 0,
        right: 1280,
        bottom: 800,
      });
      // 带有 transform 的包含块会裁剪 position:fixed 后代
      scrollBox.style.transform = "translateZ(0)";
      expect(computeVisibleClipRect(fixedChild, 1280, 800)).toEqual({
        left: 100,
        top: 50,
        right: 400,
        bottom: 350,
      });

      expect(detectHostStackingLayer(child)).toBe(0);
      expect(detectHostStackingLayer(dialogBtn)).toBe(1);
      expect(detectHostMergeGroup(child)).toBeNull();
      expect(detectHostMergeGroup(mergeBtn)).toBe("dock-actions");

      // 祖先 opacity: 0 裁剪、AlertDialog/高 z-index 数据库弹窗识别、跨包含块 fixed 裁剪恢复及空引擎 drive 保护
      const outerClip = document.createElement("div");
      outerClip.style.overflow = "hidden";
      outerClip.getBoundingClientRect = () =>
        ({
          left: 20,
          top: 30,
          right: 260,
          bottom: 240,
          width: 240,
          height: 210,
          x: 20,
          y: 30,
          toJSON: () => ({}),
        }) as DOMRect;
      const transformedMid = document.createElement("div");
      transformedMid.style.transform = "translateZ(0)";
      const nestedFixed = document.createElement("button");
      nestedFixed.style.position = "fixed";
      transformedMid.appendChild(nestedFixed);
      outerClip.appendChild(transformedMid);

      const hiddenAncestor = document.createElement("div");
      hiddenAncestor.style.opacity = "0";
      const hiddenChild = document.createElement("button");
      hiddenAncestor.appendChild(hiddenChild);

      const highZDialog = document.createElement("div");
      highZDialog.style.position = "fixed";
      highZDialog.style.zIndex = "120";
      const highZBtn = document.createElement("button");
      highZDialog.appendChild(highZBtn);

      const alertDialog = document.createElement("div");
      alertDialog.setAttribute("role", "alertdialog");
      const alertBtn = document.createElement("button");
      alertDialog.appendChild(alertBtn);

      document.body.append(outerClip, hiddenAncestor, highZDialog, alertDialog);
      try {
        // 跨过 transform 包含块后，外层 overflow:hidden 仍生效
        expect(computeVisibleClipRect(nestedFixed, 1280, 800)).toEqual({
          left: 20,
          top: 30,
          right: 260,
          bottom: 240,
        });
        // 祖先 opacity:0 返回空裁剪框
        expect(computeVisibleClipRect(hiddenChild, 1280, 800)).toEqual({
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
        });
        expect(detectHostStackingLayer(alertBtn)).toBe(1);
        expect(detectHostStackingLayer(highZBtn)).toBe(1);
        expect(resolveHostStackZIndex(highZBtn)).toBe(120);

        // 未初始化 WebGL2 且无宿主时 drive() 拒绝入队，杜绝泄漏与锁死
        const idleEngine = createOverlayGlassEngine();
        expect(idleEngine.drive(() => true)).toBe(false);
      } finally {
        outerClip.remove();
        hiddenAncestor.remove();
        highZDialog.remove();
        alertDialog.remove();
      }

      expect(isElementDarkScheme(darkScope)).toBe(true);
      expect(isElementDarkScheme(scopedLight)).toBe(false);
    } finally {
      scrollBox.remove();
      dialog.remove();
      mergeWrap.remove();
      darkScope.remove();
    }
  });
});
