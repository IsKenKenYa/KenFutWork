import { Modal } from "@kenfutwork/context-insights-ui";
import type {
  ContextRequestInput,
  ContextRequestSummary,
} from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import { RefreshCw, X } from "lucide-react";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { mountContextInspectionIcons } from "./contextInspectionIcons";
import {
  buildContextTimeline,
  contextRequestPurposeLabels,
} from "./contextInspectionModel";
import type { InspectionCall } from "./contextInspectionReader";
import { ContextInspectionViews } from "./contextInspectionViews";
import {
  type InspectedContent,
  useContextInspection,
} from "./useContextInspection";
import "@kenfutwork/context-insights-ui/styles.css";
import "./contextInspection.css";

const statusLabels = {
  running: "进行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

function formatTokenCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "未知";
  return value.toLocaleString("zh-CN");
}

interface TrajectoryStep {
  key: string;
  role: "system" | "user" | "assistant" | "tool" | "other";
  roleLabel: string;
  text: string;
  toolName?: string;
  toolError?: boolean;
  toolCalls: Array<{ id: string; name: string; args: string }>;
  fingerprint: string;
}

function stringifyPayload(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
      } else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        if (typeof record.text === "string") parts.push(record.text);
        else if (typeof record.thinking === "string")
          parts.push(`[思考] ${record.thinking}`);
        else parts.push(stringifyPayload(record));
      }
    }
    return parts.join("\n").trim();
  }
  return stringifyPayload(content);
}

/** 从请求输入中提取最近一条真实用户输入，用于左侧列表与标题展示。 */
export function extractRequestUserPreview(
  input: ContextRequestInput | undefined,
): string | null {
  if (!input) return null;
  let lastHumanText: string | null = null;
  for (const batch of input.messages) {
    for (const msg of batch) {
      if (msg.type === "human") {
        const text = extractMessageText(
          (msg.data as Record<string, unknown>).content,
        )
          .replace(/\s+/gu, " ")
          .trim();
        if (text) lastHumanText = text;
      }
    }
  }
  if (!lastHumanText) return null;
  return lastHumanText.length > 48
    ? `${lastHumanText.slice(0, 48)}…`
    : lastHumanText;
}

function buildTrajectorySteps(input: ContextRequestInput): TrajectoryStep[] {
  const steps: TrajectoryStep[] = [];
  let index = 0;
  for (const batch of input.messages) {
    for (const msg of batch) {
      index += 1;
      const rawType = msg.type;
      const role: TrajectoryStep["role"] =
        rawType === "system"
          ? "system"
          : rawType === "human"
            ? "user"
            : rawType === "ai"
              ? "assistant"
              : rawType === "tool" || rawType === "function"
                ? "tool"
                : "other";
      const roleLabel =
        role === "system"
          ? "系统提示词"
          : role === "user"
            ? "用户输入"
            : role === "assistant"
              ? "模型回复"
              : role === "tool"
                ? "工具结果"
                : rawType;
      const data = msg.data as Record<string, unknown>;
      const rawCalls = Array.isArray(data.tool_calls) ? data.tool_calls : [];
      const toolCalls = rawCalls
        .filter(
          (call): call is Record<string, unknown> =>
            Boolean(call) && typeof call === "object",
        )
        .map((call, callIndex) => ({
          id:
            typeof call.id === "string" && call.id
              ? call.id
              : `call-${index}-${callIndex}`,
          name:
            typeof call.name === "string" && call.name
              ? call.name
              : `tool-${callIndex + 1}`,
          args: stringifyPayload(call.args ?? {}),
        }));
      const toolName =
        typeof data.name === "string" && data.name
          ? data.name
          : typeof data.tool_call_id === "string" && data.tool_call_id
            ? data.tool_call_id
            : undefined;
      const toolError = data.status === "error";
      const text = extractMessageText(data.content);
      const fingerprint = `${role}|${toolName ?? ""}|${toolError ? "1" : "0"}|${text}|${toolCalls.map((c) => `${c.name}:${c.args}`).join(",")}`;
      steps.push({
        key: `${index}-${rawType}`,
        role,
        roleLabel,
        text,
        ...(toolName ? { toolName } : {}),
        ...(toolError ? { toolError } : {}),
        toolCalls,
        fingerprint,
      });
    }
  }
  return steps;
}

function formatModelOutput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function parseOutputMessages(raw: string): TrajectoryStep[] | null {
  if (!raw || raw === "null") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (item): item is { type: string; data: Record<string, unknown> } =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).type === "string" &&
        Boolean((item as Record<string, unknown>).data) &&
        typeof (item as Record<string, unknown>).data === "object",
    );
    if (valid.length === 0) return null;
    return buildTrajectorySteps({
      messages: [valid as ContextRequestInput["messages"][number]],
      tools: null,
      model: null,
    });
  } catch {
    return null;
  }
}

function TrajectoryStepItem({
  step,
  index,
}: {
  step: TrajectoryStep;
  index: number;
}) {
  return (
    <li className="context-inspection-traj-item" data-role={step.role}>
      <div className="context-inspection-traj-meta">
        <span className="context-inspection-traj-index">#{index}</span>
        <span className="context-inspection-traj-role" data-role={step.role}>
          {step.roleLabel}
        </span>
        {step.toolName ? (
          <span className="context-inspection-traj-tool-badge">
            {step.toolName}
          </span>
        ) : null}
        {step.toolError ? (
          <span className="context-inspection-traj-err">错误</span>
        ) : null}
      </div>
      {step.role === "system" ? (
        <details className="context-inspection-traj-fold">
          <summary>
            展开系统提示词（{step.text.length.toLocaleString("zh-CN")} 字符）
          </summary>
          <pre>{step.text}</pre>
        </details>
      ) : step.text ? (
        <pre className="context-inspection-traj-text">{step.text}</pre>
      ) : null}
      {step.toolCalls.length > 0 ? (
        <div className="context-inspection-traj-calls">
          {step.toolCalls.map((toolCall) => (
            <details key={toolCall.id} className="context-inspection-traj-call">
              <summary>
                <span className="context-inspection-traj-call-label">
                  调用工具
                </span>
                <code>{toolCall.name}</code>
              </summary>
              <pre>{toolCall.args || "{}"}</pre>
            </details>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function TrajectoryOutputBlock({
  output,
  outputPending,
  status,
  badgeLabel,
}: {
  output: string;
  outputPending: boolean;
  status: ContextRequestSummary["status"];
  badgeLabel?: string;
}) {
  const outputSteps = useMemo(() => parseOutputMessages(output), [output]);
  const formattedOutput = useMemo(
    () => (output && output !== "null" ? formatModelOutput(output) : ""),
    [output],
  );
  return (
    <li
      className="context-inspection-traj-item context-inspection-traj-output"
      data-role="output"
    >
      <div className="context-inspection-traj-meta">
        <span className="context-inspection-traj-role" data-role="output">
          {badgeLabel ?? "本次模型输出"}
        </span>
        <span className="context-inspection-status-pill" data-status={status}>
          {statusLabels[status]}
        </span>
      </div>
      {outputPending ? (
        <p className="context-inspection-empty-note">响应待重新读取</p>
      ) : outputSteps ? (
        outputSteps.map((step) => (
          <div key={step.key} className="context-inspection-traj-calls">
            {step.text ? (
              <pre className="context-inspection-traj-text">{step.text}</pre>
            ) : null}
            {step.toolCalls.map((toolCall) => (
              <details
                key={toolCall.id}
                className="context-inspection-traj-call"
              >
                <summary>
                  <span className="context-inspection-traj-call-label">
                    调用工具
                  </span>
                  <code>{toolCall.name}</code>
                </summary>
                <pre>{toolCall.args || "{}"}</pre>
              </details>
            ))}
          </div>
        ))
      ) : !formattedOutput ? (
        <p className="context-inspection-empty-note">
          {status === "running" ? "等待模型响应" : "未记录响应"}
        </p>
      ) : (
        <pre className="context-inspection-traj-text">{formattedOutput}</pre>
      )}
    </li>
  );
}

interface MergedTrajectoryGroup {
  request: InspectedContent;
  addedSteps: TrajectoryStep[];
  startIndex: number;
}

function buildMergedTrajectory(items: readonly InspectedContent[]): {
  groups: MergedTrajectoryGroup[];
  totalSteps: number;
} {
  let prevFingerprints: string[] = [];
  let runningIndex = 0;
  const groups: MergedTrajectoryGroup[] = [];

  for (const item of items) {
    const steps = buildTrajectorySteps(item.input);
    let prefixLen = 0;
    while (
      prefixLen < prevFingerprints.length &&
      prefixLen < steps.length &&
      prevFingerprints[prefixLen] === steps[prefixLen]?.fingerprint
    ) {
      prefixLen += 1;
    }
    const addedSteps = steps.slice(prefixLen);
    const startIndex = runningIndex + 1;
    runningIndex += addedSteps.length;
    groups.push({
      request: item,
      addedSteps,
      startIndex,
    });
    prevFingerprints = steps.map((s) => s.fingerprint);
  }

  return { groups, totalSteps: runningIndex };
}

function ContextTrajectoryTimeline({
  mode,
  onModeChange,
  input,
  output,
  outputPending,
  status,
  allLoaded,
  selectedId,
  onSelectRequest,
}: {
  mode: "request" | "merged";
  onModeChange: (next: "request" | "merged") => void;
  input: ContextRequestInput;
  output: string;
  outputPending: boolean;
  status: ContextRequestSummary["status"];
  allLoaded: readonly InspectedContent[];
  selectedId: string;
  onSelectRequest: (id: string) => void;
}) {
  const singleSteps = useMemo(() => buildTrajectorySteps(input), [input]);
  const merged = useMemo(() => buildMergedTrajectory(allLoaded), [allLoaded]);

  return (
    <section
      className="context-inspection-trajectory"
      aria-label="模型调用轨迹"
    >
      <div className="context-inspection-trajectory-head">
        <div className="context-inspection-trajectory-title">
          <h2>消息与工具调用轨迹</h2>
          <span className="context-inspection-note">
            {mode === "request"
              ? `共 ${singleSteps.length} 条输入消息`
              : `已合并 ${allLoaded.length} 次请求 · ${merged.totalSteps} 条去重消息`}
          </span>
        </div>
        <div
          className="context-inspection-subtabs"
          role="group"
          aria-label="轨迹展示方式"
        >
          <Button
            bare
            type="button"
            aria-pressed={mode === "request"}
            className={
              mode === "request"
                ? "context-inspection-subtab is-active"
                : "context-inspection-subtab"
            }
            onClick={() => onModeChange("request")}
          >
            按请求
          </Button>
          <Button
            bare
            type="button"
            aria-pressed={mode === "merged"}
            className={
              mode === "merged"
                ? "context-inspection-subtab is-active"
                : "context-inspection-subtab"
            }
            onClick={() => onModeChange("merged")}
          >
            合并全部
          </Button>
        </div>
      </div>

      {mode === "request" ? (
        <ol className="context-inspection-trajectory-list">
          {singleSteps.map((step, idx) => (
            <TrajectoryStepItem key={step.key} step={step} index={idx + 1} />
          ))}
          <TrajectoryOutputBlock
            output={output}
            outputPending={outputPending}
            status={status}
          />
        </ol>
      ) : (
        <div className="context-inspection-merged-groups">
          {merged.groups.map(({ request, addedSteps, startIndex }) => {
            const isSelected = request.summary.id === selectedId;
            const preview = extractRequestUserPreview(request.input);
            return (
              <div
                key={request.summary.id}
                className="context-inspection-merged-group"
                data-selected={isSelected ? "true" : "false"}
              >
                <Button
                  bare
                  type="button"
                  className="context-inspection-merged-head"
                  onClick={() => onSelectRequest(request.summary.id)}
                >
                  <span className="context-inspection-merged-seq">
                    #{request.summary.sequence}
                  </span>
                  <span className="context-inspection-merged-title">
                    {preview ?? `请求 #${request.summary.sequence}`}
                  </span>
                  {request.summary.model ? (
                    <span className="context-inspection-model-pill">
                      {request.summary.model}
                    </span>
                  ) : null}
                  <span className="context-inspection-note">
                    输入 {formatTokenCount(request.summary.usage?.inputTokens)}{" "}
                    · 输出{" "}
                    {formatTokenCount(request.summary.usage?.outputTokens)}
                  </span>
                </Button>
                <ol className="context-inspection-trajectory-list">
                  {addedSteps.map((step, offset) => (
                    <TrajectoryStepItem
                      key={`${request.summary.id}-${step.key}`}
                      step={step}
                      index={startIndex + offset}
                    />
                  ))}
                  <TrajectoryOutputBlock
                    output={request.output}
                    outputPending={false}
                    status={request.summary.status}
                    badgeLabel={`#${request.summary.sequence} 模型输出`}
                  />
                </ol>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ContextAttemptLinks({
  selected,
  requests,
  onSelect,
}: {
  selected: ContextRequestSummary;
  requests: readonly ContextRequestSummary[];
  onSelect: (id: string) => void;
}) {
  const callId = selected.attempt?.callId;
  if (!callId) return null;
  const related = requests
    .flatMap((request) =>
      request.attempt?.callId === callId &&
      request.runId === selected.runId &&
      request.agentCallId === selected.agentCallId &&
      request.purpose === selected.purpose
        ? [{ request, number: request.attempt.number }]
        : [],
    )
    .sort((a, b) => a.number - b.number);
  if (related.length < 2) return null;
  return (
    <nav className="context-inspection-attempts" aria-label="同次调用">
      <span className="context-inspection-attempts-label">同次调用</span>
      {related.map(({ request, number }) => (
        <Button
          bare
          key={request.id}
          type="button"
          aria-current={request.id === selected.id ? "true" : undefined}
          onClick={() => onSelect(request.id)}
        >
          第 {number} 次 · #{request.sequence}
        </Button>
      ))}
    </nav>
  );
}

export default function ContextInspectionDialog({
  taskId,
  call,
  onClose,
  background,
}: {
  taskId: string;
  call: InspectionCall;
  onClose: () => void;
  background: RefObject<HTMLDivElement | null>;
}) {
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<"context" | "trajectory">(
    "context",
  );
  const [trajectoryMode, setTrajectoryMode] = useState<"request" | "merged">(
    "request",
  );
  const state = useContextInspection(call, taskId);
  const data = useMemo(
    () => buildContextTimeline(state.inspected),
    [state.inspected],
  );
  const previewsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const [id, item] of state.contents) {
      const preview = extractRequestUserPreview(item.input);
      if (preview) map.set(id, preview);
    }
    return map;
  }, [state.contents]);

  const selectedPreview = state.selected
    ? (previewsById.get(state.selected.id) ?? null)
    : null;

  useLayoutEffect(() => {
    const element = background.current;
    const wasInert = element?.inert ?? false;
    if (element) element.inert = true;
    const removeIcons = mountContextInspectionIcons();
    return () => {
      if (element) element.inert = wasInert;
      removeIcons();
    };
  }, [background]);

  return (
    <Modal
      headless
      open
      title="上下文分析"
      className="context-inspection"
      onClose={onClose}
      backdropBlur={false}
    >
      <div className="context-inspection-frame">
        <header className="context-inspection-header">
          <div className="context-inspection-header-title">
            <h1 id={titleId}>上下文分析</h1>
            <div
              className="context-inspection-tabs"
              role="tablist"
              aria-label="分析视图"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "context"}
                className={
                  activeTab === "context"
                    ? "context-inspection-tab is-active"
                    : "context-inspection-tab"
                }
                onClick={() => setActiveTab("context")}
              >
                上下文分布
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "trajectory"}
                className={
                  activeTab === "trajectory"
                    ? "context-inspection-tab is-active"
                    : "context-inspection-tab"
                }
                onClick={() => setActiveTab("trajectory")}
              >
                调用轨迹
              </button>
            </div>
            {state.requests.length > 0 ? (
              <span className="context-inspection-count">
                {state.requests.length} 条记录
              </span>
            ) : null}
          </div>
          <div className="context-inspection-header-actions">
            <Button
              bare
              type="button"
              className="context-inspection-icon-btn"
              aria-label="刷新"
              title="刷新"
              aria-disabled={state.busy}
              onClick={() => {
                if (!state.busy) void state.refresh();
              }}
            >
              <RefreshCw
                className={
                  state.busy
                    ? "context-inspection-btn-icon is-spinning"
                    : "context-inspection-btn-icon"
                }
                aria-hidden="true"
              />
            </Button>
            <Button
              bare
              type="button"
              className="context-inspection-icon-btn"
              aria-label="关闭"
              title="关闭"
              data-modal-autofocus
              onClick={onClose}
            >
              <X className="context-inspection-btn-icon" aria-hidden="true" />
            </Button>
          </div>
        </header>
        <div className="context-inspection-layout">
          <nav
            className="context-inspection-requests"
            aria-label="模型请求"
            aria-busy={state.busy}
          >
            <div className="context-inspection-sidebar-head">
              <h2>请求记录</h2>
            </div>
            {state.busy ? (
              <p className="context-inspection-sidebar-state" role="status">
                读取请求…
              </p>
            ) : null}
            {!state.busy && !state.error && !state.requests.length ? (
              <p className="context-inspection-sidebar-state">暂无请求记录</p>
            ) : null}
            <ol>
              {state.requests.map((r) => {
                const preview = previewsById.get(r.id);
                return (
                  <li key={r.id}>
                    <Button
                      bare
                      type="button"
                      className="context-inspection-req-item"
                      data-status={r.status}
                      aria-current={
                        r.id === state.selected?.id ? "true" : undefined
                      }
                      onClick={() => state.select(r.id)}
                    >
                      <div className="context-inspection-req-top">
                        <span className="context-inspection-req-title">
                          {preview ?? `请求 #${r.sequence}`}
                        </span>
                        <time dateTime={r.startedAt}>
                          {new Date(r.startedAt).toLocaleTimeString()}
                        </time>
                      </div>
                      <div className="context-inspection-req-model">
                        <span className="context-inspection-req-seq">
                          #{r.sequence}
                        </span>
                        <span>·</span>
                        <span>{r.model ?? "模型未知"}</span>
                        <span>·</span>
                        <span>{statusLabels[r.status]}</span>
                      </div>
                      <div className="context-inspection-req-meta">
                        <span>{contextRequestPurposeLabels[r.purpose]}</span>
                        <span>
                          {r.agentName ??
                            (r.agentCallId ? "子 Agent" : "主 Agent")}
                        </span>
                        {r.attempt && r.attempt.number > 1 ? (
                          <span>第 {r.attempt.number} 次尝试</span>
                        ) : null}
                      </div>
                    </Button>
                  </li>
                );
              })}
            </ol>
            {state.nextBefore ? (
              <Button
                bare
                type="button"
                className="context-inspection-load-more"
                disabled={state.busy}
                onClick={() => void state.loadMore()}
              >
                更早请求
              </Button>
            ) : null}
          </nav>
          <div className="context-inspection-content lc-root">
            {state.error ? (
              <p className="context-inspection-alert" role="alert">
                {state.error}
              </p>
            ) : null}
            {state.reading ? (
              <div className="context-inspection-status" role="status">
                <span>读取上下文…</span>
                <Button
                  bare
                  type="button"
                  className="context-inspection-btn context-inspection-btn-sm"
                  onClick={state.cancelRead}
                >
                  停止读取
                </Button>
              </div>
            ) : null}
            {state.selected ? (
              <>
                {!(
                  activeTab === "trajectory" && trajectoryMode === "merged"
                ) ? (
                  <section className="context-inspection-summary">
                    <div className="context-inspection-summary-head">
                      <div className="context-inspection-summary-title">
                        <h2>
                          {selectedPreview ??
                            `请求 #${state.selected.sequence}`}
                        </h2>
                        <span className="context-inspection-seq-pill">
                          #{state.selected.sequence}
                        </span>
                        {state.selected.model ? (
                          <span className="context-inspection-model-pill">
                            {state.selected.model}
                          </span>
                        ) : null}
                        <span
                          className="context-inspection-status-pill"
                          data-status={state.selected.status}
                        >
                          {statusLabels[state.selected.status]}
                        </span>
                      </div>
                    </div>
                    <dl className="context-inspection-kpis">
                      {state.selected.attempt ? (
                        <div className="context-inspection-kpi">
                          <dt>调用尝试</dt>
                          <dd>第 {state.selected.attempt.number} 次</dd>
                        </div>
                      ) : null}
                      {state.selected.httpStatus != null ? (
                        <div className="context-inspection-kpi">
                          <dt>供应商状态</dt>
                          <dd>HTTP {state.selected.httpStatus}</dd>
                        </div>
                      ) : null}
                      <div className="context-inspection-kpi">
                        <dt>实际输入</dt>
                        <dd>
                          {formatTokenCount(state.selected.usage?.inputTokens)}
                        </dd>
                      </div>
                      <div className="context-inspection-kpi">
                        <dt>实际输出</dt>
                        <dd>
                          {formatTokenCount(state.selected.usage?.outputTokens)}
                        </dd>
                      </div>
                      <div className="context-inspection-kpi">
                        <dt>缓存输入</dt>
                        <dd>
                          {formatTokenCount(
                            state.selected.usage?.cachedInputTokens,
                          )}
                        </dd>
                      </div>
                      <div className="context-inspection-kpi">
                        <dt>工具定义</dt>
                        <dd>{state.selected.toolCount ?? "未记录"}</dd>
                      </div>
                    </dl>
                    <ContextAttemptLinks
                      selected={state.selected}
                      requests={state.requests}
                      onSelect={state.select}
                    />
                  </section>
                ) : null}
                {state.content ? (
                  activeTab === "trajectory" ? (
                    <ContextTrajectoryTimeline
                      mode={trajectoryMode}
                      onModeChange={setTrajectoryMode}
                      input={state.content.input}
                      output={state.content.output}
                      outputPending={state.outputPending}
                      status={state.selected.status}
                      allLoaded={state.allLoaded}
                      selectedId={state.selected.id}
                      onSelectRequest={state.select}
                    />
                  ) : (
                    <>
                      <ContextInspectionViews
                        data={data}
                        requestId={state.selected.id}
                        onSelect={state.select}
                      />
                      <details className="context-inspection-disclosure">
                        <summary>请求原文</summary>
                        <div className="context-inspection-disclosure-body">
                          <pre>
                            {JSON.stringify(state.content.input, null, 2)}
                          </pre>
                        </div>
                      </details>
                      <details className="context-inspection-disclosure">
                        <summary>模型响应</summary>
                        <div className="context-inspection-disclosure-body">
                          {state.outputPending ? (
                            <p className="context-inspection-empty-note">
                              响应待重新读取
                            </p>
                          ) : state.content.output === "null" ? (
                            <p className="context-inspection-empty-note">
                              {state.selected.status === "running"
                                ? "等待模型响应"
                                : "未记录响应"}
                            </p>
                          ) : (
                            <pre>{state.content.output}</pre>
                          )}
                        </div>
                      </details>
                    </>
                  )
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
