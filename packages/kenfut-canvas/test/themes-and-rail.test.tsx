import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  createDemoCanvasDocument,
  createDemoNodeRegistry,
} from "../src/demo/KenFutCanvasDemo.js";
import { KenFutCanvas } from "../src/engine/KenFutCanvas.js";
import { createCanvasStore } from "../src/engine/store.js";
import { ToolRail } from "../src/engine/ToolRail.js";
import { getCanvasTheme, KFC_THEMES } from "../src/engine/themes.js";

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
});
