import { lazy, Suspense } from "react";
import type { ImageMaskEditorProps } from "./ImageMaskEditor.js";

const LazyImageMaskEditorImpl = lazy(() =>
  import("./ImageMaskEditor.js").then((mod) => ({
    default: mod.ImageMaskEditor,
  })),
);

/**
 * 真正按需懒加载 Konva 蒙版/标注编辑器的轻壳：未打开编辑器前不下载 react-konva 与 konva。
 */
export function LazyImageMaskEditor(props: ImageMaskEditorProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={<div className="kfc-modal-loading">加载编辑器</div>}>
      <LazyImageMaskEditorImpl {...props} />
    </Suspense>
  );
}
