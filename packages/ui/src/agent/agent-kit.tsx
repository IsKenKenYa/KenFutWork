"use client";

import {
  AlertTriangleIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ShieldAlertIcon,
  SquareIcon,
} from "lucide-react";
import * as React from "react";
import { cn } from "../lib/cn.js";
import { StatusBadge, type WorkbenchStatus } from "../patterns/workbench.js";
import { ActionIcon, Button } from "../primitives/actions.js";
import { Badge } from "../primitives/display.js";

/* ── 1. 会话列表与条目（响应 data-kf-sidebar="list" | "rail"） ── */

export interface ConversationListProps {
  label?: string | undefined;
  empty?: React.ReactNode | undefined;
  children?: React.ReactNode | undefined;
  className?: string | undefined;
}

export function ConversationList({
  label = "会话列表",
  empty,
  children,
  className,
}: ConversationListProps) {
  const hasChildren = React.Children.count(children) > 0;
  return (
    <ul
      aria-label={label}
      data-slot="conversation-list"
      className={cn("m-0 flex list-none flex-col gap-0.5 p-0", className)}
    >
      {hasChildren ? children : empty}
    </ul>
  );
}

export interface ConversationItemProps {
  title: string;
  subtitle?: string | undefined;
  timestamp?: string | undefined;
  leading?: React.ReactNode | undefined;
  badge?: React.ReactNode | undefined;
  status?: WorkbenchStatus | undefined;
  active?: boolean | undefined;
  unread?: boolean | undefined;
  actions?: React.ReactNode | undefined;
  onSelect?: (() => void) | undefined;
  className?: string | undefined;
}

export function ConversationItem({
  title,
  subtitle,
  timestamp,
  leading,
  badge,
  status,
  active = false,
  unread = false,
  actions,
  onSelect,
  className,
}: ConversationItemProps) {
  return (
    <li
      data-slot="conversation-item"
      data-active={active ? "true" : undefined}
      className={cn(
        "kf-reveal-host group relative flex items-center gap-2 rounded-[var(--kf-radius-md)] px-2 py-1.5 transition-[background-color,color] duration-[var(--kf-duration-fast)]",
        active
          ? "bg-[var(--kf-selected)] text-[var(--kf-fg)]"
          : "text-[var(--kf-fg-muted)] hover:bg-[var(--kf-surface-hover)] hover:text-[var(--kf-fg)]",
        className,
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        title={title}
        className="flex min-h-[var(--kf-control-h-sm)] min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
      >
        {leading ? (
          <span
            aria-hidden="true"
            className="flex size-5 shrink-0 items-center justify-center text-[var(--kf-fg-muted)]"
          >
            {leading}
          </span>
        ) : (
          <span
            aria-hidden="true"
            data-slot="conversation-item-fallback-icon"
            className="hidden size-5 shrink-0 items-center justify-center rounded-[var(--kf-radius-sm)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)] text-[11px] font-semibold text-[var(--kf-fg-muted)]"
          >
            {title.trim().slice(0, 1).toUpperCase() || "•"}
          </span>
        )}
        <span
          data-slot="conversation-item-text"
          className="flex min-w-0 flex-1 flex-col"
        >
          <span className="flex items-center gap-1.5">
            <span
              className={cn(
                "truncate text-xs",
                active || unread
                  ? "font-semibold text-[var(--kf-fg)]"
                  : "font-medium",
              )}
            >
              {title}
            </span>
            {unread ? (
              <>
                <span
                  aria-hidden="true"
                  className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--kf-primary)]"
                />
                <span className="sr-only">未读</span>
              </>
            ) : null}
          </span>
          {subtitle ? (
            <span className="truncate text-[11px] text-[var(--kf-fg-subtle)]">
              {subtitle}
            </span>
          ) : null}
        </span>
      </button>
      {status ? (
        <span data-slot="conversation-item-meta" className="shrink-0">
          <StatusBadge status={status} size="sm" />
        </span>
      ) : null}
      {badge ? (
        <span data-slot="conversation-item-meta" className="shrink-0">
          {badge}
        </span>
      ) : null}
      {timestamp ? (
        <span
          data-slot="conversation-item-meta"
          className="shrink-0 text-[11px] text-[var(--kf-fg-subtle)] tabular-nums"
        >
          {timestamp}
        </span>
      ) : null}
      {actions ? (
        <div
          data-slot="conversation-item-actions"
          className="kf-reveal-actions flex shrink-0 items-center gap-0.5"
        >
          {actions}
        </div>
      ) : null}
    </li>
  );
}

/* ── 2. 消息单元（原生响应 data-kf-chat="document" | "cards"） ── */

export type MessageRole = "user" | "assistant" | "system" | "tool";

export interface MessageItemProps {
  authorRole: MessageRole;
  authorName?: string | undefined;
  authorAvatar?: React.ReactNode | undefined;
  timestamp?: string | undefined;
  status?: WorkbenchStatus | undefined;
  streaming?: boolean | undefined;
  actions?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

const ROLE_DEFAULT_NAME: Record<MessageRole, string> = {
  user: "你",
  assistant: "KenFut Agent",
  system: "系统",
  tool: "工具输出",
};

/**
 * Agent 消息单元：
 * - 支持单聊与多智能体群聊发言者信息；
 * - 通过 data-slot="message-item" 与 data-role 原生响应全局 data-kf-chat（文档流 / 卡片气泡）。
 */
export function MessageItem({
  authorRole,
  authorName,
  authorAvatar,
  timestamp,
  status,
  streaming = false,
  actions,
  footer,
  children,
  className,
}: MessageItemProps) {
  return (
    <article
      data-slot="message-item"
      data-role={authorRole}
      data-streaming={streaming ? "true" : undefined}
      className={cn(
        "kf-reveal-host group flex flex-col gap-1.5 text-sm text-[var(--kf-fg)]",
        className,
      )}
    >
      <div
        data-slot="message-item-header"
        className="flex items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          {authorAvatar ? (
            <span className="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-[var(--kf-radius-sm)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)]">
              {authorAvatar}
            </span>
          ) : null}
          <span className="truncate text-xs font-semibold text-[var(--kf-fg)]">
            {authorName ?? ROLE_DEFAULT_NAME[authorRole]}
          </span>
          {status ? <StatusBadge status={status} size="sm" /> : null}
          {timestamp ? (
            <time className="text-[11px] text-[var(--kf-fg-subtle)] tabular-nums">
              {timestamp}
            </time>
          ) : null}
        </div>
        {actions ? (
          <div className="kf-reveal-actions flex shrink-0 items-center gap-1">
            {actions}
          </div>
        ) : null}
      </div>
      <div
        data-slot="message-item-body"
        className="kf-prose text-sm leading-relaxed text-[var(--kf-fg)]"
      >
        {children}
      </div>
      {footer ? (
        <div
          data-slot="message-item-footer"
          className="flex flex-wrap items-center gap-2 pt-1 text-xs text-[var(--kf-fg-muted)]"
        >
          {footer}
        </div>
      ) : null}
    </article>
  );
}

/* ── 3. Agent 提示词发送器（PromptSender） ── */

export interface PromptSenderProps {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: (() => void) | undefined;
  streaming?: boolean | undefined;
  disabled?: boolean | undefined;
  placeholder?: string | undefined;
  ariaLabel?: string | undefined;
  header?: React.ReactNode | undefined;
  leadingToolbar?: React.ReactNode | undefined;
  trailingToolbar?: React.ReactNode | undefined;
  submitLabel?: string | undefined;
  stopLabel?: string | undefined;
  className?: string | undefined;
}

/**
 * 统一 Agent 输入发送器（借鉴 Ant Design X Sender）：
 * - Enter 发送、Shift+Enter 换行，安全拦截中文 IME 组合态；
 * - 留出 leadingToolbar / trailingToolbar 扩展位对接三列模式菜单、语音与模型选择。
 */
export function PromptSender({
  value,
  onValueChange,
  onSubmit,
  onStop,
  streaming = false,
  disabled = false,
  placeholder = "输入指令或描述目标…",
  ariaLabel = "输入消息",
  header,
  leadingToolbar,
  trailingToolbar,
  submitLabel = "发送",
  stopLabel = "停止生成",
  className,
}: PromptSenderProps) {
  const canSend = !disabled && !streaming && value.trim().length > 0;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (canSend) {
        onSubmit();
      }
    }
  };

  return (
    <div
      data-slot="prompt-sender"
      className={cn(
        "flex flex-col rounded-[var(--kf-radius-lg)] border border-[var(--kf-input-border)] bg-[var(--kf-input)] transition-[border-color] duration-[var(--kf-duration-fast)] focus-within:border-[var(--kf-focus-ring)]",
        disabled && "opacity-60",
        className,
      )}
    >
      {header ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--kf-border)] px-3 py-2">
          {header}
        </div>
      ) : null}
      <textarea
        value={value}
        disabled={disabled}
        rows={2}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={handleKeyDown}
        className="max-h-52 min-h-14 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm text-[var(--kf-fg)] outline-none placeholder:text-[var(--kf-fg-subtle)]"
      />
      <div className="flex items-center justify-between gap-2 px-2 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {leadingToolbar}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {trailingToolbar}
          {streaming && onStop ? (
            <Button
              size="icon-sm"
              variant="destructive"
              aria-label={stopLabel}
              title={stopLabel}
              onClick={onStop}
            >
              <SquareIcon
                aria-hidden="true"
                className="size-3.5 fill-current"
              />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              variant="default"
              aria-label={submitLabel}
              title={submitLabel}
              disabled={!canSend}
              onClick={onSubmit}
            >
              <ArrowUpIcon aria-hidden="true" className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── 4. 推理链与工具调用轨迹（ThoughtChain） ── */

export interface ThoughtStepItem {
  id: string;
  title: string;
  status: WorkbenchStatus;
  summary?: string | undefined;
  detail?: React.ReactNode | undefined;
  durationMs?: number | undefined;
  defaultOpen?: boolean | undefined;
}

export interface ThoughtChainProps {
  items: readonly ThoughtStepItem[];
  label?: string | undefined;
  className?: string | undefined;
}

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 推理步骤与工具调用时间线（借鉴 Ant Design X ThoughtChain）。 */
export function ThoughtChain({
  items,
  label = "执行步骤",
  className,
}: ThoughtChainProps) {
  const [openMap, setOpenMap] = React.useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const item of items) {
      if (item.defaultOpen) initial[item.id] = true;
    }
    return initial;
  });

  const toggle = (id: string) => {
    setOpenMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <ol
      aria-label={label}
      data-slot="thought-chain"
      className={cn(
        "flex flex-col divide-y divide-[var(--kf-border)] rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg-alt)]/60",
        className,
      )}
    >
      {items.map((item) => {
        const expanded = openMap[item.id] === true;
        const expandable = item.detail !== undefined;
        return (
          <li key={item.id} data-slot="thought-step" className="px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              {expandable ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggle(item.id)}
                  className="flex min-h-[var(--kf-control-h-xs)] min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-xs font-medium text-[var(--kf-fg)]"
                >
                  {expanded ? (
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--kf-fg-muted)]"
                    />
                  ) : (
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--kf-fg-muted)]"
                    />
                  )}
                  <span className="truncate">{item.title}</span>
                  {item.summary ? (
                    <span className="truncate font-normal text-[var(--kf-fg-muted)]">
                      {item.summary}
                    </span>
                  ) : null}
                </button>
              ) : (
                <div className="flex min-h-[var(--kf-control-h-xs)] min-w-0 flex-1 items-center gap-2 text-xs font-medium text-[var(--kf-fg)]">
                  <span className="truncate">{item.title}</span>
                  {item.summary ? (
                    <span className="truncate font-normal text-[var(--kf-fg-muted)]">
                      {item.summary}
                    </span>
                  ) : null}
                </div>
              )}
              <div className="flex shrink-0 items-center gap-2">
                {typeof item.durationMs === "number" ? (
                  <span className="font-mono text-[11px] text-[var(--kf-fg-subtle)] tabular-nums">
                    {formatDurationMs(item.durationMs)}
                  </span>
                ) : null}
                <StatusBadge status={item.status} size="sm" />
              </div>
            </div>
            {expandable && expanded ? (
              <div className="mt-2 border-t border-[var(--kf-border)] pt-2 text-xs text-[var(--kf-fg-muted)]">
                {item.detail}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/* ── 5. 工具与命令审批卡（ApprovalCard） ── */

export type ApprovalRiskLevel = "low" | "medium" | "high";

export interface ApprovalCardProps {
  title: string;
  description?: string | undefined;
  riskLevel?: ApprovalRiskLevel | undefined;
  commandPreview?: string | undefined;
  details?: React.ReactNode | undefined;
  resolvedState?: "approved" | "rejected" | undefined;
  busy?: boolean | undefined;
  approveLabel?: string | undefined;
  rejectLabel?: string | undefined;
  approveAlwaysLabel?: string | undefined;
  onApprove?: (() => void) | undefined;
  onReject?: (() => void) | undefined;
  onApproveAlways?: (() => void) | undefined;
  className?: string | undefined;
}

const RISK_META: Record<
  ApprovalRiskLevel,
  { label: string; variant: "info" | "warning" | "destructive" }
> = {
  low: { label: "低风险", variant: "info" },
  medium: { label: "需确认", variant: "warning" },
  high: { label: "高风险", variant: "destructive" },
};

/** 人工审批卡片：高风险操作直观标示，保留明确通过 / 拒绝与持久化结果态。 */
export function ApprovalCard({
  title,
  description,
  riskLevel = "medium",
  commandPreview,
  details,
  resolvedState,
  busy = false,
  approveLabel = "允许执行",
  rejectLabel = "拒绝",
  approveAlwaysLabel,
  onApprove,
  onReject,
  onApproveAlways,
  className,
}: ApprovalCardProps) {
  const risk = RISK_META[riskLevel];
  return (
    <section
      aria-label={title}
      data-slot="approval-card"
      data-risk={riskLevel}
      className={cn(
        "flex flex-col gap-3 rounded-[var(--kf-radius-lg)] border bg-[var(--kf-card)] p-[var(--kf-card-pad)]",
        riskLevel === "high"
          ? "border-[var(--kf-destructive)]"
          : riskLevel === "medium"
            ? "border-[var(--kf-warning)]"
            : "border-[var(--kf-border-strong)]",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 shrink-0",
              riskLevel === "high"
                ? "text-[var(--kf-destructive)]"
                : "text-[var(--kf-warning)]",
            )}
          >
            {riskLevel === "high" ? (
              <ShieldAlertIcon className="size-4" />
            ) : (
              <AlertTriangleIcon className="size-4" />
            )}
          </span>
          <div className="min-w-0">
            <h4 className="kf-heading text-sm font-semibold text-[var(--kf-fg)]">
              {title}
            </h4>
            {description ? (
              <p className="mt-0.5 text-xs text-[var(--kf-fg-muted)]">
                {description}
              </p>
            ) : null}
          </div>
        </div>
        <Badge variant={risk.variant} size="sm">
          {risk.label}
        </Badge>
      </div>
      {commandPreview ? (
        <pre className="overflow-x-auto rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg)] px-3 py-2 font-mono text-xs text-[var(--kf-fg)]">
          <code>{commandPreview}</code>
        </pre>
      ) : null}
      {details ? <div className="text-xs">{details}</div> : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {resolvedState ? (
          <StatusBadge
            status={resolvedState === "approved" ? "success" : "error"}
            label={resolvedState === "approved" ? "已允许" : "已拒绝"}
          />
        ) : (
          <>
            {onReject ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onReject}
              >
                {rejectLabel}
              </Button>
            ) : null}
            {onApproveAlways && approveAlwaysLabel ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={onApproveAlways}
              >
                {approveAlwaysLabel}
              </Button>
            ) : null}
            {onApprove ? (
              <Button
                size="sm"
                variant={riskLevel === "high" ? "destructive" : "default"}
                disabled={busy}
                onClick={onApprove}
              >
                {approveLabel}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/* ── 6. 产物与预览框架（ArtifactFrame） ── */

export interface ArtifactFrameProps {
  title: string;
  subtitle?: string | undefined;
  kind?: string | undefined;
  status?: WorkbenchStatus | undefined;
  toolbar?: React.ReactNode | undefined;
  footer?: React.ReactNode | undefined;
  children: React.ReactNode;
  className?: string | undefined;
}

/** 右侧产物、文件预览与画布宿主统一框架。 */
export function ArtifactFrame({
  title,
  subtitle,
  kind,
  status,
  toolbar,
  footer,
  children,
  className,
}: ArtifactFrameProps) {
  return (
    <section
      aria-label={title}
      data-slot="artifact-frame"
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-panel)]",
        className,
      )}
    >
      <header className="flex min-h-[var(--kf-control-h-lg)] items-center justify-between gap-2 border-b border-[var(--kf-border)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {kind ? (
            <Badge variant="outline" size="sm">
              {kind}
            </Badge>
          ) : null}
          <div className="min-w-0">
            <h3 className="truncate text-xs font-semibold text-[var(--kf-fg)]">
              {title}
            </h3>
            {subtitle ? (
              <p className="truncate text-[11px] text-[var(--kf-fg-muted)]">
                {subtitle}
              </p>
            ) : null}
          </div>
          {status ? <StatusBadge status={status} size="sm" /> : null}
        </div>
        {toolbar ? (
          <div className="flex shrink-0 items-center gap-1">{toolbar}</div>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      {footer ? (
        <footer className="border-t border-[var(--kf-border)] px-3 py-2 text-xs text-[var(--kf-fg-muted)]">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

/* ── 7. 代码块与 Diff 视图（CodeSurface / DiffSurface） ── */

export interface CodeSurfaceProps {
  code: string;
  language?: string | undefined;
  filename?: string | undefined;
  showLineNumbers?: boolean | undefined;
  onCopy?: ((code: string) => void | Promise<void>) | undefined;
  className?: string | undefined;
}

export function CodeSurface({
  code,
  language,
  filename,
  showLineNumbers = false,
  onCopy,
  className,
}: CodeSurfaceProps) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = async () => {
    try {
      if (onCopy) {
        await onCopy(code);
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const lines = code.split("\n");

  return (
    <div
      data-slot="code-surface"
      className={cn(
        "overflow-hidden rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg)]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--kf-border)] bg-[var(--kf-bg-alt)] px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {filename ? (
            <span className="truncate font-mono font-medium text-[var(--kf-fg)]">
              {filename}
            </span>
          ) : null}
          {language ? (
            <span className="font-mono text-[11px] text-[var(--kf-fg-subtle)]">
              {language}
            </span>
          ) : null}
        </div>
        <ActionIcon
          label={copied ? "已复制" : "复制代码"}
          size="xs"
          variant="ghost"
          icon={
            copied ? (
              <CheckIcon className="size-3.5 text-[var(--kf-success)]" />
            ) : (
              <CopyIcon className="size-3.5" />
            )
          }
          onClick={() => void handleCopy()}
        />
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-[var(--kf-fg)]">
        <code>
          {showLineNumbers
            ? lines.map((line, lineOffset) => {
                const lineNumber = lineOffset + 1;
                return (
                  <span key={`line-${lineNumber}`} className="flex gap-3">
                    <span
                      aria-hidden="true"
                      className="w-8 shrink-0 text-right text-[var(--kf-fg-subtle)] tabular-nums select-none"
                    >
                      {lineNumber}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre">
                      {line}
                    </span>
                  </span>
                );
              })
            : code}
        </code>
      </pre>
    </div>
  );
}

export interface DiffLineItem {
  id: string;
  kind: "context" | "added" | "removed";
  content: string;
  oldLine?: number | undefined;
  newLine?: number | undefined;
}

export interface DiffSurfaceProps {
  filename: string;
  lines: readonly DiffLineItem[];
  className?: string | undefined;
}

/** 代码差异展示面：仅使用成功/破坏语义色表达增删，保持等宽行号对齐。 */
export function DiffSurface({ filename, lines, className }: DiffSurfaceProps) {
  const addedCount = lines.filter((line) => line.kind === "added").length;
  const removedCount = lines.filter((line) => line.kind === "removed").length;

  return (
    <div
      data-slot="diff-surface"
      className={cn(
        "overflow-hidden rounded-[var(--kf-radius-md)] border border-[var(--kf-border)] bg-[var(--kf-bg)]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--kf-border)] bg-[var(--kf-bg-alt)] px-3 py-1.5 text-xs">
        <span className="truncate font-mono font-medium text-[var(--kf-fg)]">
          {filename}
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-[var(--kf-success)]">+{addedCount}</span>
          <span className="text-[var(--kf-destructive)]">-{removedCount}</span>
        </span>
      </div>
      <div className="overflow-x-auto font-mono text-xs leading-relaxed">
        {lines.map((line) => (
          <div
            key={line.id}
            data-diff-kind={line.kind}
            className={cn(
              "flex items-baseline gap-2 px-3 py-0.5 whitespace-pre",
              line.kind === "added" &&
                "bg-[var(--kf-success-surface)] text-[var(--kf-fg)]",
              line.kind === "removed" &&
                "bg-[var(--kf-destructive-surface)] text-[var(--kf-fg)]",
            )}
          >
            <span className="w-7 shrink-0 text-right text-[11px] text-[var(--kf-fg-subtle)] tabular-nums select-none">
              {line.oldLine ?? ""}
            </span>
            <span className="w-7 shrink-0 text-right text-[11px] text-[var(--kf-fg-subtle)] tabular-nums select-none">
              {line.newLine ?? ""}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "w-3 shrink-0 text-center font-semibold select-none",
                line.kind === "added" && "text-[var(--kf-success)]",
                line.kind === "removed" && "text-[var(--kf-destructive)]",
              )}
            >
              {line.kind === "added"
                ? "+"
                : line.kind === "removed"
                  ? "-"
                  : " "}
            </span>
            <span className="min-w-0 flex-1">{line.content}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── 8. 空会话快捷起点（WelcomePrompts） ── */

export interface WelcomePromptItem {
  id: string;
  title: string;
  description?: string | undefined;
  prompt: string;
  icon?: React.ReactNode | undefined;
}

export interface WelcomePromptsProps {
  title: string;
  description?: string | undefined;
  prompts: readonly WelcomePromptItem[];
  onSelect: (prompt: string, item: WelcomePromptItem) => void;
  className?: string | undefined;
}

export function WelcomePrompts({
  title,
  description,
  prompts,
  onSelect,
  className,
}: WelcomePromptsProps) {
  return (
    <section
      data-slot="welcome-prompts"
      className={cn("mx-auto flex w-full max-w-2xl flex-col gap-4", className)}
    >
      <div className="space-y-1">
        <h2 className="kf-heading text-lg font-semibold text-[var(--kf-fg)]">
          {title}
        </h2>
        {description ? (
          <p className="text-sm text-[var(--kf-fg-muted)]">{description}</p>
        ) : null}
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {prompts.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.prompt, item)}
            className="flex cursor-pointer flex-col items-start gap-1 rounded-[var(--kf-radius-lg)] border border-[var(--kf-border)] bg-[var(--kf-card)] p-3.5 text-left transition-[border-color,background-color] duration-[var(--kf-duration-fast)] hover:border-[var(--kf-border-strong)] hover:bg-[var(--kf-surface-hover)]"
          >
            <span className="flex items-center gap-2 text-sm font-medium text-[var(--kf-fg)]">
              {item.icon ? (
                <span
                  aria-hidden="true"
                  className="text-[var(--kf-fg-muted)] [&_svg]:size-4"
                >
                  {item.icon}
                </span>
              ) : null}
              <span>{item.title}</span>
            </span>
            {item.description ? (
              <span className="text-xs text-[var(--kf-fg-muted)]">
                {item.description}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </section>
  );
}
