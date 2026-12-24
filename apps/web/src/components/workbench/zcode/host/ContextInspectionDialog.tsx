import { Modal } from "@kenfutwork/context-insights-ui";
import type { ContextRequestSummary } from "@kenfutwork/shared";
import { RefreshCw, X } from "lucide-react";
import { type RefObject, useId, useLayoutEffect, useMemo } from "react";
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
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
