import * as React from "react";
import {
  Tabs as SharedTabs,
  TabsList as ThemeTabsList,
  TabsTrigger as ThemeTabsTrigger,
  useThemeComponents,
} from "@kenfutwork/ui";
import { cva, type VariantProps } from "class-variance-authority";
import { Tabs as TabsPrimitive } from "radix-ui";

import { cn } from "@zui/components/lib/utils.js";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <SharedTabs
      data-slot="tabs"
      orientation={orientation}
      data-orientation={orientation}
      className={cn("group/tabs flex flex-row gap-0 data-horizontal:flex-col", className)}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 rounded-none bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  const theme = useThemeComponents();
  if (theme.Tabs) {
    return (
      <ThemeTabsList
        variant={variant ?? "default"}
        className={cn(
          "group/tabs-list justify-center border-0 group-data-horizontal/tabs:h-8 group-data-vertical/tabs:flex-col",
          variant === "line" && "rounded-none bg-transparent",
          className,
        )}
        {...props}
      />
    );
  }
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const theme = useThemeComponents();
  const Trigger = theme.Tabs ? ThemeTabsTrigger : TabsPrimitive.Trigger;
  return (
    <Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] min-h-0 flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-ui-base font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-vertical/tabs:py-[calc(--spacing(1.25))] hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 text-ui-base outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };

/** 同一组选项在展开时显示文字，在收起时显示图标。 */
export function NavigationTabs<T extends string>({
  options, value, onValueChange, collapsed, ...aria
}: {
  options: readonly { id: T; label: string; icon: React.ReactNode }[];
  value: T;
  onValueChange: (value: T) => void;
  collapsed: boolean;
  "aria-label": string;
}) {
  const { Tabs: tabs } = useThemeComponents();
  const track = (
    <div
      role="radiogroup"
      {...aria}
      {...tabs?.list}
      className={cn(
        "flex",
        collapsed ? "flex-col items-center gap-1" : "items-stretch",
        tabs?.list.className,
        tabs?.navigation ?? (!collapsed && "border-y border-foreground/20"),
      )}
    >
      {tabs && <tabs.Track value={value} orientation={collapsed ? "vertical" : "horizontal"} />}
      {options.map(({ id, icon, label }) => (
        // biome-ignore lint/a11y/useSemanticElements: 保留两种布局的同一组单选按钮。
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          title={collapsed ? label : undefined}
          aria-label={collapsed ? label : undefined}
          data-active={value === id}
          onClick={() => onValueChange(id)}
          className={cn(
            collapsed
              ? "p-2"
              : "flex min-w-0 flex-1 items-center justify-center text-[13px] whitespace-nowrap text-foreground-subtle transition-colors hover:text-foreground",
            tabs?.navigationItem ??
              "rounded-md hover:bg-surface-hover data-[active=true]:bg-selected data-[active=true]:text-foreground",
            collapsed && !tabs && "data-[active=false]:text-foreground-subtle",
            !collapsed && (tabs ? "min-h-[32px] py-1 font-medium" : "min-h-[34px] py-1.5"),
          )}
        >
          {value === id && tabs?.highlight}
          {collapsed && !tabs ? icon : (
            <span className={cn(tabs && "relative z-20", collapsed ? "flex" : "truncate")}>
              {collapsed ? icon : label}
            </span>
          )}
        </button>
      ))}
    </div>
  );
  return collapsed ? track : <div className="px-2 pt-3 pb-1">{track}</div>;
}

export function TabSidebar({ className, ...props }: React.ComponentProps<"aside">) {
  const { Tabs: tabs } = useThemeComponents();
  return <aside className={cn("flex h-full flex-col", tabs?.sidebar ?? "overflow-hidden", className)} {...props} />;
}

export function TabToolbar({ className, ...props }: React.ComponentProps<"div">) {
  const { Tabs: tabs } = useThemeComponents();
  return <div className={cn(className, tabs?.toolbar)} {...props} />;
}

export function useDocumentTabClassName(dragPreview = false) {
  const { Tabs: tabs } = useThemeComponents();
  return dragPreview ? tabs?.dragPreview : (tabs?.document ?? "!rounded-lg data-active:!bg-selected data-active:text-foreground");
}

/** 经典标签栏的滑块跟随当前标签宽度，主题自带轨道时由主题负责移动。 */
export function SlidingTabsList({ value, children }: { value: string; children: React.ReactNode }) {
  const { Tabs: tabs } = useThemeComponents();
  const ref = React.useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = React.useState<React.CSSProperties>({ opacity: 0, width: 0 });
  React.useLayoutEffect(() => {
    const list = ref.current;
    if (!list || tabs) return;
    const active = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!active) return;
    const update = () => {
      const transform = `translateX(${active.offsetLeft}px)`;
      const width = active.offsetWidth;
      setIndicator((previous) => previous.transform === transform && previous.width === width
        ? previous : { opacity: 1, transform, width });
    };
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(list);
    for (const item of list.querySelectorAll('[role="tab"]')) observer?.observe(item);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [value, tabs]);
  return (
    <TabsList
      ref={ref}
      className={cn(
        "relative h-7 w-fit rounded-full p-0.5 group-data-horizontal/tabs:h-7",
        tabs ? "gap-0.5 overflow-visible" : "overflow-hidden bg-surface",
      )}
    >
      {!tabs && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0.5 left-0 rounded-full bg-background transition-[opacity,transform,width] duration-200 ease-out"
          style={indicator}
        />
      )}
      {children}
    </TabsList>
  );
}
