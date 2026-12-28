import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  createDemoCanvasDocument,
  createDemoNodeRegistry,
} from "../src/demo/KenFutCanvasDemo.js";
import { resolveCanvasHdScale } from "../src/engine/context.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";
import { ToolRail } from "../src/engine/ToolRail.js";
import {
  canvasThemeTokensToCssVars,
  getCanvasTheme,
  type KenFutCanvasHostTheme,
  KFC_THEMES,
  resolveCanvasThemeState,
} from "../src/engine/themes.js";

function setup() {
  const registry = createDemoNodeRegistry();
  const store = createCanvasStore({
    registry,
    initialDocument: createDemoCanvasDocument(),
  });
  return { registry, store };
}

describe("画布主题", () => {
  it("主题 id 唯一，旧值 dark / light 映射到石墨与纸面，未知值返回 undefined", () => {
    const ids = KFC_THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getCanvasTheme("dark")?.id).toBe("graphite");
    expect(getCanvasTheme("light")?.id).toBe("paper");
    expect(getCanvasTheme("blender")?.grid).toBe("lines");
    expect(getCanvasTheme("neon")).toBeUndefined();
    expect(getCanvasTheme(undefined)).toBeUndefined();
  });

  it("传入 theme 时写到画布根节点，省略时不写以便继承祖先主题", () => {
    const { registry, store } = setup();
    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} theme="riso" />
      </div>,
    );
    expect(screen.getByTestId("kenfut-canvas-root")).toHaveAttribute(
      "data-kfc-theme",
      "riso",
    );
    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} />
      </div>,
    );
    expect(screen.getByTestId("kenfut-canvas-root")).not.toHaveAttribute(
      "data-kfc-theme",
    );
  });

  it("提供 onThemeChange 才显示主题选择器，选择后回调新主题", () => {
    const { registry, store } = setup();
    const onThemeChange = vi.fn();
    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry} theme="graphite" />
      </div>,
    );
    expect(screen.queryByRole("button", { name: "画布主题" })).toBeNull();

    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          theme="graphite"
          onThemeChange={onThemeChange}
        />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "画布主题" }));
    const picker = screen.getByRole("dialog", { name: "画布主题" });
    const options = within(picker).getAllByRole("radio");
    expect(options).toHaveLength(KFC_THEMES.length);
    expect(within(picker).getByRole("radio", { name: /石墨/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(picker).getByRole("radio", { name: /节点工坊/ }));
    expect(onThemeChange).toHaveBeenCalledWith("blender");
  });

  it("独立画布支持宿主联动令牌协议，并可在主题选择器中切换「跟随宿主主题」与独立预设", () => {
    const { registry, store } = setup();
    const onThemeChange = vi.fn();
    const onFollowHostThemeChange = vi.fn();
    const hostTheme: KenFutCanvasHostTheme = {
      label: "液态玻璃",
      scheme: "dark",
      basePreset: "graphite",
      surface: "liquid",
      grid: "dots",
      gridGap: 24,
      swatch: ["#0c0f15", "#1a212e", "#f4f7fb", "#11151e", "#7fa7a0"],
      tokens: {
        bg: "var(--kf-bg)",
        bgImage: "var(--kf-bg-gradient, none)",
        accent: "#60a5fa",
      },
    };

    expect(canvasThemeTokensToCssVars(hostTheme.tokens)).toEqual({
      "--kfc-bg": "var(--kf-bg)",
      "--kfc-bg-image": "var(--kf-bg-gradient, none)",
      "--kfc-accent": "#60a5fa",
    });

    const linkedState = resolveCanvasThemeState({
      theme: "blender",
      hostTheme,
      followHostTheme: true,
    });
    expect(linkedState.isHostLinked).toBe(true);
    expect(linkedState.dataTheme).toBe("graphite");
    expect(linkedState.surface).toBe("liquid");
    expect(linkedState.cssVars["--kfc-bg"]).toBe("var(--kf-bg)");

    const { rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          theme="blender"
          hostTheme={hostTheme}
          followHostTheme={true}
          onFollowHostThemeChange={onFollowHostThemeChange}
          onThemeChange={onThemeChange}
        />
      </div>,
    );

    const root = screen.getByTestId("kenfut-canvas-root");
    expect(root).toHaveAttribute("data-kfc-theme", "graphite");
    expect(root).toHaveAttribute("data-kfc-host-linked", "true");
    expect(root).toHaveAttribute("data-kfc-surface", "liquid");
    expect(root.style.getPropertyValue("--kfc-bg")).toBe("var(--kf-bg)");
    expect(root.style.getPropertyValue("--kfc-accent")).toBe("#60a5fa");

    fireEvent.click(screen.getByRole("button", { name: "画布主题" }));
    const picker = screen.getByRole("dialog", { name: "画布主题" });
    const hostOption = within(picker).getByRole("radio", {
      name: /跟随宿主主题 · 液态玻璃/,
    });
    expect(hostOption).toHaveAttribute("aria-checked", "true");
    expect(
      within(picker).getByRole("radio", { name: /节点工坊/ }),
    ).toHaveAttribute("aria-checked", "false");

    // 切选独立预设时同时通知关闭宿主联动并回调 onThemeChange
    fireEvent.click(within(picker).getByRole("radio", { name: /节点工坊/ }));
    expect(onFollowHostThemeChange).toHaveBeenCalledWith(false);
    expect(onThemeChange).toHaveBeenCalledWith("blender");

    // 切为独立态后清除宿主联动属性与内联令牌，再点「跟随宿主主题」恢复联动
    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          theme="blender"
          hostTheme={hostTheme}
          followHostTheme={false}
          onFollowHostThemeChange={onFollowHostThemeChange}
          onThemeChange={onThemeChange}
        />
      </div>,
    );
    expect(root).toHaveAttribute("data-kfc-theme", "blender");
    expect(root).not.toHaveAttribute("data-kfc-host-linked");
    expect(root).not.toHaveAttribute("data-kfc-surface");
    expect(root.style.getPropertyValue("--kfc-bg")).toBe("");

    fireEvent.click(
      within(screen.getByRole("dialog", { name: "画布主题" })).getByRole(
        "radio",
        { name: /跟随宿主主题 · 液态玻璃/ },
      ),
    );
    expect(onFollowHostThemeChange).toHaveBeenCalledWith(true);
  });
});

describe("左侧工具栏", () => {
  it("菜单项带上 registry 分类，点击后添加节点并收起菜单", () => {
    const { registry, store } = setup();
    const onAddNode = vi.fn();
    const [first] = registry
      .listNodeTypes()
      .filter((d) => d.category !== "group");
    if (!first) throw new Error("demo registry 缺少节点类型");
    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas store={store} registry={registry}>
          <ToolRail
            ariaLabel="测试工具栏"
            onAddNode={onAddNode}
            groups={[
              {
                id: "all",
                label: "全部节点",
                icon: () => null,
                items: [{ type: first.type, label: first.label }],
              },
            ]}
          />
        </KenFutCanvas>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "全部节点" }));
    const item = screen.getByRole("menuitem", { name: first.label });
    expect(item).toHaveAttribute("data-category", first.category);
    fireEvent.click(item);
    expect(onAddNode).toHaveBeenCalledWith(first.type);
    expect(screen.getByRole("menu", { hidden: true })).toHaveAttribute(
      "data-open",
      "false",
    );
  });

  it("宿主注入 renderGlassChrome 时为工具栏与视图栏挂载 data-glass-host，且未展开菜单不预挂玻璃层", () => {
    const { registry, store } = setup();
    const [first] = registry
      .listNodeTypes()
      .filter((d) => d.category !== "group");
    if (!first) throw new Error("demo registry 缺少节点类型");

    render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          onThemeChange={() => {}}
          renderGlassChrome={(opts) => (
            <span
              data-testid="mock-glass-layer"
              data-surface={opts?.surface ?? "hybrid"}
              data-swell={String(opts?.swell ?? false)}
              data-rest-height={
                opts?.restHeight !== undefined ? String(opts.restHeight) : ""
              }
            />
          )}
        >
          <ToolRail
            ariaLabel="玻璃工具栏"
            onAddNode={() => {}}
            groups={[
              {
                id: "all",
                label: "全部节点",
                icon: () => null,
                items: [{ type: first.type, label: first.label }],
              },
            ]}
          />
        </KenFutCanvas>
      </div>,
    );

    const railToolbar = screen.getByRole("toolbar", { name: "玻璃工具栏" });
    const viewbar = screen.getByRole("toolbar", { name: "视图控制" });
    const themeBtn = screen.getByRole("button", { name: "画布主题" });
    const helpBtn = screen.getByRole("button", { name: "快捷键说明" });
    const closedMenu = screen.getByRole("menu", { hidden: true });

    expect(railToolbar).toHaveAttribute("data-glass-host", "");
    expect(within(railToolbar).getByTestId("mock-glass-layer")).toHaveAttribute(
      "data-swell",
      "false",
    );
    expect(within(railToolbar).getByTestId("mock-glass-layer")).toHaveAttribute(
      "data-rest-height",
      "42",
    );
    expect(viewbar).toHaveAttribute("data-glass-host", "");
    expect(within(viewbar).getByTestId("mock-glass-layer")).toHaveAttribute(
      "data-swell",
      "false",
    );
    expect(themeBtn).toHaveAttribute("data-glass-host", "");
    expect(within(themeBtn).getByTestId("mock-glass-layer")).toHaveAttribute(
      "data-swell",
      "true",
    );
    expect(helpBtn).toHaveAttribute("data-glass-host", "");
    expect(closedMenu).not.toHaveAttribute("data-glass-host");
    expect(within(closedMenu).queryByTestId("mock-glass-layer")).toBeNull();

    // 展开分组菜单后按需挂载 frosted 玻璃层
    fireEvent.click(screen.getByRole("button", { name: "全部节点" }));
    expect(closedMenu).toHaveAttribute("data-glass-host", "");
    expect(within(closedMenu).getByTestId("mock-glass-layer")).toHaveAttribute(
      "data-surface",
      "frosted",
    );
  });

  it("节点选择器不再渲染系统原生 select，支持独立主题化浮层、键盘导航与宿主 renderSelect 注入", () => {
    const { registry, store } = setup();
    const textNode = store
      .getState()
      .document.nodes.find((n) => n.type === "text");
    if (!textNode) throw new Error("demo 文档缺少 text 节点");

    const { container, rerender } = render(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          theme="riso"
          renderGlassChrome={(opts) => (
            <span
              data-testid="select-glass-layer"
              data-surface={opts?.surface ?? "frosted"}
            />
          )}
        />
      </div>,
    );

    act(() => {
      store.getState().setFocusedNode(textNode.id);
    });

    // 禁止出现系统原生 <select>
    expect(container.querySelector("select")).toBeNull();
    const trigger = screen.getByRole("combobox", { name: "文本类型" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    // 键盘展开并按 ArrowDown + Enter 切换到 Markdown；期间按 Delete 不得误删当前选中节点
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const listbox = screen.getByRole("listbox", { name: "文本类型" });
    expect(listbox).toHaveAttribute("data-kfc-theme", "riso");
    expect(listbox).toHaveAttribute("data-glass-host", "");
    expect(within(listbox).getByTestId("select-glass-layer")).toHaveAttribute(
      "data-surface",
      "frosted",
    );

    fireEvent.keyDown(trigger, { key: "Delete" });
    expect(
      store.getState().document.nodes.some((n) => n.id === textNode.id),
    ).toBe(true);

    // 展开态点击关联 <label> 应干净收起而不会立刻重开
    const fieldLabel = container.querySelector<HTMLLabelElement>(
      `label[for="${trigger.id}"]`,
    );
    expect(fieldLabel).not.toBeNull();
    if (fieldLabel) {
      fireEvent.pointerDown(fieldLabel);
      fireEvent.click(fieldLabel);
    }
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(
      store.getState().document.nodes.find((n) => n.id === textNode.id)?.data
        .params?.textType,
    ).toBe("markdown");

    // 模拟高倍缩放触发器宽 512px 时，独立浮层必须收敛在紧凑宽度区间且随画布视口缩放自动收起
    const rectSpy = vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 220,
      width: 512,
      height: 60,
      top: 220,
      right: 712,
      bottom: 280,
      left: 200,
      toJSON: () => ({}),
    });
    try {
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const clampedListbox = screen.getByRole("listbox", { name: "文本类型" });
      expect(
        Number.parseFloat(clampedListbox.style.minWidth),
      ).toBeLessThanOrEqual(208);
      expect(
        Number.parseFloat(clampedListbox.style.maxWidth),
      ).toBeLessThanOrEqual(256);
      act(() => {
        store.getState().setViewport({ x: 180, y: 120, zoom: 0.49 });
      });
      expect(screen.queryByRole("listbox")).toBeNull();
    } finally {
      rectSpy.mockRestore();
    }

    // 宿主注入 renderSelect 时直接委托宿主选择器
    const hostSelectSpy = vi.fn();
    rerender(
      <div style={{ width: 960, height: 600 }}>
        <KenFutCanvas
          store={store}
          registry={registry}
          theme="riso"
          renderSelect={(selectProps) => (
            <button
              type="button"
              data-testid="host-injected-select"
              onClick={() => {
                hostSelectSpy(selectProps.value);
                selectProps.onValueChange("script");
              }}
            >
              {selectProps.ariaLabel}:{selectProps.value}
            </button>
          )}
        />
      </div>,
    );
    fireEvent.click(screen.getByTestId("host-injected-select"));
    expect(hostSelectSpy).toHaveBeenCalledWith("markdown");
    expect(
      store.getState().document.nodes.find((n) => n.id === textNode.id)?.data
        .params?.textType,
    ).toBe("script");
  });

  it("高倍缩放分档重采样具备滞回边界，且停稳后激活节点高清占位并在回落至 1× 时恢复自然流", () => {
    // 纯函数分档与滞回验证
    expect(resolveCanvasHdScale(0, 1)).toBe(1);
    expect(resolveCanvasHdScale(Number.NaN, 2)).toBe(1);
    expect(resolveCanvasHdScale(1.0, 1)).toBe(1);
    expect(resolveCanvasHdScale(1.15, 1)).toBe(1);
    expect(resolveCanvasHdScale(1.2, 1)).toBe(2);
    expect(resolveCanvasHdScale(1.1, 2)).toBe(2);
    expect(resolveCanvasHdScale(1.05, 2)).toBe(1);
    expect(resolveCanvasHdScale(2.0, 2)).toBe(2);
    expect(resolveCanvasHdScale(2.1, 2)).toBe(2.5);
    expect(resolveCanvasHdScale(2.0, 2.5)).toBe(2.5);
    expect(resolveCanvasHdScale(1.9, 2.5)).toBe(2);
    expect(resolveCanvasHdScale(1.0, 2.5)).toBe(1);

    vi.useFakeTimers();
    const { registry, store } = setup();
    const textNode = store
      .getState()
      .document.nodes.find((n) => n.type === "text");
    if (!textNode) throw new Error("demo 文档缺少 text 节点");

    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("kfc-node__surface") ? 208 : 0;
      });
    try {
      render(
        <div style={{ width: 960, height: 600 }}>
          <KenFutCanvas store={store} registry={registry} />
        </div>,
      );

      const canvasRoot = screen.getByTestId("kenfut-canvas-root");
      const nodeEl = screen.getByTestId(`kenfut-node-${textNode.id}`);
      expect(canvasRoot.getAttribute("data-hd-scale")).toBeNull();
      expect(nodeEl.classList.contains("kfc-node--hd")).toBe(false);
      expect(nodeEl.style.height).toBe("");

      // 缩放至 250%：手势期间不立刻切档，停稳 120ms 后切换至 2.5× 高清档位并锁定外层 1× 高度
      act(() => {
        store.getState().setViewport({ x: 40, y: 40, zoom: 2.5 });
      });
      expect(canvasRoot.getAttribute("data-hd-scale")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(140);
      });
      expect(canvasRoot.getAttribute("data-hd-scale")).toBe("2.5");
      expect(nodeEl.getAttribute("data-hd-scale")).toBe("2.5");
      expect(nodeEl.classList.contains("kfc-node--hd")).toBe(true);
      expect(nodeEl.style.height).toBe("208px");
      expect(nodeEl.style.getPropertyValue("--kfc-hd-scale")).toBe("2.5");

      // 缩放至 150%：停稳后切换至 2× 档位
      act(() => {
        store.getState().setViewport({ x: 40, y: 40, zoom: 1.5 });
      });
      act(() => {
        vi.advanceTimersByTime(140);
      });
      expect(canvasRoot.getAttribute("data-hd-scale")).toBe("2");
      expect(nodeEl.getAttribute("data-hd-scale")).toBe("2");
      expect(nodeEl.classList.contains("kfc-node--hd")).toBe(true);

      // 回到 100%：恢复自然流布局，移除高清类与内联高度
      act(() => {
        store.getState().setViewport({ x: 0, y: 0, zoom: 1.0 });
      });
      act(() => {
        vi.advanceTimersByTime(140);
      });
      expect(canvasRoot.getAttribute("data-hd-scale")).toBeNull();
      expect(nodeEl.getAttribute("data-hd-scale")).toBeNull();
      expect(nodeEl.classList.contains("kfc-node--hd")).toBe(false);
      expect(nodeEl.style.height).toBe("");
    } finally {
      offsetHeightSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
