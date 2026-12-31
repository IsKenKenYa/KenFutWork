import { Input } from "@kenfutwork/ui";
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
import { ComputerUseGovernanceCard } from "./ComputerUseGovernanceCard";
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
} from "./cuaDriverConfig";

interface ComputerUseConfigCardsProps {
  isMacDesktop: boolean;
  isWindowsDesktop: boolean;
  driverConfig: CuaDriverConfig | null;
  driverAvailable: boolean;
  driverSaving: boolean;
  driverError: string | null;
  onUpdateDriverConfig: (
    patch: CuaDriverConfigPatch,
  ) => Promise<CuaDriverConfig | undefined>;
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
  const dirtyNumericsRef = useRef(new Set<DriverNumericKey>());
  const serverNumericValues = useMemo(
    () =>
      cfg ? formatDriverNumericInputs(cfg) : DEFAULT_DRIVER_NUMERIC_INPUTS,
    [cfg],
  );

  useEffect(() => {
    if (!cfg) return;
    const dirty = dirtyNumericsRef.current;
    setNumericInputs((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const key of Object.keys(
        serverNumericValues,
      ) as DriverNumericKey[]) {
        if (!dirty.has(key) && next[key] !== serverNumericValues[key]) {
          next[key] = serverNumericValues[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [cfg, serverNumericValues]);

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

  const syncNumericState = (next: DriverNumericInputs) => {
    dirtyNumericsRef.current.clear();
    setNumericInputs(next);
  };

  const handleSaveDriverNumerics = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!driverAvailable || driverNumericValidationError || driverSaving)
      return;
    setDriverNumericFeedback(null);
    setDriverNumericError(null);
    const trimmedMaxDim = numericInputs.maxImageDimension.trim();
    try {
      const saved = await onUpdateDriverConfig({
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
      const syncedAfterSave = saved
        ? formatDriverNumericInputs(saved)
        : {
            maxImageDimension: trimmedMaxDim,
            maxElements: numericInputs.maxElements.trim(),
            maxDepth: numericInputs.maxDepth.trim(),
            keepDisplayAwakeSec: isMacDesktop
              ? numericInputs.keepDisplayAwakeSec.trim()
              : serverNumericValues.keepDisplayAwakeSec,
          };
      syncNumericState(syncedAfterSave);
      setDriverNumericFeedback("驱动数值参数已生效");
    } catch (error) {
      setDriverNumericError(
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const patchConfig = (patch: CuaDriverConfigPatch) => {
    void onUpdateDriverConfig(patch).catch(() => {});
  };

  const renderSelectRow = <T extends string>(
    label: string,
    value: T,
    keys: readonly T[],
    labels: Record<T, string>,
    onChange: (value: T) => void,
  ) => (
    <SettingsRow
      key={label}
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

  const renderSwitchRow = (
    label: string,
    checked: boolean,
    onCheckedChange: (checked: boolean) => void,
  ) => (
    <SettingsRow
      label={label}
      control={
        <Switch
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      }
    />
  );

  const cursorOverlayLabel = intl.formatMessage({
    id: "settings.computerUse.cursorOverlay.label",
  });
  const numericStatusMessage =
    driverNumericValidationError ?? driverNumericError ?? driverNumericFeedback;
  const numericStatusIsError = Boolean(
    driverNumericValidationError || driverNumericError,
  );

  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <SettingsSubheading>执行引擎与投递策略</SettingsSubheading>
        <SettingsGroupCard>
          {renderSelectRow(
            "默认输入投递方式",
            cfg?.defaultDeliveryMode ?? "background",
            CUA_DELIVERY_MODES,
            CUA_DELIVERY_LABELS,
            (defaultDeliveryMode) => patchConfig({ defaultDeliveryMode }),
          )}
          {renderSelectRow(
            "快路径保护 (Fast Path)",
            cfg?.fastPath ?? "off",
            CUA_FAST_PATH_MODES,
            CUA_FAST_PATH_LABELS,
            (fastPath) => patchConfig({ fastPath }),
          )}
          {isMacDesktop ? (
            <>
              {renderSwitchRow(
                "后台按键焦点保护",
                cfg?.keyFocusGuardEnabled ?? true,
                (keyFocusGuardEnabled) => patchConfig({ keyFocusGuardEnabled }),
              )}
              {renderSwitchRow(
                "允许 screencapture 兜底",
                cfg?.allowScreencaptureFallback ?? false,
                (allowScreencaptureFallback) =>
                  patchConfig({ allowScreencaptureFallback }),
              )}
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
          {renderSwitchRow(
            cursorOverlayLabel,
            cfg?.overlayEnabled ?? true,
            (overlayEnabled) => patchConfig({ overlayEnabled }),
          )}
          {renderSelectRow(
            "光标徽标显示",
            cfg?.cursorBadges ?? "minimal",
            CUA_CURSOR_BADGE_MODES,
            CUA_BADGE_LABELS,
            (cursorBadges) => patchConfig({ cursorBadges }),
          )}
          {renderSelectRow(
            "移动轨迹风格",
            cfg?.cursorMotionStyle ?? "default",
            CUA_CURSOR_MOTION_STYLES,
            CUA_MOTION_STYLE_LABELS,
            (cursorMotionStyle) => patchConfig({ cursorMotionStyle }),
          )}
          {renderSelectRow(
            "移动节奏曲线",
            cfg?.cursorMotionTiming ?? "default",
            CUA_CURSOR_MOTION_TIMINGS,
            CUA_MOTION_TIMING_LABELS,
            (cursorMotionTiming) => patchConfig({ cursorMotionTiming }),
          )}
          {renderSelectRow(
            "静止悬浮",
            cfg?.cursorFloat ?? "default",
            CUA_CURSOR_TOGGLE_MODES,
            CUA_TOGGLE_LABELS,
            (cursorFloat) => patchConfig({ cursorFloat }),
          )}
          {renderSelectRow(
            "光标光晕",
            cfg?.cursorHalo ?? "default",
            CUA_CURSOR_TOGGLE_MODES,
            CUA_TOGGLE_LABELS,
            (cursorHalo) => patchConfig({ cursorHalo }),
          )}
          {renderSelectRow(
            "移动转向",
            cfg?.cursorRotate ?? "default",
            CUA_CURSOR_ROTATE_MODES,
            CUA_ROTATE_LABELS,
            (cursorRotate) => patchConfig({ cursorRotate }),
          )}
          {CUA_CURSOR_EFFECT_NAMES.map((effect) =>
            renderSelectRow(
              CUA_EFFECT_LABELS[effect],
              cfg?.cursorEffects?.[effect] ?? "default",
              CUA_CURSOR_TOGGLE_MODES,
              CUA_TOGGLE_LABELS,
              (val) => patchConfig({ cursorEffects: { [effect]: val } }),
            ),
          )}
          <SettingsRow
            label="重置光标动效"
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => patchConfig({ resetCursorMotion: true })}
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
                <Input
                  unstyled
                  aria-label={field.label}
                  type="number"
                  min={field.min}
                  max={field.max}
                  value={field.value}
                  placeholder={field.placeholder}
                  disabled={disabled}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    if (nextValue === serverNumericValues[field.key]) {
                      dirtyNumericsRef.current.delete(field.key);
                    } else {
                      dirtyNumericsRef.current.add(field.key);
                    }
                    setNumericInputs((prev) => ({
                      ...prev,
                      [field.key]: nextValue,
                    }));
                  }}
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
                    void onUpdateDriverConfig({ resetDefaults: true })
                      .then((reset) => {
                        if (reset) {
                          syncNumericState(formatDriverNumericInputs(reset));
                        }
                      })
                      .catch(() => {});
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
              numericStatusMessage ? (
                <div
                  className={`text-ui-xs ${
                    numericStatusIsError
                      ? "text-destructive"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {numericStatusMessage}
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
