import { createHash } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  isValidOscillationThresholds,
  normalizeOscillationThresholds,
} from "@kenfutwork/shared";
import type { EnginePlugin, EngineRunContext } from "../types.js";

export class OscillationStop extends Error {}
function fingerprint(value: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : item,
      ),
    )
    .digest("hex");
}
export function createOscillationGuard(
  options: {
    oscillationWarnThreshold?: number;
    oscillationStopThreshold?: number;
    onOscillationDetected?: EnginePlugin["onOscillationDetected"];
  } = {},
): EnginePlugin {
  const warn =
    options.oscillationWarnThreshold ??
    AGENT_GOVERNANCE_DEFAULTS.oscillationWarnThreshold;
  if (
    options.oscillationWarnThreshold !== undefined &&
    options.oscillationStopThreshold !== undefined &&
    !isValidOscillationThresholds(
      options.oscillationWarnThreshold,
      options.oscillationStopThreshold,
    )
  )
    throw new Error(
      "oscillationStopThreshold must be greater than oscillationWarnThreshold",
    );
  const { oscillationStopThreshold: stop } = normalizeOscillationThresholds(
    warn,
    options.oscillationStopThreshold ??
      AGENT_GOVERNANCE_DEFAULTS.oscillationStopThreshold,
  );
  const states = new WeakMap<
    EngineRunContext,
    { hash: string; count: number }
  >();
  const plugin: EnginePlugin = {
    onUserMessage(context) {
      states.delete(context);
    },
    onOscillationDetected:
      options.onOscillationDetected ??
      (async (notification, context) => {
        await context.append({
          type: "system_note",
          payload: { role: "user", content: notification.reason },
        });
      }),
    async afterToolCall(call, result, context) {
      const path =
        call.arguments.path ??
        call.arguments.file_path ??
        call.arguments.filePath;
      const command = call.arguments.command ?? call.arguments.cmd;
      const editing =
        typeof path === "string" &&
        /edit|write|patch|replace|update/iu.test(call.name);
      const failed =
        result.isError ||
        (result.exitCode !== undefined && result.exitCode !== 0);
      if (!failed || (!editing && typeof command !== "string")) {
        states.delete(context);
        return;
      }
      const hash = fingerprint([call.name, call.arguments, result.exitCode]);
      const previous = states.get(context);
      const count = previous?.hash === hash ? previous.count + 1 : 1;
      states.set(context, { hash, count });
      if (count >= stop)
        throw new OscillationStop(
          `工具 ${call.name} 连续 ${count} 次执行失败，请检查命令或文件后重试。`,
        );
      if (count === warn) {
        const notification = {
          count,
          reason: `工具 ${call.name} 使用相同参数连续 ${count} 次执行失败。请根据错误调整参数或换一种方法。`,
        };
        context.emit({ type: "oscillation", ...notification });
        await plugin.onOscillationDetected?.(notification, context);
      }
    },
  };
  return plugin;
}
