import { useThemeComponents } from "@kenfutwork/ui";
import { Search, X } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";

export function SearchInput({
  className,
  clearLabel = "Clear search",
  clearTestId,
  containerClassName,
  onClear,
  ...props
}: ComponentProps<typeof Input> & {
  clearLabel?: string;
  clearTestId?: string;
  containerClassName?: string;
  onClear?: () => void;
}) {
  const canClear = Boolean(onClear && props.value && !props.disabled);
  const theme = useThemeComponents();
  if (theme.Input) {
    return (
      <theme.Input
        {...props}
        type="search"
        data-slot="input"
        start={<Search className="size-4" aria-hidden="true" />}
        className={cn("w-full min-w-0 [&_input::-webkit-search-cancel-button]:appearance-none", containerClassName, className)}
        clearLabel={clearLabel}
        clearTestId={clearTestId}
        onClear={onClear}
      />
    );
  }

  return (
    <div className={cn("relative", containerClassName)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle"
        aria-hidden="true"
      />
      <Input
        {...props}
        type="search"
        size="lg"
        className={cn(
          "h-9 rounded-xl pl-9 [&::-webkit-search-cancel-button]:appearance-none",
          canClear && "pr-9",
          className,
        )}
      />
      {canClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded-full text-foreground-subtle"
          aria-label={clearLabel}
          data-testid={clearTestId}
          onClick={onClear}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
