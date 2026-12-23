import { Tabs, TabsList, TabsTrigger } from "@zui/components/ui/tabs.js";

interface SettingsSegmentedTabItem<TValue extends string> {
  label: string;
  value: TValue;
}

/** 设置详情页共用的紧凑分段切换，避免相同层级出现多套 Tabs 视觉。 */
export function SettingsSegmentedTabs<TValue extends string>({
  items,
  value,
  onValueChange,
}: {
  items: readonly SettingsSegmentedTabItem<TValue>[];
  value: TValue;
  onValueChange: (value: TValue) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(nextValue) => onValueChange(nextValue as TValue)}
      className="min-w-0 max-w-full gap-0"
    >
      <TabsList className="flex max-w-full flex-wrap rounded-2xl bg-surface p-0.5 group-data-horizontal/tabs:h-auto">
        {items.map((item) => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            className="h-auto min-h-7 flex-none rounded-full border-transparent bg-transparent px-2.5 text-ui-base font-medium leading-snug text-foreground-subtle data-active:border-transparent data-active:bg-background data-active:text-foreground data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-background"
          >
            {item.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
