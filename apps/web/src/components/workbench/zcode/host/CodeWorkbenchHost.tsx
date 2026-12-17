"use client";

import type {
  ExecutionMode,
  ManagementTarget,
  VoiceSettings,
  WorkbenchMode,
  WorkbenchModes,
} from "@kenfutwork/shared";
import { parseLocalWorkspaceIdentity, type UserInfo } from "@zcode/shared";
import type { HelloMessage } from "@zcode/shared/zcode-protocol-v4";
import { ScopedErrorBoundary } from "@zui/ErrorBoundary.js";
import { ZCodeIntlProvider } from "@zui/i18n/IntlProvider.js";
import { Root } from "@zui/Root.js";
import { RootStartupLoading } from "@zui/root/RootStartupLoading.js";
import { ToolCallRendererProvider } from "@zui/ToolCallBlocks/contributedRenderers.js";
import { CuaSnapshotReader } from "@zui/ToolCallBlocks/renderers/CuaScreenshotSection.js";
import { ensureAgentV4ConnectionHandshake } from "@zui/v4/agentV4ConnectionHandshake.js";
import { ComposerContextProvider } from "@zui/v4/composer/ComposerContext.js";
import {
  CodeVoiceProvider,
  type CodeVoiceTransport,
} from "@zui/voice/binding.js";
import {
  type ComponentType,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CanvasDocumentView,
  type InlineCanvasEditorProps,
  InlineCanvasRendererProvider,
} from "./CanvasDocumentView";
import { ContextInspectionProvider } from "./ContextInspectionProvider";
import { ConversationWorkContextHeader } from "./ConversationWorkContextHeader";
import { conversationWorkContext } from "./conversationWorkContext";
import {
  DatabaseDocumentPaneView,
  type DatabaseSurfaceRendererProps,
  DatabaseSurfaceRendererProvider,
} from "./DatabaseSurface";
import {
  type DocumentPaneRendererDefinition,
  DocumentPaneRendererProvider,
} from "./DocumentPane";
import {
  createMacDesktopChrome,
  installDesktopTitlebarDrag,
} from "./desktopChrome";
import {
  createServerDirectoryPicker,
  createTauriDirectoryPicker,
} from "./directoryPicker";
import { generatedMediaRenderer } from "./GeneratedMediaRenderer";
import { dispatchHostNewTask } from "./hostNewTask";
import { CodeHttpChannelClient } from "./httpChannelClient";
import { createMcpAppRenderer } from "./mcpAppRenderer";
import { ProjectDirectoryChoiceProvider } from "./ProjectDirectoryChoice";
import { CodeDirectoryRecoveryProvider } from "./ProjectDirectoryRecovery";
import { createCodePlatform } from "./platform";
import {
  admitProjectMode,
  SharedProjectNavigationProvider,
} from "./SharedProjectNavigation";
import { setSurfaceApiBase } from "./surfaceApi";
import { TaskGroupPortProvider } from "./TaskGroupPort";
import { readSharedBootstrapSlice } from "./workbenchBootstrapShared";
import {
  createHostWorkbenchNavigation,
  type HostWorkbenchNavigationSyncInput,
} from "./workbenchNavigation";
import { applyContainerWorkspaceActivity } from "./workspaceActivity";
import { createCodeWorkspaceContextResolver } from "./workspaceServiceController";
import { bindCodeWorkspaceServices } from "./workspaceServices";
import "./workbenchNavigation.css";

const DOCUMENT_RENDERERS: readonly DocumentPaneRendererDefinition[] = [
  { resourceType: "canvas", component: CanvasDocumentView },
  { resourceType: "database", component: DatabaseDocumentPaneView },
];

type HostUser = UserInfo | null;

export interface CodeWorkbenchHostProps {
  apiBase: string;
  user: HostUser;
  availableModes: WorkbenchModes;
  mode?: WorkbenchMode;
  canvasId?: string;
  active?: boolean;
  newTaskRequest?: {
    id: number;
    prompt: string;
    executionMode: ExecutionMode;
  };
  onOpenManagement?: (target: ManagementTarget) => void;
  onOpenPluginPanel?: (pluginId: string, entryId: string) => void;
  /** 外层注入的同页内联创作画布组件（取消 `/canvas` iframe）。 */
  inlineCanvasEditor?: ComponentType<InlineCanvasEditorProps>;
  /** 外层注入的数据库三态右侧/全主区组件（DEC-27 / DB-4）。 */
  inlineDatabaseSurface?: ComponentType<DatabaseSurfaceRendererProps>;
  /** 对外共享已建立的单一宿主通道实例，供同页管理文档复用，避免多建第二条 SSE 长连接。 */
  onClientChange?: (client: CodeHttpChannelClient | null) => void;
  onMounted?: () => void;
  onReady?: () => void;
}

type BootState =
  | { status: "loading" }
  | { status: "ready"; clientMode: HelloMessage["clientMode"] }
  | { status: "error"; message: string };

interface HostRuntime {
  client: CodeHttpChannelClient;
  voiceTransport: CodeVoiceTransport;
  navigation: ReturnType<typeof createHostWorkbenchNavigation>;
  platform: ReturnType<typeof createCodePlatform>;
  onWorkspaceContextChange: ReturnType<
    typeof createCodeWorkspaceContextResolver
  >;
  readCuaSnapshot: CodeHttpChannelClient["readCuaSnapshot"];
  isMacDesktop: boolean;
}

function createHostRuntime(options: {
  apiBase: string;
  availableModes: WorkbenchModes;
  onOpenManagement?: (target: ManagementTarget) => void;
  onOpenPluginPanel?: (pluginId: string, entryId: string) => void;
}): HostRuntime {
  const client = new CodeHttpChannelClient({ apiBase: options.apiBase });
  setSurfaceApiBase(options.apiBase);
  const readCuaSnapshot = client.readCuaSnapshot.bind(client);
  const voiceTransport: CodeVoiceTransport = {
    transcribe: (wav) => client.transcribeVoice(wav),
    speak: (input) => client.speakVoice(input),
    refine: async (input) => {
      const result = await client.request<{ prompt: string }>(
        "/api/voice/refine",
        input,
      );
      return result.prompt;
    },
    fetchSettings: async () => {
      const primed = await readSharedBootstrapSlice("voiceSettings", {
        consumeOnce: true,
      });
      if (primed) return primed;
      const result = await client.request<{ settings: VoiceSettings }>(
        "/api/voice/settings",
      );
      return result.settings;
    },
  };
  const navigation = createHostWorkbenchNavigation(
    null,
    options.availableModes,
    (nextMode) =>
      nextMode === "flow" || nextMode === "work"
        ? Promise.resolve(true)
        : admitProjectMode(nextMode),
  );
  const selectDirectory =
    createTauriDirectoryPicker() ?? createServerDirectoryPicker();
  const desktopChrome = createMacDesktopChrome();
  const platform = createCodePlatform(client, {
    selectDirectory,
    ...(options.onOpenManagement
      ? { onOpenManagement: options.onOpenManagement }
      : {}),
    ...(options.onOpenPluginPanel
      ? { onOpenPluginPanel: options.onOpenPluginPanel }
      : {}),
    workbenchNavigation: navigation,
    surfaceMode: () => {
      const current = navigation.getSnapshot().mode;
      return current === "design" || current === "flow" ? current : "code";
    },
  });
  client.setWorkPresetResolver(() =>
    navigation.getSnapshot().mode === "design" ? "design" : "code",
  );
  platform.getConversationWorkContext = (workspace) =>
    conversationWorkContext(
      parseLocalWorkspaceIdentity(
        workspace.workspaceIdentity ?? "",
        workspace.workspacePath,
      )?.projectId ?? null,
      navigation.getSnapshot().mode === "design" ? "design" : "code",
    );
  const onWorkspaceContextChange = createCodeWorkspaceContextResolver(client);
  return {
    client,
    voiceTransport,
    navigation,
    platform,
    onWorkspaceContextChange,
    readCuaSnapshot,
    isMacDesktop: Boolean(desktopChrome),
  };
}

function CodeHostTree({
  runtime,
  user,
  clientMode,
  inlineCanvasEditor,
  inlineDatabaseSurface,
}: {
  runtime: HostRuntime;
  user: UserInfo | null;
  clientMode: HelloMessage["clientMode"];
  inlineCanvasEditor?: ComponentType<InlineCanvasEditorProps>;
  inlineDatabaseSurface?: ComponentType<DatabaseSurfaceRendererProps>;
}) {
  const { client, platform, navigation, onWorkspaceContextChange } = runtime;
  const services = useSyncExternalStore(
    client.subscribeServices,
    () => client.services,
  );
  const toolCallRenderers = useMemo(
    () => [createMcpAppRenderer(client), generatedMediaRenderer],
    [client],
  );
  return (
    <CuaSnapshotReader value={runtime.readCuaSnapshot}>
      <ContextInspectionProvider client={client}>
        <ZCodeIntlProvider
          initialLocale="zh-CN"
          settingService={services.settingService}
          broadcastService={services.broadcastService}
        >
          <ScopedErrorBoundary scope="kenfutwork-code-host">
            <ProjectDirectoryChoiceProvider>
              <SharedProjectNavigationProvider
                client={client}
                navigation={navigation}
              >
                <InlineCanvasRendererProvider
                  component={inlineCanvasEditor ?? null}
                >
                  <DatabaseSurfaceRendererProvider
                    component={inlineDatabaseSurface ?? null}
                  >
                    <DocumentPaneRendererProvider
                      renderers={DOCUMENT_RENDERERS}
                    >
                      <ToolCallRendererProvider renderers={toolCallRenderers}>
                        <ComposerContextProvider
                          renderer={ConversationWorkContextHeader}
                        >
                          <TaskGroupPortProvider
                            port={{
                              read: () => client.readTaskGroups(),
                              create: (input) => client.createTaskGroup(input),
                              update: (input) => client.updateTaskGroup(input),
                              remove: (input) => client.ungroupTaskGroup(input),
                              move: (input) => client.moveTaskGroupNode(input),
                            }}
                          >
                            <CodeDirectoryRecoveryProvider client={client}>
                              <Root
                                services={services}
                                platform={platform}
                                isMacDesktop={runtime.isMacDesktop}
                                directoryServices={client.directoryServices()}
                                onWorkspaceContextChange={
                                  onWorkspaceContextChange
                                }
                                initialUserInfo={user}
                                workbenchGroupClientMode={clientMode}
                                onInterfaceModeChange={(nextMode) => {
                                  // 融合后 Design 是壳内主区视图（不再换壳导航）。
                                  if (nextMode === "office")
                                    navigation.open("design");
                                }}
                                preferDirectoryBrowser={false}
                                restoreSession
                                allowRemoteWorkspace={false}
                                supportsEmbeddedBrowser={true}
                                assistantCodeCommentCardsEnabled
                                initialWorkspaceLoadingFallback={
                                  <RootStartupLoading label="打开 Code 工作目录" />
                                }
                              />
                            </CodeDirectoryRecoveryProvider>
                          </TaskGroupPortProvider>
                        </ComposerContextProvider>
                      </ToolCallRendererProvider>
                    </DocumentPaneRendererProvider>
                  </DatabaseSurfaceRendererProvider>
                </InlineCanvasRendererProvider>
              </SharedProjectNavigationProvider>
            </ProjectDirectoryChoiceProvider>
          </ScopedErrorBoundary>
        </ZCodeIntlProvider>
      </ContextInspectionProvider>
    </CuaSnapshotReader>
  );
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

/**
 * 同页直连版 Code 工作台宿主组件（直接挂载进 Next.js React 树，不再通过 iframe 加载）。
 */
export function CodeWorkbenchHost({
  apiBase,
  user,
  availableModes,
  mode,
  canvasId,
  active = true,
  newTaskRequest,
  onOpenManagement,
  onOpenPluginPanel,
  inlineCanvasEditor,
  inlineDatabaseSurface,
  onClientChange,
  onMounted,
  onReady,
}: CodeWorkbenchHostProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [bootState, setBootState] = useState<BootState>({ status: "loading" });
  const [runtime, setRuntime] = useState<HostRuntime | null>(null);
  const onOpenManagementRef = useRef(onOpenManagement);
  const onOpenPluginPanelRef = useRef(onOpenPluginPanel);
  const onClientChangeRef = useRef(onClientChange);
  const onMountedRef = useRef(onMounted);
  const onReadyRef = useRef(onReady);
  onOpenManagementRef.current = onOpenManagement;
  onOpenPluginPanelRef.current = onOpenPluginPanel;
  onClientChangeRef.current = onClientChange;
  onMountedRef.current = onMounted;
  onReadyRef.current = onReady;

  const initialModesRef = useRef(availableModes);
  const latestModesRef = useRef(availableModes);
  const latestModeRef = useRef(mode);
  const latestCanvasIdRef = useRef(canvasId);
  latestModesRef.current = availableModes;
  latestModeRef.current = mode;
  latestCanvasIdRef.current = canvasId;
  const sentModeRef = useRef<WorkbenchMode | undefined>(undefined);
  const sentTaskIdRef = useRef(0);

  useEffect(() => {
    setSurfaceApiBase(apiBase);
    const created = createHostRuntime({
      apiBase,
      availableModes: initialModesRef.current,
      onOpenManagement: (target) => onOpenManagementRef.current?.(target),
      onOpenPluginPanel: (pluginId, entryId) =>
        onOpenPluginPanelRef.current?.(pluginId, entryId),
    });
    setRuntime(created);
    onClientChangeRef.current?.(created.client);
    setBootState({ status: "loading" });
    sentModeRef.current = undefined;

    const releaseTitlebarDrag = installDesktopTitlebarDrag(document);
    let disposed = false;
    let releaseWorkspaceServices: (() => void) | undefined;

    void (async () => {
      // 将工作区列表拉取与 SSE 建连/协议握手并行，消除冷启动阶段的串行往返瀑布。
      const workspacesTask = created.client.refreshWorkspaces().then(
        (list) => ({ ok: true as const, list }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await created.client.connect();
        if (disposed) return;
        const [hello, workspacesResult] = await Promise.all([
          ensureAgentV4ConnectionHandshake(
            created.client.services.zcodeAgentService,
          ),
          workspacesTask,
        ]);
        if (disposed) return;
        if (!workspacesResult.ok) {
          throw workspacesResult.error;
        }
        releaseWorkspaceServices = bindCodeWorkspaceServices(created.client);
        setBootState({ status: "ready", clientMode: hello.clientMode });
      } catch (error) {
        if (disposed || isAbortError(error)) return;
        console.error("Code 工作台启动失败", error);
        setBootState({
          status: "error",
          message:
            error instanceof Error ? error.message : "Code 工作台启动失败",
        });
      }
    })();

    return () => {
      disposed = true;
      onClientChangeRef.current?.(null);
      releaseTitlebarDrag();
      created.navigation.dispose();
      releaseWorkspaceServices?.();
      created.client.setViewerContextResolver(null);
      created.client.dispose();
    };
  }, [apiBase]);

  // 活动态只收束本工作台容器内的人机输入，不锁全局 documentElement。
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    return applyContainerWorkspaceActivity(container, active);
  }, [active]);

  // 同步外部导航能力与深链模式（仅外部 mode 变更或首次就绪时推送 mode）。
  useEffect(() => {
    if (!runtime) return;
    const syncInput: HostWorkbenchNavigationSyncInput = {
      availableModes,
      ...(mode !== undefined && sentModeRef.current !== mode ? { mode } : {}),
      ...(canvasId
        ? { documentTarget: { resourceType: "canvas", documentId: canvasId } }
        : {}),
    };
    runtime.navigation.syncNavigation(syncInput);
    sentModeRef.current = mode;
  }, [runtime, availableModes, mode, canvasId]);

  // 首帧渲染提交后通知父级撤下启动加载屏并补同步初始深链模式。
  useEffect(() => {
    if (!runtime || bootState.status === "loading") return;
    onReadyRef.current?.();
    sentModeRef.current = undefined;
    const currentMode = latestModeRef.current;
    const currentCanvasId = latestCanvasIdRef.current;
    runtime.navigation.syncNavigation({
      availableModes: latestModesRef.current,
      ...(currentMode !== undefined ? { mode: currentMode } : {}),
      ...(currentCanvasId
        ? {
            documentTarget: {
              resourceType: "canvas",
              documentId: currentCanvasId,
            },
          }
        : {}),
    });
    sentModeRef.current = currentMode;

    // 连续两帧后再撤下加载屏：确保真实界面已完成样式与布局提交，
    // 不会在加载屏消失的瞬间露出尚未排好的半成品界面。
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        onMountedRef.current?.();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [runtime, bootState.status]);

  // 管理文档发起的创建任务：壳就绪后按 id 触发一次。
  useEffect(() => {
    if (
      bootState.status !== "ready" ||
      !newTaskRequest ||
      sentTaskIdRef.current === newTaskRequest.id
    )
      return;
    sentTaskIdRef.current = newTaskRequest.id;
    dispatchHostNewTask({
      prompt: newTaskRequest.prompt,
      executionMode: newTaskRequest.executionMode,
    });
  }, [bootState.status, newTaskRequest]);

  return (
    <section
      ref={containerRef}
      data-testid="code-workbench-host"
      aria-label="Code 工作台"
      tabIndex={active ? 0 : -1}
      className="kenfutwork-code-shell relative h-dvh w-full overflow-hidden"
    >
      {bootState.status === "ready" && runtime ? (
        <CodeVoiceProvider transport={runtime.voiceTransport}>
          <CodeHostTree
            runtime={runtime}
            user={user}
            clientMode={bootState.clientMode}
            {...(inlineCanvasEditor ? { inlineCanvasEditor } : {})}
            {...(inlineDatabaseSurface ? { inlineDatabaseSurface } : {})}
          />
        </CodeVoiceProvider>
      ) : bootState.status === "error" ? (
        <RootStartupLoading label={bootState.message} busy={false} />
      ) : null}
    </section>
  );
}
