ALTER TABLE public.instance_settings
  ADD COLUMN IF NOT EXISTS subagent_model_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.context_model_requests
  ADD COLUMN IF NOT EXISTS full_state_sha256 bytea CHECK (full_state_sha256 IS NULL OR octet_length(full_state_sha256) = 32);
CREATE INDEX context_model_requests_full_state ON public.context_model_requests(instance_id, full_state_sha256) WHERE full_state_sha256 IS NOT NULL;

CREATE TABLE public.agent_session_events (
  id uuid PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  thread_id text NOT NULL,
  seq bigint NOT NULL,
  parent_event_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('user_message', 'assistant_message', 'tool_result', 'prune', 'compaction', 'system_note', 'turn_end')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, thread_id, seq),
  UNIQUE (instance_id, id),
  FOREIGN KEY (instance_id, parent_event_id) REFERENCES public.agent_session_events(instance_id, id)
);
CREATE INDEX agent_session_events_parent ON public.agent_session_events(instance_id, parent_event_id);
CREATE TABLE public.agent_session_branches (
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  thread_id text NOT NULL,
  head_event_id uuid,
  source_thread_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, thread_id),
  FOREIGN KEY (instance_id, head_event_id) REFERENCES public.agent_session_events(instance_id, id)
);
CREATE INDEX agent_session_branches_head ON public.agent_session_branches(instance_id, head_event_id);
CREATE TABLE public.agent_event_content_refs (
  instance_id uuid NOT NULL,
  event_id uuid NOT NULL,
  slot text NOT NULL,
  object_sha256 bytea NOT NULL,
  PRIMARY KEY (instance_id, event_id, slot),
  FOREIGN KEY (instance_id, event_id) REFERENCES public.agent_session_events(instance_id, id) ON DELETE CASCADE,
  FOREIGN KEY (instance_id, object_sha256) REFERENCES langgraph.content_objects(instance_id, sha256)
);
CREATE INDEX agent_event_content_refs_object ON public.agent_event_content_refs(instance_id, object_sha256);

-- 复用 Task 的 thread 撤销事实；其他分支仍可通过父链保留共享事件。
CREATE FUNCTION public.revoke_agent_session_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.agent_session_branches SET status='revoked',head_event_id=NULL,updated_at=now()
    WHERE instance_id=NEW.instance_id AND thread_id=NEW.thread_id AND status='active';
  RETURN NEW;
END;
$$;
CREATE TRIGGER revoke_agent_session_branch AFTER UPDATE OF status ON langgraph.thread_owners
FOR EACH ROW WHEN (NEW.status='revoked' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.revoke_agent_session_branch();
