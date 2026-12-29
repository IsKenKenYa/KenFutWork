import { useThemeComponents } from "@kenfutwork/ui";
import type * as React from "react";
import { Accordion as AccordionPrimitive } from "radix-ui";

import { cn } from "../lib/utils";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";

export type AccordionProps = React.ComponentProps<typeof AccordionPrimitive.Root>;

function asItems(value: string | string[]) {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function Accordion({ className, children, ...props }: AccordionProps) {
  const Root = useThemeComponents().Accordion?.Root;
  if (Root) {
    return (
      <Root
        multiple={props.type === "multiple"}
        collapsible={props.type === "multiple" || !!props.collapsible}
        {...(props.value !== undefined && { value: asItems(props.value) })}
        {...(props.defaultValue !== undefined && { defaultValue: asItems(props.defaultValue) })}
        onValueChange={(next) => {
          if (props.type === "multiple") props.onValueChange?.(next);
          else props.onValueChange?.(next[0] ?? "");
        }}
        disabled={!!props.disabled}
        className={cn(className)}
      >
        {children}
      </Root>
    );
  }

  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn("flex w-full flex-col overflow-hidden rounded-md border", className)}
      {...props}
    >
      {children}
    </AccordionPrimitive.Root>
  );
}

function AccordionItem({
  className,
  value,
  disabled,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Item>) {
  const Item = useThemeComponents().Accordion?.Item;
  if (Item) {
    return (
      <Item value={value} disabled={!!disabled} className={cn(className)} {...props}>
        {children}
      </Item>
    );
  }

  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      value={value}
      {...(disabled !== undefined ? { disabled } : {})}
      className={cn("not-last:border-b data-open:bg-muted/50", className)}
      {...props}
    >
      {children}
    </AccordionPrimitive.Item>
  );
}

function AccordionTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Trigger>) {
  const Trigger = useThemeComponents().Accordion?.Trigger;
  if (Trigger) {
    const { value, ...trigger } = props;
    return (
      <Trigger className={cn(className)} {...trigger} value={value?.toString()}>
        {children}
      </Trigger>
    );
  }

  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group/accordion-trigger relative flex flex-1 items-start justify-between gap-6 border border-transparent p-2 text-left text-ui-base/relaxed font-medium transition-all outline-none hover:underline disabled:pointer-events-none disabled:opacity-50 **:data-[slot=accordion-trigger-icon]:ml-auto **:data-[slot=accordion-trigger-icon]:size-4 **:data-[slot=accordion-trigger-icon]:text-muted-foreground",
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDownIcon
          data-slot="accordion-trigger-icon"
          className="pointer-events-none shrink-0 group-aria-expanded/accordion-trigger:hidden"
        />
        <ChevronUpIcon
          data-slot="accordion-trigger-icon"
          className="pointer-events-none hidden shrink-0 group-aria-expanded/accordion-trigger:inline"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

function AccordionContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof AccordionPrimitive.Content>) {
  const Content = useThemeComponents().Accordion?.Content;
  if (Content) return <Content className={cn(className)} {...props}>{children}</Content>;

  return (
    <AccordionPrimitive.Content
      data-slot="accordion-content"
      className="overflow-hidden px-2 text-ui-base/relaxed data-open:animate-accordion-down data-closed:animate-accordion-up"
      {...props}
    >
      <div
        className={cn(
          "h-(--radix-accordion-content-height) pt-0 pb-4 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
          className,
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Content>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
