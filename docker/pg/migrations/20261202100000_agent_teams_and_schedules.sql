-- 多代理团队协作任务板与代理间消息板。
--
-- 归属隔离维度是 (instance_id, root_task_id)：同一实例下每个根任务树拥有独立的
-- 任务板与消息板，子代理只能看到自己根任务的协作记录，跨任务树不互相串扰。
-- 任务状态：pending / in_progress / completed / failed / blocked。
CREATE TABLE IF NOT EXISTS public.agent_team_tasks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id    uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  root_task_id   uuid NOT NULL,
  title          text NOT NULL CHECK (length(btrim(title)) > 0),
  description    text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'in_progress', 'completed', 'failed', 'blocked')),
  owner_agent_id text,
  depends_on     jsonb NOT NULL DEFAULT '[]'::jsonb
                   CHECK (jsonb_typeof(depends_on) = 'array'),
  write_paths    jsonb NOT NULL DEFAULT '[]'::jsonb
                   CHECK (jsonb_typeof(write_paths) = 'array'),
  result_summary text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_team_tasks_board
  ON public.agent_team_tasks (instance_id, root_task_id, created_at);

CREATE TRIGGER trg_agent_team_tasks_updated_at
  BEFORE UPDATE ON public.agent_team_tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.agent_team_tasks IS
  'Shared task board per local instance and root task; subagents claim work and report results.';
COMMENT ON COLUMN public.agent_team_tasks.depends_on IS
  'Task ids that must be completed before this task can be claimed; stored as a JSON array.';
COMMENT ON COLUMN public.agent_team_tasks.write_paths IS
  'Paths this task intends to write; overlapping paths across active tasks produce a warning.';

-- 代理间消息板：to_agent_id 为空表示发给整个任务树的所有代理（广播）。
CREATE TABLE IF NOT EXISTS public.agent_team_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id   uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  root_task_id  uuid NOT NULL,
  from_agent_id text NOT NULL CHECK (length(btrim(from_agent_id)) > 0),
  to_agent_id   text,
  kind          text NOT NULL DEFAULT 'note' CHECK (length(btrim(kind)) > 0),
  body          text NOT NULL CHECK (length(btrim(body)) > 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_team_messages_board
  ON public.agent_team_messages (instance_id, root_task_id, created_at);

COMMENT ON TABLE public.agent_team_messages IS
  'Structured messages between agents in one root task tree; empty to_agent_id means broadcast.';

-- 定时任务：按实例与项目保存的自动化触发规则。
-- 三类规则各自只允许一份时间配置，跨字段约束在库层强制，避免应用漏校验写出含糊记录。
CREATE TABLE IF NOT EXISTS public.scheduled_tasks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id    uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  project_id     uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (length(btrim(name)) > 0),
  prompt         text NOT NULL CHECK (length(btrim(prompt)) > 0),
  schedule_kind  text NOT NULL CHECK (schedule_kind IN ('interval', 'daily', 'cron')),
  interval_ms    bigint CHECK (interval_ms IS NULL OR interval_ms >= 60000),
  daily_time     text CHECK (daily_time IS NULL OR daily_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  cron_expr      text,
  timezone       text NOT NULL DEFAULT 'UTC',
  enabled        boolean NOT NULL DEFAULT true,
  next_run_at    timestamptz,
  last_run_at    timestamptz,
  last_status    text CHECK (last_status IN ('running', 'succeeded', 'failed')),
  last_error     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_tasks_recurrence_check CHECK (
    (schedule_kind = 'interval'
      AND interval_ms IS NOT NULL AND daily_time IS NULL AND cron_expr IS NULL)
    OR (schedule_kind = 'daily'
      AND interval_ms IS NULL AND daily_time IS NOT NULL AND cron_expr IS NULL)
    OR (schedule_kind = 'cron'
      AND interval_ms IS NULL AND daily_time IS NULL AND cron_expr IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due
  ON public.scheduled_tasks (instance_id, next_run_at)
  WHERE enabled;

CREATE TRIGGER trg_scheduled_tasks_updated_at
  BEFORE UPDATE ON public.scheduled_tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.scheduled_tasks IS
  'Recurring automation rules owned by one local instance; firing creates a Code Task run with the stored prompt.';
COMMENT ON COLUMN public.scheduled_tasks.next_run_at IS
  'Next due instant; the scheduler claims due rows with a conditional update so one occurrence dispatches once.';
COMMENT ON COLUMN public.scheduled_tasks.last_status IS
  'Outcome of the most recent fired occurrence: running, succeeded, or failed.';
