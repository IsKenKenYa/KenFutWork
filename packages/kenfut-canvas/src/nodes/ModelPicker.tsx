import { useEffect, useState } from "react";
import type {
  CanvasModality,
  CanvasModelDescriptor,
} from "../adapter/types.js";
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

  const hasCurrent = models.some((m) => m.id === value);

  return (
    <label className="kfc-field">
      <span>模型</span>
      <select
        className="kfc-select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {!hasCurrent && value ? (
          <option value={value}>{fallbackLabel ?? value}</option>
        ) : null}
        {models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.name}
          </option>
        ))}
      </select>
    </label>
  );
}
