CREATE TABLE langgraph.storage_migration_progress (
  migration_key text PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  row_kind text NOT NULL CHECK (row_kind IN ('blob', 'write', 'checkpoint', 'snapshot')),
  thread_id text NOT NULL,
  source_digest bytea NOT NULL CHECK (octet_length(source_digest) = 32),
  value_digest bytea NOT NULL CHECK (octet_length(value_digest) = 32),
  target_digest bytea NOT NULL CHECK (octet_length(target_digest) = 32),
  target_node_hash bytea CHECK (octet_length(target_node_hash) = 32),
  status text NOT NULL CHECK (status = 'converted'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX storage_migration_progress_thread_idx ON langgraph.storage_migration_progress(instance_id, thread_id);

-- 业务已撤销的 thread 不再保留迁移摘要；物理记录仍由 Phase 4 GC 回收。
CREATE FUNCTION langgraph.release_thread_migration_progress() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'revoked' THEN
    DELETE FROM langgraph.storage_migration_progress
    WHERE instance_id=NEW.instance_id AND thread_id=NEW.thread_id AND row_kind<>'snapshot';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER release_thread_migration_progress AFTER UPDATE OF status ON langgraph.thread_owners
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION langgraph.release_thread_migration_progress();

CREATE FUNCTION langgraph.release_snapshot_migration_progress() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM langgraph.storage_migration_progress
  WHERE instance_id=OLD.instance_id AND thread_id=OLD.root_task_id::text AND row_kind='snapshot'
    AND migration_key::jsonb->>4=OLD.snapshot_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER release_snapshot_migration_progress AFTER DELETE ON langgraph.snapshot_references
FOR EACH ROW EXECUTE FUNCTION langgraph.release_snapshot_migration_progress();
