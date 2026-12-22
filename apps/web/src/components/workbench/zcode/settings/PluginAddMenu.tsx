import { ChevronDown, FileArchive, Globe, Link, Loader2, PackagePlus, Store } from "lucide-react";
import type { CreateTaskRequest } from "@zui/app-shell/types.js";
import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { usePluginCreator } from "@zui/hooks/usePluginCreator.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { TID_PLUGIN_STORE_BROWSE } from "@zcode/shared";

export function PluginAddMenu({
  onCreateTask,
  onBrowsePlugins,
  onInstallUrl,
  onInstallZip,
  onAddMarketplace,
  showCreate = true,
  testId,
  workspacePath,
  workspaceIdentity,
}: {
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onBrowsePlugins?: () => void;
  onInstallUrl?: () => void;
  onInstallZip?: () => void;
  onAddMarketplace: () => void;
  /** 插件市场页只负责安装，不提供「创建插件」。 */
  showCreate?: boolean;
  testId: string;
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}) {
  const { intl } = useZCodeIntl();
  const creator = usePluginCreator(onCreateTask, { workspacePath, workspaceIdentity });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="default" data-testid={testId}>
          {creator.busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {intl.formatMessage({ id: "pluginCreator.add" })}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="plugin-add-menu">
        {onBrowsePlugins ? (
          <DropdownMenuItem data-testid={TID_PLUGIN_STORE_BROWSE} onSelect={onBrowsePlugins}>
            <Store className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.browse" })}
          </DropdownMenuItem>
        ) : null}
        {showCreate ? (
          <DropdownMenuItem
            data-testid="plugin-create-menu-item"
            disabled={creator.busy || !creator.available}
            onSelect={() => void creator.create()}
          >
            <PackagePlus className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.create" })}
          </DropdownMenuItem>
        ) : null}
        {onInstallUrl ? (
          <DropdownMenuItem
            data-testid="plugin-store-install-url-menu-item"
            onSelect={onInstallUrl}
          >
            <Link className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.installFromUrl" })}
          </DropdownMenuItem>
        ) : null}
        {onInstallZip ? (
          <DropdownMenuItem
            data-testid="plugin-store-install-zip-menu-item"
            onSelect={onInstallZip}
          >
            <FileArchive className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.installFromZip" })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          data-testid="plugin-store-add-source-menu-item"
          onSelect={onAddMarketplace}
        >
          <Globe className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "pluginCreator.addMarketplace" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
