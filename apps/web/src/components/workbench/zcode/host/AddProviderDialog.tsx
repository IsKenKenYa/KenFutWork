import {
  type DiscoveredProviderModel,
  type ModelCapability,
  modelCapabilitySchema,
  type ProviderInstanceModel,
  type ProviderInstanceResponse,
  type ProviderModelDiscoverResponse,
  type ProviderProtocol,
} from "@kenfutwork/shared";
import {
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
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { useServices } from "@zui/hooks/useServices.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import type { ProviderSettingsFormModel } from "@zui/lib/providerSettingsFormTypes.js";
import { ProviderLogo } from "@zui/settings/model-provider-section/ProviderLogo.js";
import type { ProviderModelDraftValues } from "@zui/settings/model-provider-section/ProviderModelMetadata.js";
import { ProviderModelMetadataDialog } from "@zui/settings/model-provider-section/ProviderModelMetadataDialog.js";
import { useProviderModelDraft } from "@zui/settings/model-provider-section/useProviderModelDraft.js";
import {
  ActivityIcon,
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

type ProtocolCategory = "text" | "creation";

type ChatProtocolOption =
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "gemini";

const ADD_PROVIDER_CHOICES: readonly {
  value: Exclude<AddProviderMode, "choose">;
  label: string;
  caption: string;
  icon: typeof LayoutGridIcon;
}[] = [
  {
    value: "templates",
    label: "选择模板",
    caption: "从预设快速创建",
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
    caption: "探测本机网关并同步模型",
    icon: RefreshCwIcon,
  },
  {
    value: "custom",
    label: "自定义",
    caption: "手动配置协议与模型",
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

const CHAT_PROTOCOL_OPTIONS: readonly {
  value: ChatProtocolOption;
  label: string;
}[] = [
  { value: "openai-chat", label: "OpenAI Chat" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Gemini" },
];

const MEDIA_PROTOCOL_OPTIONS: readonly {
  value: ProviderProtocol;
  label: string;
}[] = [
  { value: "apimart", label: "APIMart" },
  { value: "grsai", label: "GRSAI" },
  { value: "volces", label: "Volcengine" },
  { value: "google-image", label: "Google Image" },
  { value: "replicate", label: "Replicate" },
  { value: "metaso", label: "Metaso" },
];

const DEFAULT_BASE_URLS: Partial<Record<ProviderProtocol, string>> = {
  "openai-compatible": "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  apimart: "https://api.apimart.ai",
  grsai: "https://grsai.dakka.com.cn",
  volces: "https://ark.cn-beijing.volces.com/api/v3",
  "google-image": "https://generativelanguage.googleapis.com/v1beta",
  replicate: "https://api.replicate.com/v1",
  metaso: "https://metaso.cn",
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

function isChatSelection(
  selection: ChatProtocolOption | ProviderProtocol,
): selection is ChatProtocolOption {
  return (
    selection === "openai-chat" ||
    selection === "openai-responses" ||
    selection === "anthropic" ||
    selection === "gemini"
  );
}

function resolveSelectionProtocol(
  selection: ChatProtocolOption | ProviderProtocol,
): { protocol: ProviderProtocol; chatApi?: "completions" | "responses" } {
  if (selection === "openai-chat") {
    return { protocol: "openai-compatible", chatApi: "completions" };
  }
  if (selection === "openai-responses") {
    return { protocol: "openai-compatible", chatApi: "responses" };
  }
  if (selection === "anthropic") return { protocol: "anthropic" };
  if (selection === "gemini") return { protocol: "gemini" };
  return { protocol: selection };
}

function defaultModelCapability(protocol: ProviderProtocol): ModelCapability {
  if (
    protocol === "openai-compatible" ||
    protocol === "anthropic" ||
    protocol === "gemini"
  ) {
    return "chat";
  }
  return "image";
}

function createDraftFormModel(
  existing?: ProviderInstanceModel,
): ProviderSettingsFormModel {
  const inputModalities = existing?.modalities?.input ?? [];
  const supportsImage =
    existing?.vision === true || inputModalities.includes("image");
  const supportsVideo = inputModalities.includes("video");
  const supportsAudio = inputModalities.includes("audio");
  const supportsPdf = inputModalities.includes("pdf");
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
            supportsVideo,
            supportsAudio,
            supportsPdf,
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
        supportsVideo,
        supportsAudio,
        supportsPdf,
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
    modelId: existing?.id ?? "",
    config,
    personalConfig,
    inheritedConfig: DEFAULT_DRAFT_CHAT_INHERITED_CONFIG,
    builtin: false,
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

  const inputModalities: Array<"text" | "image" | "video" | "audio" | "pdf"> = [
    "text",
  ];
  if (inputFormat?.supportsImage) inputModalities.push("image");
  if (inputFormat?.supportsVideo) inputModalities.push("video");
  if (inputFormat?.supportsAudio) inputModalities.push("audio");
  if (inputFormat?.supportsPdf) inputModalities.push("pdf");

  return {
    ...(previous ?? {}),
    id,
    name: previous?.name && previous.id === id ? previous.name : id,
    capability: "chat",
    enabled: formModel.config.enabled !== false,
    ...(props?.contextWindow ? { contextWindow: props.contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    ...(inputFormat?.supportsImage ? { vision: true } : { vision: false }),
    ...(reasoningValues.length > 0
      ? { reasoning: true, reasoningEfforts: reasoningValues }
      : {}),
    modalities: {
      input: inputModalities,
      output: ["text"],
    },
  };
}

export function AddProviderDialog({
  open,
  onOpenChange,
  initialMode = "choose",
  initialPaste,
  providerTemplates = [],
  existingProviders = [],
  onCreated,
  onSelectTemplate,
  onMagpieConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: AddProviderMode;
  initialPaste?: ParsedProviderPaste | null | undefined;
  providerTemplates?: ProviderSettingsView["providerTemplates"];
  existingProviders?: readonly ProviderInstanceResponse[];
  onCreated: (providerId: string, modelCount: number) => void;
  onSelectTemplate: (templateId: string) => Promise<void>;
  onMagpieConnected: (providerId: string) => void;
}) {
  const { providerSettingsService } = useServices();
  const { intl, locale } = useZCodeIntl();
  const baseUrlId = useId();
  const apiKeyId = useId();
  const nameId = useId();

  const [mode, setMode] = useState<AddProviderMode>(initialMode);
  const [templateSearch, setTemplateSearch] = useState("");
  const [creatingFromTemplate, setCreatingFromTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [rawConfigText, setRawConfigText] = useState("");

  const [protocolCategory, setProtocolCategory] =
    useState<ProtocolCategory>("text");
  const [selection, setSelection] = useState<
    ChatProtocolOption | ProviderProtocol
  >("openai-chat");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [headers, setHeaders] = useState<Record<string, string> | undefined>(
    undefined,
  );
  const [models, setModels] = useState<ProviderInstanceModel[]>([]);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connFeedback, setConnFeedback] = useState<string | null>(null);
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
    if (parsed.protocol) {
      if (parsed.protocol === "openai-compatible") {
        setProtocolCategory("text");
        setSelection(
          parsed.chatApi === "responses" ? "openai-responses" : "openai-chat",
        );
      } else if (
        parsed.protocol === "anthropic" ||
        parsed.protocol === "gemini"
      ) {
        setProtocolCategory("text");
        setSelection(parsed.protocol);
      } else {
        setProtocolCategory("creation");
        setSelection(parsed.protocol);
      }
      tags.push("协议");
    }
    if (parsed.baseUrl) {
      setBaseUrl(parsed.baseUrl);
      tags.push("地址");
    }
    if (parsed.apiKey) {
      setApiKey(parsed.apiKey);
      tags.push("Key");
    }
    if (parsed.name) {
      setName(parsed.name);
    }
    if (parsed.headers && Object.keys(parsed.headers).length > 0) {
      setHeaders(parsed.headers);
      tags.push("请求头");
    }
    if (parsed.modelIds?.length) {
      const cap = defaultModelCapability(
        parsed.protocol ?? "openai-compatible",
      );
      setModels((prev) => {
        const existing = new Set(prev.map((item) => item.id));
        const next = [...prev];
        for (const id of parsed.modelIds ?? []) {
          if (!existing.has(id)) {
            next.push({ id, name: id, capability: cap, enabled: true });
          }
        }
        return next;
      });
      tags.push("模型");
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
    setCreatingFromTemplate(false);
    setTemplateError(null);
    setRawConfigText("");
    setProtocolCategory("text");
    setSelection("openai-chat");
    setName("");
    setBaseUrl("");
    setApiKey("");
    setApiKeyVisible(false);
    setHeaders(undefined);
    setModels([]);
    setPasteNotice(null);
    setConnFeedback(null);
    setDiscovered([]);
    setDiscoverFilter("");
    setError(null);
    setModelDialogOpen(false);
    setEditingModelIndex(null);
    if (initialPaste) {
      applyParsed(initialPaste);
    }
  }, [open, initialMode, initialPaste]);

  const { protocol, chatApi } = resolveSelectionProtocol(selection);
  const isChatProtocol = isChatSelection(selection);

  const handleCategoryChange = (nextCategory: ProtocolCategory) => {
    setProtocolCategory(nextCategory);
    if (nextCategory === "text" && !isChatSelection(selection)) {
      setSelection("openai-chat");
    } else if (nextCategory === "creation" && isChatSelection(selection)) {
      setSelection("apimart");
    }
  };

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

  const handleChooseTemplate = async (templateId: string) => {
    if (creatingFromTemplate) return;
    setCreatingFromTemplate(true);
    setTemplateError(null);
    try {
      await onSelectTemplate(templateId);
      onOpenChange(false);
    } catch (reason) {
      setTemplateError(
        reason instanceof Error ? reason.message : "从模板创建失败，请重试。",
      );
    } finally {
      setCreatingFromTemplate(false);
    }
  };

  const handleApplyRawConfig = () => {
    if (!parsedConfigPreview) return;
    applyParsed(parsedConfigPreview);
    setMode("custom");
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

  const handleTestConnection = async () => {
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (!cleanKey) {
      setError("请先填写 API Key 再测试连接。");
      return;
    }
    setTestingConn(true);
    setError(null);
    setConnFeedback(null);
    const started = Date.now();
    try {
      const effectiveBase =
        baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || undefined;
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            protocol,
            ...(effectiveBase ? { baseUrl: effectiveBase } : {}),
            apiKey: cleanKey,
            ...(headers ? { headers } : {}),
          }),
        },
      );
      const elapsed = Math.max(1, Date.now() - started);
      setConnFeedback(`连通 · ${response.models.length} 个模型 · ${elapsed}ms`);
      if (discovered.length === 0 && response.models.length > 0) {
        setDiscovered(response.models);
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "测试连接失败，请核对地址与密钥。",
      );
    } finally {
      setTestingConn(false);
    }
  };

  const handleDiscover = async () => {
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (!cleanKey) {
      setError("请先填写 API Key 再拉取模型列表。");
      return;
    }
    setDiscovering(true);
    setError(null);
    try {
      const effectiveBase =
        baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || undefined;
      const response = await surfaceJson<ProviderModelDiscoverResponse>(
        "/api/provider-instances/discover-models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            protocol,
            ...(effectiveBase ? { baseUrl: effectiveBase } : {}),
            apiKey: cleanKey,
            ...(headers ? { headers } : {}),
          }),
        },
      );
      setDiscovered(response.models);
      setDiscoverFilter("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "拉取远端模型失败，请重试。",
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
    const cleanUrl = baseUrl.trim() || DEFAULT_BASE_URLS[protocol] || "";
    const cleanKey = sanitizeApiKeyInput(apiKey);
    if (protocol === "openai-compatible" && !cleanUrl) {
      setError("请填写网关地址。");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await surfaceJson<ProviderInstanceResponse>(
        "/api/provider-instances",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: name.trim() || derivedName,
            protocol,
            ...(cleanUrl ? { baseUrl: cleanUrl } : {}),
            ...(cleanKey ? { apiKey: cleanKey } : {}),
            ...(headers ? { headers } : {}),
            ...(chatApi ? { compat: { chatApi } } : {}),
            models,
            enabled: true,
          }),
        },
      );
      await providerSettingsService.refresh("add-provider");
      onOpenChange(false);
      onCreated(created.id, models.length);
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
              {mode !== "choose" ? (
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
              <span>{MODE_TITLES[mode]}</span>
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
                        <span className="block truncate text-ui-xs text-foreground-subtle">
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
                {filteredTemplates.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border bg-surface/40 px-4 py-10 text-center text-ui-sm text-foreground-subtle">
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
                          disabled={creatingFromTemplate}
                          data-testid={testId(
                            TID_MODEL_PROVIDER_TEMPLATE_ITEM,
                            template.templateId,
                          )}
                          onClick={() =>
                            void handleChooseTemplate(template.templateId)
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
                )}
              </div>
              <div className="flex shrink-0 items-center justify-end border-t border-border pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={creatingFromTemplate}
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
                  className="w-full resize-none rounded-lg border border-input-border bg-input px-3.5 py-3 font-mono text-ui-sm text-foreground placeholder:text-foreground-subtlest outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
                />

                {rawConfigText.trim() ? (
                  parsedConfigPreview ? (
                    <div className="space-y-2 rounded-lg border border-border bg-surface/60 p-3.5 text-ui-sm">
                      <div className="font-medium text-foreground">
                        已识别配置
                      </div>
                      <div className="space-y-1.5 text-foreground-subtle">
                        {parsedConfigPreview.protocol ? (
                          <div className="flex items-center justify-between gap-3">
                            <span>协议</span>
                            <span className="font-mono text-foreground">
                              {parsedConfigPreview.protocol}
                              {parsedConfigPreview.chatApi
                                ? ` (${parsedConfigPreview.chatApi})`
                                : ""}
                            </span>
                          </div>
                        ) : null}
                        {parsedConfigPreview.baseUrl ? (
                          <div className="flex items-center justify-between gap-3">
                            <span className="shrink-0">网关地址</span>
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
                    <div className="rounded-lg border border-dashed border-border bg-surface/40 px-3.5 py-3 text-ui-sm text-foreground-subtle">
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
              onConnected={onMagpieConnected}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-5">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
                {pasteNotice ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3.5 py-2 text-ui-sm text-primary">
                    <span>{pasteNotice}</span>
                    <button
                      type="button"
                      aria-label="关闭提示"
                      onClick={() => setPasteNotice(null)}
                      className="text-primary/70 hover:text-primary"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                ) : null}

                <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
                  <label
                    htmlFor={nameId}
                    className="text-ui-base font-medium text-foreground-subtle"
                  >
                    名称
                  </label>
                  <Input
                    id={nameId}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={derivedName}
                    className="h-10 w-full text-ui-base"
                  />
                </div>

                <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
                  <span className="text-ui-base font-medium text-foreground-subtle">
                    协议
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      role="tablist"
                      aria-label="协议类型"
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface p-1"
                    >
                      {(
                        [
                          { value: "text", label: "文本" },
                          { value: "creation", label: "创作" },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.value}
                          type="button"
                          role="tab"
                          aria-selected={protocolCategory === cat.value}
                          onClick={() => handleCategoryChange(cat.value)}
                          className={`rounded-md px-3 py-1.5 text-ui-base font-medium transition-colors ${
                            protocolCategory === cat.value
                              ? "bg-card text-foreground shadow-xs"
                              : "text-foreground-subtle hover:text-foreground"
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>

                    {protocolCategory === "text" ? (
                      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface p-1">
                        {CHAT_PROTOCOL_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            onClick={() => setSelection(option.value)}
                            className={`rounded-md px-3 py-1.5 text-ui-base font-medium transition-colors ${
                              selection === option.value
                                ? "bg-card text-foreground shadow-xs"
                                : "text-foreground-subtle hover:text-foreground"
                            }`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <Select
                        value={
                          isChatSelection(selection) ? "apimart" : selection
                        }
                        onValueChange={(value) =>
                          setSelection(value as ProviderProtocol)
                        }
                      >
                        <SelectTrigger
                          aria-label="创作协议"
                          className="h-10 w-44 text-ui-base"
                        >
                          <SelectValue placeholder="选择协议" />
                        </SelectTrigger>
                        <SelectContent>
                          {MEDIA_PROTOCOL_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
                  <label
                    htmlFor={baseUrlId}
                    className="text-ui-base font-medium text-foreground-subtle"
                  >
                    网关地址
                  </label>
                  <Input
                    id={baseUrlId}
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder={DEFAULT_BASE_URLS[protocol] ?? "https://..."}
                    className="h-10 w-full font-mono text-ui-base"
                  />
                </div>

                <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-4">
                  <label
                    htmlFor={apiKeyId}
                    className="text-ui-base font-medium text-foreground-subtle"
                  >
                    API Key
                  </label>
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
                </div>

                <div className="space-y-3 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-ui-base font-medium text-foreground-subtle">
                      模型列表
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {isChatProtocol ? (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={testingConn || discovering}
                            onClick={() => void handleTestConnection()}
                          >
                            {testingConn ? (
                              <Loader2Icon className="size-3.5 animate-spin" />
                            ) : (
                              <ActivityIcon className="size-3.5" />
                            )}
                            测试连接
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={discovering || testingConn}
                            onClick={() => void handleDiscover()}
                          >
                            {discovering ? (
                              <Loader2Icon className="size-3.5 animate-spin" />
                            ) : (
                              <RefreshCwIcon className="size-3.5" />
                            )}
                            拉取模型
                          </Button>
                        </>
                      ) : null}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid="add-provider-add-model-button"
                        onClick={openAddModelDialog}
                      >
                        <PlusIcon className="size-3.5" aria-hidden="true" />
                        添加
                      </Button>
                    </div>
                  </div>

                  {connFeedback ? (
                    <div className="text-ui-sm text-success">
                      {connFeedback}
                    </div>
                  ) : null}

                  {models.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {models.map((item, index) => (
                        <span
                          key={item.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-ui-sm text-foreground"
                        >
                          <span>{item.id}</span>
                          <button
                            type="button"
                            aria-label={`编辑 ${item.id}`}
                            title="编辑"
                            onClick={() => openEditModelDialog(index)}
                            className="text-foreground-subtle hover:text-foreground"
                          >
                            <Pencil className="size-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`移除 ${item.id}`}
                            title="移除"
                            onClick={() =>
                              setModels((prev) =>
                                prev.filter((entry) => entry.id !== item.id),
                              )
                            }
                            className="text-foreground-subtle hover:text-foreground"
                          >
                            <XIcon className="size-3.5" aria-hidden="true" />
                          </button>
                        </span>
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
                          className="h-8 flex-1 text-ui-sm"
                        />
                        <button
                          type="button"
                          className="shrink-0 text-ui-sm text-foreground-subtle hover:text-foreground"
                          onClick={() => {
                            const additions = visibleDiscovered
                              .filter((item) => !selectedModelIds.has(item.id))
                              .map(discoveredToNativeModel);
                            setModels((prev) => [...prev, ...additions]);
                          }}
                        >
                          全选显示
                        </button>
                      </div>
                      <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
                        {visibleDiscovered.map((item) => {
                          const active = selectedModelIds.has(item.id);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => toggleDiscoveredModel(item)}
                              className={`rounded-md border px-2.5 py-1 font-mono text-ui-sm transition-colors ${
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
                      {filteredDiscovered.length > visibleDiscovered.length ? (
                        <div className="text-ui-sm text-foreground-subtle">
                          显示前 {visibleDiscovered.length} / 共{" "}
                          {filteredDiscovered.length} 个
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {error ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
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
                  保存供应商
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
        inheritedConfig={modelEditor.inheritedConfig}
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
            <span className="text-ui-base text-foreground-subtle">用途</span>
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
              <SelectTrigger aria-label="用途" className="w-56">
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
        editorContent={
          isGenerationDraft ? (
            <GenerationModelFields
              hideCapability
              model={nativeDraft}
              onChange={changeNativeDraft}
            />
          ) : undefined
        }
      />
    </>
  );
}
