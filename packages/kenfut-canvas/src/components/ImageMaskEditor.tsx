import type Konva from "konva";
import {
  Eraser,
  Paintbrush,
  Plus,
  Scissors,
  Tag,
  Undo2,
  X,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Circle,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Stage,
  Text,
} from "react-konva";

function has2dCanvasSupport(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return (
      typeof canvas.getContext === "function" &&
      canvas.getContext("2d") !== null
    );
  } catch {
    return false;
  }
}

export interface MaskStroke {
  id: string;
  mode: "brush" | "eraser";
  points: number[];
  strokeWidth: number;
}

export interface NumberedCallout {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  note: string;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ImageEditorMode = "mask" | "annotate" | "crop";

export interface ImageMaskEditorSavePayload {
  mode: ImageEditorMode;
  maskDataUrl?: string;
  annotatedDataUrl?: string;
  strokes: MaskStroke[];
  callouts: NumberedCallout[];
  crop?: CropRect;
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
  initialCrop?: CropRect;
  onClose: () => void;
  onSave: (payload: ImageMaskEditorSavePayload) => void | Promise<void>;
}

export function exportMaskPngDataUrl(params: {
  width: number;
  height: number;
  strokes: MaskStroke[];
  stage?: Konva.Stage | null;
}): string {
  if (params.stage && typeof params.stage.toDataURL === "function") {
    try {
      const stageUrl = params.stage.toDataURL({ mimeType: "image/png" });
      if (stageUrl.startsWith("data:image/")) {
        return stageUrl;
      }
    } catch {
      // 无头浏览器若 Konva canvas 上下文不可用则转矢量导出路径。
    }
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = params.width;
    canvas.height = params.height;
    const ctx =
      typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (ctx) {
      ctx.clearRect(0, 0, params.width, params.height);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const stroke of params.strokes) {
        if (stroke.points.length < 2) continue;
        ctx.save();
        ctx.globalCompositeOperation =
          stroke.mode === "eraser" ? "destination-out" : "source-over";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = stroke.strokeWidth;
        ctx.beginPath();
        ctx.moveTo(stroke.points[0] ?? 0, stroke.points[1] ?? 0);
        for (let i = 2; i < stroke.points.length; i += 2) {
          ctx.lineTo(stroke.points[i] ?? 0, stroke.points[i + 1] ?? 0);
        }
        ctx.stroke();
        ctx.restore();
      }
      const dataUrl = canvas.toDataURL("image/png");
      if (dataUrl.startsWith("data:image/png")) {
        return dataUrl;
      }
    }
  }

  const paths = params.strokes
    .filter((stroke) => stroke.mode === "brush" && stroke.points.length >= 2)
    .map((stroke) => {
      const pairs: string[] = [];
      for (let i = 0; i < stroke.points.length; i += 2) {
        const px = stroke.points[i] ?? 0;
        const py = stroke.points[i + 1] ?? 0;
        pairs.push(`${i === 0 ? "M" : "L"}${px} ${py}`);
      }
      return `<path d="${pairs.join(" ")}" stroke="#ffffff" stroke-width="${stroke.strokeWidth}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${params.width}" height="${params.height}" viewBox="0 0 ${params.width} ${params.height}">${paths}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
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
    initialCrop,
    onClose,
    onSave,
  } = props;

  const [mode, setMode] = useState<ImageEditorMode>(initialMode);
  const [brushMode, setBrushMode] = useState<"brush" | "eraser">("brush");
  const [brushSize, setBrushSize] = useState<number>(24);
  const [strokes, setStrokes] = useState<MaskStroke[]>(initialStrokes);
  const [callouts, setCallouts] = useState<NumberedCallout[]>(initialCallouts);
  const [crop, setCrop] = useState<CropRect>(
    initialCrop ?? { x: 0, y: 0, width, height },
  );
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const canvasSupported = useMemo(() => has2dCanvasSupport(), []);

  const stageRef = useRef<Konva.Stage | null>(null);
  const drawingRef = useRef(false);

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
    } else if (mode === "annotate") {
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
    }
  };

  const handlePointerMove = () => {
    if (!drawingRef.current || mode !== "mask") return;
    const pos = stageRef.current?.getPointerPosition();
    if (!pos) return;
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
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const handleAddCallout = () => {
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
    } else if (mode === "annotate") {
      setCallouts((prev) => prev.slice(0, -1));
    }
  };

  const handleConfirm = async (deriveEditNode: boolean) => {
    setSaving(true);
    try {
      const maskDataUrl = exportMaskPngDataUrl({
        width,
        height,
        strokes,
        stage: stageRef.current,
      });
      await onSave({
        mode,
        maskDataUrl,
        ...(mode === "annotate" ? { annotatedDataUrl: maskDataUrl } : {}),
        strokes,
        callouts,
        ...(mode === "crop" ? { crop } : {}),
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
            <button
              type="button"
              className={
                mode === "crop" ? "kfc-btn kfc-btn--active" : "kfc-btn"
              }
              onClick={() => setMode("crop")}
            >
              <Scissors size={12} /> 裁切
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
          ) : null}

          {mode === "annotate" ? (
            <button
              type="button"
              className="kfc-btn"
              onClick={handleAddCallout}
            >
              <Plus size={12} /> 添加标注
            </button>
          ) : null}

          {mode === "crop" ? (
            <div className="kfc-crop-fields">
              <label className="kfc-inline-field">
                <span>X</span>
                <input
                  type="number"
                  value={crop.x}
                  onChange={(e) =>
                    setCrop((prev) => ({ ...prev, x: Number(e.target.value) }))
                  }
                />
              </label>
              <label className="kfc-inline-field">
                <span>Y</span>
                <input
                  type="number"
                  value={crop.y}
                  onChange={(e) =>
                    setCrop((prev) => ({ ...prev, y: Number(e.target.value) }))
                  }
                />
              </label>
              <label className="kfc-inline-field">
                <span>宽</span>
                <input
                  type="number"
                  value={crop.width}
                  onChange={(e) =>
                    setCrop((prev) => ({
                      ...prev,
                      width: Math.max(16, Number(e.target.value)),
                    }))
                  }
                />
              </label>
              <label className="kfc-inline-field">
                <span>高</span>
                <input
                  type="number"
                  value={crop.height}
                  onChange={(e) =>
                    setCrop((prev) => ({
                      ...prev,
                      height: Math.max(16, Number(e.target.value)),
                    }))
                  }
                />
              </label>
            </div>
          ) : null}

          <button type="button" className="kfc-btn" onClick={handleUndo}>
            <Undo2 size={12} /> 撤销
          </button>
          <button
            type="button"
            className="kfc-btn"
            onClick={() => {
              setStrokes([]);
              setCallouts([]);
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
              <Layer>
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
                {mode === "crop" ? (
                  <Rect
                    x={crop.x}
                    y={crop.y}
                    width={crop.width}
                    height={crop.height}
                    stroke="#38bdf8"
                    strokeWidth={2}
                    dash={[6, 4]}
                  />
                ) : null}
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
              {mode === "crop" ? (
                <rect
                  x={crop.x}
                  y={crop.y}
                  width={crop.width}
                  height={crop.height}
                  stroke="#38bdf8"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  fill="none"
                />
              ) : null}
            </svg>
          )}
        </div>

        {callouts.length > 0 ? (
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
