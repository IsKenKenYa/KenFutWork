import type {
  MediaDriverAgentChatResponse,
  MediaDriverAgentToolEvent,
  MediaDriverPreview,
  ProviderInstanceResponse,
} from "@kenfutwork/shared";
import {
  CodeBlock,
  CodeBlockHeader,
} from "@zui/components/ai-elements/code-block.js";
import { MessageResponse } from "@zui/components/ai-elements/message.js";
import { Shimmer } from "@zui/components/ai-elements/shimmer.js";
import { Button } from "@zui/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@zui/components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import { TooltipProvider } from "@zui/components/ui/tooltip.js";
import { getCodePreviewTheme } from "@zui/lib/codePreviewPreferences.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@zui/lib/codePreviewSettings.js";
import { useZCodeStoreWithDefault } from "@zui/store/StoreProvider.js";
import { resolveTheme, type Theme } from "@zui/useTheme.js";
import {
  ArrowDownUpIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  Code2Icon,
  DownloadIcon,
  EyeIcon,
  FileCode2Icon,
  GlobeIcon,
  HistoryIcon,
  Loader2Icon,
  MousePointerClickIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { surfaceFetch, surfaceJson } from "./surfaceApi";

const LazyBrowserPane = lazy(() =>
  import("./BrowserPane").then((module) => ({ default: module.BrowserPane })),
);

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolEvents?: MediaDriverAgentToolEvent[];
}

interface ChatModelChoice {
  key: string;
  providerId: string;
  modelId: string;
  label: string;
}

interface PersistedAgentSession {
  id: string;
  title: string;
  targetKey: string;
  updatedAt: number;
  turns: ChatTurn[];
  generatedSource: string;
  generatedPreview: MediaDriverPreview | null;
  docContext: string;
}

type AgentRightTab = "source" | "browser";

const SESSIONS_STORAGE_KEY = "kfw:media-driver-agent:sessions:v1";
const MAX_SAVED_SESSIONS = 20;

const TOOL_LABELS: Record<MediaDriverAgentToolEvent["name"], string> = {
  fetchDocUrl: "读取文档",
  browser_navigate: "浏览器打开",
  browser_click: "页面点击",
  browser_scroll: "页面滚动",
  web_search: "联网搜索",
  readDriverSource: "读取源码",
  submitDriver: "静态校验",
};

const QUICK_PROMPTS = [
  {
    label: "粘贴接口文档链接",
    text: "帮我适配这个接口文档链接：",
  },
  {
    label: "粘贴 curl 示例",
    text: "按下面 curl 的请求和返回格式生成驱动（已遮住密钥）：\n",
  },
  {
    label: "异步视频轮询",
    text: "这是一个异步提交并轮询查询状态的视频接口，提交和查询示例：\n",
  },
] as const;

function targetKeyOf(editingDriverId?: string): string {
  return editingDriverId ?? "new";
}

function createSessionId(): string {
  return `mda-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function deriveSessionTitle(
  turns: readonly ChatTurn[],
  preview: MediaDriverPreview | null,
  editingDriverId?: string,
): string {
  if (preview?.manifest.name) return preview.manifest.name;
  const firstUser = turns.find((turn) => turn.role === "user")?.content.trim();
  if (firstUser) {
    const oneLine = firstUser.replace(/\s+/g, " ");
    return oneLine.length > 28 ? `${oneLine.slice(0, 28)}…` : oneLine;
  }
  return editingDriverId ? `修改 ${editingDriverId}` : "新驱动对话";
}

function readAllSessions(): PersistedAgentSession[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PersistedAgentSession =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.targetKey === "string" &&
          Array.isArray(item.turns) &&
          item.turns.length > 0,
      )
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  } catch {
    return [];
  }
}

function writeAllSessions(sessions: readonly PersistedAgentSession[]): void {
  try {
    if (typeof window === "undefined") return;
    const trimmed = [...sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SAVED_SESSIONS);
    if (trimmed.length === 0) {
      window.localStorage.removeItem(SESSIONS_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 忽略容量上限或受限环境下的存储异常。
  }
}

export function listMediaDriverAgentSessions(
  editingDriverId?: string,
): PersistedAgentSession[] {
  const target =
    editingDriverId === undefined ? null : targetKeyOf(editingDriverId);
  const all = readAllSessions();
  return target ? all.filter((item) => item.targetKey === target) : all;
}

export function clearMediaDriverAgentDraft(editingDriverId?: string): void {
  try {
    if (typeof window === "undefined") return;
    const target = targetKeyOf(editingDriverId);
    const remaining = readAllSessions().filter(
      (item) => item.targetKey !== target,
    );
    writeAllSessions(remaining);
    window.sessionStorage.removeItem(`kfw:media-driver-agent:${target}`);
  } catch {
    // 忽略无痕模式或受限环境下的存储异常。
  }
}

function upsertAgentSession(
  session: PersistedAgentSession,
): PersistedAgentSession[] {
  const hasProgress =
    session.turns.some((turn) => turn.id !== "welcome") ||
    session.generatedSource.length > 0 ||
    session.docContext.length > 0;
  const others = readAllSessions().filter((item) => item.id !== session.id);
  const next = hasProgress ? [session, ...others] : others;
  writeAllSessions(next);
  return next;
}

function deleteAgentSessionById(sessionId: string): PersistedAgentSession[] {
  const next = readAllSessions().filter((item) => item.id !== sessionId);
  writeAllSessions(next);
  return next;
}

function isBrowserToolEvent(event: MediaDriverAgentToolEvent): boolean {
  return (
    event.name === "browser_navigate" ||
    event.name === "browser_click" ||
    event.name === "browser_scroll" ||
    (event.name === "fetchDocUrl" &&
      event.summary.startsWith("已通过内置浏览器渲染读取："))
  );
}

function openedBrowserPage(event: MediaDriverAgentToolEvent): boolean {
  // 点击和滚动沿用已有画面流，只有打开文档时才需要接入浏览器。
  return (
    event.status === "success" &&
    (event.name === "browser_navigate" ||
      (event.name === "fetchDocUrl" && isBrowserToolEvent(event)))
  );
}

function mergeToolEvent(
  prev: readonly MediaDriverAgentToolEvent[],
  next: MediaDriverAgentToolEvent,
): MediaDriverAgentToolEvent[] {
  if (next.status === "running") {
    return [...prev, next];
  }
  const updated = [...prev];
  for (let i = updated.length - 1; i >= 0; i -= 1) {
    const item = updated[i];
    if (item && item.name === next.name && item.status === "running") {
      updated[i] = next;
      return updated;
    }
  }
  updated.push(next);
  return updated;
}

function renderToolEventIcon(event: MediaDriverAgentToolEvent) {
  if (event.status === "running") {
    return (
      <Loader2Icon
        className="size-3.5 shrink-0 animate-spin text-foreground-subtle"
        aria-hidden="true"
      />
    );
  }
  if (event.status === "error") {
    return <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />;
  }
  switch (event.name) {
    case "fetchDocUrl":
    case "browser_navigate":
      return (
        <GlobeIcon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
        />
      );
    case "browser_click":
      return (
        <MousePointerClickIcon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
        />
      );
    case "browser_scroll":
      return (
        <ArrowDownUpIcon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
        />
      );
    case "web_search":
      return (
        <SearchIcon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
        />
      );
    case "readDriverSource":
      return (
        <FileCode2Icon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
        />
      );
    default:
      return (
        <CheckCircle2Icon
          className="size-3.5 shrink-0 text-success"
          aria-hidden="true"
        />
      );
  }
}

function ToolEventsRow({
  prefix,
  events,
}: {
  prefix: string;
  events: readonly MediaDriverAgentToolEvent[];
}) {
  if (events.length === 0) return null;
  const seen = new Map<string, number>();
  return (
    <div className="flex flex-wrap gap-1.5">
      {events.map((event) => {
        const baseKey = `${prefix}-${event.name}-${event.status}-${event.summary}`;
        const count = seen.get(baseKey) ?? 0;
        seen.set(baseKey, count + 1);
        return (
          <div
            key={count === 0 ? baseKey : `${baseKey}-${count}`}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-ui-xs ${
              event.status === "error"
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : event.status === "running"
                  ? "border-border-hover bg-card text-foreground"
                  : "border-border/80 bg-card/70 text-foreground-subtle"
            }`}
          >
            {renderToolEventIcon(event)}
            <span className="shrink-0 font-medium text-foreground">
              {TOOL_LABELS[event.name]}
            </span>
            <span className="max-w-64 truncate">{event.summary}</span>
          </div>
        );
      })}
    </div>
  );
}

function makeGreeting(editingDriverId?: string): ChatTurn {
  return {
    id: "welcome",
    role: "assistant",
    content: editingDriverId
      ? "已载入当前驱动源码。请说明要新增或调整的功能，也可以补充接口文档链接或返回示例。"
      : "请发来图片或视频平台的接口文档链接、curl 或请求返回示例（发送前遮住密钥）。遇到前端渲染的文档页会自动调用内置浏览器打开分析，生成并通过静态校验后即可在右侧直接预览源码。",
  };
}

export function MediaDriverAgentDialog({
  open,
  onOpenChange,
  providers,
  editingDriverId,
  initialSource,
  onApplySource,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers: readonly ProviderInstanceResponse[];
  editingDriverId?: string | undefined;
  initialSource?: string | undefined;
  onApplySource: (result: {
    source: string;
    preview: MediaDriverPreview;
  }) => void;
}) {
  const appTheme = useZCodeStoreWithDefault<Theme>(
    (state) => state.theme,
    "zai-dark",
  );
  const codePreviewSettings = useZCodeStoreWithDefault(
    (state) => state.codePreviewSettings,
    DEFAULT_CODE_PREVIEW_SETTINGS,
  );
  const shikiCodeTheme = useMemo(
    () => getCodePreviewTheme(resolveTheme(appTheme), codePreviewSettings),
    [appTheme, codePreviewSettings],
  );

  const modelChoices = useMemo<ChatModelChoice[]>(
    () =>
      providers
        .filter(
          (provider) =>
            provider.enabled &&
            provider.hasCredential &&
            (provider.protocol === "openai-compatible" ||
              provider.protocol === "anthropic" ||
              provider.protocol === "gemini"),
        )
        .flatMap((provider) =>
          provider.models
            .filter(
              (model) => model.capability === "chat" && model.enabled !== false,
            )
            .map((model) => ({
              key: `${provider.id}:${model.id}`,
              providerId: provider.id,
              modelId: model.id,
              label: `${provider.name} / ${model.name || model.id}`,
            })),
        ),
    [providers],
  );

  const [selectedModelKey, setSelectedModelKey] = useState<string>("");
  const [sessionId, setSessionId] = useState<string>(() => createSessionId());
  const [savedSessions, setSavedSessions] = useState<PersistedAgentSession[]>(
    [],
  );
  const [rightTab, setRightTab] = useState<AgentRightTab>("source");
  const [followBrowser, setFollowBrowser] = useState(0);
  const manualRightTabRef = useRef(false);
  const [turns, setTurns] = useState<ChatTurn[]>(() => [
    makeGreeting(editingDriverId),
  ]);
  const [draftInput, setDraftInput] = useState("");
  const [sending, setSending] = useState(false);
  const [streamingReply, setStreamingReply] = useState("");
  const [streamingToolEvents, setStreamingToolEvents] = useState<
    MediaDriverAgentToolEvent[]
  >([]);
  const [docContext, setDocContext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [generatedSource, setGeneratedSource] = useState<string>("");
  const [generatedPreview, setGeneratedPreview] =
    useState<MediaDriverPreview | null>(null);
  const [editingCodeInline, setEditingCodeInline] = useState(false);
  const [inlineSourceDirty, setInlineSourceDirty] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [revalidateError, setRevalidateError] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [hydratedTarget, setHydratedTarget] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const latestSnapshotRef = useRef<{
    sessionId: string;
    targetKey: string;
    turns: ChatTurn[];
    streamingReply: string;
    streamingToolEvents: MediaDriverAgentToolEvent[];
    generatedSource: string;
    generatedPreview: MediaDriverPreview | null;
    docContext: string;
    sending: boolean;
  }>({
    sessionId,
    targetKey: targetKeyOf(editingDriverId),
    turns,
    streamingReply: "",
    streamingToolEvents: [],
    generatedSource: "",
    generatedPreview: null,
    docContext: "",
    sending: false,
  });
  latestSnapshotRef.current = {
    sessionId,
    targetKey: targetKeyOf(editingDriverId),
    turns,
    streamingReply,
    streamingToolEvents,
    generatedSource,
    generatedPreview,
    docContext,
    sending,
  };

  useEffect(() => {
    if (!sending) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSec(0);
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sending]);

  useEffect(() => {
    // 关闭弹窗或切换目标前先落盘当前在途进度，避免关闭窗口后对话丢失。
    const snap = latestSnapshotRef.current;
    if (snap.sending) {
      const settledTools = snap.streamingToolEvents.map((item) =>
        item.status === "running"
          ? { ...item, status: "error" as const, summary: "窗口已关闭" }
          : item,
      );
      const flushedTurns =
        snap.streamingReply || settledTools.length > 0
          ? [
              ...snap.turns,
              {
                id: `assistant-${Date.now()}`,
                role: "assistant" as const,
                content: snap.streamingReply || "窗口关闭前已保存进度。",
                ...(settledTools.length > 0
                  ? { toolEvents: settledTools }
                  : {}),
              },
            ]
          : snap.turns;
      upsertAgentSession({
        id: snap.sessionId,
        title: deriveSessionTitle(
          flushedTurns,
          snap.generatedPreview,
          snap.targetKey === "new" ? undefined : snap.targetKey,
        ),
        targetKey: snap.targetKey,
        updatedAt: Date.now(),
        turns: flushedTurns,
        generatedSource: snap.generatedSource,
        generatedPreview: snap.generatedPreview,
        docContext: snap.docContext,
      });
    }

    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
    setStreamingReply("");
    setStreamingToolEvents([]);

    if (!open) {
      setHydratedTarget(null);
      return;
    }
    const target = targetKeyOf(editingDriverId);
    const sessions = listMediaDriverAgentSessions(editingDriverId);
    setSavedSessions(sessions);
    const latest = sessions[0];
    if (latest) {
      setSessionId(latest.id);
      setTurns(latest.turns);
      setGeneratedSource(latest.generatedSource);
      setGeneratedPreview(latest.generatedPreview);
      setDocContext(latest.docContext);
    } else {
      setSessionId(createSessionId());
      setTurns([makeGreeting(editingDriverId)]);
      setGeneratedSource("");
      setGeneratedPreview(null);
      setDocContext("");
    }
    setHydratedTarget(target);
    setFollowBrowser(0);
    setRightTab("source");
    manualRightTabRef.current = false;
    setEditingCodeInline(false);
    setInlineSourceDirty(false);
    setRevalidateError(null);
    setDraftInput("");
    setError(null);
  }, [open, editingDriverId]);

  useEffect(() => {
    const target = targetKeyOf(editingDriverId);
    if (!open || sending) return;
    if (hydratedTarget !== target) return;
    const nextList = upsertAgentSession({
      id: sessionId,
      title: deriveSessionTitle(turns, generatedPreview, editingDriverId),
      targetKey: target,
      updatedAt: Date.now(),
      turns,
      generatedSource,
      generatedPreview,
      docContext,
    });
    setSavedSessions(nextList.filter((item) => item.targetKey === target));
  }, [
    open,
    sending,
    hydratedTarget,
    sessionId,
    editingDriverId,
    turns,
    generatedSource,
    generatedPreview,
    docContext,
  ]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (
      modelChoices.length > 0 &&
      !modelChoices.some((choice) => choice.key === selectedModelKey)
    ) {
      setSelectedModelKey(modelChoices[0]?.key ?? "");
    }
  }, [modelChoices, selectedModelKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 新消息或流式输出追加后自动滚动到底部。
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, sending, streamingReply, streamingToolEvents]);

  const activeChoice = useMemo(
    () => modelChoices.find((choice) => choice.key === selectedModelKey),
    [modelChoices, selectedModelKey],
  );

  const currentSource = generatedSource || initialSource || "";
  const hasUserTurns = turns.some((turn) => turn.role === "user");

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleSend = async () => {
    const content = draftInput.trim();
    if (!content || sending || !activeChoice) return;
    const userTurn: ChatTurn = {
      id: `user-${Date.now()}`,
      role: "user",
      content,
    };
    const nextTurns = [...turns, userTurn];
    const reqSeq = ++requestSeqRef.current;
    const isCurrent = () => requestSeqRef.current === reqSeq;
    const controller = new AbortController();
    abortRef.current = controller;
    setTurns(nextTurns);
    setDraftInput("");
    setSending(true);
    setStreamingReply("");
    setStreamingToolEvents([]);
    setError(null);

    let localStreamReply = "";
    let localStreamTools: MediaDriverAgentToolEvent[] = [];

    const commitFinalResponse = (response: MediaDriverAgentChatResponse) => {
      if (!isCurrent()) return;
      setTurns((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: response.reply,
          ...(response.toolEvents.length > 0
            ? { toolEvents: response.toolEvents }
            : {}),
        },
      ]);
      const hasBrowserSuccess = response.toolEvents.some(openedBrowserPage);
      if (hasBrowserSuccess && !localStreamTools.some(openedBrowserPage)) {
        setFollowBrowser((seq) => seq + 1);
      }
      if (response.generatedSource && response.preview) {
        setGeneratedSource(response.generatedSource);
        setGeneratedPreview(response.preview);
        setInlineSourceDirty(false);
        setRevalidateError(null);
        if (!manualRightTabRef.current) {
          setRightTab("source");
        }
      } else if (hasBrowserSuccess && !manualRightTabRef.current) {
        setRightTab("browser");
      }
      if (response.docContext !== undefined) {
        setDocContext(response.docContext);
      }
    };

    try {
      const apiMessages = nextTurns
        .filter((turn) => turn.id !== "welcome")
        .slice(-40)
        .map((turn) => ({ role: turn.role, content: turn.content }));
      const response = await surfaceFetch("/api/media-drivers/agent/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        signal: controller.signal,
        body: JSON.stringify({
          providerId: activeChoice.providerId,
          modelId: activeChoice.modelId,
          messages: apiMessages,
          ...(currentSource.trim() ? { currentSource } : {}),
          ...(editingDriverId ? { editingDriverId } : {}),
          ...(docContext.trim() ? { docContext } : {}),
        }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw new Error(body.error?.message ?? `HTTP ${response.status}`);
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let donePayload: MediaDriverAgentChatResponse | null = null;

        const processBlock = (rawBlock: string) => {
          const lines = rawBlock.split(/\r?\n/);
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (dataLines.length === 0) return;
          const payload = JSON.parse(dataLines.join("\n")) as Record<
            string,
            unknown
          >;
          if (!isCurrent()) return;
          if (eventName === "delta" && typeof payload.text === "string") {
            localStreamReply += payload.text;
            setStreamingReply(localStreamReply);
          } else if (eventName === "tool" && payload.event) {
            const toolEvent = payload.event as MediaDriverAgentToolEvent;
            localStreamTools = mergeToolEvent(localStreamTools, toolEvent);
            setStreamingToolEvents(localStreamTools);
            if (openedBrowserPage(toolEvent)) {
              setFollowBrowser((seq) => seq + 1);
              if (!manualRightTabRef.current) {
                setRightTab("browser");
              }
            }
          } else if (
            eventName === "preview" &&
            typeof payload.generatedSource === "string" &&
            payload.preview
          ) {
            setGeneratedSource(payload.generatedSource);
            setGeneratedPreview(payload.preview as MediaDriverPreview);
            if (!manualRightTabRef.current) {
              setRightTab("source");
            }
          } else if (eventName === "done") {
            donePayload = payload as unknown as MediaDriverAgentChatResponse;
          } else if (eventName === "error") {
            const msg =
              typeof payload.message === "string"
                ? payload.message
                : "助手调用失败，请重试。";
            throw new Error(msg);
          }
        };

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              if (block.trim()) processBlock(block);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) processBlock(buffer);
        } finally {
          reader.releaseLock();
        }

        if (!isCurrent()) return;
        if (donePayload) {
          commitFinalResponse(donePayload);
        } else if (localStreamReply || localStreamTools.length > 0) {
          const settledTools = localStreamTools.map((item) =>
            item.status === "running"
              ? { ...item, status: "error" as const, summary: "连接中断" }
              : item,
          );
          setTurns((prev) => [
            ...prev,
            {
              id: `assistant-${Date.now()}`,
              role: "assistant",
              content: localStreamReply || "连接中断，请重试。",
              ...(settledTools.length > 0 ? { toolEvents: settledTools } : {}),
            },
          ]);
        } else {
          throw new Error("连接提前中断，请重试。");
        }
      } else {
        const payload = (await response.json()) as MediaDriverAgentChatResponse;
        commitFinalResponse(payload);
      }
    } catch (reason) {
      if (!isCurrent()) return;
      if (controller.signal.aborted) {
        if (localStreamReply || localStreamTools.length > 0) {
          const settledTools = localStreamTools.map((item) =>
            item.status === "running"
              ? { ...item, status: "error" as const, summary: "已手动停止" }
              : item,
          );
          setTurns((prev) => [
            ...prev,
            {
              id: `assistant-${Date.now()}`,
              role: "assistant",
              content: localStreamReply || "已停止本轮生成。",
              ...(settledTools.length > 0 ? { toolEvents: settledTools } : {}),
            },
          ]);
        } else {
          // 尚未收到任何输出前即手动停止：回退本条未应答用户消息并保留草稿。
          setTurns((prev) => prev.filter((turn) => turn.id !== userTurn.id));
          setDraftInput(content);
        }
      } else {
        setTurns((prev) => prev.filter((turn) => turn.id !== userTurn.id));
        setDraftInput(content);
        setError(
          reason instanceof Error ? reason.message : "助手调用失败，请重试。",
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (isCurrent()) {
        setStreamingReply("");
        setStreamingToolEvents([]);
        setSending(false);
      }
    }
  };

  const handleDownload = () => {
    if (!generatedSource || !generatedPreview) return;
    const blob = new Blob([generatedSource], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${generatedPreview.manifest.id}.ts`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleRevalidateInline = async () => {
    if (!generatedSource.trim() || revalidating) return;
    setRevalidating(true);
    setRevalidateError(null);
    try {
      const nextPreview = await surfaceJson<MediaDriverPreview>(
        "/api/media-drivers/preview",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: generatedSource }),
        },
      );
      if (editingDriverId && nextPreview.manifest.id !== editingDriverId) {
        throw new Error(`修改驱动时 ID 必须保持为 ${editingDriverId}`);
      }
      setGeneratedPreview(nextPreview);
      setInlineSourceDirty(false);
      setEditingCodeInline(false);
    } catch (reason) {
      setRevalidateError(
        reason instanceof Error ? reason.message : "静态校验失败，请检查语法。",
      );
    } finally {
      setRevalidating(false);
    }
  };

  const handleStartNewSession = () => {
    if (sending) return;
    setSessionId(createSessionId());
    setTurns([makeGreeting(editingDriverId)]);
    setGeneratedSource("");
    setGeneratedPreview(null);
    setDocContext("");
    setError(null);
    setDraftInput("");
    setEditingCodeInline(false);
    setInlineSourceDirty(false);
    setRevalidateError(null);
    setFollowBrowser(0);
    setRightTab("source");
    manualRightTabRef.current = false;
  };

  const handleSelectSession = (targetSession: PersistedAgentSession) => {
    if (sending) return;
    setSessionId(targetSession.id);
    setTurns(targetSession.turns);
    setGeneratedSource(targetSession.generatedSource);
    setGeneratedPreview(targetSession.generatedPreview);
    setDocContext(targetSession.docContext);
    setError(null);
    setEditingCodeInline(false);
    setInlineSourceDirty(false);
    setRevalidateError(null);
    setFollowBrowser(0);
    setRightTab("source");
    manualRightTabRef.current = false;
  };

  const handleDeleteSession = (targetId: string) => {
    if (sending) return;
    const target = targetKeyOf(editingDriverId);
    const remaining = deleteAgentSessionById(targetId).filter(
      (item) => item.targetKey === target,
    );
    setSavedSessions(remaining);
    if (targetId === sessionId) {
      const fallback = remaining[0];
      if (fallback) {
        handleSelectSession(fallback);
      } else {
        handleStartNewSession();
      }
    }
  };

  const handleUseCode = () => {
    if (!generatedSource || !generatedPreview || inlineSourceDirty) return;
    onApplySource({ source: generatedSource, preview: generatedPreview });
    onOpenChange(false);
  };

  const browserRunning =
    sending &&
    streamingToolEvents.some(
      (item) => item.status === "running" && isBrowserToolEvent(item),
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <TooltipProvider>
        <DialogContent
          data-testid="media-driver-agent-dialog"
          onPointerDownOutside={(event) => {
            if (sending) event.preventDefault();
          }}
          className="h-[min(90vh,860px)] w-[min(95vw,1220px)] max-w-[calc(100vw-2rem)] sm:max-w-[1220px] gap-0 overflow-clip bg-background p-0 grid-rows-[auto_minmax(0,1fr)_auto]"
        >
          <DialogHeader className="border-b border-border bg-panel px-5 py-3.5 pr-12">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <DialogTitle className="flex items-center gap-2.5 text-ui-lg font-medium text-foreground">
                <span className="flex size-7 items-center justify-center rounded-lg border border-border bg-card text-foreground">
                  <Code2Icon className="size-4" aria-hidden="true" />
                </span>
                <span>
                  {editingDriverId ? "AI 修改媒体驱动" : "AI 生成媒体驱动"}
                </span>
                {generatedPreview ? (
                  <span className="rounded-md bg-success/12 px-2 py-0.5 text-ui-xs font-medium text-success">
                    静态校验通过
                  </span>
                ) : null}
              </DialogTitle>
              <div className="flex items-center gap-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={sending}
                      data-testid="media-driver-agent-history-button"
                    >
                      <HistoryIcon className="size-3.5" aria-hidden="true" />
                      历史
                      {savedSessions.length > 0 ? (
                        <span className="rounded bg-surface px-1 text-ui-xs tabular-nums text-foreground-subtle">
                          {savedSessions.length}
                        </span>
                      ) : null}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-72">
                    <DropdownMenuLabel className="text-ui-xs text-foreground-subtle">
                      最近对话记录
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {savedSessions.length === 0 ? (
                      <div className="px-2.5 py-4 text-center text-ui-xs text-foreground-subtle">
                        暂无历史对话
                      </div>
                    ) : (
                      savedSessions.map((item) => (
                        <DropdownMenuItem
                          key={item.id}
                          onSelect={() => handleSelectSession(item)}
                          className="flex items-center justify-between gap-2"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span
                              className={`size-1.5 shrink-0 rounded-full ${
                                item.generatedPreview
                                  ? "bg-success"
                                  : item.id === sessionId
                                    ? "bg-primary"
                                    : "bg-border"
                              }`}
                            />
                            <span className="truncate text-ui-sm">
                              {item.title}
                            </span>
                          </div>
                          <Button
                            bare
                            type="button"
                            aria-label={`删除对话 ${item.title}`}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              handleDeleteSession(item.id);
                            }}
                            className="shrink-0 rounded p-1 text-foreground-subtlest hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2Icon className="size-3" aria-hidden="true" />
                          </Button>
                        </DropdownMenuItem>
                      ))
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={sending}
                  data-testid="media-driver-agent-new-session-button"
                  onClick={handleStartNewSession}
                >
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                  新对话
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={sending}
                  onClick={() => {
                    const target = targetKeyOf(editingDriverId);
                    const remaining = deleteAgentSessionById(sessionId).filter(
                      (item) => item.targetKey === target,
                    );
                    setSavedSessions(remaining);
                    setSessionId(createSessionId());
                    setTurns([makeGreeting(editingDriverId)]);
                    setGeneratedSource("");
                    setGeneratedPreview(null);
                    setDocContext("");
                    setError(null);
                    setFollowBrowser(0);
                    setRightTab("source");
                    manualRightTabRef.current = false;
                  }}
                >
                  <RotateCcwIcon className="size-3.5" aria-hidden="true" />
                  重置
                </Button>
              </div>
            </div>
            <DialogDescription className="sr-only">
              独立媒体驱动接口分析与代码生成对话
            </DialogDescription>
          </DialogHeader>

          <div className="grid min-h-0 grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] divide-y divide-border overflow-hidden lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)] lg:grid-rows-1 lg:divide-x lg:divide-y-0">
            <div className="flex min-h-0 flex-col bg-background">
              <div
                ref={scrollRef}
                className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4"
              >
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={`flex flex-col gap-2 ${
                      turn.role === "user" ? "items-end" : "items-start"
                    }`}
                  >
                    {turn.toolEvents?.length ? (
                      <ToolEventsRow
                        prefix={turn.id}
                        events={turn.toolEvents}
                      />
                    ) : null}
                    {turn.role === "user" ? (
                      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl border border-border/80 bg-surface px-4 py-2.5 text-ui-base leading-relaxed text-foreground">
                        {turn.content}
                      </div>
                    ) : (
                      <div className="w-full min-w-0 text-foreground">
                        <MessageResponse
                          theme={appTheme}
                          codePreviewSettings={codePreviewSettings}
                          streaming={false}
                        >
                          {turn.content}
                        </MessageResponse>
                      </div>
                    )}
                  </div>
                ))}

                {!hasUserTurns && !sending ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {QUICK_PROMPTS.map((item) => (
                      <Button
                        bare
                        key={item.label}
                        type="button"
                        onClick={() => {
                          setDraftInput(item.text);
                          textareaRef.current?.focus();
                        }}
                        className="rounded-lg border border-border bg-card px-3 py-1.5 text-ui-xs text-foreground-subtle transition-colors hover:border-border-hover hover:bg-hover hover:text-foreground"
                      >
                        {item.label}
                      </Button>
                    ))}
                  </div>
                ) : null}

                {sending ? (
                  <div className="flex flex-col items-start gap-2.5">
                    <ToolEventsRow
                      prefix="streaming"
                      events={streamingToolEvents}
                    />
                    {streamingReply ? (
                      <div className="w-full min-w-0 text-foreground">
                        <MessageResponse
                          theme={appTheme}
                          codePreviewSettings={codePreviewSettings}
                          streaming
                        >
                          {streamingReply}
                        </MessageResponse>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-2 py-1">
                        <Loader2Icon
                          className="size-3.5 animate-spin text-foreground-subtle"
                          aria-hidden="true"
                        />
                        <Shimmer className="text-ui-sm">
                          正在分析并校验驱动
                        </Shimmer>
                        {elapsedSec > 0 ? (
                          <span className="font-mono text-ui-xs tabular-nums text-foreground-subtlest">
                            {elapsedSec}s
                          </span>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {error ? (
                <div
                  role="alert"
                  className="mx-4 mb-2 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-ui-xs text-destructive"
                >
                  <CircleAlertIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              ) : null}

              <div className="px-4 pt-1 pb-4">
                <div className="rounded-2xl border border-input-border bg-card shadow-xs transition-colors focus-within:border-border-hover">
                  <textarea
                    ref={textareaRef}
                    aria-label="发送接口资料或需求"
                    rows={2}
                    value={draftInput}
                    disabled={sending || !activeChoice}
                    onChange={(event) => setDraftInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder="发送文档链接 / curl / 请求返回示例"
                    className="max-h-40 min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1.5 text-ui-base text-foreground placeholder:text-foreground-subtlest outline-none"
                  />
                  <div className="flex items-center justify-between gap-2 px-3 pt-1 pb-2.5">
                    <div className="min-w-0 flex-1">
                      {modelChoices.length > 0 ? (
                        <Select
                          value={selectedModelKey}
                          onValueChange={setSelectedModelKey}
                        >
                          <SelectTrigger
                            aria-label="对话模型"
                            className="h-8 w-auto max-w-68 border-transparent bg-surface/70 px-2.5 text-ui-xs text-foreground shadow-none hover:bg-hover"
                          >
                            <SelectValue placeholder="选择对话模型" />
                          </SelectTrigger>
                          <SelectContent>
                            {modelChoices.map((choice) => (
                              <SelectItem key={choice.key} value={choice.key}>
                                {choice.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="px-1 text-ui-xs text-warning">
                          请先配置对话模型
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {sending ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="h-8 rounded-lg px-3"
                          onClick={handleStop}
                        >
                          <SquareIcon className="size-3" aria-hidden="true" />
                          停止
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 rounded-lg px-3"
                          disabled={!activeChoice || !draftInput.trim()}
                          onClick={() => void handleSend()}
                        >
                          <ArrowUpIcon
                            className="size-3.5"
                            aria-hidden="true"
                          />
                          发送
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div
              data-testid="media-driver-agent-preview"
              className="flex min-h-0 flex-col bg-panel/60"
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-panel/80 px-3 py-2">
                <div
                  role="tablist"
                  aria-label="右侧视图"
                  className="inline-flex items-center gap-1 rounded-full bg-surface p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === "source"}
                    data-testid="media-driver-agent-tab-source"
                    onClick={() => {
                      manualRightTabRef.current = true;
                      setRightTab("source");
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-ui-xs font-medium transition-colors ${
                      rightTab === "source"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-foreground-subtle hover:text-foreground"
                    }`}
                  >
                    <FileCode2Icon className="size-3.5" aria-hidden="true" />
                    驱动源码
                    {generatedPreview ? (
                      <span className="size-1.5 rounded-full bg-success" />
                    ) : null}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === "browser"}
                    data-testid="media-driver-agent-tab-browser"
                    onClick={() => {
                      manualRightTabRef.current = true;
                      setRightTab("browser");
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-ui-xs font-medium transition-colors ${
                      rightTab === "browser"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-foreground-subtle hover:text-foreground"
                    }`}
                  >
                    {browserRunning ? (
                      <Loader2Icon
                        className="size-3.5 animate-spin text-primary"
                        aria-hidden="true"
                      />
                    ) : (
                      <GlobeIcon className="size-3.5" aria-hidden="true" />
                    )}
                    浏览器
                  </button>
                </div>
                {rightTab === "browser" ? (
                  <span className="truncate text-ui-xs text-foreground-subtle">
                    可直接点击操作页面
                  </span>
                ) : null}
              </div>

              {rightTab === "browser" ? (
                <div
                  data-testid="media-driver-agent-browser-pane"
                  className="min-h-0 flex-1 overflow-hidden"
                >
                  <Suspense
                    fallback={
                      <div className="flex h-full items-center justify-center gap-2 text-ui-xs text-foreground-subtle">
                        <Loader2Icon
                          className="size-4 animate-spin"
                          aria-hidden="true"
                        />
                        正在载入浏览器视图
                      </div>
                    }
                  >
                    <LazyBrowserPane
                      key={sessionId}
                      followConnected={followBrowser}
                    />
                  </Suspense>
                </div>
              ) : generatedPreview ? (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="space-y-2.5 border-b border-border px-4 py-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-ui-base font-medium text-foreground">
                          {generatedPreview.manifest.name}
                        </div>
                        <div className="truncate font-mono text-ui-xs text-foreground-subtle">
                          {generatedPreview.manifest.id}.ts ·{" "}
                          {generatedPreview.manifest.models.length} 个模型
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {inlineSourceDirty ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={revalidating}
                            onClick={() => void handleRevalidateInline()}
                          >
                            {revalidating ? (
                              <Loader2Icon className="size-3.5 animate-spin" />
                            ) : (
                              <RefreshCwIcon className="size-3.5" />
                            )}
                            重新校验
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setEditingCodeInline((prev) => !prev)}
                        >
                          {editingCodeInline ? (
                            <EyeIcon className="size-3.5" aria-hidden="true" />
                          ) : (
                            <Code2Icon
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          )}
                          {editingCodeInline ? "高亮预览" : "编辑源码"}
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {generatedPreview.manifest.models.map((model) => (
                        <span
                          key={model.id}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-ui-xs"
                        >
                          <span className="max-w-40 truncate font-mono text-foreground">
                            {model.id}
                          </span>
                          <span className="text-foreground-subtle">
                            {model.capability === "video" ? "视频" : "图片"}
                          </span>
                          <span className="text-foreground-subtlest">
                            {model.execution === "async" ? "异步" : "同步"}
                          </span>
                          {model.parameters?.length ? (
                            <span className="font-mono text-foreground-subtlest">
                              {model.parameters.length} 参
                            </span>
                          ) : null}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {generatedPreview.manifest.origins.map((origin) => (
                        <span
                          key={origin}
                          className="rounded border border-border/80 bg-surface px-1.5 py-0.5 font-mono text-ui-xs text-foreground-subtle"
                        >
                          {origin}
                        </span>
                      ))}
                    </div>

                    {revalidateError ? (
                      <div
                        role="alert"
                        className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-ui-xs text-destructive"
                      >
                        {revalidateError}
                      </div>
                    ) : null}
                  </div>

                  <div className="min-h-0 flex-1 overflow-hidden p-3">
                    {editingCodeInline ? (
                      <textarea
                        aria-label="编辑驱动源码"
                        value={generatedSource}
                        spellCheck={false}
                        onChange={(event) => {
                          setGeneratedSource(event.currentTarget.value);
                          setInlineSourceDirty(true);
                          setRevalidateError(null);
                        }}
                        className="h-full w-full resize-none rounded-xl border border-input-border bg-card p-3 font-mono text-ui-xs leading-relaxed text-foreground outline-none focus:border-border-hover"
                      />
                    ) : (
                      <CodeBlock
                        code={generatedSource}
                        language="typescript"
                        theme={shikiCodeTheme}
                        appTheme={appTheme}
                        showLineNumbers
                        wrapLongLines={codePreviewSettings.wrapLongLines}
                        fontSizePx={codePreviewSettings.fontSizePx}
                        className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card"
                        contentClassName="min-h-0 flex-1 overflow-auto"
                      >
                        <CodeBlockHeader
                          language="typescript"
                          displayFile={`${generatedPreview.manifest.id}.ts`}
                          className="border-b border-border bg-panel/80 px-3 py-2"
                        />
                      </CodeBlock>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                  <div className="flex size-11 items-center justify-center rounded-2xl border border-border bg-card text-foreground-subtle">
                    <FileCode2Icon className="size-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-ui-base font-medium text-foreground">
                      等待生成驱动代码
                    </div>
                    <div className="text-ui-xs text-foreground-subtle">
                      校验通过后在此高亮预览模型与源码
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-panel px-5 py-3">
            <span className="text-ui-xs text-foreground-subtle">
              静态检查通过后需安装并绑定密钥测试
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!generatedPreview || sending}
                onClick={handleDownload}
              >
                <DownloadIcon className="size-3.5" aria-hidden="true" />
                下载 .ts 文件
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!generatedPreview || sending || inlineSourceDirty}
                onClick={handleUseCode}
              >
                <FileCode2Icon className="size-3.5" aria-hidden="true" />
                使用此代码
              </Button>
            </div>
          </div>
        </DialogContent>
      </TooltipProvider>
    </Dialog>
  );
}
