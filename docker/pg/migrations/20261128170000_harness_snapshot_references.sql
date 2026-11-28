CREATE TABLE langgraph.snapshot_references (
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  root_task_id uuid NOT NULL,
  snapshot_id text NOT NULL CHECK (snapshot_id ~ '^[a-f0-9]{64}$'),
  object_sha256 bytea NOT NULL,
  mime_type text NOT NULL CHECK (mime_type = 'image/png'),
  byte_length bigint NOT NULL CHECK (byte_length > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, root_task_id, snapshot_id),
  FOREIGN KEY (instance_id, object_sha256) REFERENCES langgraph.content_objects(instance_id, sha256)
);
CREATE INDEX snapshot_references_object_idx ON langgraph.snapshot_references(instance_id, object_sha256);
