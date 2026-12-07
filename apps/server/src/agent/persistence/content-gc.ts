import type pg from "pg";
import type { BlobStore } from "../../features/blob/types.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import {
  assertHarnessInstanceLockAlive,
  currentHarnessInstanceLockSignal,
  withHarnessInstanceLock,
} from "./content-lock.js";

export type ContentGcOptions = {
  harnessOrphanGraceMs: number;
  harnessGcBatchSize: number;
};

export function expiredOrphan(
  name: string,
  modifiedAt: number,
  now: number,
  graceMs: number,
): boolean {
  return (
    (/^[a-f0-9]{64}$/u.test(name) ||
      /^\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pending$/u.test(
        name,
      )) &&
    modifiedAt <= now - graceMs
  );
}

export class ContentGc {
  constructor(
    private readonly deps: {
      pool: pg.Pool;
      lockPool: pg.Pool;
      blob: BlobStore;
      deleteThread: (threadId: string) => Promise<void>;
    },
  ) {}

  async collect(instanceId: string, options: ContentGcOptions) {
    const orphanCandidates = await this.findOrphans(instanceId, options);
    return withHarnessInstanceLock(
      this.deps.lockPool,
      instanceId,
      true,
      async (client) => {
        const batchSize = options.harnessGcBatchSize;
        const threadResult = await this.collectThreads(
          client,
          instanceId,
          batchSize,
        );
        const nodes = await this.collectNodes(client, instanceId, batchSize);
        const events = await this.collectEvents(client, instanceId, batchSize);
        const objectResult = await this.collectObjects(
          client,
          instanceId,
          batchSize,
        );
        const orphanResult = await this.collectOrphans(
          client,
          instanceId,
          options,
          orphanCandidates,
        );
        const firstError =
          threadResult.firstError ??
          objectResult.firstError ??
          orphanResult.firstError;
        if (firstError) throw firstError;
        return {
          threads: threadResult.cleaned,
          nodes,
          events,
          objects: objectResult.cleaned,
          orphans: orphanResult.cleaned,
        };
      },
    );
  }

  private async collectThreads(
    client: pg.PoolClient,
    instanceId: string,
    batchSize: number,
  ) {
    const result = await client.query<{ thread_id: string }>(
      `SELECT o.thread_id FROM langgraph.thread_owners o
       JOIN langgraph.storage_cleanup_jobs j ON j.instance_id=o.instance_id AND j.target_kind='thread' AND j.target_key=o.thread_id
       WHERE o.instance_id=$1 AND o.status='revoked' AND NOT EXISTS (
         SELECT 1 FROM langgraph.thread_references r WHERE r.instance_id=o.instance_id AND r.thread_id=o.thread_id
       ) ORDER BY CASE WHEN j.status='failed' THEN 1 ELSE 0 END, j.updated_at ASC, j.id ASC LIMIT $2`,
      [instanceId, batchSize],
    );
    let cleaned = 0;
    let firstError: unknown;
    for (const { thread_id } of result.rows) {
      await assertHarnessInstanceLockAlive(client, instanceId);
      try {
        await this.deps.deleteThread(thread_id);
        await client.query(
          `WITH cleared AS (UPDATE langgraph.thread_owners SET root_task_id=NULL,updated_at=now() WHERE instance_id=$1 AND thread_id=$2 AND status='revoked')
           DELETE FROM langgraph.storage_cleanup_jobs WHERE instance_id=$1 AND target_kind='thread' AND target_key=$2`,
          [instanceId, thread_id],
        );
        cleaned++;
      } catch (error) {
        if (currentHarnessInstanceLockSignal(instanceId)?.aborted) throw error;
        firstError ??= error;
        await this.recordFailure(client, instanceId, "thread", thread_id);
      }
    }
    return { cleaned, firstError };
  }

  private async collectNodes(
    client: pg.PoolClient,
    instanceId: string,
    batchSize: number,
  ) {
    // 无根的 DAG 从没有入边的节点开始逐批移除，避免违反子节点外键。
    const result = await client.query(
      `WITH RECURSIVE reachable(hash) AS (
         SELECT node_hash FROM langgraph.checkpoint_storage_roots WHERE instance_id=$1
         UNION
         SELECT e.child_hash FROM reachable r JOIN langgraph.value_node_edges e
           ON e.instance_id=$1 AND e.parent_hash=r.hash WHERE e.child_hash IS NOT NULL
       ), candidates AS (
         SELECT n.node_hash FROM langgraph.value_nodes n WHERE n.instance_id=$1
           AND NOT EXISTS (SELECT 1 FROM reachable r WHERE r.hash=n.node_hash)
           AND NOT EXISTS (SELECT 1 FROM langgraph.value_node_edges e WHERE e.instance_id=$1 AND e.child_hash=n.node_hash)
         ORDER BY n.node_hash LIMIT $2
       ) DELETE FROM langgraph.value_nodes n USING candidates c WHERE n.instance_id=$1 AND n.node_hash=c.node_hash`,
      [instanceId, batchSize],
    );
    return result.rowCount ?? 0;
  }

  private async collectEvents(
    client: pg.PoolClient,
    instanceId: string,
    batchSize: number,
  ) {
    // 从不可达树的最深层开始取一批，确保父事件不会先于任何仍存活的子事件删除。
    const result = await client.query(
      `WITH RECURSIVE reachable(id) AS (
      SELECT head_event_id FROM public.agent_session_branches WHERE instance_id=$1 AND head_event_id IS NOT NULL
      UNION SELECT preparation_head_event_id FROM public.agent_session_branches WHERE instance_id=$1 AND preparation_head_event_id IS NOT NULL
      UNION SELECT e.parent_event_id FROM reachable r JOIN public.agent_session_events e ON e.instance_id=$1 AND e.id=r.id WHERE e.parent_event_id IS NOT NULL
    ), dead(id,depth) AS (
      SELECT e.id,0 FROM public.agent_session_events e WHERE e.instance_id=$1
        AND NOT EXISTS (SELECT 1 FROM reachable r WHERE r.id=e.id)
        AND (e.parent_event_id IS NULL OR EXISTS (SELECT 1 FROM reachable r WHERE r.id=e.parent_event_id))
      UNION ALL SELECT e.id,d.depth+1 FROM dead d JOIN public.agent_session_events e ON e.instance_id=$1 AND e.parent_event_id=d.id
    ), candidates AS (
      SELECT id FROM dead ORDER BY depth DESC,id LIMIT $2
    ) DELETE FROM public.agent_session_events e USING candidates c WHERE e.instance_id=$1 AND e.id=c.id`,
      [instanceId, batchSize],
    );
    return result.rowCount ?? 0;
  }

  private async collectObjects(
    client: pg.PoolClient,
    instanceId: string,
    batchSize: number,
  ) {
    const result = await client.query<{ hash: string }>(
      `WITH candidates AS (
         SELECT o.sha256, j.status AS job_status, j.updated_at AS job_updated_at
         FROM langgraph.content_objects o
         LEFT JOIN langgraph.storage_cleanup_jobs j
           ON j.instance_id=o.instance_id AND j.target_kind='object' AND j.target_key=encode(o.sha256,'hex')
         WHERE o.instance_id=$1
           AND NOT EXISTS (SELECT 1 FROM langgraph.value_node_edges e WHERE e.instance_id=$1 AND e.object_sha256=o.sha256)
           AND NOT EXISTS (SELECT 1 FROM langgraph.snapshot_references r WHERE r.instance_id=$1 AND r.object_sha256=o.sha256)
           AND NOT EXISTS (SELECT 1 FROM public.agent_event_content_refs r WHERE r.instance_id=$1 AND r.object_sha256=o.sha256)
           AND NOT EXISTS (SELECT 1 FROM public.context_model_requests r WHERE r.instance_id=$1 AND r.full_state_sha256=o.sha256)
         ORDER BY CASE WHEN j.status='failed' THEN 1 ELSE 0 END, j.updated_at ASC NULLS FIRST, o.deleting_at NULLS LAST, o.sha256 LIMIT $2
       ), marked AS (
         UPDATE langgraph.content_objects o SET deleting_at=COALESCE(deleting_at,now()) FROM candidates c
         WHERE o.instance_id=$1 AND o.sha256=c.sha256 RETURNING encode(o.sha256,'hex') AS hash
       ), jobs AS (
         INSERT INTO langgraph.storage_cleanup_jobs(instance_id,target_kind,target_key)
         SELECT $1,'object',hash FROM marked ON CONFLICT DO NOTHING
       ) SELECT hash FROM marked`,
      [instanceId, batchSize],
    );
    const bucket = this.deps.blob.bucket(HARNESS_CONTENT_BUCKET);
    let cleaned = 0;
    let firstError: unknown;
    for (const { hash } of result.rows) {
      // 删除物理文件前复检连接与 deleting_at，避免失锁后误删被新写入复活的对象。
      await assertHarnessInstanceLockAlive(client, instanceId);
      const stillDeleting = await client.query<{ ok: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM langgraph.content_objects o
           WHERE o.instance_id=$1 AND o.sha256=decode($2,'hex') AND o.deleting_at IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM langgraph.value_node_edges e WHERE e.instance_id=$1 AND e.object_sha256=o.sha256)
             AND NOT EXISTS (SELECT 1 FROM langgraph.snapshot_references r WHERE r.instance_id=$1 AND r.object_sha256=o.sha256)
           AND NOT EXISTS (SELECT 1 FROM public.agent_event_content_refs r WHERE r.instance_id=$1 AND r.object_sha256=o.sha256)
           AND NOT EXISTS (SELECT 1 FROM public.context_model_requests r WHERE r.instance_id=$1 AND r.full_state_sha256=o.sha256)
         ) AS ok`,
        [instanceId, hash],
      );
      if (!stillDeleting.rows[0]?.ok) continue;
      try {
        await bucket.remove([
          `${instanceId}/${HARNESS_CONTENT_BUCKET}/${hash}`,
        ]);
        await client.query(
          `WITH removed AS (
          DELETE FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=decode($2,'hex') AND deleting_at IS NOT NULL RETURNING sha256
        ) DELETE FROM langgraph.storage_cleanup_jobs WHERE instance_id=$1 AND target_kind='object' AND target_key=$2`,
          [instanceId, hash],
        );
        cleaned++;
      } catch (error) {
        if (currentHarnessInstanceLockSignal(instanceId)?.aborted) throw error;
        firstError ??= error;
        await this.recordFailure(client, instanceId, "object", hash);
      }
    }
    return { cleaned, firstError };
  }

  private async findOrphans(instanceId: string, options: ContentGcOptions) {
    const prefix = `${instanceId}/${HARNESS_CONTENT_BUCKET}/`;
    const provider = this.deps.blob.resolveNamespace(
      HARNESS_CONTENT_BUCKET,
      `${prefix}file`,
    )?.provider;
    if (!provider?.listFiles || !provider.fileModifiedAt)
      throw new Error("Harness 文件回收能力未装配。");
    const now = Date.now();
    const candidates: string[] = [];
    for await (const file of provider.listFiles(instanceId)) {
      if (
        !expiredOrphan(
          file.name,
          file.modifiedAt,
          now,
          options.harnessOrphanGraceMs,
        )
      )
        continue;
      if (!file.name.endsWith(".pending")) {
        const registered = await this.deps.pool.query(
          "SELECT 1 FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=decode($2,'hex')",
          [instanceId, file.name],
        );
        if (registered.rowCount) continue;
      }
      candidates.push(file.name);
      if (candidates.length >= options.harnessGcBatchSize) break;
    }
    return { provider, prefix, candidates };
  }

  private async collectOrphans(
    client: pg.PoolClient,
    instanceId: string,
    options: ContentGcOptions,
    scan: Awaited<ReturnType<ContentGc["findOrphans"]>>,
  ) {
    let cleaned = 0;
    let firstError: unknown;
    for (const name of scan.candidates) {
      await assertHarnessInstanceLockAlive(client, instanceId);
      const path = `${scan.prefix}${name}`;
      const modifiedAt = await scan.provider.fileModifiedAt?.(path);
      if (
        modifiedAt === undefined ||
        !expiredOrphan(
          name,
          modifiedAt,
          Date.now(),
          options.harnessOrphanGraceMs,
        )
      )
        continue;
      if (!name.endsWith(".pending")) {
        const registered = await client.query(
          "SELECT 1 FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=decode($2,'hex')",
          [instanceId, name],
        );
        if (registered.rowCount) continue;
      }
      await assertHarnessInstanceLockAlive(client, instanceId);
      try {
        await scan.provider.remove([path]);
        cleaned++;
      } catch (error) {
        if (currentHarnessInstanceLockSignal(instanceId)?.aborted) throw error;
        firstError ??= error;
      }
    }
    return { cleaned, firstError };
  }

  private async recordFailure(
    client: pg.PoolClient,
    instanceId: string,
    kind: string,
    key: string,
  ) {
    await client.query(
      "UPDATE langgraph.storage_cleanup_jobs SET status='failed',last_error='cleanup_failed',updated_at=now() WHERE instance_id=$1 AND target_kind=$2 AND target_key=$3",
      [instanceId, kind, key],
    );
  }
}
