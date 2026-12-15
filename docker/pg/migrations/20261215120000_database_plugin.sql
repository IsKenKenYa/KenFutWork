-- 数据库插件（DEC-27）：连接配置、连接级 AI 权限策略、收藏查询与执行审计流水。
--
-- 实例隔离：全部表以 instance_id 归属到 public.local_instances(id) ON DELETE CASCADE，
-- 应用层按 FORM-9 在每条 SQL 强制带 instance_id 谓词。
-- 凭据边界：遵循 DEC-7，连接密码与 SSH 私钥仅存服务端本地实例库，绝不回传前端列表或注入 AI 上下文。

CREATE TABLE IF NOT EXISTS public.database_connections (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id         uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (length(btrim(name)) > 0),
  engine              text NOT NULL CHECK (engine IN ('postgresql', 'mysql', 'oracle', 'kingbase', 'dameng', 'redis')),
  environment         text NOT NULL DEFAULT 'development'
                        CHECK (environment IN ('production', 'staging', 'testing', 'development')),
  host                text NOT NULL CHECK (length(btrim(host)) > 0),
  port                integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database_name       text NOT NULL DEFAULT '',
  schema_name         text NOT NULL DEFAULT '',
  username            text NOT NULL DEFAULT '',
  password            text NOT NULL DEFAULT '',
  ssl_config          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(ssl_config) = 'object'),
  ssh_config          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(ssh_config) = 'object'),
  engine_options      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(engine_options) = 'object'),
  policy              jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(policy) = 'object'),
  notes               text NOT NULL DEFAULT '',
  last_tested_at      timestamptz,
  last_server_version text,
  last_detected_mode  text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_database_connections_instance
  ON public.database_connections (instance_id, created_at DESC);

CREATE TRIGGER trg_database_connections_updated_at
  BEFORE UPDATE ON public.database_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.database_connections IS
  'User-configured external database connections and per-connection AI permission policies (DEC-27).';

CREATE TABLE IF NOT EXISTS public.database_audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id     uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  connection_id   uuid REFERENCES public.database_connections(id) ON DELETE SET NULL,
  connection_name text NOT NULL DEFAULT '',
  engine          text NOT NULL CHECK (engine IN ('postgresql', 'mysql', 'oracle', 'kingbase', 'dameng', 'redis')),
  environment     text NOT NULL DEFAULT 'development'
                    CHECK (environment IN ('production', 'staging', 'testing', 'development')),
  actor_kind      text NOT NULL CHECK (actor_kind IN ('human', 'agent')),
  session_id      text,
  task_id         text,
  tool_call_id    text,
  category        text NOT NULL CHECK (category IN (
                    'META_READ',
                    'DATA_READ',
                    'DATA_WRITE_SAFE',
                    'DATA_DELETE',
                    'SCHEMA_CREATE',
                    'SCHEMA_DESTRUCTIVE',
                    'ACCESS_CONTROL',
                    'TX_CONTROL',
                    'PROC_AND_ADMIN'
                  )),
  policy_decision text NOT NULL CHECK (policy_decision IN ('allow', 'approved', 'denied')),
  statement_text  text NOT NULL DEFAULT '',
  affected_rows   integer,
  duration_ms     integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  status          text NOT NULL CHECK (status IN ('succeeded', 'failed', 'blocked', 'dry_run')),
  error_message   text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_database_audit_logs_instance
  ON public.database_audit_logs (instance_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_database_audit_logs_connection
  ON public.database_audit_logs (instance_id, connection_id, created_at DESC);

COMMENT ON TABLE public.database_audit_logs IS
  'Execution and policy decision audit trail for human and agent database operations (DEC-27).';

CREATE TABLE IF NOT EXISTS public.database_saved_queries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id   uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES public.database_connections(id) ON DELETE SET NULL,
  name          text NOT NULL CHECK (length(btrim(name)) > 0),
  sql_text      text NOT NULL CHECK (length(btrim(sql_text)) > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_database_saved_queries_instance
  ON public.database_saved_queries (instance_id, updated_at DESC);

CREATE TRIGGER trg_database_saved_queries_updated_at
  BEFORE UPDATE ON public.database_saved_queries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.database_saved_queries IS
  'Saved SQL/Redis snippets owned by one local instance (DEC-27).';
