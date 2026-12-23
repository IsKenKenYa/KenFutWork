import type { NodeTypes } from "@xyflow/react";
import { GroupNode } from "../engine/GroupNode.js";
import { AnnotationNode } from "./AnnotationNode.js";
import { AudioGenNode } from "./AudioGenNode.js";
import { AudioNode } from "./AudioNode.js";
import { FrameAnalysisNode } from "./FrameAnalysisNode.js";
import { ImageGenNode } from "./ImageGenNode.js";
import { ImageNode } from "./ImageNode.js";
import { MotionNode } from "./MotionNode.js";
import { TextNode } from "./TextNode.js";
import { VideoGenNode } from "./VideoGenNode.js";
import { VideoNode } from "./VideoNode.js";

export * from "./AnnotationNode.js";
export * from "./AudioGenNode.js";
export * from "./AudioNode.js";
export * from "./DriverParamsFields.js";
export * from "./FrameAnalysisNode.js";
export * from "./generation-runner.js";
export * from "./HistoryStrip.js";
export * from "./ImageGenNode.js";
export * from "./ImageNode.js";
export * from "./ModelPicker.js";
export * from "./MotionNode.js";
export * from "./motion-templates.js";
export * from "./NodeShell.js";
export * from "./TextNode.js";
export * from "./VideoGenNode.js";
export * from "./VideoNode.js";

export function createBuiltinNodeTypes(): NodeTypes {
  return {
    group: GroupNode,
    text: TextNode,
    image: ImageNode,
    video: VideoNode,
    "frame-analysis": FrameAnalysisNode,
    audio: AudioNode,
    "image-gen": ImageGenNode,
    "video-gen": VideoGenNode,
    "audio-gen": AudioGenNode,
    motion: MotionNode,
    annotation: AnnotationNode,
  };
}
