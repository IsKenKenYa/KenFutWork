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
import type { CreateTaskRequest } from "@zui/app-shell/types.js";
import {
  ChevronDown,
  FileArchive,
  Globe,
  Link,
  Loader2,
  Store,
  WandSparkles,
} from "lucide-react";

export function PluginAddMenu({
  onCreateTask,
  onBrowsePlugins,
  onInstallUrl,
  onInstallArchive,
  onAddMarketplace,
  testId,
  workspacePath,
  workspaceIdentity,
}: {
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onBrowsePlugins?: () => void;
  onInstallUrl?: () => void;
  onInstallArchive?: () => void;
  onAddMarketplace: () => void;
  testId: string;
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}) {
  const { intl } = useZCodeIntl();
  const creator = usePluginCreator(onCreateTask, { workspacePath, workspaceIdentity });
  return (
    <DropdownMenu glassBehavior="stretch">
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
        <DropdownMenuItem
          data-testid="plugin-create-menu-item"
          disabled={creator.busy || !creator.available}
          onSelect={() => void creator.create()}
        >
          <WandSparkles className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "pluginCreator.create" })}
        </DropdownMenuItem>
        {onInstallUrl ? (
          <DropdownMenuItem
            data-testid="plugin-install-url-menu-item"
            onSelect={onInstallUrl}
          >
            <Link className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.installFromUrl" })}
          </DropdownMenuItem>
        ) : null}
        {onInstallArchive ? (
          <DropdownMenuItem
            data-testid="plugin-install-archive-menu-item"
            onSelect={onInstallArchive}
          >
            <FileArchive className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "pluginCreator.installFromZip" })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          data-testid="plugin-add-marketplace-menu-item"
          onSelect={onAddMarketplace}
        >
          <Globe className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "pluginCreator.addMarketplace" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
