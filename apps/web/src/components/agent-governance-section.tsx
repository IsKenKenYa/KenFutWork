"use client";

import { AGENT_GOVERNANCE_LIMITS } from "@kenfutwork/shared";
import { useEffect, useRef, useState } from "react";
import {
  AGENT_GOVERNANCE_FIELDS,
  type AgentGovernanceInputs,
  type AgentGovernanceSettings,
  governanceInputValues,
  parseAgentGovernanceInputs,
  validateAgentGovernanceInputs,
} from "@/lib/agent-governance-settings";
import {
  SETTINGS_CONTROL_WIDTH,
  SETTINGS_ROW,
  SETTINGS_TITLE,
} from "@/lib/settings-layout";
import { Button } from "./ui/button";
import { Label } from "./ui/label";

interface AgentGovernanceSectionProps {
  initial: AgentGovernanceSettings;
  onSave: (next: AgentGovernanceSettings) => Promise<void>;
}

function useGovernanceForm({ initial, onSave }: AgentGovernanceSectionProps) {
  const [values, setValues] = useState(() => governanceInputValues(initial));
  const [infiniteRetry, setInfiniteRetry] = useState(initial.llmInfiniteRetry);
  const [captureFullState, setCaptureFullState] = useState(
    initial.harnessCaptureFullState,
  );
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const mounted = useRef(false);
  const previousInitial = useRef(initial);
  const saveSequence = useRef(0);
  const saveInFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      saveSequence.current += 1;
    };
  }, []);
  useEffect(() => {
    const previous = previousInitial.current;
    previousInitial.current = initial;
    if (
      previous.llmInfiniteRetry === initial.llmInfiniteRetry &&
      previous.harnessCaptureFullState === initial.harnessCaptureFullState &&
      AGENT_GOVERNANCE_FIELDS.every(({ key }) => previous[key] === initial[key])
    )
      return;
    setValues(governanceInputValues(initial));
    setInfiniteRetry(initial.llmInfiniteRetry);
    setCaptureFullState(initial.harnessCaptureFullState);
  }, [initial]);
  const validationError = validateAgentGovernanceInputs(values);
  const parsed = parseAgentGovernanceInputs(
    values,
    infiniteRetry,
    captureFullState,
  );
  const hasChanges =
    parsed !== null &&
    (AGENT_GOVERNANCE_FIELDS.some(({ key }) => parsed[key] !== initial[key]) ||
      infiniteRetry !== initial.llmInfiniteRetry ||
      captureFullState !== initial.harnessCaptureFullState);
  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!parsed || !hasChanges || saveInFlight.current) return;
    const sequence = ++saveSequence.current;
    const current = () => mounted.current && saveSequence.current === sequence;
    saveInFlight.current = true;
    setSaving(true);
    setFeedback(null);
    try {
      await onSave(parsed);
      if (current())
        setFeedback({ type: "success", message: "Agent 治理设置已更新" });
    } catch (error) {
      if (current())
        setFeedback({
          type: "error",
          message:
            error instanceof Error ? error.message : "更新失败，请重试。",
        });
    } finally {
      saveInFlight.current = false;
      if (current()) setSaving(false);
    }
  }
  return {
    values,
    setValues,
    infiniteRetry,
    setInfiniteRetry,
    captureFullState,
    setCaptureFullState,
    saving,
    validationError,
    feedback,
    hasChanges,
    handleSubmit,
  };
}

function GovernanceNumericField({
  field,
  value,
  disabled,
  onChange,
}: {
  field: (typeof AGENT_GOVERNANCE_FIELDS)[number];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
  return (
    <div className={`${SETTINGS_ROW} justify-between`}>
      <Label htmlFor={field.key}>{field.label}</Label>
      <input
        id={field.key}
        aria-label={field.label}
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className={`${SETTINGS_CONTROL_WIDTH} rounded-md border px-2 py-1 text-sm outline-none`}
      />
    </div>
  );
}

function GovernanceSwitchField({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="space-y-1 rounded-lg border p-3">
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm">{label}</span>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
          className="h-4 w-8 shrink-0 appearance-none rounded-full bg-muted transition-colors checked:bg-foreground/80 before:block before:h-3.5 before:w-3.5 before:translate-x-0.5 before:rounded-full before:background before:bg-background before:transition-transform checked:before:translate-x-4"
        />
      </label>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** 纯治理表单；真实实例读取和部分保存由两种模式共用的数据绑定层持有。 */
export function AgentGovernanceSection(props: AgentGovernanceSectionProps) {
  const form = useGovernanceForm(props);
  const setValue = (key: keyof AgentGovernanceInputs, value: string) =>
    form.setValues((previous) => ({ ...previous, [key]: value }));
  return (
    <div>
      <h2 className={SETTINGS_TITLE}>Agent 治理</h2>
      <form onSubmit={form.handleSubmit} className="space-y-4">
        {AGENT_GOVERNANCE_FIELDS.map((field) => (
          <GovernanceNumericField
            key={field.key}
            field={field}
            value={form.values[field.key]}
            disabled={form.saving}
            onChange={(value) => setValue(field.key, value)}
          />
        ))}
        <GovernanceSwitchField
          label="模型请求无限重试"
          hint="可重试失败持续重试 · 取消即停止"
          checked={form.infiniteRetry}
          disabled={form.saving}
          onChange={form.setInfiniteRetry}
        />
        <GovernanceSwitchField
          label="保存完整调用状态"
          hint="记录原始请求与上下文快照"
          checked={form.captureFullState}
          disabled={form.saving}
          onChange={form.setCaptureFullState}
        />
        {form.validationError ? (
          <p role="alert" className="text-sm text-destructive">
            {form.validationError}
          </p>
        ) : form.feedback ? (
          <p
            role={form.feedback.type === "error" ? "alert" : "status"}
            className={`text-sm ${form.feedback.type === "success" ? "text-success" : "text-destructive"}`}
          >
            {form.feedback.message}
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={form.saving || !form.hasChanges}
          size="sm"
        >
          {form.saving ? "保存中…" : "保存"}
        </Button>
      </form>
    </div>
  );
}
