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
}
