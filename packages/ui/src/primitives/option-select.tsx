"use client";

import type { AriaAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { useThemeComponents } from "../theme/components.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "./navigation.js";

type Option<T extends string> = {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  group?: string;
};

export type OptionSelectProps<T extends string = string> = AriaAttributes &
  Pick<
    SelectHTMLAttributes<HTMLSelectElement>,
    "id" | "name" | "className" | "style" | "title" | "disabled" | "required"
  > & {
    value: T;
    options: readonly Option<T>[];
    onValueChange: (value: T) => void;
    placeholder?: string;
    "data-testid"?: string;
  };

/** 经典界面沿用原生表单，主题界面与组合表单共用同一个 Select。 */
export function OptionSelect<T extends string>({
  value,
  options,
  onValueChange,
  placeholder,
  name,
  disabled = false,
  required = false,
  ...trigger
}: OptionSelectProps<T>) {
  const { Select: themed } = useThemeComponents();
  const groups: {
    key: string;
    label: string | undefined;
    items: ReactNode[];
  }[] = [];
  for (const option of options) {
    const item = themed ? (
      <SelectItem
        key={option.value}
        value={option.value}
        disabled={!!option.disabled}
      >
        {option.label}
      </SelectItem>
    ) : (
      <option
        key={option.value}
        value={option.value}
        disabled={option.disabled}
      >
        {option.label}
      </option>
    );
    const last = groups.at(-1);
    if (last && last.label === option.group) last.items.push(item);
    else groups.push({ key: option.value, label: option.group, items: [item] });
  }
  const items = groups.map(({ key, label, items }) => {
    if (!label) return items;
    return themed ? (
      <SelectGroup key={key}>
        <SelectLabel>{label}</SelectLabel>
        {items}
      </SelectGroup>
    ) : (
      <optgroup key={key} label={label}>
        {items}
      </optgroup>
    );
  });
  const field = {
    value,
    disabled,
    required,
    ...(name !== undefined && { name }),
  };
  const select = (next: string) => onValueChange(next as T);
  if (themed) {
    return (
      <Select {...field} onValueChange={select}>
        <SelectTrigger {...trigger}>
          <SelectValue placeholder={placeholder}>
            {options.find((option) => option.value === value)?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>{items}</SelectContent>
      </Select>
    );
  }
  return (
    <select
      {...field}
      {...trigger}
      onChange={(event) => select(event.currentTarget.value)}
    >
      {placeholder && !options.some((option) => option.value === "") && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {items}
    </select>
  );
}
