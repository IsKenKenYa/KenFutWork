-- 会话分支树：可读标签、分叉点与活跃分支指针。
--
-- 分支 = 一条 thread（分支内事件不可变，分叉共享祖先历史）。切换活跃分支只更新
-- 指针，不复制、不删除任何事件，故零拷贝历史保持可回放。
--
-- `fork_event_seq` 记录创建分支时父分支事件头的序号：分叉之后父分支继续追加事件，
-- 只有创建时写下的这个值能表示真实分叉点。
ALTER TABLE public.agent_session_branches
  ADD COLUMN IF NOT EXISTS label text,
  ADD COLUMN IF NOT EXISTS fork_event_seq bigint
    CHECK (fork_event_seq IS NULL OR fork_event_seq > 0),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

COMMENT ON COLUMN public.agent_session_branches.label IS '分支可读标签，未命名时为空';
COMMENT ON COLUMN public.agent_session_branches.fork_event_seq IS '创建时父分支事件头的序号，根分支为空';
COMMENT ON COLUMN public.agent_session_branches.created_at IS '分支创建时间；活跃分支回退只按它排序，重命名不改';

-- 活跃分支指针按「会话分支树的根」保存：同一棵树内最多一条活跃分支。
-- 这里不建到分支行的外键——分支被撤销后指针可以保持，读取时按当前树内分支核对。
CREATE TABLE IF NOT EXISTS public.agent_session_active_branches (
  instance_id uuid NOT NULL REFERENCES public.local_instances(id) ON DELETE CASCADE,
  root_thread_id text NOT NULL,
  active_thread_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, root_thread_id)
);
