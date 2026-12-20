import type { ProviderInstanceResponse } from "@kenfutwork/shared";
import { resolveProviderTemplateName } from "@zcode/provider";
import {
  type ModelConnectivityResult,
  TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  testId,
} from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import { Input } from "@zui/components/ui/input.js";
import { Switch } from "@zui/components/ui/switch.js";
import { toast } from "@zui/components/ui/toast.js";
import { useConfirmDialog } from "@zui/hooks/useConfirmDialog.js";
import { useModelProviders } from "@zui/hooks/useModelProviders.js";
import { AddProviderDialog } from "@zui/host/AddProviderDialog.js";
import { MagpieConnectDialog } from "@zui/host/MagpieConnectDialog.js";
import { MediaDriversPanel } from "@zui/host/MediaDriversPanel.js";
import { ModelDefaultsSection } from "@zui/host/ModelDefaultsSection.js";
import {
  MODEL_KIND_LABELS,
  modelGroup,
  modelKind,
} from "@zui/host/ModelSettingsSummary.js";
import {
  isMagpieGatewayUrl,
  type ParsedProviderPaste,
  parseProviderPaste,
} from "@zui/host/providerPasteParser.js";
import { RemoteModelDiscoverDialog } from "@zui/host/RemoteModelDiscoverDialog.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { sortModelProvidersForDisplay } from "@zui/lib/modelProviderOrdering.js";
import type { ProviderSettingsFormProvider } from "@zui/lib/providerSettingsFormTypes.js";
import type { SettingsModelProviderTarget } from "@zui/lib/settingsNavigation.js";
import { logger } from "@zui/logger.js";
import {
  ActivityIcon,
  ChevronRightIcon,
  CopyIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { resolveModelProviderDisplayName } from "./model-provider-section/constants";
import { InlineEditableProviderCard } from "./model-provider-section/InlineEditableProviderCard";
import { confirmAndDeleteModelProvider } from "./model-provider-section/modelProviderActions";
import { resolveProviderConnectionApiFormatDisplayLabel } from "./model-provider-section/ProviderApiFormatSelect";
import { ProviderDetailFeedbackBoundary } from "./model-provider-section/ProviderDetailFeedback";
import { ProviderLogo } from "./model-provider-section/ProviderLogo";
import { SettingsSegmentedTabs } from "./SettingsSegmentedTabs";

export {
  fuzzyMatch,
  handleEndpointSuggestionPopoverOpenAutoFocus,
  resolveEndpointSuggestionOpenRequest,
} from "./model-provider-section/utils";

type ModelSettingsTab = "providers" | "drivers";
type ProviderStatusFilter = "all" | "enabled" | "disabled";

const PROVIDER_CAPABILITY_FILTERS = [
  { value: "all", label: "全部" },
  { value: "chat", label: "对话" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
] as const;
type ProviderCapabilityFilter =
  (typeof PROVIDER_CAPABILITY_FILTERS)[number]["value"];

function extractHost(baseUrl: string | undefined): string {
  if (!baseUrl?.trim()) return "默认地址";
  try {
    const parsed = new URL(baseUrl.trim().replace(/#$/, ""));
    return parsed.host;
  } catch {
    return baseUrl.trim();
  }
}

function summarizeProviderModels(
  provider: ProviderSettingsFormProvider,
): string {
  const counts = Object.entries(MODEL_KIND_LABELS).flatMap(([key, label]) => {
    const count = provider.models.filter(
      (model) => modelKind(model) === key,
    ).length;
    return count > 0 ? [`${label} ${count}`] : [];
  });
  return counts.join(" · ") || "未添加模型";
}

function ProviderListRow({
  provider,
  matchedModelId,
  protocolLabel,
  testing,
  onSelect,
  onSync,
  onDuplicate,
  onTest,
  onDelete,
  onToggleEnabled,
}: {
  provider: ProviderSettingsFormProvider;
  matchedModelId?: string;
  protocolLabel: string;
  testing: boolean;
  onSelect: () => void;
  onSync: () => void;
  onDuplicate: () => void;
  onTest: () => void;
  onDelete: () => void;
  onToggleEnabled: (enabled: boolean) => void;
}) {
  const name = resolveModelProviderDisplayName(provider);
  const baseUrl =
    provider.native?.baseUrl ?? provider.config.api?.baseUrl ?? undefined;
  const probeBadge = provider.native?.probe?.responsesApi
    ? "Responses"
    : provider.native?.probe
      ? "已探测"
      : null;
  const metaParts = [
    extractHost(baseUrl),
    protocolLabel,
    summarizeProviderModels(provider),
  ];

  return (
    <div
      data-testid={`provider-row-${provider.providerId}`}
      className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-hover/60"
    >
      <button
        type="button"
        aria-label={name}
        onClick={onSelect}
        className={`flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/30 ${
          provider.enabled ? "" : "opacity-65"
        }`}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-surface">
          <ProviderLogo logo={provider.config.logo} className="size-5" />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex items-center gap-2">
            <span className="truncate text-ui-base font-medium text-foreground">
              {name}
            </span>
            {probeBadge ? (
              <span className="hidden shrink-0 rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle sm:inline-flex">
                {probeBadge}
              </span>
            ) : null}
            {matchedModelId ? (
              <span className="truncate rounded bg-surface px-1.5 py-0.5 font-mono text-ui-xs text-foreground-subtle">
                命中 {matchedModelId}
              </span>
            ) : null}
          </span>
          <span className="block truncate text-ui-xs text-foreground-subtle">
            {metaParts.join(" · ")}
          </span>
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`设置 ${name}`}
          title="设置"
          onClick={onSelect}
        >
          <SettingsIcon
            className="size-4 text-foreground-subtle"
            aria-hidden="true"
          />
        </Button>
        <Switch
          size="sm"
          checked={provider.enabled}
          aria-label={provider.enabled ? `停用 ${name}` : `启用 ${name}`}
          onCheckedChange={onToggleEnabled}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`更多操作 ${name}`}
              data-testid={`provider-more-${provider.providerId}`}
            >
              {testing ? (
                <Loader2Icon
                  className="size-4 animate-spin text-foreground-subtle"
                  aria-hidden="true"
                />
              ) : (
                <MoreHorizontalIcon
                  className="size-4 text-foreground-subtle"
                  aria-hidden="true"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onSync}>
              <RefreshCwIcon className="size-3.5" aria-hidden="true" />
              同步
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDuplicate}>
              <CopyIcon className="size-3.5" aria-hidden="true" />
              复制
            </DropdownMenuItem>
            <DropdownMenuItem disabled={testing} onSelect={onTest}>
              <ActivityIcon className="size-3.5" aria-hidden="true" />
              测试
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2Icon className="size-3.5" aria-hidden="true" />
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/**
 * 模型供应商配置页（单列清爽列表 + 聚焦编辑弹窗 + 本机 Magpie 一键接入 + 二级模板弹窗）。
 */
export function ModelProviderSection({
  workspacePath = "",
  connectivityWorkspacePath,
  connectivityWorkspaceRequired = false,
  pendingModelProviderTarget,
  onConsumePendingModelProviderTarget,
}: {
  workspacePath?: string;
  connectivityWorkspacePath?: string;
  connectivityWorkspaceRequired?: boolean;
  pendingModelProviderTarget?: SettingsModelProviderTarget;
  onConsumePendingModelProviderTarget?: () => void;
} = {}) {
  const { intl, locale } = useZCodeIntl();
  const confirmDialog = useConfirmDialog();
  const {
    modelProviders,
    providerTemplates,
    displayOrder,
    loading,
    loadError,
    reload,
    refreshing,
    refresh,
    saveProvider,
    createPersonalProvider,
    addPersonalModel,
    savePersonalModelDraft,
    setPersonalModelEnabled,
    deletePersonalModel,
    deleteProvider,
    reorderProviderModels,
    testModelConnectivity,
    providerSettingsView,
  } = useModelProviders({
    workspacePath,
    connectivityWorkspacePath,
    connectivityWorkspaceRequired,
    connectivityUnavailableMessage: intl.formatMessage({
      id: "settings.modelProvider.testModel.localWorkspaceUnavailable",
    }),
  });

  const [activeTab, setActiveTab] = useState<ModelSettingsTab>("providers");
  const [searchQuery, setSearchQuery] = useState("");
  const [groupFilter, setGroupFilter] =
    useState<ProviderCapabilityFilter>("all");
  const [statusFilter, setStatusFilter] = useState<ProviderStatusFilter>("all");
  const [editingProviderId, setEditingProviderId] = useState<string | null>(
    null,
  );
  const [discoverProvider, setDiscoverProvider] =
    useState<ProviderInstanceResponse | null>(null);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(
    null,
  );
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [initialPaste, setInitialPaste] = useState<ParsedProviderPaste | null>(
    null,
  );
  const [magpieDialogOpen, setMagpieDialogOpen] = useState(false);
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [templateSearch, setTemplateSearch] = useState("");
  const [creatingFromTemplate, setCreatingFromTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);

  useEffect(() => {
    if (!pendingModelProviderTarget) return;
    setActiveTab("providers");
    if (
      modelProviders.some(
        (item) => item.providerId === pendingModelProviderTarget.providerId,
      )
    ) {
      setEditingProviderId(pendingModelProviderTarget.providerId);
    }
    onConsumePendingModelProviderTarget?.();
  }, [
    modelProviders,
    onConsumePendingModelProviderTarget,
    pendingModelProviderTarget,
  ]);

  const orderedProviders = useMemo(
    () => sortModelProvidersForDisplay(modelProviders, displayOrder),
    [modelProviders, displayOrder],
  );

  const nativeProviders = useMemo<ProviderInstanceResponse[]>(
    () =>
      orderedProviders.flatMap((item) => (item.native ? [item.native] : [])),
    [orderedProviders],
  );

  const editingProvider = useMemo(
    () =>
      editingProviderId
        ? (orderedProviders.find(
            (item) => item.providerId === editingProviderId,
          ) ?? null)
        : null,
    [editingProviderId, orderedProviders],
  );

  const filteredEntries = useMemo<
    Array<{ provider: ProviderSettingsFormProvider; matchedModelId?: string }>
  >(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedProviders.flatMap((provider) => {
      if (
        groupFilter !== "all" &&
        !provider.models.some((model) => modelGroup(model) === groupFilter)
      ) {
        return [];
      }
      if (!q) return [{ provider }];
      const name = resolveModelProviderDisplayName(provider).toLowerCase();
      const baseUrl = (
        provider.native?.baseUrl ||
        provider.config.api?.baseUrl ||
        ""
      ).toLowerCase();
      if (name.includes(q) || baseUrl.includes(q)) {
        return [{ provider }];
      }
      const matchedModel = provider.models.find(
        (model) =>
          (groupFilter === "all" || modelGroup(model) === groupFilter) &&
          (model.modelId.toLowerCase().includes(q) ||
            (model.native?.name ?? "").toLowerCase().includes(q)),
      );
      if (matchedModel) {
        return [{ provider, matchedModelId: matchedModel.modelId }];
      }
      return [];
    });
  }, [orderedProviders, searchQuery, groupFilter]);

  const handleDuplicateProvider = useCallback(
    (provider: ProviderSettingsFormProvider) => {
      const native = provider.native;
      setInitialPaste({
        name: `${resolveModelProviderDisplayName(provider)} 副本`,
        protocol: native?.protocol ?? "openai-compatible",
        ...(native?.compat?.chatApi ? { chatApi: native.compat.chatApi } : {}),
        ...(native?.baseUrl ? { baseUrl: native.baseUrl } : {}),
        modelIds: provider.models.map((item) => item.modelId),
      });
      setAddDialogOpen(true);
    },
    [],
  );

  const visibleEntries = useMemo(() => {
    if (statusFilter === "enabled") {
      return filteredEntries.filter((entry) => entry.provider.enabled);
    }
    if (statusFilter === "disabled") {
      return filteredEntries.filter((entry) => !entry.provider.enabled);
    }
    return [
      ...filteredEntries.filter((entry) => entry.provider.enabled),
      ...filteredEntries.filter((entry) => !entry.provider.enabled),
    ];
  }, [filteredEntries, statusFilter]);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return providerTemplates;
    return providerTemplates.filter((template) => {
      const label = resolveProviderTemplateName(
        template.templateId,
        template,
        locale,
      ).toLowerCase();
      return label.includes(q) || template.templateId.toLowerCase().includes(q);
    });
  }, [providerTemplates, templateSearch, locale]);

  const handleSave = useCallback(
    async (config: ProviderSettingsFormProvider) => {
      try {
        await saveProvider(config);
      } catch (error) {
        logger.error("[ModelProviderSection] 保存模型供应商失败", error);
        throw error;
      }
    },
    [saveProvider],
  );

  const handleDelete = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      await confirmAndDeleteModelProvider({
        provider,
        confirmDialog,
        intl,
        deleteProvider: async (providerId) => {
          await deleteProvider(providerId);
          setEditingProviderId((current) =>
            current === providerId ? null : current,
          );
        },
      });
    },
    [confirmDialog, deleteProvider, intl],
  );

  const handleCreateFromTemplate = async (templateId: string) => {
    if (creatingFromTemplate) return;
    setCreatingFromTemplate(true);
    setTemplateError(null);
    try {
      const created = await createPersonalProvider({ templateId, locale });
      setTemplatesModalOpen(false);
      setEditingProviderId(created.providerId);
    } catch (error) {
      setTemplateError(
        error instanceof Error ? error.message : "从模板创建失败，请重试。",
      );
    } finally {
      setCreatingFromTemplate(false);
    }
  };

  const handleTestModel = useCallback(
    async (
      providerId: string,
      modelId: string,
    ): Promise<ModelConnectivityResult> =>
      testModelConnectivity(providerId, modelId),
    [testModelConnectivity],
  );

  const handleSyncProvider = useCallback(
    (provider: ProviderSettingsFormProvider) => {
      const name = resolveModelProviderDisplayName(provider);
      const baseUrl =
        provider.native?.baseUrl ?? provider.config.api?.baseUrl ?? undefined;
      const isMagpie =
        isMagpieGatewayUrl(baseUrl) || name.trim().toLowerCase() === "magpie";
      if (isMagpie) {
        setMagpieDialogOpen(true);
        return;
      }
      if (provider.native) {
        setDiscoverProvider(provider.native);
        return;
      }
      void refresh();
    },
    [refresh],
  );

  const handleQuickTestProvider = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      if (testingProviderId === provider.providerId) return;
      const name = resolveModelProviderDisplayName(provider);
      const targetModel =
        provider.models.find((item) => item.config.enabled !== false) ??
        provider.models[0];
      if (!targetModel) {
        toast("请先为该供应商添加模型", { variant: "warning" });
        return;
      }
      setTestingProviderId(provider.providerId);
      try {
        const result = await handleTestModel(
          provider.providerId,
          targetModel.modelId,
        );
        if (result.success) {
          toast(`连接正常 · ${name} / ${targetModel.modelId}`, {
            variant: "info",
          });
        } else {
          toast(`测试失败 · ${result.error?.message || "连接异常"}`, {
            variant: "warning",
          });
        }
      } catch (error) {
        toast(
          `测试失败 · ${error instanceof Error ? error.message : "连接异常"}`,
          { variant: "warning" },
        );
      } finally {
        setTestingProviderId((current) =>
          current === provider.providerId ? null : current,
        );
      }
    },
    [handleTestModel, testingProviderId],
  );

  const isBusyLoading = loading || refreshing;

  if (loadError) {
    return (
      <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-ui-base">
        <p className="text-destructive">{loadError.message}</p>
        <Button type="button" variant="outline" onClick={reload}>
          {intl.formatMessage({ id: "common.retry" })}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SettingsSegmentedTabs<ModelSettingsTab>
          value={activeTab}
          onValueChange={setActiveTab}
          items={[
            { value: "providers", label: "供应商" },
            { value: "drivers", label: "媒体驱动" },
          ]}
        />

        {activeTab === "providers" ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="model-provider-connect-magpie-button"
              onClick={() => setMagpieDialogOpen(true)}
            >
              <ZapIcon className="size-3.5" aria-hidden="true" />
              接入 Magpie
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isBusyLoading}
              aria-label={intl.formatMessage({
                id: "settings.modelProvider.refresh",
              })}
              onClick={() => {
                void refresh();
              }}
            >
              <RefreshCwIcon
                className={`size-3.5 ${isBusyLoading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {intl.formatMessage({ id: "settings.modelProvider.refresh" })}
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid={TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON}
              onClick={() => {
                setInitialPaste(null);
                setAddDialogOpen(true);
              }}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({
                id: "settings.modelProvider.addProviderAction",
              })}
            </Button>
          </div>
        ) : null}
      </div>

      {activeTab === "drivers" ? (
        <MediaDriversPanel
          providers={nativeProviders}
          onRequestAddProvider={() => {
            setActiveTab("providers");
            setInitialPaste(null);
            setAddDialogOpen(true);
          }}
        />
      ) : (
        <div className="space-y-6">
          {loading && orderedProviders.length === 0 ? (
            <div className="flex min-h-48 items-center justify-center gap-2 rounded-xl border border-border bg-card text-ui-base text-foreground-subtle">
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              {intl.formatMessage({ id: "common.loading" })}
            </div>
          ) : orderedProviders.length === 0 ? (
            <div
              data-testid="model-provider-empty-state"
              className="flex flex-col items-center justify-center gap-4 rounded-xl border border-border bg-card px-6 py-12 text-center"
            >
              <div className="text-ui-lg font-semibold text-foreground">
                {intl.formatMessage({
                  id: "settings.modelProvider.emptyTitle",
                })}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    setInitialPaste(null);
                    setAddDialogOpen(true);
                  }}
                >
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                  {intl.formatMessage({
                    id: "settings.modelProvider.addProviderAction",
                  })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setMagpieDialogOpen(true)}
                >
                  <ZapIcon className="size-3.5" aria-hidden="true" />
                  接入本机 Magpie
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-2.5">
                <div className="relative">
                  <SearchIcon
                    className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-foreground-subtlest"
                    aria-hidden="true"
                  />
                  <Input
                    aria-label="搜索供应商"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onPaste={(event) => {
                      const text = event.clipboardData.getData("text");
                      const parsed = parseProviderPaste(text);
                      if (parsed) {
                        event.preventDefault();
                        setInitialPaste(parsed);
                        setAddDialogOpen(true);
                      }
                    }}
                    placeholder="搜索供应商"
                    className="h-9 pl-9 text-ui-sm"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PROVIDER_CAPABILITY_FILTERS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => setGroupFilter(item.value)}
                        className={`rounded-md border px-3 py-1 text-ui-sm transition-colors ${
                          groupFilter === item.value
                            ? "border-primary bg-primary/10 font-medium text-primary"
                            : "border-border bg-surface text-foreground-subtle hover:text-foreground"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  <SettingsSegmentedTabs<ProviderStatusFilter>
                    value={statusFilter}
                    onValueChange={setStatusFilter}
                    items={[
                      { value: "all", label: "全部" },
                      { value: "enabled", label: "启用" },
                      { value: "disabled", label: "禁用" },
                    ]}
                  />
                </div>
              </div>

              {visibleEntries.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-surface/40 px-4 py-8 text-center text-ui-sm text-foreground-subtle">
                  没有匹配的供应商
                </div>
              ) : (
                <div
                  data-testid="providers-list"
                  className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
                >
                  {visibleEntries.map(({ provider, matchedModelId }) => (
                    <ProviderListRow
                      key={provider.providerId}
                      provider={provider}
                      matchedModelId={matchedModelId}
                      protocolLabel={resolveProviderConnectionApiFormatDisplayLabel(
                        intl,
                        provider.native?.protocol ??
                          provider.config.api?.type ??
                          "openai-chat-completions",
                      )}
                      testing={testingProviderId === provider.providerId}
                      onSelect={() => setEditingProviderId(provider.providerId)}
                      onSync={() => handleSyncProvider(provider)}
                      onDuplicate={() => handleDuplicateProvider(provider)}
                      onTest={() => {
                        void handleQuickTestProvider(provider);
                      }}
                      onDelete={() => {
                        void handleDelete(provider);
                      }}
                      onToggleEnabled={(enabled) => {
                        void handleSave({ ...provider, enabled }).catch(
                          () => undefined,
                        );
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          <ModelDefaultsSection showHeading />
        </div>
      )}

      <Dialog
        open={editingProvider !== null}
        onOpenChange={(open) => {
          if (!open) setEditingProviderId(null);
        }}
      >
        <DialogContent
          data-testid="provider-editor-dialog"
          className="max-h-[90vh] w-[min(92vw,920px)] sm:max-w-[920px] p-6 grid-rows-[auto_minmax(0,1fr)] overflow-clip"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>
              {editingProvider
                ? resolveModelProviderDisplayName(editingProvider)
                : "编辑供应商"}
            </DialogTitle>
            <DialogDescription>供应商连接与模型配置</DialogDescription>
          </DialogHeader>
          {editingProvider ? (
            <div className="relative min-h-0 overflow-y-auto pr-1 pb-12">
              <ProviderDetailFeedbackBoundary key={editingProvider.providerId}>
                <InlineEditableProviderCard
                  key={editingProvider.providerId}
                  provider={editingProvider}
                  nameEditable
                  connectionCollapsed={false}
                  headerVisible
                  settingsRevision={providerSettingsView?.revision ?? 0}
                  onSave={handleSave}
                  onAddPersonalModel={addPersonalModel}
                  onSavePersonalModelDraft={savePersonalModelDraft}
                  onSetPersonalModelEnabled={setPersonalModelEnabled}
                  onDeletePersonalModel={deletePersonalModel}
                  onDelete={() => handleDelete(editingProvider)}
                  onReorderModelIds={(modelIds) =>
                    reorderProviderModels(editingProvider.providerId, modelIds)
                  }
                  onTestModel={handleTestModel}
                />
              </ProviderDetailFeedbackBoundary>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <AddProviderDialog
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        initialPaste={initialPaste}
        hasTemplates={providerTemplates.length > 0}
        onCreated={(providerId, modelCount) => {
          if (modelCount === 0) {
            setEditingProviderId(providerId);
          }
        }}
        onOpenTemplates={() => {
          setTemplateSearch("");
          setTemplateError(null);
          setTemplatesModalOpen(true);
        }}
        onOpenMagpie={() => setMagpieDialogOpen(true)}
      />

      <MagpieConnectDialog
        open={magpieDialogOpen}
        onOpenChange={setMagpieDialogOpen}
        existingProviders={nativeProviders}
        onConnected={(providerId) => setEditingProviderId(providerId)}
      />

      {discoverProvider ? (
        <RemoteModelDiscoverDialog
          open
          onOpenChange={(open) => {
            if (!open) setDiscoverProvider(null);
          }}
          provider={discoverProvider}
        />
      ) : null}

      <Dialog open={templatesModalOpen} onOpenChange={setTemplatesModalOpen}>
        <DialogContent
          data-testid="provider-templates-dialog"
          className="max-h-[86vh] w-[min(90vw,760px)] sm:max-w-[760px] p-6 gap-5 grid-rows-[auto_minmax(0,1fr)] overflow-clip"
        >
          <DialogHeader>
            <DialogTitle>从模板选择供应商</DialogTitle>
            <DialogDescription className="sr-only">
              官方与推荐供应商预设列表
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-y-auto pr-1">
            <Input
              value={templateSearch}
              onChange={(event) => setTemplateSearch(event.target.value)}
              placeholder="搜索模板名称"
              className="h-9 text-ui-sm"
            />
            {templateError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
              >
                {templateError}
              </div>
            ) : null}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {filteredTemplates.map((template) => {
                const label = resolveProviderTemplateName(
                  template.templateId,
                  template,
                  locale,
                );
                return (
                  <button
                    key={template.templateId}
                    type="button"
                    disabled={creatingFromTemplate}
                    data-testid={testId(
                      TID_MODEL_PROVIDER_TEMPLATE_ITEM,
                      template.templateId,
                    )}
                    onClick={() =>
                      void handleCreateFromTemplate(template.templateId)
                    }
                    className="flex min-h-14 min-w-0 items-center gap-3 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-border-hover hover:bg-hover disabled:opacity-60"
                  >
                    <ProviderLogo
                      logo={template.config.logo}
                      className="size-7 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
                      {label}
                    </span>
                    <ChevronRightIcon
                      className="size-4 shrink-0 text-foreground-subtlest"
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
