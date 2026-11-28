CREATE TABLE langgraph.content_objects (
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  byte_length bigint NOT NULL CHECK (byte_length >= 0),
  storage_codec text NOT NULL CHECK (storage_codec = 'identity'),
  stored_length bigint NOT NULL CHECK (stored_length = byte_length),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, sha256)
);

CREATE TABLE langgraph.value_nodes (
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  node_hash bytea NOT NULL CHECK (octet_length(node_hash) = 32),
  format_version integer NOT NULL CHECK (format_version = 1),
  kind text NOT NULL,
  payload bytea NOT NULL,
  logical_bytes bigint NOT NULL CHECK (logical_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, node_hash)
);

CREATE TABLE langgraph.value_node_edges (
  instance_id uuid NOT NULL,
  parent_hash bytea NOT NULL,
  slot integer NOT NULL CHECK (slot >= 0),
  child_hash bytea,
  object_sha256 bytea,
  PRIMARY KEY (instance_id, parent_hash, slot),
  FOREIGN KEY (instance_id, parent_hash) REFERENCES langgraph.value_nodes ON DELETE CASCADE,
  FOREIGN KEY (instance_id, child_hash) REFERENCES langgraph.value_nodes,
  FOREIGN KEY (instance_id, object_sha256) REFERENCES langgraph.content_objects,
  CHECK (num_nonnulls(child_hash, object_sha256) = 1)
);

CREATE TABLE langgraph.thread_owners (
  thread_id text PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  root_task_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_generation bigint NOT NULL DEFAULT 0 CHECK (revoked_generation >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, thread_id)
);

INSERT INTO langgraph.thread_owners (thread_id, instance_id, root_task_id)
SELECT c.thread_id, c.instance_id, COALESCE(s.root_session_id, c.id)
FROM public.chat_sessions c LEFT JOIN public.code_ui_sessions s ON s.instance_id=c.instance_id AND s.chat_session_id=c.id
WHERE c.thread_id IS NOT NULL
ON CONFLICT (thread_id) DO NOTHING;

CREATE TABLE langgraph.checkpoint_storage_roots (
  instance_id uuid NOT NULL,
  row_kind text NOT NULL CHECK (row_kind IN ('blob', 'write', 'metadata', 'checkpoint')),
  thread_id text NOT NULL,
  checkpoint_ns text NOT NULL,
  checkpoint_id text NOT NULL DEFAULT '',
  channel text NOT NULL,
  version text NOT NULL DEFAULT '',
  task_id text NOT NULL DEFAULT '',
  idx integer NOT NULL DEFAULT 0,
  node_hash bytea NOT NULL,
  PRIMARY KEY (instance_id, row_kind, thread_id, checkpoint_ns, checkpoint_id, channel, version, task_id, idx),
  FOREIGN KEY (instance_id, thread_id) REFERENCES langgraph.thread_owners(instance_id, thread_id) ON DELETE CASCADE,
  FOREIGN KEY (instance_id, node_hash) REFERENCES langgraph.value_nodes
);
CREATE INDEX checkpoint_storage_roots_thread_idx ON langgraph.checkpoint_storage_roots(thread_id,row_kind,checkpoint_ns);

-- 仅跟踪实际写入的版本化值。SDK 忽略的重复 INSERT 不会产生根引用。
CREATE FUNCTION langgraph.sync_content_blob_root() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM langgraph.checkpoint_storage_roots
    WHERE row_kind = 'blob' AND thread_id = OLD.thread_id AND checkpoint_ns = OLD.checkpoint_ns
      AND channel = OLD.channel AND version = OLD.version;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.type = 'kfw-value-v1' THEN
    INSERT INTO langgraph.checkpoint_storage_roots (instance_id, row_kind, thread_id, checkpoint_ns, channel, version, node_hash)
    VALUES ((SELECT instance_id FROM langgraph.thread_owners WHERE thread_id = NEW.thread_id AND status = 'active'),
      'blob', NEW.thread_id, NEW.checkpoint_ns, NEW.channel, NEW.version, NEW.blob);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER sync_content_blob_root AFTER INSERT OR UPDATE OR DELETE ON langgraph.checkpoint_blobs
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_content_blob_root();

CREATE FUNCTION langgraph.sync_content_write_root() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM langgraph.checkpoint_storage_roots
    WHERE row_kind = 'write' AND thread_id = OLD.thread_id AND checkpoint_ns = OLD.checkpoint_ns
      AND checkpoint_id = OLD.checkpoint_id AND task_id = OLD.task_id AND idx = OLD.idx;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.type = 'kfw-value-v1' THEN
    INSERT INTO langgraph.checkpoint_storage_roots (instance_id, row_kind, thread_id, checkpoint_ns, checkpoint_id, channel, task_id, idx, node_hash)
    VALUES ((SELECT instance_id FROM langgraph.thread_owners WHERE thread_id = NEW.thread_id AND status = 'active'),
      'write', NEW.thread_id, NEW.checkpoint_ns, NEW.checkpoint_id, NEW.channel, NEW.task_id, NEW.idx, NEW.blob);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER sync_content_write_root AFTER INSERT OR UPDATE OR DELETE ON langgraph.checkpoint_writes
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_content_write_root();

ALTER TABLE langgraph.checkpoints ADD COLUMN content_format integer NOT NULL DEFAULT 0 CHECK (content_format IN (0, 1));

-- 格式列区分历史原生 JSON 与新包装器写入的 JSON envelope。
CREATE FUNCTION langgraph.mark_checkpoint_content_format() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_format := CASE WHEN NEW.metadata->>'kfw_format' = '1' AND NEW.metadata ? 'serialized' THEN 1 ELSE 0 END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER mark_checkpoint_content_format BEFORE INSERT OR UPDATE ON langgraph.checkpoints
FOR EACH ROW EXECUTE FUNCTION langgraph.mark_checkpoint_content_format();

CREATE FUNCTION langgraph.sync_checkpoint_content_roots() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM langgraph.checkpoint_storage_roots
    WHERE row_kind IN ('metadata', 'checkpoint') AND thread_id = OLD.thread_id
      AND checkpoint_ns = OLD.checkpoint_ns AND checkpoint_id = OLD.checkpoint_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.content_format = 1 THEN
    SELECT instance_id INTO owner_id FROM langgraph.thread_owners WHERE thread_id = NEW.thread_id AND status = 'active';
    IF NEW.metadata->'serialized'->>'type' = 'kfw-value-v1' THEN
      INSERT INTO langgraph.checkpoint_storage_roots(instance_id,row_kind,thread_id,checkpoint_ns,checkpoint_id,channel,node_hash)
      VALUES (owner_id,'metadata',NEW.thread_id,NEW.checkpoint_ns,NEW.checkpoint_id,'',decode(NEW.metadata->'serialized'->>'data','hex'));
    END IF;
    IF NEW.checkpoint->'kfw_extra'->>'type' = 'kfw-value-v1' THEN
      INSERT INTO langgraph.checkpoint_storage_roots(instance_id,row_kind,thread_id,checkpoint_ns,checkpoint_id,channel,node_hash)
      VALUES (owner_id,'checkpoint',NEW.thread_id,NEW.checkpoint_ns,NEW.checkpoint_id,'',decode(NEW.checkpoint->'kfw_extra'->>'data','hex'));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sync_checkpoint_content_roots AFTER INSERT OR UPDATE OR DELETE ON langgraph.checkpoints
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_checkpoint_content_roots();

-- SDK 当前的五条 checkpoint migration 已由 20260324000007 包含。
INSERT INTO langgraph.checkpoint_migrations(v) SELECT generate_series(0, 4) ON CONFLICT DO NOTHING;
INSERT INTO langgraph.store_migrations(v) SELECT generate_series(0, 3) ON CONFLICT DO NOTHING;
