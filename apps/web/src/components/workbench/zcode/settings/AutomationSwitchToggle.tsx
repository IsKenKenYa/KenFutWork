import { Switch } from "@kenfutwork/ui";
import { cn } from "@zui/components/lib/utils.js";

interface AutomationSwitchToggleProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  ariaLabel: string;
  color?: "green" | "blue";
  size?: "default" | "sm";
}

// 统一委托给 @kenfutwork/ui Switch，保持多主题（含液态玻璃）与 WCAG 描边对比度一致。
export function AutomationSwitchToggle({
  checked,
  onChange,
  ariaLabel,
  color = "green",
  size = "default",
}: AutomationSwitchToggleProps) {
  return (
    <Switch
      checked={checked}
      onCheckedChange={onChange}
      aria-label={ariaLabel}
      data-testid="automation-switch-toggle"
      className={cn(
        color === "green" && "data-[state=checked]:bg-success",
        size === "sm" && "scale-90",
      )}
    />
  );
}
