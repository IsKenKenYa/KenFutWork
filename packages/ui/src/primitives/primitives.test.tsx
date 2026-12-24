import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsIcon } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  type LiquidGlassRuntimeKit,
  registerLiquidGlassLoader,
} from "./liquid-glass-bridge.js";
import {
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

  it("仅在激活 liquid-glass 主题时按需加载 WebGL2 光学层，并将其挂载到按钮、分段器、标签栏、开关与浮层表面", async () => {
    document.documentElement.removeAttribute("data-kf-pack");
    document.documentElement.removeAttribute("data-kf-surface");
    document.documentElement.removeAttribute("data-ui-theme");

    const loaderSpy = vi.fn<() => Promise<LiquidGlassRuntimeKit>>(async () => ({
      GlassLayer: ({ material, surface }) => (
        <span
          data-testid="stub-glass-layer"
          data-material={material ?? "clear"}
          data-surface={surface ?? "liquid"}
        />
      ),
      GlassLens: ({ value }) => (
        <span data-testid="stub-glass-lens" data-value={String(value)} />
      ),
      GlassSwitch: ({ id, checked, onChange, "aria-label": ariaLabel }) => (
        <button
          id={id}
          type="button"
          role="switch"
          aria-label={ariaLabel}
          aria-checked={Boolean(checked)}
          data-testid="stub-glass-switch"
          onClick={() => onChange?.(!checked)}
        />
      ),
    }));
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

    // 默认非液态玻璃主题下不调用加载器，不标记 data-glass-host
    expect(loaderSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[data-glass-host]").length).toBe(0);

    // 切换至 liquid-glass 主题包后立即触发按需加载并挂载光学层与透镜
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    await waitFor(() => {
      expect(loaderSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getAllByTestId("stub-glass-layer").length,
      ).toBeGreaterThanOrEqual(4);
      expect(screen.getByTestId("stub-glass-lens")).toBeTruthy();
      expect(screen.getByTestId("stub-glass-switch")).toBeTruthy();
    });

    // 切回普通主题后立即卸载全部液态玻璃宿主标记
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
    });
    document.documentElement.removeAttribute("data-kf-pack");
  });
});
