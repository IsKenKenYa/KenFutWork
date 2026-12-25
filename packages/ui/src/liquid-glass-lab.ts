"use client";

/**
 * KenFut DesignSystem 液态玻璃全量组件入口（@kenfutwork/ui/liquid-glass-lab）。
 *
 * 完整导出上游 `bilalgursen/liquid-glass` v4.0.0 原版全部组件与控制器，
 * 供 `/design-system` 预览实验室与高级业务场景按需懒加载，并与核心入口共享同一引擎实例。
 */

export {
  Checkbox as GlassCheckbox,
  type CheckboxProps as GlassCheckboxProps,
} from "./liquid-glass/controls/Checkbox";
export {
  RangeSlider,
  RangeSlider as GlassRangeSlider,
  type RangeSliderProps,
} from "./liquid-glass/controls/RangeSlider";
export {
  Switch as GlassSwitch,
  type SwitchProps as GlassSwitchProps,
} from "./liquid-glass/controls/Switch";
export {
  createAccordionController,
  GlassAccordion,
  GlassAccordionClose,
  GlassAccordionContent,
  type GlassAccordionContentProps,
  type GlassAccordionControlProps,
  GlassAccordionItem,
  type GlassAccordionItemProps,
  GlassAccordionList,
  type GlassAccordionListProps,
  GlassAccordionNext,
  GlassAccordionPrevious,
  type GlassAccordionProps,
  GlassAccordionTrigger,
  type GlassAccordionTriggerProps,
} from "./liquid-glass/glass-accordion";
export {
  DATE_REEL,
  GlassDateReel,
  type GlassDateReelMode,
  type GlassDateReelProps,
} from "./liquid-glass/glass-date-reel";
export {
  createAlertDialogController,
  createConfirm,
  createDialogController,
  GlassDialog,
  GlassDialogClose,
  type GlassDialogCloseProps,
  GlassDialogContent,
  type GlassDialogContentProps,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  type GlassDialogProps,
  GlassDialogTitle,
  GlassDialogTrigger,
  type GlassDialogTriggerProps,
} from "./liquid-glass/glass-dialog";
export {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  type GlassDropdownMenuContentProps,
  GlassDropdownMenuItem,
  type GlassDropdownMenuItemProps,
  type GlassDropdownMenuProps,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
  type GlassDropdownMenuTriggerProps,
} from "./liquid-glass/glass-dropdown-menu";
export {
  GlassInput,
  GlassInputError,
  type GlassInputErrorProps,
  type GlassInputProps,
  type GlassInputSize,
  INPUT_ERROR,
  INPUT_SHAKE,
} from "./liquid-glass/glass-input";
export {
  GlassMenu,
  GlassMenuCheckboxItem,
  type GlassMenuCheckboxItemProps,
  GlassMenuContent,
  type GlassMenuContentProps,
  GlassMenuGroup,
  GlassMenuItem,
  type GlassMenuItemProps,
  GlassMenuLabel,
  type GlassMenuProps,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  type GlassMenuRadioItemProps,
  GlassMenuSeparator,
  GlassMenuShortcut,
  GlassMenuSub,
  GlassMenuSubContent,
  GlassMenuSubTrigger,
  type GlassMenuSubTriggerProps,
  GlassMenuTrigger,
  type GlassMenuTriggerProps,
} from "./liquid-glass/glass-menu";
export {
  GlassPopover,
  GlassPopoverClose,
  type GlassPopoverCloseProps,
  GlassPopoverContent,
  type GlassPopoverContentProps,
  GlassPopoverDescription,
  type GlassPopoverProps,
  GlassPopoverTitle,
  GlassPopoverTrigger,
  type GlassPopoverTriggerProps,
} from "./liquid-glass/glass-popover";
export {
  GlassSearch,
  type GlassSearchItem,
  type GlassSearchLayer,
  type GlassSearchProps,
  SEARCH,
  SEARCH_QUICK,
} from "./liquid-glass/glass-search";
export {
  GlassSelect,
  type GlassSelectOption,
  type GlassSelectProps,
} from "./liquid-glass/glass-select";
export {
  DEFAULT_SURFACE,
  type GlassLook,
} from "./liquid-glass/glass-surface";
export {
  pullPage,
  SWEEP,
  SWEEP_CSS,
  type SweepFrom,
  type SweepLook,
  type SweepOptions,
  type SweepWave,
  sweepFrom,
  sweepPage,
  warmSweep,
} from "./liquid-glass/glass-sweep";
export {
  GlassTabBar,
  type GlassTabBarItem,
  type GlassTabBarLens,
  GlassTabBarPanel,
  type GlassTabBarProps,
} from "./liquid-glass/glass-tab-bar";
export {
  ARRIVE,
  createToaster,
  GlassToast,
  GlassToastAction,
  GlassToastClose,
  GlassToastDescription,
  GlassToaster,
  type GlassToasterProps,
  type GlassToastProps,
  GlassToastTitle,
  HAZE,
  LEAVE,
  toast,
} from "./liquid-glass/glass-toast";
export * from "./liquid-glass/index";
