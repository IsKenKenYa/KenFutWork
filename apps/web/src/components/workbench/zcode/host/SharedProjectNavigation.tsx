import type { CodeUiWorkspace } from "@kenfutwork/shared";
import {
  type HostWorkbenchNavigation,
  parseLocalWorkspaceIdentity,
} from "@zcode/shared";
import { Button } from "@zui/components/ui/button.js";
import { useOptionalPlatform } from "@zui/hooks/usePlatform.js";
import { useTabStoreApi } from "@zui/store/TabStoreProvider.js";
import {
  isWorkspaceTab,
  type TabStore,
  type WorkspaceTabState,
} from "@zui/store/tabStore.js";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  clearPendingDocumentIntent,
  markPendingDocumentIntent,
  requestCanvasDocumentOpen,
} from "./conversationWorkContext";
import type { CodeHttpChannelClient } from "./httpChannelClient";
import { surfaceJson, surfaceRequest } from "./surfaceApi";

type Preset = "code" | "design";
type ProjectHost = Pick<
  CodeHttpChannelClient,
  | "workspaces"
  | "projectForPath"
  | "openWorkspace"
  | "refreshWorkspaces"
  | "currentWorkPreset"
>;
interface NavigationContext {
  projects: CodeUiWorkspace[];
  openProject: (project: CodeUiWorkspace, preset: Preset) => Promise<boolean>;
  createProject: (name?: string) => Promise<void>;
  refreshWorkspaces: () => Promise<CodeUiWorkspace[]>;
  registerTabs: (tabs: TabStore | null) => void;
  error: string | null;
  retryDocument: (() => void) | null;
}
const Context = createContext<NavigationContext | null>(null);
let modeAdmission: ((preset: Preset) => Promise<boolean>) | null = null;
const pendingAdmissions = new Set<{
  preset: Preset;
  resolve: (allowed: boolean) => void;
}>();
/**
 * 请求模式准入。Provider 尚未接管时先排进队列，由它挂载后统一回执。
 *
 * 队列不会无限挂起：`SharedProjectNavigationProvider` 的 `useProjectModeAdmission`
 * 只在 `tabs` 就绪后注册，而 tabs 由侧栏的 `useSharedProjectTabs` 提供——
 * 这保证了 Provider 与它需要的上下文总是同时出现。
 */
export function admitProjectMode(preset: Preset): Promise<boolean> {
  if (modeAdmission) return modeAdmission(preset);
  return new Promise((resolve) => pendingAdmissions.add({ preset, resolve }));
}
export function projectSupportsMode(project: CodeUiWorkspace, preset: Preset) {
  return (project.enabledModes ?? [project.kind ?? "code"]).includes(preset);
}
export function filterProjectTabs(
  tabs: WorkspaceTabState[],
  projects: CodeUiWorkspace[],
  preset: Preset,
) {
  const byId = new Map(projects.map((project) => [project.projectId, project]));
  return tabs.flatMap((tab) => {
    const id = parseLocalWorkspaceIdentity(
      tab.workspaceIdentity ?? "",
      tab.workspacePath,
    )?.projectId;
    const project = id ? byId.get(id) : undefined;
    if (!project) return [tab];
    return projectSupportsMode(project, preset)
      ? [{ ...tab, label: project.name }]
      : [];
  });
}
function activeProject(client: ProjectHost, tabs: TabStore | null) {
  const state = tabs?.getState();
  const tab = state?.tabs.find((item) => item.id === state.activeTabId);
  return tab && isWorkspaceTab(tab)
    ? client.projectForPath(tab.workspacePath, tab.workspaceIdentity)
    : null;
}

/** 显式模式意图等待真实项目；被动恢复只回落到项目已启用的方式。 */
function useProjectModeAdmission(
  client: ProjectHost,
  tabs: TabStore | null,
  navigation: HostWorkbenchNavigation | undefined,
  askShare: (project: CodeUiWorkspace, preset: Preset) => Promise<boolean>,
  transition: { current: boolean },
) {
  useEffect(() => {
    if (!tabs) return;
    let unboundPreset: Preset | null = null;
    let checkedDocument: ReturnType<
      HostWorkbenchNavigation["getSnapshot"]
    >["documentTarget"];
    const admit = async (preset: Preset) => {
      const project = activeProject(client, tabs);
      unboundPreset = project ? null : preset;
      return !project || askShare(project, preset);
    };
    modeAdmission = admit;
    // Provider 接管前排队等着的请求在这里统一回执（此前会一直挂着）。
    for (const pending of pendingAdmissions) {
      pendingAdmissions.delete(pending);
      void admit(pending.preset).then(pending.resolve, () =>
        pending.resolve(false),
      );
    }
    let current = true;
    let checked = "";
    const checkRestore = () => {
      if (transition.current) return;
      const snapshot = navigation?.getSnapshot();
      if (snapshot?.documentTarget !== checkedDocument) {
        checkedDocument = snapshot?.documentTarget;
        if (checkedDocument) unboundPreset = null;
      }
      const project = activeProject(client, tabs);
      const mode = snapshot?.mode;
      // flow/work 是插件贡献的独立内容面（不绑工作区标签），项目恢复不参与。
      if (!project || !mode || mode === "flow" || mode === "work") return;
      const explicitPreset = unboundPreset;
      unboundPreset = null;
      const target = explicitPreset ?? mode;
      const key = JSON.stringify([
        project.projectId,
        target,
        project.enabledModes,
      ]);
      if (!explicitPreset && key === checked) return;
      checked = key;
      if (projectSupportsMode(project, target)) {
        if (explicitPreset) navigation?.setActiveMode(explicitPreset);
        return;
      }
      const fallback = project.kind === "design" ? "design" : "code";
      navigation?.setActiveMode(fallback);
      if (!explicitPreset) return;
      void askShare(project, explicitPreset).then((allowed) => {
        if (
          current &&
          allowed &&
          activeProject(client, tabs)?.projectId === project.projectId &&
          navigation?.getSnapshot().mode === fallback
        )
          navigation.open(explicitPreset);
      });
    };
    const releaseTabs = tabs.subscribe(checkRestore);
    const releaseProjects = client.workspaces.subscribe(checkRestore);
    const releaseNavigation = navigation?.subscribe(checkRestore);
    checkRestore();
    return () => {
      current = false;
      releaseTabs();
      releaseProjects();
      releaseNavigation?.();
      if (modeAdmission === admit) modeAdmission = null;
    };
  }, [askShare, client, navigation, tabs, transition]);
}

type OpenProject = (
  project: CodeUiWorkspace,
  preset: Preset,
  isCurrent?: () => boolean,
) => Promise<boolean>;
function useDocumentIntentNavigation(
  client: ProjectHost,
  tabs: TabStore | null,
  navigation: HostWorkbenchNavigation | undefined,
  openProject: OpenProject,
  setError: (error: string | null) => void,
) {
  const generation = useRef(0);
  const attempted =
    useRef<
      ReturnType<HostWorkbenchNavigation["getSnapshot"]>["documentTarget"]
    >(undefined);
  const [canRetry, setCanRetry] = useState(false);
  const open = useCallback(async () => {
    const target = navigation?.getSnapshot().documentTarget;
    if (!target || !tabs || attempted.current === target) return;
    attempted.current = target;
    const request = ++generation.current;
    const isCurrent = () =>
      request === generation.current &&
      navigation?.getSnapshot().documentTarget === target;
    setCanRetry(false);
    setError(null);
    markPendingDocumentIntent(target.documentId);
    try {
      const { canvas } = await surfaceJson<{
        canvas: { id: string; projectId: string; name: string };
      }>(`/api/canvases/${encodeURIComponent(target.documentId)}`);
      if (!isCurrent()) return;
      const project = (await client.refreshWorkspaces()).find(
        (item) => item.projectId === canvas.projectId,
      );
      if (!isCurrent()) return;
      if (!project) throw new Error("画布所属项目不可用，请重新选择项目。");
      if (!(await openProject(project, "design", isCurrent))) {
        if (isCurrent()) setCanRetry(true);
        return;
      }
      if (!isCurrent()) return;
      requestCanvasDocumentOpen({
        projectId: canvas.projectId,
        documentId: canvas.id,
        title: canvas.name,
      });
      navigation?.open("design");
    } catch (failure) {
      if (!isCurrent()) return;
      setError(
        failure instanceof Error ? failure.message : "画布不可用，请重新打开。",
      );
      setCanRetry(true);
    } finally {
      clearPendingDocumentIntent(target.documentId);
    }
  }, [client, navigation, openProject, setError, tabs]);
  useEffect(() => {
    const release = navigation?.subscribe(() => {
      void open();
    });
    void open();
    return () => {
      release?.();
      generation.current++;
      attempted.current = undefined;
    };
  }, [navigation, open]);
  return canRetry
    ? () => {
        attempted.current = undefined;
        void open();
      }
    : null;
}

export function SharedProjectNavigationProvider({
  client,
  children,
  navigation,
}: {
  client: ProjectHost;
  children: ReactNode;
  navigation?: HostWorkbenchNavigation;
}) {
  const [projects, setProjects] = useState(() =>
    client.workspaces.projectCatalog(),
  );
  const tabsRef = useRef<TabStore | null>(null);
  const projectTransition = useRef(false);
  const [tabs, setTabs] = useState<TabStore | null>(null);
  const registerTabs = useCallback((store: TabStore | null) => {
    tabsRef.current = store;
    setTabs(() => store);
  }, []);
  const sharingRef = useRef(new Map<string, Promise<boolean>>());
  const [error, setError] = useState<string | null>(null);
  /** 切工作方式为该项目启用新档位：不弹确认框，失败才回落成侧栏错误提示。 */
  const askShare = useCallback(
    (project: CodeUiWorkspace, preset: Preset) => {
      const latest =
        client.workspaces
          .projectCatalog()
          .find((item) => item.projectId === project.projectId) ?? project;
      if (projectSupportsMode(latest, preset)) return Promise.resolve(true);
      const key = `${latest.projectId}:${preset}`;
      const inflight = sharingRef.current.get(key);
      if (inflight) return inflight;
      const enabledModes = [
        ...(latest.enabledModes ?? [latest.kind ?? "code"]),
        preset,
      ];
      const request: Promise<boolean> = surfaceRequest(
        `/api/projects/${encodeURIComponent(latest.projectId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled_modes: enabledModes }),
        },
      )
        .then(() => {
          // 服务端确认后只更新该项目，切换无需等待整个项目列表重新读取。
          setError(null);
          return client.workspaces.applyProjectModes(
            latest.projectId,
            enabledModes,
          );
        })
        .catch((failure: unknown) => {
          setError(
            failure instanceof Error
              ? failure.message
              : "无法为该项目启用这个工作方式，请重试。",
          );
          return false;
        })
        .finally(() => {
          sharingRef.current.delete(key);
        });
      sharingRef.current.set(key, request);
      return request;
    },
    [client],
  );
  useEffect(() => {
    const release = client.workspaces.subscribe(() =>
      setProjects(client.workspaces.projectCatalog()),
    );
    return () => {
      release();
    };
  }, [client]);
  useProjectModeAdmission(
    client,
    tabs,
    navigation,
    askShare,
    projectTransition,
  );
  // Provider 卸载后没有接管者了：排队的请求按「放行」收尾，
  // 否则它们会永久 pending（调用方表现为「点了没反应」）。
  useEffect(
    () => () => {
      for (const pending of pendingAdmissions) pending.resolve(true);
      pendingAdmissions.clear();
    },
    [],
  );
  const openProject = useCallback<OpenProject>(
    async (project, preset, isCurrent = () => true) => {
      if (!isCurrent() || !(await askShare(project, preset)) || !isCurrent())
        return false;
      const workspace = await client.openWorkspace(
        project.path,
        project.projectId,
        preset,
        isCurrent,
      );
      if (!isCurrent()) return false;
      const identity = client.workspaces.identityFor(
        workspace.projectId,
        workspace.path,
      );
      if (!tabsRef.current)
        throw new Error("项目导航不可用，请重新打开工作台。");
      projectTransition.current = true;
      try {
        tabsRef.current.getState().addTab(workspace.path, {
          ...(identity ? { workspaceIdentity: identity } : {}),
        });
        navigation?.setActiveMode(preset);
      } finally {
        projectTransition.current = false;
      }
      return true;
    },
    [askShare, client, navigation],
  );
  const retryDocument = useDocumentIntentNavigation(
    client,
    tabs,
    navigation,
    openProject,
    setError,
  );
  const createProject = async (name?: string) => {
    const preset = client.currentWorkPreset();
    const result = await surfaceJson<{ project: { id: string } }>(
      "/api/projects",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name?.trim() || "未命名项目",
          kind: preset,
        }),
      },
    );
    const project = (await client.refreshWorkspaces()).find(
      (item) => item.projectId === result.project.id,
    );
    if (!project) throw new Error("项目未加载，请重新打开工作台。");
    await openProject(project, preset);
  };
  useEffect(() => {
    const created = () => {
      void createProject().catch((failure) =>
        setError(
          failure instanceof Error ? failure.message : "创建项目失败，请重试。",
        ),
      );
    };
    const focused = () => {
      document
        .querySelector<HTMLElement>(
          '[data-testid="chat-input"] [contenteditable="true"]',
        )
        ?.focus();
    };
    const deleted = (event: Event) => {
      const projectId = (event as CustomEvent<{ projectId: string }>).detail
        ?.projectId;
      const store = tabsRef.current;
      if (!projectId || !store) return;
      for (const tab of store.getState().tabs) {
        if (
          isWorkspaceTab(tab) &&
          parseLocalWorkspaceIdentity(
            tab.workspaceIdentity ?? "",
            tab.workspacePath,
          )?.projectId === projectId
        )
          store.getState().closeTab(tab.id);
      }
      void client
        .refreshWorkspaces()
        .catch((failure) =>
          setError(
            failure instanceof Error
              ? failure.message
              : "项目列表加载失败，请重试。",
          ),
        );
    };
    window.addEventListener("kenfutwork:new-project", created);
    window.addEventListener("kenfutwork:focus-session", focused);
    window.addEventListener("kenfutwork:project-deleted", deleted);
    return () => {
      window.removeEventListener("kenfutwork:new-project", created);
      window.removeEventListener("kenfutwork:focus-session", focused);
      window.removeEventListener("kenfutwork:project-deleted", deleted);
    };
  }, [client]);
  return (
    <Context.Provider
      value={{
        projects,
        openProject,
        createProject,
        refreshWorkspaces: () => client.refreshWorkspaces(),
        registerTabs,
        error,
        retryDocument,
      }}
    >
      {children}
    </Context.Provider>
  );
}

/** 壳侧栏的项目切换/打开入口（全部项目菜单等宿主组件复用同一份打开逻辑）。 */
export function useSharedProjectNavigation() {
  return useContext(Context);
}

export function useSharedProjectTabs(tabs: WorkspaceTabState[]) {
  const context = useContext(Context);
  const store = useTabStoreApi();
  const registerTabs = context?.registerTabs;
  useEffect(() => {
    registerTabs?.(store);
    return () => registerTabs?.(null);
  }, [registerTabs, store]);
  const navigation = useOptionalPlatform()?.workbenchNavigation;
  const mode = useSyncExternalStore(
    navigation?.subscribe ?? (() => () => {}),
    () => navigation?.getSnapshot().mode ?? "code",
  );
  return useMemo(
    () =>
      context
        ? filterProjectTabs(
            tabs,
            context.projects,
            mode === "design" ? "design" : "code",
          )
        : tabs,
    [context, mode, tabs],
  );
}
/** 侧栏顶部的项目故障面：打开/新建项目与工作方式筛选都不在这里（项目列表与 composer 的项目选择器承载）。 */
export function SharedProjectNavigation() {
  const context = useContext(Context);
  const navigation = useOptionalPlatform()?.workbenchNavigation;
  const mode = useSyncExternalStore(
    navigation?.subscribe ?? (() => () => {}),
    () => navigation?.getSnapshot().mode ?? "code",
  );
  if (!context || mode === "flow" || mode === "work") return null;
  if (!context.error && !context.retryDocument) return null;
  return (
    <div className="flex flex-col gap-1 px-3 py-1 text-xs">
      {context.error ? <p role="alert">{context.error}</p> : null}
      {context.retryDocument ? (
        <Button bare type="button" onClick={context.retryDocument}>
          重试画布
        </Button>
      ) : null}
    </div>
  );
}
