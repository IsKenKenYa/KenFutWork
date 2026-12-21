import {
  harnessProviderListResponseSchema,
  instanceSettingsSchema,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { surfaceFetch } from "@zui/host/surfaceApi.js";
import { Bot, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * Composer 智能体切换：读取实例级 Harness 清单（含插件贡献的多 Bot，如 MausBot），
 * 选择后写回 `defaultHarnessId`；切换只影响后续 Run，与设置页「执行引擎」同一事实源。
 * 没有额外智能体且当前为内置引擎时不渲染，不改变默认输入区布局。
 */
interface HarnessChoice {
  id: string;
  displayName: string;
}

export function ComposerAgentControl({ disabled }: { disabled: boolean }) {
  const [providers, setProviders] = useState<HarnessChoice[]>([]);
  const [currentId, setCurrentId] = useState("first-party");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const [providersRes, settingsRes] = await Promise.all([
        surfaceFetch("/api/instance/harness-providers"),
        surfaceFetch("/api/instance/settings"),
      ]);
      if (providersRes.ok) {
        const parsed = harnessProviderListResponseSchema.safeParse(
          await providersRes.json(),
        );
        if (parsed.success) {
          setProviders(
            parsed.data.providers.map((provider) => ({
              id: provider.id,
              displayName: provider.displayName,
            })),
          );
        }
      }
      if (settingsRes.ok) {
        const body = (await settingsRes.json()) as { settings?: unknown };
        const parsed = instanceSettingsSchema.safeParse(body.settings);
        if (parsed.success) setCurrentId(parsed.data.defaultHarnessId);
      }
    } catch {
      // 读取失败不阻断 composer；保持隐藏状态
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selectAgent = useCallback(
    async (next: string) => {
      if (!next || next === currentId || saving) return;
      setSaving(true);
      setFailed(false);
      try {
        const response = await surfaceFetch("/api/instance/settings", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ defaultHarnessId: next }),
        });
        if (!response.ok) throw new Error("save failed");
        const body = (await response.json()) as { settings?: unknown };
        const parsed = instanceSettingsSchema.safeParse(body.settings);
        setCurrentId(parsed.success ? parsed.data.defaultHarnessId : next);
      } catch {
        setFailed(true);
      } finally {
        setSaving(false);
      }
    },
    [currentId, saving],
  );

  const selectedLabel = useMemo(() => {
    const found = providers.find((provider) => provider.id === currentId);
    if (found) return found.displayName;
    if (currentId.startsWith("mausbot:")) return "MausBot 未连接";
    return currentId;
  }, [currentId, providers]);

  if (!loaded) return null;
  if (providers.length <= 1 && currentId === "first-party") return null;
  const currentMissing = !providers.some(
    (provider) => provider.id === currentId,
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || saving}
          aria-label="智能体"
          title={failed ? "保存失败" : "智能体"}
          data-testid="composer-agent-trigger"
          className="h-7 min-w-0 max-w-48 gap-1 rounded-lg px-2 text-ui-base"
        >
          <Bot className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{selectedLabel}</span>
          <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" sideOffset={4} className="w-64">
        <div className="px-2 pb-1 pt-1 text-ui-sm text-foreground-subtle">
          智能体
        </div>
        <DropdownMenuRadioGroup
          value={currentId}
          onValueChange={(next) => void selectAgent(next)}
          aria-label="智能体"
        >
          {providers.map((provider) => (
            <DropdownMenuRadioItem
              key={provider.id}
              value={provider.id}
              disabled={saving}
              className="min-h-9 px-2"
            >
              <span className="min-w-0 truncate">{provider.displayName}</span>
            </DropdownMenuRadioItem>
          ))}
          {currentMissing ? (
            <DropdownMenuRadioItem
              value={currentId}
              disabled
              className="min-h-9 px-2"
            >
              <span className="min-w-0 truncate">{selectedLabel}</span>
            </DropdownMenuRadioItem>
          ) : null}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
