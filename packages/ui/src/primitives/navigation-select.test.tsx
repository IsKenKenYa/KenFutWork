import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./navigation.js";

afterEach(cleanup);

describe("Select 空值占位提示", () => {
  it("值为空串且无匹配选项时显示 placeholder", () => {
    render(
      <Select value="">
        <SelectTrigger aria-label="画质">
          <SelectValue placeholder="请选择" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="standard">标准</SelectItem>
        </SelectContent>
      </Select>,
    );
    expect(screen.getByText("请选择")).toBeTruthy();
  });

  it("值为空串且存在空值选项时显示该选项标签而不是 placeholder", () => {
    render(
      <Select value="" items={[{ value: "", label: "全部执行者" }]}>
        <SelectTrigger aria-label="执行者">
          <SelectValue placeholder="请选择" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="">全部执行者</SelectItem>
          <SelectItem value="human">人工</SelectItem>
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByRole("combobox", { name: "执行者" });
    expect(trigger).toHaveTextContent("全部执行者");
    expect(screen.queryByText("请选择")).toBeNull();
  });
});
