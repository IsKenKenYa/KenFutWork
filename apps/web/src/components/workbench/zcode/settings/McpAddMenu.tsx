import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { ChevronDown, Globe, Plus, Store } from "lucide-react";

/**
 * MCP 页的「添加」入口：新建 / 浏览市场 / 添加市场。
 * 宿主未接通 MCP 市场时不出现市场相关项。
 */
export function McpAddMenu({
  onCreate,
  onBrowseMarketplace,
  onAddMarketplace,
  createDisabled = false,
}: {
  onCreate: () => void;
  onBrowseMarketplace?: () => void;
  onAddMarketplace?: () => void;
  createDisabled?: boolean;
}) {
  const { intl } = useZCodeIntl();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="default" data-testid="mcp-add-trigger">
          {intl.formatMessage({ id: "settings.mcp.add" })}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="mcp-add-menu">
        <DropdownMenuItem
          data-testid="mcp-add-create"
          disabled={createDisabled}
          onSelect={onCreate}
        >
          <Plus className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.mcp.add.create" })}
        </DropdownMenuItem>
        {onBrowseMarketplace ? (
          <DropdownMenuItem
            data-testid="mcp-add-marketplace"
            onSelect={onBrowseMarketplace}
          >
            <Store className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.mcp.add.marketplace" })}
          </DropdownMenuItem>
        ) : null}
        {onAddMarketplace ? (
          <DropdownMenuItem
            data-testid="mcp-add-market-source"
            onSelect={onAddMarketplace}
          >
            <Globe className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.mcp.add.addMarketplace" })}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
