ALTER TABLE public.agent_session_branches
  ADD COLUMN prepared boolean NOT NULL DEFAULT false,
  ADD COLUMN preparation_head_event_id uuid,
  ADD COLUMN owner_thread_id text;

CREATE INDEX agent_session_branches_owner ON public.agent_session_branches(instance_id, owner_thread_id)
  WHERE owner_thread_id IS NOT NULL;

ALTER TABLE public.agent_session_events DROP CONSTRAINT agent_session_events_event_type_check;
ALTER TABLE public.agent_session_events ADD CONSTRAINT agent_session_events_event_type_check
  CHECK (event_type IN ('user_message', 'assistant_message', 'tool_result', 'prune', 'compaction', 'system_note', 'turn_end', 'task_state'));

CREATE OR REPLACE FUNCTION public.revoke_agent_session_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.agent_session_branches SET status='revoked',head_event_id=NULL,prepared=false,preparation_head_event_id=NULL,updated_at=now()
    WHERE instance_id=NEW.instance_id AND status='active' AND (thread_id=NEW.thread_id OR owner_thread_id=NEW.thread_id);
  RETURN NEW;
END;
$$;
