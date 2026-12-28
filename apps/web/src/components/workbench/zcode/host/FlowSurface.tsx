import type {
  FlowEngineLaunch,
  FlowEngineStackContainer,
  FlowEntry,
  FlowHostEngineInfoResponse,
  FlowHostEngineLogsResponse,
  FlowHostStatusResponse,
} from "@kenfutwork/shared";
import {
  buildFlowHelloAck,
  buildFlowIdentity,
  buildFlowNavigate,
  buildFlowTheme,
  FLOW_EMBED_PROTOCOL_VERSION,
  isFlowProjectReady,
  parseFlowInbound,
  resolveFlowEntry,
} from "@kenfutwork/shared";
import { useOptionalAppearance } from "@kenfutwork/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@zui/components/ui/select.js";
import {
  ZCodeStartupLogoBadge,
  ZCodeStartupSpinner,
} from "@zui/root/RootStartupLoading.js";

import {
  ArrowLeft,
  CircleCheck,
  Download,
  Loader2,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useCanvasProjectDirectory } from "./canvasProjectDirectories";
import { refreshFlowProjects, useFlowProjectsSnapshot } from "./flowProjects";
import {
  getFlowSurfaceView,
  registerFlowNavigate,
  setFlowSurfaceView,
  subscribeFlowSurface,
} from "./flowSurfaceState";
import {
  readHostThemeMode,
  useHostThemeMode,
  withFlowThemeHint,
} from "./hostTheme";
import { surfaceFetch, surfaceJson } from "./surfaceApi";

/** 引擎安装状态（与 shared 的 flowEngineInstallStatusSchema.state 同一枚举）。 */
type FlowEngineInstallState = "idle" | "installing" | "ready" | "error";

/**
 * 换一张一次性身份票据（本地实例身份缝）：宿主凭本机接入（cookie）换票，
 * 随 `ff-embed/identity` 注入 flow；票据由 flow 网关带回宿主验签。
 * 换票失败返回 null——不拿假身份硬握，flow 侧会如实降级并给出原因。
 */
async function fetchIdentityTicket(projectId: string): Promise<string | null> {
  try {
    const response = await surfaceFetch("/api/flow/host/identity-ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { token?: unknown };
    return typeof body.token === "string" && body.token.length > 0
      ? body.token
      : null;
  } catch {
    return null;
  }
}

/** 引擎栈托管安装（与原「引擎」页同一条状态机：POST → 轮询到 ready/error/超时）。 */
function useFlowEngineInstall(): {
  state: FlowEngineInstallState;
  notice: string | null;
  install: (launch?: FlowEngineLaunch) => Promise<void>;
  stop: (input: { deleteData: boolean }) => Promise<void>;
} {
  const [state, setState] = useState<FlowEngineInstallState>("idle");
  const [notice, setNotice] = useState<string | null>(null);
  const install = useCallback(
    async (launch?: FlowEngineLaunch) => {
      if (state === "installing") return;
      setState("installing");
      setNotice(null);
      try {
        const start = await surfaceFetch("/api/flow/host/engine/install", {
          method: "POST",
          ...(launch
            ? {
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ launch }),
              }
            : {}),
        });
        if (!start.ok && start.status !== 409) {
          const body = (await start.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          throw new Error(body.error?.message ?? `HTTP ${start.status}`);
        }
        // 轮询安装状态（拉镜像分钟级；上限 30 分钟防挂死）
        const deadline = Date.now() + 30 * 60 * 1000;
        let snapshot: { state: string; error?: string } = {
          state: "installing",
        };
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          const response = await surfaceFetch(
            "/api/flow/host/engine/install/status",
          );
          if (!response.ok) continue;
          snapshot = (await response.json()) as {
            state: string;
            error?: string;
          };
          if (snapshot.state === "ready" || snapshot.state === "error") break;
        }
        if (snapshot.state === "ready") {
          setState("ready");
        } else if (snapshot.state === "error") {
          setNotice(`安装失败：${snapshot.error ?? "详见服务端日志"}`);
          setState("error");
        } else {
          setNotice("安装超时，请稍后重试或查看服务端日志");
          setState("error");
        }
      } catch (error) {
        setNotice(
          `安装失败：${error instanceof Error ? error.message : "未知错误"}`,
        );
        setState("error");
      }
    },
    [state],
  );
  const stop = useCallback(async ({ deleteData }: { deleteData: boolean }) => {
    setNotice(null);
    try {
      const response = await surfaceFetch("/api/flow/host/engine/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deleteData }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(body.error?.message ?? `HTTP ${response.status}`);
      }
      setState("idle");
    } catch (error) {
      setNotice(
        `停止失败：${error instanceof Error ? error.message : "未知错误"}`,
      );
    }
  }, []);
  return { state, notice, install, stop };
}

/**
 * Flow 主区视图（融合进 Code 壳后的承载面）。
 *
 * 「侧边栏随模式变化」的融合形态：flow 导航（工作流/插件/任务中心/引擎）在
 * **壳侧栏**（HostModeSidebarContent），这里只承载内容面——画布 = 内嵌 flow
 * 前端（iframe）+ `ff-embed/v1` 握手（hello-ack → identity 票据）；引擎 =
 * 紧凑信息页。主区不被对话框顶掉（与 Design 同一条不变量）；子视图与导航
 * 把手共享于 flowSurfaceState.ts（模块级存储）。
 */
export function HostFlowSurface({ active = true }: { active?: boolean }) {
  const view = useSyncExternalStore(subscribeFlowSurface, getFlowSurfaceView);
  const { selectedProjectId, projects } = useFlowProjectsSnapshot();
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;
  // 只有 flow 项目走目录迁移探测（recovery）；绑到 Code/Design/Work 项目时
  // 目录由服务端身份换票按 workDir 校验，这里不需要 relink 快照。
  const isFlowProject = selectedProject?.kind === "flow";
  const directory = useCanvasProjectDirectory(
    "flow",
    isFlowProject ? selectedProjectId : null,
  );
  const [entry, setEntry] = useState<FlowEntry | null>(null);
  useEffect(() => {
    let cancelled = false;
    // 门控与父页同一份规则（插件安装态决定入口，运行态只决定主区显示什么）。
    const resolve = (status: FlowHostStatusResponse | null) =>
      resolveFlowEntry({ pluginInstalled: true, pluginEnabled: true, status });
    surfaceJson<FlowHostStatusResponse>("/api/flow/host/status")
      .then((status) => {
        if (!cancelled) setEntry(resolve(status));
      })
      .catch(() => {
        if (!cancelled) setEntry(resolve(null));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const binding = directory.snapshot;
  // flow 项目带目录迁移状态；绑到 Code/Design/Work 项目时没有 flow 迁移，
  // 项目存在于列表即视为可绑定（网关 gate 首次绑定 generation 为 1）。
  const directoryReady = isFlowProject
    ? Boolean(
        binding && !directory.error && binding.flow?.phase === "available",
      )
    : Boolean(selectedProject);
  const bindingGeneration = binding?.flow?.generation ?? 1;

  return (
    <div className="h-full min-h-0 bg-background">
      {view === "logs" ? (
        <EngineLogsView />
      ) : view === "engine" ? (
        <EngineView />
      ) : entry === null ? (
        <div
          role="status"
          className="flex h-full items-center justify-center text-sm text-foreground-subtle"
        >
          正在获取 flow 宿主状态…
        </div>
      ) : entry.available &&
        entry.frontendUrl &&
        selectedProjectId &&
        directoryReady ? (
        <FlowCanvasEmbed
          key={`${selectedProjectId}:${bindingGeneration}`}
          projectId={selectedProjectId}
          generation={bindingGeneration}
          frontendUrl={entry.frontendUrl}
          active={active}
        />
      ) : entry.available && entry.frontendUrl ? (
        <div
          role="status"
          aria-busy={directory.checking && !directory.error ? true : undefined}
          aria-label={
            directory.checking && !directory.error ? "检查目录" : undefined
          }
          className="flex h-full flex-col items-center justify-center gap-5 text-sm text-foreground-subtle"
        >
          {directory.checking && !directory.error ? (
            /* 全站唯一加载动画（黑色 logo + 无底板 + 下方转圈），与启动屏同一组件 */
            <>
              <ZCodeStartupLogoBadge />
              <ZCodeStartupSpinner />
            </>
          ) : (
            <span>
              {directory.error ??
                (!selectedProjectId ? "选择项目" : "项目目录待恢复")}
            </span>
          )}
          {directory.snapshot?.flow &&
          directory.snapshot.flow.phase !== "available" ? (
            <button
              type="button"
              disabled={directory.busy}
              onClick={() => {
                void directory.recover().then((receipt) => {
                  if (receipt) void refreshFlowProjects();
                });
              }}
              className="rounded-md border border-border px-3 py-1.5"
            >
              {directory.snapshot.flow.phase === "idle"
                ? "重新关联"
                : "继续恢复"}
            </button>
          ) : null}
          {directory.snapshot?.flow?.receipt ? (
            <span>
              {directory.snapshot.flow.receipt.remoteOutstanding} 远端待确认
            </span>
          ) : null}
        </div>
      ) : entry.available ? (
        // 插件在、适配层/引擎没就绪：如实报原因并给一条去引擎页的路（不放空壳）。
        <div
          role="status"
          className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-sm text-foreground-subtle"
        >
          <span>{entry.reason}</span>
          <button
            type="button"
            onClick={() => setFlowSurfaceView("engine")}
            className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            打开引擎页
          </button>
        </div>
      ) : (
        <div
          role="status"
          className="flex h-full items-center justify-center px-8 text-center text-sm text-foreground-subtle"
        >
          {entry.reason}
        </div>
      )}
    </div>
  );
}

/** flow 前端 iframe 与 `ff-embed/v1` 握手（hello-ack + 一次性身份票据注入 + 主题跟随 + 站内导航）。 */
function FlowCanvasEmbed({
  frontendUrl,
  active,
  projectId,
  generation,
}: {
  frontendUrl: string;
  active: boolean;
  projectId: string;
  generation: number;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const appearanceCtx = useOptionalAppearance();
  const themeMode = useHostThemeMode();
  const themeModeRef = useRef(themeMode);
  themeModeRef.current = themeMode;
  const kfThemeSnapshot = useMemo(
    () => ({
      type: "kf-theme/v1" as const,
      scheme: themeMode,
      pack: appearanceCtx?.activeThemeId ?? "kenfut-studio",
      radius: appearanceCtx?.settings.geometry.radius ?? "default",
      density: appearanceCtx?.settings.layout.density ?? "default",
      wallpaperActive:
        (appearanceCtx?.settings.wallpaper.kind ?? "none") !== "none",
    }),
    [appearanceCtx, themeMode],
  );
  const kfThemeSnapshotRef = useRef(kfThemeSnapshot);
  kfThemeSnapshotRef.current = kfThemeSnapshot;
  // 首帧外观只取挂载时的值：改 src 会让 iframe 重新加载，之后的切换走主题消息。
  const [frameSrc] = useState(() =>
    withFlowThemeHint(frontendUrl, readHostThemeMode()),
  );
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  // 引擎没起时 iframe 永远不 onLoad：8 秒后把「正在打开」换成去引擎页的引导，
  // 不让用户对着无限加载发呆（fail loud，不猜「也许马上好」）。
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  useEffect(() => {
    if (frameLoaded) return;
    const timer = window.setTimeout(() => setLoadTimedOut(true), 8000);
    return () => window.clearTimeout(timer);
  }, [frameLoaded]);
  const flowOrigin = useMemo(() => {
    try {
      return new URL(frontendUrl).origin;
    } catch {
      return null;
    }
  }, [frontendUrl]);

  useEffect(() => {
    if (!flowOrigin) return;
    let disposed = false;
    let identityAttempt = 0;
    let identitySent = false;
    const handshakeTimer = window.setTimeout(() => {
      if (!disposed) setConnectionError("Flow 握手超时，请检查网关状态。");
    }, 15_000);
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== flowOrigin) return;
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame) return;
      const message = parseFlowInbound(event.data, {
        origin: event.origin,
        allowedOrigin: flowOrigin,
      });
      if (!message) return;
      if (message.type === "ff-embed/hello") {
        const attempt = ++identityAttempt;
        identitySent = false;
        frame.postMessage(
          buildFlowHelloAck(FLOW_EMBED_PROTOCOL_VERSION),
          flowOrigin,
        );
        // flow 在发 hello 之前已装好消息监听：主题紧跟 hello-ack 下发，界面随宿主外观。
        frame.postMessage(
          buildFlowTheme(FLOW_EMBED_PROTOCOL_VERSION, themeModeRef.current),
          flowOrigin,
        );
        frame.postMessage(kfThemeSnapshotRef.current, flowOrigin);
        setConnected(false);
        void fetchIdentityTicket(projectId).then((hostToken) => {
          const target = frameRef.current?.contentWindow;
          if (
            !disposed &&
            attempt === identityAttempt &&
            hostToken &&
            target === frame
          ) {
            target.postMessage(
              buildFlowIdentity(FLOW_EMBED_PROTOCOL_VERSION, hostToken),
              flowOrigin,
            );
            identitySent = true;
          } else if (!disposed && attempt === identityAttempt && !hostToken) {
            setConnectionError("Flow 身份验证失败，请检查网关配置。");
          }
        });
        return;
      }
      if (message.type === "ff-embed/ready") {
        window.clearTimeout(handshakeTimer);
        const valid =
          identitySent &&
          isFlowProjectReady(message, projectId) &&
          message.generation === generation;
        setConnected(valid);
        setConnectionError(
          valid ? null : "Flow 项目绑定不匹配，请重新打开项目。",
        );
      }
      if (
        message.type === "ff-embed/error" ||
        message.type === "ff-embed/bye"
      ) {
        setConnected(false);
        setConnectionError("Flow 连接失败，请检查网关状态。");
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      disposed = true;
      window.clearTimeout(handshakeTimer);
      window.removeEventListener("message", onMessage);
    };
  }, [flowOrigin, projectId, generation]);

  // 宿主切换外观时同步给 flow。握手前 flow 还没有监听，这条消息会被丢弃，
  // 随后 hello 到达时握手分支会补发当前主题。
  useEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (!flowOrigin || !frame) return;
    frame.postMessage(
      buildFlowTheme(FLOW_EMBED_PROTOCOL_VERSION, themeMode),
      flowOrigin,
    );
    frame.postMessage(kfThemeSnapshot, flowOrigin);
  }, [flowOrigin, kfThemeSnapshot, themeMode]);

  // 站内导航把手（握手前点击是 no-op，flow 会按默认页落地）；注册进共享状态，
  // 壳侧栏的 flow 导航项经 flowSurfaceState 驱动这里的 iframe 路由。
  useEffect(() => {
    if (!flowOrigin || !connected) return;
    registerFlowNavigate((path) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || !connected) return;
      frame.postMessage(
        buildFlowNavigate(FLOW_EMBED_PROTOCOL_VERSION, path),
        flowOrigin,
      );
    });
    return () => {
      registerFlowNavigate(null);
    };
  }, [flowOrigin, connected]);

  if (!flowOrigin) {
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center text-sm text-foreground-subtle"
      >
        flow 前端地址不合法（{frontendUrl}）· 检查 KENFUTWORK_FLOW_FRONTEND_URL
      </div>
    );
  }
  return (
    <div className="relative h-full w-full">
      {connectionError ? (
        <p
          role="alert"
          className="absolute inset-x-0 top-0 z-10 bg-background px-3 py-2 text-xs text-destructive"
        >
          {connectionError}
        </p>
      ) : null}
      <iframe
        ref={frameRef}
        src={frameSrc}
        title="Flow 工作流画布"
        className={`h-full w-full border-0 transition-opacity duration-300 ${
          frameLoaded ? "opacity-100" : "opacity-0"
        }`}
        inert={!active}
        tabIndex={active ? 0 : -1}
        onLoad={() => setFrameLoaded(true)}
        allow="clipboard-read; clipboard-write; fullscreen"
      />
      {!frameLoaded ? (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-background"
        >
          {/* 全站唯一加载动画（黑色 logo + 无底板 + 下方转圈），与启动屏同一组件 */}
          <ZCodeStartupLogoBadge />
          <ZCodeStartupSpinner />
          {loadTimedOut ? (
            <button
              type="button"
              onClick={() => setFlowSurfaceView("engine")}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground transition-opacity hover:opacity-90"
            >
              去引擎页安装
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** `unreachable` = 查询容器清单失败（Docker 无响应等），与「未安装」不是一回事。 */
type EngineDisplayState = FlowEngineInstallState | "unreachable";

const ENGINE_STATE_META: Record<
  EngineDisplayState,
  { label: string; className: string }
> = {
  idle: { label: "未安装", className: "bg-hover text-foreground-subtle" },
  installing: { label: "安装中", className: "bg-hover text-foreground" },
  ready: { label: "已就绪", className: "bg-emerald-500/10 text-emerald-600" },
  error: { label: "安装失败", className: "bg-destructive/10 text-destructive" },
  unreachable: {
    label: "状态未知",
    className: "bg-amber-500/10 text-amber-600",
  },
};

const LOG_LINE_OPTIONS = [500, 1000, 5000, 10000] as const;
const DEFAULT_LOG_LINES = 500;

function logQuery(source: string, tail: number) {
  const params = new URLSearchParams({ source: "install", tail: String(tail) });
  if (source.startsWith("container:")) {
    params.set("source", "container");
    params.set("container", source.slice("container:".length));
  }
  return `/api/flow/host/engine/logs?${params.toString()}`;
}

function downloadText(name: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name.replace(/[\\/:*?"<>|]+/g, "-");
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 引擎日志独立页：安装日志与各运行中容器的 docker logs。 */
function EngineLogsView() {
  const [info, setInfo] = useState<FlowHostEngineInfoResponse | null>(null);
  const [source, setSource] = useState("install");
  const [lineLimit, setLineLimit] = useState(DEFAULT_LOG_LINES);
  const [log, setLog] = useState<FlowHostEngineLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const containers = info?.stack.containers ?? [];
  const selectedContainer = source.startsWith("container:")
    ? source.slice("container:".length)
    : null;

  const loadInfo = useCallback(async () => {
    try {
      setInfo(
        await surfaceJson<FlowHostEngineInfoResponse>(
          "/api/flow/host/engine/info",
        ),
      );
      setInfoError(null);
    } catch (failure) {
      setInfoError(
        failure instanceof Error ? failure.message : "引擎信息读取失败。",
      );
    }
  }, []);

  const loadLog = useCallback(
    async (sourceValue: string, quiet = false, tail = lineLimit) => {
      if (!quiet) setLoading(true);
      try {
        setLog(
          await surfaceJson<FlowHostEngineLogsResponse>(
            logQuery(sourceValue, tail),
          ),
        );
        setError(null);
      } catch (failure) {
        setLog(null);
        setError(failure instanceof Error ? failure.message : "日志读取失败。");
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [lineLimit],
  );

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);
  useEffect(() => {
    setLog(null);
    void loadLog(source);
  }, [loadLog, source]);
  useEffect(() => {
    if (source !== "install" || info?.install.state !== "installing") return;
    const timer = window.setInterval(() => {
      void loadInfo();
      void loadLog("install", true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [info?.install.state, loadInfo, loadLog, source]);
  useEffect(() => {
    if (
      selectedContainer &&
      !containers.some(
        (container) =>
          container.name === selectedContainer ||
          container.service === selectedContainer,
      )
    )
      setSource("install");
  }, [containers, selectedContainer]);

  const exportLog = async () => {
    setExporting(true);
    setError(null);
    try {
      const current = await surfaceJson<FlowHostEngineLogsResponse>(
        logQuery(source, source === "install" ? 0 : 20_000),
      );
      downloadText(
        source === "install"
          ? "dify-stack-install.log"
          : `${selectedContainer ?? "container"}-logs.log`,
        current.lines.join("\n"),
      );
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "日志导出失败，请重试。",
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col px-6 py-5">
      <header className="flex items-center gap-3">
        <button
          type="button"
          aria-label="返回引擎"
          onClick={() => setFlowSurfaceView("engine")}
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <h1 className="text-lg font-semibold">日志</h1>
        {log ? (
          <span className="min-w-0 truncate text-xs text-foreground-subtle">
            {log.title}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadInfo();
              void loadLog(source);
            }}
            disabled={loading}
            aria-label="刷新日志"
            title="刷新日志"
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void exportLog()}
            disabled={exporting || !log}
            className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs text-foreground transition-colors hover:border-foreground/30 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            导出
          </button>
        </div>
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger
            aria-label="日志来源"
            variant="outline"
            className="w-64"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="install">安装日志</SelectItem>
            {containers.map((container) => (
              <SelectItem
                key={container.name}
                value={`container:${container.name}`}
              >
                {container.service} · {container.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={String(lineLimit)}
          onValueChange={(value) => setLineLimit(Number(value))}
        >
          <SelectTrigger
            aria-label="显示行数"
            variant="outline"
            className="w-28"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LOG_LINE_OPTIONS.map((count) => (
              <SelectItem key={count} value={String(count)}>
                {count} 行
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {log?.truncated ? (
          <span className="text-xs text-foreground-subtle">
            仅显示最后 {lineLimit} 行
          </span>
        ) : null}
        {log?.path ? (
          <span
            className="min-w-0 truncate font-mono text-[11px] text-foreground-subtle"
            title={log.path}
          >
            {log.path}
          </span>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {(infoError ?? info?.stack.error) ? (
        <p
          className="mt-1 text-xs text-destructive"
          title={infoError ?? info?.stack.error}
        >
          容器清单不可用：仅能读取安装日志
        </p>
      ) : null}

      <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-xl border border-border">
        <pre className="h-full overflow-auto whitespace-pre-wrap break-all px-4 py-3 font-mono text-[11px] leading-5">
          {loading && !log
            ? "读取日志…"
            : log && log.lines.length > 0
              ? log.lines.join("\n")
              : "暂无日志"}
        </pre>
      </div>
    </div>
  );
}

/** 引擎信息页（紧凑版）：状态 / 容器事实 / 地址 / 安装与停止（数据面一次取全）。 */
function EngineView() {
  const [info, setInfo] = useState<FlowHostEngineInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stopAsk, setStopAsk] = useState(false);
  const [launchChoice, setLaunchChoice] = useState<FlowEngineLaunch | null>(
    null,
  );
  const { state, notice, install, stop } = useFlowEngineInstall();

  const load = useCallback(async (quiet: boolean) => {
    if (!quiet) setLoading(true);
    try {
      setInfo(
        await surfaceJson<FlowHostEngineInfoResponse>(
          "/api/flow/host/engine/info",
        ),
      );
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "读取失败");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);
  const refresh = useCallback(() => load(false), [load]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 状态以运行期事实为准：本进程的安装动作 > 安装记录 > 容器清单。
  // 服务重启后安装记录归零（`idle`），栈在跑却不能显示成「未安装」；
  // 容器清单读不到（Docker 无响应）也不是「未安装」，单独给 `unreachable`。
  const stackContainers = info?.stack.containers ?? [];
  const stackError = info?.stack.error ?? null;
  const engineState: EngineDisplayState =
    state !== "idle"
      ? state
      : info?.install.state && info.install.state !== "idle"
        ? info.install.state
        : stackContainers.length > 0
          ? "ready"
          : stackError
            ? "unreachable"
            : "idle";
  // 安装中静默轮询：日志尾随和容器状态都跟着走，不闪 loading。
  // 查询失败（Docker 未就绪）按 10s 自愈重试，容器服务回来后不用手动刷新。
  // 一次性局部常量：页面轮询节奏，不进治理表（治理表管 agent 限额与工具超时）。
  useEffect(() => {
    const intervalMs =
      engineState === "installing"
        ? 3_000
        : engineState === "unreachable" || engineState === "idle"
          ? 10_000
          : null;
    if (intervalMs === null) return;
    const timer = window.setInterval(() => void load(true), intervalMs);
    return () => window.clearInterval(timer);
  }, [engineState, load]);
  // 安装收尾（成功或失败）后再拉一次快照：日志尾部与容器事实停在最终状态。
  useEffect(() => {
    if (state === "ready" || state === "error") void load(true);
  }, [state, load]);
  const meta = ENGINE_STATE_META[engineState] ?? ENGINE_STATE_META.idle;
  const wslPath = info?.probe.paths.find((path) => path.id === "wsl2");
  const wslUsable = Boolean(wslPath?.available && wslPath?.distro);
  const activeLaunch: FlowEngineLaunch =
    launchChoice ??
    (info?.probe.recommended === "wsl2" && wslUsable
      ? { kind: "wsl2", distro: wslPath?.distro ?? "" }
      : { kind: "host" });
  return (
    <div className="h-full overflow-y-auto">
      <div className="flex w-full flex-col px-6 py-5">
        <header className="flex items-center gap-3">
          <h1 className="text-lg font-semibold">引擎</h1>
          <span
            className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${meta.className}`}
          >
            {engineState === "ready" ? (
              <CircleCheck className="h-3.5 w-3.5" />
            ) : engineState === "installing" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : engineState === "error" ? (
              <TriangleAlert className="h-3.5 w-3.5" />
            ) : null}
            {loading && !info ? "读取中…" : meta.label}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              aria-label="刷新"
              title="刷新"
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFlowSurfaceView("logs")}
              className="rounded-lg border border-border px-2.5 py-1 text-xs text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground"
            >
              日志
            </button>
            {engineState === "installing" ? (
              <button
                type="button"
                onClick={() => void stop({ deleteData: false })}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground-subtle transition-colors hover:border-foreground/30 hover:text-foreground"
              >
                取消安装
              </button>
            ) : engineState === "ready" ? (
              stopAsk ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setStopAsk(false);
                      void stop({ deleteData: false });
                    }}
                    className="rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-foreground/30"
                  >
                    停止并保留数据
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStopAsk(false);
                      void stop({ deleteData: true });
                    }}
                    className="rounded-lg border border-destructive/40 px-3 py-1.5 text-xs text-destructive transition-colors hover:border-destructive"
                  >
                    停止并删除数据
                  </button>
                  <button
                    type="button"
                    onClick={() => setStopAsk(false)}
                    className="px-2 py-1.5 text-xs text-foreground-subtle transition-colors hover:text-foreground"
                  >
                    返回
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setStopAsk(true)}
                  className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground transition-colors hover:border-foreground/30"
                >
                  停止引擎
                </button>
              )
            ) : engineState === "unreachable" ? null : (
              <>
                {wslUsable ? (
                  <div className="flex items-center gap-1 rounded-full bg-hover/60 p-1">
                    <button
                      type="button"
                      aria-pressed={activeLaunch.kind === "host"}
                      onClick={() => setLaunchChoice({ kind: "host" })}
                      className="rounded-full px-2.5 py-1 text-xs text-foreground-subtle transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                    >
                      本机容器
                    </button>
                    <button
                      type="button"
                      aria-pressed={activeLaunch.kind === "wsl2"}
                      onClick={() =>
                        setLaunchChoice({
                          kind: "wsl2",
                          distro: wslPath?.distro ?? "",
                        })
                      }
                      className="rounded-full px-2.5 py-1 text-xs text-foreground-subtle transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                    >
                      WSL2 · {wslPath?.distro}
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void install(activeLaunch)}
                  className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground transition-opacity hover:opacity-90"
                >
                  {engineState === "error" ? "重试安装" : "安装引擎栈"}
                </button>
              </>
            )}
          </div>
        </header>

        {loadError ? (
          <p className="mt-3 text-xs text-destructive">{loadError}</p>
        ) : null}
        {notice ? (
          <p className="mt-3 text-xs text-destructive">{notice}</p>
        ) : null}
        {info?.install.error ? (
          <p className="mt-3 text-xs text-destructive">{info.install.error}</p>
        ) : null}
        <div className="mt-4 overflow-hidden rounded-xl border border-border bg-card text-sm">
          {/* 列宽均分 + 居中：定宽 flex 会让「端口」列吃掉剩余宽度，右侧留一大片空白。 */}
          <div className="grid grid-cols-3 items-center gap-3 border-b border-border px-4 py-2 text-xs text-foreground-subtle">
            <span className="text-center">服务</span>
            <span className="text-center">健康</span>
            <span className="text-center">端口</span>
          </div>
          {info && info.stack.containers.length > 0 ? (
            info.stack.containers.map(
              (container: FlowEngineStackContainer, index) => (
                <div
                  key={container.name}
                  className={`grid grid-cols-3 items-center gap-3 px-4 py-2.5 text-center ${
                    index === info.stack.containers.length - 1
                      ? ""
                      : "border-b border-border"
                  }`}
                >
                  <span
                    className="min-w-0 truncate font-mono text-xs"
                    title={container.name}
                  >
                    {container.service}
                  </span>
                  <span
                    className={`text-xs ${
                      container.health === "healthy"
                        ? "text-emerald-600"
                        : container.health === "starting"
                          ? "text-amber-600 dark:text-amber-400"
                          : container.health
                            ? "text-destructive"
                            : "text-foreground-subtle"
                    }`}
                  >
                    {container.health ?? container.state}
                  </span>
                  <span
                    className="min-w-0 truncate font-mono text-[11px] text-foreground-subtle"
                    title={container.ports.join("  ")}
                  >
                    {container.ports.join("  ")}
                  </span>
                </div>
              ),
            )
          ) : (
            <p
              className="px-4 py-3 text-center text-xs text-foreground-subtle"
              title={stackError ?? undefined}
            >
              {stackError
                ? /docker api|daemon|dockerDesktop|pipe|cannot connect/iu.test(
                    stackError,
                  )
                  ? "Docker 未运行：请先打开 Docker Desktop，启动后这里会自动安装并初始化引擎"
                  : "容器清单读取失败：检查本机 Docker 后刷新"
                : "没有运行中的容器"}
            </p>
          )}
        </div>

        {info ? (
          <div className="mt-4 overflow-hidden rounded-xl border border-border bg-card text-sm">
            <div className="grid grid-cols-2 items-center gap-3 border-b border-border px-4 py-2 text-xs text-foreground-subtle">
              <span className="text-center">项</span>
              <span className="text-center">值</span>
            </div>
            {(
              [
                ["工作流画布", info.addresses.frontendUrl],
                ["身份校验回调", info.addresses.hostIdentityUrl],
                ["compose 文件", info.addresses.composeFile],
                ["数据目录", info.addresses.dataDir],
              ] as ReadonlyArray<[string, string | null]>
            ).map(([label, value], index, rows) => (
              <div
                key={label}
                className={`grid grid-cols-2 items-center gap-3 px-4 py-2.5 text-center ${
                  index === rows.length - 1 ? "" : "border-b border-border"
                }`}
              >
                <span className="text-foreground-subtle">{label}</span>
                <span
                  className="min-w-0 truncate font-mono text-xs"
                  title={value ?? ""}
                >
                  {value ?? "未配置"}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
