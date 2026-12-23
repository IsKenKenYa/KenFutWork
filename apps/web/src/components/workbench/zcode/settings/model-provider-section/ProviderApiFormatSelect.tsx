import {
  type ProviderProtocol,
  providerProtocolSchema,
} from "@kenfutwork/shared";
import type { ProviderApiType } from "@zcode/provider";
import {
  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
  TID_MODEL_PROVIDER_API_FORMAT_TRIGGER,
  testId,
} from "@zcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import {
  CHAT_APIS,
  chatApiToProviderProtocol,
  DEDICATED_MEDIA_PROTOCOLS,
  protocolLabel,
  providerApiTypeToChatApi,
} from "@zui/host/ProviderEndpoints.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { useEffect, useState } from "react";
import { SettingsSegmentedTabs } from "../SettingsSegmentedTabs";

const PROVIDER_CONNECTION_API_FORMATS: readonly ProviderApiType[] =
  CHAT_APIS.map((item) => item.apiFormat);

const PROVIDER_CONNECTION_API_FORMAT_PATHS: Record<ProviderApiType, string> = {
  "anthropic-messages": "/v1/messages",
  "openai-chat-completions": "/chat/completions",
  "openai-responses": "/responses",
  "google-generative-language": "/models/{model}:streamGenerateContent",
};

const PROVIDER_CONNECTION_API_FORMAT_TITLE_IDS: Record<
  ProviderApiType,
  string
> = {
  "anthropic-messages":
    "settings.modelProvider.apiFormat.title.anthropicMessages",
  "openai-chat-completions":
    "settings.modelProvider.apiFormat.title.chatCompletions",
  "openai-responses": "settings.modelProvider.apiFormat.title.responses",
  "google-generative-language": "settings.modelProvider.apiFormat.title.gemini",
};

export function resolveProviderConnectionApiFormatOptions(): ProviderApiType[] {
  return [...PROVIDER_CONNECTION_API_FORMATS];
}

export function resolveProviderConnectionApiFormatDisplayLabel(
  intl: { formatMessage: (descriptor: { id: string }) => string },
  format: ProviderApiType | ProviderProtocol,
): string {
  if (providerProtocolSchema.safeParse(format).success) {
    return protocolLabel(format as ProviderProtocol);
  }
  const title = intl.formatMessage({
    id: PROVIDER_CONNECTION_API_FORMAT_TITLE_IDS[format as ProviderApiType],
  });
  return `${title} (${PROVIDER_CONNECTION_API_FORMAT_PATHS[format as ProviderApiType]})`;
}

export function ProviderApiFormatSelect({
  apiFormatOptions = PROVIDER_CONNECTION_API_FORMATS,
  triggerId,
  value,
  onChange,
  nativeProtocol,
  onNativeProtocolChange,
}: {
  apiFormatOptions?: readonly ProviderApiType[];
  triggerId?: string;
  value: ProviderApiType;
  onChange: (value: ProviderApiType) => void;
  nativeProtocol?: ProviderProtocol | undefined;
  onNativeProtocolChange?: ((value: ProviderProtocol, chatApi?: "completions" | "responses") => void) | undefined;
}) {
  const { intl } = useZCodeIntl();
  const isDify = nativeProtocol === "dify-engine";
  const isNativeMedia = Boolean(nativeProtocol && !isDify);
  const canSwitchCategory = Boolean(onNativeProtocolChange) && !isDify;
  const [category, setCategory] = useState<"chat" | "media">(
    isNativeMedia ? "media" : "chat",
  );

  useEffect(() => {
    setCategory(isNativeMedia ? "media" : "chat");
  }, [isNativeMedia]);

  const options: readonly { value: string; label: string }[] = isDify
    ? [{ value: "dify-engine", label: protocolLabel("dify-engine") }]
    : category === "media"
      ? DEDICATED_MEDIA_PROTOCOLS.map((item) => ({
          value: item.value,
          label: item.label,
        }))
      : apiFormatOptions.map((format) => ({
          value: format,
          label: resolveProviderConnectionApiFormatDisplayLabel(intl, format),
        }));

  const selectValue = isDify
    ? "dify-engine"
    : category === "media"
      ? (nativeProtocol ?? "")
      : isNativeMedia
        ? ""
        : value;

  const handleValueChange = (nextValue: string) => {
    const parsedNative = providerProtocolSchema.safeParse(nextValue);
    if (parsedNative.success) {
      onNativeProtocolChange?.(parsedNative.data);
      return;
    }
    const nextFormat = nextValue as ProviderApiType;
    if (isNativeMedia && onNativeProtocolChange) {
      const mapped = chatApiToProviderProtocol(
        providerApiTypeToChatApi(nextFormat),
      );
      onNativeProtocolChange(mapped.protocol, mapped.chatApi);
      return;
    }
    onChange(nextFormat);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canSwitchCategory ? (
        <SettingsSegmentedTabs<"chat" | "media">
          value={category}
          onValueChange={setCategory}
          items={[
            { value: "chat", label: "对话" },
            { value: "media", label: "专用媒体" },
          ]}
        />
      ) : null}

      <div className="min-w-44 flex-1">
        <Select value={selectValue} onValueChange={handleValueChange}>
          <SelectTrigger
            id={triggerId}
            data-testid={TID_MODEL_PROVIDER_API_FORMAT_TRIGGER}
            size="lg"
            className="w-full justify-between"
          >
            <SelectValue
              placeholder={category === "media" ? "选择专用协议" : "选择默认接口"}
            />
          </SelectTrigger>
          <SelectContent align="start">
            {options.map((option) => (
              <SelectItem
                key={option.value}
                value={option.value}
                data-testid={testId(
                  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
                  option.value,
                )}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
