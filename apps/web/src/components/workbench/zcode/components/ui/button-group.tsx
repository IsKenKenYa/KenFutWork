import { useThemeComponents } from "@kenfutwork/ui";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { cn } from "../lib/utils";
import { Button } from "./button";
import { Separator } from "./separator";

const buttonGroupVariants = cva(
  "flex w-fit items-stretch *:focus-visible:relative *:focus-visible:z-10 has-[>[data-slot=button-group]]:gap-2 has-[select[aria-hidden=true]:last-child]:[&>[data-slot=select-trigger]:last-of-type]:rounded-r-md [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1",
  {
    variants: {
      orientation: {
        horizontal:
          "[&>*:not(:first-child)]:rounded-l-none [&>*:not(:first-child)]:border-l-0 [&>*:not(:last-child)]:rounded-r-none [&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-md!",
        vertical:
          "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:first-child)]:border-t-0 [&>*:not(:last-child)]:rounded-b-none [&>[data-slot]:not(:has(~[data-slot]))]:rounded-b-md!",
      },
    },
    defaultVariants: {
      orientation: "horizontal",
    },
  },
);

export function InlineButtonGroup({ label, children }: { label: string; children: React.ReactNode }) {
  const { Group } = useThemeComponents();
  if (!Group) return <>{children}</>;
  return (
    <Group
      aria-label={label}
      className="h-9 gap-0.5 px-1 [app-region:no-drag] [&_button]:size-7 [&_button]:rounded-full"
    >
      {children}
    </Group>
  );
}

function ButtonGroup({
  className,
  classicClassName,
  orientation,
  size = "sm",
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof buttonGroupVariants> & {
    size?: "sm" | "md" | "lg";
    /** 仅经典主题使用的外壳样式，主题组件不会接收这组类名。 */
    classicClassName?: string;
  }) {
  const theme = useThemeComponents();
  const Root = theme.ButtonGroup?.Root;
  if (Root) return (
    <Root
      data-slot="button-group"
      orientation={orientation ?? "horizontal"}
      size={size}
      className={className}
      {...props}
    />
  );
  return (
    <div
      role="group"
      data-slot="button-group"
      data-orientation={orientation}
      className={cn(classicClassName ?? buttonGroupVariants({ orientation }), className)}
      {...props}
    />
  );
}

function ButtonGroupItem({
  className,
  asChild = false,
  variant = "ghost",
  size = "sm",
  reveal,
  classicClassName,
  ...props
}: React.ComponentProps<typeof Button> & {
  reveal?: string;
  classicClassName?: string;
}) {
  const theme = useThemeComponents();
  const Item = theme.ButtonGroup?.Item;
  if (Item) {
    return (
      <Item
        asChild={asChild}
        {...(reveal === undefined ? {} : { reveal })}
        className={className}
        {...props}
      />
    );
  }
  if (variant === null) return <button className={cn(className, classicClassName)} {...props} />;
  return (
    <Button
      asChild={asChild}
      variant={variant}
      size={size}
      className={cn(className, classicClassName)}
      {...props}
    />
  );
}

function ButtonGroupText({
  className,
  classicClassName,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & {
  asChild?: boolean;
  classicClassName?: string;
}) {
  const theme = useThemeComponents();
  const Text = theme.ButtonGroup?.Text;
  if (Text && !asChild) {
    return <Text className={className} {...props} />;
  }
  const Comp = asChild ? Slot.Root : "div";

  return (
    <Comp
      className={cn(
        classicClassName ?? "flex items-center gap-2 rounded-md border bg-muted px-2.5 text-ui-base/relaxed font-medium [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function ButtonGroupSeparator({
  className,
  classicClassName,
  orientation = "vertical",
  themeOnly = false,
  ...props
}: React.ComponentProps<typeof Separator> & { themeOnly?: boolean; classicClassName?: string }) {
  const theme = useThemeComponents();
  const GroupSeparator = theme.ButtonGroup?.Separator;
  if (GroupSeparator) return <GroupSeparator className={className} />;
  if (themeOnly) return null;
  if (classicClassName) return <div className={cn(className, classicClassName)} />;
  return (
    <Separator
      data-slot="button-group-separator"
      orientation={orientation}
      className={cn(
        "relative self-stretch bg-input data-horizontal:mx-px data-horizontal:w-auto data-vertical:my-px data-vertical:h-auto",
        className,
      )}
      {...props}
    />
  );
}

export {
  ButtonGroup,
  ButtonGroupItem,
  ButtonGroupSeparator,
  ButtonGroupText,
  buttonGroupVariants,
};
