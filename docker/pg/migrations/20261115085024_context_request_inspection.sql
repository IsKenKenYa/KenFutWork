-- 本机上下文检查记录；只由真实模型调用创建，Task 删除时清除全部正文。
CREATE TABLE public.context_model_requests (
  id uuid PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  task_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  agent_call_id text,
  agent_name text,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  model text,
  input_text text NOT NULL,
  input_fingerprint text NOT NULL,
  output_text text,
  output_fingerprint text,
  usage jsonb,
  message_count integer NOT NULL CHECK (message_count >= 0),
  tool_count integer CHECK (tool_count >= 0),
  FOREIGN KEY (task_id, instance_id)
    REFERENCES public.code_ui_sessions(id, instance_id) ON DELETE CASCADE,
  CHECK ((status = 'running' AND ended_at IS NULL) OR (status <> 'running' AND ended_at IS NOT NULL)),
  CHECK ((output_text IS NULL) = (output_fingerprint IS NULL))
);
CREATE INDEX context_model_requests_task_sequence
  ON public.context_model_requests(instance_id, task_id, sequence DESC);
COMMENT ON TABLE public.context_model_requests IS '模型调用上下文的本机只读检查；UUID为SDK调用身份，正文不进入流事件或遥测，终态只更新原记录';
