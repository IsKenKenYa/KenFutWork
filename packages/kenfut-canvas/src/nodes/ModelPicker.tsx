import { useEffect, useState } from "react";
import type {
  CanvasModality,
  CanvasModelDescriptor,
} from "../adapter/types.js";
import { CanvasSelect } from "../components/CanvasSelect.js";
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
    <CanvasSelect
      label="模型"
      value={value}
      options={[
        ...(!hasCurrent && value
          ? [{ value, label: fallbackLabel ?? value }]
          : []),
        ...models.map((model) => ({ value: model.id, label: model.name })),
      ]}
      onValueChange={onChange}
    />
  );
}
