import { useEffect, useId, useState } from "react";
import type {
  CanvasModality,
  CanvasModelDescriptor,
} from "../adapter/types.js";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";
import { useCanvasEngine } from "../engine/context.js";

export interface ModelPickerProps {
  modality: CanvasModality;
  value: string;
  onChange: (modelId: string) => void;
  fallbackLabel?: string;
}

export function ModelPicker(props: ModelPickerProps) {
  const { modality, value, onChange, fallbackLabel } = props;
  const { adapter } = useCanvasEngine();
  const [models, setModels] = useState<CanvasModelDescriptor[]>([]);

  useEffect(() => {
    let active = true;
    if (!adapter) return;
    void adapter.models.listModels(modality).then((list) => {
      if (active) setModels(list);
    });
    return () => {
      active = false;
    };
  }, [adapter, modality]);

  const selectId = useId();
  const hasCurrent = models.some((m) => m.id === value);
  const options: CanvasSelectOption[] = [
    ...(!hasCurrent && value ? [{ value, label: fallbackLabel ?? value }] : []),
    ...models.map((model) => ({ value: model.id, label: model.name })),
  ];

  return (
    <div className="kfc-field">
      <label htmlFor={selectId}>模型</label>
      <CanvasSelect
        id={selectId}
        ariaLabel="模型"
        value={value}
        onValueChange={onChange}
        options={options}
        placeholder="选择模型"
      />
    </div>
  );
}
