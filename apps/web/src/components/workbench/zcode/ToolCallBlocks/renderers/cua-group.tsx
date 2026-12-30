import type { ComputerUseControlStatusResponse } from "@kenfutwork/shared";
import { Button } from "@zui/components/ui/button.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  cancelComputerUseControl,
  fetchComputerUseControlStatus,
  pauseComputerUseControl,
  resumeComputerUseControl,
} from "@zui/lib/computerUseControlClient.js";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
  type ScrollMaskState,
} from "@zui/mentions/components/scrollMask.js";
import { buildCuaSummaryPresentation } from "@zui/ToolCallBlocks/renderers/cua.js";
import { CUA_TOOL_ICON } from "@zui/ToolCallBlocks/renderers/cuaIcon.js";
import type { ToolCallBlockRenderContext } from "@zui/ToolCallBlocks/shared.js";
import { ToolLayout } from "@zui/ToolCallBlocks/ToolLayout.js";
import { ToolCallBlock } from "@zui/ToolCallBlocks.js";
import type { ConversationCuaGroupEvent } from "@zui/v4/conversationCuaGroups.js";
import { Pause, Play, Square } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

const TERMINAL_CUA_STATUSES = new Set(["completed", "failed", "stopped"]);
const STICK_TO_BOTTOM_THRESHOLD_PX = 8;

function scrollCuaGroupToBottom(
  viewport: Pick<HTMLElement, "scrollHeight" | "scrollTop">,
) {
  viewport.scrollTop = viewport.scrollHeight;
}

function isCuaGroupViewportAtBottom(
  viewport: Pick<HTMLElement, "clientHeight" | "scrollHeight" | "scrollTop">,
) {
  return (
    viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <=
    STICK_TO_BOTTOM_THRESHOLD_PX
  );
}

interface CuaGroupRenderProps extends ToolCallBlockRenderContext {
  events?: readonly ConversationCuaGroupEvent[];
  renderAssistantMessage?: (
    event: Extract<ConversationCuaGroupEvent, { kind: "assistantMessage" }>,
  ) => ReactNode;
  renderReasoning?: (
    event: Extract<ConversationCuaGroupEvent, { kind: "reasoning" }>,
  ) => ReactNode;
}

function CuaGroupChildren({
  events,
  context,
  renderAssistantMessage,
  renderReasoning,
}: {
  events: readonly ConversationCuaGroupEvent[];
  context: ToolCallBlockRenderContext;
  renderAssistantMessage?: CuaGroupRenderProps["renderAssistantMessage"];
  renderReasoning?: CuaGroupRenderProps["renderReasoning"];
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef(true);
  const [scrollMaskState, setScrollMaskState] = useState<ScrollMaskState>(
    EMPTY_SCROLL_MASK_STATE,
  );
  const updateScrollState = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      setScrollMaskState(EMPTY_SCROLL_MASK_STATE);
      return;
    }
    shouldStickToBottomRef.current = isCuaGroupViewportAtBottom(viewport);
    setScrollMaskState(
      resolveVerticalScrollMaskState({
        clientHeight: viewport.clientHeight,
        scrollHeight: viewport.scrollHeight,
        scrollTop: viewport.scrollTop,
      }),
    );
  }, []);
  const scrollToBottom = useCallback(() => {
    if (!viewportRef.current) return;
    scrollCuaGroupToBottom(viewportRef.current);
    updateScrollState();
  }, [updateScrollState]);

  useLayoutEffect(() => {
    if (shouldStickToBottomRef.current) scrollToBottom();
  }, [events.length, scrollToBottom]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content || typeof ResizeObserver === "undefined") return;

    // 每次尺寸变化都强制吸底会让用户向上查看历史时被截图加载或流式
    // message 拉回底部。只有用户原本位于底部时才跟随新内容。
    const observer = new ResizeObserver(() => {
      if (shouldStickToBottomRef.current) scrollToBottom();
      else updateScrollState();
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollToBottom, updateScrollState]);

  const scrollMaskData =
    scrollMaskState.showTop && scrollMaskState.showBottom
      ? "both"
      : scrollMaskState.showTop
        ? "top"
        : scrollMaskState.showBottom
          ? "bottom"
          : "none";

  return (
    <div
      ref={viewportRef}
      className="max-h-72 overflow-y-auto overscroll-contain"
      data-cua-group-scroll-mask={scrollMaskData}
      onScroll={updateScrollState}
      style={getVerticalScrollMaskStyle(scrollMaskState)}
    >
      <div
        ref={contentRef}
        className="ml-2 space-y-2 border-border border-l pl-3.5"
      >
        {events.map((event) =>
          event.kind === "tool" ? (
            <ToolCallBlock
              key={`tool:${event.row.toolCallId}`}
              toolCallNode={event.node}
              workspacePath={context.workspacePath}
              theme={context.theme}
              codePreviewSettings={context.codePreviewSettings}
              showIcon
              cuaAppIconClassName="size-5"
              onOpenCodeViewer={context.onOpenCodeViewer}
              onOpenFileLink={context.onOpenFileLink}
              onOpenBrowserUrl={context.onOpenBrowserUrl}
              onOpenAutomationsMain={context.onOpenAutomationsMain}
              onLoadFullToolCallFields={context.onLoadFullToolCallFields}
            />
          ) : event.kind === "assistantMessage" ? (
            <div
              key={`message:${event.row.rowId}`}
              className="min-w-0 py-1 text-ui-base text-foreground-subtle"
            >
              <div className="min-w-0">
                {renderAssistantMessage?.(event) ?? (
                  <span className="whitespace-pre-wrap break-words">
                    {event.row.text}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div key={`reasoning:${event.row.rowId}`} className="min-w-0 py-1">
              {renderReasoning?.(event) ?? (
                <span className="whitespace-pre-wrap break-words">
                  {event.row.text}
                </span>
              )}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function CuaLiveControlStrip({ isRunning }: { isRunning: boolean }) {
  const { intl } = useZCodeIntl();
  const [control, setControl] =
    useState<ComputerUseControlStatusResponse | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!isRunning) {
      setControl(null);
      return;
    }
    let cancelled = false;
    const sync = () => {
      void fetchComputerUseControlStatus().then((next) => {
        if (!cancelled && next) setControl(next);
      });
    };
    sync();
    const timer = setInterval(sync, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isRunning]);

  if (!isRunning) return null;
  const paused = control?.status === "paused";

  const targetIdentity = {
    ...(control?.runId ? { runId: control.runId } : {}),
    ...(control?.taskId ? { taskId: control.taskId } : {}),
  };

  const onPause = async () => {
    setPending(true);
    try {
      const next = await pauseComputerUseControl(targetIdentity);
      if (next) setControl(next);
    } finally {
      setPending(false);
    }
  };
  const onResume = async () => {
    setPending(true);
    try {
      const next = await resumeComputerUseControl(targetIdentity);
      if (next) setControl(next);
    } finally {
      setPending(false);
    }
  };
  const onStop = async () => {
    setPending(true);
    try {
      const res = await cancelComputerUseControl(targetIdentity);
      if (res?.state) setControl(res.state);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-surface/60 px-2.5 py-1.5 text-xs">
      <span className="font-medium text-foreground-subtle">
        {intl.formatMessage({
          id: paused
            ? "chat.toolCall.cua.control.paused"
            : "chat.toolCall.cua.control.active",
        })}
      </span>
      <span className="inline-flex items-center gap-1.5">
        {paused ? (
          <Button
            bare
            type="button"
            disabled={pending}
            onClick={() => void onResume()}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-foreground hover:bg-surface-muted disabled:opacity-50"
          >
            <Play className="size-3" />
            {intl.formatMessage({ id: "chat.toolCall.cua.control.resume" })}
          </Button>
        ) : (
          <Button
            bare
            type="button"
            disabled={pending}
            onClick={() => void onPause()}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-foreground hover:bg-surface-muted disabled:opacity-50"
          >
            <Pause className="size-3" />
            {intl.formatMessage({ id: "chat.toolCall.cua.control.pause" })}
          </Button>
        )}
        <Button
          bare
          type="button"
          disabled={pending}
          onClick={() => void onStop()}
          className="inline-flex items-center gap-1 rounded border border-destructive/40 px-2 py-0.5 text-destructive hover:bg-destructive/10 disabled:opacity-50"
        >
          <Square className="size-3" />
          {intl.formatMessage({ id: "chat.toolCall.cua.control.stop" })}
        </Button>
      </span>
    </div>
  );
}

export function CuaGroupToolCallBlock(context: CuaGroupRenderProps) {
  const { intl } = useZCodeIntl();
  const { toolCall, childToolCalls } = context.toolCallNode;
  const events: readonly ConversationCuaGroupEvent[] =
    context.events ??
    childToolCalls.map((node) => ({
      kind: "tool" as const,
      row: {
        rowId: 0,
        turnId: "",
        createdAt: 0,
        createdAtSeq: 0,
        kind: "toolCall" as const,
        toolCallId: node.toolCall.toolId,
        toolName:
          node.toolCall.toolName ?? node.toolCall.kind ?? "Computer Use",
        status: "success" as const,
        input: node.toolCall.input,
        inputText: "",
      },
      node,
    }));
  const latestSummaryEvent = events.findLast(
    (event): event is Extract<ConversationCuaGroupEvent, { kind: "tool" }> =>
      event.kind === "tool" &&
      TERMINAL_CUA_STATUSES.has(event.node.toolCall.status),
  );
  const latestToolSummary =
    latestSummaryEvent !== undefined
      ? buildCuaSummaryPresentation(latestSummaryEvent.node.toolCall, intl, {
          appIconClassName: "size-5",
        })
      : null;
  const isRunning = context.isRunning || toolCall.status === "in_progress";
  const eventCount = events.length;
  const messageCount = events.filter(
    (event) => event.kind === "assistantMessage",
  ).length;
  const eventCountText = intl.formatMessage(
    {
      id:
        eventCount === 1
          ? "chat.toolCall.cua.group.event.one"
          : "chat.toolCall.cua.group.event.other",
    },
    { count: eventCount },
  );
  const messageCountText =
    messageCount > 0 || !isRunning
      ? intl.formatMessage(
          {
            id:
              messageCount === 1
                ? "chat.toolCall.cua.group.message.one"
                : "chat.toolCall.cua.group.message.other",
          },
          { count: messageCount },
        )
      : null;
  const animatedTextClass = isRunning
    ? "cua-group-gradient-text min-w-0 truncate"
    : "min-w-0 truncate text-foreground-subtlest";
  const primaryText = latestSummaryEvent ? (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="shrink-0 size-4 flex items-center justify-center [&_svg]:size-4">
        {latestToolSummary?.icon ?? CUA_TOOL_ICON}
      </span>
      <span className={animatedTextClass}>
        {latestToolSummary ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 font-medium">
              {latestToolSummary.appName}
            </span>
            <span className="min-w-0 truncate">
              {latestToolSummary.primaryText}
            </span>
          </span>
        ) : null}
      </span>
      {latestToolSummary?.isFailed ? (
        <span className="shrink-0 text-foreground-subtlest">
          {intl.formatMessage({ id: "chat.toolCall.status.failed" })}
        </span>
      ) : null}
    </span>
  ) : null;
  const diffCount = (
    <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap">
      {latestSummaryEvent || !isRunning ? <span>·</span> : null}
      <span>
        {eventCountText}
        {messageCountText ? `, ${messageCountText}` : null}
      </span>
    </span>
  );
  const renderContent = useCallback(
    () => (
      <div>
        <CuaLiveControlStrip isRunning={isRunning} />
        <CuaGroupChildren
          events={events}
          context={context}
          renderAssistantMessage={context.renderAssistantMessage}
          renderReasoning={context.renderReasoning}
        />
      </div>
    ),
    [context, events, isRunning],
  );

  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={isRunning ? null : CUA_TOOL_ICON}
      showIcon={!isRunning}
      canToggle={context.canToggle ?? true}
      forceOpen={!isRunning && (context.forceOpen ?? false)}
      kindLabel={
        isRunning
          ? null
          : intl.formatMessage({ id: "chat.toolCall.cua.group.completedLabel" })
      }
      primaryText={isRunning ? primaryText : null}
      prioritizePrimaryText
      diffCount={diffCount}
      animateSummaryContent={isRunning}
      disableSummaryContentAnimation={context.disableSummaryContentAnimation}
      summaryContentKey={
        latestSummaryEvent
          ? `cua:${toolCall.toolId}:tool:${latestSummaryEvent.row.toolCallId}:${latestSummaryEvent.node.toolCall.status}`
          : `cua:${toolCall.toolId}:empty`
      }
      isRunning={isRunning}
      title={
        isRunning
          ? (latestToolSummary?.title ?? toolCall.title)
          : intl.formatMessage({ id: "chat.toolCall.cua.group.completedLabel" })
      }
      renderContent={renderContent}
    />
  );
}
