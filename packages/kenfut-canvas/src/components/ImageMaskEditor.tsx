import type Konva from "konva";
import {
  ArrowUpRight,
  Eraser,
  Paintbrush,
  Plus,
  Tag,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Arrow,
  Circle,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Stage,
  Text,
} from "react-konva";
import {
  type AnnotateTool,
  type ArrowAnnotation,
  exportAnnotatedPngDataUrl,
  exportMaskPngDataUrl,
  has2dCanvasSupport,
  type ImageEditorMode,
  type MaskStroke,
  type NumberedCallout,
  type TextAnnotation,
} from "./mask-export.js";

export {
  type AnnotateTool,
  type ArrowAnnotation,
  exportAnnotatedPngDataUrl,
  exportMaskPngDataUrl,
  type ImageEditorMode,
  type MaskStroke,
  type NumberedCallout,
  type TextAnnotation,
};

export interface ImageMaskEditorSavePayload {
  mode: ImageEditorMode;
  maskDataUrl?: string;
  annotatedDataUrl?: string;
  strokes: MaskStroke[];
  callouts: NumberedCallout[];
  arrows: ArrowAnnotation[];
  textLabels: TextAnnotation[];
  deriveEditNode?: boolean;
}

export interface ImageMaskEditorProps {
  open: boolean;
  imageUrl?: string;
  width?: number;
  height?: number;
  initialMode?: ImageEditorMode;
  initialStrokes?: MaskStroke[];
  initialCallouts?: NumberedCallout[];
  initialArrows?: ArrowAnnotation[];
  initialTextLabels?: TextAnnotation[];
  onClose: () => void;
  onSave: (payload: ImageMaskEditorSavePayload) => void | Promise<void>;
}

export function ImageMaskEditor(props: ImageMaskEditorProps) {
  const {
    open,
    imageUrl,
    width = 512,
    height = 384,
    initialMode = "mask",
    initialStrokes = [],
    initialCallouts = [],
    initialArrows = [],
    initialTextLabels = [],
    onClose,
    onSave,
  } = props;

  const [mode, setMode] = useState<ImageEditorMode>(initialMode);
  const [brushMode, setBrushMode] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState<number>(24);
  const [annotateTool, setAnnotateTool] = useState<AnnotateTool>("callout");
  const [strokes, setStrokes] = useState<MaskStroke[]>(initialStrokes);
  const [callouts, setCallouts] = useState<NumberedCallout[]>(initialCallouts);
  const [arrows, setArrows] = useState<ArrowAnnotation[]>(initialArrows);
  const [textLabels, setTextLabels] =
    useState<TextAnnotation[]>(initialTextLabels);
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasSupported = useMemo(() => has2dCanvasSupport(), []);

  const stageRef = useRef<Konva.Stage | null>(null);
  const maskLayerRef = useRef<Konva.Layer | null>(null);
  const drawingRef = useRef(false);
  const arrowDrawingRef = useRef(false);
  const prevOpenRef = useRef(open);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    setStrokes(initialStrokes);
    setCallouts(initialCallouts);
    setArrows(initialArrows);
    setTextLabels(initialTextLabels);
  }, [open, initialStrokes, initialCallouts, initialArrows, initialTextLabels]);

  useEffect(() => {
    if (!open || !imageUrl || typeof Image === "undefined") {
      setBgImage(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => setBgImage(img);
    img.src = imageUrl;
  }, [open, imageUrl]);

  if (!open) return null;

  const handlePointerDown = () => {
    const pos = stageRef.current?.getPointerPosition();
    if (!pos) return;
    if (mode === "mask") {
      drawingRef.current = true;
      setStrokes((prev) => [
        ...prev,
        {
          id: `stroke-${Date.now().toString(36)}-${prev.length}`,
          mode: brushMode,
          points: [pos.x, pos.y],
          strokeWidth: brushSize,
        },
      ]);
      return;
    }

    if (annotateTool === "callout") {
      const nextIndex = callouts.length + 1;
      setCallouts((prev) => [
        ...prev,
        {
          index: nextIndex,
          x: Math.round(pos.x),
          y: Math.round(pos.y),
          width: 96,
          height: 64,
          note: `标注 ${nextIndex}`,
        },
      ]);
    } else if (annotateTool === "arrow") {
      arrowDrawingRef.current = true;
      const x = Math.round(pos.x);
      const y = Math.round(pos.y);
      setArrows((prev) => [
        ...prev,
        {
          id: `arrow-${Date.now().toString(36)}-${prev.length}`,
          x1: x,
          y1: y,
          x2: x + 48,
          y2: y + 24,
        },
      ]);
    } else if (annotateTool === "text") {
      const nextNum = textLabels.length + 1;
      setTextLabels((prev) => [
        ...prev,
        {
          id: `text-${Date.now().toString(36)}-${prev.length}`,
          x: Math.round(pos.x),
          y: Math.round(pos.y),
          text: `标签 ${nextNum}`,
        },
      ]);
    }
  };

  const handlePointerMove = () => {
    const pos = stageRef.current?.getPointerPosition();
    if (!pos) return;
    if (mode === "mask" && drawingRef.current) {
      setStrokes((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        if (!last) return prev;
        const updated: MaskStroke = {
          ...last,
          points: [...last.points, pos.x, pos.y],
        };
        return [...prev.slice(0, -1), updated];
      });
      return;
    }
    if (mode === "annotate" && arrowDrawingRef.current) {
      setArrows((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        if (!last) return prev;
        return [
          ...prev.slice(0, -1),
          { ...last, x2: Math.round(pos.x), y2: Math.round(pos.y) },
        ];
      });
    }
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
    arrowDrawingRef.current = false;
  };

  const handleAddAnnotation = () => {
    if (annotateTool === "arrow") {
      const offset = arrows.length * 28;
      setArrows((prev) => [
        ...prev,
        {
          id: `arrow-${Date.now().toString(36)}-${prev.length}`,
          x1: 48 + offset,
          y1: 56 + offset,
          x2: 140 + offset,
          y2: 96 + offset,
        },
      ]);
      return;
    }
    if (annotateTool === "text") {
      const nextNum = textLabels.length + 1;
      setTextLabels((prev) => [
        ...prev,
        {
          id: `text-${Date.now().toString(36)}-${prev.length}`,
          x: 48 + ((nextNum - 1) % 4) * 80,
          y: 48 + Math.floor((nextNum - 1) / 4) * 40,
          text: `标签 ${nextNum}`,
        },
      ]);
      return;
    }
    const nextIndex = callouts.length + 1;
    setCallouts((prev) => [
      ...prev,
      {
        index: nextIndex,
        x: 40 + ((nextIndex - 1) % 4) * 90,
        y: 40 + Math.floor((nextIndex - 1) / 4) * 80,
        width: 96,
        height: 64,
        note: `区域 ${nextIndex}`,
      },
    ]);
  };

  const handleUndo = () => {
    if (mode === "mask") {
      setStrokes((prev) => prev.slice(0, -1));
      return;
    }
    if (annotateTool === "arrow" && arrows.length > 0) {
      setArrows((prev) => prev.slice(0, -1));
      return;
    }
    if (annotateTool === "text" && textLabels.length > 0) {
      setTextLabels((prev) => prev.slice(0, -1));
      return;
    }
    if (callouts.length > 0) {
      setCallouts((prev) => prev.slice(0, -1));
    } else if (arrows.length > 0) {
      setArrows((prev) => prev.slice(0, -1));
    } else if (textLabels.length > 0) {
      setTextLabels((prev) => prev.slice(0, -1));
    }
  };

  const handleConfirm = async (deriveEditNode: boolean) => {
    setSaving(true);
    try {
      const maskDataUrl = exportMaskPngDataUrl({
        width,
        height,
        strokes,
        maskLayer: maskLayerRef.current,
        bgImage,
      });
      const hasAnnotations =
        mode === "annotate" ||
        callouts.length > 0 ||
        arrows.length > 0 ||
        textLabels.length > 0;
      const annotatedDataUrl = hasAnnotations
        ? exportAnnotatedPngDataUrl({
            width,
            height,
            bgImage,
            ...(imageUrl ? { imageUrl } : {}),
            callouts,
            arrows,
            textLabels,
            stage: mode === "annotate" ? stageRef.current : null,
          })
        : undefined;

      await onSave({
        mode,
        maskDataUrl,
        ...(annotatedDataUrl ? { annotatedDataUrl } : {}),
        strokes,
        callouts,
        arrows,
        textLabels,
        deriveEditNode,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="kfc-modal-backdrop nodrag"
      data-testid="image-mask-editor-modal"
      role="dialog"
      aria-label="局部蒙版与标注"
    >
      <div className="kfc-modal">
        <div className="kfc-modal__header">
          <strong>局部蒙版与标注</strong>
          <div className="kfc-modal__tabs">
            <button
              type="button"
              className={
                mode === "mask" ? "kfc-btn kfc-btn--active" : "kfc-btn"
              }
              onClick={() => setMode("mask")}
            >
              <Paintbrush size={12} /> 局部蒙版
            </button>
            <button
              type="button"
              className={
                mode === "annotate" ? "kfc-btn kfc-btn--active" : "kfc-btn"
              }
              onClick={() => setMode("annotate")}
            >
              <Tag size={12} /> 编号标注
            </button>
          </div>
          <button
            type="button"
            className="kfc-btn kfc-btn--ghost"
            aria-label="关闭编辑器"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <div className="kfc-modal__toolbar">
          {mode === "mask" ? (
            <>
              <button
                type="button"
                className={
                  brushMode === "brush" ? "kfc-btn kfc-btn--active" : "kfc-btn"
                }
                onClick={() => setBrushMode("brush")}
              >
                <Paintbrush size={12} /> 画笔
              </button>
              <button
                type="button"
                className={
                  brushMode === "eraser" ? "kfc-btn kfc-btn--active" : "kfc-btn"
                }
                onClick={() => setBrushMode("eraser")}
              >
                <Eraser size={12} /> 橡皮
              </button>
              <label className="kfc-inline-field">
                <span>粗细</span>
                <input
                  type="range"
                  min={6}
                  max={64}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                />
              </label>
            </>
          ) : (
            <>
              <button
                type="button"
                className={
                  annotateTool === "callout"
                    ? "kfc-btn kfc-btn--active"
                    : "kfc-btn"
                }
                onClick={() => setAnnotateTool("callout")}
              >
                <Tag size={12} /> 框选
              </button>
              <button
                type="button"
                className={
                  annotateTool === "arrow"
                    ? "kfc-btn kfc-btn--active"
                    : "kfc-btn"
                }
                onClick={() => setAnnotateTool("arrow")}
              >
                <ArrowUpRight size={12} /> 箭头
              </button>
              <button
                type="button"
                className={
                  annotateTool === "text"
                    ? "kfc-btn kfc-btn--active"
                    : "kfc-btn"
                }
                onClick={() => setAnnotateTool("text")}
              >
                <Type size={12} /> 文字
              </button>
              <button
                type="button"
                className="kfc-btn"
                onClick={handleAddAnnotation}
              >
                <Plus size={12} /> 添加标注
              </button>
            </>
          )}

          <button type="button" className="kfc-btn" onClick={handleUndo}>
            <Undo2 size={12} /> 撤销
          </button>
          <button
            type="button"
            className="kfc-btn"
            onClick={() => {
              setStrokes([]);
              setCallouts([]);
              setArrows([]);
              setTextLabels([]);
            }}
          >
            清空
          </button>
        </div>

        <div className="kfc-modal__stage">
          {canvasSupported ? (
            <Stage
              ref={stageRef}
              width={width}
              height={height}
              onMouseDown={handlePointerDown}
              onMouseMove={handlePointerMove}
              onMouseUp={handlePointerUp}
            >
              <Layer>
                {bgImage ? (
                  <KonvaImage image={bgImage} width={width} height={height} />
                ) : (
                  <Rect width={width} height={height} fill="#0f172a" />
                )}
              </Layer>
              <Layer ref={maskLayerRef} visible={mode === "mask"}>
                {strokes.map((stroke) => (
                  <Line
                    key={stroke.id}
                    points={stroke.points}
                    stroke="#ffffff"
                    strokeWidth={stroke.strokeWidth}
                    tension={0.4}
                    lineCap="round"
                    lineJoin="round"
                    opacity={0.7}
                    globalCompositeOperation={
                      stroke.mode === "eraser"
                        ? "destination-out"
                        : "source-over"
                    }
                  />
                ))}
              </Layer>
              <Layer visible={mode === "annotate"}>
                {callouts.map((callout) => (
                  <Rect
                    key={`box-${callout.index}`}
                    x={callout.x}
                    y={callout.y}
                    width={callout.width}
                    height={callout.height}
                    stroke="#f59e0b"
                    strokeWidth={2}
                  />
                ))}
                {callouts.map((callout) => (
                  <Circle
                    key={`badge-${callout.index}`}
                    x={callout.x}
                    y={callout.y}
                    radius={12}
                    fill="#f59e0b"
                  />
                ))}
                {callouts.map((callout) => (
                  <Text
                    key={`label-${callout.index}`}
                    x={callout.x - 6}
                    y={callout.y - 6}
                    text={`[${callout.index}]`}
                    fontSize={11}
                    fill="#0f172a"
                  />
                ))}
                {arrows.map((arrow) => (
                  <Arrow
                    key={arrow.id}
                    points={[arrow.x1, arrow.y1, arrow.x2, arrow.y2]}
                    stroke={arrow.color ?? "#38bdf8"}
                    fill={arrow.color ?? "#38bdf8"}
                    strokeWidth={3}
                    pointerLength={10}
                    pointerWidth={8}
                  />
                ))}
                {textLabels.map((item) => (
                  <Text
                    key={item.id}
                    x={item.x}
                    y={item.y}
                    text={item.text}
                    fontSize={14}
                    fontStyle="bold"
                    fill={item.color ?? "#f8fafc"}
                  />
                ))}
              </Layer>
            </Stage>
          ) : (
            <svg
              data-testid="mask-svg-fallback"
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label="遮罩预览画布"
            >
              <rect width={width} height={height} fill="#0f172a" />
              {callouts.map((callout) => (
                <g key={`svg-callout-${callout.index}`}>
                  <rect
                    x={callout.x}
                    y={callout.y}
                    width={callout.width}
                    height={callout.height}
                    stroke="#f59e0b"
                    strokeWidth={2}
                    fill="none"
                  />
                  <circle cx={callout.x} cy={callout.y} r={12} fill="#f59e0b" />
                  <text
                    x={callout.x - 6}
                    y={callout.y + 4}
                    fontSize={11}
                    fill="#0f172a"
                  >
                    {`[${callout.index}]`}
                  </text>
                </g>
              ))}
              {arrows.map((arrow) => (
                <line
                  key={`svg-arrow-${arrow.id}`}
                  x1={arrow.x1}
                  y1={arrow.y1}
                  x2={arrow.x2}
                  y2={arrow.y2}
                  stroke={arrow.color ?? "#38bdf8"}
                  strokeWidth={3}
                />
              ))}
              {textLabels.map((item) => (
                <text
                  key={`svg-text-${item.id}`}
                  x={item.x}
                  y={item.y}
                  fontSize={14}
                  fontWeight="bold"
                  fill={item.color ?? "#f8fafc"}
                >
                  {item.text}
                </text>
              ))}
            </svg>
          )}
        </div>

        {callouts.length > 0 || textLabels.length > 0 ? (
          <div className="kfc-callout-list">
            {callouts.map((callout, idx) => (
              <div key={callout.index} className="kfc-callout-item">
                <span>{`[${callout.index}]`}</span>
                <input
                  type="text"
                  value={callout.note}
                  aria-label={`标注说明 ${callout.index}`}
                  onChange={(e) => {
                    const nextNote = e.target.value;
                    setCallouts((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, note: nextNote } : item,
                      ),
                    );
                  }}
                />
              </div>
            ))}
            {textLabels.map((item, idx) => (
              <div key={item.id} className="kfc-callout-item">
                <span>文字</span>
                <input
                  type="text"
                  value={item.text}
                  aria-label={`文字标注 ${idx + 1}`}
                  onChange={(e) => {
                    const nextText = e.target.value;
                    setTextLabels((prev) =>
                      prev.map((entry, i) =>
                        i === idx ? { ...entry, text: nextText } : entry,
                      ),
                    );
                  }}
                />
              </div>
            ))}
          </div>
        ) : null}

        <div className="kfc-modal__footer">
          <button
            type="button"
            className="kfc-btn"
            disabled={saving}
            onClick={() => void handleConfirm(false)}
          >
            应用蒙版
          </button>
          <button
            type="button"
            className="kfc-btn kfc-btn--primary"
            disabled={saving}
            onClick={() => void handleConfirm(true)}
          >
            派生重绘
          </button>
        </div>
      </div>
    </div>
  );
}

const LazyEditor = lazy(() => Promise.resolve({ default: ImageMaskEditor }));

export function LazyImageMaskEditor(props: ImageMaskEditorProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={<div className="kfc-modal-loading">加载编辑器</div>}>
      <LazyEditor {...props} />
    </Suspense>
  );
}
