import { CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, XIcon } from "lucide-react";
import { useState } from "react";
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
  const [cleanedReason, setCleanedReason] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canClear = credentialConfigured && !value && onClear;
  const clearLabel = canClear
    ? intl.formatMessage({ id: "settings.modelProvider.clearStoredApiKey" })
    : undefined;
  const canCopy = Boolean(value.trim());

  const handleCopy = () => {
    if (!canCopy || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value.trim()).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };

  return (
    <div className="space-y-1">
      <div className="relative">
        <Input
          {...TECHNICAL_INPUT_ATTRIBUTES}
          type={visible && !readOnly ? "text" : "password"}
          size="lg"
          data-testid={TID_MODEL_PROVIDER_API_KEY_INPUT}
          className={canCopy ? "h-9 pr-16" : "h-9 pr-10"}
          placeholder={intl.formatMessage({
            id: credentialConfigured
              ? "settings.modelProvider.apiKeyConfiguredPlaceholder"
              : "settings.modelProvider.apiKeyPlaceholder",
          })}
          value={value}
          readOnly={readOnly}
          disabled={readOnly}
          onPaste={(event) => {
            if (readOnly) return;
            const pasted = event.clipboardData?.getData("text");
            if (!pasted) return;
            const sanitized = sanitizeApiKeyInput(pasted);
            if (!sanitized.changed) return;
            event.preventDefault();
            onChange(sanitized.cleaned);
            setCleanedReason(sanitized.reason ?? "多余格式");
          }}
          onChange={(event) => {
            if (!readOnly) {
              setCleanedReason(null);
              onChange(event.target.value);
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
                <CheckIcon className="size-3.5 text-emerald-500" />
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
      {cleanedReason ? (
        <div className="text-ui-xs text-foreground-subtle">
          已自动清理：{cleanedReason}
        </div>
      ) : null}
    </div>
  );
}
