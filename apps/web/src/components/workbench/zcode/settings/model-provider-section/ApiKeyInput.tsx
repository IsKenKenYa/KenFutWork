import { useState } from "react";
import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, XIcon } from "lucide-react";
import { TID_MODEL_PROVIDER_API_KEY_INPUT } from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { Input } from "@zui/components/ui/input.js";
import { sanitizeApiKeyInput } from "@zui/host/providerPasteParser.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import { TECHNICAL_INPUT_ATTRIBUTES } from "@zui/lib/technicalInputAttributes.js";

export function ApiKeyInput({
  value,
  visible,
  readOnly,
  credentialConfigured,
  onClear,
  onChange,
  onBlur,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  onToggleVisibility,
}: {
  value: string;
  visible: boolean;
  readOnly?: boolean;
  credentialConfigured?: boolean;
  onClear?: () => void;
  onChange: (value: string) => void;
  onBlur: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: () => void;
  onToggleVisibility: () => void;
}) {
  const { intl } = useZCodeIntl();
  const [copied, setCopied] = useState(false);
  const canClear = credentialConfigured && !value && onClear;
  const clearLabel = canClear
    ? intl.formatMessage({ id: "settings.modelProvider.clearStoredApiKey" })
    : undefined;
  const canCopy = Boolean(value.trim());

  const handleCopy = () => {
    if (!canCopy) return;
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="relative">
      <Input
        {...TECHNICAL_INPUT_ATTRIBUTES}
        type={visible && !readOnly ? "text" : "password"}
        size="lg"
        data-testid={TID_MODEL_PROVIDER_API_KEY_INPUT}
        className={canCopy ? "pr-16 h-9" : "pr-10 h-9"}
        placeholder={intl.formatMessage({
          id: credentialConfigured
            ? "settings.modelProvider.apiKeyConfiguredPlaceholder"
            : "settings.modelProvider.apiKeyPlaceholder",
        })}
        value={value}
        readOnly={readOnly}
        disabled={readOnly}
        onChange={(event) => {
          if (!readOnly) {
            onChange(event.target.value);
          }
        }}
        onPaste={(event) => {
          if (readOnly) return;
          const pasted = event.clipboardData.getData("text");
          const cleaned = sanitizeApiKeyInput(pasted);
          if (cleaned !== pasted) {
            event.preventDefault();
            onChange(cleaned);
          }
        }}
        onBlur={readOnly ? undefined : onBlur}
        onKeyDown={readOnly ? undefined : onKeyDown}
        onCompositionStart={readOnly ? undefined : onCompositionStart}
        onCompositionEnd={readOnly ? undefined : onCompositionEnd}
      />
      <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
        {canCopy ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="复制密钥"
            title="复制密钥"
            onClick={handleCopy}
          >
            {copied ? (
              <CheckIcon className="size-3.5 text-success" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={readOnly}
          aria-label={clearLabel}
          title={clearLabel}
          onClick={canClear ? onClear : onToggleVisibility}
        >
          {canClear ? (
            <XIcon className="size-3.5" />
          ) : visible ? (
            <EyeOffIcon className="size-3.5" />
          ) : (
            <EyeIcon className="size-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}
