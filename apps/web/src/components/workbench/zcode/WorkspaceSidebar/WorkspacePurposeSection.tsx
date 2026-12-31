import type { CSSProperties, ReactNode } from "react";
import { ChevronDown, ChevronRight, GripVertical } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@zui/components/ui/collapsible.js";
import { Button } from "@zui/components/ui/button.js";

export function WorkspacePurposeSection({
  title,
  open,
  onOpenChange,
  action,
  keepActionVisible = false,
  children,
  testId,
  sortableId,
  dragHandleLabel,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: ReactNode;
  /** 常显右侧主操作（如项目区 `+` 按钮），避免空态下必须悬停才能找到入口。 */
  keepActionVisible?: boolean;
  children: ReactNode;
  testId: string;
  sortableId: string;
  dragHandleLabel: string;
}) {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: sortableId });
  const style: CSSProperties = {
    transform: transform
      ? CSS.Transform.toString({ ...transform, scaleX: 1, scaleY: 1 })
      : undefined,
    transition,
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.85 : 1,
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      data-testid={testId}
      aria-label={title}
      className="group/purpose-section relative"
    >
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <div className="flex h-7 min-w-0 items-center">
          <CollapsibleTrigger asChild>
            {/* purpose 分组标题之前使用 13px，比同级“已置顶”更小。
                这里统一为 section title 的 text-ui-base，避免可折叠能力改变标题层级。 */}
            <Button
              bare
              type="button"
              className="flex h-7 min-w-0 flex-1 items-center gap-1 px-2.5 text-left text-ui-base font-medium text-foreground-subtlest outline-none transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
            >
              <span className="min-w-0 truncate">{title}</span>
              {open ? (
                <ChevronDown
                  aria-hidden="true"
                  data-purpose-section-chevron="expanded"
                  className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100"
                />
              ) : (
                <ChevronRight
                  aria-hidden="true"
                  data-purpose-section-chevron="collapsed"
                  className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100"
                />
              )}
            </Button>
          </CollapsibleTrigger>
          <div className="flex shrink-0 items-center pr-1.5">
            <Button
              bare
              ref={setActivatorNodeRef}
              type="button"
              aria-label={dragHandleLabel}
              data-purpose-section-drag-handle={sortableId}
              className="flex size-6 touch-none cursor-grab items-center justify-center rounded-md text-foreground-subtlest opacity-0 outline-none transition-opacity hover:bg-hover hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/30 group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 active:cursor-grabbing [@media(hover:none)]:opacity-100"
              {...attributes}
              {...listeners}
            >
              <GripVertical aria-hidden="true" className="size-3.5" />
            </Button>
            <div
              className={
                keepActionVisible
                  ? "flex items-center"
                  : "flex items-center opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100"
              }
            >
              {action}
            </div>
          </div>
        </div>
        <CollapsibleContent>{children}</CollapsibleContent>
      </Collapsible>
    </section>
  );
}
