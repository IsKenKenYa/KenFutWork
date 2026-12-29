import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { loadThemeComponents } from "../theme/component-themes.js";
import { ThemeComponentsContext } from "../theme/components.js";
import { OptionSelect } from "./option-select.js";

afterEach(cleanup);

function FormatSelect() {
  const [value, setValue] = useState("");
  return (
    <OptionSelect
      id="format-select"
      data-testid="format-select"
      className="select-class"
      aria-label="输出格式"
      value={value}
      onValueChange={setValue}
      options={[
        { value: "", label: "自动" },
        { value: "json", label: "JSON", group: "文本" },
        { value: "yaml", label: "YAML", group: "文本", disabled: true },
        { value: "csv", label: "CSV", group: "表格" },
      ]}
    />
  );
}

describe("OptionSelect", () => {
  it("经典界面保留原生选择、空值、禁用项和分组", async () => {
    const user = userEvent.setup();
    render(<FormatSelect />);
    const field = screen.getByRole("combobox", { name: "输出格式" });
    expect(field).toHaveValue("");
    expect(screen.getByRole("option", { name: "自动" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "YAML" })).toBeDisabled();
    expect(screen.getByRole("group", { name: "文本" })).toContainElement(
      screen.getByRole("option", { name: "JSON" }),
    );
    await user.selectOptions(field, "json");
    expect(field).toHaveValue("json");
    await user.selectOptions(field, "");
    expect(field).toHaveValue("");
  });

  it("仅切换 Select 后沿用字段标签、标识、尺寸和已选的空值选项", async () => {
    const components = await loadThemeComponents("zcode-classic", {
      Select: "liquid-glass",
    });
    render(
      <ThemeComponentsContext.Provider value={components}>
        <FormatSelect />
      </ThemeComponentsContext.Provider>,
    );
    const field = screen.getByRole("combobox", { name: "输出格式" });
    expect(field).toBe(screen.getByTestId("format-select"));
    expect(field).toHaveAttribute("id", "format-select");
    expect(field).toHaveAttribute("data-glass-host");
    expect(field).toHaveClass("select-class");
    expect(field).toHaveTextContent("自动");
  });
});
