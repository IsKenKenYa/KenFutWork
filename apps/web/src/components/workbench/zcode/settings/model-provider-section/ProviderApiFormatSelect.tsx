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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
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
  disabled,
}: {
  apiFormatOptions?: readonly ProviderApiType[];
  triggerId?: string;
  value: ProviderApiType;
  onChange: (value: ProviderApiType) => void;
  nativeProtocol?: ProviderProtocol | undefined;
  disabled?: boolean;
  onNativeProtocolChange?:
    | ((value: ProviderProtocol, chatApi?: "completions" | "responses") => void)
    | undefined;
}) {
  const isDify = nativeProtocol === "dify-engine";

  const handleValueChange = (nextValue: string) => {
    const parsedNative = providerProtocolSchema.safeParse(nextValue);
    if (parsedNative.success) {
      onNativeProtocolChange?.(parsedNative.data);
      return;
    }
    const nextFormat = nextValue as ProviderApiType;
    if (nativeProtocol && onNativeProtocolChange) {
      const mapped = chatApiToProviderProtocol(
        providerApiTypeToChatApi(nextFormat),
      );
      onNativeProtocolChange(mapped.protocol, mapped.chatApi);
      return;
    }
    onChange(nextFormat);
  };

  return (
    <Select
      value={nativeProtocol ?? value}
      disabled={disabled || isDify}
      onValueChange={handleValueChange}
    >
      <SelectTrigger
        id={triggerId}
        aria-label="接口类型"
        data-testid={TID_MODEL_PROVIDER_API_FORMAT_TRIGGER}
        size="lg"
        className="h-10 w-full justify-between"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        {isDify ? (
          <SelectItem value="dify-engine">Dify</SelectItem>
        ) : (
          <SelectGroup>
            <SelectLabel>对话与通用接口</SelectLabel>
            {CHAT_APIS.filter((item) =>
              apiFormatOptions.includes(item.apiFormat),
            ).map((item) => (
              <SelectItem
                key={item.api}
                value={item.apiFormat}
                data-testid={testId(
                  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
                  item.apiFormat,
                )}
              >
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {onNativeProtocolChange && !isDify ? (
          <SelectGroup>
            <SelectSeparator />
            <SelectLabel>图片和视频</SelectLabel>
            {DEDICATED_MEDIA_PROTOCOLS.map((item) => (
              <SelectItem
                key={item.value}
                value={item.value}
                data-testid={testId(
                  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
                  item.value,
                )}
              >
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectContent>
    </Select>
  );
}
