import {
  imageArtifactSchema,
  type StreamEvent,
  type ToolArtifact,
  videoArtifactSchema,
} from "@kenfutwork/shared";
import { TOOL_INTERRUPTION_SUMMARY } from "../kernel/owned-tool-interruption.js";
import { publicToolArguments } from "../kernel/tool-arguments.js";
import type { ToolExecutionObservation } from "../kernel/types.js";
import { redactSecrets } from "../utils/redact-secrets.js";

type ToolEvent = Extract<
  StreamEvent,
  { type: "tool.started" | "tool.completed" }
>;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
function parse(text: string) {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}
function contentText(content: unknown): string {
  return typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) =>
            typeof part === "string"
              ? part
              : typeof part?.text === "string"
                ? part.text
                : "",
          )
          .join("")
      : JSON.stringify(content ?? null);
}
export async function* projectCanonicalToolEvent(
  data: Record<string, unknown>,
  identity: { runId: string; sessionId: string; conversationId: string },
): AsyncGenerator<ToolEvent> {
  const { toolCallId, toolName, phase } = data;
  if (typeof toolCallId !== "string" || typeof toolName !== "string")
    throw new Error("工具生命周期事实缺少调用身份");
  const base = {
    runId: identity.runId,
    toolCallId,
    toolName,
    timestamp: new Date().toISOString(),
  };
  if (phase === "started") {
    const input = record(data.input);
    yield { ...base, type: "tool.started", ...(input ? { input } : {}) };
    return;
  }
  if (phase === "cancelled") {
    yield {
      ...base,
      type: "tool.completed",
      status: "cancelled",
      outputSummary: TOOL_INTERRUPTION_SUMMARY,
    };
    return;
  }
  if (phase === "failed") {
    const error = redactSecrets(String(data.error ?? "工具执行失败"));
    yield {
      ...base,
      type: "tool.completed",
      status: "error",
      output: { error },
      outputSummary: `失败：${error}`,
    };
    return;
  }
  if (phase !== "completed") throw new Error("工具生命周期事实缺少有效阶段");
  const raw = record(data.output);
  const canonical = raw?.canonicalOutput ?? data.output;
  const output =
    record(canonical) ??
    (typeof canonical === "string" ? parse(canonical) : undefined);
  const outputText =
    raw?.modelContent !== undefined
      ? contentText(raw.modelContent)
      : typeof data.output === "string"
        ? data.output
        : JSON.stringify(data.output ?? null);
  const artifacts = artifactsFor(parse(outputText) ?? output ?? {});
  const visible: Record<string, unknown> | undefined = output
    ? { ...output, ...(raw?.display ? { display: raw.display } : {}) }
    : undefined;
  if (artifacts?.length && visible)
    for (const key of [
      "url",
      "imageUrl",
      "videoUrl",
      "screenshotUrl",
      "durationSeconds",
      "mimeType",
      "width",
      "height",
      "placement",
    ])
      delete visible[key];
  yield {
    ...base,
    type: "tool.completed",
    status:
      output?.isError === true ||
      output?.status === "denied" ||
      (Array.isArray(output?.failures) && output.failures.length)
        ? "error"
        : "success",
    outputText,
    ...(visible && Object.keys(visible).length ? { output: visible } : {}),
    ...(artifacts?.length ? { artifacts } : {}),
    outputSummary:
      typeof output?.summary === "string" ? output.summary : outputText,
  };
}
export async function projectKernelToolExecution(
  fact: ToolExecutionObservation,
  identity: { runId: string; sessionId: string; conversationId: string },
) {
  const denial =
    fact.phase === "failed" && typeof fact.error === "object"
      ? fact.error
      : undefined;
  const events: ToolEvent[] = [];
  for await (const event of projectCanonicalToolEvent(
    {
      phase: denial ? "completed" : fact.phase,
      toolCallId: fact.toolCallId,
      toolName: fact.definition.name,
      ...(fact.phase === "started"
        ? { input: publicToolArguments(fact.definition, fact.args) }
        : {}),
      ...(fact.phase === "completed" || denial
        ? { output: denial ?? fact.output }
        : {}),
      ...(typeof fact.error === "string" ? { error: fact.error } : {}),
    },
    identity,
  ))
    events.push(event);
  return events;
}

function artifactsFor(
  record: Record<string, unknown>,
): ToolArtifact[] | undefined {
  const artifacts: ToolArtifact[] = [];

  // New format: sub-agent structured response with url + placement
  if (typeof record.url === "string" && record.url.length > 0) {
    const candidate: Record<string, unknown> = {
      type: "image" as const,
      url: record.url,
      mimeType: (record.mimeType as string) ?? "image/png",
      width: (record.placement as { width?: number } | undefined)?.width ?? 512,
      height:
        (record.placement as { height?: number } | undefined)?.height ?? 512,
    };
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title;
    }
    if (record.placement && typeof record.placement === "object") {
      candidate.placement = record.placement;
    }
    const result = imageArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  // Legacy format: direct tool response with imageUrl
  if (artifacts.length === 0 && typeof record.imageUrl === "string") {
    const candidate: Record<string, unknown> = {
      type: "image" as const,
      url: record.imageUrl,
      mimeType: record.mimeType,
      width: record.width,
      height: record.height,
    };
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title;
    }
    if (record.placement && typeof record.placement === "object") {
      candidate.placement = record.placement;
    }
    const result = imageArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  // Screenshot format: tool response with screenshotUrl
  if (artifacts.length === 0 && typeof record.screenshotUrl === "string") {
    const candidate: Record<string, unknown> = {
      type: "image" as const,
      url: record.screenshotUrl,
      mimeType: "image/png",
      width: typeof record.width === "number" ? record.width : 1024,
      height: typeof record.height === "number" ? record.height : 1024,
    };
    const result = imageArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  // Video format: tool response with videoUrl from generate_video
  if (typeof record.videoUrl === "string" && record.videoUrl.length > 0) {
    const candidate: Record<string, unknown> = {
      type: "video" as const,
      url: record.videoUrl,
      mimeType: (record.mimeType as string) ?? "video/mp4",
      width: typeof record.width === "number" ? record.width : 1280,
      height: typeof record.height === "number" ? record.height : 720,
    };
    if (typeof record.durationSeconds === "number") {
      candidate.durationSeconds = record.durationSeconds;
    }
    // Prefer LLM-authored title, then original prompt, then technical summary
    if (typeof record.title === "string" && record.title.length > 0) {
      candidate.title = record.title.slice(0, 120);
    } else if (typeof record.prompt === "string") {
      candidate.title = record.prompt.slice(0, 200);
    } else if (typeof record.summary === "string") {
      candidate.title = record.summary.slice(0, 100);
    }
    if (record.placement && typeof record.placement === "object") {
      candidate.placement = record.placement;
    }
    const result = videoArtifactSchema.safeParse(candidate);
    if (result.success) {
      artifacts.push(result.data);
    }
  }

  return artifacts.length > 0 ? artifacts : undefined;
}
