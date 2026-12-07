import type { PersistenceService } from "../../features/persistence/types.js";

type ContentCounts = {
  object_count: string;
  object_bytes: string;
  node_count: string;
  node_bytes: string;
};

function counts(row: ContentCounts) {
  return {
    objectCount: Number(row.object_count),
    objectBytes: Number(row.object_bytes),
    nodeCount: Number(row.node_count),
    nodeLogicalBytes: Number(row.node_bytes),
  };
}

// 节点自身编码字节与正文分别计量，排除节点中已经外置的重复原文。
export function taskCapacity(
  count: ReturnType<typeof counts>,
  inlineBytes: number,
  warnBytes: number,
) {
  const logicalBytes = count.objectBytes + count.nodeLogicalBytes + inlineBytes;
  return {
    ...count,
    inlineBytes,
    logicalBytes,
    warnBytes,
    overWarning: logicalBytes > warnBytes,
  };
}

export function createHarnessStorageMetrics(persistence: PersistenceService) {
  return {
    async instance(instanceId: string) {
      const scoped = persistence.forInstance(instanceId);
      const [row] = await scoped.query<ContentCounts>(`
        SELECT (SELECT count(*) FROM langgraph.content_objects WHERE instance_id=:instance) AS object_count,
          (SELECT coalesce(sum(byte_length),0) FROM langgraph.content_objects WHERE instance_id=:instance) AS object_bytes,
          (SELECT count(*) FROM langgraph.value_nodes WHERE instance_id=:instance)
            + (SELECT count(*) FROM public.agent_session_events WHERE instance_id=:instance) AS node_count,
          (SELECT coalesce(sum(octet_length(payload)),0) FROM langgraph.value_nodes WHERE instance_id=:instance)
            + (SELECT coalesce(sum(octet_length(convert_to(payload::text,'UTF8'))),0) FROM public.agent_session_events WHERE instance_id=:instance) AS node_bytes`);
      if (!row) throw new Error("无法读取实例内容容量。");
      const relations = await persistence.query<{
        relation: string;
        physical_bytes: string;
      }>(`
        SELECT c.relname AS relation,pg_total_relation_size(c.oid) AS physical_bytes FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='r' AND (
          n.nspname='langgraph'
          OR (n.nspname='public' AND c.relname IN ('agent_session_events','agent_session_branches','agent_event_content_refs'))
        ) ORDER BY c.relname`);
      return {
        instance: counts(row),
        pgRelations: relations.map((relation) => ({
          relation: relation.relation,
          physicalBytes: Number(relation.physical_bytes),
        })),
      };
    },
    async task(instanceId: string, rootTaskId: string, warnBytes: number) {
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<ContentCounts & { inline_bytes: string }>(
          `
        WITH RECURSIVE owned AS (
          SELECT thread_id FROM langgraph.thread_owners
          WHERE instance_id=:instance AND root_task_id=$1 AND status='active'
        ), reachable(hash) AS (
          SELECT node_hash FROM langgraph.checkpoint_storage_roots WHERE instance_id=:instance AND thread_id IN (SELECT thread_id FROM owned)
          UNION SELECT e.child_hash FROM reachable r JOIN langgraph.value_node_edges e
            ON e.instance_id=:instance AND e.parent_hash=r.hash WHERE e.child_hash IS NOT NULL
        ), events AS MATERIALIZED (
          SELECT id, octet_length(convert_to(payload::text,'UTF8')) AS payload_bytes
          FROM public.agent_session_events
          WHERE instance_id=:instance AND thread_id IN (SELECT thread_id FROM owned)
        ), objects(hash) AS (
          SELECT e.object_sha256 FROM reachable r JOIN langgraph.value_node_edges e
            ON e.instance_id=:instance AND e.parent_hash=r.hash WHERE e.object_sha256 IS NOT NULL
          UNION SELECT object_sha256 FROM langgraph.snapshot_references WHERE instance_id=:instance AND root_task_id=$1
          UNION SELECT r.object_sha256 FROM public.agent_event_content_refs r
            JOIN events e ON e.id=r.event_id
            WHERE r.instance_id=:instance
        ), inline_values AS (
          SELECT octet_length(blob) AS bytes FROM langgraph.checkpoint_blobs WHERE thread_id IN (SELECT thread_id FROM owned) AND type<>'kfw-value-v1'
          UNION ALL SELECT octet_length(blob) AS bytes FROM langgraph.checkpoint_writes WHERE thread_id IN (SELECT thread_id FROM owned) AND type<>'kfw-value-v1'
          UNION ALL SELECT octet_length(convert_to(checkpoint::text,'UTF8')) AS bytes FROM langgraph.checkpoints WHERE thread_id IN (SELECT thread_id FROM owned)
          UNION ALL SELECT octet_length(convert_to(metadata::text,'UTF8')) AS bytes FROM langgraph.checkpoints WHERE thread_id IN (SELECT thread_id FROM owned)
          UNION ALL SELECT payload_bytes AS bytes FROM events
        ) SELECT
          (SELECT count(*) FROM objects) AS object_count,
          (SELECT coalesce(sum(byte_length),0) FROM langgraph.content_objects WHERE instance_id=:instance AND sha256 IN (SELECT hash FROM objects)) AS object_bytes,
          (SELECT count(*) FROM reachable) AS node_count,
          (SELECT coalesce(sum(octet_length(payload)),0) FROM langgraph.value_nodes WHERE instance_id=:instance AND node_hash IN (SELECT hash FROM reachable)) AS node_bytes,
          (SELECT coalesce(sum(bytes),0) FROM inline_values) AS inline_bytes
        WHERE EXISTS (SELECT 1 FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1 AND root_session_id=id AND deleted_at IS NULL)`,
          [rootTaskId],
        );
      return row
        ? {
            rootTaskId,
            ...taskCapacity(counts(row), Number(row.inline_bytes), warnBytes),
          }
        : undefined;
    },
  };
}
