import { DEFAULT_APPEARANCE_SETTINGS } from "@kenfutwork/shared";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsIcon } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox as RealLiquidGlassCheckbox } from "../liquid-glass/controls/Checkbox.js";
import { Switch as RealLiquidGlassSwitch } from "../liquid-glass/controls/Switch.js";
import { applyAppearanceToDocument } from "../theme/engine.js";
import { ActionIcon, Button, SegmentedControl } from "./actions.js";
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
import { Checkbox, FormField, Input, Switch } from "./fields.js";
import {
  isLiquidGlassDocumentActive,
  registerLiquidGlassLoader,
} from "./liquid-glass-bridge.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Select,
  SelectContent,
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
  Popover,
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

    const loaderSpy = vi.fn(() => import("../liquid-glass/index.js"));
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
        <Surface padding="sm">表面内容</Surface>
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
        <Surface padding="sm">表面内容</Surface>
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

  it("液态玻璃模式下保护 TabsTrigger asChild、Dialog 直接子布局、Dropdown 滚动与 Switch 受控及属性透传", async () => {
    const user = userEvent.setup();
    const clickSpy = vi.fn();
    const checkedChangeSpy = vi.fn();
    const guardedChangeSpy = vi.fn();

    registerLiquidGlassLoader(() => import("../liquid-glass/index.js"));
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

        <RealLiquidGlassSwitch
          label=""
          checked={false}
          onChange={guardedChangeSpy}
          data-testid="real-controlled-switch"
          aria-label="真实受控液态开关"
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

    // 2. Switch 完整透传 onClick / tabIndex / aria-hidden / data-testid，且真实受控 GlassSwitch 不会脱节
    const forwardedSw = screen.getByTestId("forwarded-switch");
    expect(forwardedSw.getAttribute("aria-hidden")).toBe("true");
    expect(forwardedSw.getAttribute("tabindex")).toBe("-1");
    await user.click(forwardedSw);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(checkedChangeSpy).toHaveBeenCalledWith(true);
    expect(forwardedSw.getAttribute("data-state")).toBe("unchecked");
    expect(forwardedSw.getAttribute("aria-checked")).toBe("false");

    const realSw = screen.getByTestId("real-controlled-switch");
    expect(realSw.getAttribute("data-state")).toBe("unchecked");
    expect(realSw.getAttribute("aria-checked")).toBe("false");
    await user.click(realSw);
    expect(guardedChangeSpy).toHaveBeenCalledWith(true);
    // 父组件未更新 checked 时，真实受控开关保持 unchecked 不脱节
    expect(realSw.getAttribute("data-state")).toBe("unchecked");
    expect(realSw.getAttribute("aria-checked")).toBe("false");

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
    const guardedCheckboxSpy = vi.fn();
    const inputRef = { current: null as HTMLInputElement | null };
    const checkboxRef = { current: null as HTMLButtonElement | null };

    registerLiquidGlassLoader(() => import("../liquid-glass/index.js"));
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
          <RealLiquidGlassCheckbox
            label=""
            checked={false}
            onChange={guardedCheckboxSpy}
            data-testid="real-controlled-checkbox"
            aria-label="真实受控液态勾选"
          />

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

    // 2. Checkbox 挂载真实 GlassCheckbox 画布、透传 ref、匹配 xs 尺寸不泄漏边框、三态切全选不重建丢焦点
    const glassCheckbox = screen.getByTestId("glass-checkbox");
    expect(checkboxRef.current).toBe(glassCheckbox);
    expect((glassCheckbox as HTMLElement).style.width).toBe("14px");
    expect(
      glassCheckbox.closest("span")?.parentElement?.className,
    ).not.toContain("border-foreground");
    expect(glassCheckbox.getAttribute("data-state")).toBe("unchecked");
    await user.click(glassCheckbox);
    expect(checkboxClickSpy).toHaveBeenCalledTimes(1);
    expect(checkboxChangeSpy).toHaveBeenCalledWith(true);
    expect(glassCheckbox.getAttribute("data-state")).toBe("unchecked");

    const realCheckbox = screen.getByTestId("real-controlled-checkbox");
    await user.click(realCheckbox);
    expect(guardedCheckboxSpy).toHaveBeenCalledWith(true);
    expect(realCheckbox.getAttribute("data-state")).toBe("unchecked");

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
});
