import { createHash } from "node:crypto";
import type pg from "pg";
import {
  type BlobStore,
  HARNESS_CONTENT_BUCKET,
} from "../../features/blob/types.js";
import { withHarnessInstanceLock } from "./content-lock.js";

export function contentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type ContentNodeKind = "serialized" | "message" | "seq";
export type ContentNode = {
  hash: string;
  kind: ContentNodeKind;
  payload: Buffer;
  logicalBytes: number;
  children: readonly string[];
  objects: readonly string[];
};

export function nodeHash(kind: ContentNodeKind, payload: Uint8Array): string {
  const prefix =
    kind === "serialized" ? "kfw-value-v1\0" : `kfw-value-v1:${kind}\0`;
  return contentHash(Buffer.concat([Buffer.from(prefix), payload]));
}

function digestBytes(hash: string): Buffer {
  if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error("内容摘要无效。");
  return Buffer.from(hash, "hex");
}

export class ContentStorage {
  constructor(
    private readonly pool: pg.Pool,
    private readonly blob: BlobStore,
    private readonly lockPool: pg.Pool = pool,
  ) {}

  /** 事件事务持有 GC 锁时必须仍能从数据池获取连接。 */
  assertIndependentLockPool(eventPool: pg.Pool): void {
    if (this.lockPool === this.pool || this.lockPool === eventPool)
      throw new Error("PgAgentEventStore 需要独立的 lockPool。");
  }

  withSharedLock<T>(
    instanceId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return withHarnessInstanceLock(this.lockPool, instanceId, false, operation);
  }

  private path(instanceId: string, hash: string): string {
    digestBytes(hash);
    return `${instanceId}/${HARNESS_CONTENT_BUCKET}/${hash}`;
  }

  async putObject(instanceId: string, bytes: Uint8Array): Promise<string> {
    return this.withSharedLock(instanceId, () =>
      this.publishObject(instanceId, bytes),
    );
  }

  private async publishObject(
    instanceId: string,
    bytes: Uint8Array,
  ): Promise<string> {
    const hash = contentHash(bytes);
    const existing = await this.pool.query(
      "SELECT 1 FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=$2 AND deleting_at IS NULL",
      [instanceId, digestBytes(hash)],
    );
    if (!existing.rowCount) {
      await this.blob
        .bucket(HARNESS_CONTENT_BUCKET)
        .upload(this.path(instanceId, hash), bytes);
      await this.pool.query(
        `INSERT INTO langgraph.content_objects(instance_id, sha256, byte_length, storage_codec, stored_length)
         VALUES ($1, $2, $3, 'identity', $3) ON CONFLICT (instance_id,sha256) DO UPDATE SET deleting_at=NULL`,
        [instanceId, digestBytes(hash), bytes.byteLength],
      );
      await this.pool.query(
        "DELETE FROM langgraph.storage_cleanup_jobs WHERE instance_id=$1 AND target_kind='object' AND target_key=$2",
        [instanceId, hash],
      );
    }
    const stored = await this.getObject(instanceId, hash);
    if (!Buffer.from(stored).equals(bytes))
      throw new Error("内容对象字节冲突。");
    return hash;
  }

  async getObject(instanceId: string, hash: string): Promise<Uint8Array> {
    const object = (await this.getObjects(instanceId, [hash])).get(hash);
    if (!object) throw new Error("内容对象缺失。");
    return object;
  }

  async getObjects(
    instanceId: string,
    hashes: readonly string[],
  ): Promise<Map<string, Uint8Array>> {
    if (!hashes.length) return new Map();
    return this.withSharedLock(instanceId, () =>
      this.readObjects(instanceId, hashes),
    );
  }

  private async readObjects(
    instanceId: string,
    hashes: readonly string[],
  ): Promise<Map<string, Uint8Array>> {
    const result = await this.pool.query<{
      sha256: Buffer;
      byte_length: string;
      stored_length: string;
      storage_codec: string;
    }>(
      "SELECT sha256,byte_length,stored_length,storage_codec FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=ANY($2::bytea[]) AND deleting_at IS NULL",
      [instanceId, hashes.map(digestBytes)],
    );
    if (result.rows.length !== hashes.length)
      throw new Error("内容对象记录缺失。");
    const objects = new Map<string, Uint8Array>();
    for (const object of result.rows) {
      const hash = object.sha256.toString("hex");
      if (
        object.storage_codec !== "identity" ||
        object.byte_length !== object.stored_length
      )
        throw new Error("内容对象记录缺失或格式不受支持。");
      const length = Number(object.byte_length);
      const bytes = await this.blob
        .bucket(HARNESS_CONTENT_BUCKET)
        .download(this.path(instanceId, hash), { maxBytes: length });
      if (bytes.byteLength !== length || contentHash(bytes) !== hash)
        throw new Error("内容对象摘要或长度不一致。");
      objects.set(hash, bytes);
    }
    return objects;
  }

  async putNodes(
    instanceId: string,
    nodes: readonly ContentNode[],
  ): Promise<void> {
    if (!nodes.length) return;
    return this.withSharedLock(instanceId, () =>
      this.publishNodes(instanceId, nodes),
    );
  }

  private async publishNodes(
    instanceId: string,
    nodes: readonly ContentNode[],
  ): Promise<void> {
    const unique = [
      ...new Map(nodes.map((node) => [node.hash, node])).values(),
    ].sort((left, right) => left.hash.localeCompare(right.hash));
    if (!unique.length) return;
    const keys = unique.map((node) => digestBytes(node.hash));
    const edges = unique.flatMap((node) => [
      ...node.children.map((hash, slot) => ({
        parent: digestBytes(node.hash),
        slot,
        child: digestBytes(hash),
        object: null,
      })),
      ...node.objects.map((hash, index) => ({
        parent: digestBytes(node.hash),
        slot: node.children.length + index,
        child: null,
        object: digestBytes(hash),
      })),
    ]);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO langgraph.value_nodes(instance_id,node_hash,format_version,kind,payload,logical_bytes)
         SELECT $1,hash,1,kind,payload,bytes FROM unnest($2::bytea[],$3::text[],$4::bytea[],$5::bigint[]) AS n(hash,kind,payload,bytes)
         ON CONFLICT DO NOTHING`,
        [
          instanceId,
          keys,
          unique.map((node) => node.kind),
          unique.map((node) => node.payload),
          unique.map((node) => node.logicalBytes),
        ],
      );
      const result = await client.query<{
        node_hash: Buffer;
        payload: Buffer;
        logical_bytes: string;
        kind: string;
      }>(
        "SELECT node_hash,payload,logical_bytes,kind FROM langgraph.value_nodes WHERE instance_id=$1 AND node_hash=ANY($2::bytea[])",
        [instanceId, keys],
      );
      const expected = new Map(unique.map((node) => [node.hash, node]));
      if (
        result.rows.length !== unique.length ||
        result.rows.some((row) => {
          const node = expected.get(row.node_hash.toString("hex"));
          return (
            !node ||
            !row.payload.equals(node.payload) ||
            Number(row.logical_bytes) !== node.logicalBytes ||
            row.kind !== node.kind
          );
        })
      )
        throw new Error("内容节点摘要冲突。");
      if (edges.length)
        await client.query(
          `INSERT INTO langgraph.value_node_edges(instance_id,parent_hash,slot,child_hash,object_sha256)
         SELECT $1,parent,slot,child,object FROM unnest($2::bytea[],$3::integer[],$4::bytea[],$5::bytea[]) AS e(parent,slot,child,object) ON CONFLICT DO NOTHING`,
          [
            instanceId,
            edges.map((edge) => edge.parent),
            edges.map((edge) => edge.slot),
            edges.map((edge) => edge.child),
            edges.map((edge) => edge.object),
          ],
        );
      const actual = await client.query<{
        parent_hash: Buffer;
        slot: number;
        child_hash: Buffer | null;
        object_sha256: Buffer | null;
      }>(
        "SELECT parent_hash,slot,child_hash,object_sha256 FROM langgraph.value_node_edges WHERE instance_id=$1 AND parent_hash=ANY($2::bytea[]) ORDER BY parent_hash,slot",
        [instanceId, keys],
      );
      if (
        actual.rows.length !== edges.length ||
        actual.rows.some((row) => {
          const node = expected.get(row.parent_hash.toString("hex"));
          if (!node) return true;
          return row.slot < node.children.length
            ? row.child_hash?.toString("hex") !== node.children[row.slot]
            : row.object_sha256?.toString("hex") !==
                node.objects[row.slot - node.children.length];
        })
      )
        throw new Error("内容节点关系冲突。");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getGraph(
    instanceId: string,
    hash: string,
  ): Promise<Map<string, ContentNode>> {
    return this.withSharedLock(instanceId, () =>
      this.readGraph(instanceId, hash),
    );
  }

  private async readGraph(
    instanceId: string,
    hash: string,
  ): Promise<Map<string, ContentNode>> {
    const result = await this.pool.query<{
      node_hash: Buffer;
      payload: Buffer;
      kind: ContentNodeKind;
      format_version: number;
      logical_bytes: string;
      children: string[];
      objects: string[];
    }>(
      `WITH RECURSIVE reachable(hash) AS (
         SELECT $2::bytea UNION SELECT e.child_hash FROM reachable r
          JOIN langgraph.value_node_edges e ON e.instance_id=$1 AND e.parent_hash=r.hash WHERE e.child_hash IS NOT NULL
       ) SELECT n.node_hash,n.payload,n.kind,n.format_version,n.logical_bytes,
         ARRAY(SELECT encode(e.child_hash,'hex') FROM langgraph.value_node_edges e WHERE e.instance_id=$1 AND e.parent_hash=n.node_hash AND e.child_hash IS NOT NULL ORDER BY e.slot) AS children,
         ARRAY(SELECT encode(e.object_sha256,'hex') FROM langgraph.value_node_edges e WHERE e.instance_id=$1 AND e.parent_hash=n.node_hash AND e.object_sha256 IS NOT NULL ORDER BY e.slot) AS objects
       FROM reachable r JOIN langgraph.value_nodes n ON n.instance_id=$1 AND n.node_hash=r.hash`,
      [instanceId, digestBytes(hash)],
    );
    const graph = new Map<string, ContentNode>();
    for (const row of result.rows) {
      const key = row.node_hash.toString("hex");
      if (
        row.format_version !== 1 ||
        !["serialized", "message", "seq"].includes(row.kind) ||
        nodeHash(row.kind, row.payload) !== key
      )
        throw new Error("内容节点摘要不一致。");
      graph.set(key, {
        hash: key,
        kind: row.kind,
        payload: row.payload,
        logicalBytes: Number(row.logical_bytes),
        children: row.children,
        objects: row.objects,
      });
    }
    if (!graph.has(hash)) throw new Error("内容节点缺失。");
    return graph;
  }
}
