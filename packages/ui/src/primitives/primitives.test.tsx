import { cleanup, render, screen } from "@testing-library/react";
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
import { Badge, EmptyState, Progress } from "./display.js";
import { Checkbox, FormField, Input, Switch } from "./fields.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./navigation.js";
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./overlays.js";

afterEach(() => {
  cleanup();
});

describe("@kenfutwork/ui Layer 1 基础原语", () => {
  it("asChild 保留原来的按钮和气泡子元素", async () => {
    const user = userEvent.setup();
    render(
      <Popover>
        <PopoverTrigger asChild>
          <Button asChild>
            <button type="button">打开详情</button>
          </Button>
        </PopoverTrigger>
        <PopoverContent asChild>
          <section aria-label="详情">尺寸</section>
        </PopoverContent>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "打开详情" });
    await user.click(trigger);
    const content = await screen.findByRole("dialog", { name: "详情" });
    expect(content.tagName).toBe("SECTION");
    expect(content.textContent).toBe("尺寸");
    await user.keyboard("{Escape}");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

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
});
