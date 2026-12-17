import type { NodeRegistry } from "../registry/types.js";
import type { CanvasDocument, CanvasEdgeKind } from "../schema/index.js";

export interface ConnectPortCandidate {
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
  kind?: CanvasEdgeKind;
}

export interface ConnectionValidationResult {
  valid: boolean;
  code?:
    | "SELF_LOOP"
    | "NODE_NOT_FOUND"
    | "PORT_NOT_FOUND"
    | "CYCLE_DETECTED"
    | "TYPE_MISMATCH"
    | "DUPLICATE_EDGE"
    | "SINGLE_INPUT_OCCUPIED";
  reason?: string;
}

function createsCycle(
  doc: CanvasDocument,
  sourceId: string,
  targetId: string,
): boolean {
  const adjacency = new Map<string, string[]>();
  for (const edge of doc.edges) {
    const next = adjacency.get(edge.source);
    if (next) {
      next.push(edge.target);
    } else {
      adjacency.set(edge.source, [edge.target]);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [targetId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    if (current === sourceId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const neighbors = adjacency.get(current);
    if (neighbors) {
      for (const next of neighbors) {
        if (!visited.has(next)) {
          queue.push(next);
        }
      }
    }
  }
  return false;
}

export function canConnectPorts(
  doc: CanvasDocument,
  candidate: ConnectPortCandidate,
  registry?: NodeRegistry,
): ConnectionValidationResult {
  if (candidate.source === candidate.target) {
    return {
      valid: false,
      code: "SELF_LOOP",
      reason: "Cannot connect a node to itself.",
    };
  }

  const sourceNode = doc.nodes.find((node) => node.id === candidate.source);
  const targetNode = doc.nodes.find((node) => node.id === candidate.target);
  if (!sourceNode || !targetNode) {
    return {
      valid: false,
      code: "NODE_NOT_FOUND",
      reason: `Missing source (${candidate.source}) or target (${candidate.target}) node.`,
    };
  }

  const duplicate = doc.edges.some(
    (edge) =>
      edge.source === candidate.source &&
      edge.sourceHandle === candidate.sourceHandle &&
      edge.target === candidate.target &&
      edge.targetHandle === candidate.targetHandle,
  );
  if (duplicate) {
    return {
      valid: false,
      code: "DUPLICATE_EDGE",
      reason: "An identical edge between these ports already exists.",
    };
  }

  if (createsCycle(doc, candidate.source, candidate.target)) {
    return {
      valid: false,
      code: "CYCLE_DETECTED",
      reason: "Connecting these nodes would create a cycle.",
    };
  }

  if (registry) {
    const sourceDef = registry.getNodeType(sourceNode.type);
    const targetDef = registry.getNodeType(targetNode.type);

    const sourcePort = sourceDef
      ? sourceDef.outputs.find((port) => port.id === candidate.sourceHandle)
      : undefined;
    if (sourceDef && !sourcePort) {
      return {
        valid: false,
        code: "PORT_NOT_FOUND",
        reason: `Output port "${candidate.sourceHandle}" not found on node type "${sourceNode.type}".`,
      };
    }

    const targetPort = targetDef
      ? targetDef.inputs.find((port) => port.id === candidate.targetHandle)
      : undefined;
    if (targetDef && !targetPort) {
      return {
        valid: false,
        code: "PORT_NOT_FOUND",
        reason: `Input port "${candidate.targetHandle}" not found on node type "${targetNode.type}".`,
      };
    }

    // 仅在非 visual 边且双方端口类型已声明时校验强类型兼容，`any` 作为通配端口。
    if (candidate.kind !== "visual" && sourcePort && targetPort) {
      const compatible =
        sourcePort.dataType === targetPort.dataType ||
        sourcePort.dataType === "any" ||
        targetPort.dataType === "any";
      if (!compatible) {
        return {
          valid: false,
          code: "TYPE_MISMATCH",
          reason: `Port type mismatch: "${sourcePort.dataType}" cannot connect to "${targetPort.dataType}".`,
        };
      }
    }

    if (
      targetPort &&
      targetPort.multiple === false &&
      doc.edges.some(
        (edge) =>
          edge.target === candidate.target &&
          edge.targetHandle === candidate.targetHandle,
      )
    ) {
      return {
        valid: false,
        code: "SINGLE_INPUT_OCCUPIED",
        reason: `Input port "${candidate.targetHandle}" accepts only a single connection.`,
      };
    }
  }

  return { valid: true };
}

const FAILURE_MESSAGES: Record<
  NonNullable<ConnectionValidationResult["code"]>,
  string
> = {
  SELF_LOOP: "不能连接到自身",
  NODE_NOT_FOUND: "找不到目标卡片",
  PORT_NOT_FOUND: "找不到目标端口",
  CYCLE_DETECTED: "会形成循环依赖",
  TYPE_MISMATCH: "端口类型不兼容",
  DUPLICATE_EDGE: "已存在相同连线",
  SINGLE_INPUT_OCCUPIED: "该输入只接受一条连线",
};

/** 连线失败原因的中文提示 */
export function describeConnectionFailure(
  result: ConnectionValidationResult,
): string {
  return result.code ? FAILURE_MESSAGES[result.code] : "无法连接";
}

export interface ConnectableNodeType {
  type: string;
  label: string;
  portId: string;
}

/**
 * 从已有端口拖出连线后，列出可新建并自动接上的节点类型。
 * from.type 为 source 时找拥有兼容输入端口的类型；为 target 时找拥有兼容输出端口的类型。
 */
export function listConnectableNodeTypes(
  registry: NodeRegistry,
  dataType: string | undefined,
  fromSide: "source" | "target",
): ConnectableNodeType[] {
  const result: ConnectableNodeType[] = [];
  for (const def of registry.listNodeTypes()) {
    if (def.category === "group") continue;
    const ports = fromSide === "source" ? def.inputs : def.outputs;
    const port = ports.find(
      (p) =>
        !dataType ||
        p.dataType === dataType ||
        p.dataType === "any" ||
        dataType === "any",
    );
    if (port)
      result.push({ type: def.type, label: def.label, portId: port.id });
  }
  return result;
}
