import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  ChevronDown,
  FileArchive,
  Globe,
  Link,
  Store,
  WandSparkles,
} from "lucide-react";

/**
 * 技能页的「添加」入口：浏览市场 / 从 Agent 创建 / 从 URL 导入 / 从压缩包导入 / 添加市场。
 * 宿主未接通技能市场时不传 `onBrowseMarketplace` / `onAddMarketplace`，市场相关项不出现。
 */
export function SkillAddMenu({
  onBrowseMarketplace,
  onAddMarketplace,
  onCreateWithAgent,
  onImportUrl,
  onImportZip,
  importDisabled = false,
  createDisabled = false,
}: {
  onBrowseMarketplace?: () => void;
  onAddMarketplace?: () => void;
  onCreateWithAgent: () => void;
  onImportUrl: () => void;
  onImportZip: () => void;
  importDisabled?: boolean;
  createDisabled?: boolean;
}) {
  const { intl } = useZCodeIntl();
  return (
    <DropdownMenu glassBehavior="stretch">
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="default" data-testid="skill-add-trigger">
          {intl.formatMessage({ id: "settings.skills.add" })}
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="skill-add-menu">
        {onBrowseMarketplace ? (
          <DropdownMenuItem
            data-testid="skill-add-marketplace"
            onSelect={onBrowseMarketplace}
          >
            <Store className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.skills.add.marketplace" })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          data-testid="skill-add-agent"
          disabled={createDisabled}
          onSelect={onCreateWithAgent}
        >
          <WandSparkles className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.skills.add.agent" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="skill-add-import-url"
          disabled={importDisabled}
          onSelect={onImportUrl}
        >
          <Link className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.skills.add.importUrl" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="skill-add-import-zip"
          disabled={importDisabled}
          onSelect={onImportZip}
        >
          <FileArchive className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.skills.add.importZip" })}
        </DropdownMenuItem>
        {onAddMarketplace ? (
          <DropdownMenuItem
            data-testid="skill-add-add-marketplace"
            onSelect={onAddMarketplace}
          >
            <Globe className="size-4" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.skills.add.addMarketplace" })}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
