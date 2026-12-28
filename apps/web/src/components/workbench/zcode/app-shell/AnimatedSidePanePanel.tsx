/* eslint-disable max-lines -- Side pane 当前集中承载 tabs、browser/git/code-viewer 内容；完整拆分需按 pane 功能边界继续推进。 */

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  horizontalListSortingStrategy,
  SortableContext,
} from "@dnd-kit/sortable";
import { GlassGroup, useLiquidGlassRuntime } from "@kenfutwork/ui";
import type { IServiceAccessor } from "@zcode/services";
import type {
  BrowserViewScreenshotSurfacePreparePayload,
  GitChangeSourceId,
} from "@zcode/shared";
import {
  type OpenTabLauncherItemId,
  resolveAnimatedSidePanePanelLayout,
  resolveOpenTabLauncherItemIds,
  shouldOfferSelectionSideConversation,
  shouldRenderPreviewPaneHeavyContent,
} from "@zui/app-shell/animatedSidePanePanelModel.js";
import { BackgroundBashOutputSidePane } from "@zui/app-shell/BackgroundBashOutputSidePane.js";
import { PlanDetailSidePane } from "@zui/app-shell/PlanDetailSidePane.js";
import { SelectionSideChatPane } from "@zui/app-shell/SelectionSideChatPane.js";
import { SidePaneTabOverview } from "@zui/app-shell/SidePaneTabOverview.js";
import {
  getSidePaneTabTitle,
  SidePaneTabDragOverlay,
  SortableSidePaneTabTrigger,
} from "@zui/app-shell/SidePaneTabTrigger.js";
import { SubagentDirectorySidePane } from "@zui/app-shell/SubagentDirectorySidePane.js";
import { SubagentSessionSidePane } from "@zui/app-shell/SubagentSessionSidePane.js";
import {
  resolveSidePaneTabsOverflow,
  SIDE_PANE_DEFAULT_EXPANDED_RATIO,
} from "@zui/app-shell/sidePaneLayout.js";
import { WorkflowActorSessionSidePane } from "@zui/app-shell/WorkflowActorSessionSidePane.js";
import { WorkflowArtifactSidePane } from "@zui/app-shell/WorkflowArtifactSidePane.js";
import { WorkflowRunDirectorySidePane } from "@zui/app-shell/WorkflowRunDirectorySidePane.js";
import { WorkflowRunSidePane } from "@zui/app-shell/WorkflowRunSidePane.js";
import { WorkflowWorkspaceSidePane } from "@zui/app-shell/WorkflowWorkspaceSidePane.js";
import { findScreenshotSurfaceTabForRender } from "@zui/browser-use/useBrowserScreenshotSurfaceRequest.js";
import type { MessageFileLinkTarget } from "@zui/components/ai-elements/message.js";
import { cn } from "@zui/components/lib/utils.js";
import { Button } from "@zui/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@zui/components/ui/dropdown-menu.js";
import {
  ResizableHandle,
  ResizablePanel,
} from "@zui/components/ui/resizable.js";
import { Tabs, TabsContent, TabsList } from "@zui/components/ui/tabs.js";
import { DesktopWindowControls } from "@zui/DesktopWindowControls.js";
import { ScopedErrorBoundary } from "@zui/ErrorBoundary.js";
import type {
  BrowserNavigationRequest,
  RecentClosedSidePaneTab,
} from "@zui/hooks/useAppPanels.js";
import { useDeveloperToolsVisibility } from "@zui/hooks/useDeveloperToolsVisibility.js";
import { useIsOfficeMode } from "@zui/hooks/useInterfaceMode.js";
import { usePlatform } from "@zui/hooks/usePlatform.js";
import { ServiceProvider } from "@zui/hooks/useServices.js";
import { DocumentSidePaneContent } from "@zui/host/DocumentPane.js";
import { useOpenDesignEntry } from "@zui/host/openDesignHost.js";
import { useOpenDesignProjectWatch } from "@zui/host/useOpenDesignProjectWatch.js";
import { useZCodeIntl } from "@zui/i18n/IntlProvider.js";
import {
  type CodeViewerSource,
  inferMediaPreview,
} from "@zui/lib/codeViewer.js";
import { formatTaskRelativeTime } from "@zui/lib/taskListItemPresentation.js";
import {
  type BrowserSidePaneMetadata,
  type BrowserSidePaneTab,
  type BrowserUseSidePaneTab,
  getVisibleSidePaneTabs,
  type OpenBackgroundBashSideTabRequest,
  type OpenDesignSidePaneMetadata,
  type OpenScopedSubagentSideTabRequest,
  type OpenScopedWorkflowActorSessionSideTabRequest,
  type OpenScopedWorkflowArtifactSideTabRequest,
  type OpenScopedWorkflowRunSideTabRequest,
  type OpenScopedWorkflowWorkspaceSideTabRequest,
  shouldMountBrowserTabGuest,
  shouldMountSidePaneContent,
  type WorkspaceSidePaneState,
} from "@zui/lib/workspaceSidePane.js";
import { logger } from "@zui/logger.js";
import { WorkspaceSidePaneToggleButton } from "@zui/WorkspaceSidePaneToggleButton.js";
import {
  BugIcon,
  FileDiffIcon,
  GlobeIcon,
  type LucideIcon,
  MessageSquareTextIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PenToolIcon,
  PlusIcon,
  SquareTerminalIcon,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

// 侧栏重型内容面板按页签类型延迟加载，避免工作台冷启动时提前解析终端、画布、代码预览、白板与浏览器代码。
const LazyBrowserUseSidePaneContent = lazy(() =>
  import("@zui/browser-use/BrowserUseSidePaneContent.js").then((module) => ({
    default: module.BrowserUseSidePaneContent,
  })),
);
const LazyDeveloperToolsPane = lazy(() =>
  import("@zui/DeveloperToolsPane.js").then((module) => ({
    default: module.DeveloperToolsPane,
  })),
);
const LazyGitPane = lazy(() =>
  import("@zui/GitPane.js").then((module) => ({
    default: module.GitPane,
  })),
);
const LazyBrowserPane = lazy(() =>
  import("@zui/host/BrowserPane.js").then((module) => ({
    default: module.BrowserPane,
  })),
);
const LazyOpenDesignPane = lazy(() =>
  import("@zui/host/OpenDesignPane.js").then((module) => ({
    default: module.OpenDesignPane,
  })),
);
const LazyModelTrajectoryPane = lazy(() =>
  import("@zui/ModelTrajectoryPane.js").then((module) => ({
    default: module.ModelTrajectoryPane,
  })),
);
const LazyPreviewPane = lazy(() =>
  import("@zui/PreviewPane.js").then((module) => ({
    default: module.PreviewPane,
  })),
);
const LazySidePaneTerminalPane = lazy(() =>
  import("@zui/SidePaneTerminalPane.js").then((module) => ({
    default: module.SidePaneTerminalPane,
  })),
);
const LazyTreemappingPane = lazy(() =>
  import("@zui/TreemappingPane.js").then((module) => ({
    default: module.TreemappingPane,
  })),
);
const LazyWhiteboardPane = lazy(() =>
  import("@zui/WhiteboardPane.js").then((module) => ({
    default: module.WhiteboardPane,
  })),
);

const SIDE_PANE_CONTENT_WIDTH_LOCK_DURATION_MS = 200;
const PREVIEW_PANE_RESIZE_SETTLE_DELAY_MS = 220;
type TabsScrollMaskEdges = {
  left: boolean;
  right: boolean;
};
type OpenTabLauncherItem = {
  id: OpenTabLauncherItemId;
  label: string;
  icon: LucideIcon;
  onOpen: () => void;
};
const EMPTY_SIDE_PANE_TABS: WorkspaceSidePaneState["tabs"] = [];
const EMPTY_TABS_SCROLL_MASK_EDGES: TabsScrollMaskEdges = {
  left: false,
  right: false,
};

function SuspendedBrowserSidePaneContent({
  tab,
}: {
  tab: BrowserSidePaneTab | BrowserUseSidePaneTab;
}) {
  const platform = usePlatform();
  const tabId = tab.type === "browser-use" ? tab.tabId : tab.id;
  const generation = tab.residencyGeneration ?? 0;

  useEffect(() => {
    if (tab.residency !== "suspended") return;
    // React effect 在旧 UnifiedBrowserView 提交 unmount 后运行；此时回 ack，main 才能安全
    // 关闭对应 guest WebContents，避免 suspend 被 render-process-gone 当成 crash 立即重建。
    // info 级打点：挂起换壳会先卸载 <webview>，若卸载瞬间
    // CDP 仍 attached 即打开主进程 UAF 窗口；这条日志把换壳时刻与 UnifiedBrowserView 的
    // 卸载打点对齐，用于归因 guest destroyed 的销毁者。
    logger.info("[browser-use] tab 换挂起壳，suspend ready ack", {
      generation,
      tabId,
    });
    void platform
      .browserViewSuspendReady?.({ tabId, generation })
      .catch((error) => {
        logger.debug("[browser-use] suspend ready ack 失败", {
          error: error instanceof Error ? error.message : String(error),
          generation,
          tabId,
        });
      });
  }, [generation, platform, tab.residency, tabId]);

  return (
    <TabsContent
      value={tab.id}
      forceMount
      data-browser-tab-residency="suspended"
      className="relative z-10 h-full min-h-0 bg-background data-[state=inactive]:hidden"
    />
  );
}

function readViewportInlineIntersectionSize(element: HTMLElement | null) {
  if (!element || typeof window === "undefined") {
    return null;
  }

  const viewportWidth =
    window.innerWidth || document.documentElement.clientWidth || 0;
  if (viewportWidth <= 0) {
    return null;
  }

  const rect = element.getBoundingClientRect();
  const visibleLeft = Math.max(0, rect.left);
  const visibleRight = Math.min(viewportWidth, rect.right);
  return Math.max(0, Math.round(visibleRight - visibleLeft));
}

function useViewportInlineIntersectionSize<TElement extends HTMLElement>(
  elementRef: RefObject<TElement | null>,
  enabled: boolean,
) {
  const [visibleInlineSizePx, setVisibleInlineSizePx] = useState<number | null>(
    null,
  );

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setVisibleInlineSizePx(null);
      return;
    }

    const element = elementRef.current;
    if (!element) {
      setVisibleInlineSizePx(null);
      return;
    }

    let frameId: number | null = null;
    const update = () => {
      frameId = null;
      const next = readViewportInlineIntersectionSize(element);
      setVisibleInlineSizePx((current) => (current === next ? current : next));
    };
    const scheduleUpdate = () => {
      if (frameId !== null) {
        return;
      }

      if (typeof window.requestAnimationFrame !== "function") {
        update();
        return;
      }

      frameId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    window.addEventListener("scroll", scheduleUpdate, {
      capture: true,
      passive: true,
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(scheduleUpdate);
    resizeObserver?.observe(element);

    return () => {
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("scroll", scheduleUpdate, { capture: true });
      resizeObserver?.disconnect();
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [elementRef, enabled]);

  return visibleInlineSizePx;
}

function useWindowResizeSettling(enabled: boolean) {
  const [isResizeSettling, setIsResizeSettling] = useState(false);
  const resizeSettleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setIsResizeSettling(false);
      return;
    }

    const finishSettling = () => {
      resizeSettleTimerRef.current = null;
      setIsResizeSettling(false);
    };

    const markSettling = () => {
      // 窗口 resize 期间，大文件 PreviewPane 的千行 Shadow DOM 会在每帧参与
      // React commit + Layout。这里只把 resize 视为短暂的不稳定阶段，等尺寸停止抖动后再恢复重内容。
      setIsResizeSettling((current) => (current ? current : true));
      if (resizeSettleTimerRef.current !== null) {
        window.clearTimeout(resizeSettleTimerRef.current);
      }
      resizeSettleTimerRef.current = window.setTimeout(
        finishSettling,
        PREVIEW_PANE_RESIZE_SETTLE_DELAY_MS,
      );
    };

    window.addEventListener("resize", markSettling, { passive: true });
    window.visualViewport?.addEventListener("resize", markSettling, {
      passive: true,
    });

    return () => {
      window.removeEventListener("resize", markSettling);
      window.visualViewport?.removeEventListener("resize", markSettling);
      if (resizeSettleTimerRef.current !== null) {
        window.clearTimeout(resizeSettleTimerRef.current);
        resizeSettleTimerRef.current = null;
      }
    };
  }, [enabled]);

  return isResizeSettling;
}

export function AnimatedSidePanePanel({
  services,
  isDesktop,
  isMacDesktop,
  isWindowsDesktop,
  isVisible,
  sidePaneState,
  recentClosedSidePaneTabs,
  isBrowserOpen,
  supportsEmbeddedBrowser = true,
  workspaceAbsPath,
  workspaceIdentity,
  projectId,
  workspaceRemoteSessionId,
  activeTaskId,
  sidePaneOwnerId,
  gitState,
  activeGitSourceId,
  panelRef,
  panelElementRef,
  browserNavigationRequest,
  browserRestoreUrls,
  screenshotSurfaceRequest: screenshotSurfaceRequestProp = null,
  screenshotSurfaceTabId = null,
  fileChangeFindActiveIndex,
  fileChangeFindNavigationRequestId,
  fileChangeFindQuery,
  onFileChangeFindMatchCountChange,
  onCloseCodeViewer,
  onCloseGit,
  onActivateTab,
  onReorderTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  onReopenClosedTab,
  onOpenBrowserTab,
  onOpenWhiteboard: _onOpenWhiteboard,
  onOpenDeveloperTools,
  onOpenTerminalTab,
  onOpenOpenDesignTab,
  onOpenDesignMetaChange,
  onOpenReviewTab,
  onOpenSelectionSideConversation,
  onRevealGitFileInTree,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
  onOpenSubagentSession,
  onOpenWorkflowActorSession,
  onOpenWorkflowWorkspace,
  onOpenWorkflowArtifact,
  onOpenWorkflowRun,
  onOpenBackgroundBash,
  onRefreshGit,
  onBrowserNavigationRequestHandled,
  onBrowserUrlChange,
  onBrowserPageMetadataChange,
  onSelectGitSource,
  frameClassName = "rounded-xl border border-border",
  captionControlsStyle,
  showWindowControls,
  onCloseSidePane,
  toggleSidePaneShortcutLabel,
  isConversationPaneCollapsed = false,
  onToggleConversationPane,
}: {
  services: IServiceAccessor;
  frameClassName?: string;
  captionControlsStyle?: CSSProperties;
  showWindowControls?: boolean;
  onCloseSidePane?: () => void;
  toggleSidePaneShortcutLabel?: string;
  isConversationPaneCollapsed?: boolean;
  onToggleConversationPane?: () => void;
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isVisible: boolean;
  sidePaneState: WorkspaceSidePaneState | null;
  recentClosedSidePaneTabs: RecentClosedSidePaneTab[];
  isBrowserOpen: boolean;
  supportsEmbeddedBrowser?: boolean;
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  projectId?: string | null;
  workspaceRemoteSessionId?: string;
  activeTaskId: string | null;
  sidePaneOwnerId: string | null;
  gitState: ReturnType<
    typeof import("@zui/hooks/useGitRepository.js").useGitRepository
  >;
  activeGitSourceId: GitChangeSourceId;
  panelRef: RefObject<PanelImperativeHandle | null>;
  panelElementRef: RefObject<HTMLDivElement | null>;
  browserNavigationRequest: BrowserNavigationRequest | null;
  browserRestoreUrls: Record<string, string>;
  screenshotSurfaceRequest?: BrowserViewScreenshotSurfacePreparePayload | null;
  screenshotSurfaceTabId?: string | null;
  fileChangeFindActiveIndex: number;
  fileChangeFindNavigationRequestId: number;
  fileChangeFindQuery: string;
  onFileChangeFindMatchCountChange: (count: number) => void;
  onCloseCodeViewer: () => void;
  onCloseGit: () => void;
  onActivateTab: (tabId: string) => void;
  onReorderTab: (activeTabId: string, overTabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseOtherTabs: (tabId: string) => void;
  onCloseAllTabs: () => void;
  onReopenClosedTab: (tabId: string) => void;
  onOpenBrowserTab: () => void;
  onOpenWhiteboard: () => void;
  onOpenDeveloperTools: () => void;
  onOpenTerminalTab: () => void;
  onOpenOpenDesignTab: (options?: {
    projectId?: string | null;
    title?: string | null;
  }) => void;
  onOpenDesignMetaChange: (
    tabId: string,
    metadata: OpenDesignSidePaneMetadata,
  ) => void;
  onOpenReviewTab: () => void;
  onOpenSelectionSideConversation: () => void;
  onRevealGitFileInTree?: (path: string) => void;
  onOpenBrowserUrl: (url: string) => void;
  onOpenCodeViewer: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBackgroundBash?: (request: OpenBackgroundBashSideTabRequest) => void;
  onOpenSubagentSession: (request: OpenScopedSubagentSideTabRequest) => void;
  /** run 详情页里点 ask 节点 → 打开那个 actor 实例的 transcript tab。 */
  onOpenWorkflowActorSession?: (
    request: OpenScopedWorkflowActorSessionSideTabRequest,
  ) => void;
  /** run 详情页里点脚本行 → 打开该 run 的脚本 transcript tab，落到那一站。 */
  onOpenWorkflowWorkspace?: (
    request: OpenScopedWorkflowWorkspaceSideTabRequest,
  ) => void;
  /** run 详情页里点一张产物卡 → 打开那个产物的全尺寸查看 tab。 */
  onOpenWorkflowArtifact?: (
    request: OpenScopedWorkflowArtifactSideTabRequest,
  ) => void;
  /** run 目录页里点一行 → 打开那个 run 的详情页 tab（目录 → 详情是这一页存在的理由）。 */
  onOpenWorkflowRun?: (request: OpenScopedWorkflowRunSideTabRequest) => void;
  onRefreshGit: () => void;
  onBrowserNavigationRequestHandled: (requestId: string) => void;
  onBrowserUrlChange: (tabId: string, url: string) => void;
  onBrowserPageMetadataChange: (
    tabId: string,
    metadata: BrowserSidePaneMetadata,
  ) => void;
  onSelectGitSource: (value: GitChangeSourceId) => void;
}) {
  const { intl } = useZCodeIntl();
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const isOfficeMode = useIsOfficeMode();
  const developerToolsEnabled = useDeveloperToolsVisibility();
  const isDragCollapsible = !isVisible;
  const isResizeDisabled = !isVisible;
  const workspaceKey = workspaceIdentity?.trim() || workspaceAbsPath;
  const tabs = sidePaneState?.tabs ?? EMPTY_SIDE_PANE_TABS;
  const screenshotSurfaceRequest = screenshotSurfaceRequestProp;
  const isScreenshotSurfaceActive = Boolean(screenshotSurfaceRequest);
  const screenshotSurfaceTab = screenshotSurfaceTabId
    ? tabs.find((tab) => tab.id === screenshotSurfaceTabId)
    : screenshotSurfaceRequest
      ? findScreenshotSurfaceTabForRender(tabs, screenshotSurfaceRequest)
      : undefined;
  const visibleTabs = useMemo(
    () =>
      getVisibleSidePaneTabs(tabs, {
        workspaceKey,
        ownerTaskId: sidePaneOwnerId,
        projectId,
      }),
    [projectId, sidePaneOwnerId, tabs, workspaceKey],
  );
  const activeTabId = sidePaneState?.activeTabId ?? "";
  const visibleActiveTabId = visibleTabs.some((tab) => tab.id === activeTabId)
    ? activeTabId
    : (visibleTabs.at(-1)?.id ?? "");
  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  const tabsScrollViewportRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollContentRef = useRef<HTMLDivElement | null>(null);
  const [lockedContentWidthPx, setLockedContentWidthPx] = useState<
    number | null
  >(null);
  const shouldMountContent = shouldMountSidePaneContent(isVisible, tabs);
  const [hasRenderedSidePane, setHasRenderedSidePane] =
    useState(shouldMountContent);
  const [isTabsOverflowing, setIsTabsOverflowing] = useState(false);
  const [tabsScrollMaskEdges, setTabsScrollMaskEdges] =
    useState<TabsScrollMaskEdges>({
      left: false,
      right: false,
    });
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const sidePaneVisibleInlineSizePx = useViewportInlineIntersectionSize(
    panelElementRef,
    hasRenderedSidePane,
  );
  const isWindowResizeSettling = useWindowResizeSettling(hasRenderedSidePane);
  const widthUnlockTimerRef = useRef<number | null>(null);
  const previousIsVisibleRef = useRef(isVisible);
  const panelLayout = resolveAnimatedSidePanePanelLayout();
  const hasReviewTab = visibleTabs.some((tab) => tab.type === "git");
  const canOpenSelectionSideConversation = shouldOfferSelectionSideConversation(
    {
      activeTaskId,
    },
  );
  const tabDragSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 4,
      },
    }),
  );

  const handleTabDragStart = (event: DragStartEvent) => {
    setDraggingTabId(String(event.active.id));
  };

  const handleTabDragEnd = (event: DragEndEvent) => {
    setDraggingTabId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) {
      return;
    }

    onReorderTab(String(active.id), String(over.id));
  };

  const handleTabDragCancel = () => {
    setDraggingTabId(null);
  };

  const readInitialExpandedContentWidthPx = () => {
    const panelElement = panelElementRef.current;
    const panelGroupElement = panelElement?.parentElement;
    const panelGroupWidthPx = Math.round(
      panelGroupElement?.getBoundingClientRect().width ?? 0,
    );

    if (!Number.isFinite(panelGroupWidthPx) || panelGroupWidthPx <= 0) {
      return null;
    }

    return Math.round(panelGroupWidthPx * SIDE_PANE_DEFAULT_EXPANDED_RATIO);
  };

  useEffect(() => {
    if (shouldMountContent) {
      // side pane 收起动画原本依赖外层 panel 的 opacity/flex-grow 过渡，
      // 但这里之前把内容写成 `isVisible && sidePaneState ? ... : null`，
      // 一收起就会先把 Tabs/Git/Browser 整块卸载，动画还没走完内容就没了。
      // 改成首次打开后保持挂载，后续收起只隐藏不卸载，这样动画和内部状态都能一起保留。
      setHasRenderedSidePane(true);
    }
  }, [shouldMountContent]);

  useEffect(() => {
    const previousIsVisible = previousIsVisibleRef.current;
    previousIsVisibleRef.current = isVisible;

    if (widthUnlockTimerRef.current !== null) {
      window.clearTimeout(widthUnlockTimerRef.current);
      widthUnlockTimerRef.current = null;
    }

    if (previousIsVisible && !isVisible) {
      const currentPanelWidthPx = Math.round(
        panelElementRef.current?.getBoundingClientRect().width ?? 0,
      );
      // side pane 收起时内容层会跟着外层 panel 一起参与过渡，
      // 这里在收起前锁住当前像素宽度，避免内部 Tabs/Git/Browser 先重新排版后再淡出。
      setLockedContentWidthPx(
        currentPanelWidthPx > 0 ? currentPanelWidthPx : null,
      );
      return;
    }

    if (!previousIsVisible && isVisible) {
      // 首次展开没有“上一次收起前宽度”可复用，内容会先以 0 宽度参与布局再被撑开。
      // 这里用 PanelGroup 的真实像素宽度换算默认展开宽度，先给内容层一个接近最终态的锁宽；
      // 等 200ms 过渡结束后再移除固定宽度，恢复成普通自适应布局。
      setLockedContentWidthPx(
        (currentWidthPx) =>
          currentWidthPx ?? readInitialExpandedContentWidthPx(),
      );
      widthUnlockTimerRef.current = window.setTimeout(() => {
        setLockedContentWidthPx(null);
        widthUnlockTimerRef.current = null;
      }, SIDE_PANE_CONTENT_WIDTH_LOCK_DURATION_MS);
    }
  }, [isVisible, panelElementRef]);

  useEffect(() => {
    return () => {
      if (widthUnlockTimerRef.current !== null) {
        window.clearTimeout(widthUnlockTimerRef.current);
      }
    };
  }, []);

  const lockedContentStyle: CSSProperties | undefined =
    lockedContentWidthPx !== null
      ? {
          width: `${lockedContentWidthPx}px`,
        }
      : undefined;

  useEffect(() => {
    const viewport = tabsScrollViewportRef.current;
    const content = tabsScrollContentRef.current;

    if (!viewport || !content) {
      setIsTabsOverflowing(false);
      // sidePaneState 为空或内容尚未挂载时 refs 会持续为空。
      // 这里不能每次写入新的 mask 对象，否则 effect 会在空 tabs 阶段反复触发更新。
      setTabsScrollMaskEdges((current) =>
        current.left || current.right ? EMPTY_TABS_SCROLL_MASK_EDGES : current,
      );
      return;
    }

    const updateOverflowState = () => {
      const maxScrollLeft = Math.max(
        0,
        viewport.scrollWidth - viewport.clientWidth,
      );
      const addButton = viewport.parentElement?.querySelector<HTMLElement>(
        "[data-side-pane-add-tab-trigger]",
      );
      const addButtonWidth = addButton?.getBoundingClientRect().width ?? 0;
      // 旧判定直接读取 content.scrollWidth，但 overflow 状态本身会把新增按钮
      // 移进/移出 content 并改变 viewport 宽度，临界区会形成 ResizeObserver 反馈环。
      // 这里统一还原“新增按钮位于 tabs 末尾”的假想布局，只用稳定的最小宽度预算判定。
      const isOverflowing = resolveSidePaneTabsOverflow({
        addButtonInside: Boolean(addButton && content.contains(addButton)),
        addButtonWidth,
        tabCount: visibleTabs.length,
        viewportWidth: viewport.clientWidth,
      });
      // 新增按钮在 tabs 尚可等宽收缩时跟随末尾，只有达到 60px 下限仍溢出后才固定到右侧。
      setIsTabsOverflowing(isOverflowing);
      // tabs 溢出时不能两侧一直显示渐变 mask：滚动到起点/终点也像还能继续滚。
      // 这里把 mask 和实际 scrollLeft 绑定，只提示仍可继续滚动的一侧。
      setTabsScrollMaskEdges((current) => {
        const next = {
          left: isOverflowing && viewport.scrollLeft > 1,
          right: isOverflowing && viewport.scrollLeft < maxScrollLeft - 1,
        };

        if (current.left === next.left && current.right === next.right) {
          return current;
        }

        return next;
      });
    };

    // RAF-based debounce to coalesce resize events
    let rafId: number | null = null;
    let latestCallback = updateOverflowState;
    const debouncedUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        latestCallback();
      });
    };

    updateOverflowState();
    viewport.addEventListener("scroll", updateOverflowState, {
      passive: true,
    });

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", debouncedUpdate);
      return () => {
        viewport.removeEventListener("scroll", updateOverflowState);
        window.removeEventListener("resize", debouncedUpdate);
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const resizeObserver = new ResizeObserver(() => {
      latestCallback = updateOverflowState;
      debouncedUpdate();
    });
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    window.addEventListener("resize", debouncedUpdate);

    return () => {
      resizeObserver.disconnect();
      viewport.removeEventListener("scroll", updateOverflowState);
      window.removeEventListener("resize", debouncedUpdate);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [visibleTabs]);

  useEffect(() => {
    const viewport = tabsScrollViewportRef.current;
    const content = tabsScrollContentRef.current;

    if (!visibleActiveTabId || !viewport || !content) {
      return;
    }

    let frameId: number | null = requestAnimationFrame(() => {
      frameId = null;
      const activeTab = Array.from(
        content.querySelectorAll<HTMLElement>("[data-side-pane-tab-id]"),
      ).find((element) => element.dataset.sidePaneTabId === visibleActiveTabId);

      if (!activeTab) {
        return;
      }

      const viewportRect = viewport.getBoundingClientRect();
      const activeTabRect = activeTab.getBoundingClientRect();
      const leftOverflow = activeTabRect.left - viewportRect.left;
      const rightOverflow = activeTabRect.right - viewportRect.right;

      if (leftOverflow < 0) {
        // 从外部激活 tab（例如打开文件或切回旧 Browser）时，
        // active tab 可能已经被横向滚动区域遮住。这里按真实 DOM 宽度滚回可视区，
        // 避免使用固定宽度估算导致长标题 / favicon tab 对不齐。
        viewport.scrollBy({ left: leftOverflow, behavior: "smooth" });
        return;
      }

      if (rightOverflow > 0) {
        viewport.scrollBy({ left: rightOverflow, behavior: "smooth" });
      }
    });

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [visibleActiveTabId, visibleTabs]);

  /**
   * OpenDesign 入口：插件安装态 + 宿主就绪两路都落定后才有结论
   * （`null` = 尚未落定，此时不摆入口，也不报错）。下拉菜单与启动卡都用它。
   */
  const openDesignEntry = useOpenDesignEntry();
  const openDesignEnabled = openDesignEntry?.available === true;

  // 对话侧用 OpenDesign 能力新建项目后，右侧自动开出那块画布的标签（启动时的旧项目不抢焦点）。
  useOpenDesignProjectWatch(openDesignEnabled, (projectId, name) =>
    onOpenOpenDesignTab({ projectId, title: name }),
  );

  const addTabMenu = (
    <DropdownMenu
      glassBehavior="stretch"
      open={isAddMenuOpen}
      onOpenChange={setIsAddMenuOpen}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          className="shrink-0"
          data-side-pane-add-trigger
          data-side-pane-add-tab-trigger=""
          aria-label={intl.formatMessage({
            id: "sidePane.addTab",
          })}
        >
          <PlusIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {canOpenSelectionSideConversation ? (
          <DropdownMenuItem
            data-side-pane-add-item="selection-side-conversation"
            onSelect={onOpenSelectionSideConversation}
          >
            <MessageSquareTextIcon className="size-4" />
            <span>{intl.formatMessage({ id: "sidePane.selectionChat" })}</span>
          </DropdownMenuItem>
        ) : null}
        {!isOfficeMode && !hasReviewTab ? (
          <DropdownMenuItem
            onSelect={() => {
              onOpenReviewTab();
            }}
          >
            <FileDiffIcon className="size-4" />
            <span>{intl.formatMessage({ id: "sidePane.review" })}</span>
          </DropdownMenuItem>
        ) : null}
        {/* 画板入口未启用 */}
        {/* <DropdownMenuItem
          onSelect={() => {
            onOpenWhiteboard();
          }}
        >
          <PaletteIcon className="size-4" />
          <span>{intl.formatMessage({ id: "whiteboard.title" })}</span>
        </DropdownMenuItem> */}
        {!isOfficeMode ? (
          <DropdownMenuItem
            data-side-pane-add-item="terminal"
            onSelect={() => {
              onOpenTerminalTab();
            }}
          >
            <SquareTerminalIcon className="size-4" />
            <span>{intl.formatMessage({ id: "terminal.title" })}</span>
          </DropdownMenuItem>
        ) : null}
        {supportsEmbeddedBrowser ? (
          <DropdownMenuItem
            data-side-pane-add-item="browser"
            onSelect={() => {
              onOpenBrowserTab();
            }}
          >
            <GlobeIcon className="size-4" />
            <span>{intl.formatMessage({ id: "browser.title" })}</span>
          </DropdownMenuItem>
        ) : null}
        {openDesignEnabled ? (
          <DropdownMenuItem
            data-side-pane-add-item="open-design"
            onSelect={() => {
              onOpenOpenDesignTab();
            }}
          >
            <PenToolIcon className="size-4" />
            <span>{intl.formatMessage({ id: "sidePane.openDesign" })}</span>
          </DropdownMenuItem>
        ) : null}
        {developerToolsEnabled ? (
          <DropdownMenuItem
            data-side-pane-add-item="developer-tools"
            onSelect={() => {
              onOpenDeveloperTools();
            }}
          >
            <BugIcon className="size-4" />
            <span>{intl.formatMessage({ id: "developerTools.title" })}</span>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const openTabLauncherItemById: Record<
    OpenTabLauncherItemId,
    OpenTabLauncherItem
  > = {
    "selection-side-conversation": {
      id: "selection-side-conversation",
      label: intl.formatMessage({ id: "sidePane.selectionChat" }),
      icon: MessageSquareTextIcon,
      onOpen: onOpenSelectionSideConversation,
    },
    review: {
      id: "review",
      label: intl.formatMessage({ id: "sidePane.review" }),
      icon: FileDiffIcon,
      onOpen: onOpenReviewTab,
    },
    terminal: {
      id: "terminal",
      label: intl.formatMessage({ id: "terminal.title" }),
      icon: SquareTerminalIcon,
      onOpen: onOpenTerminalTab,
    },
    browser: {
      id: "browser",
      label: intl.formatMessage({ id: "browser.title" }),
      icon: GlobeIcon,
      onOpen: onOpenBrowserTab,
    },
    "open-design": {
      id: "open-design",
      label: intl.formatMessage({ id: "sidePane.openDesign" }),
      icon: PenToolIcon,
      onOpen: onOpenOpenDesignTab,
    },
    "developer-tools": {
      id: "developer-tools",
      label: intl.formatMessage({ id: "developerTools.title" }),
      icon: BugIcon,
      onOpen: onOpenDeveloperTools,
    },
  };
  const openTabLauncherItems: OpenTabLauncherItem[] =
    resolveOpenTabLauncherItemIds({
      canOpenSelectionSideConversation,
      developerToolsEnabled,
      hasReviewTab,
      supportsEmbeddedBrowser,
      openDesignEnabled,
    })
      .filter(
        (itemId) =>
          !isOfficeMode || (itemId !== "terminal" && itemId !== "review"),
      )
      .map((itemId) => openTabLauncherItemById[itemId]);
  const ConversationPaneToggleIcon = isConversationPaneCollapsed
    ? PanelLeftOpenIcon
    : PanelLeftCloseIcon;
  const closeSidePaneButton =
    isVisible && onCloseSidePane ? (
      <div className="flex shrink-0 items-center gap-1.5 [app-region:no-drag]">
        {liquidGlassActive ? (
          <GlassGroup
            aria-label="面板控制"
            className="h-9 gap-0.5 px-1 [app-region:no-drag]"
          >
            {onToggleConversationPane ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                data-testid="toggle-agent-pane"
                aria-label={
                  isConversationPaneCollapsed
                    ? "展开对话面板"
                    : "收起对话，进入纯画布模式"
                }
                aria-pressed={isConversationPaneCollapsed}
                title={
                  isConversationPaneCollapsed
                    ? "展开对话面板"
                    : "收起对话（纯画布）"
                }
                className="size-7 rounded-full text-foreground [app-region:no-drag]"
                onClick={onToggleConversationPane}
              >
                <ConversationPaneToggleIcon className="size-4" />
              </Button>
            ) : null}
            <WorkspaceSidePaneToggleButton
              isSidePaneOpen
              onToggleSidePane={onCloseSidePane}
              shortcutLabel={toggleSidePaneShortcutLabel}
              className="size-7 rounded-full"
            />
          </GlassGroup>
        ) : (
          <div className="flex shrink-0 items-center gap-0.5 [app-region:no-drag]">
            {onToggleConversationPane ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                data-testid="toggle-agent-pane"
                aria-label={
                  isConversationPaneCollapsed
                    ? "展开对话面板"
                    : "收起对话，进入纯画布模式"
                }
                aria-pressed={isConversationPaneCollapsed}
                title={
                  isConversationPaneCollapsed
                    ? "展开对话面板"
                    : "收起对话（纯画布）"
                }
                className="text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]"
                onClick={onToggleConversationPane}
              >
                <ConversationPaneToggleIcon className="size-4" />
              </Button>
            ) : null}
            <WorkspaceSidePaneToggleButton
              isSidePaneOpen
              onToggleSidePane={onCloseSidePane}
              shortcutLabel={toggleSidePaneShortcutLabel}
            />
          </div>
        )}
        {showWindowControls ? <DesktopWindowControls /> : null}
      </div>
    ) : null;
  const hasDesktopTitlebar = Boolean(isDesktop || isMacDesktop);
  const openTabLauncher = (
    <div className="side-pane-open-tab-shell flex h-full min-h-0 flex-col bg-background">
      {
        <div
          className={cn(
            "flex h-12 shrink-0 items-center justify-end px-2",
            hasDesktopTitlebar && "[app-region:drag]",
          )}
          style={captionControlsStyle}
        >
          {closeSidePaneButton}
        </div>
      }
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-10">
        <div className="side-pane-open-tab-content flex w-full max-w-[20rem] flex-col gap-5">
          <div className="flex flex-col gap-2 text-center">
            <h2 className="text-xl font-semibold leading-7 text-foreground">
              {intl.formatMessage({ id: "sidePane.openTab" })}
            </h2>
            <p className="text-ui-base leading-5 text-foreground-subtle">
              {intl.formatMessage({ id: "sidePane.openTabDescription" })}
            </p>
          </div>
          <div className="side-pane-open-tab-list flex w-full flex-col gap-2">
            {openTabLauncherItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-side-pane-open-tab-item={item.id}
                  className="side-pane-open-tab-button flex h-12 min-w-0 items-center gap-3 rounded-xl bg-surface px-3 text-ui-base font-medium text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={item.onOpen}
                >
                  <Icon className="size-4 text-foreground-subtle" />
                  <span className="side-pane-open-tab-button-label min-w-0 flex-1 truncate text-left">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
  const sidePaneTabOverview = (
    <SidePaneTabOverview
      tabs={visibleTabs}
      activeTabId={visibleActiveTabId}
      recentClosedTabs={recentClosedSidePaneTabs}
      labels={{
        title: intl.formatMessage({ id: "sidePane.tabOverview" }),
        searchPlaceholder: intl.formatMessage({
          id: "sidePane.searchTabs",
        }),
        openTabs: intl.formatMessage({ id: "sidePane.openTabs" }),
        recentlyClosedTabs: intl.formatMessage({
          id: "sidePane.recentlyClosedTabs",
        }),
        noResults: intl.formatMessage({ id: "sidePane.noTabsFound" }),
        closeTab: (title) =>
          intl.formatMessage({ id: "sidePane.closeTab" }, { title }),
        relativeTime: (timestamp) => formatTaskRelativeTime(timestamp, intl),
        browserTitle: intl.formatMessage({ id: "browser.title" }),
        reviewTitle: intl.formatMessage({ id: "sidePane.review" }),
        codeViewerTitle: intl.formatMessage({ id: "codeViewer.title" }),
        treemappingTitle: intl.formatMessage({ id: "treemapping.title" }),
        whiteboardTitle: intl.formatMessage({ id: "whiteboard.title" }),
        openDesignTitle: intl.formatMessage({ id: "sidePane.openDesign" }),
        modelTrajectoryTitle: intl.formatMessage({
          id: "modelTrajectory.title",
        }),
        developerToolsTitle: intl.formatMessage({
          id: "developerTools.title",
        }),
        terminalTitle: intl.formatMessage({ id: "terminal.title" }),
        subagentTypeLabel: intl.formatMessage({ id: "sidePane.subagent" }),
        subagentDirectoryTitle: intl.formatMessage({
          id: "sidePane.subagentDirectory",
        }),
        selectionChatTitle: intl.formatMessage({
          id: "sidePane.selectionChat",
        }),
        planTitle: intl.formatMessage({ id: "planTool.panel.planTab" }),
        workflowRunTitle: intl.formatMessage({ id: "sidePane.workflowRun" }),
        workflowDirectoryTitle: intl.formatMessage({
          id: "sidePane.workflowDirectory",
        }),
        workflowActorTitle: intl.formatMessage({
          id: "sidePane.workflowActor",
        }),
        workflowScriptTitle: intl.formatMessage({
          id: "sidePane.workflowScript",
        }),
        workflowArtifactTitle: intl.formatMessage({
          id: "sidePane.workflowArtifact",
        }),
      }}
      onActivateTab={onActivateTab}
      onCloseTab={onCloseTab}
      onReopenClosedTab={onReopenClosedTab}
    />
  );
  const draggingTab = draggingTabId
    ? (visibleTabs.find((tab) => tab.id === draggingTabId) ?? null)
    : null;

  const panelContent = (
    <div
      aria-hidden={!isVisible}
      data-workspace-side-frame="true"
      className={cn(
        // 独立外框放在内容层：关闭仍保留 Browser Guest 和 tab 实例，不改变面板持久化边界。
        "h-full overflow-hidden bg-background",
        frameClassName,
      )}
      style={lockedContentStyle}
    >
      <ScopedErrorBoundary
        scope="workspace-side-pane"
        resetKeys={[workspaceKey, visibleActiveTabId]}
        variant="panel"
        className="h-full"
      >
        {hasRenderedSidePane && sidePaneState ? (
          <>
            {visibleTabs.length === 0 ? openTabLauncher : null}
            {/* sidePaneState 是 workspace 级 registry，fork/切换任务后可能只剩其他
                任务的 session-scoped tab。此时 registry 非空但 visibleTabs 为空，渲染
                value="" 的空 Tabs 会白屏。这里隐藏但保留 TabsContent 挂载，切回父任务时
                辅助对话草稿和引用不会丢失。 */}
            <div
              className={cn(
                "h-full min-h-0",
                visibleTabs.length === 0 &&
                  !screenshotSurfaceRequest &&
                  "hidden",
              )}
            >
              <Tabs
                value={visibleActiveTabId}
                onValueChange={onActivateTab}
                className="relative h-full gap-0"
              >
                <TabsList
                  disableGlass
                  data-workspace-side-tablist="true"
                  style={captionControlsStyle}
                  className={cn(
                    "flex justify-start w-full rounded-none p-0 border-0 border-b border-border/50 bg-transparent shadow-none !h-12",
                    liquidGlassActive ? "overflow-visible" : "overflow-hidden",
                    // 独立面板将标签栏移至窗口顶部，需补充窗口拖拽区域；标签和按钮仍处理自身交互。
                    hasDesktopTitlebar &&
                      "[app-region:drag] [&_button]:[app-region:no-drag] [&_[data-side-pane-tab-id]]:[app-region:no-drag]",
                  )}
                >
                  <div className="flex items-center justify-start flex-1 min-w-0">
                    {/* 与 WorkspaceHeader 的 p-2 对齐，避免切换面板后左右操作区跳动。 */}
                    <div className="flex h-full shrink-0 items-center p-2">
                      {sidePaneTabOverview}
                    </div>
                    <DndContext
                      sensors={tabDragSensors}
                      collisionDetection={closestCenter}
                      onDragStart={handleTabDragStart}
                      onDragEnd={handleTabDragEnd}
                      onDragCancel={handleTabDragCancel}
                    >
                      <div
                        ref={tabsScrollViewportRef}
                        data-side-pane-tabs-viewport=""
                        className={cn(
                          "min-w-0 flex-1 overflow-x-auto !scrollbar-hide h-12 items-center",
                          tabsScrollMaskEdges.left &&
                            tabsScrollMaskEdges.right &&
                            "[mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_calc(100%-16px),transparent_100%)]",
                          tabsScrollMaskEdges.left &&
                            !tabsScrollMaskEdges.right &&
                            "[mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_100%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,black_16px,black_100%)]",
                          !tabsScrollMaskEdges.left &&
                            tabsScrollMaskEdges.right &&
                            "[mask-image:linear-gradient(to_right,black_0%,black_calc(100%-16px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,black_0%,black_calc(100%-16px),transparent_100%)]",
                        )}
                      >
                        {/* tab strip 固定占满滚动 viewport：每个 tab 先从 156px 等宽收缩到
                            60px，只有最小宽度之和仍超出 viewport 时才产生横向滚动。 */}
                        <div
                          ref={tabsScrollContentRef}
                          data-side-pane-tabs-content=""
                          className="flex w-full gap-1 py-2.5"
                        >
                          <SortableContext
                            items={visibleTabs.map((tab) => tab.id)}
                            strategy={horizontalListSortingStrategy}
                          >
                            {visibleTabs.map((tab) => {
                              const title = getSidePaneTabTitle(
                                tab,
                                intl.formatMessage,
                              );
                              return (
                                <SortableSidePaneTabTrigger
                                  key={tab.id}
                                  tab={tab}
                                  title={title}
                                  closeTabLabel={intl.formatMessage(
                                    { id: "sidePane.closeTab" },
                                    { title },
                                  )}
                                  closeTabMenuLabel={intl.formatMessage({
                                    id: "sidePane.closeCurrentTab",
                                  })}
                                  closeOtherTabsLabel={intl.formatMessage({
                                    id: "sidePane.closeOtherTabs",
                                  })}
                                  closeAllTabsLabel={intl.formatMessage({
                                    id: "sidePane.closeAllTabs",
                                  })}
                                  diffBadgeLabel={intl.formatMessage({
                                    id: "diff.title",
                                  })}
                                  isActive={tab.id === visibleActiveTabId}
                                  onActivateTab={onActivateTab}
                                  onCloseTab={onCloseTab}
                                  onCloseOtherTabs={onCloseOtherTabs}
                                  onCloseAllTabs={onCloseAllTabs}
                                  canCloseOtherTabs={visibleTabs.length > 1}
                                />
                              );
                            })}
                          </SortableContext>
                          {!isTabsOverflowing ? addTabMenu : null}
                        </div>
                      </div>
                      <DragOverlay dropAnimation={null}>
                        {draggingTab ? (
                          <SidePaneTabDragOverlay
                            tab={draggingTab}
                            title={getSidePaneTabTitle(
                              draggingTab,
                              intl.formatMessage,
                            )}
                            diffBadgeLabel={intl.formatMessage({
                              id: "diff.title",
                            })}
                          />
                        ) : null}
                      </DragOverlay>
                    </DndContext>

                    <div className="ml-auto flex h-full shrink-0 items-center gap-1 px-2">
                      {isTabsOverflowing ? addTabMenu : null}
                      {closeSidePaneButton}
                    </div>
                  </div>
                  {/* Expand Panel 按钮按要求先注释保留，相关逻辑已删除。
                <div className="flex h-full shrink-0 items-center pl-1.5 pr-2">
                  <ControlHintTooltip title="" side="bottom" align="end">
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="">
                      Expand Panel
                    </Button>
                  </ControlHintTooltip>
                </div>
                */}
                </TabsList>

                <div className="relative min-h-0 flex-1 isolate">
                  {tabs.map((tab) => {
                    if (tab.type === "document") {
                      const documentVisible =
                        isVisible &&
                        (tab.resourceType === "database" ||
                          tab.projectId === projectId) &&
                        tab.workspaceKey === workspaceKey &&
                        tab.id === visibleActiveTabId;
                      return (
                        <DocumentSidePaneContent
                          key={tab.id}
                          tab={tab}
                          isVisible={documentVisible}
                          workspaceAbsPath={workspaceAbsPath}
                          workspaceIdentity={workspaceIdentity}
                          activeTaskId={activeTaskId}
                        />
                      );
                    }
                    if (
                      (tab.type === "browser" || tab.type === "browser-use") &&
                      !shouldMountBrowserTabGuest(tab)
                    ) {
                      return (
                        <SuspendedBrowserSidePaneContent
                          key={tab.id}
                          tab={tab}
                        />
                      );
                    }
                    if (tab.type === "browser-use") {
                      return (
                        <Suspense key={tab.id} fallback={null}>
                          <LazyBrowserUseSidePaneContent
                            tab={tab}
                            isPanelVisible={isVisible}
                            isSelected={tab.id === visibleActiveTabId}
                            isCurrentTask={tab.sessionId === sidePaneOwnerId}
                            screenshotSurfaceRequest={
                              screenshotSurfaceTab?.id === tab.id
                                ? screenshotSurfaceRequest
                                : null
                            }
                            // restoring guest 的完整 history 由 main 在 did-attach 后写入；
                            // renderer 同时消费 initialUrl 会抢先提交导航，使 Chromium 拒绝 restore。
                            initialUrl={
                              tab.residency === "restoring"
                                ? undefined
                                : browserRestoreUrls[tab.id]
                            }
                            workspacePath={workspaceAbsPath}
                            workspaceIdentity={workspaceIdentity}
                            residencyGeneration={tab.residencyGeneration}
                            onUrlChange={(url) =>
                              onBrowserUrlChange(tab.id, url)
                            }
                            onPageMetadataChange={(metadata) =>
                              onBrowserPageMetadataChange(tab.id, metadata)
                            }
                          />
                        </Suspense>
                      );
                    }
                    return (
                      <TabsContent
                        key={tab.id}
                        value={tab.id}
                        forceMount
                        className="relative z-10 h-full min-h-0 bg-background data-[state=inactive]:hidden"
                      >
                        {tab.type === "bash-output" ? (
                          <BackgroundBashOutputSidePane
                            tab={tab}
                            visible={isVisible && tab.id === visibleActiveTabId}
                            onOpenCodeViewer={onOpenCodeViewer}
                          />
                        ) : tab.type === "subagent-session" ? (
                          <SubagentSessionSidePane
                            tab={tab}
                            focused={isVisible && tab.id === visibleActiveTabId}
                            onOpenBrowserUrl={onOpenBrowserUrl}
                            onOpenCodeViewer={onOpenCodeViewer}
                            onOpenFileLink={onOpenFileLink}
                            onOpenSubagentSession={onOpenSubagentSession}
                            onOpenBackgroundBash={onOpenBackgroundBash}
                          />
                        ) : tab.type === "subagent-directory" ? (
                          <SubagentDirectorySidePane
                            tab={tab}
                            onOpenSubagentSession={onOpenSubagentSession}
                          />
                        ) : tab.type === "selection-side-chat" ? (
                          <SelectionSideChatPane
                            tab={tab}
                            focused={isVisible && tab.id === visibleActiveTabId}
                            onOpenBrowserUrl={onOpenBrowserUrl}
                            onOpenCodeViewer={onOpenCodeViewer}
                            onOpenFileLink={onOpenFileLink}
                            onUnavailable={onCloseTab}
                          />
                        ) : tab.type === "plan-detail" ? (
                          <PlanDetailSidePane
                            tab={tab}
                            onOpenBrowserUrl={onOpenBrowserUrl}
                            onOpenCodeViewer={onOpenCodeViewer}
                            onOpenFileLink={onOpenFileLink}
                          />
                        ) : tab.type === "workflow-run" ? (
                          <WorkflowRunSidePane
                            tab={tab}
                            {...(onOpenWorkflowActorSession === undefined
                              ? {}
                              : { onOpenWorkflowActorSession })}
                            {...(onOpenWorkflowArtifact === undefined
                              ? {}
                              : { onOpenWorkflowArtifact })}
                            {...(onOpenWorkflowRun === undefined
                              ? {}
                              : { onOpenWorkflowRun })}
                            {...(onOpenWorkflowWorkspace === undefined
                              ? {}
                              : { onOpenWorkflowWorkspace })}
                          />
                        ) : tab.type === "workflow-directory" ? (
                          // 类型分支必须先收窄，回调缺席在**分支内部**处理：把
                          // `&& onOpenWorkflowRun` 写进条件会让这个 tab 类型继续留在后面
                          // 那些分支的联合里（browser 分支于是拿它去读 residency）。
                          onOpenWorkflowRun ? (
                            <WorkflowRunDirectorySidePane
                              tab={tab}
                              onOpenWorkflowRun={onOpenWorkflowRun}
                            />
                          ) : null
                        ) : tab.type === "workflow-actor-session" ? (
                          <WorkflowActorSessionSidePane
                            tab={tab}
                            focused={isVisible && tab.id === visibleActiveTabId}
                            onOpenBrowserUrl={onOpenBrowserUrl}
                            onOpenCodeViewer={onOpenCodeViewer}
                            onOpenFileLink={onOpenFileLink}
                          />
                        ) : tab.type === "workflow-workspace" ? (
                          <WorkflowWorkspaceSidePane
                            tab={tab}
                            focused={isVisible && tab.id === visibleActiveTabId}
                            onOpenCodeViewer={onOpenCodeViewer}
                          />
                        ) : tab.type === "workflow-artifact" ? (
                          // 「在工作区显示」复用 Git 面板那条文件树 reveal（同一个宿主回调），
                          // 不新造第二条定位路径。
                          <WorkflowArtifactSidePane
                            tab={tab}
                            onOpenBrowserUrl={onOpenBrowserUrl}
                            {...(onRevealGitFileInTree === undefined
                              ? {}
                              : { onRevealFileInTree: onRevealGitFileInTree })}
                          />
                        ) : tab.type === "code-viewer" ? (
                          <Suspense fallback={null}>
                            <LazyPreviewPane
                              markdownSelectionTarget={{
                                sessionId: activeTaskId,
                                workspaceKey,
                              }}
                              source={tab.source}
                              onClose={onCloseCodeViewer}
                              workspacePath={workspaceAbsPath}
                              onOpenBrowserUrl={onOpenBrowserUrl}
                              onOpenCodeViewer={onOpenCodeViewer}
                              // inactive/窄条/resize 中的 code preview 不应继续让
                              // @pierre/diffs 的千行 Shadow DOM 参与布局；这里只裁剪 body，保留 tab/source/file state。
                              renderHeavyContent={shouldRenderPreviewPaneHeavyContent(
                                {
                                  isActiveTab: tab.id === visibleActiveTabId,
                                  // video/audio 原生全屏会触发 resize，resize settling
                                  // 期间必须保持当前媒体节点挂载，否则浏览器会立即退出全屏。
                                  isMediaPreview:
                                    tab.source.type === "media" ||
                                    (tab.source.type === "file" &&
                                      inferMediaPreview(tab.source.path) !==
                                        null),
                                  isResizeSettling: isWindowResizeSettling,
                                  isSidePaneVisible: isVisible,
                                  visibleInlineSizePx:
                                    sidePaneVisibleInlineSizePx,
                                },
                              )}
                            />
                          </Suspense>
                        ) : tab.type === "git" ? (
                          <Suspense fallback={null}>
                            <LazyGitPane
                              workspacePath={workspaceAbsPath}
                              workspaceIdentity={workspaceIdentity}
                              workspaceRemoteSessionId={
                                workspaceRemoteSessionId
                              }
                              gitState={gitState}
                              isDesktop={isDesktop}
                              selectedSourceId={activeGitSourceId}
                              fileChangeFindActiveIndex={
                                fileChangeFindActiveIndex
                              }
                              fileChangeFindNavigationRequestId={
                                fileChangeFindNavigationRequestId
                              }
                              fileChangeFindQuery={fileChangeFindQuery}
                              onFileChangeFindMatchCountChange={
                                onFileChangeFindMatchCountChange
                              }
                              onSelectSource={onSelectGitSource}
                              onClose={onCloseGit}
                              onRefresh={onRefreshGit}
                              onRevealFileInTree={onRevealGitFileInTree}
                            />
                          </Suspense>
                        ) : tab.type === "treemapping" ? (
                          <Suspense fallback={null}>
                            <LazyTreemappingPane
                              activeTaskId={activeTaskId}
                              workspacePath={workspaceAbsPath}
                              workspaceIdentity={workspaceIdentity}
                              source={tab.source ?? { kind: "current" }}
                            />
                          </Suspense>
                        ) : tab.type === "whiteboard" ? (
                          <Suspense fallback={null}>
                            <LazyWhiteboardPane
                              workspacePath={workspaceAbsPath}
                              workspaceIdentity={workspaceIdentity}
                              boardId={tab.boardId}
                            />
                          </Suspense>
                        ) : tab.type === "model-trajectory" ? (
                          <Suspense fallback={null}>
                            <LazyModelTrajectoryPane
                              taskId={tab.taskId}
                              title={tab.title}
                              workspacePath={workspaceAbsPath}
                              workspaceIdentity={workspaceIdentity}
                              onClose={() => onCloseTab(tab.id)}
                            />
                          </Suspense>
                        ) : tab.type === "developer-tools" ? (
                          <ServiceProvider services={services}>
                            <Suspense fallback={null}>
                              <LazyDeveloperToolsPane
                                workspacePath={workspaceAbsPath}
                                workspaceIdentity={workspaceIdentity}
                                taskId={activeTaskId}
                                enabled={
                                  isVisible && tab.id === visibleActiveTabId
                                }
                              />
                            </Suspense>
                          </ServiceProvider>
                        ) : tab.type === "terminal" ? (
                          <Suspense fallback={null}>
                            <LazySidePaneTerminalPane
                              services={services}
                              sessionId={tab.id}
                              workspaceKey={workspaceKey}
                              cwd={tab.cwd ?? workspaceAbsPath}
                              isVisible={
                                isVisible && tab.id === visibleActiveTabId
                              }
                              isWindowsDesktop={isWindowsDesktop}
                              onOpenBrowserUrl={onOpenBrowserUrl}
                            />
                          </Suspense>
                        ) : tab.type === "open-design" ? (
                          <Suspense fallback={null}>
                            <LazyOpenDesignPane
                              tabId={tab.id}
                              projectId={tab.projectId ?? null}
                              workspaceProjectId={projectId ?? null}
                              workspaceName={
                                workspaceAbsPath
                                  .split(/[\\/]+/u)
                                  .filter(Boolean)
                                  .at(-1) ?? null
                              }
                              onMeta={onOpenDesignMetaChange}
                              workspacePath={workspaceAbsPath}
                              onOpenBrowserTab={onOpenBrowserTab}
                              {...(workspaceIdentity
                                ? { workspaceIdentity }
                                : {})}
                            />
                          </Suspense>
                        ) : (
                          <Suspense fallback={null}>
                            <LazyBrowserPane
                              initialUrl={
                                browserRestoreUrls[tab.id] ??
                                tab.initialUrl ??
                                undefined
                              }
                              workspacePath={workspaceAbsPath}
                              workspaceIdentity={workspaceIdentity}
                            />
                          </Suspense>
                        )}
                      </TabsContent>
                    );
                  })}
                </div>
              </Tabs>
            </div>
          </>
        ) : hasRenderedSidePane ? (
          openTabLauncher
        ) : null}
      </ScopedErrorBoundary>
    </div>
  );

  if (!panelLayout.useResizablePanel) {
    return (
      <>
        {/* 兜底路径：面板不在 ResizablePanelGroup 的布局上下文里时，
            继续渲染 ResizablePanel 会让外层 auto 宽度把子级 100% 宽度链路解析成 0px，
            diff / preview 内容就会挂载但不可见；这里改用普通满宽容器承接内容。 */}
        <div
          ref={panelElementRef}
          aria-hidden={!isVisible}
          data-workspace-side-fallback="true"
          className={cn(
            "h-full w-full min-w-0 border-l border-border bg-background transition-opacity duration-200 ease-out",
            isVisible || isScreenshotSurfaceActive
              ? "opacity-100"
              : "pointer-events-none opacity-0",
          )}
        >
          {panelContent}
        </div>
      </>
    );
  }

  return (
    <>
      {isVisible && !isConversationPaneCollapsed ? (
        <ResizableHandle
          data-workspace-side-pane-resize-handle="true"
          className={cn(
            // 拖动条占据真实 4px 间距，关闭时随 handle 一起移除，不为隐藏面板保留空隙。
            "aria-[orientation=vertical]:w-1 aria-[orientation=vertical]:translate-x-0 aria-[orientation=vertical]:my-0 aria-[orientation=vertical]:h-full",
            "hover:bg-transparent data-[separator=hover]:bg-transparent data-[separator=active]:bg-transparent focus-visible:bg-transparent",
            "aria-[orientation=vertical]:[mask-image:none] aria-[orientation=vertical]:[-webkit-mask-image:none]",
            "after:pointer-events-none after:absolute after:rounded-full after:bg-foreground-subtlest/50 after:opacity-0 after:transition-opacity after:content-[''] after:inset-y-[var(--workspace-panel-radius,var(--radius-xl))] after:w-0.5",
            "hover:after:opacity-100 data-[separator=hover]:after:opacity-100 data-[separator=active]:after:opacity-100 focus-visible:after:opacity-100",
          )}
        />
      ) : null}
      <ResizablePanel
        id="browser"
        panelRef={panelRef}
        elementRef={panelElementRef}
        defaultSize={panelLayout.defaultSize}
        minSize={panelLayout.minSize}
        maxSize={panelLayout.maxSize}
        collapsedSize={panelLayout.collapsedSize}
        data-conversation-collapsed={
          isConversationPaneCollapsed ? "true" : undefined
        }
        // 右侧面板常驻声明成 collapsible 时，拖到最小宽度会被库判定为 collapse。
        // 这里改成只在显式关闭时允许折叠，避免用户只是想拖到最小宽度时面板自动收起。
        collapsible={isDragCollapsible}
        // preview/side pane 收起时没有 ResizableHandle，但库仍会暴露 collapsed panel 边缘拖拽区。
        // 收起后禁用面板 resize target，避免用户绕过显式开关从右侧边缘拖出面板。
        disabled={isResizeDisabled}
        className={cn(
          "!overflow-hidden transition-opacity duration-200 ease-out",
          isConversationPaneCollapsed && "flex-1! basis-0! max-w-full! w-full!",
          // 截图期间 panel 仍保持 opacity=1，避免 opacity=0 让 Chromium 丢弃 guest
          // compositor surface；实际 browser surface 已 fixed 到窗口内的低透明合成层，不会露出 tab 栏。
          isVisible || isScreenshotSurfaceActive
            ? "opacity-100"
            : "pointer-events-none opacity-0",
        )}
      >
        {panelContent}
      </ResizablePanel>
    </>
  );
}
