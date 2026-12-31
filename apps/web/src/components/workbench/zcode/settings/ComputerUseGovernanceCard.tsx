import {
  AGENT_GOVERNANCE_LIMITS,
  type InstanceSettings,
  instanceSettingsSchema,
} from "@kenfutwork/shared";
import { Input } from "@kenfutwork/ui";
import { Button } from "@zui/components/ui/button.js";
import {
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { surfaceFetch } from "../host/surfaceApi";
import {
  CUA_GOVERNANCE_FIELDS,
  type CuaGovernanceInputs,
  parseCuaGovernanceInputs,
  readCuaGovernanceInputs,
  validateCuaGovernanceInputs,
} from "./cuaDriverConfig";

export function ComputerUseGovernanceCard() {
  const [govSettings, setGovSettings] = useState<InstanceSettings | null>(null);
  const [govInputs, setGovInputs] = useState<CuaGovernanceInputs>(() =>
    readCuaGovernanceInputs(null),
  );
  const [govLoaded, setGovLoaded] = useState(false);
  const [govSaving, setGovSaving] = useState(false);
  const [govError, setGovError] = useState<string | null>(null);
  const [govFeedback, setGovFeedback] = useState<string | null>(null);

  const loadGovernance = useCallback(async () => {
    setGovError(null);
    try {
      const response = await surfaceFetch("/api/instance/settings");
      if (!response.ok) return;
      const body = (await response.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (!parsed.success) return;
      setGovSettings(parsed.data);
      setGovInputs(readCuaGovernanceInputs(parsed.data));
      setGovLoaded(true);
    } catch {
      // 无后端实例配置接口时静默跳过。
    }
  }, []);

  useEffect(() => {
    void loadGovernance();
  }, [loadGovernance]);

  const govValidationError = useMemo(
    () => (govLoaded ? validateCuaGovernanceInputs(govInputs) : null),
    [govInputs, govLoaded],
  );

  const handleSaveGovernance = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!govLoaded || govValidationError || govSaving) return;
    const patch = parseCuaGovernanceInputs(govInputs);
    if (!patch) return;
    setGovSaving(true);
    setGovError(null);
    setGovFeedback(null);
    try {
      const response = await surfaceFetch("/api/instance/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        setGovError("保存运行护栏失败，请检查数值范围后重试。");
        return;
      }
      const body = (await response.json()) as { settings?: unknown };
      const parsed = instanceSettingsSchema.safeParse(body.settings);
      if (parsed.success) {
        setGovSettings(parsed.data);
        setGovInputs(readCuaGovernanceInputs(parsed.data));
      }
      setGovFeedback("运行护栏已保存");
    } catch {
      setGovError("保存运行护栏失败，请确认本机服务连接正常。");
    } finally {
      setGovSaving(false);
    }
  };

  if (!govSettings) return null;

  return (
    <form
      className="space-y-2.5"
      onSubmit={(event) => void handleSaveGovernance(event)}
    >
      <SettingsSubheading>安全护栏与资源配额</SettingsSubheading>
      <SettingsGroupCard>
        {CUA_GOVERNANCE_FIELDS.map((field) => {
          const { min, max } = AGENT_GOVERNANCE_LIMITS[field.key];
          return (
            <SettingsRow
              key={field.key}
              label={field.label}
              control={
                <Input
                  unstyled
                  aria-label={field.label}
                  type="number"
                  min={min}
                  max={max}
                  value={govInputs[field.key]}
                  disabled={govSaving}
                  onChange={(e) =>
                    setGovInputs((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  className="h-8 w-36 rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
                />
              }
            />
          );
        })}
        <SettingsRow
          controlLayout="wide"
          label="保存安全护栏"
          control={
            <Button
              type="submit"
              size="sm"
              disabled={govSaving || Boolean(govValidationError)}
            >
              {govSaving ? "保存中…" : "保存护栏"}
            </Button>
          }
          detail={
            govValidationError || govError || govFeedback ? (
              <div
                className={`text-ui-xs ${
                  govValidationError || govError
                    ? "text-destructive"
                    : "text-emerald-600 dark:text-emerald-400"
                }`}
              >
                {govValidationError ?? govError ?? govFeedback}
              </div>
            ) : undefined
          }
        />
      </SettingsGroupCard>
    </form>
  );
}
