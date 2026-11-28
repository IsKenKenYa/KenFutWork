import { BaseMessage } from "@langchain/core/messages";
import { Send } from "@langchain/langgraph";
import {
  DeltaSnapshot,
  MemorySaver,
  type SerializerProtocol,
} from "@langchain/langgraph-checkpoint";
import {
  type ContentNode,
  type ContentNodeKind,
  type ContentStorage,
  nodeHash,
} from "./content-storage.js";
import {
  type MessageSequence,
  messageLeaf,
  messageLeaves,
  sequencePayload,
  updateMessageSequence,
} from "./message-sequence.js";
import { immutableMessage, isImmutableMessage } from "./message-versions.js";

export const CONTENT_TYPE = "kfw-value-v1";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Encoded =
  | null
  | boolean
  | number
  | string
  | ["array", Encoded[]]
  | ["record", [string, Encoded][]]
  | ["sequence", string]
  | ["text", string]
  | ["base64", string, string, string?];
type Payload = {
  type: string;
  tree?: Encoded;
  object?: string;
  treeObject?: string;
  raw?: string;
};

type Serialized = [string, Uint8Array];
type SequencePayload = { count: number; height: number; children: string[] };
type ValuePath = readonly (string | number)[];

function isMessageArray(value: unknown): value is BaseMessage[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(BaseMessage.isInstance)
  );
}

export function containsMessageSequence(
  value: unknown,
  seen = new Set<object>(),
): boolean {
  if (isMessageArray(value)) return true;
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (value instanceof Send) return containsMessageSequence(value.args, seen);
  if (value instanceof DeltaSnapshot)
    return containsMessageSequence(value.value, seen);
  if (Array.isArray(value))
    return value.some((entry) => containsMessageSequence(entry, seen));
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  return Object.values(value).some((entry) =>
    containsMessageSequence(entry, seen),
  );
}

/** 在 SDK 编码 Send 和普通容器前记录消息数组的位置，避免再次编码累计正文。 */
async function prepareNestedSequences(
  value: unknown,
  replace: (entries: BaseMessage[], path: ValuePath) => Promise<void>,
  path: ValuePath = [],
  ancestors = new Set<object>(),
): Promise<unknown> {
  if (isMessageArray(value)) {
    await replace(value, path);
    return [];
  }
  if (!value || typeof value !== "object" || ancestors.has(value)) return value;
  const nextAncestors = new Set(ancestors).add(value);
  const visit = (entry: unknown, key: string | number) =>
    prepareNestedSequences(entry, replace, [...path, key], nextAncestors);
  if (Array.isArray(value)) return Promise.all(value.map(visit));
  if (value instanceof DeltaSnapshot)
    return new DeltaSnapshot(await visit(value.value, "value"));
  if (value instanceof Send)
    return new Send(
      value.node,
      await visit(value.args, "args"),
      value.timeout === undefined ? undefined : { timeout: value.timeout },
    );
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return value;
  if ("toJSON" in value) return value;
  return Object.fromEntries(
    await Promise.all(
      Object.entries(value).map(async ([key, entry]) => [
        key,
        await visit(entry, key),
      ]),
    ),
  );
}

function sequenceReferences(
  tree: Encoded,
  path: ValuePath,
  result: Map<string, string>,
): void {
  if (!Array.isArray(tree)) return;
  if (tree[0] === "sequence") result.set(JSON.stringify(path), tree[1]);
  if (tree[0] === "array")
    tree[1].forEach((value, index) => {
      sequenceReferences(value, [...path, index], result);
    });
  if (tree[0] === "record")
    tree[1].forEach(([key, value]) => {
      sequenceReferences(value, [...path, key], result);
    });
}

function nodeOf(
  kind: ContentNodeKind,
  payload: Buffer,
  logicalBytes: number,
  children: readonly string[] = [],
  objects: readonly string[] = [],
): ContentNode {
  return {
    hash: nodeHash(kind, payload),
    kind,
    payload,
    logicalBytes,
    children,
    objects,
  };
}

function serializedMessage(value: Json): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    value.lc === 1 &&
    value.type === "constructor" &&
    Array.isArray(value.id) &&
    value.id[0] === "langchain_core" &&
    value.id[1] === "messages"
  );
}

function sequenceFromGraph(
  root: string,
  graph: Map<string, ContentNode>,
): MessageSequence | null {
  const trees = new Map<string, MessageSequence | null>();
  function read(hash: string): MessageSequence | null {
    if (trees.has(hash)) return trees.get(hash) ?? null;
    const node = graph.get(hash);
    if (!node) throw new Error("消息序列节点缺失。");
    if (node.kind === "message") return messageLeaf(hash);
    if (node.kind !== "seq") throw new Error("消息序列节点类型无效。");
    const { count, height, children } = JSON.parse(
      node.payload.toString("utf8"),
    ) as SequencePayload;
    if (
      children.length !== node.children.length ||
      children.some((child, i) => child !== node.children[i])
    )
      throw new Error("消息序列关系不一致。");
    let tree: MessageSequence | null;
    if (children.length === 0 && count === 0 && height === 0) tree = null;
    else if (
      children.length === 1 &&
      children[0] &&
      count === 1 &&
      height === 1
    ) {
      tree = read(children[0]);
      if (tree?.count !== 1 || tree.height !== 1)
        throw new Error("消息序列结构无效。");
    } else if (children.length === 2 && children[0] && children[1]) {
      const left = read(children[0]);
      const right = read(children[1]);
      if (
        !left ||
        !right ||
        left.count + right.count !== count ||
        Math.max(left.height, right.height) + 1 !== height ||
        Math.abs(left.height - right.height) > 1
      )
        throw new Error("消息序列结构无效。");
      tree = Object.freeze({ hash, count, height, left, right });
    } else throw new Error("消息序列结构无效。");
    trees.set(hash, tree);
    return tree;
  }
  return read(root);
}

function decodeBase64(value: string): Buffer | undefined {
  const compact = value
    .replace(/\s/gu, "")
    .replace(/-/gu, "+")
    .replace(/_/gu, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(compact)) return undefined;
  const bytes = Buffer.from(compact, "base64");
  if (
    bytes.toString("base64").replace(/=+$/u, "") !== compact.replace(/=+$/u, "")
  )
    return undefined;
  return bytes;
}

/** 先使用 SDK 序列化全部类型，再处理 JSON 中的正文。普通 JSON 数组和字段均有独立结构标记。 */
export class ContentCodec {
  private readonly messageVersions = new WeakMap<
    BaseMessage,
    { instanceId: string; hash: string }
  >();
  private readonly persistedTrees = new WeakSet<MessageSequence>();
  private recentSequence?: {
    instanceId: string;
    hash: string;
    tree: MessageSequence | null;
  };
  private recentNested?: {
    instanceId: string;
    hash: string;
    sequences: Map<string, MessageSequence | null>;
  };

  constructor(
    private readonly contentStore: Pick<
      ContentStorage,
      "putObject" | "getObjects" | "putNodes" | "getGraph"
    >,
    private readonly native: SerializerProtocol = new MemorySaver().serde,
  ) {}

  async encode(
    instanceId: string,
    value: unknown,
    threshold: number,
    options?: {
      messages?: boolean;
      previousRoot?: string | undefined;
      rememberSequence?: boolean;
      forceNode?: boolean;
    },
  ): Promise<Serialized> {
    const nodes = new Map<string, ContentNode>();
    const versions: [BaseMessage, string][] = [];
    const pendingVersions = new WeakMap<BaseMessage, string>();
    const trees: MessageSequence[] = [];
    const add = (node: ContentNode) => {
      nodes.set(node.hash, node);
      return node.hash;
    };
    const previous = options?.previousRoot;
    let previousTree: MessageSequence | null = null;
    let previousNested = new Map<string, MessageSequence | null>();
    const mark = (tree: MessageSequence | null) => {
      if (!tree || this.persistedTrees.has(tree)) return;
      this.persistedTrees.add(tree);
      if (tree.left && tree.right) {
        mark(tree.left);
        mark(tree.right);
      }
    };
    if (previous) {
      if (
        this.recentSequence?.instanceId === instanceId &&
        this.recentSequence.hash === previous
      )
        previousTree = this.recentSequence.tree;
      else if (
        this.recentNested?.instanceId === instanceId &&
        this.recentNested.hash === previous
      )
        previousNested = this.recentNested.sequences;
      else {
        const graph = await this.contentStore.getGraph(instanceId, previous);
        if (graph.get(previous)?.kind === "seq") {
          previousTree = sequenceFromGraph(previous, graph);
          mark(previousTree);
        } else {
          const root = graph.get(previous);
          if (root?.children.length) {
            const payload = JSON.parse(
              root.payload.toString("utf8"),
            ) as Payload;
            const encoded = payload.treeObject
              ? (
                  await this.contentStore.getObjects(instanceId, [
                    payload.treeObject,
                  ])
                ).get(payload.treeObject)
              : undefined;
            const tree = encoded
              ? (JSON.parse(Buffer.from(encoded).toString("utf8")) as Encoded)
              : payload.tree;
            const references = new Map<string, string>();
            if (tree !== undefined) sequenceReferences(tree, [], references);
            for (const [path, hash] of references) {
              const sequence = sequenceFromGraph(hash, graph);
              mark(sequence);
              previousNested.set(path, sequence);
            }
          }
        }
      }
    }
    const known = new Set(
      [previousTree, ...previousNested.values()].flatMap((tree) =>
        Array.from(messageLeaves(tree), (leaf) => leaf.hash),
      ),
    );
    const message = async (entry: unknown, serialized?: Serialized) => {
      const cached = isImmutableMessage(entry)
        ? this.messageVersions.get(entry)
        : undefined;
      if (cached?.instanceId === instanceId) return cached.hash;
      const pending = isImmutableMessage(entry)
        ? pendingVersions.get(entry)
        : undefined;
      if (pending) return pending;
      const node = await this.encodeSerialized(
        instanceId,
        serialized ?? (await this.native.dumpsTyped(entry)),
        threshold,
        "message",
        nestedSequence,
      );
      if (typeof node === "object" && !Array.isArray(node)) {
        if (!known.has(node.hash)) add(node);
        if (isImmutableMessage(entry)) {
          pendingVersions.set(entry, node.hash);
          versions.push([entry, node.hash]);
        }
        return node.hash;
      }
      throw new Error("消息版本编码缺失。");
    };
    const sequence = (hashes: string[], parent: MessageSequence | null) => {
      const tree = updateMessageSequence(parent, hashes);
      const collect = (entry: MessageSequence | null) => {
        if (!entry?.left || !entry.right || this.persistedTrees.has(entry))
          return;
        collect(entry.left);
        collect(entry.right);
        const payload = sequencePayload(entry);
        add(
          nodeOf("seq", payload, payload.byteLength, [
            entry.left.hash,
            entry.right.hash,
          ]),
        );
        trees.push(entry);
      };
      collect(tree);
      if (tree?.left && tree.right) return { hash: tree.hash, tree };
      const children = tree ? [tree.hash] : [];
      const payload = Buffer.from(
        JSON.stringify({
          count: tree?.count ?? 0,
          height: tree?.height ?? 0,
          children,
        }),
      );
      return {
        hash: add(nodeOf("seq", payload, payload.byteLength, children)),
        tree,
      };
    };
    const nextNested = new Map<string, MessageSequence | null>();
    const nestedSequence = async (entries: Json[], path: ValuePath) => {
      const hashes: string[] = [];
      for (const entry of entries)
        hashes.push(
          await message(undefined, [
            "json",
            Buffer.from(JSON.stringify(entry)),
          ]),
        );
      const key = JSON.stringify(path);
      const result = sequence(hashes, previousNested.get(key) ?? null);
      nextNested.set(key, result.tree);
      return result.hash;
    };
    let encoded: Serialized;
    let latest: typeof this.recentSequence;
    if (Array.isArray(value) && (options?.messages || isMessageArray(value))) {
      const hashes: string[] = [];
      for (const entry of value) hashes.push(await message(entry));
      const result = sequence(hashes, previousTree);
      encoded = [CONTENT_TYPE, Buffer.from(result.hash, "hex")];
      if (options?.rememberSequence) latest = { instanceId, ...result };
    } else if (BaseMessage.isInstance(value) && options?.messages) {
      encoded = [CONTENT_TYPE, Buffer.from(await message(value), "hex")];
    } else {
      const references = new Map<string, string>();
      const prepared = await prepareNestedSequences(
        value,
        async (entries, path) => {
          const hashes: string[] = [];
          for (const entry of entries) hashes.push(await message(entry));
          const key = JSON.stringify(path);
          const result = sequence(
            hashes,
            previousNested.get(key) ?? previousTree,
          );
          nextNested.set(key, result.tree);
          references.set(key, result.hash);
        },
      );
      const result = await this.encodeSerialized(
        instanceId,
        await this.native.dumpsTyped(prepared),
        threshold,
        "serialized",
        nestedSequence,
        references,
        options?.forceNode,
      );
      encoded = Array.isArray(result)
        ? result
        : [CONTENT_TYPE, Buffer.from(add(result), "hex")];
    }
    await this.contentStore.putNodes(instanceId, [...nodes.values()]);
    for (const [entry, hash] of versions)
      this.messageVersions.set(entry, { instanceId, hash });
    for (const tree of trees) this.persistedTrees.add(tree);
    if (latest) this.recentSequence = latest;
    if (
      options?.rememberSequence &&
      nextNested.size &&
      encoded[0] === CONTENT_TYPE
    )
      this.recentNested = {
        instanceId,
        hash: Buffer.from(encoded[1]).toString("hex"),
        sequences: nextNested,
      };
    return encoded;
  }

  private async encodeSerialized(
    instanceId: string,
    [type, bytes]: Serialized,
    threshold: number,
    kind: "message" | "serialized",
    nestedSequence: (entries: Json[], path: ValuePath) => Promise<string>,
    references = new Map<string, string>(),
    forceNode = false,
  ): Promise<Serialized | ContentNode> {
    const objects = new Set<string>();
    const children = new Set<string>();
    const store = async (body: Uint8Array) => {
      const hash = await this.contentStore.putObject(instanceId, body);
      objects.add(hash);
      return hash;
    };
    const visit = async (
      item: Json,
      path: ValuePath = [],
      image = false,
    ): Promise<Encoded> => {
      const reference = references.get(JSON.stringify(path));
      if (reference) {
        if (!Array.isArray(item) || item.length)
          throw new Error("消息序列位置不一致。");
        children.add(reference);
        references.delete(JSON.stringify(path));
        return ["sequence", reference];
      }
      if (typeof item === "string") {
        const prefix = /^data:[^,]*;base64,/iu.exec(item)?.[0] ?? "";
        if (prefix || image) {
          const data = item.slice(prefix.length);
          const binary = decodeBase64(data);
          if (binary) {
            const hash = await store(binary);
            const spelling =
              binary.toString("base64") === data
                ? undefined
                : await store(Buffer.from(JSON.stringify(data)));
            return spelling === undefined
              ? ["base64", hash, prefix]
              : ["base64", hash, prefix, spelling];
          }
        }
        if (Buffer.byteLength(item, "utf8") >= threshold)
          return ["text", await store(Buffer.from(JSON.stringify(item)))];
        return item;
      }
      if (
        Array.isArray(item) &&
        item.length > 0 &&
        item.every(serializedMessage)
      ) {
        const hash = await nestedSequence(item, path);
        children.add(hash);
        return ["sequence", hash];
      }
      if (Array.isArray(item))
        return [
          "array",
          await Promise.all(
            item.map((entry, index) => visit(entry, [...path, index])),
          ),
        ];
      if (item !== null && typeof item === "object") {
        const imageData =
          item.type === "image" ||
          item.type === "image_url" ||
          item.source_type === "base64" ||
          (typeof item.media_type === "string" &&
            item.media_type.startsWith("image/"));
        return [
          "record",
          await Promise.all(
            Object.entries(item).map(
              async ([key, entry]): Promise<[string, Encoded]> => [
                key,
                await visit(
                  entry,
                  [...path, key],
                  imageData && (key === "data" || key === "base64"),
                ),
              ],
            ),
          ),
        ];
      }
      return item;
    };
    let payload: Payload;
    if (type === "json") {
      const tree = await visit(
        JSON.parse(Buffer.from(bytes).toString("utf8")) as Json,
      );
      if (references.size) throw new Error("消息序列位置缺失。");
      if (
        kind === "serialized" &&
        !forceNode &&
        objects.size === 0 &&
        children.size === 0 &&
        bytes.byteLength < threshold
      )
        return [type, bytes];
      const treeBytes = Buffer.from(JSON.stringify(tree));
      payload =
        treeBytes.byteLength >= threshold
          ? { type, treeObject: await store(treeBytes) }
          : { type, tree };
    } else {
      if (bytes.byteLength < threshold && kind === "serialized" && !forceNode)
        return [type, bytes];
      payload =
        bytes.byteLength < threshold
          ? { type, raw: Buffer.from(bytes).toString("hex") }
          : { type, object: await store(bytes) };
    }
    return nodeOf(
      kind,
      Buffer.from(JSON.stringify(payload)),
      children.size
        ? Buffer.byteLength(JSON.stringify(payload))
        : bytes.byteLength,
      [...children].sort(),
      [...objects].sort(),
    );
  }

  async decode(
    instanceId: string,
    type: string,
    bytes: Uint8Array | string,
  ): Promise<unknown> {
    if (type !== CONTENT_TYPE) return this.native.loadsTyped(type, bytes);
    if (typeof bytes === "string" || bytes.byteLength !== 32)
      throw new Error("内容根摘要无效。");
    const root = Buffer.from(bytes).toString("hex");
    const graph = await this.contentStore.getGraph(instanceId, root);
    const objects = await this.contentStore.getObjects(instanceId, [
      ...new Set([...graph.values()].flatMap((node) => node.objects)),
    ]);
    const load = (hash: string) => {
      const object = objects.get(hash);
      if (!object) throw new Error("内容对象缺失。");
      return object;
    };
    const readSequence = async (hash: string): Promise<Json[]> => {
      const tree = sequenceFromGraph(hash, graph);
      const values: Json[] = [];
      for (const leaf of messageLeaves(tree)) {
        const [type, bytes] = await readSerialized(leaf.hash);
        if (type !== "json") throw new Error("嵌套消息类型无效。");
        values.push(JSON.parse(Buffer.from(bytes).toString("utf8")) as Json);
      }
      return values;
    };
    const restore = async (item: Encoded): Promise<Json> => {
      if (!Array.isArray(item)) return item;
      switch (item[0]) {
        case "sequence":
          return readSequence(item[1]);
        case "array":
          return Promise.all(item[1].map(restore));
        case "record":
          return Object.fromEntries(
            await Promise.all(
              item[1].map(async ([key, value]) => [key, await restore(value)]),
            ),
          );
        case "text":
          return JSON.parse(
            Buffer.from(await load(item[1])).toString("utf8"),
          ) as string;
        case "base64": {
          const binary = Buffer.from(await load(item[1]));
          return (
            item[2] +
            (item[3]
              ? (JSON.parse(
                  Buffer.from(await load(item[3])).toString("utf8"),
                ) as string)
              : binary.toString("base64"))
          );
        }
      }
    };
    const readSerialized = async (hash: string): Promise<Serialized> => {
      const node = graph.get(hash);
      if (!node || node.kind === "seq") throw new Error("内容值节点缺失。");
      const payload = JSON.parse(node.payload.toString("utf8")) as Payload;
      if (payload.object) return [payload.type, load(payload.object)];
      if (payload.raw !== undefined)
        return [payload.type, Buffer.from(payload.raw, "hex")];
      const tree = payload.treeObject
        ? (JSON.parse(
            Buffer.from(await load(payload.treeObject)).toString("utf8"),
          ) as Encoded)
        : payload.tree;
      if (tree === undefined) throw new Error("内容节点正文缺失。");
      return [payload.type, Buffer.from(JSON.stringify(await restore(tree)))];
    };
    if (graph.get(root)?.kind === "seq") {
      const result: unknown[] = [];
      for (const leaf of messageLeaves(sequenceFromGraph(root, graph))) {
        const value = await this.native.loadsTyped(
          ...(await readSerialized(leaf.hash)),
        );
        const message =
          BaseMessage.isInstance(value) && value.id != null
            ? immutableMessage(value)
            : value;
        if (isImmutableMessage(message))
          this.messageVersions.set(message, { instanceId, hash: leaf.hash });
        result.push(message);
      }
      return result;
    }
    return this.native.loadsTyped(...(await readSerialized(root)));
  }
}
