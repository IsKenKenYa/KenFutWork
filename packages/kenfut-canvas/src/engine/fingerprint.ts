import type {
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
} from "../schema/index.js";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const TAG_DELIMITER = 0x1f;
const TAG_END = 0x1e;
const TAG_UNDEFINED = 0x75; // 'u'
const TAG_NULL = 0x6e; // 'n'
const TAG_TRUE = 0x54; // 'T'
const TAG_FALSE = 0x46; // 'F'
const TAG_NUMBER = 0x23; // '#'
const TAG_STRING = 0x22; // '"'
const TAG_ARRAY = 0x5b; // '['
const TAG_OBJECT = 0x7b; // '{'
const TAG_OTHER = 0x3f; // '?'

function hashByte(hash: number, value: number): number {
  return Math.imul(hash ^ (value & 0xff), FNV_PRIME);
}

function hashCodeUnit(hash: number, code: number): number {
  let next = Math.imul(hash ^ (code & 0xff), FNV_PRIME);
  // 每个 UTF-16 码元固定混入低 8 位与高 8 位，避免中英文混排时的字节边界碰撞。
  next = Math.imul(next ^ ((code >>> 8) & 0xff), FNV_PRIME);
  return next;
}

function hashRawString(hash: number, input: string): number {
  let next = hash;
  for (let i = 0; i < input.length; i += 1) {
    next = hashCodeUnit(next, input.charCodeAt(i));
  }
  return next;
}

function hashTaggedString(hash: number, input: string): number {
  let next = hashByte(hash, TAG_STRING);
  next = hashRawString(next, String(input.length));
  next = hashByte(next, TAG_DELIMITER);
  next = hashRawString(next, input);
  return hashByte(next, TAG_END);
}

function hashNumber(hash: number, value: number): number {
  let next = hashByte(hash, TAG_NUMBER);
  const normalized = Object.is(value, -0) ? 0 : value;
  next = hashRawString(next, String(normalized));
  return hashByte(next, TAG_END);
}

function hashValue(hash: number, value: unknown): number {
  if (value === undefined) return hashByte(hash, TAG_UNDEFINED);
  if (value === null) return hashByte(hash, TAG_NULL);

  switch (typeof value) {
    case "boolean":
      return hashByte(hash, value ? TAG_TRUE : TAG_FALSE);
    case "number":
      return hashNumber(hash, value);
    case "string":
      return hashTaggedString(hash, value);
    case "object": {
      if (Array.isArray(value)) {
        let next = hashByte(hash, TAG_ARRAY);
        next = hashNumber(next, value.length);
        for (let i = 0; i < value.length; i += 1) {
          next = hashValue(next, value[i]);
        }
        return hashByte(next, TAG_END);
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      let next = hashByte(hash, TAG_OBJECT);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (key === undefined) continue;
        const propValue = record[key];
        if (propValue === undefined) continue;
        next = hashTaggedString(next, key);
        next = hashValue(next, propValue);
      }
      return hashByte(next, TAG_END);
    }
    default:
      return hashTaggedString(hashByte(hash, TAG_OTHER), String(value));
  }
}

function hashNodeInto(hash: number, node: CanvasNode): number {
  let next = hashByte(hash, 0x4e); // 'N'
  next = hashTaggedString(next, node.id);
  next = hashTaggedString(next, node.type);
  next = hashNumber(next, node.position.x);
  next = hashNumber(next, node.position.y);
  next =
    node.size !== undefined
      ? hashNumber(hashNumber(next, node.size.width), node.size.height)
      : hashByte(next, TAG_UNDEFINED);
  next =
    node.parentId !== undefined
      ? hashTaggedString(next, node.parentId)
      : hashByte(next, TAG_UNDEFINED);
  next =
    node.extent !== undefined
      ? hashTaggedString(next, node.extent)
      : hashByte(next, TAG_UNDEFINED);
  next =
    node.zIndex !== undefined
      ? hashNumber(next, node.zIndex)
      : hashByte(next, TAG_UNDEFINED);
  next =
    node.hidden !== undefined
      ? hashByte(next, node.hidden ? TAG_TRUE : TAG_FALSE)
      : hashByte(next, TAG_UNDEFINED);
  // 刻意忽略 node.selected，仅追踪结构与业务数据变化。
  next = hashValue(next, node.data);
  return hashByte(next, TAG_END);
}

function hashEdgeInto(hash: number, edge: CanvasEdge): number {
  let next = hashByte(hash, 0x45); // 'E'
  next = hashTaggedString(next, edge.id);
  next = hashTaggedString(next, edge.source);
  next = hashTaggedString(next, edge.sourceHandle);
  next = hashTaggedString(next, edge.target);
  next = hashTaggedString(next, edge.targetHandle);
  next = hashNumber(next, edge.order);
  next =
    edge.dataType !== undefined
      ? hashTaggedString(next, edge.dataType)
      : hashByte(next, TAG_UNDEFINED);
  next = hashTaggedString(next, edge.kind);
  next =
    edge.label !== undefined
      ? hashTaggedString(next, edge.label)
      : hashByte(next, TAG_UNDEFINED);
  next =
    edge.animated !== undefined
      ? hashByte(next, edge.animated ? TAG_TRUE : TAG_FALSE)
      : hashByte(next, TAG_UNDEFINED);
  return hashByte(next, TAG_END);
}

function toHex8(hash: number): string {
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 计算字符串的 FNV-1a 32 位哈希（8 位小写十六进制）。 */
export function fnv1a32(input: string): string {
  return toHex8(hashRawString(FNV_OFFSET_BASIS, input));
}

/** 计算单条连线的结构指纹。 */
export function computeEdgeHash(edge: CanvasEdge): string {
  return toHex8(hashEdgeInto(FNV_OFFSET_BASIS, edge));
}

/** 计算单个节点的结构指纹（刻意忽略 selected）。 */
export function computeNodeHash(node: CanvasNode): string {
  return toHex8(hashNodeInto(FNV_OFFSET_BASIS, node));
}

/** 计算画布文档结构指纹（刻意忽略 viewport 与节点 selected，专用于脏检测）。 */
export function computeDocumentFingerprint(
  doc: Pick<CanvasDocument, "title" | "nodes" | "edges">,
): string {
  let hash = hashByte(FNV_OFFSET_BASIS, 0x44); // 'D'
  hash =
    doc.title !== undefined
      ? hashTaggedString(hash, doc.title)
      : hashByte(hash, TAG_UNDEFINED);
  hash = hashNumber(hash, doc.nodes.length);
  for (let i = 0; i < doc.nodes.length; i += 1) {
    const node = doc.nodes[i];
    if (node) {
      hash = hashNodeInto(hash, node);
    }
  }
  hash = hashNumber(hash, doc.edges.length);
  for (let i = 0; i < doc.edges.length; i += 1) {
    const edge = doc.edges[i];
    if (edge) {
      hash = hashEdgeInto(hash, edge);
    }
  }
  return toHex8(hash);
}
