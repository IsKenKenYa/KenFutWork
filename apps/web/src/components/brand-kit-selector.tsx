"use client";

import type { BrandKitSummary } from "@kenfutwork/shared";
import { useGlass } from "@kenfutwork/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { Check, ChevronDown, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
  const glass = useGlass();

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
    <DropdownMenu glassBehavior="grow" open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        disabled={updating}
        className={
          glass
            ? "h-9! shrink-0 gap-1.5 px-3! text-xs! font-medium"
            : "flex h-8 items-center gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-3 text-sm text-foreground shadow-[var(--kfc-shadow-float)] transition-colors hover:bg-accent disabled:opacity-50"
        }
      >
        <span
          className={
            glass ? "max-w-[112px] truncate" : "max-w-[120px] truncate"
          }
        >
          {label}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={glass ? 8 : 6}
        className="min-w-[180px]"
      >
        <DropdownMenuItem onSelect={() => void handleSelect(null)}>
          <span className="size-4 shrink-0">
            {currentBrandKitId === null && <Check className="size-4" />}
          </span>
          无
        </DropdownMenuItem>
        {kits.map((kit) => (
          <DropdownMenuItem
            key={kit.id}
            onSelect={() => void handleSelect(kit.id)}
          >
            <span className="size-4 shrink-0">
              {kit.id === currentBrandKitId && <Check className="size-4" />}
            </span>
            <span className="truncate">{kit.name}</span>
          </DropdownMenuItem>
        ))}
        {kits.length === 0 && (
          <DropdownMenuLabel>暂无品牌套件</DropdownMenuLabel>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            if (onManage) onManage();
            else window.location.assign("/brand-kit");
          }}
        >
          <Settings2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span>管理品牌套件…</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
