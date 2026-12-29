import { type ComponentType, useId } from "react";
import { useCanvasEngine } from "../engine/context.js";

interface Option {
  value: string;
  label: string;
}

interface Selection {
  value: string;
  options: readonly Option[];
  onValueChange: (value: string) => void;
}

export type CanvasSelectRenderer = ComponentType<
  Selection & { id: string; className: string; "aria-label": string }
>;

/** 独立画布使用原生表单，嵌入工作台时使用宿主提供的选择框。 */
export function CanvasSelect({
  label,
  "aria-label": ariaLabel = label,
  options,
  value,
  onValueChange,
}: Omit<Selection, "options"> & {
  label: string;
  "aria-label"?: string;
  options: readonly (Option | string)[];
}) {
  const { selectComponent: Select } = useCanvasEngine();
  const id = useId();
  const field = { id, className: "kfc-select", "aria-label": ariaLabel };
  const items = options.map((item) =>
    typeof item === "string" ? { value: item, label: item } : item,
  );
  return (
    <label className="kfc-field" htmlFor={id}>
      <span>{label}</span>
      {Select ? (
        <Select
          {...field}
          value={value}
          options={items}
          onValueChange={onValueChange}
        />
      ) : (
        <select
          {...field}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        >
          {items.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </label>
  );
}
