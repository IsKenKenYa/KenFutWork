import {
  type DiscoveredProviderModel,
  type InstalledMediaDriver,
  inferModelCapability,
  type ModelCapability,
  modelCapabilitySchema,
  type ProviderApiDetectionResponse,
  type ProviderChatApi,
  type ProviderCompat,
  type ProviderInstanceModel,
  type ProviderInstanceResponse,
  type ProviderMediaProtocol,
  type ProviderModelDiscoverResponse,
  type ProviderProtocol,
  providerPresetSchema,
} from "@kenfutwork/shared";
import {
  isApiKeyAccess,
  type ModelConfigObject,
  type ModelConfigResolution,
  resolveProviderTemplateName,
} from "@zcode/provider";
import type { ProviderSettingsView } from "@zcode/services";
import { TID_MODEL_PROVIDER_TEMPLATE_ITEM, testId } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { useServices } from "@zui/hooks/useServices.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import type { ProviderSettingsFormModel } from "@zui/lib/providerSettingsFormTypes.js";
import { ProviderApiFormatSelect } from "@zui/settings/model-provider-section/ProviderApiFormatSelect.js";
import { ProviderLogo } from "@zui/settings/model-provider-section/ProviderLogo.js";
import type { ProviderModelDraftValues } from "@zui/settings/model-provider-section/ProviderModelMetadata.js";
import { ProviderModelMetadataDialog } from "@zui/settings/model-provider-section/ProviderModelMetadataDialog.js";
import { useProviderModelDraft } from "@zui/settings/model-provider-section/useProviderModelDraft.js";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  FileCode2Icon,
  LayoutGridIcon,
  Loader2Icon,
  Pencil,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  GenerationModelFields,
  parseGenerationModelDraft,
} from "./GenerationModelFields";
import { MagpieConnectPanel } from "./MagpieConnectDialog";
import {
  applyDetectionResultsToDraft,
  CHAT_APIS,
  chatApiLabel,
  chatApiToProviderProtocol,
  defaultBaseUrlForProtocol,
  extractUrlOrigin,
  isChatProviderProtocol,
  ModelApiSelect,
  mergeProviderCompat,
  ProviderApiDetectionControls,
  ProviderEndpoints,
  ProviderFieldRow,
  protocolLabel,
  protocolToChatApi,
  providerApiTypeToChatApi,
  pruneStaleOriginEndpoints,
} from "./ProviderEndpoints";
import {
  deriveProviderNameFromUrl,
  discoveredToNativeModel,
  type ParsedProviderPaste,
  parseProviderPaste,
  sanitizeApiKeyInput,
} from "./providerPasteParser";
import { surfaceJson } from "./surfaceApi";

export type AddProviderMode =
  | "choose"
  | "templates"
  | "import"
  | "magpie"
  | "custom";

const ADD_PROVIDER_CHOICES: readonly {
  value: Exclude<AddProviderMode, "choose">;
  label: string;
  caption: string;
  icon: typeof LayoutGridIcon;
}[] = [
  {
    value: "templates",
    label: "选择模板",
    caption: "选择常用供应商",
    icon: LayoutGridIcon,
  },
  {
    value: "import",
    label: "读取配置",
    caption: "粘贴 curl · .env 或 JSON",
    icon: FileCode2Icon,
  },
  {
    value: "magpie",
    label: "从 Magpie 同步",
    caption: "获取本机 Magpie 的模型",
    icon: RefreshCwIcon,
  },
  {
    value: "custom",
    label: "自定义",
    caption: "填写接口地址和 API Key",
    icon: SlidersHorizontalIcon,
  },
];

const MODE_TITLES: Record<AddProviderMode, string> = {
  choose: "添加供应商",
  templates: "选择模板",
  import: "读取配置",
  magpie: "从 Magpie 同步",
  custom: "自定义供应商",
};

const DEFAULT_DRAFT_CHAT_INHERITED_CONFIG: ModelConfigObject = {
  enabled: true,
  properties: {
    contextWindow: 128000,
    inputFormat: {
      supportsText: true,
      supportsImage: false,
      supportsVideo: false,
      supportsAudio: false,
      supportsPdf: false,
    },
    outputFormat: { supportsText: true },
    supportsToolCall: true,
  },
  optionSpecs: {
    maxOutputTokens: { max: 8192 },
    reasoningLevel: {
      values: ["off", "low", "medium", "high"],
      map: JSON.stringify({
        off: { reasoning_effort: "none" },
        low: { reasoning_effort: "low" },
        medium: { reasoning_effort: "medium" },
        high: { reasoning_effort: "high" },
      }),
    },
  },
};

function maskKeyPreview(key: string): string {
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function driverAddress(driver: InstalledMediaDriver | undefined): string {
  const origins = driver?.currentVersion.approvedOrigins;
  return origins?.length === 1 ? (origins[0] ?? "") : "";
}

function defaultModelCapability(protocol: ProviderProtocol): ModelCapability {
  if (protocol === "metaso") return "video";
  return isChatProviderProtocol(protocol) ? "chat" : "image";
}

function buildTemplateCodeUi(
  template: ProviderSettingsView["providerTemplates"][number],
): ProviderCompat["codeUi"] {
  const group = template.config.group;
  const logo = template.config.logo;
  const apiKeyManagementUrl = isApiKeyAccess(template.config.access)
    ? (template.config.access.apiKeyManagementUrl ?? undefined)
    : undefined;
  return {
    templateId: template.templateId,
    ...(group === "standard-personal" ||
    group === "zai-family" ||
    group === "bigmodel-family"
      ? { group }
      : {}),
    ...(logo && logo.type === "builtin" && logo.key ? { logo } : {}),
    ...(apiKeyManagementUrl ? { apiKeyManagementUrl } : {}),
  };
}

function createDraftFormModel(
  existing?: ProviderInstanceModel,
): ProviderSettingsFormModel {
  const supportsImage = existing?.vision === true;
  const reasoningValues = existing?.reasoningEfforts?.length
    ? ["off", ...existing.reasoningEfforts]
    : ["off", "low", "medium", "high"];

  const personalConfig: ModelConfigObject = existing
    ? {
        enabled: existing.enabled !== false,
        properties: {
          ...(existing.contextWindow
            ? { contextWindow: existing.contextWindow }
            : {}),
          inputFormat: {
            supportsText: true,
            supportsImage,
            supportsVideo: false,
            supportsAudio: false,
            supportsPdf: false,
          },
        },
        ...(existing.maxOutputTokens
          ? {
              optionSpecs: {
                maxOutputTokens: { max: existing.maxOutputTokens },
              },
            }
          : {}),
      }
    : {};

  const config: ModelConfigObject = {
    ...DEFAULT_DRAFT_CHAT_INHERITED_CONFIG,
    enabled: existing ? existing.enabled !== false : true,
    properties: {
      ...DEFAULT_DRAFT_CHAT_INHERITED_CONFIG.properties,
      ...(existing?.contextWindow
        ? { contextWindow: existing.contextWindow }
        : {}),
      inputFormat: {
        supportsText: true,
        supportsImage,
        supportsVideo: false,
        supportsAudio: false,
        supportsPdf: false,
      },
    },
    optionSpecs: {
      ...DEFAULT_DRAFT_CHAT_INHERITED_CONFIG.optionSpecs,
      ...(existing?.maxOutputTokens
        ? { maxOutputTokens: { max: existing.maxOutputTokens } }
        : {}),
      reasoningLevel: {
        values: reasoningValues,
        map: DEFAULT_DRAFT_CHAT_INHERITED_CONFIG.optionSpecs?.reasoningLevel
          ?.map,
      },
    },
  };

  return {
    kind: "candidate",
    modelId: existing?.id ?? "",
    config,
    personalConfig,
    inheritedConfig: DEFAULT_DRAFT_CHAT_INHERITED_CONFIG,
    builtin: false,
    hasPersonalConfig: Boolean(existing),
    executable: true,
    selectable: true,
    useRecommendedConfig: true,
    ...(existing ? { native: existing } : {}),
  };
}

function formModelToNativeChatModel(
  formModel: ProviderSettingsFormModel,
  previous?: ProviderInstanceModel,
): ProviderInstanceModel {
  const id = formModel.modelId.trim();
  const props = formModel.config.properties;
  const inputFormat = props?.inputFormat;
  const maxOutputTokens = formModel.config.optionSpecs?.maxOutputTokens?.max;
  const reasoningValues = (
    formModel.config.optionSpecs?.reasoningLevel?.values ?? []
  ).filter((value) => value !== "off" && value !== "none");

  return {
    ...(previous ?? {}),
    id,
    name: previous?.name && previous.id === id ? previous.name : id,
    capability: "chat",
    enabled: formModel.config.enabled !== false,
    ...(props?.contextWindow ? { contextWindow: props.contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    vision: inputFormat?.supportsImage === true,
    ...(reasoningValues.length > 0
      ? { reasoningEfforts: reasoningValues }
      : {}),
  };
}

export function AddProviderDialog({
  open,
  onOpenChange,
  initialMode = "choose",
  initialPaste,
  initialDriver,
  drivers,
  providerTemplates = [],
  existingProviders = [],
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: AddProviderMode;
  initialPaste?: ParsedProviderPaste | null | undefined;
  initialDriver?: InstalledMediaDriver | undefined;
  drivers: readonly InstalledMediaDriver[];
  providerTemplates?: ProviderSettingsView["providerTemplates"];
  existingProviders?: readonly ProviderInstanceResponse[];
  onCreated: (
    providerId: string,
    modelCount: number,
    driver?: InstalledMediaDriver,
  ) => void;
}) {
  const { providerSettingsService } = useServices();
  const { intl, locale } = useZCodeIntl();
  const baseUrlId = useId();
  const apiKeyId = useId();
  const nameId = useId();

  const [mode, setMode] = useState<AddProviderMode>(initialMode);
  const [templateSearch, setTemplateSearch] = useState("");
  const [rawConfigText, setRawConfigText] = useState("");

  const [api, setApi] = useState(() =>
    chatApiToProviderProtocol("completions"),
  );
  const [driverId, setDriverId] = useState("");
  const [name, setName] = useState("");
  const [enteredUrl, setBaseUrl] = useState<string>();
  const selectedDriver =
    initialDriver ?? drivers.find((driver) => driver.id === driverId);
  const baseUrl = enteredUrl ?? driverAddress(selectedDriver);
  const [apiKey, setApiKey] = useState("");
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [headers, setHeaders] = useState<Record<string, string> | undefined>(
    undefined,
  );
  const [endpoints, setEndpoints] = useState<
    Partial<Record<ProviderChatApi, string>>
  >({});
  const [mediaBaseUrl, setMediaBaseUrl] = useState("");
  const [mediaProtocol, setMediaProtocol] = useState<
    ProviderMediaProtocol | ""
  >("");
  const [templateCodeUi, setTemplateCodeUi] =
    useState<ProviderCompat["codeUi"]>(undefined);
  const [models, setModels] = useState<ProviderInstanceModel[]>([]);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredProviderModel[]>([]);
  const [discoverFilter, setDiscoverFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 复用 ZCode 原生 ProviderModelMetadataDialog 作为草稿模型的添加与编辑弹窗。
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [editingModelIndex, setEditingModelIndex] = useState<number | null>(
    null,
  );
  const [draftFormBase, setDraftFormBase] = useState<ProviderSettingsFormModel>(
    () => createDraftFormModel(),
  );
  const [nativeDraft, setNativeDraft] = useState<ProviderInstanceModel>({
    id: "",
    name: "",
    capability: "chat",
  });
  const nativeDraftRef = useRef(nativeDraft);
  const changeNativeDraft = useCallback((next: ProviderInstanceModel) => {
    nativeDraftRef.current = next;
    setNativeDraft(next);
  }, []);
  const [modelDraftErrorField, setModelDraftErrorField] = useState<
    | "id"
    | "contextWindow"
    | "maxOutputTokens"
    | "inputFormat"
    | "reasoningLevelValues"
    | "reasoningLevelMap"
    | null
  >(null);
  const [modelCommitError, setModelCommitError] = useState<string | null>(null);

  const resolveDraftModelConfig = useCallback(
    async (): Promise<ModelConfigResolution> => ({
      inheritedConfig: DEFAULT_DRAFT_CHAT_INHERITED_CONFIG,
      effectiveConfig: DEFAULT_DRAFT_CHAT_INHERITED_CONFIG,
      issues: [],
    }),
    [],
  );

  const isGenerationDraft = nativeDraft.capability !== "chat";
  const modelEditor = useProviderModelDraft({
    model: draftFormBase,
    open: modelDialogOpen && !isGenerationDraft,
    scopeKey: `add-provider-${editingModelIndex ?? "new"}`,
    resolve: resolveDraftModelConfig,
  });

  const applyParsed = (parsed: ParsedProviderPaste) => {
    const tags: string[] = [];
    setTemplateCodeUi(parsed.compat?.codeUi);
    setEndpoints(parsed.compat?.endpoints ?? {});
    setMediaBaseUrl(parsed.compat?.mediaBaseUrl ?? "");
    setMediaProtocol(parsed.compat?.mediaProtocol ?? "");
    setDiscovered([]);
    setDiscoverFilter("");
    setApiKey("");
    setApiKeyVisible(false);
    setHeaders(undefined);
    setDriverId("");
    setApi({
      protocol: parsed.protocol ?? "openai-compatible",
      ...(parsed.chatApi ? { chatApi: parsed.chatApi } : {}),
    });
    if (parsed.protocol) tags.push("接口类型");
    if (parsed.baseUrl) {
      setBaseUrl(parsed.baseUrl);
      tags.push("地址");
    } else {
      setBaseUrl("");
    }
    if (parsed.apiKey) {
      setApiKey(parsed.apiKey);
      tags.push("Key");
    }
    setName(parsed.name ?? "");
    if (parsed.headers && Object.keys(parsed.headers).length > 0) {
      setHeaders(parsed.headers);
      tags.push("请求头");
    }
    if (parsed.models) {
      setModels(parsed.models);
      tags.push("模型");
    } else if (parsed.modelIds?.length) {
      const cap = defaultModelCapability(
        parsed.protocol ?? "openai-compatible",
      );
      setModels(
        parsed.modelIds.map((id) => ({
          id,
          name: id,
          capability: cap === "chat" ? inferModelCapability(id) : cap,
          enabled: true,
        })),
      );
      tags.push("模型");
    } else {
      setModels([]);
    }
    if (tags.length > 0) {
      setPasteNotice(`已识别 ${tags.join(" · ")}`);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 每次打开弹窗时重置草稿并按需进入指定模式。
  useEffect(() => {
    if (!open) return;
    setMode(initialPaste ? "custom" : initialMode);
    setTemplateSearch("");
    setRawConfigText("");
    setApi(chatApiToProviderProtocol("completions"));
    setDriverId("");
    setName("");
    setBaseUrl(undefined);
    setApiKey("");
    setApiKeyVisible(false);
    setHeaders(undefined);
    setEndpoints({});
    setMediaBaseUrl("");
    setMediaProtocol("");
    setTemplateCodeUi(undefined);
    setModels([]);
    setPasteNotice(null);
    setDiscovered([]);
    setDiscoverFilter("");
    setError(null);
    setModelDialogOpen(false);
    setEditingModelIndex(null);
    if (initialPaste) {
      applyParsed(initialPaste);
    }
  }, [open, initialMode, initialPaste, initialDriver]);

  const { protocol, chatApi: openaiChatApi } = api;
  const isChatProtocol = isChatProviderProtocol(protocol);
  const chatApi = protocolToChatApi(protocol, openaiChatApi);
  const requestBaseUrl =
    baseUrl.trim() ||
    (selectedDriver ? "" : defaultBaseUrlForProtocol(protocol));

  const derivedName = useMemo(
    () => deriveProviderNameFromUrl(baseUrl, protocol),
    [baseUrl, protocol],
  );

  const selectedModelIds = useMemo(
    () => new Set(models.map((item) => item.id)),
    [models],
  );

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

  const parsedConfigPreview = useMemo(
    () => (rawConfigText.trim() ? parseProviderPaste(rawConfigText) : null),
    [rawConfigText],
  );

  /** 选中预设模板进入可编辑草稿，彻底清除此前跨来源的 Key 与输入，模板模型可勾选。 */
  const handleChooseTemplate = (templateId: string) => {
    const template = providerTemplates.find(
      (item) => item.templateId === templateId,
    );
    if (!template) return;
    const label = resolveProviderTemplateName(
      template.templateId,
      template,
      locale,
    );
    const nextChatApi = providerApiTypeToChatApi(template.config.api?.type);
    const templateModelIds = [
      ...new Set([
        ...(template.config.personalModelIds ?? []),
        ...(template.config.builtinModelIds ?? []),
      ]),
    ].filter((id) => id.trim().length > 0);
    const templateModels: ProviderInstanceModel[] = templateModelIds.map(
      (id) => ({
        id,
        name: id,
        capability: "chat",
        enabled: true,
      }),
    );

    setApi(chatApiToProviderProtocol(nextChatApi));
    setDriverId("");
    setName(label);
    setBaseUrl(template.config.api?.baseUrl ?? "");
    setApiKey("");
    setApiKeyVisible(false);
    setRawConfigText("");
    setHeaders(
      template.config.api?.headers &&
        Object.keys(template.config.api.headers).length > 0
        ? { ...template.config.api.headers }
        : undefined,
    );
    setEndpoints({});
    setMediaBaseUrl("");
    setMediaProtocol("");
    setTemplateCodeUi(buildTemplateCodeUi(template));
    const additionalModels =
      "additionalModels" in template
        ? providerPresetSchema.shape.models.parse(template.additionalModels)
        : [];
    setModels(templateModels.length === 1 ? templateModels : []);
    setDiscovered([...templateModels, ...additionalModels]);
    setDiscoverFilter("");
    setError(null);
    setPasteNotice(`已载入模板 ${label}`);
    setMode("custom");
  };

  const handleApplyRawConfig = () => {
    if (!parsedConfigPreview) return;
    applyParsed(parsedConfigPreview);
    setMode("custom");
  };

  const handleBaseUrlChange = (nextUrl: string, automatic = false) => {
    setBaseUrl(automatic ? undefined : nextUrl);
    const previous = extractUrlOrigin(requestBaseUrl);
    if (previous && previous === extractUrlOrigin(nextUrl)) return;
    if (automatic) {
      setApiKey("");
      setApiKeyVisible(false);
    }
    setEndpoints((prev) =>
      pruneStaleOriginEndpoints(prev, requestBaseUrl, nextUrl),
    );
    if (previous && previous === extractUrlOrigin(mediaBaseUrl)) {
      setMediaBaseUrl("");
    }
  };

  const handleDriverChange = (nextId: string, nextProtocol = protocol) => {
    if (!enteredUrl?.trim()) {
      const nextUrl = nextId
        ? driverAddress(drivers.find((driver) => driver.id === nextId))
        : defaultBaseUrlForProtocol(nextProtocol);
      handleBaseUrlChange(nextUrl, true);
    }
    setDriverId(nextId);
  };

  const handleApplyDetection = (
    results: ProviderApiDetectionResponse["results"],
    options: { perModel: boolean },
  ) => {
    const applied = applyDetectionResultsToDraft({
      results,
      primaryBaseUrl: baseUrl,
      currentEndpoints: endpoints,
      currentProtocol: protocol,
      currentChatApi: openaiChatApi,
      models,
      perModel: options.perModel,
    });
    if (applied.appliedCount === 0) return;
    setEndpoints(applied.endpoints);
    setModels(applied.models);
    const nextApi = protocolToChatApi(applied.protocol, applied.chatApi);
    if (nextApi) setApi(chatApiToProviderProtocol(nextApi));
  };

  const openAddModelDialog = useCallback(() => {
    const cap = defaultModelCapability(protocol);
    const emptyForm = createDraftFormModel();
    setEditingModelIndex(null);
    setDraftFormBase(emptyForm);
    modelEditor.reset(emptyForm);
    changeNativeDraft({ id: "", name: "", capability: cap, enabled: true });
    setModelDraftErrorField(null);
    setModelCommitError(null);
    setModelDialogOpen(true);
  }, [changeNativeDraft, modelEditor, protocol]);

  const openEditModelDialog = useCallback(
    (index: number) => {
      const target = models[index];
      if (!target) return;
      const formModel = createDraftFormModel(target);
      setEditingModelIndex(index);
      setDraftFormBase(formModel);
      modelEditor.reset(formModel);
      changeNativeDraft({ ...target });
      setModelDraftErrorField(null);
      setModelCommitError(null);
      setModelDialogOpen(true);
    },
    [changeNativeDraft, modelEditor, models],
  );

  const handleCommitModelDialog = useCallback(async (): Promise<boolean> => {
    setModelCommitError(null);
    setModelDraftErrorField(null);
    try {
      let nextModel: ProviderInstanceModel;
      if (isGenerationDraft) {
        nextModel = parseGenerationModelDraft(nativeDraftRef.current);
      } else {
        const result = await modelEditor.commit();
        if (result.status === "invalid") {
          setModelDraftErrorField(result.field);
          return false;
        }
        const previous =
          editingModelIndex !== null ? models[editingModelIndex] : undefined;
        nextModel = formModelToNativeChatModel(result.model, previous);
      }

      const duplicateIndex = models.findIndex(
        (item, idx) => item.id === nextModel.id && idx !== editingModelIndex,
      );
      if (duplicateIndex !== -1) {
        setModelCommitError(`模型 ${nextModel.id} 已存在`);
        return false;
      }

      setModels((prev) => {
        if (editingModelIndex !== null) {
          return prev.map((item, idx) =>
            idx === editingModelIndex ? nextModel : item,
          );
        }
        return [...prev, nextModel];
      });
      setModelDialogOpen(false);
      return true;
    } catch (reason) {
      setModelCommitError(
        reason instanceof Error ? reason.message : String(reason),
      );
      return false;
    }
  }, [editingModelIndex, isGenerationDraft, modelEditor, models]);

  const modelDraftErrorMessage = modelDraftErrorField
    ? intl.formatMessage({
        id: `settings.modelProvider.modelMetadata.invalid.${modelDraftErrorField}`,
      })
    : null;

  const toggleDiscoveredModel = (item: DiscoveredProviderModel) => {
    setModels((prev) => {
      if (prev.some((existing) => existing.id === item.id)) {
        return prev.filter((existing) => existing.id !== item.id);
      }
      return [...prev, discoveredToNativeModel(item)];
    });
  };

  const handleDiscover = async () => {
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (!cleanKey) {
      setError("请填写 API Key 后再获取模型");
      return;
    }
    setDiscovering(true);
    setError(null);
    try {
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            protocol,
            baseUrl: requestBaseUrl,
            apiKey: cleanKey,
            ...(headers ? { headers } : {}),
          }),
        },
      );
      setDiscovered(response.models);
      setDiscoverFilter("");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "获取模型失败，请检查接口地址和 API Key",
      );
    } finally {
      setDiscovering(false);
    }
  };

  const filteredDiscovered = useMemo(() => {
    const lower = discoverFilter.trim().toLowerCase();
    return lower
      ? discovered.filter(
          (item) =>
            item.id.toLowerCase().includes(lower) ||
            item.name.toLowerCase().includes(lower),
        )
      : discovered;
  }, [discovered, discoverFilter]);

  const visibleDiscovered = useMemo(
    () => filteredDiscovered.slice(0, 60),
    [filteredDiscovered],
  );

  const handleSave = async () => {
    if (saving) return;
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (selectedDriver && !requestBaseUrl) {
      setError("请填写供应商的接口地址");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const compat = mergeProviderCompat(undefined, {
        ...(isChatProtocol && openaiChatApi ? { chatApi: openaiChatApi } : {}),
        ...(isChatProtocol ? { endpoints } : {}),
        mediaBaseUrl,
        mediaProtocol,
        ...(templateCodeUi ? { codeUi: templateCodeUi } : {}),
      });
      const created = await surfaceJson<ProviderInstanceResponse>(
        "/api/provider-instances",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: name.trim() || derivedName,
            protocol,
            ...(requestBaseUrl ? { baseUrl: requestBaseUrl } : {}),
            ...(cleanKey ? { apiKey: cleanKey } : {}),
            ...(headers ? { headers } : {}),
            ...(compat ? { compat } : {}),
            models,
            enabled: true,
          }),
        },
      );
      await providerSettingsService.refresh("add-provider");
      onOpenChange(false);
      onCreated(created.id, models.length, selectedDriver);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "创建供应商失败，请重试。",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="add-provider-dialog"
          className="flex max-h-[90vh] w-[min(92vw,780px)] flex-col gap-5 overflow-clip p-6 sm:max-w-[780px]"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {mode !== "choose" && !initialDriver ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="返回选择方式"
                  onClick={() => setMode("choose")}
                  className="-ml-1.5"
                >
                  <ChevronLeftIcon className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
              <span>{initialDriver ? "添加供应商" : MODE_TITLES[mode]}</span>
            </DialogTitle>
            <DialogDescription className="sr-only">
              选择方式或填写供应商连接与模型
            </DialogDescription>
          </DialogHeader>

          {mode === "choose" ? (
            <div
              data-testid="add-provider-chooser"
              className="flex min-h-0 flex-1 flex-col gap-5"
            >
              <div className="grid grid-cols-1 gap-3 py-2 sm:grid-cols-2">
                {ADD_PROVIDER_CHOICES.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      data-testid={`add-provider-choice-${item.value}`}
                      onClick={() => setMode(item.value)}
                      className="flex items-center gap-3.5 rounded-xl border border-border bg-surface/60 px-4 py-4 text-left transition-colors hover:border-border-hover hover:bg-hover"
                    >
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground">
                        <Icon className="size-5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="block text-ui-base font-medium text-foreground">
                          {item.label}
                        </span>
                        <span className="block truncate text-ui-caption text-foreground-subtle">
                          {item.caption}
                        </span>
                      </span>
                      <ChevronRightIcon
                        className="size-4 shrink-0 text-foreground-subtlest"
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>

              <div className="flex shrink-0 items-center justify-end border-t border-border pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : mode === "templates" ? (
            <div
              data-testid="provider-templates-panel"
              className="flex min-h-0 flex-1 flex-col gap-4"
            >
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                <Input
                  value={templateSearch}
                  onChange={(event) => setTemplateSearch(event.target.value)}
                  placeholder="搜索模板名称"
                  className="h-9 text-ui-base"
                />
                {filteredTemplates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border bg-surface/40 px-4 py-10 text-center text-ui-caption text-foreground-subtle">
                    暂无可用模板
                  </div>
                ) : (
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
                          data-testid={testId(
                            TID_MODEL_PROVIDER_TEMPLATE_ITEM,
                            template.templateId,
                          )}
                          onClick={() =>
                            handleChooseTemplate(template.templateId)
                          }
                          className="flex min-h-14 min-w-0 items-center gap-3 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-border-hover hover:bg-hover"
                        >
                          <ProviderLogo
                            logo={template.config.logo ?? null}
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
                )}
              </div>
              <div className="flex shrink-0 items-center justify-end border-t border-border pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : mode === "import" ? (
            <div
              data-testid="provider-import-panel"
              className="flex min-h-0 flex-1 flex-col gap-4"
            >
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                <textarea
                  aria-label="配置内容"
                  value={rawConfigText}
                  onChange={(event) => setRawConfigText(event.target.value)}
                  placeholder="粘贴 curl 命令 · .env 或 JSON 配置"
                  rows={7}
                  className="w-full resize-none rounded-lg border border-input-border bg-input px-3.5 py-3 font-mono text-ui-base text-foreground placeholder:text-foreground-subtlest outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
                />

                {rawConfigText.trim() ? (
                  parsedConfigPreview ? (
                    <div className="space-y-2 rounded-lg border border-border bg-surface/60 p-3.5 text-ui-caption">
                      <div className="text-ui-base font-medium text-foreground">
                        已识别配置
                      </div>
                      <div className="space-y-1.5 text-foreground-subtle">
                        {parsedConfigPreview.protocol ? (
                          <div className="flex items-center justify-between gap-3">
                            <span>接口类型</span>
                            <span className="font-mono text-foreground">
                              {parsedConfigPreview.chatApi
                                ? chatApiLabel(parsedConfigPreview.chatApi)
                                : protocolLabel(parsedConfigPreview.protocol)}
                            </span>
                          </div>
                        ) : null}
                        {parsedConfigPreview.baseUrl ? (
                          <div className="flex items-center justify-between gap-3">
                            <span className="shrink-0">接口地址</span>
                            <span className="truncate font-mono text-foreground">
                              {parsedConfigPreview.baseUrl}
                            </span>
                          </div>
                        ) : null}
                        {parsedConfigPreview.apiKey ? (
                          <div className="flex items-center justify-between gap-3">
                            <span>API Key</span>
                            <span className="font-mono text-foreground">
                              {maskKeyPreview(parsedConfigPreview.apiKey)}
                            </span>
                          </div>
                        ) : null}
                        {parsedConfigPreview.modelIds?.length ? (
                          <div className="flex items-center justify-between gap-3">
                            <span className="shrink-0">模型</span>
                            <span className="truncate font-mono text-foreground">
                              {parsedConfigPreview.modelIds.join(" · ")}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-border bg-surface/40 px-3.5 py-3 text-ui-caption text-foreground-subtle">
                      未能识别地址或密钥
                    </div>
                  )
                ) : null}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  disabled={!parsedConfigPreview}
                  onClick={handleApplyRawConfig}
                >
                  填入并继续
                </Button>
              </div>
            </div>
          ) : mode === "magpie" ? (
            <MagpieConnectPanel
              active={open && mode === "magpie"}
              existingProviders={existingProviders}
              onCancel={() => onOpenChange(false)}
              onConnected={(providerId) => onCreated(providerId, 0)}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-5">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                {pasteNotice ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3.5 py-2 text-ui-caption text-primary">
                    <span>{pasteNotice}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="关闭提示"
                      onClick={() => setPasteNotice(null)}
                      className="size-6 text-primary/70 hover:text-primary"
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                ) : null}

                <ProviderFieldRow label="名称" htmlFor={nameId}>
                  <Input
                    id={nameId}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={
                      baseUrl.trim() ? derivedName : "可选 · 默认使用网站名称"
                    }
                    className="h-10 w-full text-ui-base"
                  />
                </ProviderFieldRow>

                {!initialDriver ? (
                  <ProviderFieldRow label="接口类型">
                    <ProviderApiFormatSelect
                      value={
                        CHAT_APIS.find((item) => item.api === chatApi)
                          ?.apiFormat ?? "openai-chat-completions"
                      }
                      nativeProtocol={isChatProtocol ? undefined : protocol}
                      disabled={saving}
                      onChange={(format) =>
                        setApi(
                          chatApiToProviderProtocol(
                            providerApiTypeToChatApi(format),
                          ),
                        )
                      }
                      onNativeProtocolChange={(protocol, chatApi) => {
                        if (selectedDriver) handleDriverChange("", protocol);
                        setApi({ protocol, ...(chatApi ? { chatApi } : {}) });
                      }}
                    />
                  </ProviderFieldRow>
                ) : null}

                <ProviderFieldRow label="接口地址" htmlFor={baseUrlId}>
                  <Input
                    id={baseUrlId}
                    value={baseUrl}
                    onChange={(event) =>
                      handleBaseUrlChange(event.target.value)
                    }
                    placeholder={
                      selectedDriver
                        ? "https://…"
                        : defaultBaseUrlForProtocol(protocol)
                    }
                    className="h-10 w-full font-mono text-ui-base"
                  />
                </ProviderFieldRow>

                <ProviderFieldRow label="API Key" htmlFor={apiKeyId}>
                  <div className="relative min-w-0">
                    <Input
                      id={apiKeyId}
                      type={apiKeyVisible ? "text" : "password"}
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      onPaste={(event) => {
                        const text = event.clipboardData.getData("text");
                        const cleaned = sanitizeApiKeyInput(text);
                        if (cleaned !== text) {
                          event.preventDefault();
                          setApiKey(cleaned);
                        }
                      }}
                      placeholder="sk-..."
                      className="h-10 w-full pr-10 font-mono text-ui-base"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={apiKeyVisible ? "隐藏密钥" : "显示密钥"}
                      className="absolute top-1/2 right-1.5 -translate-y-1/2"
                      onClick={() => setApiKeyVisible((value) => !value)}
                    >
                      {apiKeyVisible ? (
                        <EyeOffIcon className="size-4" />
                      ) : (
                        <EyeIcon className="size-4" />
                      )}
                    </Button>
                  </div>
                </ProviderFieldRow>

                {initialDriver ? (
                  <ProviderFieldRow label="图片和视频">
                    <span className="text-ui-base wrap-anywhere">
                      {initialDriver.currentVersion.manifest.name} ·{" "}
                      {initialDriver.currentVersion.manifest.models.length}{" "}
                      个模型
                    </span>
                  </ProviderFieldRow>
                ) : isChatProtocol && drivers.length > 0 ? (
                  <ProviderFieldRow label="图片和视频">
                    <Select
                      value={driverId || "_builtin"}
                      disabled={saving}
                      onValueChange={(id) =>
                        handleDriverChange(id === "_builtin" ? "" : id)
                      }
                    >
                      <SelectTrigger
                        aria-label="图片和视频"
                        className="h-10 w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="_builtin">使用供应商接口</SelectItem>
                        <SelectGroup>
                          <SelectLabel>已安装的驱动</SelectLabel>
                          {drivers.map(
                            ({ id, currentVersion: { manifest } }) => (
                              <SelectItem key={id} value={id}>
                                {manifest.name} · {manifest.models.length}{" "}
                                个模型
                              </SelectItem>
                            ),
                          )}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    {selectedDriver ? (
                      <p className="mt-1 text-ui-caption text-foreground-subtle">
                        连接后可在画布直接选用
                      </p>
                    ) : null}
                  </ProviderFieldRow>
                ) : null}

                {!initialDriver ? (
                  <>
                    {isChatProtocol && requestBaseUrl ? (
                      <ProviderApiDetectionControls
                        protocol={protocol}
                        baseUrl={requestBaseUrl}
                        apiKey={apiKey}
                        headers={headers}
                        endpoints={endpoints}
                        models={models}
                        disabled={saving || discovering}
                        onApplyResults={handleApplyDetection}
                        renderExtraActions={
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={discovering || saving}
                            onClick={() => void handleDiscover()}
                          >
                            {discovering ? (
                              <Loader2Icon className="size-3.5 animate-spin" />
                            ) : (
                              <RefreshCwIcon className="size-3.5" />
                            )}
                            获取模型
                          </Button>
                        }
                      />
                    ) : null}

                    <ProviderEndpoints
                      endpoints={endpoints}
                      primaryBaseUrl={baseUrl}
                      mediaBaseUrl={mediaBaseUrl}
                      mediaProtocol={mediaProtocol}
                      showChatEndpoints={isChatProtocol}
                      showMediaOptions={
                        Boolean(mediaBaseUrl || mediaProtocol) ||
                        (isChatProtocol && !selectedDriver)
                      }
                      disabled={saving}
                      onEndpointsChange={setEndpoints}
                      onMediaBaseUrlChange={setMediaBaseUrl}
                      onMediaProtocolChange={setMediaProtocol}
                      extraContent={
                        headers && Object.keys(headers).length > 0 ? (
                          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3 text-ui-caption text-foreground-subtle">
                            <span className="truncate font-mono">
                              自定义请求头：{Object.keys(headers).join(" · ")}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setHeaders(undefined)}
                              className="h-7 px-2 text-foreground-subtle hover:text-foreground"
                            >
                              清除
                            </Button>
                          </div>
                        ) : null
                      }
                    />

                    <div className="space-y-3 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-ui-base font-medium text-foreground-subtle">
                          模型列表
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          data-testid="add-provider-add-model-button"
                          onClick={openAddModelDialog}
                        >
                          <PlusIcon className="size-3.5" aria-hidden="true" />
                          添加模型
                        </Button>
                      </div>

                      {models.length > 0 ? (
                        <div className="divide-y divide-border rounded-lg border border-border bg-surface/50">
                          {models.map((item, index) => (
                            <div
                              key={item.id}
                              className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <span className="min-w-0 font-mono text-ui-base wrap-anywhere text-foreground sm:flex-1 sm:truncate">
                                {item.id}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                                <ModelApiSelect
                                  model={item}
                                  disabled={saving}
                                  onChange={(nextModel) =>
                                    setModels((prev) =>
                                      prev.map((entry, idx) =>
                                        idx === index ? nextModel : entry,
                                      ),
                                    )
                                  }
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`编辑 ${item.id}`}
                                  title="编辑"
                                  onClick={() => openEditModelDialog(index)}
                                  className="size-7 text-foreground-subtle hover:text-foreground"
                                >
                                  <Pencil
                                    className="size-3.5"
                                    aria-hidden="true"
                                  />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`移除 ${item.id}`}
                                  title="移除"
                                  onClick={() =>
                                    setModels((prev) =>
                                      prev.filter(
                                        (entry) => entry.id !== item.id,
                                      ),
                                    )
                                  }
                                  className="size-7 text-foreground-subtle hover:text-foreground"
                                >
                                  <XIcon
                                    className="size-3.5"
                                    aria-hidden="true"
                                  />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {discovered.length > 0 ? (
                        <div className="space-y-2.5 rounded-lg border border-border bg-surface/40 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <Input
                              value={discoverFilter}
                              onChange={(event) =>
                                setDiscoverFilter(event.target.value)
                              }
                              placeholder={`筛选已发现 ${discovered.length} 个模型`}
                              className="h-9 flex-1 text-ui-base"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="text-foreground-subtle hover:text-foreground"
                              onClick={() => {
                                const additions = visibleDiscovered
                                  .filter(
                                    (item) => !selectedModelIds.has(item.id),
                                  )
                                  .map(discoveredToNativeModel);
                                setModels((prev) => [...prev, ...additions]);
                              }}
                            >
                              全选当前页
                            </Button>
                          </div>
                          <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
                            {visibleDiscovered.map((item) => {
                              const active = selectedModelIds.has(item.id);
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => toggleDiscoveredModel(item)}
                                  className={`rounded-md border px-2.5 py-1 font-mono text-ui-base transition-colors ${
                                    active
                                      ? "border-primary bg-primary/10 text-primary"
                                      : "border-border bg-card text-foreground-subtle hover:text-foreground"
                                  }`}
                                >
                                  {item.id}
                                </button>
                              );
                            })}
                          </div>
                          {filteredDiscovered.length >
                          visibleDiscovered.length ? (
                            <div className="text-ui-caption text-foreground-subtle">
                              显示前 {visibleDiscovered.length} / 共{" "}
                              {filteredDiscovered.length} 个
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </>
                ) : null}
                {error ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-caption text-destructive"
                  >
                    {error}
                  </div>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : null}
                  {selectedDriver ? "保存并连接驱动" : "保存供应商"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ProviderModelMetadataDialog
        mode={editingModelIndex !== null ? "edit" : "add"}
        hideTrigger
        open={modelDialogOpen}
        draft={modelEditor.draft}
        draftErrorMessage={modelCommitError ?? modelDraftErrorMessage}
        draftErrorField={modelDraftErrorField}
        {...(modelEditor.inheritedConfig
          ? { inheritedConfig: modelEditor.inheritedConfig }
          : {})}
        overrideFields={modelEditor.overrides}
        onOpenChange={(nextOpen) => {
          setModelDialogOpen(nextOpen);
          if (!nextOpen) {
            setModelDraftErrorField(null);
            setModelCommitError(null);
          }
        }}
        onDraftChange={(patch: Partial<ProviderModelDraftValues>) => {
          modelEditor.change(patch);
          setModelDraftErrorField(null);
          setModelCommitError(null);
        }}
        onRestore={() => {
          setModelDraftErrorField(null);
          setModelCommitError(null);
          void modelEditor.restore().catch(() => undefined);
        }}
        onCommit={handleCommitModelDialog}
        headerContent={
          <div className="flex items-center justify-between gap-4 pt-2">
            <span className="text-ui-base font-medium text-foreground-subtle">
              用途
            </span>
            <Select
              value={nativeDraft.capability}
              onValueChange={(value) => {
                const nextCap = modelCapabilitySchema.parse(value);
                changeNativeDraft({
                  ...nativeDraftRef.current,
                  capability: nextCap,
                });
                setModelDraftErrorField(null);
                setModelCommitError(null);
              }}
            >
              <SelectTrigger
                aria-label="用途"
                className="h-10 w-56 text-ui-base"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="chat">对话</SelectItem>
                <SelectItem value="image">图像</SelectItem>
                <SelectItem value="image-edit">图像编辑</SelectItem>
                <SelectItem value="video">视频</SelectItem>
                <SelectItem value="asr">语音识别</SelectItem>
                <SelectItem value="tts">语音合成</SelectItem>
                <SelectItem value="audio">音频</SelectItem>
                <SelectItem value="embedding">向量</SelectItem>
                <SelectItem value="rerank">重排</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
        {...(isGenerationDraft
          ? {
              editorContent: (
                <GenerationModelFields
                  hideCapability
                  model={nativeDraft}
                  onChange={changeNativeDraft}
                />
              ),
            }
          : {})}
      />
    </>
  );
}
