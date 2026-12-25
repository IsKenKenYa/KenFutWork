import { useEffect, useId, useState } from "react";
import type {
  CanvasModality,
  CanvasModelDescriptor,
  KenFutCanvasHostAdapter,
} from "../adapter/types.js";
import {
  CanvasSelect,
  type CanvasSelectOption,
} from "../components/CanvasSelect.js";

export interface DriverSchemaField {
  key: string;
  label: string;
  type: "string" | "number" | "boolean" | "select" | "string-list";
  required: boolean;
  defaultValue?: unknown;
  options?: string[];
  min?: number;
  max?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function readDriverSchemaFields(
  schema?: Record<string, unknown>,
): DriverSchemaField[] {
  const properties = asRecord(schema?.properties);
  if (!properties) return [];
  const requiredSet = new Set(
    Array.isArray(schema?.required)
      ? schema.required.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
  );

  const fields: DriverSchemaField[] = [];
  for (const [key, rawDef] of Object.entries(properties)) {
    const def = asRecord(rawDef);
    if (!def) continue;
    const rawTitle =
      typeof def.title === "string" && def.title.trim()
        ? def.title.trim()
        : key;
    const label = rawTitle.slice(0, 18);
    const required = requiredSet.has(key);
    const enumList = Array.isArray(def.enum)
      ? def.enum.filter((item): item is string => typeof item === "string")
      : undefined;

    let type: DriverSchemaField["type"] = "string";
    if (enumList && enumList.length > 0) {
      type = "select";
    } else if (def.type === "number" || def.type === "integer") {
      type = "number";
    } else if (def.type === "boolean") {
      type = "boolean";
    } else if (def.type === "array") {
      type = "string-list";
    }

    fields.push({
      key,
      label,
      type,
      required,
      ...(def.default !== undefined ? { defaultValue: def.default } : {}),
      ...(enumList && enumList.length > 0 ? { options: enumList } : {}),
      ...(typeof def.minimum === "number" ? { min: def.minimum } : {}),
      ...(typeof def.maximum === "number" ? { max: def.maximum } : {}),
    });
  }
  return fields;
}

export function shouldRenderDriverParams(
  model?: CanvasModelDescriptor,
): boolean {
  if (!model?.paramsSchema) return false;
  const fields = readDriverSchemaFields(model.paramsSchema);
  if (fields.length === 0) return false;
  return (
    model.source === "driver" ||
    Boolean(model.mediaDriverId) ||
    fields.some((field) => field.required)
  );
}

function isFieldFilled(value: unknown, field: DriverSchemaField): boolean {
  const effective = value !== undefined ? value : field.defaultValue;
  if (effective === undefined || effective === null) return false;
  if (field.type === "number") {
    return typeof effective === "number" && Number.isFinite(effective);
  }
  if (field.type === "boolean") {
    return typeof effective === "boolean";
  }
  if (field.type === "string-list") {
    return Array.isArray(effective) && effective.length > 0;
  }
  return typeof effective === "string" ? effective.trim().length > 0 : true;
}

export function getMissingRequiredDriverParams(
  model?: CanvasModelDescriptor,
  values?: Record<string, unknown>,
): string[] {
  if (!shouldRenderDriverParams(model)) return [];
  const fields = readDriverSchemaFields(model?.paramsSchema);
  return fields
    .filter(
      (field) => field.required && !isFieldFilled(values?.[field.key], field),
    )
    .map((field) => field.label);
}

/** 按当前模型 schema 裁剪参数并补齐默认值，模型尚未加载完成时保留已保存参数。 */
export function resolveEffectiveDriverParams(
  model?: CanvasModelDescriptor,
  values?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!model) {
    return values && Object.keys(values).length > 0 ? { ...values } : undefined;
  }
  if (!shouldRenderDriverParams(model)) {
    return undefined;
  }
  const fields = readDriverSchemaFields(model?.paramsSchema);
  const resolved: Record<string, unknown> = {};
  for (const field of fields) {
    const candidate = values?.[field.key];
    if (candidate !== undefined) {
      resolved[field.key] = candidate;
    } else if (field.defaultValue !== undefined) {
      resolved[field.key] = field.defaultValue;
    }
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

export function useSelectedModelDescriptor(
  adapter: KenFutCanvasHostAdapter | undefined,
  modality: CanvasModality,
  modelId: string,
): CanvasModelDescriptor | undefined {
  const [selectedModel, setSelectedModel] = useState<
    CanvasModelDescriptor | undefined
  >(undefined);

  useEffect(() => {
    let active = true;
    if (!adapter?.models) {
      setSelectedModel(undefined);
      return;
    }
    void adapter.models
      .listModels(modality)
      .then(async (list) => {
        if (!active) return;
        const found = list.find((item) => item.id === modelId);
        if (!found) {
          setSelectedModel(undefined);
          return;
        }
        if (!found.paramsSchema && adapter.models.getModelSchema) {
          const schema = await adapter.models
            .getModelSchema(modelId)
            .catch(() => null);
          if (active) {
            setSelectedModel(
              schema ? { ...found, paramsSchema: schema } : found,
            );
          }
          return;
        }
        setSelectedModel(found);
      })
      .catch(() => {
        if (active) setSelectedModel(undefined);
      });
    return () => {
      active = false;
    };
  }, [adapter, modality, modelId]);

  return selectedModel;
}

function parseStringList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function formatStringList(raw: unknown): string {
  if (Array.isArray(raw)) {
    return raw.map(String).join(", ");
  }
  return typeof raw === "string" ? raw : "";
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((val, idx) => val === b[idx]);
}

function StringListDriverInput(props: {
  fieldLabel: string;
  value: unknown;
  onCommit: (nextItems: string[] | undefined) => void;
}) {
  const { fieldLabel, value, onCommit } = props;
  const [draftText, setDraftText] = useState(() => formatStringList(value));

  useEffect(() => {
    const incoming = Array.isArray(value)
      ? value.map(String)
      : parseStringList(formatStringList(value));
    setDraftText((prev) => {
      if (arraysEqual(parseStringList(prev), incoming)) {
        return prev;
      }
      return formatStringList(incoming);
    });
  }, [value]);

  return (
    <label className="kfc-field">
      <span>{fieldLabel}</span>
      <input
        type="text"
        className="kfc-input"
        value={draftText}
        onChange={(e) => {
          const nextText = e.target.value;
          setDraftText(nextText);
          const items = parseStringList(nextText);
          onCommit(items.length > 0 ? items : undefined);
        }}
        onBlur={() => {
          setDraftText((prev) => formatStringList(parseStringList(prev)));
        }}
      />
    </label>
  );
}

export interface DriverParamsFieldsProps {
  model?: CanvasModelDescriptor | undefined;
  values: Record<string, unknown>;
  onChange: (nextValues: Record<string, unknown>) => void;
}

export function DriverParamsFields(props: DriverParamsFieldsProps) {
  const { model, values, onChange } = props;
  const idPrefix = useId();
  if (!shouldRenderDriverParams(model)) return null;

  const fields = readDriverSchemaFields(model?.paramsSchema);
  const missing = getMissingRequiredDriverParams(model, values);

  const updateKey = (key: string, nextVal: unknown) => {
    const allowedKeys = new Set(fields.map((f) => f.key));
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (allowedKeys.has(k)) {
        next[k] = v;
      }
    }
    if (nextVal === undefined || nextVal === "") {
      delete next[key];
    } else {
      next[key] = nextVal;
    }
    onChange(next);
  };

  return (
    <div className="kfc-expanded-stack" data-testid="driver-params-fields">
      {fields.map((field) => {
        const raw = values[field.key] ?? field.defaultValue;
        const fieldLabel = field.required ? `${field.label} *` : field.label;

        if (field.type === "boolean") {
          return (
            <label key={field.key} className="kfc-checkbox-field">
              <input
                type="checkbox"
                checked={Boolean(raw)}
                onChange={(e) => updateKey(field.key, e.target.checked)}
              />
              <span>{fieldLabel}</span>
            </label>
          );
        }

        if (field.type === "select" && field.options) {
          const strVal = typeof raw === "string" ? raw : "";
          const selectId = `${idPrefix}-${field.key}`;
          const seen = new Set<string>();
          const selectOptions: CanvasSelectOption[] = [];
          if (!field.required || !strVal) {
            seen.add("");
            selectOptions.push({ value: "", label: "请选择" });
          }
          for (const opt of field.options) {
            if (seen.has(opt)) continue;
            seen.add(opt);
            selectOptions.push({ value: opt, label: opt });
          }
          return (
            <div key={field.key} className="kfc-field">
              <label htmlFor={selectId}>{fieldLabel}</label>
              <CanvasSelect
                id={selectId}
                ariaLabel={fieldLabel}
                value={strVal}
                onValueChange={(next) => updateKey(field.key, next)}
                options={selectOptions}
                placeholder="请选择"
              />
            </div>
          );
        }

        if (field.type === "number") {
          const numVal = typeof raw === "number" ? String(raw) : "";
          return (
            <label key={field.key} className="kfc-field">
              <span>{fieldLabel}</span>
              <input
                type="number"
                className="kfc-input"
                min={field.min}
                max={field.max}
                value={numVal}
                onChange={(e) => {
                  const text = e.target.value;
                  updateKey(field.key, text === "" ? undefined : Number(text));
                }}
              />
            </label>
          );
        }

        if (field.type === "string-list") {
          return (
            <StringListDriverInput
              key={`${model?.id ?? ""}-${field.key}`}
              fieldLabel={fieldLabel}
              value={raw}
              onCommit={(nextItems) => updateKey(field.key, nextItems)}
            />
          );
        }

        const strVal = typeof raw === "string" ? raw : "";
        return (
          <label key={field.key} className="kfc-field">
            <span>{fieldLabel}</span>
            <input
              type="text"
              className="kfc-input"
              value={strVal}
              onChange={(e) => updateKey(field.key, e.target.value)}
            />
          </label>
        );
      })}
      {missing.length > 0 ? (
        <div
          className="kfc-node__error"
          data-testid="driver-params-missing-hint"
        >
          请填写必填参数
        </div>
      ) : null}
    </div>
  );
}
