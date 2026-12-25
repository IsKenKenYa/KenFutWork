"use client";

import type { BrandKitSummary } from "@kenfutwork/shared";
import { Check, ChevronDown, Settings2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useLiquidGlassRuntime,
} from "@/components/ui";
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
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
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

  const handleManage = useCallback(() => {
    setOpen(false);
    if (onManage) {
      onManage();
      return;
    }
    const top = window.top ?? window;
    try {
      top.location.assign("/brand-kit");
    } catch {
      window.location.assign("/brand-kit");
    }
  }, [onManage]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={updating}
          className={
            liquidGlassActive
              ? "h-9 shrink-0 gap-1.5 rounded-full px-3 text-xs font-medium text-foreground"
              : "h-8 shrink-0 gap-1.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-[var(--kfc-shadow-float)] hover:bg-accent"
          }
        >
          <span className="max-w-[112px] truncate">{label}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        sideOffset={6}
        className="min-w-[180px]"
      >
        <DropdownMenuItem onSelect={() => void handleSelect(null)}>
          <span className="inline-flex size-4 shrink-0 items-center justify-center">
            {currentBrandKitId === null ? <Check className="size-3.5" /> : null}
          </span>
          <span>无</span>
        </DropdownMenuItem>

        {kits.map((kit) => (
          <DropdownMenuItem
            key={kit.id}
            onSelect={() => void handleSelect(kit.id)}
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center">
              {kit.id === currentBrandKitId ? (
                <Check className="size-3.5" />
              ) : null}
            </span>
            <span className="truncate">{kit.name}</span>
          </DropdownMenuItem>
        ))}

        {kits.length === 0 ? (
          <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
            暂无品牌套件
          </p>
        ) : null}

        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={handleManage}>
          <Settings2 className="size-3.5 shrink-0 text-muted-foreground" />
          <span>管理品牌套件…</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
