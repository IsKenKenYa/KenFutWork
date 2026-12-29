"use client";

import type { BrandKitSummary } from "@kenfutwork/shared";
import { Check, ChevronDown, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  ToolbarMenuContent,
  ToolbarMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fetchBrandKits } from "@/lib/brand-kit-api";
import { updateProject } from "@/lib/server-api";

interface BrandKitSelectorProps {
  accessToken: string | null;
  projectId: string;
  currentBrandKitId: string | null;
  onBrandKitChange: (kitId: string | null) => void;
  /** 「管理品牌套件…」的回调：由画布页开浮窗；不传则退化为导航到 /brand-kit。 */
  onManage?: (() => void) | undefined;
}

export function BrandKitSelector({
  accessToken,
  projectId,
  currentBrandKitId,
  onBrandKitChange,
  onManage,
}: BrandKitSelectorProps) {
  const [kits, setKits] = useState<BrandKitSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [updating, setUpdating] = useState(false);

  // Use a ref for accessToken to prevent tab-switch reload cascades.
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  // Fetch brand kits on mount
  useEffect(() => {
    let cancelled = false;
    fetchBrandKits(accessTokenRef.current)
      .then((res) => {
        if (!cancelled) setKits(res.brandKits);
      })
      .catch(() => {
        /* silently ignore – selector stays empty */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const currentKit = kits.find((k) => k.id === currentBrandKitId);
  const label = currentKit ? currentKit.name : "品牌套件: 无";

  const handleSelect = useCallback(
    async (kitId: string | null) => {
      if (kitId === currentBrandKitId) {
        setOpen(false);
        return;
      }
      setUpdating(true);
      try {
        await updateProject(accessTokenRef.current, projectId, {
          brand_kit_id: kitId,
        });
        onBrandKitChange(kitId);
      } catch {
        /* keep current state on failure */
      } finally {
        setUpdating(false);
        setOpen(false);
      }
    },
    [projectId, currentBrandKitId, onBrandKitChange],
  );

  return (
    <DropdownMenu presentation="grow" open={open} onOpenChange={setOpen}>
      <ToolbarMenuTrigger
        disabled={updating}
        className="flex h-8 items-center gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-3 text-sm text-foreground shadow-[var(--kfc-shadow-float)] transition-colors hover:bg-accent disabled:opacity-50"
      >
        <span className="max-w-[120px] truncate">{label}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </ToolbarMenuTrigger>
      <ToolbarMenuContent
        portalled={false}
        className="min-w-[180px]"
        surfaceClassName="min-w-[180px] rounded-[var(--kfc-radius)] border-[length:var(--kfc-border-width,1px)] border-border bg-popover p-1.5 text-popover-foreground shadow-[var(--kfc-shadow-float)] outline-ring/50!"
      >
        <DropdownMenuItem
          className="rounded-[var(--kfc-radius-sm)] px-3 py-2 text-center text-sm"
          onSelect={() => void handleSelect(null)}
        >
          <span className="size-4 shrink-0">
            {currentBrandKitId === null && <Check className="size-4" />}
          </span>
          无
        </DropdownMenuItem>
        {kits.map((kit) => (
          <DropdownMenuItem
            key={kit.id}
            className="rounded-[var(--kfc-radius-sm)] px-3 py-2 text-center text-sm"
            onSelect={() => void handleSelect(kit.id)}
          >
            <span className="size-4 shrink-0">
              {kit.id === currentBrandKitId && <Check className="size-4" />}
            </span>
            <span className="truncate">{kit.name}</span>
          </DropdownMenuItem>
        ))}
        {kits.length === 0 && (
          <DropdownMenuLabel className="px-3 py-2 text-sm font-normal text-muted-foreground">
            暂无品牌套件
          </DropdownMenuLabel>
        )}
        <DropdownMenuSeparator className="mx-0 bg-border" />
        <DropdownMenuItem
          className="rounded-[var(--kfc-radius-sm)] px-3 py-2 text-center text-sm"
          onSelect={() => {
            if (onManage) onManage();
            else window.location.assign("/brand-kit");
          }}
        >
          <Settings2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span>管理品牌套件…</span>
        </DropdownMenuItem>
      </ToolbarMenuContent>
    </DropdownMenu>
  );
}
