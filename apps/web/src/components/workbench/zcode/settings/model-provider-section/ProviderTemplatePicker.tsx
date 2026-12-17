import type { ProviderSettingsView } from "@zcode/services";
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon, SparklesIcon } from "lucide-react";
import { resolveProviderTemplateName } from "@zcode/provider";
import { useMemo, useState, type ReactNode } from "react";
import {
  TID_MODEL_PROVIDER_TEMPLATE_BACK_BUTTON,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  TID_MODEL_PROVIDER_TEMPLATE_PICKER,
  testId,
} from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";
import { ControlHintTooltip } from "@zui/ControlHintTooltip.js";
import {
  parsePastedProviderConfig,
  type ParsedProviderConfig,
} from "@zui/host/providerPasteParser.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { logger } from "@zui/logger.js";
import { ProviderLogo } from "./ProviderLogo";
import { useProviderDetailFeedback } from "./ProviderDetailFeedback";

type ProviderTemplateCreate = (templateId: string) => Promise<void>;
type CustomProviderCreate = (label: string) => Promise<void>;
type PastedProviderCreate = (parsed: ParsedProviderConfig) => Promise<void>;

export function ProviderTemplatePicker({
  templates,
  onBack,
  onCreateFromTemplate,
  onCreateCustom,
  onCreateFromParsed,
  creating,
}: {
  templates: ProviderSettingsView["providerTemplates"];
  onBack: () => void;
  onCreateFromTemplate: ProviderTemplateCreate;
  onCreateCustom: CustomProviderCreate;
  onCreateFromParsed?: PastedProviderCreate;
  creating: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  const { dismissFeedback, showFeedback } = useProviderDetailFeedback();
  const [queryOrPaste, setQueryOrPaste] = useState("");
  const customLabel = intl.formatMessage({ id: "settings.modelProvider.newProviderName" });

  const parsedPaste = useMemo(
    () => parsePastedProviderConfig(queryOrPaste),
    [queryOrPaste],
  );
  const filterText = parsedPaste ? "" : queryOrPaste.trim().toLowerCase();

  const zhipuIds = ["bigmodel-api", "zai-api", "bigmodel-standard-api", "zai-standard-api"];
  const filteredTemplates = useMemo(() => {
    if (!filterText) return templates;
    return templates.filter((template) => {
      const name = resolveProviderTemplateName(template.templateId, template, locale).toLowerCase();
      return (
        name.includes(filterText) ||
        template.templateId.toLowerCase().includes(filterText) ||
        (template.config.api?.baseUrl ?? "").toLowerCase().includes(filterText)
      );
    });
  }, [filterText, locale, templates]);

  const groups = [
    {
      id: "zhipu",
      templates: zhipuIds.flatMap((id) =>
        filteredTemplates.filter((template) => template.templateId === id),
      ),
    },
    {
      id: "other",
      templates: filteredTemplates.filter((template) => !zhipuIds.includes(template.templateId)),
    },
  ] as const;

  const createWithFeedback = async (create: () => Promise<void>) => {
    const feedbackKey = "provider-template-create";
    dismissFeedback(feedbackKey);
    try {
      await create();
    } catch (error) {
      logger.error("[ProviderTemplatePicker] 创建供应商失败", error);
      const retry = () => void createWithFeedback(create);
      showFeedback({
        key: feedbackKey,
        state: "failure",
        message: intl.formatMessage({ id: "settings.modelProvider.templateCreateFailed" }),
        actionLabel: intl.formatMessage({ id: "settings.modelProvider.templateCreateRetry" }),
        onAction: retry,
        dismissible: true,
      });
    }
  };
  return (
    <section className="space-y-5" data-testid={TID_MODEL_PROVIDER_TEMPLATE_PICKER}>
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-testid={TID_MODEL_PROVIDER_TEMPLATE_BACK_BUTTON}
          aria-label={intl.formatMessage({ id: "settings.modelProvider.templatePickerBack" })}
          onClick={onBack}
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
        </Button>
        <h2 className="text-ui-lg font-semibold text-foreground">
          {intl.formatMessage({ id: "settings.modelProvider.templatePickerTitle" })}
        </h2>
      </div>

      {/* 借鉴 Magpie：搜索框兼做 curl / .env / JSON 智能粘贴导入入口 */}
      <div className="space-y-2">
        <Input
          size="lg"
          value={queryOrPaste}
          placeholder="搜索预设或粘贴 curl / .env / JSON"
          aria-label="搜索预设或粘贴配置"
          onChange={(event) => setQueryOrPaste(event.target.value)}
        />
        {parsedPaste && onCreateFromParsed ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-hover bg-surface px-3.5 py-2.5 text-ui-sm">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <SparklesIcon className="size-3.5 text-brand" aria-hidden="true" />
                <span>已识别 {parsedPaste.name}</span>
                <span className="text-ui-xs text-foreground-subtle">
                  {parsedPaste.apiFormat}
                </span>
              </div>
              <div className="truncate font-mono text-ui-xs text-foreground-subtle">
                {parsedPaste.baseUrl}
                {parsedPaste.apiKey ? " · 已含密钥" : " · 待补密钥"}
                {parsedPaste.modelId ? ` · ${parsedPaste.modelId}` : ""}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setQueryOrPaste("")}
              >
                清除
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={creating}
                onClick={() =>
                  void createWithFeedback(() => onCreateFromParsed(parsedPaste))
                }
              >
                一键创建
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="space-y-6">
        {groups
          .filter((group) => group.id === "other" || group.templates.length > 0)
          .map((group) => (
            <section key={group.id} data-provider-template-group={group.id} className="space-y-3">
              <h3 className="text-ui-base font-medium text-foreground-subtle">
                {intl.formatMessage({ id: `settings.modelProvider.templateGroup.${group.id}` })}
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {group.id === "other" ? (
                  <ProviderTemplateCard
                    label={intl.formatMessage({ id: "settings.modelProvider.createCustomProvider" })}
                    disabled={creating}
                    testId={testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, "custom")}
                    icon={
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-hover">
                        <PlusIcon className="size-4" aria-hidden="true" />
                      </span>
                    }
                    onClick={() => void createWithFeedback(() => onCreateCustom(customLabel))}
                  />
                ) : null}
                {group.templates.map((template) => {
                  const label = resolveProviderTemplateName(template.templateId, template, locale);
                  return (
                    <ProviderTemplateCard
                      key={template.templateId}
                      label={label}
                      disabled={creating}
                      testId={testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, template.templateId)}
                      icon={
                        <span className="flex size-9 shrink-0 items-center justify-center">
                          <ProviderLogo logo={template.config.logo} className="size-8" />
                        </span>
                      }
                      onClick={() =>
                        void createWithFeedback(() => onCreateFromTemplate(template.templateId))
                      }
                    />
                  );
                })}
              </div>
            </section>
          ))}
      </div>
    </section>
  );
}

function ProviderTemplateCard({
  label,
  disabled,
  testId: cardTestId,
  icon,
  onClick,
}: {
  label: string;
  disabled: boolean;
  testId: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <ControlHintTooltip title={label}>
      <button
        type="button"
        data-testid={cardTestId}
        disabled={disabled}
        onClick={onClick}
        className="flex min-h-16 min-w-0 items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-left transition-colors outline-none hover:border-border-hover hover:bg-hover focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-60"
      >
        {icon}
        <span className="min-w-0 flex-1 break-words text-ui-base font-medium">{label}</span>
        <ChevronRightIcon className="size-4 shrink-0 text-foreground-subtlest" aria-hidden="true" />
      </button>
    </ControlHintTooltip>
  );
}
