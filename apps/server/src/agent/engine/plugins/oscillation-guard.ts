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
      const text =
        typeof result.content === "string"
          ? result.content
          : result.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n");
      const exitCode =
        /["']?exit(?:ed)?(?:[ _]?code)?["']?[:= ]+(-?\d+)/iu.exec(text)?.[1];
      const failure =
        typeof command === "string" &&
        (result.isError || (exitCode !== undefined && Number(exitCode) !== 0));
      if (!editing && !failure) {
        states.delete(context);
        return;
      }
      const hash = fingerprint(
        editing
          ? [call.name, path, call.arguments]
          : [call.name, command, exitCode ?? text.slice(0, 300)], // 指纹仅比较错误前缀，属于局部判定算法，无需治理配置。
      );
      const previous = states.get(context);
      const count = previous?.hash === hash ? previous.count + 1 : 1;
      states.set(context, { hash, count });
      if (count >= stop)
        throw new OscillationStop(
          `工具 ${call.name} 连续 ${count} 次重复操作，已中止本轮，请检查目标或换一种方案。`,
        );
      if (count === warn) {
        const notification = {
          count,
          reason: `工具 ${call.name} 已连续 ${count} 次重复操作。请先反思失败原因，不要再次重复相同操作，改用不同方案。`,
        };
        context.emit({ type: "oscillation", ...notification });
        await plugin.onOscillationDetected?.(notification, context);
      }
    },
  };
  return plugin;
}
