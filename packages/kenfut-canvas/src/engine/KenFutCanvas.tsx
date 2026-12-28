import {
  Background,
  BackgroundVariant,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type FinalConnectionState,
  type IsValidConnection,
  type Node,
  type NodeChange,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import {
  Box,
  Compass,
  FileText,
  Film,
  Image as ImageIcon,
  LayoutTemplate,
  Sparkles,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import type { KenFutCanvasHostAdapter } from "../adapter/types.js";
import { createBuiltinNodeTypes } from "../nodes/index.js";
import type { NodeRegistry } from "../registry/types.js";
import type {
  CanvasEdge,
  CanvasNode,
  CanvasPosition,
  CanvasViewport,
} from "../schema/index.js";
import { CanvasContextMenu } from "./CanvasContextMenu.js";
import { ConnectMenu } from "./ConnectMenu.js";
import {
  CanvasEngineContext,
  type CanvasGlassChromeRenderer,
  type CanvasHdScale,
  CanvasHdScaleContext,
  type CanvasSelectRenderer,
  resolveCanvasHdScale,
} from "./context.js";
import { DefaultCanvasNode } from "./DefaultCanvasNode.js";
import { KenFutEdge, type KenFutFlowEdge } from "./KenFutEdge.js";
import { computeDagreLayout, findOpenPosition } from "./layout.js";
import { type CardColorId, NodeFloatingBar } from "./NodeFloatingBar.js";
import {
  NodeInspectorDock,
  supportsInspectorDock,
} from "./NodeInspectorDock.js";
import type { CanvasStoreApi } from "./store.js";
import { getAbsolutePosition } from "./store-node-ops.js";
import {
  BUILTIN_CANVAS_TEMPLATES,
  instantiateCanvasTemplate,
} from "./templates.js";
import {
  type KenFutCanvasHostTheme,
  type KenFutCanvasThemeId,
  resolveCanvasThemeState,
} from "./themes.js";
import { ViewBar } from "./ViewBar.js";
import {
  type ConnectableNodeType,
  canConnectPorts,
  describeConnectionFailure,
  listConnectableNodeTypes,
} from "./validation.js";

const EMPTY_QUICKBAR_ITEMS = [
  { type: "text", label: "文本", icon: FileText },
  { type: "image", label: "图像", icon: ImageIcon },
  { type: "video", label: "视频", icon: Film },
  { type: "image-gen", label: "图像生成", icon: Sparkles },
  { type: "previs3d", label: "3D 预演", icon: Box },
] as const;

const FALLBACK_NODE_META: Record<
  string,
  { label: string; size: { width: number; height: number } }
> = {
  previs3d: { label: "3D 预演", size: { width: 320, height: 240 } },
  group: { label: "分组", size: { width: 420, height: 280 } },
};

function createUniqueNodeId(type: string): string {
  return `${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export interface KenFutCanvasProps {
  store: CanvasStoreApi;
  registry?: NodeRegistry;
  adapter?: KenFutCanvasHostAdapter;
  nodeTypes?: NodeTypes;
  edgeTypes?: EdgeTypes;
  onlyRenderVisibleElements?: boolean;
  showMiniMap?: boolean;
  showControls?: boolean;
  showBackground?: boolean;
  /** 选中支持快捷编辑的节点时是否在底部显示悬浮提示词栏，默认 true */
  showFloatingDock?: boolean;
  className?: string;
  /**
   * 画布独立主题预设。省略且未启用宿主联动时不在根节点写 data-kfc-theme，继承祖先元素或默认主题。
   */
  theme?: KenFutCanvasThemeId;
  /**
   * 宿主传入的主题联动描述（纯数据令牌协议，不依赖任何宿主状态库）。
   * 当 followHostTheme 为 true 时，画布整体配色、材质与网格随宿主实时同步。
   */
  hostTheme?: KenFutCanvasHostTheme | undefined;
  /** 是否处于跟随宿主主题模式；为 true 且提供 hostTheme 时生效。 */
  followHostTheme?: boolean | undefined;
  /** 提供后画布主题选择器显示「跟随宿主主题」选项，允许一键恢复宿主联动。 */
  onFollowHostThemeChange?: ((follow: boolean) => void) | undefined;
  /** 提供后视图栏显示主题选择器，用户选择独立画布预设时回调（由宿主保存并切为独立覆写）。 */
  onThemeChange?: (theme: KenFutCanvasThemeId) => void;
  /** 由宿主接管快捷开局条与右键菜单的新建节点逻辑 */
  onAddNode?: (type: string, position?: CanvasPosition) => void;
  /** 提供后选中节点顶部快捷条显示「添加到对话」按钮 */
  onSendToChat?: (node: CanvasNode) => void;
  /** 宿主可选注入的液态玻璃光学表面渲染器，让画布悬浮控件在液态玻璃模式下使用真实 WebGL2 折射。 */
  renderGlassChrome?: CanvasGlassChromeRenderer | undefined;
  /** 宿主可选注入的下拉选择器渲染器，让画布节点内选择器与宿主设计系统（含液态玻璃）保持一致。 */
  renderSelect?: CanvasSelectRenderer | undefined;
  onSelectionChange?: (selection: {
    nodeIds: string[];
    edgeIds: string[];
  }) => void;
  children?: ReactNode;
}

const BUILTIN_NODE_TYPES = createBuiltinNodeTypes();

const DEFAULT_EDGE_TYPES: EdgeTypes = {
  kenfut: KenFutEdge,
};

function buildDuplicateNode(node: CanvasNode): CanvasNode {
  const clonedData = structuredClone(node.data);
  if (clonedData.status === "running" || clonedData.status === "queued") {
    clonedData.status = "idle";
  }
  delete clonedData.activeJobId;
  return {
    id: createUniqueNodeId(node.type),
    type: node.type,
    position: {
      x: node.position.x + 36,
      y: node.position.y + 36,
    },
    ...(node.size ? { size: { ...node.size } } : {}),
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ...(node.extent !== undefined ? { extent: node.extent } : {}),
    ...(node.zIndex !== undefined ? { zIndex: node.zIndex } : {}),
    data: clonedData,
  };
}

function toFlowEdge(
  edge: CanvasEdge,
  options: {
    selected: boolean;
    refIndex: number | undefined;
    sourceRunning: boolean;
  },
): KenFutFlowEdge {
  return {
    id: edge.id,
    type: "kenfut",
    source: edge.source,
    sourceHandle: edge.sourceHandle,
    target: edge.target,
    targetHandle: edge.targetHandle,
    selected: options.selected,
    ...(edge.label !== undefined ? { label: edge.label } : {}),
    ...(edge.animated !== undefined ? { animated: edge.animated } : {}),
    data: {
      order: edge.order,
      kind: edge.kind,
      ...(edge.dataType !== undefined ? { dataType: edge.dataType } : {}),
      ...(options.refIndex !== undefined ? { refIndex: options.refIndex } : {}),
      sourceRunning: options.sourceRunning,
    },
  };
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable="true"]') !== null) return true;
  return (
    target.closest('[role="combobox"], [role="listbox"], [role="option"]') !==
    null
  );
}

function toFlowNode(
  node: CanvasNode,
  selectedIds: Set<string>,
  dragPositions: Record<string, CanvasPosition>,
  measuredDimensions: Record<string, { width: number; height: number }>,
): Node {
  const position = dragPositions[node.id] ?? node.position;
  const measured = measuredDimensions[node.id];
  const fallbackWidth = node.size?.width ?? 280;
  const fallbackHeight = node.size?.height ?? 200;
  return {
    id: node.id,
    type: node.type,
    position,
    data: node.data,
    selected: selectedIds.has(node.id) || Boolean(node.selected),
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    ...(node.extent !== undefined ? { extent: node.extent } : {}),
    ...(node.zIndex !== undefined ? { zIndex: node.zIndex } : {}),
    ...(node.hidden !== undefined ? { hidden: node.hidden } : {}),
    ...(measured ? { measured } : {}),
    ...(node.type === "group"
      ? {
          width: fallbackWidth,
          height: fallbackHeight,
          style: { width: fallbackWidth, height: fallbackHeight },
        }
      : {
          initialWidth: fallbackWidth,
          initialHeight: fallbackHeight,
          ...(node.size !== undefined
            ? {
                width: node.size.width,
                style: { width: node.size.width },
              }
            : {}),
        }),
  };
}

function KenFutCanvasInner(props: KenFutCanvasProps) {
  const {
    store,
    registry,
    adapter,
    nodeTypes,
    edgeTypes,
    onlyRenderVisibleElements,
    showMiniMap = true,
    showControls = true,
    showBackground = true,
    showFloatingDock = true,
    className,
    theme,
    hostTheme,
    followHostTheme,
    onFollowHostThemeChange,
    onThemeChange,
    onAddNode,
    onSendToChat,
    onSelectionChange,
    children,
  } = props;
  const resolvedTheme = useMemo(
    () => resolveCanvasThemeState({ theme, hostTheme, followHostTheme }),
    [theme, hostTheme, followHostTheme],
  );
  const rootThemeStyle = useMemo<CSSProperties | undefined>(
    () =>
      resolvedTheme.isHostLinked &&
      Object.keys(resolvedTheme.cssVars).length > 0
        ? (resolvedTheme.cssVars as CSSProperties)
        : undefined,
    [resolvedTheme],
  );

  // 细粒度订阅 nodes、edges 与 viewport，纯平移/缩放时不重建 flowNodes、flowEdges 或未知节点类型映射。
  const nodes = useStore(store, (state) => state.document.nodes);
  const edges = useStore(store, (state) => state.document.edges);
  const viewport = useStore(store, (state) => state.document.viewport);
  const focusedNodeId = useStore(store, (state) => state.focusedNodeId);
  const canUndo = useStore(store, (state) => state.past.length > 0);
  const canRedo = useStore(store, (state) => state.future.length > 0);
  const zoom = viewport.zoom;
  const lod = zoom < 0.45 ? "far" : zoom < 0.75 ? "mid" : "near";
  const [hdScale, setHdScale] = useState<CanvasHdScale>(() =>
    resolveCanvasHdScale(viewport.zoom, 1),
  );
  // 缩放手势进行中不切换重采样档位，避免 60/120fps 缩放时产生重排；停稳 120ms 后再切换清晰档位。
  useEffect(() => {
    const target = resolveCanvasHdScale(zoom, hdScale);
    if (target === hdScale) return;
    const timer = window.setTimeout(() => {
      setHdScale((prev) => resolveCanvasHdScale(zoom, prev));
    }, 120);
    return () => window.clearTimeout(timer);
  }, [zoom, hdScale]);
  const {
    fitView,
    screenToFlowPosition,
    setViewport: setRfViewport,
  } = useReactFlow();
  const rootRef = useRef<HTMLDivElement>(null);
  const initialViewportRef = useRef(viewport);
  const lastSyncedViewportRef = useRef(viewport);
  const [notice, setNotice] = useState<string | null>(null);
  const [edgesVisible, setEdgesVisible] = useState(true);
  const [rootSize, setRootSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    flow: CanvasPosition;
  } | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    flow: CanvasPosition;
    fromNodeId: string;
    fromHandleId: string;
    fromSide: "source" | "target";
    items: ConnectableNodeType[];
  } | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      setRootSize((prev) =>
        Math.abs(prev.width - rect.width) < 0.5 &&
        Math.abs(prev.height - rect.height) < 0.5
          ? prev
          : { width: rect.width, height: rect.height },
      );
    };
    syncSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);
  const [dragPositions, setDragPositions] = useState<
    Record<string, CanvasPosition>
  >({});
  const [measuredDimensions, setMeasuredDimensions] = useState<
    Record<string, { width: number; height: number }>
  >({});

  // 仅当 store 中的 viewport 被外部动作（如自适应视图或加载文档）改写时才同步进 React Flow，避免拖拽中重建 d3-zoom。
  useEffect(() => {
    const prev = lastSyncedViewportRef.current;
    const next = viewport;
    const changed =
      Math.abs(next.x - prev.x) > 0.01 ||
      Math.abs(next.y - prev.y) > 0.01 ||
      Math.abs(next.zoom - prev.zoom) > 0.001;
    if (!changed) return;
    lastSyncedViewportRef.current = next;
    void setRfViewport(next);
  }, [viewport, setRfViewport]);

  const handleViewportChange = useCallback(
    (viewport: CanvasViewport) => {
      lastSyncedViewportRef.current = viewport;
      store.getState().setViewport(viewport);
    },
    [store],
  );

  const selectedNodeSet = useMemo(
    () => new Set(selectedNodeIds),
    [selectedNodeIds],
  );
  const selectedEdgeSet = useMemo(
    () => new Set(selectedEdgeIds),
    [selectedEdgeIds],
  );

  const flowNodes = useMemo(
    () =>
      nodes.map((node) =>
        toFlowNode(node, selectedNodeSet, dragPositions, measuredDimensions),
      ),
    [nodes, selectedNodeSet, dragPositions, measuredDimensions],
  );

  const runningNodeIdsKey = useMemo(() => {
    const ids: string[] = [];
    for (const node of nodes) {
      if (node.data.status === "running" || node.data.status === "queued") {
        ids.push(node.id);
      }
    }
    return ids.sort().join("\u0000");
  }, [nodes]);

  const flowEdges: Edge[] = useMemo(() => {
    const runningNodeIds = new Set(
      runningNodeIdsKey ? runningNodeIdsKey.split("\u0000") : [],
    );
    const incomingByTarget = new Map<string, CanvasEdge[]>();
    for (const edge of edges) {
      const list = incomingByTarget.get(edge.target);
      if (list) {
        list.push(edge);
      } else {
        incomingByTarget.set(edge.target, [edge]);
      }
    }
    const refIndexByEdgeId = new Map<string, number>();
    for (const incoming of incomingByTarget.values()) {
      // 与 flow.ts resolveNodeInputs 保持同一排序与 1-based 连续编号规则。
      incoming.sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id),
      );
      if (incoming.length > 1) {
        for (let idx = 0; idx < incoming.length; idx += 1) {
          const item = incoming[idx];
          if (item) refIndexByEdgeId.set(item.id, idx + 1);
        }
      } else {
        const only = incoming[0];
        if (only && only.targetHandle === "refs") {
          refIndexByEdgeId.set(only.id, 1);
        }
      }
    }
    return edges.map((edge) =>
      toFlowEdge(edge, {
        selected: selectedEdgeSet.has(edge.id),
        refIndex: refIndexByEdgeId.get(edge.id),
        sourceRunning: runningNodeIds.has(edge.source),
      }),
    );
  }, [edges, selectedEdgeSet, runningNodeIdsKey]);

  const mergedEdgeTypes = useMemo<EdgeTypes>(
    () => ({
      ...DEFAULT_EDGE_TYPES,
      ...edgeTypes,
    }),
    [edgeTypes],
  );

  const unknownTypesKey = useMemo(
    () =>
      Array.from(
        new Set(
          nodes
            .map((node) => node.type)
            .filter((type) => !(type in BUILTIN_NODE_TYPES)),
        ),
      )
        .sort()
        .join("\u0000"),
    [nodes],
  );

  const mergedNodeTypes = useMemo<NodeTypes>(() => {
    const resolved: NodeTypes = {
      default: DefaultCanvasNode,
      ...BUILTIN_NODE_TYPES,
    };
    if (registry) {
      for (const def of registry.listNodeTypes()) {
        if (!(def.type in resolved)) {
          resolved[def.type] = DefaultCanvasNode;
        }
      }
    }
    for (const nodeType of unknownTypesKey.split("\u0000")) {
      if (nodeType && !(nodeType in resolved)) {
        resolved[nodeType] = DefaultCanvasNode;
      }
    }
    return {
      ...resolved,
      ...nodeTypes,
    };
  }, [registry, unknownTypesKey, nodeTypes]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const movedUpdates: Array<{ nodeId: string; position: CanvasPosition }> =
        [];
      const removedIds: string[] = [];
      const dimUpdates: Record<string, { width: number; height: number }> = {};
      let hasDimUpdates = false;
      let selectionChanged = false;
      const nextSelected = new Set(selectedNodeIds);

      for (const change of changes) {
        if (change.type === "position") {
          const nextPosition = change.position;
          if (nextPosition) {
            if (change.dragging) {
              setDragPositions((prev) => ({
                ...prev,
                [change.id]: nextPosition,
              }));
            } else {
              setDragPositions((prev) => {
                if (!(change.id in prev)) return prev;
                const copy = { ...prev };
                delete copy[change.id];
                return copy;
              });
              movedUpdates.push({
                nodeId: change.id,
                position: nextPosition,
              });
            }
          }
        } else if (change.type === "dimensions") {
          const dims = change.dimensions;
          if (dims && dims.width > 0 && dims.height > 0) {
            dimUpdates[change.id] = {
              width: dims.width,
              height: dims.height,
            };
            hasDimUpdates = true;
          }
        } else if (change.type === "remove") {
          removedIds.push(change.id);
          nextSelected.delete(change.id);
          selectionChanged = true;
        } else if (change.type === "select") {
          if (change.selected) {
            nextSelected.add(change.id);
          } else {
            nextSelected.delete(change.id);
          }
          selectionChanged = true;
        }
      }

      if (hasDimUpdates || removedIds.length > 0) {
        setMeasuredDimensions((prev) => {
          let next: Record<string, { width: number; height: number }> | null =
            null;
          for (const [id, dims] of Object.entries(dimUpdates)) {
            const current = prev[id];
            if (
              !current ||
              Math.abs(current.width - dims.width) > 0.5 ||
              Math.abs(current.height - dims.height) > 0.5
            ) {
              if (!next) next = { ...prev };
              next[id] = dims;
            }
          }
          for (const id of removedIds) {
            if (id in (next ?? prev)) {
              if (!next) next = { ...prev };
              delete next[id];
            }
          }
          return next ?? prev;
        });
      }

      if (movedUpdates.length > 0) {
        store.getState().dispatch({
          type: "moveNodes",
          updates: movedUpdates,
        });
      }
      if (removedIds.length > 0) {
        store.getState().dispatch({
          type: "deleteNodes",
          nodeIds: removedIds,
        });
      }
      if (selectionChanged) {
        const nextList = Array.from(nextSelected);
        setSelectedNodeIds(nextList);
        onSelectionChange?.({ nodeIds: nextList, edgeIds: selectedEdgeIds });
      }
    },
    [store, selectedNodeIds, selectedEdgeIds, onSelectionChange],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removedIds: string[] = [];
      let selectionChanged = false;
      const nextSelected = new Set(selectedEdgeIds);

      for (const change of changes) {
        if (change.type === "remove") {
          removedIds.push(change.id);
          nextSelected.delete(change.id);
          selectionChanged = true;
        } else if (change.type === "select") {
          if (change.selected) {
            nextSelected.add(change.id);
          } else {
            nextSelected.delete(change.id);
          }
          selectionChanged = true;
        }
      }

      if (removedIds.length > 0) {
        store.getState().dispatchBatch(
          removedIds.map((edgeId) => ({
            type: "disconnectEdge" as const,
            edgeId,
          })),
        );
      }

      if (selectionChanged) {
        const nextList = Array.from(nextSelected);
        setSelectedEdgeIds(nextList);
        onSelectionChange?.({ nodeIds: selectedNodeIds, edgeIds: nextList });
      }
    },
    [store, selectedNodeIds, selectedEdgeIds, onSelectionChange],
  );

  const isValidConnection = useCallback<IsValidConnection>(
    (connection) => {
      if (!connection.source || !connection.target) return false;
      const currentDoc = store.getState().document;
      return canConnectPorts(
        currentDoc,
        {
          source: connection.source,
          sourceHandle: connection.sourceHandle ?? "out",
          target: connection.target,
          targetHandle: connection.targetHandle ?? "in",
          kind: "data",
        },
        registry,
      ).valid;
    },
    [store, registry],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const currentDoc = store.getState().document;
      const sourceHandle = connection.sourceHandle ?? "out";
      const targetHandle = connection.targetHandle ?? "in";
      const validation = canConnectPorts(
        currentDoc,
        {
          source: connection.source,
          sourceHandle,
          target: connection.target,
          targetHandle,
          kind: "data",
        },
        registry,
      );
      if (!validation.valid) return;

      const order = currentDoc.edges.filter(
        (edge) => edge.target === connection.target,
      ).length;
      const edgeId = `edge-${connection.source}-${sourceHandle}-${connection.target}-${targetHandle}-${Date.now().toString(36)}`;
      store.getState().dispatch({
        type: "connectEdge",
        edge: {
          id: edgeId,
          source: connection.source,
          sourceHandle,
          target: connection.target,
          targetHandle,
          order,
          kind: "data",
        },
      });
    },
    [store, registry],
  );

  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromHandle || !state.fromNode) return;
      const from = state.fromHandle;

      if (state.toNode) {
        if (state.toNode.id === from.nodeId) return;
        if (!state.toHandle) {
          setNotice("请拖到高亮的端口上");
          return;
        }
        const fromIsSource = from.type === "source";
        const result = canConnectPorts(
          store.getState().document,
          {
            source: fromIsSource ? from.nodeId : state.toNode.id,
            sourceHandle: fromIsSource
              ? (from.id ?? "out")
              : (state.toHandle.id ?? "out"),
            target: fromIsSource ? state.toNode.id : from.nodeId,
            targetHandle: fromIsSource
              ? (state.toHandle.id ?? "in")
              : (from.id ?? "in"),
            kind: "data",
          },
          registry,
        );
        setNotice(describeConnectionFailure(result));
        return;
      }

      if (!registry) return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      if (!point) return;
      const def = registry.getNodeType(state.fromNode.type ?? "");
      const ports = from.type === "source" ? def?.outputs : def?.inputs;
      const dataType = ports?.find((p) => p.id === from.id)?.dataType;
      const rect = rootRef.current?.getBoundingClientRect();
      const rawX = point.clientX - (rect?.left ?? 0);
      const rawY = point.clientY - (rect?.top ?? 0);
      const hasBounds = Boolean(rect && rect.width > 0 && rect.height > 0);
      const clampedX =
        hasBounds && rect
          ? Math.min(Math.max(12, rawX), Math.max(12, rect.width - 190))
          : rawX;
      const clampedY =
        hasBounds && rect
          ? Math.min(Math.max(12, rawY), Math.max(12, rect.height - 240))
          : rawY;
      setContextMenu(null);
      setMenu({
        x: clampedX,
        y: clampedY,
        flow: screenToFlowPosition({ x: point.clientX, y: point.clientY }),
        fromNodeId: from.nodeId,
        fromHandleId: from.id ?? (from.type === "source" ? "out" : "in"),
        fromSide: from.type,
        items: listConnectableNodeTypes(registry, dataType, from.type),
      });
    },
    [store, registry, screenToFlowPosition],
  );

  const createFromMenu = useCallback(
    (item: ConnectableNodeType) => {
      if (!menu || !registry) return;
      const def = registry.getNodeType(item.type);
      if (!def) return;
      const size = def.defaultSize ?? { width: 280, height: 220 };
      const nodeId = `${item.type}-${Date.now().toString(36)}`;
      const fromIsSource = menu.fromSide === "source";
      const order = store
        .getState()
        .document.edges.filter(
          (edge) => edge.target === (fromIsSource ? nodeId : menu.fromNodeId),
        ).length;
      store.getState().dispatchBatch([
        {
          type: "addNode",
          node: {
            id: nodeId,
            type: item.type,
            position: {
              x: fromIsSource
                ? menu.flow.x + 24
                : menu.flow.x - size.width - 24,
              y: menu.flow.y - 40,
            },
            size,
            data: {
              ...(def.defaultData ? structuredClone(def.defaultData) : {}),
              label: def.label,
              status: "idle",
              expanded: false,
            },
          },
        },
        {
          type: "connectEdge",
          edge: {
            id: `edge-${nodeId}-${Date.now().toString(36)}`,
            source: fromIsSource ? menu.fromNodeId : nodeId,
            sourceHandle: fromIsSource ? menu.fromHandleId : item.portId,
            target: fromIsSource ? nodeId : menu.fromNodeId,
            targetHandle: fromIsSource ? item.portId : menu.fromHandleId,
            order,
            kind: "data",
          },
        },
      ]);
      setMenu(null);
    },
    [menu, registry, store],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isEditableElement(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "z" && !event.shiftKey) {
        event.preventDefault();
        store.getState().undo();
        return;
      }

      if (mod && ((key === "z" && event.shiftKey) || key === "y")) {
        event.preventDefault();
        store.getState().redo();
        return;
      }

      if (mod && key === "d" && !event.shiftKey && !event.altKey) {
        const currentDoc = store.getState().document;
        const activeSelectedIds =
          selectedNodeIds.length > 0
            ? selectedNodeIds
            : currentDoc.nodes
                .filter((node) => node.selected)
                .map((node) => node.id);
        const targetIds =
          activeSelectedIds.length > 0
            ? activeSelectedIds
            : focusedNodeId
              ? [focusedNodeId]
              : [];
        if (targetIds.length === 0) return;

        const targetSet = new Set(targetIds);
        const copies = currentDoc.nodes
          .filter((node) => targetSet.has(node.id))
          .map(buildDuplicateNode);
        if (copies.length === 0) return;

        event.preventDefault();
        store.getState().dispatchBatch(
          copies.map((node) => ({
            type: "addNode" as const,
            node,
          })),
        );
        const newIds = copies.map((node) => node.id);
        setSelectedNodeIds(newIds);
        setSelectedEdgeIds([]);
        const onlyNewId = newIds.length === 1 ? newIds[0] : undefined;
        store.getState().setFocusedNode(onlyNewId ?? null);
        onSelectionChange?.({ nodeIds: newIds, edgeIds: [] });
        return;
      }

      if (mod && key === "0") {
        event.preventDefault();
        void fitView({ padding: 0.16, duration: 200 });
        return;
      }

      if (!mod && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault();
        void fitView({ padding: 0.18, duration: 200 });
        return;
      }

      if (!mod && !event.altKey && !event.shiftKey && key === "e") {
        event.preventDefault();
        setEdgesVisible((prev) => !prev);
        return;
      }

      if (!mod && !event.altKey && !event.shiftKey && key === "g") {
        const currentDoc = store.getState().document;
        const activeSelectedIds =
          selectedNodeIds.length > 0
            ? selectedNodeIds
            : currentDoc.nodes
                .filter((node) => node.selected)
                .map((node) => node.id);
        const nodeById = new Map(
          currentDoc.nodes.map((node) => [node.id, node]),
        );
        const candidateIds = Array.from(new Set(activeSelectedIds)).filter(
          (id) => {
            const node = nodeById.get(id);
            return node !== undefined && node.type !== "group";
          },
        );
        if (candidateIds.length >= 2) {
          event.preventDefault();
          const groupId = createUniqueNodeId("group");
          store.getState().dispatch({
            type: "groupNodes",
            groupId,
            nodeIds: candidateIds,
            label: "分组",
          });
          setSelectedNodeIds([groupId]);
          setSelectedEdgeIds([]);
          store.getState().setFocusedNode(null);
          onSelectionChange?.({ nodeIds: [groupId], edgeIds: [] });
        }
        return;
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        if (selectedNodeIds.length > 0 || selectedEdgeIds.length > 0) {
          event.preventDefault();
          const commands = [
            ...selectedEdgeIds.map((edgeId) => ({
              type: "disconnectEdge" as const,
              edgeId,
            })),
            ...(selectedNodeIds.length > 0
              ? [{ type: "deleteNodes" as const, nodeIds: selectedNodeIds }]
              : []),
          ];
          store.getState().dispatchBatch(commands);
          setSelectedNodeIds([]);
          setSelectedEdgeIds([]);
          onSelectionChange?.({ nodeIds: [], edgeIds: [] });
        }
      }
    },
    [
      store,
      fitView,
      focusedNodeId,
      selectedNodeIds,
      selectedEdgeIds,
      onSelectionChange,
    ],
  );

  const focusedNode = useMemo(
    () =>
      focusedNodeId
        ? (nodes.find((node) => node.id === focusedNodeId) ?? null)
        : null,
    [nodes, focusedNodeId],
  );
  const isFocusedNodeExpanded = focusedNode
    ? (focusedNode.data.expanded ?? true)
    : false;

  const isAllNodesOffscreen = useMemo(() => {
    if (nodes.length === 0 || rootSize.width <= 0 || rootSize.height <= 0) {
      return false;
    }
    const visibleNodes = nodes.filter((node) => !node.hidden);
    if (visibleNodes.length === 0) return false;
    const { x, y, zoom: currentZoom } = viewport;
    if (currentZoom <= 0) return false;
    const viewMinX = -x / currentZoom;
    const viewMinY = -y / currentZoom;
    const viewMaxX = (rootSize.width - x) / currentZoom;
    const viewMaxY = (rootSize.height - y) / currentZoom;

    return !visibleNodes.some((node) => {
      const abs = getAbsolutePosition(nodes, node);
      const dims = measuredDimensions[node.id] ??
        node.size ?? { width: 280, height: 200 };
      return (
        abs.x + dims.width >= viewMinX &&
        abs.x <= viewMaxX &&
        abs.y + dims.height >= viewMinY &&
        abs.y <= viewMaxY
      );
    });
  }, [nodes, viewport, measuredDimensions, rootSize]);

  const handleQuickAddNode = useCallback(
    (type: string, position?: CanvasPosition) => {
      if (onAddNode) {
        if (position) {
          onAddNode(type, position);
        } else {
          onAddNode(type);
        }
        return;
      }
      const def = registry?.getNodeType(type);
      const fallback = FALLBACK_NODE_META[type];
      const size = def?.defaultSize ??
        fallback?.size ?? { width: 280, height: 220 };
      const currentDoc = store.getState().document;
      const nextPosition =
        position ??
        findOpenPosition(currentDoc, {
          width: size.width,
          height: size.height,
        });
      const nodeId = createUniqueNodeId(type);
      store.getState().dispatch({
        type: "addNode",
        node: {
          id: nodeId,
          type,
          position: nextPosition,
          size,
          data: {
            ...(def?.defaultData ? structuredClone(def.defaultData) : {}),
            label: def?.label ?? fallback?.label ?? type,
            status: "idle",
            expanded: false,
          },
        },
      });
      store.getState().setFocusedNode(nodeId);
    },
    [onAddNode, registry, store],
  );

  const handleArrange = useCallback(
    (direction: "LR" | "TB") => {
      const currentDoc = store.getState().document;
      const positions = computeDagreLayout(currentDoc, { direction });
      if (positions.length > 0) {
        store.getState().dispatch({ type: "arrangeNodes", positions });
      }
    },
    [store],
  );

  const handleApplyTemplate = useCallback(
    (templateId: string, position?: CanvasPosition) => {
      instantiateCanvasTemplate(store, templateId, position);
      const runFitView = () => {
        void fitView({ padding: 0.16, duration: 200 });
      };
      if (typeof window !== "undefined" && window.requestAnimationFrame) {
        window.requestAnimationFrame(runFitView);
      } else {
        runFitView();
      }
    },
    [store, fitView],
  );

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | ReactMouseEvent) => {
      event.preventDefault();
      setMenu(null);
      const rect = rootRef.current?.getBoundingClientRect();
      const rawX = event.clientX - (rect?.left ?? 0);
      const rawY = event.clientY - (rect?.top ?? 0);
      const hasBounds = Boolean(rect && rect.width > 0 && rect.height > 0);
      const clampedX =
        hasBounds && rect
          ? Math.min(Math.max(12, rawX), Math.max(12, rect.width - 216))
          : rawX;
      const clampedY =
        hasBounds && rect
          ? Math.min(Math.max(12, rawY), Math.max(12, rect.height - 320))
          : rawY;
      setContextMenu({
        x: clampedX,
        y: clampedY,
        flow: screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      });
    },
    [screenToFlowPosition],
  );

  const handleToggleFocusedExpand = useCallback(() => {
    if (!focusedNode) return;
    store.getState().dispatch({
      type: "updateNode",
      nodeId: focusedNode.id,
      patch: { expanded: !isFocusedNodeExpanded },
    });
  }, [focusedNode, isFocusedNodeExpanded, store]);

  const handleChangeFocusedColor = useCallback(
    (cardColor: CardColorId) => {
      if (!focusedNode) return;
      store.getState().dispatch({
        type: "updateNode",
        nodeId: focusedNode.id,
        patch: { params: { cardColor } },
      });
    },
    [focusedNode, store],
  );

  const handleDuplicateFocused = useCallback(() => {
    if (!focusedNode) return;
    const copy = buildDuplicateNode(focusedNode);
    store.getState().dispatch({
      type: "addNode",
      node: copy,
    });
    store.getState().setFocusedNode(copy.id);
  }, [focusedNode, store]);

  const handleDeleteFocused = useCallback(() => {
    if (!focusedNode) return;
    store.getState().dispatch({
      type: "deleteNodes",
      nodeIds: [focusedNode.id],
    });
    if (selectedNodeIds.includes(focusedNode.id)) {
      const nextList = selectedNodeIds.filter((id) => id !== focusedNode.id);
      setSelectedNodeIds(nextList);
      onSelectionChange?.({ nodeIds: nextList, edgeIds: selectedEdgeIds });
    }
  }, [focusedNode, store, selectedNodeIds, selectedEdgeIds, onSelectionChange]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="application"
      aria-label="KenFutCanvas"
      data-testid="kenfut-canvas-root"
      data-lod={lod}
      data-hd-scale={hdScale > 1 ? String(hdScale) : undefined}
      data-edges-hidden={!edgesVisible ? "true" : "false"}
      {...(resolvedTheme.dataTheme
        ? { "data-kfc-theme": resolvedTheme.dataTheme }
        : {})}
      {...(resolvedTheme.isHostLinked
        ? { "data-kfc-host-linked": "true" }
        : {})}
      {...(resolvedTheme.surface
        ? { "data-kfc-surface": resolvedTheme.surface }
        : {})}
      style={rootThemeStyle}
      className={className ? `kfc-canvas-root ${className}` : "kfc-canvas-root"}
      onKeyDown={onKeyDown}
    >
      <CanvasHdScaleContext.Provider value={hdScale}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={mergedNodeTypes}
          edgeTypes={mergedEdgeTypes}
          defaultViewport={initialViewportRef.current}
          onViewportChange={handleViewportChange}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_event, node) => {
            setContextMenu(null);
            store.getState().setFocusedNode(node.id);
          }}
          onPaneClick={() => {
            setMenu(null);
            setContextMenu(null);
            store.getState().setFocusedNode(null);
            rootRef.current?.focus({ preventScroll: true });
          }}
          onPaneContextMenu={handlePaneContextMenu}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          isValidConnection={isValidConnection}
          onlyRenderVisibleElements={
            onlyRenderVisibleElements ??
            (typeof navigator === "undefined" ||
              !/jsdom/i.test(navigator.userAgent))
          }
          deleteKeyCode={null}
          fitView={false}
          proOptions={{ hideAttribution: true }}
          minZoom={0.1}
          maxZoom={2.5}
        >
          {showBackground ? (
            <Background
              variant={
                resolvedTheme.grid === "lines"
                  ? BackgroundVariant.Lines
                  : BackgroundVariant.Dots
              }
              gap={resolvedTheme.gridGap}
              size={1.2}
              lineWidth={1}
              color="var(--kfc-grid)"
            />
          ) : null}
          {showControls ? (
            <ViewBar
              zoom={zoom}
              showMiniMap={showMiniMap}
              edgesVisible={edgesVisible}
              onToggleEdgesVisible={() =>
                setEdgesVisible((visible) => !visible)
              }
              theme={resolvedTheme.dataTheme}
              onThemeChange={onThemeChange}
              hostTheme={hostTheme}
              followHostTheme={resolvedTheme.isHostLinked}
              onFollowHostThemeChange={onFollowHostThemeChange}
            />
          ) : null}
          {children}
        </ReactFlow>
      </CanvasHdScaleContext.Provider>
      {nodes.length === 0 ? (
        <div className="kfc-empty-starter nodrag nopan nowheel">
          <fieldset
            data-testid="kfc-empty-quickbar"
            className="kfc-empty-quickbar"
            aria-label="快速开始创建节点"
          >
            {EMPTY_QUICKBAR_ITEMS.map((item) => {
              const ItemIcon = item.icon;
              return (
                <button
                  key={item.type}
                  type="button"
                  className="kfc-empty-quickbar__btn"
                  onClick={() => handleQuickAddNode(item.type)}
                >
                  <ItemIcon size={14} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </fieldset>
          <fieldset
            data-testid="kfc-empty-templates"
            className="kfc-empty-templates"
            aria-label="从模板开始"
          >
            <span className="kfc-empty-templates__label">
              <LayoutTemplate size={13} />
              <span>从模板开始</span>
            </span>
            {BUILTIN_CANVAS_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="kfc-empty-templates__btn"
                title={tpl.summary}
                onClick={() => handleApplyTemplate(tpl.id)}
              >
                <span>{tpl.name}</span>
              </button>
            ))}
          </fieldset>
        </div>
      ) : null}
      {isAllNodesOffscreen ? (
        <button
          type="button"
          data-testid="kfc-offscreen-return"
          data-glass-host={props.renderGlassChrome ? "" : undefined}
          className="kfc-offscreen-return nodrag nopan nowheel"
          onClick={() => void fitView({ padding: 0.16, duration: 220 })}
        >
          {props.renderGlassChrome?.({
            surface: "hybrid",
            floating: true,
            swell: true,
            pull: true,
          })}
          <Compass size={14} />
          <span>当前视窗没有节点 · 返回节点</span>
        </button>
      ) : null}
      {focusedNode ? (
        <NodeFloatingBar
          node={focusedNode}
          registry={registry}
          isExpanded={isFocusedNodeExpanded}
          onToggleExpand={handleToggleFocusedExpand}
          onChangeCardColor={handleChangeFocusedColor}
          onDuplicate={handleDuplicateFocused}
          onDelete={handleDeleteFocused}
          onSendToChat={onSendToChat}
        />
      ) : null}
      {showFloatingDock &&
      focusedNode &&
      supportsInspectorDock(focusedNode.type) ? (
        <NodeInspectorDock
          key={focusedNode.id}
          node={focusedNode}
          nodes={nodes}
          edges={edges}
          store={store}
          registry={registry}
          adapter={adapter}
          isExpanded={isFocusedNodeExpanded}
          onToggleExpand={handleToggleFocusedExpand}
          onNotice={setNotice}
        />
      ) : null}
      {notice ? (
        <div role="status" className="kfc-notice">
          {notice}
        </div>
      ) : null}
      {contextMenu ? (
        <CanvasContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          flow={contextMenu.flow}
          canUndo={canUndo}
          canRedo={canRedo}
          onAddNode={handleQuickAddNode}
          onApplyTemplate={handleApplyTemplate}
          onArrange={handleArrange}
          onUndo={() => void store.getState().undo()}
          onRedo={() => void store.getState().redo()}
          onFitView={() => void fitView({ padding: 0.16, duration: 200 })}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
      {menu && registry ? (
        <ConnectMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          registry={registry}
          onPick={createFromMenu}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

export function KenFutCanvas(props: KenFutCanvasProps) {
  const contextValue = useMemo(
    () => ({
      store: props.store,
      ...(props.registry ? { registry: props.registry } : {}),
      ...(props.adapter ? { adapter: props.adapter } : {}),
      ...(props.renderGlassChrome
        ? { renderGlassChrome: props.renderGlassChrome }
        : {}),
      ...(props.renderSelect ? { renderSelect: props.renderSelect } : {}),
    }),
    [
      props.store,
      props.registry,
      props.adapter,
      props.renderGlassChrome,
      props.renderSelect,
    ],
  );

  return (
    <CanvasEngineContext.Provider value={contextValue}>
      <ReactFlowProvider>
        <KenFutCanvasInner {...props} />
      </ReactFlowProvider>
    </CanvasEngineContext.Provider>
  );
}
