import { createHash } from "node:crypto";
import type pg from "pg";
import {
  type BlobStore,
  HARNESS_CONTENT_BUCKET,
} from "../../features/blob/types.js";

export function contentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function digestBytes(hash: string): Buffer {
  if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error("内容摘要无效。");
  return Buffer.from(hash, "hex");
}

export class ContentStorage {
  constructor(
    private readonly pool: pg.Pool,
    private readonly blob: BlobStore,
  ) {}

  private path(instanceId: string, hash: string): string {
    digestBytes(hash);
    return `${instanceId}/${HARNESS_CONTENT_BUCKET}/${hash}`;
  }

  async putObject(instanceId: string, bytes: Uint8Array): Promise<string> {
    const hash = contentHash(bytes);
    await this.blob
      .bucket(HARNESS_CONTENT_BUCKET)
      .upload(this.path(instanceId, hash), bytes);
    await this.pool.query(
      `INSERT INTO langgraph.content_objects(instance_id, sha256, byte_length, storage_codec, stored_length)
       VALUES ($1, $2, $3, 'identity', $3) ON CONFLICT DO NOTHING`,
      [instanceId, digestBytes(hash), bytes.byteLength],
    );
    const stored = await this.getObject(instanceId, hash);
    if (!Buffer.from(stored).equals(bytes))
      throw new Error("内容对象字节冲突。");
    return hash;
  }

  async getObject(instanceId: string, hash: string): Promise<Uint8Array> {
    const result = await this.pool.query<{
      byte_length: string;
      stored_length: string;
      storage_codec: string;
    }>(
      "SELECT byte_length, stored_length, storage_codec FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=$2",
      [instanceId, digestBytes(hash)],
    );
    const object = result.rows[0];
    if (
      !object ||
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
    return bytes;
  }

  async putNode(
    instanceId: string,
    payload: Uint8Array,
    logicalBytes: number,
    objects: readonly string[],
  ): Promise<string> {
    const hash = contentHash(
      Buffer.concat([Buffer.from("kfw-value-v1\0"), payload]),
    );
    const key = digestBytes(hash);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO langgraph.value_nodes(instance_id,node_hash,format_version,kind,payload,logical_bytes)
         VALUES ($1,$2,1,'serialized',$3,$4) ON CONFLICT DO NOTHING`,
        [instanceId, key, Buffer.from(payload), logicalBytes],
      );
      const result = await client.query<{
        payload: Buffer;
        logical_bytes: string;
        kind: string;
      }>(
        "SELECT payload,logical_bytes,kind FROM langgraph.value_nodes WHERE instance_id=$1 AND node_hash=$2",
        [instanceId, key],
      );
      const node = result.rows[0];
      if (
        !node ||
        !node.payload.equals(payload) ||
        Number(node.logical_bytes) !== logicalBytes ||
        node.kind !== "serialized"
      )
        throw new Error("内容节点摘要冲突。");
      for (const [slot, object] of objects.entries()) {
        await client.query(
          `INSERT INTO langgraph.value_node_edges(instance_id,parent_hash,slot,object_sha256)
           VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [instanceId, key, slot, digestBytes(object)],
        );
      }
      const edges = await client.query<{ object_sha256: Buffer }>(
        "SELECT object_sha256 FROM langgraph.value_node_edges WHERE instance_id=$1 AND parent_hash=$2 ORDER BY slot",
        [instanceId, key],
      );
      if (
        edges.rows.length !== objects.length ||
        edges.rows.some(
          (edge, index) =>
            edge.object_sha256?.toString("hex") !== objects[index],
        )
      )
        throw new Error("内容节点关系冲突。");
      await client.query("COMMIT");
      return hash;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getNode(instanceId: string, hash: string): Promise<Buffer> {
    const result = await this.pool.query<{
      payload: Buffer;
      kind: string;
      format_version: number;
    }>(
      "SELECT payload,kind,format_version FROM langgraph.value_nodes WHERE instance_id=$1 AND node_hash=$2",
      [instanceId, digestBytes(hash)],
    );
    const node = result.rows[0];
    if (
      !node ||
      node.kind !== "serialized" ||
      node.format_version !== 1 ||
      contentHash(
        Buffer.concat([Buffer.from("kfw-value-v1\0"), node.payload]),
      ) !== hash
    )
      throw new Error("内容节点缺失或摘要不一致。");
    return node.payload;
  }
}
