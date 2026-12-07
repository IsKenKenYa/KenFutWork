import { Button } from "@zui/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { Switch } from "@zui/components/ui/switch.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  SettingsGroupCard,
  SettingsRow,
  SettingsSubheading,
} from "@zui/settings/SettingsPageParts.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { ComputerUseGovernanceCard } from "./ComputerUseGovernanceCard.js";
import {
  CUA_BADGE_LABELS,
  CUA_CURSOR_BADGE_MODES,
  CUA_CURSOR_EFFECT_NAMES,
  CUA_CURSOR_MOTION_STYLES,
  CUA_CURSOR_MOTION_TIMINGS,
  CUA_CURSOR_ROTATE_MODES,
  CUA_CURSOR_TOGGLE_MODES,
  CUA_DELIVERY_LABELS,
  CUA_DELIVERY_MODES,
  CUA_EFFECT_LABELS,
  CUA_FAST_PATH_LABELS,
  CUA_FAST_PATH_MODES,
  CUA_MOTION_STYLE_LABELS,
  CUA_MOTION_TIMING_LABELS,
  CUA_ROTATE_LABELS,
  CUA_TOGGLE_LABELS,
  type CuaDriverConfig,
  type CuaDriverConfigPatch,
  DEFAULT_DRIVER_NUMERIC_INPUTS,
  type DriverNumericInputs,
  type DriverNumericKey,
  formatDriverNumericInputs,
} from "./cuaDriverConfig.js";

function ConfigSelectRow<T extends string>({
  label,
  value,
  keys,
  labels,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  keys: readonly T[];
  labels: Record<T, string>;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <SettingsRow
      label={label}
      control={
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(next) => onChange(next as T)}
        >
          <SelectTrigger
            aria-label={label}
            size="lg"
            className="w-44 justify-between"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {keys.map((key) => (
              <SelectItem key={key} value={key}>
                {labels[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}

interface ComputerUseConfigCardsProps {
  isMacDesktop: boolean;
  isWindowsDesktop: boolean;
  driverConfig: CuaDriverConfig | null;
  driverAvailable: boolean;
  driverSaving: boolean;
  driverError: string | null;
  onUpdateDriverConfig: (patch: CuaDriverConfigPatch) => Promise<void>;
}

export function ComputerUseConfigCards({
  isMacDesktop,
  isWindowsDesktop,
  driverConfig,
  driverAvailable,
  driverSaving,
  driverError,
  onUpdateDriverConfig,
}: ComputerUseConfigCardsProps) {
  const { intl } = useZCodeIntl();
  const cfg = driverConfig;
  const maxElementsCap = isMacDesktop ? 2000 : isWindowsDesktop ? 5000 : 2000;
  const disabled = !driverAvailable || driverSaving;

  const [numericInputs, setNumericInputs] = useState<DriverNumericInputs>(
    DEFAULT_DRIVER_NUMERIC_INPUTS,
  );
  const [driverNumericFeedback, setDriverNumericFeedback] = useState<
    string | null
  >(null);
  const [driverNumericError, setDriverNumericError] = useState<string | null>(
    null,
  );
  const lastSyncedNumericsRef = useRef<DriverNumericInputs | null>(null);
  const latestInputsRef = useRef(numericInputs);
  latestInputsRef.current = numericInputs;
  const forceSyncNumericsRef = useRef(false);

  useEffect(() => {
    if (!cfg) return;
    const nextSynced = formatDriverNumericInputs(cfg);
    const prevSynced = lastSyncedNumericsRef.current;
    const latest = latestInputsRef.current;
    const isDirty =
      prevSynced !== null &&
      (Object.keys(nextSynced) as DriverNumericKey[]).some(
        (key) => latest[key] !== prevSynced[key],
      );
    if (!forceSyncNumericsRef.current && isDirty) return;
    forceSyncNumericsRef.current = false;
    lastSyncedNumericsRef.current = nextSynced;
    setNumericInputs(nextSynced);
  }, [cfg]);

  const numericFields = useMemo(
    () => [
      {
        key: "maxImageDimension" as const,
        label: "截图最大边长 (px)",
        value: numericInputs.maxImageDimension,
        min: 0,
        max: 16384,
        allowEmpty: true,
        placeholder: isMacDesktop ? "默认 (1366)" : "默认 (1568)",
      },
      {
        key: "maxElements" as const,
        label: "单次元素上限",
        value: numericInputs.maxElements,
        min: 0,
        max: maxElementsCap,
      },
      {
        key: "maxDepth" as const,
        label: "遍历深度上限",
        value: numericInputs.maxDepth,
        min: 0,
        max: 25,
      },
      ...(isMacDesktop
        ? [
            {
              key: "keepDisplayAwakeSec" as const,
              label: "防休眠唤醒时长 (秒)",
              value: numericInputs.keepDisplayAwakeSec,
              min: 0,
              max: 86400,
            },
          ]
        : []),
    ],
    [numericInputs, maxElementsCap, isMacDesktop],
  );

  const driverNumericValidationError = useMemo(() => {
    for (const field of numericFields) {
      const trimmed = field.value.trim();
      if (field.allowEmpty && trimmed === "") continue;
      if (!/^\d+$/u.test(trimmed)) return `${field.label}须为整数。`;
      const val = Number(trimmed);
      if (val < field.min || val > field.max) {
        return `${field.label}需在 ${field.min} 到 ${field.max} 之间。`;
      }
    }
    return null;
  }, [numericFields]);

  const handleSaveDriverNumerics = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!driverAvailable || driverNumericValidationError || driverSaving)
      return;
    setDriverNumericFeedback(null);
    setDriverNumericError(null);
    const trimmedMaxDim = numericInputs.maxImageDimension.trim();
    try {
      forceSyncNumericsRef.current = true;
      await onUpdateDriverConfig({
        maxImageDimension: trimmedMaxDim === "" ? null : Number(trimmedMaxDim),
        maxElements: Number(numericInputs.maxElements.trim()),
        maxDepth: Number(numericInputs.maxDepth.trim()),
        ...(isMacDesktop
          ? {
              keepDisplayAwakeSec: Number(
                numericInputs.keepDisplayAwakeSec.trim(),
              ),
            }
          : {}),
      });
      setDriverNumericFeedback("驱动数值参数已生效");
    } catch (error) {
      forceSyncNumericsRef.current = false;
      setDriverNumericError(
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <SettingsSubheading>执行引擎与投递策略</SettingsSubheading>
        <SettingsGroupCard>
          <ConfigSelectRow
            label="默认输入投递方式"
            value={cfg?.defaultDeliveryMode ?? "background"}
            keys={CUA_DELIVERY_MODES}
            labels={CUA_DELIVERY_LABELS}
            disabled={disabled}
            onChange={(defaultDeliveryMode) =>
              void onUpdateDriverConfig({ defaultDeliveryMode })
            }
          />
          <ConfigSelectRow
            label="快路径保护 (Fast Path)"
            value={cfg?.fastPath ?? "off"}
            keys={CUA_FAST_PATH_MODES}
            labels={CUA_FAST_PATH_LABELS}
            disabled={disabled}
            onChange={(fastPath) => void onUpdateDriverConfig({ fastPath })}
          />
          {isMacDesktop ? (
            <>
              <SettingsRow
                label="后台按键焦点保护"
                control={
                  <Switch
                    aria-label="后台按键焦点保护"
                    checked={cfg?.keyFocusGuardEnabled ?? true}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      void onUpdateDriverConfig({
                        keyFocusGuardEnabled: checked,
                      })
                    }
                  />
                }
              />
              <SettingsRow
                label="允许 screencapture 兜底"
                control={
                  <Switch
                    aria-label="允许 screencapture 兜底"
                    checked={cfg?.allowScreencaptureFallback ?? false}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      void onUpdateDriverConfig({
                        allowScreencaptureFallback: checked,
                      })
                    }
                  />
                }
              />
            </>
          ) : null}
        </SettingsGroupCard>
        {driverError ? (
          <div className="text-ui-xs text-destructive">{driverError}</div>
        ) : null}
      </div>

      <div className="space-y-2.5">
        <SettingsSubheading>代理光标与动效</SettingsSubheading>
        <SettingsGroupCard>
          <SettingsRow
            label={intl.formatMessage({
              id: "settings.computerUse.cursorOverlay.label",
            })}
            control={
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.computerUse.cursorOverlay.label",
                })}
                checked={cfg?.overlayEnabled ?? true}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  void onUpdateDriverConfig({ overlayEnabled: checked })
                }
              />
            }
          />
          <ConfigSelectRow
            label="光标徽标显示"
            value={cfg?.cursorBadges ?? "minimal"}
            keys={CUA_CURSOR_BADGE_MODES}
            labels={CUA_BADGE_LABELS}
            disabled={disabled}
            onChange={(cursorBadges) =>
              void onUpdateDriverConfig({ cursorBadges })
            }
          />
          <ConfigSelectRow
            label="移动轨迹风格"
            value={cfg?.cursorMotionStyle ?? "default"}
            keys={CUA_CURSOR_MOTION_STYLES}
            labels={CUA_MOTION_STYLE_LABELS}
            disabled={disabled}
            onChange={(cursorMotionStyle) =>
              void onUpdateDriverConfig({ cursorMotionStyle })
            }
          />
          <ConfigSelectRow
            label="移动节奏曲线"
            value={cfg?.cursorMotionTiming ?? "default"}
            keys={CUA_CURSOR_MOTION_TIMINGS}
            labels={CUA_MOTION_TIMING_LABELS}
            disabled={disabled}
            onChange={(cursorMotionTiming) =>
              void onUpdateDriverConfig({ cursorMotionTiming })
            }
          />
          <ConfigSelectRow
            label="静止悬浮"
            value={cfg?.cursorFloat ?? "default"}
            keys={CUA_CURSOR_TOGGLE_MODES}
            labels={CUA_TOGGLE_LABELS}
            disabled={disabled}
            onChange={(cursorFloat) =>
              void onUpdateDriverConfig({ cursorFloat })
            }
          />
          <ConfigSelectRow
            label="光标光晕"
            value={cfg?.cursorHalo ?? "default"}
            keys={CUA_CURSOR_TOGGLE_MODES}
            labels={CUA_TOGGLE_LABELS}
            disabled={disabled}
            onChange={(cursorHalo) => void onUpdateDriverConfig({ cursorHalo })}
          />
          <ConfigSelectRow
            label="移动转向"
            value={cfg?.cursorRotate ?? "default"}
            keys={CUA_CURSOR_ROTATE_MODES}
            labels={CUA_ROTATE_LABELS}
            disabled={disabled}
            onChange={(cursorRotate) =>
              void onUpdateDriverConfig({ cursorRotate })
            }
          />
          {CUA_CURSOR_EFFECT_NAMES.map((effect) => (
            <ConfigSelectRow
              key={effect}
              label={CUA_EFFECT_LABELS[effect]}
              value={cfg?.cursorEffects?.[effect] ?? "default"}
              keys={CUA_CURSOR_TOGGLE_MODES}
              labels={CUA_TOGGLE_LABELS}
              disabled={disabled}
              onChange={(nextValue) =>
                void onUpdateDriverConfig({
                  cursorEffects: { [effect]: nextValue },
                })
              }
            />
          ))}
          <SettingsRow
            label="重置光标动效"
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void onUpdateDriverConfig({ resetCursorMotion: true })
                }
              >
                恢复默认动效
              </Button>
            }
          />
        </SettingsGroupCard>
      </div>

      <form
        className="space-y-2.5"
        onSubmit={(event) => void handleSaveDriverNumerics(event)}
      >
        <SettingsSubheading>视觉采集与窗口遍历</SettingsSubheading>
        <SettingsGroupCard>
          {numericFields.map((field) => (
            <SettingsRow
              key={field.key}
              label={field.label}
              control={
                <input
                  aria-label={field.label}
                  type="number"
                  min={field.min}
                  max={field.max}
                  value={field.value}
                  placeholder={field.placeholder}
                  disabled={disabled}
                  onChange={(e) =>
                    setNumericInputs((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  className="h-8 w-36 rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
                />
              }
            />
          ))}
          <SettingsRow
            controlLayout="wide"
            label="保存驱动参数"
            control={
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    forceSyncNumericsRef.current = true;
                    void onUpdateDriverConfig({ resetDefaults: true }).catch(
                      () => {
                        forceSyncNumericsRef.current = false;
                      },
                    );
                  }}
                >
                  恢复全部默认
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={disabled || Boolean(driverNumericValidationError)}
                >
                  保存参数
                </Button>
              </div>
            }
            detail={
              driverNumericValidationError ||
              driverNumericError ||
              driverNumericFeedback ? (
                <div
                  className={`text-ui-xs ${
                    driverNumericValidationError || driverNumericError
                      ? "text-destructive"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {driverNumericValidationError ??
                    driverNumericError ??
                    driverNumericFeedback}
                </div>
              ) : undefined
            }
          />
        </SettingsGroupCard>
      </form>

      <ComputerUseGovernanceCard />
    </div>
  );
}
