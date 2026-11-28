CREATE TABLE langgraph.thread_references (
  instance_id uuid NOT NULL,
  ref_kind text NOT NULL CHECK (ref_kind IN ('chat', 'task', 'preparation', 'native_preparation')),
  ref_id uuid NOT NULL,
  thread_id text NOT NULL,
  PRIMARY KEY (instance_id, ref_kind, ref_id, thread_id),
  FOREIGN KEY (instance_id, thread_id) REFERENCES langgraph.thread_owners(instance_id, thread_id) ON DELETE CASCADE
);
CREATE INDEX thread_references_thread ON langgraph.thread_references(instance_id, thread_id);

CREATE TABLE langgraph.storage_cleanup_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('thread', 'object')),
  target_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'failed')),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, target_kind, target_key)
);

ALTER TABLE langgraph.content_objects ADD COLUMN deleting_at timestamptz;

-- 旧 thread 只有可核验的业务归属才登记；未知归属留待后续迁移核验。
INSERT INTO langgraph.thread_owners(instance_id,thread_id,root_task_id)
SELECT c.instance_id,c.thread_id,COALESCE(s.root_session_id,c.id)
FROM public.chat_sessions c LEFT JOIN public.code_ui_sessions s
  ON s.instance_id=c.instance_id AND s.chat_session_id=c.id
WHERE c.thread_id IS NOT NULL AND (s.id IS NULL OR s.deleted_at IS NULL)
ON CONFLICT DO NOTHING;

UPDATE langgraph.thread_owners o SET root_task_id=s.root_session_id
FROM public.chat_sessions c JOIN public.code_ui_sessions s
  ON s.instance_id=c.instance_id AND s.chat_session_id=c.id
WHERE o.instance_id=c.instance_id AND o.thread_id=c.thread_id AND o.root_task_id IS NULL
  AND s.deleted_at IS NULL AND o.status='active';

INSERT INTO langgraph.thread_references(instance_id, ref_kind, ref_id, thread_id)
SELECT o.instance_id, 'task', s.id, o.thread_id
FROM langgraph.thread_owners o JOIN public.code_ui_sessions s
  ON s.instance_id=o.instance_id AND s.id=o.root_task_id
WHERE s.deleted_at IS NULL AND o.status='active'
ON CONFLICT DO NOTHING;

INSERT INTO langgraph.thread_references(instance_id, ref_kind, ref_id, thread_id)
SELECT c.instance_id, 'chat', c.id, c.thread_id
FROM public.chat_sessions c JOIN langgraph.thread_owners o
  ON o.instance_id=c.instance_id AND o.thread_id=c.thread_id
WHERE o.status='active' AND NOT EXISTS (
  SELECT 1 FROM public.code_ui_sessions s WHERE s.instance_id=c.instance_id
    AND s.chat_session_id=c.id AND s.deleted_at IS NOT NULL
)
ON CONFLICT DO NOTHING;

CREATE FUNCTION langgraph.hold_thread_reference(i uuid, kind text, ref uuid, thread text, root uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF thread IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || i::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('harness-thread:' || thread, 0));
  INSERT INTO langgraph.thread_owners(instance_id, thread_id, root_task_id)
  VALUES (i, thread, root) ON CONFLICT DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM langgraph.thread_owners WHERE instance_id=i AND thread_id=thread AND status='active') THEN
    RAISE EXCEPTION 'Harness thread 归属无效或已撤销';
  END IF;
  IF root IS NOT NULL THEN
    UPDATE langgraph.thread_owners SET root_task_id=root,updated_at=now()
    WHERE instance_id=i AND thread_id=thread AND root_task_id IS NULL;
  END IF;
  INSERT INTO langgraph.thread_references VALUES (i, kind, ref, thread) ON CONFLICT DO NOTHING;
END;
$$;

CREATE FUNCTION langgraph.release_thread_reference() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || OLD.instance_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('harness-thread:' || OLD.thread_id, 0));
  IF NOT EXISTS (SELECT 1 FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND thread_id=OLD.thread_id) THEN
    UPDATE langgraph.thread_owners SET status='revoked', revoked_generation=revoked_generation+1, updated_at=now()
      WHERE instance_id=OLD.instance_id AND thread_id=OLD.thread_id AND status='active';
    IF EXISTS (SELECT 1 FROM langgraph.thread_owners WHERE instance_id=OLD.instance_id AND thread_id=OLD.thread_id AND status='revoked') THEN
      INSERT INTO langgraph.storage_cleanup_jobs(instance_id,target_kind,target_key)
        VALUES (OLD.instance_id,'thread',OLD.thread_id) ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER release_thread_reference AFTER DELETE ON langgraph.thread_references
FOR EACH ROW EXECUTE FUNCTION langgraph.release_thread_reference();

CREATE FUNCTION langgraph.sync_chat_thread_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task_root uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND ref_kind='chat' AND ref_id=OLD.id;
    RETURN OLD;
  END IF;
  SELECT root_session_id INTO task_root FROM public.code_ui_sessions
    WHERE instance_id=NEW.instance_id AND chat_session_id=NEW.id AND deleted_at IS NULL LIMIT 1;
  IF NEW.thread_id IS NOT NULL THEN
    PERFORM langgraph.hold_thread_reference(NEW.instance_id,'chat',NEW.id,NEW.thread_id,COALESCE(task_root,NEW.id));
    IF task_root IS NOT NULL THEN
      PERFORM langgraph.hold_thread_reference(NEW.instance_id,'task',task_root,NEW.thread_id,task_root);
    END IF;
  END IF;
  -- 编辑产生的旧 thread 由原 Task 保留全部恢复点。
  IF TG_OP='UPDATE' AND OLD.thread_id IS DISTINCT FROM NEW.thread_id THEN
    DELETE FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND ref_kind='chat'
      AND ref_id=OLD.id AND thread_id=OLD.thread_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_chat_thread_reference AFTER INSERT OR UPDATE OF thread_id OR DELETE ON public.chat_sessions
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_chat_thread_reference();

CREATE FUNCTION langgraph.sync_task_thread_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE thread text;
BEGIN
  IF TG_OP='INSERT' OR (TG_OP='UPDATE' AND OLD.chat_session_id IS DISTINCT FROM NEW.chat_session_id AND NEW.deleted_at IS NULL) THEN
    SELECT thread_id INTO thread FROM public.chat_sessions WHERE instance_id=NEW.instance_id AND id=NEW.chat_session_id;
    IF thread IS NOT NULL THEN
      PERFORM langgraph.hold_thread_reference(NEW.instance_id,'task',NEW.root_session_id,thread,NEW.root_session_id);
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL) THEN
    IF OLD.id=OLD.root_session_id THEN
      DELETE FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND ref_kind='task' AND ref_id=OLD.id;
      DELETE FROM langgraph.snapshot_references WHERE instance_id=OLD.instance_id AND root_task_id=OLD.id;
    END IF;
    DELETE FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND ref_kind='chat' AND ref_id=OLD.chat_session_id;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_task_thread_reference AFTER INSERT OR UPDATE OF deleted_at,chat_session_id OR DELETE ON public.code_ui_sessions
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_task_thread_reference();

CREATE FUNCTION langgraph.sync_preparation_thread_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_thread text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF NOT OLD.published AND OLD.target_task_id<>OLD.source_task_id THEN
      DELETE FROM langgraph.snapshot_references WHERE instance_id=OLD.instance_id AND root_task_id=OLD.target_task_id;
    END IF;
    DELETE FROM langgraph.thread_references WHERE instance_id=OLD.instance_id AND ref_kind='preparation' AND ref_id=OLD.id;
    RETURN OLD;
  END IF;
  PERFORM langgraph.hold_thread_reference(NEW.instance_id,'preparation',NEW.id,NEW.target_thread_id);
  FOR source_thread IN SELECT DISTINCT thread_id FROM langgraph.thread_references
    WHERE instance_id=NEW.instance_id AND ref_kind='task' AND ref_id=NEW.source_task_id
  LOOP
    PERFORM langgraph.hold_thread_reference(NEW.instance_id,'preparation',NEW.id,source_thread);
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_preparation_thread_reference AFTER INSERT OR DELETE ON public.code_history_preparations
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_preparation_thread_reference();

-- Native edit/retry 使用 SDK Store 租约，引用与真实租约同事务发布和释放。
CREATE FUNCTION langgraph.sync_native_preparation_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_instance uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.namespace_path='kenfutwork:native-context-preparations' THEN
      DELETE FROM langgraph.thread_references WHERE ref_kind='native_preparation' AND ref_id=md5(OLD.key)::uuid;
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.namespace_path='kenfutwork:native-context-preparations' THEN
    SELECT instance_id INTO owner_instance FROM langgraph.thread_owners WHERE thread_id=NEW.key;
    IF owner_instance IS NOT NULL THEN
      PERFORM langgraph.hold_thread_reference(owner_instance,'native_preparation',md5(NEW.key)::uuid,NEW.key);
      IF NEW.value->>'sourceThreadId' IS NOT NULL THEN
        PERFORM langgraph.hold_thread_reference(owner_instance,'native_preparation',md5(NEW.key)::uuid,NEW.value->>'sourceThreadId');
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_native_preparation_reference AFTER INSERT OR DELETE ON langgraph.store
FOR EACH ROW EXECUTE FUNCTION langgraph.sync_native_preparation_reference();

INSERT INTO langgraph.thread_references
SELECT o.instance_id,'native_preparation',md5(s.key)::uuid,o.thread_id FROM langgraph.store s
JOIN langgraph.thread_owners o ON o.thread_id=s.key AND o.status='active'
WHERE s.namespace_path='kenfutwork:native-context-preparations' ON CONFLICT DO NOTHING;

INSERT INTO langgraph.thread_owners(instance_id,thread_id)
SELECT DISTINCT instance_id,target_thread_id FROM public.code_history_preparations ON CONFLICT DO NOTHING;
INSERT INTO langgraph.thread_references
SELECT p.instance_id,'preparation',p.id,p.target_thread_id FROM public.code_history_preparations p
JOIN langgraph.thread_owners o ON o.instance_id=p.instance_id AND o.thread_id=p.target_thread_id AND o.status='active'
ON CONFLICT DO NOTHING;
INSERT INTO langgraph.thread_references
SELECT p.instance_id,'preparation',p.id,r.thread_id FROM public.code_history_preparations p
JOIN langgraph.thread_references r ON r.instance_id=p.instance_id AND r.ref_kind='task' AND r.ref_id=p.source_task_id
ON CONFLICT DO NOTHING;
INSERT INTO langgraph.thread_references
SELECT p.instance_id,'preparation',p.id,o.thread_id FROM public.code_history_preparations p
JOIN langgraph.thread_owners o ON o.instance_id=p.instance_id AND o.root_task_id=p.source_task_id AND o.status='active'
ON CONFLICT DO NOTHING;

DELETE FROM langgraph.snapshot_references r USING public.code_ui_sessions s
WHERE r.instance_id=s.instance_id AND r.root_task_id=s.id AND s.deleted_at IS NOT NULL;
UPDATE langgraph.thread_owners o SET status='revoked',revoked_generation=revoked_generation+1,updated_at=now()
FROM public.code_ui_sessions s WHERE o.instance_id=s.instance_id AND o.root_task_id=s.id AND s.deleted_at IS NOT NULL
  AND o.status='active' AND NOT EXISTS (SELECT 1 FROM langgraph.thread_references r WHERE r.instance_id=o.instance_id AND r.thread_id=o.thread_id);
INSERT INTO langgraph.storage_cleanup_jobs(instance_id,target_kind,target_key)
SELECT instance_id,'thread',thread_id FROM langgraph.thread_owners WHERE status='revoked' ON CONFLICT DO NOTHING;

-- 历史删除数据沿用现有 Project 列表与命令重放所需的不透明身份，收敛正文和路径。
UPDATE public.code_ui_sessions SET state=NULL,parent_tool_call_id=NULL,active_run_id=NULL,
  root_directory=NULL,additional_directories=NULL,unread_at=NULL,last_unread_at=0,pin_revision=0,
  pinned=false,archived=false,execution_state='failed' WHERE deleted_at IS NOT NULL;
UPDATE public.code_ui_commands c SET parameter_fingerprint=NULL,ack=NULL,status='deleted'
FROM public.code_ui_sessions s WHERE c.instance_id=s.instance_id AND c.session_id=s.id AND s.deleted_at IS NOT NULL;
DELETE FROM public.agent_turn_boundaries b USING public.code_ui_sessions s
WHERE b.instance_id=s.instance_id AND b.task_id=s.id AND s.deleted_at IS NOT NULL;
DELETE FROM public.chat_messages m USING public.code_ui_sessions s
WHERE m.session_id=s.chat_session_id AND s.deleted_at IS NOT NULL;
UPDATE public.chat_sessions c SET title='',thread_id=NULL FROM public.code_ui_sessions s
WHERE c.instance_id=s.instance_id AND c.id=s.chat_session_id AND s.deleted_at IS NOT NULL;
