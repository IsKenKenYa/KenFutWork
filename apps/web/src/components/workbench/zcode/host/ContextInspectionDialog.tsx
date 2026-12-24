import { Modal } from "@kenfutwork/context-insights-ui";
import type {
  ContextRequestInput,
  ContextRequestSummary,
} from "@kenfutwork/shared";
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
import { useContextInspection } from "./useContextInspection";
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
      steps.push({
        key: `${index}-${rawType}`,
        role,
        roleLabel,
        text: extractMessageText(data.content),
        ...(toolName ? { toolName } : {}),
        ...(toolError ? { toolError } : {}),
        toolCalls,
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

function ContextTrajectoryTimeline({
  input,
  output,
  outputPending,
  status,
}: {
  input: ContextRequestInput;
  output: string;
  outputPending: boolean;
  status: ContextRequestSummary["status"];
}) {
  const steps = useMemo(() => buildTrajectorySteps(input), [input]);
  const outputSteps = useMemo(() => parseOutputMessages(output), [output]);
  const formattedOutput = useMemo(
    () => (output && output !== "null" ? formatModelOutput(output) : ""),
    [output],
  );
  return (
    <section
      className="context-inspection-trajectory"
      aria-label="模型调用轨迹"
    >
      <div className="context-inspection-trajectory-head">
        <h2>消息与工具调用轨迹</h2>
        <span className="context-inspection-note">
          共 {steps.length} 条输入消息
        </span>
      </div>
      <ol className="context-inspection-trajectory-list">
        {steps.map((step, idx) => (
          <li
            key={step.key}
            className="context-inspection-traj-item"
            data-role={step.role}
          >
            <div className="context-inspection-traj-meta">
              <span className="context-inspection-traj-index">#{idx + 1}</span>
              <span
                className="context-inspection-traj-role"
                data-role={step.role}
              >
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
                  展开系统提示词（{step.text.length.toLocaleString("zh-CN")}{" "}
                  字符）
                </summary>
                <pre>{step.text}</pre>
              </details>
            ) : step.text ? (
              <pre className="context-inspection-traj-text">{step.text}</pre>
            ) : null}
            {step.toolCalls.length > 0 ? (
              <div className="context-inspection-traj-calls">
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
            ) : null}
          </li>
        ))}
        <li
          className="context-inspection-traj-item context-inspection-traj-output"
          data-role="output"
        >
          <div className="context-inspection-traj-meta">
            <span className="context-inspection-traj-role" data-role="output">
              本次模型输出
            </span>
            <span
              className="context-inspection-status-pill"
              data-status={status}
            >
              {statusLabels[status]}
            </span>
          </div>
          {outputPending ? (
            <p className="context-inspection-empty-note">响应待重新读取</p>
          ) : outputSteps ? (
            outputSteps.map((step) => (
              <div key={step.key} className="context-inspection-traj-calls">
                {step.text ? (
                  <pre className="context-inspection-traj-text">
                    {step.text}
                  </pre>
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
            <pre className="context-inspection-traj-text">
              {formattedOutput}
            </pre>
          )}
        </li>
      </ol>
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
        <button
          key={request.id}
          type="button"
          aria-current={request.id === selected.id ? "true" : undefined}
          onClick={() => onSelect(request.id)}
        >
          第 {number} 次 · #{request.sequence}
        </button>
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
  const state = useContextInspection(call, taskId);
  const data = useMemo(
    () => buildContextTimeline(state.inspected),
    [state.inspected],
  );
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
            <button
              type="button"
              className="context-inspection-btn"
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
              刷新
            </button>
            <button
              type="button"
              className="context-inspection-btn context-inspection-btn-close"
              data-modal-autofocus
              onClick={onClose}
            >
              <X className="context-inspection-btn-icon" aria-hidden="true" />
              关闭
            </button>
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
              {state.requests.map((r) => (
                <li key={r.id}>
                  <button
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
                        #{r.sequence} · {statusLabels[r.status]}
                      </span>
                      <time dateTime={r.startedAt}>
                        {new Date(r.startedAt).toLocaleTimeString()}
                      </time>
                    </div>
                    <div className="context-inspection-req-model">
                      {r.model ?? "模型未知"}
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
                  </button>
                </li>
              ))}
            </ol>
            {state.nextBefore ? (
              <button
                type="button"
                className="context-inspection-load-more"
                disabled={state.busy}
                onClick={() => void state.loadMore()}
              >
                更早请求
              </button>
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
                <button
                  type="button"
                  className="context-inspection-btn context-inspection-btn-sm"
                  onClick={state.cancelRead}
                >
                  停止读取
                </button>
              </div>
            ) : null}
            {state.selected ? (
              <>
                <section className="context-inspection-summary">
                  <div className="context-inspection-summary-head">
                    <div className="context-inspection-summary-title">
                      <h2>请求 #{state.selected.sequence}</h2>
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
                    <button
                      type="button"
                      className="context-inspection-btn"
                      disabled={state.reading}
                      onClick={() => void state.readHistory()}
                    >
                      读取历史上下文
                    </button>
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
                {state.content ? (
                  activeTab === "trajectory" ? (
                    <ContextTrajectoryTimeline
                      input={state.content.input}
                      output={state.content.output}
                      outputPending={state.outputPending}
                      status={state.selected.status}
                    />
                  ) : (
                    <>
                      <ContextInspectionViews
                        key={JSON.stringify([
                          state.selected.runId,
                          state.selected.agentCallId,
                          state.selected.purpose,
                        ])}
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
