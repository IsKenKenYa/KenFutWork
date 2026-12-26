import { useCallback, useState } from "react";
import {
  TID_V4_USER_INPUT_DIALOG,
  TID_V4_USER_INPUT_OPTION,
  TID_V4_USER_INPUT_TEXT,
  testId,
} from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { Dialog, DialogBody, DialogContent, DialogTitle } from "@zui/components/ui/dialog.js";
import { Input } from "@zui/components/ui/input.js";
import type { V4UserInputViewModel } from "@zui/v4/pendingInteractionAdapter.js";
import { runUserAction } from "@zui/lib/userActionTelemetry.js";

interface V4UserInputDialogProps {
  model: V4UserInputViewModel;
  onSubmit: (answer: { optionId?: string; freeText?: string }) => void;
}

/** v4 userInput 交互最小弹窗（竖切）。 */
export function V4UserInputDialog({ model, onSubmit }: V4UserInputDialogProps) {
  const [freeText, setFreeText] = useState("");

  const handleOption = useCallback(
    (optionId: string) => {
      runUserAction({
        input: {
          featureId: "conversation.blocking.user_input",
          action: "select_option",
          trigger: "button",
        },
        operation: () => onSubmit({ optionId }),
        completed: { resultSource: "optimistic_projection" },
        failureStage: "user_input_submit",
      });
    },
    [onSubmit],
  );

  const handleFreeTextSubmit = useCallback(() => {
    const trimmed = freeText.trim();
    if (!trimmed) return;
    onSubmit({ freeText: trimmed });
  }, [freeText, onSubmit]);

  return (
    <Dialog open>
      <DialogContent
        size="md"
        data-testid={TID_V4_USER_INPUT_DIALOG}
        showCloseButton={false}
        aria-modal="true"
        aria-describedby={undefined}
        overlayClassName="z-[100] bg-black/45"
        className="z-[100] gap-0 p-4"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogBody className="min-h-0 space-y-0 overflow-y-auto">
          <DialogTitle className="mb-3 text-ui-base font-normal">{model.prompt}</DialogTitle>
          {model.options.length > 0 ? (
            <div className="mb-3 flex flex-col gap-2">
              {model.options.map((option) => (
                <Button
                  key={option.optionId}
                  type="button"
                  variant="outline"
                  data-testid={testId(TID_V4_USER_INPUT_OPTION, option.optionId)}
                  onClick={() => handleOption(option.optionId)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          ) : null}
          {model.freeText ? (
            <div className="flex flex-col gap-2">
              <Input
                aria-label={model.prompt}
                type={model.sensitive ? "password" : "text"}
                value={freeText}
                onChange={(event) => setFreeText(event.target.value)}
                data-testid={TID_V4_USER_INPUT_TEXT}
              />
              <Button type="button" onClick={handleFreeTextSubmit}>
                提交
              </Button>
            </div>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
