import type {
  CanvasEdge,
  CanvasEdgeKind,
  CanvasNode,
  CanvasPortDataType,
} from "@kenfutwork/shared";
import { wouldCreateCycle } from "./canvas-element-helpers.js";

export type CanvasNodePortSpec = {
  id: string;
  label: string;
  dataType: CanvasPortDataType;
  multiple?: boolean;
};

export type CanvasNodeTypePortSpec = {
  type: string;
  inputs: readonly CanvasNodePortSpec[];
  outputs: readonly CanvasNodePortSpec[];
  defaultTriggerTool?: string;
};

/**
 * KenFutCanvas 内置 12 种节点类型的端口与默认触发工具权威表（与 @kenfut/canvas 节点定义对齐）。
 */
export const CANVAS_NODE_PORTS: Readonly<
  Record<string, CanvasNodeTypePortSpec>
> = {
  group: {
    type: "group",
    inputs: [],
    outputs: [],
  },
  text: {
    type: "text",
    inputs: [{ id: "in", label: "参考", dataType: "any", multiple: true }],
    outputs: [{ id: "text", label: "文本", dataType: "text" }],
    defaultTriggerTool: "enhance_text",
  },
  image: {
    type: "image",
    inputs: [{ id: "in", label: "输入", dataType: "image", multiple: true }],
    outputs: [
      { id: "image", label: "图像", dataType: "image" },
      { id: "mask", label: "蒙版", dataType: "image" },
      { id: "annotated", label: "标注图", dataType: "image" },
    ],
  },
  video: {
    type: "video",
    inputs: [{ id: "in", label: "输入", dataType: "video", multiple: true }],
    outputs: [
      { id: "video", label: "视频", dataType: "video" },
      { id: "frame", label: "帧图", dataType: "image" },
      { id: "audio", label: "音轨", dataType: "audio" },
    ],
    defaultTriggerTool: "extract_frame",
  },
  audio: {
    type: "audio",
    inputs: [{ id: "in", label: "输入", dataType: "audio", multiple: true }],
    outputs: [{ id: "audio", label: "音频", dataType: "audio" }],
  },
  "image-gen": {
    type: "image-gen",
    inputs: [
      { id: "prompt", label: "提示词", dataType: "text", multiple: false },
      { id: "refs", label: "参考图", dataType: "image", multiple: true },
      { id: "mask", label: "蒙版", dataType: "image", multiple: false },
    ],
    outputs: [{ id: "image", label: "图像", dataType: "image" }],
    defaultTriggerTool: "generate",
  },
  "video-gen": {
    type: "video-gen",
    inputs: [
      { id: "prompt", label: "提示词", dataType: "text", multiple: false },
      { id: "firstFrame", label: "首帧", dataType: "image", multiple: false },
      { id: "lastFrame", label: "尾帧", dataType: "image", multiple: false },
      { id: "refs", label: "参考", dataType: "any", multiple: true },
    ],
    outputs: [{ id: "video", label: "视频", dataType: "video" }],
    defaultTriggerTool: "generate",
  },
  "audio-gen": {
    type: "audio-gen",
    inputs: [
      { id: "prompt", label: "脚本", dataType: "text", multiple: false },
    ],
    outputs: [{ id: "audio", label: "音频", dataType: "audio" }],
    defaultTriggerTool: "generate",
  },
  "frame-analysis": {
    type: "frame-analysis",
    inputs: [
      { id: "video", label: "视频", dataType: "video", multiple: false },
    ],
    outputs: [
      { id: "analysis", label: "分析", dataType: "text" },
      { id: "frames", label: "关键帧", dataType: "image" },
    ],
    defaultTriggerTool: "analyze_video",
  },
  motion: {
    type: "motion",
    inputs: [
      { id: "text", label: "文案输入", dataType: "text", multiple: false },
      { id: "refs", label: "视觉素材", dataType: "image", multiple: true },
    ],
    outputs: [
      { id: "image", label: "静帧快照", dataType: "image" },
      { id: "text", label: "Motion.md 配方", dataType: "text" },
    ],
    defaultTriggerTool: "export_motion_recipe",
  },
  annotation: {
    type: "annotation",
    inputs: [{ id: "target", label: "关联", dataType: "any", multiple: true }],
    outputs: [{ id: "note", label: "批注", dataType: "text" }],
  },
  previs3d: {
    type: "previs3d",
    inputs: [
      { id: "script", label: "剧本", dataType: "text", multiple: false },
      { id: "refs", label: "参考", dataType: "image", multiple: true },
    ],
    outputs: [
      { id: "scene3d", label: "场景", dataType: "scene3d" },
      { id: "frames", label: "分镜", dataType: "image" },
      { id: "edl", label: "EDL", dataType: "text" },
    ],
    defaultTriggerTool: "render_storyboard_frames",
  },
};

export function getNodePorts(
  nodeType: string,
): CanvasNodeTypePortSpec | undefined {
  return CANVAS_NODE_PORTS[nodeType];
}

export function getDefaultTriggerTool(nodeType: string): string | undefined {
  return CANVAS_NODE_PORTS[nodeType]?.defaultTriggerTool;
}

export function arePortTypesCompatible(
  sourceType: CanvasPortDataType,
  targetType: CanvasPortDataType,
): boolean {
  return (
    sourceType === targetType || sourceType === "any" || targetType === "any"
  );
}

function isInputOccupied(
  edges: readonly CanvasEdge[],
  targetId: string,
  targetHandle: string,
): boolean {
  return edges.some(
    (edge) => edge.target === targetId && edge.targetHandle === targetHandle,
  );
}

function pickCompatibleTargetPort(
  sourceType: CanvasPortDataType | undefined,
  inputs: readonly CanvasNodePortSpec[],
  edges: readonly CanvasEdge[],
  targetId: string,
): CanvasNodePortSpec | undefined {
  if (inputs.length === 0) return undefined;
  if (!sourceType) return inputs[0];
  const available = (port: CanvasNodePortSpec) =>
    port.multiple !== false || !isInputOccupied(edges, targetId, port.id);
  const exact = inputs.find(
    (port) => port.dataType === sourceType && available(port),
  );
  if (exact) return exact;
  const wildcard = inputs.find(
    (port) =>
      (port.dataType === "any" || sourceType === "any") && available(port),
  );
  if (wildcard) return wildcard;
  const anyExact = inputs.find((port) => port.dataType === sourceType);
  if (anyExact) return anyExact;
  return inputs[0];
}

function pickDefaultSourceAndTarget(
  sourceSpec: CanvasNodeTypePortSpec | undefined,
  targetSpec: CanvasNodeTypePortSpec | undefined,
  explicitSourceHandle: string | undefined,
  explicitTargetHandle: string | undefined,
  edges: readonly CanvasEdge[],
  targetId: string,
): { sourceHandle: string; targetHandle: string } {
  const outputs = sourceSpec?.outputs ?? [];
  const inputs = targetSpec?.inputs ?? [];

  if (explicitSourceHandle && explicitTargetHandle) {
    return {
      sourceHandle: explicitSourceHandle,
      targetHandle: explicitTargetHandle,
    };
  }

  if (explicitSourceHandle) {
    const srcPort = outputs.find((p) => p.id === explicitSourceHandle);
    const chosenInput = pickCompatibleTargetPort(
      srcPort?.dataType,
      inputs,
      edges,
      targetId,
    );
    return {
      sourceHandle: explicitSourceHandle,
      targetHandle: chosenInput?.id ?? "input",
    };
  }

  if (explicitTargetHandle) {
    const tgtPort = inputs.find((p) => p.id === explicitTargetHandle);
    if (tgtPort && outputs.length > 0) {
      const exact = outputs.find((p) => p.dataType === tgtPort.dataType);
      const compatible =
        exact ??
        outputs.find((p) =>
          arePortTypesCompatible(p.dataType, tgtPort.dataType),
        );
      return {
        sourceHandle: (compatible ?? outputs[0])?.id ?? "output",
        targetHandle: explicitTargetHandle,
      };
    }
    return {
      sourceHandle: outputs[0]?.id ?? "output",
      targetHandle: explicitTargetHandle,
    };
  }

  // 两者都省略时：优先挑第一对非 occupied 且类型精确匹配的 (output, input)。
  for (const outPort of outputs) {
    const availExact = inputs.find(
      (inPort) =>
        inPort.dataType === outPort.dataType &&
        (inPort.multiple !== false ||
          !isInputOccupied(edges, targetId, inPort.id)),
    );
    if (availExact) {
      return { sourceHandle: outPort.id, targetHandle: availExact.id };
    }
  }
  for (const outPort of outputs) {
    const availWildcard = inputs.find(
      (inPort) =>
        arePortTypesCompatible(outPort.dataType, inPort.dataType) &&
        (inPort.multiple !== false ||
          !isInputOccupied(edges, targetId, inPort.id)),
    );
    if (availWildcard) {
      return { sourceHandle: outPort.id, targetHandle: availWildcard.id };
    }
  }
  return {
    sourceHandle: outputs[0]?.id ?? "output",
    targetHandle: inputs[0]?.id ?? "input",
  };
}

export type ConnectValidationResult =
  | {
      ok: true;
      sourceHandle: string;
      targetHandle: string;
      dataType?: CanvasPortDataType;
    }
  | { ok: false; reason: string };

export function resolveAndValidateConnection(options: {
  edges: readonly CanvasEdge[];
  sourceNode: CanvasNode;
  targetNode: CanvasNode;
  sourceHandle?: string;
  targetHandle?: string;
  kind?: CanvasEdgeKind;
}): ConnectValidationResult {
  const { edges, sourceNode, targetNode } = options;
  const kind = options.kind ?? "data";

  if (sourceNode.id === targetNode.id) {
    return {
      ok: false,
      reason: `[skip] cannot connect node ${sourceNode.id} to itself`,
    };
  }

  const sourceSpec = getNodePorts(sourceNode.type);
  const targetSpec = getNodePorts(targetNode.type);

  if (sourceSpec && sourceSpec.outputs.length === 0) {
    return {
      ok: false,
      reason: `[skip] source node ${sourceNode.id} (${sourceNode.type}) has no output ports`,
    };
  }
  if (targetSpec && targetSpec.inputs.length === 0) {
    return {
      ok: false,
      reason: `[skip] target node ${targetNode.id} (${targetNode.type}) has no input ports`,
    };
  }

  const { sourceHandle, targetHandle } = pickDefaultSourceAndTarget(
    sourceSpec,
    targetSpec,
    options.sourceHandle,
    options.targetHandle,
    edges,
    targetNode.id,
  );

  const sourcePort = sourceSpec?.outputs.find((p) => p.id === sourceHandle);
  if (sourceSpec && !sourcePort) {
    const valid = sourceSpec.outputs.map((p) => p.id).join(", ");
    return {
      ok: false,
      reason: `[skip] output port "${sourceHandle}" not found on ${sourceNode.type} (valid: ${valid})`,
    };
  }

  const targetPort = targetSpec?.inputs.find((p) => p.id === targetHandle);
  if (targetSpec && !targetPort) {
    const valid = targetSpec.inputs.map((p) => p.id).join(", ");
    return {
      ok: false,
      reason: `[skip] input port "${targetHandle}" not found on ${targetNode.type} (valid: ${valid})`,
    };
  }

  if (
    edges.some(
      (e) =>
        e.source === sourceNode.id &&
        e.sourceHandle === sourceHandle &&
        e.target === targetNode.id &&
        e.targetHandle === targetHandle,
    )
  ) {
    return {
      ok: false,
      reason: `[skip] duplicate edge ${sourceNode.id}:${sourceHandle} -> ${targetNode.id}:${targetHandle}`,
    };
  }

  if (
    kind === "data" &&
    wouldCreateCycle(edges, sourceNode.id, targetNode.id)
  ) {
    return {
      ok: false,
      reason: `[skip] connect ${sourceNode.id} -> ${targetNode.id} would create cycle`,
    };
  }

  if (
    kind !== "visual" &&
    sourcePort &&
    targetPort &&
    !arePortTypesCompatible(sourcePort.dataType, targetPort.dataType)
  ) {
    return {
      ok: false,
      reason: `[skip] incompatible port types: ${sourceNode.type}.${sourceHandle} (${sourcePort.dataType}) -> ${targetNode.type}.${targetHandle} (${targetPort.dataType})`,
    };
  }

  if (
    targetPort?.multiple === false &&
    isInputOccupied(edges, targetNode.id, targetHandle)
  ) {
    return {
      ok: false,
      reason: `[skip] SINGLE_INPUT_OCCUPIED: ${targetNode.id}:${targetHandle} accepts only a single connection`,
    };
  }

  return {
    ok: true,
    sourceHandle,
    targetHandle,
    ...(sourcePort ? { dataType: sourcePort.dataType } : {}),
  };
}
