import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * UI 文案汉化守卫（画布与对话区）。
 *
 * 背景：画布/对话区曾混着英文文案——Excalidraw 原生 chrome 因未指定 `langCode`
 * 默认英文（右键菜单、缩放、帮助），我们自绘的按钮也留着英文 title/aria-label，
 * 用户直接看到「汉化不彻底」。
 *
 * 这是**显式禁列**而非通用本地化 linter：只锁已修的那批串，避免误报。
 * 新增界面文案时若真要用英文（如 Beta 借用词），不要往这里加噪音——
 * 先确认它是有意的品牌/术语。
 */
const ROOT = join(import.meta.dirname, "..", "src", "components");

const FILES = [
  join("canvas", "kenfut-canvas-host.tsx"),
  join("canvas", "kenfut-canvas-toolbar.tsx"),
  join("canvas", "kenfut-canvas-actions.ts"),
  join("canvas", "kenfut-canvas-persistence.ts"),
  join("canvas", "kenfut-canvas-adapter.ts"),
  join("canvas", "kenfut-canvas-generation.ts"),
  join("canvas", "kenfut-canvas-media-process.ts"),
  join("canvas", "kenfut-canvas-rpc.ts"),
  join("canvas", "kenfut-canvas-screenshot.ts"),
  "canvas-files-panel.tsx",
  "canvas-inspector.tsx",
  "canvas-logo-menu.tsx",
  "canvas-workspace-editor.tsx",
  join("brand-kit", "brand-kit-editor.tsx"),
  join("brand-kit", "brand-kit-sidebar.tsx"),
  join("brand-kit", "asset-card.tsx"),
  join("brand-kit", "color-section.tsx"),
  join("brand-kit", "font-section.tsx"),
  join("brand-kit", "image-section.tsx"),
  join("brand-kit", "logo-section.tsx"),
  join("brand-kit", "guidance-section.tsx"),
  join("brand-kit", "color-picker-popover.tsx"),
  join("brand-kit", "empty-state.tsx"),
];

/** 已汉化的英文串（出现即回归）。 */
const FORBIDDEN = [
  'title="AI Image"',
  'title="AI Video"',
  ">AI Image<",
  'aria-label="Background color"',
  'aria-label="Generated files"',
  'aria-label="Close color picker"',
  'aria-label="Close files panel"',
  'aria-label="Close layers panel"',
  'aria-label="Lock layer"',
  'aria-label="Toggle layer visibility"',
  'title="Remove mention"',
  'title="Attach images"',
  'title="Image model"',
  'title="Collapse panel"',
  'aria-label="Resize chat panel"',
  'title="Add reference image"',
  'placeholder="Describe the image you want to create..."',
  "selected on canvas",
  'placeholder="Kit name"',
  'aria-label="More actions"',
  ">Brand Kit<",
  'placeholder="Color name"',
  'title="Colors"',
  'title="Fonts"',
  'title="Images"',
  'title="Logos"',
  'title="Brand Guidance"',
  'aria-label="Add color"',
  'aria-label="Add font"',
  'label="Upload"',
  "No brand kits yet",
  "Create Brand Kit",
  "New Kit",
  "Extract from URL",
  ">Default<",
  "aria-label={`Delete ",
  "Fit All",
  // 转录里的工具行 / 思考行（2026-09-27 真机截图时发现仍是英文）
  "<span>Thinking...</span>",
  "<span>Thought for a moment</span>",
  '"AI is thinking"',
  '"Toggle thinking content"',
  'aria-label="Image viewer"',
  'title="Image failed to load"',
  '?? "Generated image"',
  // 额度不足弹窗整块英文（2026-09-27 扫描发现）
  "Not Enough Credits",
  "This generation requires",
  ">Required<",
  ">Available<",
  ">Needed<",
  "Claim Daily Credits",
  "Upgrade Plan",
  ">Cancel<",
];

describe("画布与对话区文案已汉化", () => {
  it("禁列里的英文串不出现在画布/对话/品牌套件组件中", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const content = readFileSync(join(ROOT, file), "utf-8");
      for (const needle of FORBIDDEN) {
        if (content.includes(needle)) {
          offenders.push(`${file}: ${needle}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("KenFutCanvasHost 工具栏使用中文标签", () => {
    const content = readFileSync(
      join(ROOT, "canvas", "kenfut-canvas-toolbar.tsx"),
      "utf-8",
    );
    expect(content).toContain('ariaLabel="画布节点工具栏"');
    expect(content).toContain('label: "图像生成"');
    expect(content).toContain('label: "视频生成"');
    expect(content).toContain('label: "音频生成"');
  });
});

describe("全局文字选中与主题令牌保留", () => {
  it("全局文字选中保留主色高亮且清理遗留第三方画布覆盖", () => {
    const css = readFileSync(join(ROOT, "..", "app", "globals.css"), "utf-8");
    expect(css).toContain("::selection {");
    expect(css).toContain("background-color: var(--primary)");
    expect(css).toContain("color: var(--primary-foreground)");
    expect(css).toContain(".react-flow__node");
    expect(css).not.toContain(".excalidraw");
  });
});
