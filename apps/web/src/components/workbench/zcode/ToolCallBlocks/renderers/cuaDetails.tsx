// 修改说明：本文件基于 ZCode 源码修改（KenFutWork）。get_app_state 的观察附图复用截图详情，原卡片动作/状态/失败信息保持原投影。
import { CheckCircle2, XCircle } from "lucide-react";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import type { CuaDetailsModel } from "@zui/ToolCallBlocks/renderers/cua.js";
import { CuaScreenshotSection } from "@zui/ToolCallBlocks/renderers/CuaScreenshotSection.js";
import { buildCuaScreenshotDetails } from "@zui/ToolCallBlocks/renderers/cuaScreenshotDetails.js";
import { CuaDetailListSection } from "@zui/ToolCallBlocks/renderers/cuaListDetails.js";
import type { ToolCallBlockRenderContext } from "@zui/ToolCallBlocks/shared.js";
import { readToolResultDisplay } from "@zui/ToolCallBlocks/toolResultDisplay.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readText(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function CuaDetailRows({ rows }: { rows: CuaDetailsModel["actionRows"] }) {
  const { intl } = useZCodeIntl();
  return (
    <dl className="grid grid-cols-[minmax(4rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      {rows.map((row) => (
        <div key={`${row.labelId}:${row.value}`} className="contents">
          <dt className="text-foreground-subtlest">{intl.formatMessage({ id: row.labelId })}</dt>
          <dd
            className={
              row.code
                ? "min-w-0 break-all font-mono text-foreground"
                : "min-w-0 break-words text-foreground"
            }
          >
            <span className="flex items-center gap-2">
              {row.status === true ? (
                <CheckCircle2 className="size-3.5 shrink-0 text-success" />
              ) : null}
              {row.status === false ? (
                <XCircle className="size-3.5 shrink-0 text-destructive" />
              ) : null}
              {row.value}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function CuaToolCallDetails({
  model,
  toolCall,
}: {
  model: CuaDetailsModel;
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"];
}) {
  const { intl } = useZCodeIntl();
  const typedCount = readText(asRecord(toolCall.input), "text")?.length ?? 0;
  // 观察截图：get_app_state 附图不在 tool 卡片模型里，按真实结果元数据补齐后再渲染。
  const display = readToolResultDisplay(toolCall.raw);
  const observedScreenshot =
    model.success &&
    !model.screenshot &&
    display?.kind === "cua" &&
    display.toolName.endsWith("__get_app_state")
      ? buildCuaScreenshotDetails(toolCall)
      : undefined;
  const screenshot = observedScreenshot?.dataUrl ? observedScreenshot : model.screenshot;
  // 完整 tool call JSON 混入了面向用户的 CUA 详情，暴露内部生命周期字段并制造无效入口。
  // 原始数据继续保留在协议与持久化层；这里仅渲染用户完成操作所需的信息。
  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface/40 p-3">
      {model.actionRows.length > 0 ? (
        <section className="space-y-2">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.action" })}
          </h4>
          <CuaDetailRows rows={model.actionRows} />
        </section>
      ) : null}
      <section
        className={
          model.actionRows.length > 0 ? "space-y-2 border-t border-border pt-3" : "space-y-2"
        }
      >
        <h4 className="text-sm text-foreground-subtle">
          {intl.formatMessage({ id: "chat.toolCall.cua.details.result" })}
        </h4>
        <div
          className={
            model.success
              ? "flex items-center gap-2 text-sm text-foreground"
              : "flex items-center gap-2 text-sm text-destructive"
          }
        >
          {model.success ? (
            <CheckCircle2 className="size-3.5 shrink-0" />
          ) : (
            <XCircle className="size-3.5 shrink-0" />
          )}
          <span>
            {intl.formatMessage(
              { id: model.resultId },
              model.resultValues ?? { count: String(typedCount) },
            )}
          </span>
          {model.deliveryMode ? (
            <span className="rounded-full border border-border px-2 py-0.5 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: `chat.toolCall.cua.delivery.${model.deliveryMode}` })}
            </span>
          ) : null}
          {model.effect ? (
            <span
              className={
                model.effect === "confirmed"
                  ? "rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-ui-xs text-success"
                  : model.effect === "refused"
                    ? "rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-ui-xs text-destructive"
                    : "rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-ui-xs text-warning"
              }
            >
              {intl.formatMessage({ id: `chat.toolCall.cua.effect.${model.effect}` })}
            </span>
          ) : null}
        </div>
      </section>
      {model.evidenceLines?.length ? (
        <section className="space-y-1.5 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.evidence" })}
          </h4>
          <ul className="space-y-1 text-sm text-foreground">
            {model.evidenceLines.map((line, idx) => (
              <li key={`${idx}:${line}`} className="font-mono text-xs text-foreground-subtle">
                {line}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {model.stepItems?.length ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.steps" })}
          </h4>
          <ol className="space-y-1 text-sm">
            {model.stepItems.map((step) => (
              <li key={step.index} className="flex items-start gap-2">
                {step.ok ? (
                  <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : (
                  <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                )}
                <span className="font-mono text-xs text-foreground">
                  {step.index}. {step.label}
                  {step.detail ? ` — ${step.detail}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {model.diffText ? (
        <section className="space-y-1.5 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.diffSummary" })}
          </h4>
          <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-surface-muted p-2 font-mono text-xs text-foreground">
            {model.diffText}
          </pre>
        </section>
      ) : null}
      {model.scriptSource ? (
        <section className="space-y-1.5 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.runScript" })}
          </h4>
          <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-surface-muted p-2 font-mono text-xs text-foreground">
            {model.scriptSource}
          </pre>
        </section>
      ) : null}
      {model.failureReasonId || model.failureReason ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.failureReason" })}
          </h4>
          <p className="text-sm text-foreground">
            {model.failureReasonId
              ? intl.formatMessage({ id: model.failureReasonId })
              : model.failureReason}
          </p>
        </section>
      ) : null}
      {model.suggestedActionId || model.suggestedAction ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.suggestedAction" })}
          </h4>
          <p className="text-sm text-foreground">
            {model.suggestedActionId
              ? intl.formatMessage({ id: model.suggestedActionId })
              : model.suggestedAction}
          </p>
        </section>
      ) : null}
      {screenshot ? <CuaScreenshotSection screenshot={screenshot} /> : null}
      {model.permissionRows?.length ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.permissions" })}
          </h4>
          <CuaDetailRows rows={model.permissionRows} />
        </section>
      ) : null}
      {model.environmentRows?.length ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.environment" })}
          </h4>
          <CuaDetailRows rows={model.environmentRows} />
        </section>
      ) : null}
      {model.list && model.list.items.length > 0 ? (
        <CuaDetailListSection list={model.list} />
      ) : null}
      {model.stateRows.length > 0 ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-sm text-foreground-subtle">
            {intl.formatMessage({ id: "chat.toolCall.cua.details.state" })}
          </h4>
          <CuaDetailRows rows={model.stateRows} />
        </section>
      ) : null}
    </div>
  );
}
