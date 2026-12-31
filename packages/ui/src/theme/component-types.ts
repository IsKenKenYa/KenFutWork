import type * as Accordion from "@ui-sdk/react/accordion";
import type * as Menu from "@ui-sdk/react/menu";
import type * as Popover from "@ui-sdk/react/popover";
import type { SelectContent, SelectProps } from "@ui-sdk/react/select";
import type {
  createToaster,
  ToastRegionProps,
  toast,
} from "@ui-sdk/react/toast";
import type { Checkbox, Popover as RadixPopover, Switch } from "radix-ui";
import type {
  ComponentProps,
  ComponentType,
  ElementType,
  ReactElement,
  ReactNode,
  Ref,
} from "react";
import type { SegmentedControlOption } from "../primitives/actions.js";
import type { RangeInputProps } from "../primitives/fields.js";

// 工作台提供内容和操作，组件包负责布局、动画与材质。
type Part<T extends ElementType, Extra = unknown> = ComponentType<
  Omit<ComponentProps<T>, "children" | "className" | "render" | keyof Extra> & {
    children?: ReactNode;
    className?: string;
  } & Extra
>;

type ThemeSelect = {
  triggerClassName?: string;
  Root: ComponentType<SelectProps<string>>;
  Trigger: ComponentType<ComponentProps<"button"> & { indicator?: ReactNode }>;
  Content: ComponentType<
    ComponentProps<"div"> &
      Pick<
        ComponentProps<typeof SelectContent>,
        "align" | "side" | "alignOffset" | "collisionPadding"
      >
  >;
  List: ComponentType<{ children: ReactNode }>;
  Value: ComponentType<
    Omit<ComponentProps<"span">, "placeholder"> & { placeholder?: ReactNode }
  >;
  Item: ComponentType<
    ComponentProps<"div"> & {
      value: string;
      label?: string | undefined;
      disabled?: boolean | undefined;
    }
  >;
  Group: ComponentType<ComponentProps<"div">>;
  Label: ComponentType<ComponentProps<"div">>;
  Separator: ComponentType<ComponentProps<"div">>;
};

type ThemeMenu = {
  compactItem?: string;
  toolbar?: { icon: string; button: string; offset: number };
  Root: ComponentType<ComponentProps<typeof Menu.Menu>>;
  Trigger: Part<typeof Menu.MenuTrigger, { asChild?: boolean }>;
  Content: Part<typeof Menu.MenuContent>;
  Item: Part<typeof Menu.MenuItem>;
  Group: Part<typeof Menu.MenuGroup>;
  Label: Part<typeof Menu.MenuGroupLabel>;
  CheckboxItem: Part<typeof Menu.MenuCheckboxItem>;
  RadioGroup: Part<typeof Menu.MenuRadioGroup>;
  RadioItem: Part<typeof Menu.MenuRadioItem>;
  Separator: Part<typeof Menu.MenuSeparator>;
  Shortcut: Part<typeof Menu.MenuShortcut>;
  Sub: ComponentType<ComponentProps<typeof Menu.MenuSub>>;
  SubContent: Part<typeof Menu.MenuSubContent>;
  SubTrigger: Part<typeof Menu.MenuSubTrigger>;
};

type ThemeSearch = {
  layers: {
    value: string;
    label: string;
    icon: ReactNode;
    items?: {
      value: string;
      label: string;
      description?: string;
      icon?: ReactNode;
      keywords?: string[];
      disabled?: boolean;
      onSelect: () => void;
    }[];
  }[];
  label: string;
  placeholder?: string;
  inputRef?: Ref<HTMLInputElement>;
  query: string;
  onQueryChange: (query: string) => void;
  layer: string | null;
  onLayerChange: (layer: string | null) => void;
  loading?: boolean;
  error?: string | null;
  filtered?: boolean;
  empty?: ReactNode;
  limit?: number;
  className?: string;
};

type Orientation = "horizontal" | "vertical";
type Size = "sm" | "md" | "lg";
type Panel = ComponentType<ComponentProps<"div">>;
type SurfaceProps = {
  className: string;
  [attribute: `data-${string}`]: string;
};

export type ThemeComponents = Partial<{
  Preview: ComponentType<{ scheme: "light" | "dark" }>;
  Button: ComponentType<
    ComponentProps<"button"> & {
      "data-variant"?: string | null;
      "data-size"?: string | null;
    }
  >;
  Input: ComponentType<
    Omit<ComponentProps<"input">, "size"> & {
      size?: "xs" | "sm" | "default" | "lg" | null | undefined;
      htmlSize?: number | undefined;
      start?: ReactNode;
      clearLabel?: string | undefined;
      clearTestId?: string | undefined;
      onClear?: (() => void) | undefined;
    }
  >;
  StatusBadge: ComponentType<ComponentProps<"span">>;
  Card: {
    Surface: Panel;
    content: SurfaceProps;
  };
  Group: Panel;
  FloatingCard: Panel;
  floatingTabs: { list: string; item: string; active: string };
  ButtonGroup: {
    Root: Part<"div", { orientation?: Orientation; size?: Size }>;
    Item: Part<"button", { asChild?: boolean; reveal?: string }>;
    Separator: ComponentType<{ className?: string }>;
    Text: Part<"span">;
  };
  Tabs: {
    Track: ComponentType<{
      value: string | null;
      orientation: Orientation;
    }>;
    highlight: ReactNode;
    list: SurfaceProps;
    trigger: string;
    navigation: string;
    navigationItem: string;
    document?: string;
    dragPreview?: string;
    sidebar?: string;
    toolbar?: string;
  };
  Menu: ThemeMenu;
  DropdownMenu: ThemeMenu;
  Popover: {
    Root: ComponentType<
      ComponentProps<typeof Popover.Popover> & { from?: "top" | "bottom" }
    >;
    Trigger: ComponentType<ComponentProps<typeof RadixPopover.Trigger>>;
    Content: Part<
      typeof Popover.PopoverContent,
      {
        side?: "top" | "bottom";
      }
    >;
  };
  Search: ComponentType<ThemeSearch>;
  Select: ThemeSelect;
  SegmentedControl: <T extends string>(props: {
    options: readonly SegmentedControlOption<T>[];
    value: T;
    onValueChange: (value: T) => void;
    "aria-label": string;
    size?: Size;
    className?: string;
  }) => ReactElement | null;
  panel: ReactNode;
  composer: {
    surface: SurfaceProps;
    decoration: ReactNode;
    headerClassName: string;
  };
  Switch: {
    Root: ComponentType<ComponentProps<typeof Switch.Root>>;
    Thumb: ComponentType<ComponentProps<"span">>;
  };
  Checkbox: {
    Root: ComponentType<ComponentProps<typeof Checkbox.Root>>;
    Indicator: ComponentType<ComponentProps<"span">>;
  };
  Slider: ComponentType<RangeInputProps>;
  Accordion: {
    Root: Part<typeof Accordion.Accordion>;
    Item: Part<typeof Accordion.AccordionItem>;
    Trigger: Part<typeof Accordion.AccordionTrigger>;
    Content: Part<typeof Accordion.AccordionPanel>;
  };
  Toast: {
    Toaster: ComponentType<
      Pick<ToastRegionProps, "toaster" | "side" | "align" | "aria-label"> & {
        labels?: { less?: string; clear?: string };
      }
    >;
    toast: typeof toast;
    createToaster: typeof createToaster;
  };
}>;
