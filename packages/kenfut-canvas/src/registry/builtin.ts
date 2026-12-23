import { groupNodeDefinition } from "../engine/GroupNode.js";
import { annotationNodeDefinition } from "../nodes/AnnotationNode.js";
import { audioGenNodeDefinition } from "../nodes/AudioGenNode.js";
import { audioNodeDefinition } from "../nodes/AudioNode.js";
import { frameAnalysisNodeDefinition } from "../nodes/FrameAnalysisNode.js";
import { imageGenNodeDefinition } from "../nodes/ImageGenNode.js";
import { imageNodeDefinition } from "../nodes/ImageNode.js";
import { motionNodeDefinition } from "../nodes/MotionNode.js";
import { textNodeDefinition } from "../nodes/TextNode.js";
import { videoGenNodeDefinition } from "../nodes/VideoGenNode.js";
import { videoNodeDefinition } from "../nodes/VideoNode.js";
import { createNodeRegistry } from "./node-registry.js";
import type { NodeRegistry, NodeTypeDefinition } from "./types.js";

export const BUILTIN_NODE_DEFINITIONS: NodeTypeDefinition[] = [
  groupNodeDefinition,
  textNodeDefinition,
  imageNodeDefinition,
  videoNodeDefinition,
  frameAnalysisNodeDefinition,
  audioNodeDefinition,
  imageGenNodeDefinition,
  videoGenNodeDefinition,
  audioGenNodeDefinition,
  motionNodeDefinition,
  annotationNodeDefinition,
];

export function registerBuiltinNodes(
  registry: NodeRegistry = createNodeRegistry(),
): NodeRegistry {
  for (const definition of BUILTIN_NODE_DEFINITIONS) {
    registry.registerNodeType(definition, { override: true });
  }
  return registry;
}
