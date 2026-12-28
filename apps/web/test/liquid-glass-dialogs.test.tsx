import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FontPickerDialog } from "@/components/brand-kit/font-picker-dialog";
import { V4UserInputDialog } from "@/components/workbench/zcode/v4/V4UserInputDialog";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.kfPack;
});

it("字体选择弹窗使用玻璃材质，未选字体时禁止添加并可按 Escape 退出", () => {
  document.documentElement.dataset.kfPack = "liquid-glass";
  let closed = 0;
  render(
    <FontPickerDialog
      open
      onClose={() => {
        closed++;
      }}
      onSelect={() => expect.fail("未选择字体")}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "选择字体" });
  expect(dialog.hasAttribute("data-glass-host")).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
  const add = screen.getByRole("button", { name: "添加" });
  expect(add.hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(closed).toBe(1);
});

it("交互弹窗切换材质后保留输入，忽略空白并分别提交文本和选项", async () => {
  const answers: Array<{ freeText?: string; optionId?: string }> = [];
  render(
    <V4UserInputDialog
      model={{
        interactionId: "confirm",
        prompt: "选择或输入",
        freeText: true,
        sensitive: true,
        options: [{ label: "继续", optionId: "continue" }],
      }}
      onSubmit={(answer) => answers.push(answer)}
    />,
  );
  const dialog = () => screen.getByRole("dialog", { name: "选择或输入" });
  const input = () =>
    screen.getByLabelText<HTMLInputElement>("选择或输入", {
      selector: "input",
    });
  const submit = () => screen.getByRole("button", { name: "提交" });
  expect(dialog().hasAttribute("data-glass-host")).toBe(false);
  expect(input().getAttribute("type")).toBe("password");
  fireEvent.keyDown(dialog(), { key: "Escape" });
  fireEvent.change(input(), { target: { value: "   " } });
  fireEvent.click(submit());
  expect(answers).toEqual([]);
  fireEvent.change(input(), { target: { value: "  回答 " } });
  document.documentElement.dataset.kfPack = "liquid-glass";
  await waitFor(() =>
    expect(dialog().hasAttribute("data-glass-host")).toBe(true),
  );
  expect(input().value).toBe("  回答 ");
  fireEvent.click(submit());
  fireEvent.click(screen.getByRole("button", { name: "继续" }));
  expect(answers).toEqual([{ freeText: "回答" }, { optionId: "continue" }]);
});
