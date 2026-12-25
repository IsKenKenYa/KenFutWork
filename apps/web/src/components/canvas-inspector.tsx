"use client";

import type { CanvasNode, CanvasStoreApi } from "@kenfut/canvas";
import { Eye, EyeOff, FolderOpen, Layers, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button, GlassGroup, useLiquidGlassRuntime } from "@/components/ui";
import {
  CanvasFilesPanel,
  type CanvasFilesPanelProps,
} from "./canvas-files-panel";

function NodeLayersPanel({
  store,
  selectedNodeIds,
  active,
}: {
  store: CanvasStoreApi | null;
  selectedNodeIds?: readonly string[];
  active: boolean;
}) {
  const [nodes, setNodes] = useState<CanvasNode[]>([]);

  useEffect(() => {
    if (!active || !store) return;
    const sync = () => {
      setNodes(store.getState().document.nodes);
    };
    sync();
    return store.subscribe((state, prev) => {
      if (state.document.nodes !== prev.document.nodes) {
        setNodes(state.document.nodes);
      }
    });
  }, [active, store]);

  if (!active) return null;

  const selectedSet = new Set(selectedNodeIds ?? []);

  if (nodes.length === 0) {
    return (
      <p className="px-4 py-8 text-center text-sm text-muted-foreground">
        暂无节点
      </p>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-2 pb-4">
      <div className="flex flex-col gap-1">
        {nodes.map((node) => {
          const isSelected = selectedSet.has(node.id) || Boolean(node.selected);
          const title =
            typeof node.data.label === "string" && node.data.label
              ? node.data.label
              : node.type;
          return (
            <div
              key={node.id}
              className={`flex items-center justify-between gap-2 rounded-[var(--kfc-radius-sm)] px-2 py-1.5 text-xs transition-colors ${
                isSelected
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-accent/60"
              }`}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                onClick={() => {
                  if (!store) return;
                  const all = store.getState().document.nodes;
                  store.getState().dispatchBatch(
                    all.map((item) => ({
                      type: "updateNode" as const,
                      nodeId: item.id,
                      patch: { selected: item.id === node.id },
                    })),
                  );
                }}
              >
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {node.type}
                </span>
                <span className="truncate">{title}</span>
              </button>
              <button
                type="button"
                aria-label={node.hidden ? "显示节点" : "隐藏节点"}
                className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => {
                  store?.getState().dispatch({
                    type: "updateNode",
                    nodeId: node.id,
                    patch: { hidden: !node.hidden },
                  });
                }}
              >
                {node.hidden ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface CanvasInspectorProps
  extends Omit<CanvasFilesPanelProps, "active"> {
  /** 可选顶部工具栏右侧插槽：传入时将触发胶囊挂载到统一无碰撞顶栏。 */
  triggerContainer?: HTMLElement | null | undefined;
}

/** 画布自己的图层与素材控件；与会话状态无关。 */
export function CanvasInspector({
  triggerContainer,
  ...props
}: CanvasInspectorProps) {
  const { active: liquidGlassActive } = useLiquidGlassRuntime();
  const [tab, setTab] = useState<"layers" | "files" | null>(null);
  // 首次点开前不挂载隐藏的图层与素材面板，减少画布初始渲染开销；打开后保持挂载避免切换抖动。
  const [hasOpened, setHasOpened] = useState(false);
  const toggleTab = (next: "layers" | "files") => {
    setHasOpened(true);
    setTab((current) => (current === next ? null : next));
  };

  const triggerBar = (
    <GlassGroup
      aria-label="画布检查器"
      className={
        liquidGlassActive
          ? "h-9 shrink-0 gap-0.5 px-1"
          : "h-8 shrink-0 gap-0.5 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] border-[length:var(--kfc-border-width,1px)] border-border bg-card p-0.5 text-foreground shadow-[var(--kfc-shadow-float)]"
      }
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="图层"
        aria-pressed={tab === "layers"}
        aria-controls="canvas-inspector"
        className={
          liquidGlassActive
            ? "size-7 rounded-full text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--kf-selected)] aria-pressed:text-foreground"
            : "size-7 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
        }
        onClick={() => toggleTab("layers")}
      >
        <Layers className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="素材"
        aria-pressed={tab === "files"}
        aria-controls="canvas-inspector"
        className={
          liquidGlassActive
            ? "size-7 rounded-full text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--kf-selected)] aria-pressed:text-foreground"
            : "size-7 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
        }
        onClick={() => toggleTab("files")}
      >
        <FolderOpen className="size-4" />
      </Button>
      {tab && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="收起"
          className={
            liquidGlassActive
              ? "size-7 rounded-full text-muted-foreground hover:text-foreground"
              : "size-7 rounded-[var(--kfc-chrome-radius,var(--kfc-radius))] text-muted-foreground hover:bg-accent hover:text-foreground"
          }
          onClick={() => setTab(null)}
        >
          <X className="size-4" />
        </Button>
      )}
    </GlassGroup>
  );

  return (
    <>
      {triggerContainer ? (
        createPortal(triggerBar, triggerContainer)
      ) : (
        <div className="absolute top-2.5 right-3 z-20">{triggerBar}</div>
      )}
      {hasOpened ? (
        <aside
          id="canvas-inspector"
          aria-label={tab === "layers" ? "图层" : "素材"}
          hidden={tab === null}
          inert={tab === null}
          className="absolute inset-y-0 right-0 z-10 flex w-72 max-w-[80vw] flex-col border-l-[length:var(--kfc-border-width,1px)] border-border bg-card pt-[var(--kfc-host-floating-bar-top,56px)] text-foreground shadow-[var(--kfc-shadow-float)] [&[hidden]]:hidden"
        >
          <div
            hidden={tab !== "layers"}
            inert={tab !== "layers"}
            className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden"
          >
            <NodeLayersPanel
              store={props.store}
              {...(props.selectedNodeIds
                ? { selectedNodeIds: props.selectedNodeIds }
                : {})}
              active={tab === "layers"}
            />
          </div>
          <div
            hidden={tab !== "files"}
            inert={tab !== "files"}
            className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden"
          >
            <CanvasFilesPanel {...props} active={tab === "files"} />
          </div>
        </aside>
      ) : null}
    </>
  );
}
