import { DEFAULT_APPEARANCE_SETTINGS } from "@kenfutwork/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsIcon } from "lucide-react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyAppearanceToDocument } from "../theme/engine.js";
import {
  ActionButton,
  ActionIcon,
  Button,
  ButtonGroup,
  ButtonGroupItem,
  ButtonGroupSeparator,
  ButtonGroupText,
  GlassGroup,
  GlassGroupDivider,
  SegmentedControl,
  SlideToConfirm,
  TabBar,
  TabBarPanel,
  triggerPageSweep,
} from "./actions.js";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./data.js";
import {
  Badge,
  EmptyState,
  Kbd,
  KbdGroup,
  Progress,
  ScrollArea,
  Surface,
} from "./display.js";
import {
  Checkbox,
  DateReel,
  FormField,
  Input,
  Slider,
  Switch,
} from "./fields.js";
import {
  dispatchGlassToast,
  hasHardwareWebGL2,
  isLiquidGlassDocumentActive,
  observeDocumentMaterial,
  registerLiquidGlassExtendedLoader,
  registerLiquidGlassLoader,
  resetLiquidGlassHardwareProbeForTest,
} from "./liquid-glass-bridge.js";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  SearchField,
  Select,
  SelectContent,
  SelectField,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "./navigation.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  ConfirmDialog,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  GlassToasterHost,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Sheet,
  SheetContent,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./overlays.js";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver !== "function") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.IntersectionObserver !== "function") {
    globalThis.IntersectionObserver = class IntersectionObserver {
      root = null;
      rootMargin = "";
      thresholds = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "function"
  ) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  if (typeof Element !== "undefined") {
    if (typeof Element.prototype.setPointerCapture !== "function") {
      Element.prototype.setPointerCapture = () => {};
    }
    if (typeof Element.prototype.releasePointerCapture !== "function") {
      Element.prototype.releasePointerCapture = () => {};
    }
    if (typeof Element.prototype.scrollIntoView !== "function") {
      Element.prototype.scrollIntoView = () => {};
    }
    if (typeof Element.prototype.getAnimations !== "function") {
      Element.prototype.getAnimations = () => [];
    }
  }
});

afterEach(() => {
  cleanup();
});

describe("@kenfutwork/ui Layer 1 基础原语", () => {
  it("ActionIcon 强制提供无障碍名称且装饰图标隐藏", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <ActionIcon
        label="打开偏好"
        icon={<SettingsIcon />}
        active
        onClick={onClick}
      />,
    );
    const button = screen.getByRole("button", { name: "打开偏好" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("FormField 自动绑定 label、提示与报错描述并标记 aria-invalid", () => {
    render(
      <FormField
        label="供应商地址"
        hint="填写完整 HTTPS 网关地址"
        error="请输入有效 URL"
        required
      >
        {(controlProps) => <Input {...controlProps} placeholder="https://…" />}
      </FormField>,
    );
    const input = screen.getByRole("textbox", { name: "供应商地址" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain("-hint");
    expect(input.getAttribute("aria-describedby")).toContain("-error");
    expect(screen.getByRole("alert").textContent).toBe("请输入有效 URL");
  });

  it("SegmentedControl 与 Tabs 支持无障碍选中切换", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [mode, setMode] = useState<"list" | "rail">("list");
      return (
        <>
          <SegmentedControl
            ariaLabel="侧栏形态"
            value={mode}
            onValueChange={setMode}
            options={[
              { value: "list", label: "完整列表" },
              { value: "rail", label: "紧凑窄轨" },
            ]}
          />
          <Tabs defaultValue="a">
            <TabsList>
              <TabsTrigger value="a">基础</TabsTrigger>
              <TabsTrigger value="b">高级</TabsTrigger>
            </TabsList>
            <TabsContent value="a">基础内容</TabsContent>
            <TabsContent value="b">高级内容</TabsContent>
          </Tabs>
        </>
      );
    }

    render(<Harness />);
    const railTab = screen.getByRole("tab", { name: "紧凑窄轨" });
    await user.click(railTab);
    expect(railTab.getAttribute("aria-selected")).toBe("true");

    await user.click(screen.getByRole("tab", { name: "高级" }));
    expect(screen.getByText("高级内容")).toBeTruthy();
  });

  it("Switch 与 Checkbox 响应点击切换选中状态", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Switch aria-label="跟随工作台" />
        <Checkbox aria-label="同意规范" />
      </div>,
    );
    const sw = screen.getByRole("switch", { name: "跟随工作台" });
    const cb = screen.getByRole("checkbox", { name: "同意规范" });
    expect(sw.getAttribute("data-state")).toBe("unchecked");
    expect(cb.getAttribute("data-state")).toBe("unchecked");
    await user.click(sw);
    await user.click(cb);
    expect(sw.getAttribute("data-state")).toBe("checked");
    expect(cb.getAttribute("data-state")).toBe("checked");
  });

  it("Dialog 固定尺寸规格生效，ConfirmDialog 危险确认默认聚焦取消按钮", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <>
        <Dialog open>
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>规格弹窗</DialogTitle>
            </DialogHeader>
            <DialogBody>主体内容</DialogBody>
          </DialogContent>
        </Dialog>
        <ConfirmDialog
          open={false}
          onOpenChange={() => {}}
          title="删除主题"
          description="删除后无法恢复"
          destructive
          onConfirm={onConfirm}
        />
      </>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-size")).toBe("lg");

    cleanup();
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="删除主题"
        description="删除后无法恢复"
        confirmLabel="确认删除"
        cancelLabel="保留"
        destructive
        onConfirm={onConfirm}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "保留" }),
    );
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Table、Progress、Badge 与 EmptyState 输出正确语义", () => {
    render(
      <div>
        <Badge variant="success">通过</Badge>
        <Progress value={72} label="对比度覆盖" />
        <Table regionLabel="对比度表">
          <TableCaption>核心对比度检查</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>配对</TableHead>
              <TableHead>比值</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>正文 / 背景</TableCell>
              <TableCell numeric>15.2:1</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <EmptyState
          title="尚无自定义主题"
          description="从预设派生第一套主题"
          action={<Button>新建主题</Button>}
        />
      </div>,
    );
    expect(screen.getByRole("region", { name: "对比度表" })).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "对比度覆盖" }),
    ).toBeTruthy();
    expect(screen.getByText("15.2:1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建主题" })).toBeTruthy();
  });

  it("支持分段 Progress、Checkbox 半选、Badge asChild、ScrollArea、KbdGroup 与无遮罩 Dialog", () => {
    const { container } = render(
      <div>
        <Badge asChild variant="ghost">
          <a href="#preview">文档链接</a>
        </Badge>
        <Progress
          value={80}
          segments={[
            { id: "sys", percent: 0.3 },
            { id: "user", percent: 0.7 },
          ]}
        />
        <Checkbox aria-label="部分选中" checked="indeterminate" />
        <KbdGroup>
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
        <ScrollArea className="h-20">
          <div>可滚动内容</div>
        </ScrollArea>
        <Select defaultValue="a">
          <SelectTrigger variant="outline" size="sm" aria-label="选择分组项">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>分组</SelectLabel>
              <SelectItem value="a">选项一</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Popover open>
          <PopoverTrigger asChild>
            <Button>触发气泡</Button>
          </PopoverTrigger>
          <PopoverContent>
            <PopoverHeader>
              <PopoverTitle>气泡标题</PopoverTitle>
              <PopoverDescription>气泡说明</PopoverDescription>
            </PopoverHeader>
          </PopoverContent>
        </Popover>
        <ContextMenu>
          <ContextMenuTrigger>右键区域</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>复制</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>,
    );

    const link = screen.getByRole("link", { name: "文档链接" });
    expect(link.getAttribute("data-slot")).toBe("badge");

    const progress = screen.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuenow")).toBe("80");
    expect(
      progress.querySelectorAll('[data-slot="progress-indicator"] > span')
        .length,
    ).toBe(2);

    const checkbox = screen.getByRole("checkbox", { name: "部分选中" });
    expect(checkbox.getAttribute("data-state")).toBe("indeterminate");

    expect(container.querySelector('[data-slot="kbd-group"]')).toBeTruthy();
    expect(
      container.querySelector('[data-slot="scroll-area-viewport"]'),
    ).toBeTruthy();
    expect(screen.getByText("气泡标题")).toBeTruthy();
    expect(screen.getByText("右键区域")).toBeTruthy();

    cleanup();
    render(
      <Dialog open>
        <DialogContent size="auto" showOverlay={false}>
          <DialogHeader>
            <DialogTitle>无遮罩浮窗</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-size")).toBe("auto");
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
  });

  it("Select 在无空值选项时保留 placeholder，在含空值选项时正确选中空项", () => {
    render(
      <div>
        <Select value="">
          <SelectTrigger aria-label="未选择下拉">
            <SelectValue placeholder="请选择" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="opt-1">选项一</SelectItem>
          </SelectContent>
        </Select>
        <Select value="">
          <SelectTrigger aria-label="含全部下拉">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">全部</SelectItem>
            <SelectItem value="human">人工</SelectItem>
          </SelectContent>
        </Select>
      </div>,
    );

    expect(screen.getByText("请选择")).toBeTruthy();
    expect(screen.getByText("全部")).toBeTruthy();
  });

  it("仅在激活 liquid-glass 主题时按需加载真实 WebGL2 光学运行时，并将其挂载到按钮、分段器、开关与浮层表面", async () => {
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
    document.documentElement.removeAttribute("data-ui-theme");

    const loaderSpy = vi.fn(() => import("../liquid-glass-entry.js"));
    registerLiquidGlassLoader(loaderSpy);

    const { rerender } = render(
      <div>
        <Button>主操作</Button>
        <Button variant="outline">次要操作</Button>
        <SegmentedControl
          ariaLabel="视图"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "甲" },
            { value: "b", label: "乙" },
          ]}
        />
        <Surface padding="sm" data-testid="content-surface">
          内容层默认磨砂表面
        </Surface>
        <Surface variant="glass" padding="sm" data-testid="optical-surface">
          悬浮光学表面
        </Surface>
        <Switch aria-label="光学开关" checked />
      </div>,
    );

    // 默认非液态玻璃主题下不调用加载器，不标记 data-glass-host，开关不渲染光学画布
    expect(loaderSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-glass-host]").length).toBe(0);
    expect(
      screen.getByRole("switch", { name: "光学开关" }).querySelector("canvas"),
    ).toBeNull();

    // 切换至 liquid-glass 主题包后立即触发按需加载真实运行时并挂载光学宿主与液态开关画布
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    await waitFor(() => {
      expect(loaderSpy).toHaveBeenCalledTimes(1);
      expect(
        document.querySelectorAll("[data-glass-host]").length,
      ).toBeGreaterThanOrEqual(4);
      expect(
        screen.getByTestId("content-surface").hasAttribute("data-glass-host"),
      ).toBe(false);
      expect(
        screen.getByTestId("optical-surface").hasAttribute("data-glass-host"),
      ).toBe(true);
      expect(
        screen
          .getByRole("switch", { name: "光学开关" })
          .querySelector("canvas"),
      ).toBeTruthy();
    });

    // 切回普通主题后立即卸载全部液态玻璃宿主标记与光学开关画布
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    rerender(
      <div>
        <Button>主操作</Button>
        <Button variant="outline">次要操作</Button>
        <SegmentedControl
          ariaLabel="视图"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "甲" },
            { value: "b", label: "乙" },
          ]}
        />
        <Surface padding="sm" data-testid="content-surface">
          内容层默认磨砂表面
        </Surface>
        <Surface variant="glass" padding="sm" data-testid="optical-surface">
          悬浮光学表面
        </Surface>
        <Switch aria-label="光学开关" checked />
      </div>,
    );
    await waitFor(() => {
      expect(document.querySelectorAll("[data-glass-host]").length).toBe(0);
      expect(
        screen
          .getByRole("switch", { name: "光学开关" })
          .querySelector("canvas"),
      ).toBeNull();
    });
    document.documentElement.removeAttribute("data-kf-pack");
  });

  it("自定义材质优先于液态玻璃基础主题，移除覆盖后恢复控件", async () => {
    const root = document.documentElement;
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    root.dataset.kfPack = "liquid-glass";
    try {
      render(<Switch aria-label="材质切换" checked />);
      const canvas = () =>
        screen
          .getByRole("switch", { name: "材质切换" })
          .querySelector("canvas");
      await waitFor(() => expect(canvas()).toBeTruthy());
      for (const surface of ["solid", "gradient", "frosted"]) {
        root.dataset.kfSurface = surface;
        expect(isLiquidGlassDocumentActive()).toBe(false);
        await waitFor(() => expect(canvas()).toBeNull());
        delete root.dataset.kfSurface;
        await waitFor(() => expect(canvas()).toBeTruthy());
      }
      root.dataset.kfPack = "warm-paper";
      root.dataset.kfSurface = "liquid";
      expect(isLiquidGlassDocumentActive()).toBe(true);
    } finally {
      delete root.dataset.kfSurface;
      delete root.dataset.kfPack;
    }
  });

  it("窗口材质只在有效材质变化时通知，调整字号和取消监听均不重复触发", async () => {
    const root = document.documentElement;
    const materials: string[] = [];
    root.dataset.kfPack = "liquid-glass";
    const stop = observeDocumentMaterial((value) => materials.push(value));
    try {
      const settings = {
        ...DEFAULT_APPEARANCE_SETTINGS,
        lightThemeId: "liquid-glass",
      };
      for (const baseFontSizePx of [14, 15, 14]) {
        applyAppearanceToDocument(
          {
            ...settings,
            typography: { ...settings.typography, baseFontSizePx },
          },
          "light",
        );
        await Promise.resolve();
      }
      expect(materials).toEqual(["liquid"]);
      for (const surface of ["solid", "gradient", "frosted", "liquid"]) {
        root.dataset.kfSurface = surface;
        await Promise.resolve();
      }
      stop();
      root.dataset.kfSurface = "solid";
      await Promise.resolve();
      expect(materials).toEqual(["liquid", "solid", "frosted", "liquid"]);
    } finally {
      stop();
      applyAppearanceToDocument(DEFAULT_APPEARANCE_SETTINGS, "light");
      delete root.dataset.kfPack;
    }
  });

  it("液态玻璃模式下保护 TabsTrigger asChild、Dialog 直接子布局、Dropdown 滚动与 Switch 受控及属性透传", async () => {
    const user = userEvent.setup();
    const clickSpy = vi.fn();
    const checkedChangeSpy = vi.fn();

    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");

    const { container } = render(
      <div>
        <Tabs defaultValue="t1">
          <TabsList>
            <TabsTrigger value="t1" asChild>
              <button type="button" data-testid="as-child-tab">
                子元素标签
              </button>
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <Tabs defaultValue="term">
          <TabsList disableGlass data-testid="disabled-glass-tabs">
            <TabsTrigger value="term">终端</TabsTrigger>
          </TabsList>
        </Tabs>

        <Tabs defaultValue="plain">
          <TabsList
            data-testid="plain-tabs"
            className="rounded-none bg-transparent"
          >
            <TabsTrigger value="plain">无底色标签</TabsTrigger>
          </TabsList>
        </Tabs>

        <Surface data-testid="clipped-surface" className="overflow-hidden">
          裁剪表面
        </Surface>

        <Switch
          checked={false}
          onCheckedChange={checkedChangeSpy}
          onClick={clickSpy}
          data-testid="forwarded-switch"
          aria-label="受控转发开关"
          aria-hidden="true"
          tabIndex={-1}
        />
      </div>,
    );

    await waitFor(() => {
      const sw = screen.getByTestId("forwarded-switch");
      expect(sw.querySelector("canvas")).toBeTruthy();
    });

    // 1. TabsTrigger asChild 不触发 React.Children.only 异常，且 disableGlass / 透明轨道跳过 GlassLens
    expect(screen.getByTestId("as-child-tab").getAttribute("data-slot")).toBe(
      "tabs-trigger",
    );
    expect(
      screen.getByTestId("disabled-glass-tabs").hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(
      screen.getByTestId("plain-tabs").hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(
      screen.getByTestId("clipped-surface").hasAttribute("data-glass-host"),
    ).toBe(false);

    // 2. Switch 完整透传 onClick / tabIndex / aria-hidden / data-testid，且受控父组件拒绝变更时不脱节
    const forwardedSw = screen.getByTestId("forwarded-switch");
    expect(forwardedSw.getAttribute("aria-hidden")).toBe("true");
    expect(forwardedSw.getAttribute("tabindex")).toBe("-1");
    await user.click(forwardedSw);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(checkedChangeSpy).toHaveBeenCalledWith(true);
    const liveForwardedSw = screen.getByTestId("forwarded-switch");
    expect(liveForwardedSw.getAttribute("data-state")).toBe("unchecked");
    expect(liveForwardedSw.getAttribute("aria-checked")).toBe("false");

    // 3. DialogContent 保持直接子元素层级，DialogOverlay 带 data-glass-skip，透明/裁剪弹窗不挂 GlassLayer
    cleanup();
    render(
      <>
        <Dialog open>
          <DialogContent>
            <div data-testid="dialog-direct-child">直接子项</div>
          </DialogContent>
        </Dialog>
        <Dialog open>
          <DialogContent
            data-testid="transparent-dialog"
            className="overflow-hidden bg-transparent"
          >
            <div>透明灯箱</div>
          </DialogContent>
        </Dialog>
        <DropdownMenu open>
          <DropdownMenuTrigger asChild>
            <button type="button">触发菜单</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>菜单项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );

    const directChild = screen.getByTestId("dialog-direct-child");
    expect(directChild.parentElement?.getAttribute("data-slot")).toBe(
      "dialog-content",
    );
    const overlays = document.querySelectorAll('[data-slot="dialog-overlay"]');
    expect(overlays.length).toBeGreaterThanOrEqual(1);
    for (const overlay of overlays) {
      expect(overlay.hasAttribute("data-glass-skip")).toBe(true);
    }
    expect(
      screen.getByTestId("transparent-dialog").hasAttribute("data-glass-host"),
    ).toBe(false);

    // 4. DropdownMenuContent 在液态玻璃下提供内部滚动区且不使用 !shadow- 阻断 WebGL 阴影清理
    const menuContent = document.querySelector(
      '[data-slot="dropdown-menu-content"]',
    );
    expect(menuContent?.hasAttribute("data-glass-host")).toBe(true);
    expect(menuContent?.className).not.toContain("!shadow-");
    const menuScroll = menuContent?.querySelector(
      '[data-slot="dropdown-menu-scroll"]',
    );
    expect(menuScroll?.className).toContain("overflow-y-auto");

    // 5. data-kf-pack 优先于遗留 data-ui-theme="liquid-glass"，切换主题时自动清理旧属性
    document.documentElement.setAttribute("data-ui-theme", "liquid-glass");
    document.documentElement.setAttribute("data-kf-pack", "warm-paper");
    expect(isLiquidGlassDocumentActive()).toBe(false);

    applyAppearanceToDocument(
      { ...DEFAULT_APPEARANCE_SETTINGS, lightThemeId: "warm-paper" },
      "light",
    );
    expect(document.documentElement.getAttribute("data-ui-theme")).toBeNull();
    expect(isLiquidGlassDocumentActive()).toBe(false);

    expect(container).toBeTruthy();
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
    document.documentElement.removeAttribute("data-ui-theme");
  });

  it("液态玻璃模式全原语覆盖：Input / Checkbox / SelectTrigger / Sheet / Badge / Tooltip 均正确挂载或按边界跳过", async () => {
    const user = userEvent.setup();
    const checkboxChangeSpy = vi.fn();
    const checkboxClickSpy = vi.fn();
    const inputRef = { current: null as HTMLInputElement | null };
    const checkboxRef = { current: null as HTMLButtonElement | null };

    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");

    function TriStateHarness() {
      const [state, setState] = useState<boolean | "indeterminate">(
        "indeterminate",
      );
      return (
        <Checkbox
          checked={state}
          onCheckedChange={(next) => setState(next)}
          aria-label="三态稳定勾选"
          data-testid="tristate-stable-checkbox"
        />
      );
    }

    const { container } = render(
      <TooltipProvider>
        <div>
          <Input
            ref={(node) => {
              inputRef.current = node;
            }}
            aria-label="玻璃输入框"
            placeholder="请输入关键词"
          />
          <Input
            aria-label="禁用报错输入框"
            disabled
            aria-invalid="true"
            data-testid="disabled-invalid-input"
          />
          <Input type="hidden" name="hidden-token" value="x" readOnly />
          <Input
            aria-label="无边框透传输入"
            className="border-0 bg-transparent"
          />

          <Checkbox
            ref={(node) => {
              checkboxRef.current = node;
            }}
            checked={false}
            onCheckedChange={checkboxChangeSpy}
            onClick={checkboxClickSpy}
            data-testid="glass-checkbox"
            aria-label="光学勾选框"
            className="size-3.5 border-foreground"
            tabIndex={0}
          />
          <TriStateHarness />

          <Select defaultValue="a">
            <SelectTrigger
              aria-label="玻璃下拉框"
              data-testid="glass-select-trigger"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="a">选项甲</SelectItem>
            </SelectContent>
          </Select>

          <Select defaultValue="a">
            <SelectTrigger
              variant="ghost"
              aria-label="幽灵下拉框"
              data-testid="ghost-select-trigger"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="a">选项甲</SelectItem>
            </SelectContent>
          </Select>

          <Select defaultValue="a">
            <SelectTrigger
              aria-label="透明内嵌下拉框"
              data-testid="transparent-select-trigger"
              className="border-none bg-transparent"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="a">选项甲</SelectItem>
            </SelectContent>
          </Select>

          <Badge data-testid="glass-badge" variant="info">
            光学胶囊
          </Badge>

          <Tooltip open>
            <TooltipTrigger asChild>
              <button type="button">触发提示</button>
            </TooltipTrigger>
            <TooltipContent data-testid="glass-tooltip">
              液态气泡提示
            </TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("glass-checkbox").querySelector("canvas"),
      ).toBeTruthy();
    });

    // 1. Input 正常挂载玻璃壳、透传 ref、同步 disabled/invalid 状态并屏蔽原生搜索/数字控件
    const glassInput = screen.getByRole("textbox", { name: "玻璃输入框" });
    expect(inputRef.current).toBe(glassInput);
    const inputShell = glassInput.closest('[data-slot="input-glass-shell"]');
    expect(inputShell?.hasAttribute("data-glass-host")).toBe(true);
    expect(glassInput.className).toContain("[appearance:textfield]");
    await user.type(glassInput, "hello");
    expect((glassInput as HTMLInputElement).value).toBe("hello");

    const disabledInputShell = screen
      .getByTestId("disabled-invalid-input")
      .closest('[data-slot="input-glass-shell"]');
    expect(disabledInputShell?.hasAttribute("data-disabled")).toBe(true);
    expect(disabledInputShell?.getAttribute("aria-disabled")).toBe("true");
    expect(disabledInputShell?.hasAttribute("data-invalid")).toBe(true);

    const plainInput = screen.getByRole("textbox", { name: "无边框透传输入" });
    expect(plainInput.closest('[data-slot="input-glass-shell"]')).toBeNull();
    const hiddenInput = container.querySelector('input[type="hidden"]');
    expect(hiddenInput?.closest('[data-slot="input-glass-shell"]')).toBeNull();

    // 2. Checkbox 挂载上游原版 GlassCheckbox 画布、透传 ref、使用文档化 sm 尺寸不泄漏边框、三态切全选不重建丢焦点
    const glassCheckbox = screen.getByTestId("glass-checkbox");
    expect(checkboxRef.current).toBe(glassCheckbox);
    expect((glassCheckbox as HTMLElement).style.width).toBe("18px");
    expect(
      glassCheckbox.closest("span")?.parentElement?.className,
    ).not.toContain("border-foreground");
    expect(glassCheckbox.getAttribute("data-state")).toBe("unchecked");
    await user.click(glassCheckbox);
    expect(checkboxClickSpy).toHaveBeenCalledTimes(1);
    expect(checkboxChangeSpy).toHaveBeenCalledWith(true);
    const liveGlassCheckbox = screen.getByTestId("glass-checkbox");
    expect(liveGlassCheckbox.getAttribute("data-state")).toBe("unchecked");

    const triStateBefore = screen.getByTestId("tristate-stable-checkbox");
    expect(triStateBefore.querySelector("canvas")).toBeNull();
    expect(triStateBefore.getAttribute("data-state")).toBe("indeterminate");
    await user.click(triStateBefore);
    const triStateAfter = screen.getByTestId("tristate-stable-checkbox");
    expect(triStateAfter).toBe(triStateBefore);
    expect(triStateAfter.getAttribute("data-state")).toBe("checked");

    // 3. SelectTrigger 默认/描边态挂载 data-glass-host，ghost 与透明内嵌变体跳过
    expect(
      screen
        .getByTestId("glass-select-trigger")
        .hasAttribute("data-glass-host"),
    ).toBe(true);
    expect(
      screen
        .getByTestId("ghost-select-trigger")
        .hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(
      screen
        .getByTestId("transparent-select-trigger")
        .hasAttribute("data-glass-host"),
    ).toBe(false);

    // 4. Badge 与 TooltipContent 应用磨砂样式且 Tooltip 不强制 rounded-full 裁切多行内容
    expect(screen.getByTestId("glass-badge").className).toContain(
      "backdrop-blur",
    );
    expect(screen.getByTestId("glass-tooltip").className).toContain(
      "backdrop-blur",
    );
    expect(screen.getByTestId("glass-tooltip").className).not.toContain(
      "rounded-full",
    );

    // 5. SheetContent 外层 p-0 / overflow-visible 且内滚层含 p-5；DropdownMenuSubContent 通过 Portal 脱离父滚层且拒绝 overflow-y-auto 覆盖
    cleanup();
    render(
      <>
        <Sheet open>
          <SheetContent data-testid="glass-sheet">
            <div>抽屉内容</div>
          </SheetContent>
        </Sheet>
        <DropdownMenu open>
          <DropdownMenuTrigger asChild>
            <button type="button">主菜单</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="overflow-y-auto">
            <DropdownMenuSub open>
              <DropdownMenuSubTrigger>子菜单</DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                data-testid="glass-sub-menu"
                className="max-h-72 overflow-y-auto"
              >
                <DropdownMenuItem>子菜单项</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );
    const sheet = screen.getByTestId("glass-sheet");
    expect(sheet.hasAttribute("data-glass-host")).toBe(true);
    expect(sheet.className).toContain("p-0");
    expect(sheet.className).toContain("overflow-visible");
    expect(sheet.className).not.toContain("!shadow-");
    const sheetScroll = sheet.querySelector('[data-slot="sheet-scroll"]');
    expect(sheetScroll?.className).toContain("overflow-y-auto");
    expect(sheetScroll?.className).toContain("p-5");
    expect(
      document
        .querySelector('[data-slot="dialog-overlay"]')
        ?.hasAttribute("data-glass-skip"),
    ).toBe(true);

    const parentMenu = document.querySelector(
      '[data-slot="dropdown-menu-content"]',
    );
    const parentMenuScroll = parentMenu?.querySelector(
      '[data-slot="dropdown-menu-scroll"]',
    );
    const subMenu = screen.getByTestId("glass-sub-menu");
    expect(parentMenu?.className).toContain("overflow-visible");
    expect(subMenu.className).toContain("overflow-visible");
    // 子菜单通过 Portal 挂载，不嵌套在父菜单的 overflow-y-auto 容器内
    expect(parentMenuScroll?.contains(subMenu)).toBe(false);

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("遵循 macOS 大屏液态玻璃层级与形态规范：GlassGroup 共享单画布、微型按钮与内容卡片零 WebGL2、桌面常规控件保留圆角矩形", async () => {
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");

    render(
      <div>
        <GlassGroup data-testid="toolbar-glass-group">
          <Button variant="outline" size="sm" data-testid="grouped-btn-a">
            重置
          </Button>
          <GlassGroupDivider />
          <Button variant="default" size="sm" data-testid="grouped-btn-b">
            应用
          </Button>
        </GlassGroup>

        <Button size="xs" data-testid="micro-btn">
          行内微按钮
        </Button>
        <Button size="default" data-testid="desktop-md-btn">
          标准桌面按钮
        </Button>
        <Button size="lg" data-testid="desktop-lg-btn">
          主胶囊按钮
        </Button>
        <ActionIcon
          label="图标操作"
          variant="outline"
          size="md"
          data-testid="desktop-icon-btn"
          icon={<SettingsIcon />}
        />

        <Input aria-label="常规表单输入" data-testid="regular-desktop-input" />
        <Input
          type="search"
          aria-label="Spotlight 搜索框"
          data-testid="search-capsule-input"
        />

        <Select defaultValue="a">
          <SelectTrigger
            aria-label="桌面下拉触发器"
            data-testid="desktop-select-trigger"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">选项</SelectItem>
          </SelectContent>
        </Select>
      </div>,
    );

    await waitFor(() => {
      expect(
        screen
          .getByTestId("toolbar-glass-group")
          .hasAttribute("data-glass-host"),
      ).toBe(true);
    });

    // 1. GlassGroup 仅在容器挂 1 枚共享玻璃宿主，子按钮不重复创建独立 WebGL2 画布
    expect(
      screen.getByTestId("grouped-btn-a").hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(
      screen.getByTestId("grouped-btn-b").hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(screen.getByTestId("grouped-btn-a").className).toContain(
      "hover:border-transparent",
    );

    // 1b. GlassGroup 支持垂直分隔线、destructive/warning 可读对比度，且非液态玻璃主题下隐藏分隔线保持 gap-2
    cleanup();
    const { container: groupContainer } = render(
      <GlassGroup orientation="vertical" data-testid="vertical-glass-group">
        <Button variant="destructive" size="sm" data-testid="grouped-danger">
          删除
        </Button>
        <GlassGroupDivider />
        <Button variant="warning" size="sm" data-testid="grouped-warn">
          警告
        </Button>
      </GlassGroup>,
    );
    expect(
      groupContainer.querySelector('[data-slot="glass-group-divider"]')
        ?.className,
    ).toContain("h-px w-4");
    expect(screen.getByTestId("grouped-danger").className).toContain(
      "hover:bg-[var(--kf-destructive)]",
    );
    expect(screen.getByTestId("grouped-warn").className).toContain(
      "text-[var(--kf-warning)]",
    );

    cleanup();
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    const { container: nonGlassGroupContainer } = render(
      <GlassGroup data-testid="non-glass-group">
        <Button variant="outline" size="sm">
          重置
        </Button>
        <GlassGroupDivider />
        <Button variant="outline" size="sm">
          返回
        </Button>
      </GlassGroup>,
    );
    expect(screen.getByTestId("non-glass-group").className).toContain("gap-2");
    expect(
      nonGlassGroupContainer.querySelector('[data-slot="glass-group-divider"]'),
    ).toBeNull();

    // 重新切回液态玻璃验证其余控件
    cleanup();
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    render(
      <div>
        <Button size="xs" data-testid="micro-btn">
          行内微按钮
        </Button>
        <Button size="default" data-testid="desktop-md-btn">
          标准桌面按钮
        </Button>
        <Button size="lg" data-testid="desktop-lg-btn">
          主胶囊按钮
        </Button>
        <ActionIcon
          label="图标操作"
          variant="outline"
          size="md"
          data-testid="desktop-icon-btn"
          icon={<SettingsIcon />}
        />
        <Input aria-label="常规表单输入" data-testid="regular-desktop-input" />
        <Input
          type="search"
          aria-label="Spotlight 搜索框"
          data-testid="search-capsule-input"
        />
        <Select defaultValue="a">
          <SelectTrigger
            aria-label="桌面下拉触发器"
            data-testid="desktop-select-trigger"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">选项</SelectItem>
          </SelectContent>
        </Select>
      </div>,
    );

    // 2. 密集列表微型 xs 按钮跳过 WebGL2 宿主，常规与大按钮保留 WebGL2 宿主
    expect(
      screen.getByTestId("micro-btn").hasAttribute("data-glass-host"),
    ).toBe(false);
    expect(
      screen.getByTestId("desktop-md-btn").hasAttribute("data-glass-host"),
    ).toBe(true);
    expect(
      screen.getByTestId("desktop-lg-btn").hasAttribute("data-glass-host"),
    ).toBe(true);

    // 3. macOS 大屏形状纪律：大按钮、图标按钮、搜索框为胶囊形；常规桌面按钮、输入与下拉保持连续圆角矩形
    expect(screen.getByTestId("desktop-lg-btn").className).toContain(
      "rounded-full",
    );
    expect(screen.getByTestId("desktop-icon-btn").className).toContain(
      "rounded-full",
    );
    expect(screen.getByTestId("desktop-md-btn").className).not.toContain(
      "rounded-full",
    );

    const regularShell = screen
      .getByTestId("regular-desktop-input")
      .closest('[data-slot="input-glass-shell"]');
    const searchShell = screen
      .getByTestId("search-capsule-input")
      .closest('[data-slot="input-glass-shell"]');
    expect(regularShell?.className).not.toContain("rounded-full");
    expect(searchShell?.className).toContain("rounded-full");
    expect(
      screen.getByTestId("desktop-select-trigger").className,
    ).not.toContain("rounded-full");

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("液态玻璃受控 Switch/Checkbox 正常切换保持同一实例与键盘焦点，并完整透传 data-*、表单校验与焦点事件", async () => {
    const user = userEvent.setup();
    const focusSpy = vi.fn();
    const blurSpy = vi.fn();
    const keyDownSpy = vi.fn();
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");

    function ControlledHarness() {
      const [swOn, setSwOn] = useState(false);
      const [cbOn, setCbOn] = useState(false);
      return (
        <div>
          <label htmlFor="plugin-toggle-sw">启用插件</label>
          <Switch
            id="plugin-toggle-sw"
            checked={swOn}
            onCheckedChange={setSwOn}
            name="pluginEnabled"
            value="yes"
            required
            aria-invalid="true"
            data-testid="stateful-glass-switch"
            data-plugin-id="demo-plugin"
            onFocus={focusSpy}
            onBlur={blurSpy}
            onKeyDown={keyDownSpy}
          />
          <Checkbox
            checked={cbOn}
            onCheckedChange={setCbOn}
            name="acceptTerms"
            value="accepted"
            required
            aria-label="受控勾选条款"
            aria-invalid="true"
            data-testid="stateful-glass-checkbox"
            data-item-key="terms-v1"
          />
        </div>
      );
    }

    render(<ControlledHarness />);

    await waitFor(() => {
      expect(
        screen.getByTestId("stateful-glass-switch").querySelector("canvas"),
      ).toBeTruthy();
      expect(
        screen.getByTestId("stateful-glass-checkbox").querySelector("canvas"),
      ).toBeTruthy();
    });

    const swBefore = screen.getByTestId("stateful-glass-switch");
    const cbBefore = screen.getByTestId("stateful-glass-checkbox");

    // 1. 透传自定义 data-*、aria-invalid、aria-required 与隐藏 input 的 required/value
    expect(swBefore.getAttribute("data-plugin-id")).toBe("demo-plugin");
    expect(swBefore.getAttribute("aria-invalid")).toBe("true");
    expect(swBefore.getAttribute("aria-required")).toBe("true");
    const swHiddenInput = document.querySelector<HTMLInputElement>(
      'input[name="pluginEnabled"]',
    );
    expect(swHiddenInput?.required).toBe(true);
    expect(swHiddenInput?.value).toBe("yes");

    expect(cbBefore.getAttribute("data-item-key")).toBe("terms-v1");
    expect(cbBefore.getAttribute("aria-invalid")).toBe("true");
    expect(cbBefore.getAttribute("aria-required")).toBe("true");
    const cbHiddenInput = document.querySelector<HTMLInputElement>(
      'input[name="acceptTerms"]',
    );
    expect(cbHiddenInput?.required).toBe(true);
    expect(cbHiddenInput?.value).toBe("accepted");

    // 2. 正常受控 Checkbox 点击与键盘 Space 保持同一 DOM 节点不卸载且保持焦点
    await user.click(cbBefore);
    expect(screen.getByTestId("stateful-glass-checkbox")).toBe(cbBefore);
    expect(cbBefore.getAttribute("data-state")).toBe("checked");
    expect(cbBefore.getAttribute("aria-checked")).toBe("true");
    cbBefore.focus();
    await user.keyboard(" ");
    expect(screen.getByTestId("stateful-glass-checkbox")).toBe(cbBefore);
    expect(document.activeElement).toBe(cbBefore);
    expect(cbBefore.getAttribute("data-state")).toBe("unchecked");

    // 3. 正常受控 Switch 通过键盘 Space 与 <label htmlFor> 触发不卸载，且触发 focus/keydown/blur
    swBefore.focus();
    expect(focusSpy).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(keyDownSpy).toHaveBeenCalled();
    expect(screen.getByTestId("stateful-glass-switch")).toBe(swBefore);
    expect(document.activeElement).toBe(swBefore);
    expect(swBefore.getAttribute("data-state")).toBe("checked");

    await user.click(screen.getByText("启用插件"));
    expect(screen.getByTestId("stateful-glass-switch")).toBe(swBefore);
    expect(swBefore.getAttribute("data-state")).toBe("unchecked");

    swBefore.focus();
    blurSpy.mockClear();
    swBefore.blur();
    expect(blurSpy).toHaveBeenCalledTimes(1);

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("SegmentedControl 强制单行 flex-nowrap，避免窄工具栏下换行撑破光学透镜胶囊", () => {
    render(
      <SegmentedControl
        ariaLabel="画布视图切换"
        size="sm"
        value="canvas"
        onValueChange={() => {}}
        options={[
          { value: "canvas", label: "画布" },
          { value: "list", label: "列表" },
          { value: "timeline", label: "剪辑" },
        ]}
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "画布视图切换" });
    expect(tablist.className).toContain("flex-nowrap");
    expect(tablist.className).toContain("shrink-0");
    expect(tablist.className).not.toContain("flex-wrap");

    cleanup();
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");
    render(
      <SegmentedControl
        ariaLabel="液态画布视图切换"
        size="sm"
        value="canvas"
        onValueChange={() => {}}
        options={[
          { value: "canvas", label: "画布" },
          { value: "list", label: "列表" },
          { value: "timeline", label: "剪辑" },
        ]}
      />,
    );
    const glassTablist = screen.getByRole("tablist", {
      name: "液态画布视图切换",
    });
    expect(glassTablist.hasAttribute("data-glass-host")).toBe(true);
    expect(glassTablist.className).toContain("flex-nowrap");
    expect(glassTablist.className).not.toContain("flex-wrap");

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("DropdownMenu(glassBehavior='grow') 仅在液态玻璃下委托上游原版 GlassMenu，非玻璃主题保持多主题 Radix 且 onClick/onSelect 不重复触发", async () => {
    const user = userEvent.setup();
    const clickSpy = vi.fn();
    const selectSpy = vi.fn();
    const deleteSpy = vi.fn();
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));

    function MenuHarness() {
      const [confirmDelete, setConfirmDelete] = useState(false);
      const [pinned, setPinned] = useState(false);
      const [view, setView] = useState("grid");
      return (
        <DropdownMenu glassBehavior="grow">
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" data-testid="grow-menu-trigger">
              更多操作
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel>顶层标题</DropdownMenuLabel>
            <DropdownMenuGroup>
              <DropdownMenuLabel>画布</DropdownMenuLabel>
              <DropdownMenuItem onClick={clickSpy}>
                导出
                <DropdownMenuShortcut>⌘E</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={selectSpy}>复制</DropdownMenuItem>
              <DropdownMenuCheckboxItem
                checked={pinned}
                onCheckedChange={(checked) => setPinned(checked === true)}
              >
                置顶
              </DropdownMenuCheckboxItem>
              <DropdownMenuRadioGroup value={view} onValueChange={setView}>
                <DropdownMenuRadioItem value="grid">网格</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="list">列表</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>更多</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>归档</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem
              variant="destructive"
              closeOnClick={false}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                deleteSpy();
              }}
            >
              {confirmDelete ? "确认删除?" : "删除画布"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      );
    }

    // 1. 非液态玻璃主题：保持原生 Radix 多主题菜单，不出现上游 GlassMenu 标记
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    render(<MenuHarness />);
    await user.click(screen.getByTestId("grow-menu-trigger"));
    const radixMenu = await screen.findByRole("menu");
    expect(radixMenu.getAttribute("data-slot")).toBe("dropdown-menu-content");
    expect(radixMenu.hasAttribute("data-glass-popup")).toBe(false);
    expect(radixMenu.className).toContain("rounded-[var(--kf-radius-lg)]");
    await user.click(screen.getByRole("menuitem", { name: /导出/ }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // 2. 切换至液态玻璃主题：触发按钮挂 GlassPopupAnchor，菜单委托原版 GlassMenu
    cleanup();
    clickSpy.mockClear();
    selectSpy.mockClear();
    deleteSpy.mockClear();
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");

    render(<MenuHarness />);
    await waitFor(() => {
      const liveTrigger = screen.getByTestId("grow-menu-trigger");
      expect(liveTrigger.querySelector("canvas")).toBeTruthy();
    });

    const getLiveTrigger = () => screen.getByTestId("grow-menu-trigger");
    await user.click(getLiveTrigger());
    // JSDOM 30 包含 [popover]:not(:popover-open) 默认样式但未实现 showPopover，故按 DOM 语义与 data-open 核验
    const glassMenu = await screen.findByRole("menu", { hidden: true });
    expect(glassMenu.hasAttribute("data-open")).toBe(true);
    expect(glassMenu.hasAttribute("data-glass-popup")).toBe(true);
    expect(glassMenu.className).toContain("rounded-3xl");
    expect(glassMenu.querySelector("[data-glass-list]")).toBeTruthy();

    // closeOnClick=false 两步确认不提前关闭菜单，且 variant="destructive" 标记 data-destructive
    const deleteItem = screen.getByRole("menuitem", {
      name: "删除画布",
      hidden: true,
    });
    expect(deleteItem.hasAttribute("data-destructive")).toBe(true);
    fireEvent.click(deleteItem);
    expect(deleteSpy).not.toHaveBeenCalled();
    const confirmItem = screen.getByRole("menuitem", {
      name: "确认删除?",
      hidden: true,
    });
    fireEvent.click(confirmItem);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    // closeOnClick=false 仍保持菜单开启，直接点击普通项验证 onClick 只触发一次并关闭菜单
    fireEvent.click(
      screen.getByRole("menuitem", { name: /导出/, hidden: true }),
    );
    expect(clickSpy).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.queryByRole("menu", { hidden: true })).toBeNull();
    });
    fireEvent.click(getLiveTrigger());
    await screen.findByRole("menu", { hidden: true });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "复制", hidden: true }),
    );
    expect(selectSpy).toHaveBeenCalledTimes(1);

    // 3. GlassGroup 作为 GlassMenu 锚点时仅在外层分组挂单个画布，不嵌套玻璃
    cleanup();
    render(
      <DropdownMenu glassBehavior="grow">
        <GlassGroup data-testid="menu-anchor-group">
          <Button variant="outline" size="sm">
            左侧动作
          </Button>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" data-testid="group-menu-btn">
              菜单
            </Button>
          </DropdownMenuTrigger>
        </GlassGroup>
        <DropdownMenuContent>
          <DropdownMenuItem>分组项</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const group = screen.getByTestId("menu-anchor-group");
    await waitFor(() => {
      expect(group.querySelectorAll("canvas").length).toBe(1);
    });
    expect(
      screen.getByTestId("group-menu-btn").hasAttribute("data-glass-host"),
    ).toBe(false);

    // 4. 边界保护：ghost Button / 原生 <button> 仍挂 GlassPopupAnchor；嵌套在外层 GlassGroup 内的菜单自动回退 surface 模式
    cleanup();
    render(
      <div>
        <DropdownMenu glassBehavior="grow">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" data-testid="ghost-grow-trigger">
              幽灵触发
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuLabel>顶层无分组标题</DropdownMenuLabel>
            <DropdownMenuItem>幽灵项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu glassBehavior="grow">
          <DropdownMenuTrigger asChild>
            <button type="button" data-testid="raw-grow-trigger">
              原生按钮
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>原生项</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <GlassGroup data-testid="outer-host-group">
          <DropdownMenu glassBehavior="grow" open>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                data-testid="nested-grow-trigger"
              >
                嵌套触发
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>回退表面项</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </GlassGroup>
      </div>,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("ghost-grow-trigger").querySelector("canvas"),
      ).toBeTruthy();
      expect(
        screen.getByTestId("raw-grow-trigger").querySelector("canvas"),
      ).toBeTruthy();
    });
    expect(
      screen.getByTestId("ghost-grow-trigger").hasAttribute("data-glass-host"),
    ).toBe(true);
    expect(
      screen.getByTestId("raw-grow-trigger").hasAttribute("data-glass-host"),
    ).toBe(true);
    // 嵌套在 GlassGroup 内的 DropdownMenu 不启用 GlassPopup，自动落回 Radix SURFACE_CARD 浮层
    const fallbackMenu = document.querySelector(
      '[data-slot="dropdown-menu-content"]',
    );
    expect(fallbackMenu?.hasAttribute("data-glass-popup")).toBe(false);
    expect(fallbackMenu?.hasAttribute("data-glass-host")).toBe(true);

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("液态玻璃下默认 DropdownMenu、Select 与 Popover 使用原版 SURFACE_CARD 玻璃圆角，非玻璃主题保持多主题令牌", async () => {
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));

    function PopupsHarness() {
      return (
        <div>
          <DropdownMenu open>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs">
                行菜单
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>重命名</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Select open defaultValue="a">
            <SelectTrigger aria-label="选择模型">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="a">选项一</SelectItem>
            </SelectContent>
          </Select>
          <Popover open>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm">
                参数
              </Button>
            </PopoverTrigger>
            <PopoverContent>参数内容</PopoverContent>
          </Popover>
        </div>
      );
    }

    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");
    render(<PopupsHarness />);

    await waitFor(() => {
      const menuEl = document.querySelector(
        '[data-slot="dropdown-menu-content"]',
      );
      const selectEl = document.querySelector('[data-slot="select-content"]');
      const popoverEl = document.querySelector('[data-slot="popover-content"]');
      expect(menuEl?.hasAttribute("data-glass-host")).toBe(true);
      expect(menuEl?.className).toContain("rounded-3xl");
      expect(selectEl?.hasAttribute("data-glass-host")).toBe(true);
      expect(selectEl?.className).toContain("rounded-3xl");
      expect(selectEl?.className).toContain("max-w-[calc(100vw-1rem)]");
      const selectViewport = selectEl?.querySelector(
        "[data-radix-select-viewport]",
      );
      expect(selectViewport?.className).toContain("min-w-0");
      expect(selectViewport?.className).not.toContain(
        "min-w-(--radix-select-trigger-width)",
      );
      expect(popoverEl?.hasAttribute("data-glass-host")).toBe(true);
      expect(popoverEl?.className).toContain("rounded-[26px]");
    });

    cleanup();
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    document.documentElement.removeAttribute("data-kf-surface");
    render(<PopupsHarness />);
    const studioMenu = document.querySelector(
      '[data-slot="dropdown-menu-content"]',
    );
    const studioPopover = document.querySelector(
      '[data-slot="popover-content"]',
    );
    expect(studioMenu?.hasAttribute("data-glass-host")).toBe(false);
    expect(studioMenu?.className).toContain("rounded-[var(--kf-radius-lg)]");
    expect(studioPopover?.className).toContain("rounded-[var(--kf-radius-lg)]");

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("全量新增多主题原语（Slider/Accordion/SearchField/SelectField/ActionButton/SlideToConfirm/TabBar/DateReel/Badge flow/AlertDialog/Popover morph/GlassToasterHost/Sweep）在非玻璃与液态玻璃主题下均可交互", async () => {
    const user = userEvent.setup();
    const actionSpy = vi.fn(() => Promise.resolve());
    const slideSpy = vi.fn(() => Promise.resolve());
    const searchActionSpy = vi.fn();
    const sweepChangeSpy = vi.fn();
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    registerLiquidGlassExtendedLoader(() => import("../liquid-glass-lab.js"));

    function FullPrimitivesHarness() {
      const [sliderVal, setSliderVal] = useState(40);
      const [tabVal, setTabVal] = useState<"home" | "files">("home");
      const [dateVal, setDateVal] = useState<string | null>("2026-12-25");
      const [city, setCity] = useState<string | null>("shanghai");
      const [alertOpen, setAlertOpen] = useState(false);
      const [confirmOpen, setConfirmOpen] = useState(false);

      return (
        <div>
          <GlassToasterHost />
          <GlassToasterHost side="bottom" align="end" />
          <Badge flow variant="info">
            New
          </Badge>
          <Slider
            aria-label="音量滑块"
            value={sliderVal}
            onValueChange={setSliderVal}
            min={0}
            max={100}
            step={5}
            data-testid="multi-slider"
          />
          <ActionButton
            onAction={actionSpy}
            pendingLabel="发布中"
            successLabel="已发布"
          >
            立即发布
          </ActionButton>
          <SlideToConfirm
            onConfirm={slideSpy}
            pendingLabel="执行中"
            successLabel="已确认"
            data-testid="multi-slide"
          >
            滑动确认清空
          </SlideToConfirm>
          <TabBar
            aria-label="主分区"
            value={tabVal}
            onValueChange={setTabVal}
            items={[
              { value: "home", label: "主页", icon: <SettingsIcon /> },
              { value: "files", label: "文件", icon: <SettingsIcon /> },
            ]}
          >
            <TabBarPanel value="home">主页内容</TabBarPanel>
            <TabBarPanel value="files">文件内容</TabBarPanel>
          </TabBar>
          <DateReel
            mode="date"
            aria-label="计划日期"
            value={dateVal}
            onValueChange={setDateVal}
          />
          <SelectField
            label="城市"
            value={city}
            onValueChange={setCity}
            search="筛选城市"
            options={[
              { value: "shanghai", label: "上海", group: "华东" },
              { value: "hangzhou", label: "杭州", group: "华东" },
            ]}
          />
          <Accordion type="single" collapsible defaultValue="q1">
            <AccordionItem value="q1">
              <AccordionTrigger>如何切换主题</AccordionTrigger>
              <AccordionContent>在外观设置中直接切换风格包。</AccordionContent>
            </AccordionItem>
          </Accordion>
          <SearchField
            label="聚合搜索"
            placeholder="搜索命令与文件"
            onAction={searchActionSpy}
            layers={[
              {
                value: "commands",
                label: "命令",
                icon: <SettingsIcon />,
                items: [{ value: "new-canvas", label: "新建画布" }],
              },
              {
                value: "files",
                label: "文件",
                icon: <SettingsIcon />,
                search: async (q) =>
                  q.includes("readme")
                    ? [{ value: "README.md", label: "README.md" }]
                    : [],
              },
            ]}
          />
          <Popover glassBehavior="morph">
            <PopoverTrigger>展开气泡</PopoverTrigger>
            <PopoverContent>
              <PopoverTitle>快速选项</PopoverTitle>
              <PopoverDescription>从按钮本体展开。</PopoverDescription>
              <PopoverClose>完成</PopoverClose>
            </PopoverContent>
          </Popover>
          <DropdownMenu glassBehavior="stretch">
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" data-testid="stretch-trigger">
                拉伸菜单
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuGroup>
                <DropdownMenuLabel>分组动作</DropdownMenuLabel>
                <DropdownMenuItem>
                  重命名
                  <DropdownMenuShortcut>⌘R</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem checked>
                  保持同步
                </DropdownMenuCheckboxItem>
              </DropdownMenuGroup>
              <DropdownMenuRadioGroup value="a">
                <DropdownMenuRadioItem value="a">选项 A</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>更多</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem>子操作</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button onClick={() => setAlertOpen(true)}>打开警示窗</Button>
          <AlertDialog open={alertOpen} onOpenChange={setAlertOpen}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>警示确认</AlertDialogTitle>
                <AlertDialogDescription>此操作不可撤销</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction>继续</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button onClick={() => setConfirmOpen(true)}>打开确认窗</Button>
          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title="删除项目？"
            description="删除后将无法找回。"
            destructive
            onConfirm={() => setConfirmOpen(false)}
          />
        </div>
      );
    }

    // 1. 非玻璃主题（KenFut Studio）：所有新增原语可交互，不加载液态玻璃
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    render(<FullPrimitivesHarness />);
    expect(screen.getByText("主页内容")).toBeTruthy();
    expect(screen.getByText("在外观设置中直接切换风格包。")).toBeTruthy();
    expect(dispatchGlassToast({ title: "非玻璃通知" })).toBeNull();

    // 常规主题下 SearchField 同步 + 异步图层筛选并触发 onAction
    const studioSearch = screen.getByRole("combobox", { name: "聚合搜索" });
    fireEvent.change(studioSearch, { target: { value: "画布" } });
    fireEvent.click(await screen.findByRole("option", { name: /新建画布/ }));
    expect(searchActionSpy).toHaveBeenCalledTimes(1);

    // 常规主题下 Slider（不强制 flex-1）与 SlideToConfirm 键盘逐步推进正常响应
    const studioSliderWrapper = screen
      .getByTestId("multi-slider")
      .closest('[data-slot="slider"]');
    expect(studioSliderWrapper?.className).toContain("w-full");
    expect(studioSliderWrapper?.className).not.toContain("flex-1");
    fireEvent.change(screen.getByTestId("multi-slider"), {
      target: { value: "65" },
    });
    expect((screen.getByTestId("multi-slider") as HTMLInputElement).value).toBe(
      "65",
    );
    const slideRange = screen.getByRole("slider", { name: "滑动确认清空" });
    fireEvent.change(slideRange, { target: { value: "50" } });
    fireEvent.keyUp(slideRange, { key: "ArrowRight" });
    expect((slideRange as HTMLInputElement).value).toBe("50");
    fireEvent.change(slideRange, { target: { value: "95" } });
    await waitFor(() => expect(slideSpy).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "立即发布" }));
    await waitFor(() => expect(actionSpy).toHaveBeenCalledTimes(1));

    await triggerPageSweep({ change: sweepChangeSpy });
    expect(sweepChangeSpy).toHaveBeenCalledTimes(1);

    // 2. 切换至液态玻璃主题：全部委托上游原版组件
    cleanup();
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");

    render(<FullPrimitivesHarness />);
    await waitFor(() => {
      // 核心入口：RangeSlider、GlassBadge、GlassDropdownMenu 锚点与 GlassToasterHost 均已挂载
      expect(
        screen.getByTestId("stretch-trigger").querySelector("canvas"),
      ).toBeTruthy();
      expect(screen.getByTestId("multi-slider")).toBeTruthy();
      // 扩展入口：GlassSearch、GlassAccordion、GlassActionButton、GlassTabBar、GlassDateReel 均已按需加载并挂载
      expect(
        document.querySelector("[data-glass-accordion-item]"),
      ).toBeTruthy();
      expect(screen.getByRole("combobox", { name: "聚合搜索" })).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "立即发布" })
          .hasAttribute("data-glass-host"),
      ).toBe(true);
    });

    // 打开 AlertDialog 验证原版 GlassCard(SURFACE_CARD) 挂载
    await user.click(screen.getByRole("button", { name: "打开警示窗" }));
    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-slot="alert-dialog-content"][data-glass-host]',
        ),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "取消" }));

    // 打开 ConfirmDialog 验证原版 GlassDialog(alert) 挂载
    await user.click(screen.getByRole("button", { name: "打开确认窗" }));
    await waitFor(() => {
      expect(screen.getByText("删除项目？")).toBeTruthy();
    });

    // 液态玻璃下多个 GlassToasterHost 保持单活（仅挂载 1 个 toast-region），且 duration: 0 按持久通知派发
    expect(
      document.querySelectorAll('[data-slot="toast-region"]'),
    ).toHaveLength(1);
    const toastId = dispatchGlassToast({
      title: "保存成功",
      variant: "success",
      duration: 0,
    });
    expect(toastId).toBeTruthy();

    // 无框透明弹窗（如 ⌘K 液态玻璃命令搜索外壳）标记 data-glass-frameless + data-glass-skip，避免被 CSS 叠白底或拍入 dom-snapshot
    cleanup();
    render(
      <Dialog open>
        <DialogContent
          disableGlass
          showCloseButton={false}
          overlayClassName="bg-transparent"
          className="border-0 bg-transparent p-0 shadow-none"
        >
          <DialogTitle className="sr-only">无框液态搜索</DialogTitle>
          <span>无框液态搜索内容</span>
        </DialogContent>
      </Dialog>,
    );
    const framelessContent = document.querySelector(
      '[data-slot="dialog-content"]',
    );
    expect(framelessContent?.getAttribute("data-glass-frameless")).toBe("true");
    expect(framelessContent?.hasAttribute("data-glass-skip")).toBe(true);
    const framelessOverlay = document.querySelector(
      '[data-slot="dialog-overlay"]',
    );
    expect(framelessOverlay?.className).toContain("bg-transparent");

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("ButtonGroup 嵌套聚类、reveal、连体菜单以及 Radio/Checkbox onSelect 与 Popover(morph) asChild 透传在多主题与液态玻璃下均可工作", async () => {
    const user = userEvent.setup();
    const archiveSpy = vi.fn();
    const menuItemSpy = vi.fn();
    const radioSelectSpy = vi.fn();
    const checkboxSelectSpy = vi.fn();
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));

    function ButtonGroupAndMenusHarness() {
      const [selectedModel, setSelectedModel] = useState("m1");
      const [syncEnabled, setSyncEnabled] = useState(false);

      return (
        <div>
          <ButtonGroup aria-label="画布工具组" size="sm" data-testid="outer-bg">
            <ButtonGroup size="sm" data-testid="left-cluster">
              <ButtonGroupItem reveal="归档" onClick={archiveSpy}>
                <SettingsIcon aria-hidden="true" />
              </ButtonGroupItem>
              <ButtonGroupSeparator />
              <ButtonGroupText>2 项</ButtonGroupText>
            </ButtonGroup>
            <DropdownMenu glassBehavior="stretch">
              <ButtonGroup size="sm" data-testid="menu-cluster">
                <DropdownMenuTrigger asChild>
                  <ButtonGroupItem
                    aria-label="更多菜单"
                    data-testid="bg-menu-trigger"
                    className="px-0"
                  >
                    <SettingsIcon aria-hidden="true" />
                  </ButtonGroupItem>
                </DropdownMenuTrigger>
              </ButtonGroup>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={menuItemSpy}>
                  导出素材
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>

          <DropdownMenu glassBehavior="grow">
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                data-testid="radio-grow-trigger"
              >
                选择模型
              </Button>
            </DropdownMenuTrigger>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="解绑项目"
              data-testid="sibling-in-grow-menu"
            >
              ×
            </Button>
            <DropdownMenuContent>
              <DropdownMenuLabel data-testid="grow-menu-label">
                模型分组
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                aria-label="测试模型组"
                value={selectedModel}
              >
                <DropdownMenuRadioItem
                  value="m1"
                  onSelect={() => {
                    radioSelectSpy("m1");
                    setSelectedModel("m1");
                  }}
                >
                  模型一
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem
                  value="m2"
                  onSelect={() => {
                    radioSelectSpy("m2");
                    setSelectedModel("m2");
                  }}
                >
                  模型二
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuCheckboxItem
                checked={syncEnabled}
                onSelect={() => {
                  checkboxSelectSpy();
                  setSyncEnabled((v) => !v);
                }}
              >
                自动同步
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Popover glassBehavior="morph">
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-md"
                data-testid="morph-icon-trigger"
                aria-label="导出会话"
                title="导出会话"
                className="[app-region:no-drag]"
              >
                <SettingsIcon aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent>
              <PopoverTitle>导出选项</PopoverTitle>
              <Input aria-label="过滤分支" data-testid="inside-morph-input" />
              <PopoverClose>关闭</PopoverClose>
            </PopoverContent>
          </Popover>

          <Popover open>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm">
                透明壳触发
              </Button>
            </PopoverTrigger>
            <PopoverContent
              data-testid="transparent-popover-shell"
              className="border-0 bg-transparent p-0 shadow-none"
            >
              <span>内层自管玻璃卡片</span>
            </PopoverContent>
          </Popover>
        </div>
      );
    }

    // 1. 非玻璃主题：外层 toolbar 无 data-glass-host，菜单与按钮组正常交互
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    render(<ButtonGroupAndMenusHarness />);
    expect(screen.getByTestId("outer-bg").hasAttribute("data-glass-host")).toBe(
      false,
    );
    expect(
      screen.getByTestId("left-cluster").hasAttribute("data-glass-host"),
    ).toBe(false);
    await user.click(screen.getByRole("button", { name: "归档" }));
    expect(archiveSpy).toHaveBeenCalledTimes(1);

    // 2. 液态玻璃主题：外层仅间距容器（无玻璃），内层两胶囊各自 1 枚画布（无玻璃套玻璃），连体菜单与 Radio/Checkbox onSelect 与 Popover(morph) 属性透传均正常
    cleanup();
    archiveSpy.mockClear();
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");

    render(<ButtonGroupAndMenusHarness />);
    await waitFor(() => {
      expect(
        screen.getByTestId("left-cluster").querySelectorAll("canvas").length,
      ).toBe(1);
      expect(
        screen.getByTestId("menu-cluster").querySelectorAll("canvas").length,
      ).toBe(1);
    });
    expect(screen.getByTestId("outer-bg").hasAttribute("data-glass-host")).toBe(
      false,
    );
    expect(
      screen.getByTestId("left-cluster").hasAttribute("data-glass-host"),
    ).toBe(true);
    expect(
      screen.getByTestId("menu-cluster").hasAttribute("data-glass-host"),
    ).toBe(true);

    // 点击嵌套在 DropdownMenu(stretch) 中的 ButtonGroupItem 打开菜单并触发动作
    await user.click(screen.getByTestId("bg-menu-trigger"));
    const stretchMenu = await screen.findByRole("menu", { hidden: true });
    expect(stretchMenu.hasAttribute("data-glass-popup")).toBe(true);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "导出素材", hidden: true }),
    );
    expect(menuItemSpy).toHaveBeenCalledTimes(1);

    // 同级非触发器按钮不得抢占 GlassPopupAnchor
    expect(
      screen.getByTestId("radio-grow-trigger").hasAttribute("data-glass-host"),
    ).toBe(true);
    expect(
      screen
        .getByTestId("sibling-in-grow-menu")
        .hasAttribute("data-glass-host"),
    ).toBe(false);

    // 验证 GlassMenu 下 DropdownMenuRadioItem / DropdownMenuCheckboxItem 的 onSelect、重复点击与 aria-label/label 透传
    fireEvent.click(screen.getByTestId("radio-grow-trigger"));
    await screen.findByRole("menu", { hidden: true });
    expect(screen.getByTestId("grow-menu-label")).toBeTruthy();
    expect(
      screen.getByRole("group", { name: "测试模型组", hidden: true }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "模型二", hidden: true }),
    );
    expect(radioSelectSpy).toHaveBeenCalledWith("m2");

    // 重复点击已选中的 m2 仍补发 onSelect
    fireEvent.click(screen.getByTestId("radio-grow-trigger"));
    await screen.findByRole("menu", { hidden: true });
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "模型二", hidden: true }),
    );
    expect(radioSelectSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("radio-grow-trigger"));
    await screen.findByRole("menu", { hidden: true });
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "自动同步", hidden: true }),
    );
    expect(checkboxSelectSpy).toHaveBeenCalledTimes(1);

    // 验证 Popover(morph) asChild 保留 data-testid、title、aria-label、[app-region:no-drag] 与 ! 尺寸覆写，且内部 Input 不再套玻璃
    const morphTrigger = screen.getByTestId("morph-icon-trigger");
    expect(morphTrigger.getAttribute("title")).toBe("导出会话");
    expect(morphTrigger.getAttribute("aria-label")).toBe("导出会话");
    expect(morphTrigger.className).toContain("[app-region:no-drag]");
    expect(morphTrigger.className).toContain("size-8!");
    expect(morphTrigger.className).toContain("px-0!");
    fireEvent.click(morphTrigger);
    const morphInput = await screen.findByTestId("inside-morph-input");
    expect(morphInput.closest("[data-slot='input-glass-shell']")).toBeNull();

    // 透明定位壳（bg-transparent）跳过 GlassCard，防止与内层玻璃卡片双层叠加
    expect(
      screen
        .getByTestId("transparent-popover-shell")
        .hasAttribute("data-glass-host"),
    ).toBe(false);

    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
  });

  it("液态玻璃运行时加载后自动启用 quick 节奏并导出着色器预热入口，且支持硬件 WebGL2 门禁自动降级", async () => {
    const entry = await import("../liquid-glass-entry.js");
    expect(typeof entry.getGlassEngine).toBe("function");
    expect(typeof entry.setGlassTempo).toBe("function");

    // 1. 运行时加载完成后，全局动效节奏应切到 quick（避免默认慢速空胶囊拖延）
    resetLiquidGlassHardwareProbeForTest();
    registerLiquidGlassLoader(() => import("../liquid-glass-entry.js"));
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    await waitFor(() => {
      expect(entry.glassTempo()).toBe("quick");
      expect(document.documentElement.dataset.glassTempo).toBe("quick");
    });

    // 2. 非液态玻璃主题不得触发硬件 WebGL2 探测或写入 data-kf-webgl-hw
    document.documentElement.setAttribute("data-kf-pack", "kenfut-studio");
    resetLiquidGlassHardwareProbeForTest();
    expect(isLiquidGlassDocumentActive()).toBe(false);
    expect(document.documentElement.dataset.kfWebglHw).toBeUndefined();

    // 3. 当会话缓存标记无硬件 WebGL2（软件渲染器降级）时，isLiquidGlassDocumentActive 自动回退为 false
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    resetLiquidGlassHardwareProbeForTest();
    window.sessionStorage.setItem("kf-webgl2-hw-v1", "off");
    expect(hasHardwareWebGL2()).toBe(false);
    expect(document.documentElement.dataset.kfWebglHw).toBe("off");
    expect(isLiquidGlassDocumentActive()).toBe(false);

    // 4. 当会话缓存标记具备硬件 WebGL2 时正常启用
    resetLiquidGlassHardwareProbeForTest();
    window.sessionStorage.setItem("kf-webgl2-hw-v1", "on");
    expect(hasHardwareWebGL2()).toBe(true);
    expect(document.documentElement.dataset.kfWebglHw).toBe("on");
    expect(isLiquidGlassDocumentActive()).toBe(true);

    // 5. 浏览器存在 WebGL2RenderingContext 但创建硬件上下文失败（failIfMajorPerformanceCaveat 返回 null）时自动降级并缓存 off
    resetLiquidGlassHardwareProbeForTest();
    const hadWebGL2 = "WebGL2RenderingContext" in globalThis;
    const origWebGL2 = (globalThis as Record<string, unknown>)
      .WebGL2RenderingContext;
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(null);
    try {
      (globalThis as Record<string, unknown>).WebGL2RenderingContext =
        function MockWebGL2() {};
      expect(hasHardwareWebGL2()).toBe(false);
      expect(window.sessionStorage.getItem("kf-webgl2-hw-v1")).toBe("off");
      expect(isLiquidGlassDocumentActive()).toBe(false);
    } finally {
      getContextSpy.mockRestore();
      if (hadWebGL2) {
        (globalThis as Record<string, unknown>).WebGL2RenderingContext =
          origWebGL2;
      } else {
        delete (globalThis as Record<string, unknown>).WebGL2RenderingContext;
      }
      resetLiquidGlassHardwareProbeForTest();
      document.documentElement.removeAttribute("data-kf-pack");
    }
  });
});
