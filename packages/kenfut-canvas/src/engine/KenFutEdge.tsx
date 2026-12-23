import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
} from "@xyflow/react";
import { X } from "lucide-react";
import {
  memo,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { CanvasEdgeKind, PortDataType } from "../schema/index.js";
import { useCanvasEngine } from "./context.js";

export interface KenFutEdgeData extends Record<string, unknown> {
  order?: number;
  kind?: CanvasEdgeKind;
  dataType?: PortDataType;
  /** 多参考输入序号（1-based，对应提示词中的 {{ref N}}） */
  refIndex?: number;
  /** 上游源节点是否正在运行或排队 */
  sourceRunning?: boolean;
}

export type KenFutFlowEdge = Edge<KenFutEdgeData, "kenfut">;

export const KenFutEdge = memo(function KenFutEdge(
  props: EdgeProps<KenFutFlowEdge>,
) {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    selected,
    markerEnd,
    style,
    label,
    data,
  } = props;

  const { store } = useCanvasEngine();
  const [hovered, setHovered] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearLeaveTimer, [clearLeaveTimer]);

  const handleEnter = useCallback(() => {
    clearLeaveTimer();
    setHovered(true);
  }, [clearLeaveTimer]);

  const handleLeave = useCallback(() => {
    clearLeaveTimer();
    // 略微延迟关闭，避免指针从连线路径移向中点断开按钮时闪烁。
    leaveTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      leaveTimerRef.current = null;
    }, 100);
  }, [clearLeaveTimer]);

  const handleDelete = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      event.preventDefault();
      // schema 仅提供单边断开命令 disconnectEdge，直接复用既有指令。
      store.getState().dispatch({
        type: "disconnectEdge",
        edgeId: id,
      });
    },
    [store, id],
  );

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const labelText =
    typeof label === "string" && label.trim().length > 0 ? label : undefined;
  const refIndex =
    typeof data?.refIndex === "number" && data.refIndex >= 1
      ? data.refIndex
      : undefined;
  const sourceRunning = Boolean(data?.sourceRunning);
  const showDelete = Boolean(selected || hovered);
  const showOverlay =
    labelText !== undefined || refIndex !== undefined || showDelete;

  const pathClassName = [
    "kfc-edge__path",
    sourceRunning ? "kfc-edge--streaming" : "",
    selected ? "kfc-edge--selected" : "",
    hovered ? "kfc-edge--hovered" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={pathClassName}
        interactionWidth={0}
        {...(markerEnd !== undefined ? { markerEnd } : {})}
        {...(style !== undefined ? { style } : {})}
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 透明路径仅作为连线悬停显隐热区，操作由中点按钮与 Delete 键承担 */}
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={20}
        className="react-flow__edge-interaction kfc-edge__hit"
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
      />
      {showOverlay ? (
        <EdgeLabelRenderer>
          <fieldset
            aria-label="连线操作"
            className="nodrag nopan kfc-edge-label"
            data-testid={`kfc-edge-label-${id}`}
            data-active={showDelete ? "true" : "false"}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
            onMouseEnter={handleEnter}
            onMouseLeave={handleLeave}
          >
            {refIndex !== undefined ? (
              <span
                className="kfc-edge-ref"
                title={`引用编号 {{ref ${refIndex}}}`}
              >
                #{refIndex}
              </span>
            ) : null}
            {labelText !== undefined ? (
              <span className="kfc-edge-label">{labelText}</span>
            ) : null}
            {showDelete ? (
              <button
                type="button"
                className="nodrag nopan kfc-edge-delete"
                aria-label="删除连线"
                title="断开连线"
                onClick={handleDelete}
              >
                <X size={11} aria-hidden="true" />
              </button>
            ) : null}
          </fieldset>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});
