-- 本机多 Agent 普通对话与群聊会话扩展（前向迁移）。
-- 1) 若 `code_ui_sessions.canvas_id` 仍为 NOT NULL，改为可空以支持无画布群聊与 Code 会话。
-- 2) 增加 `conversation_kind`、`agent_ref`、`group_admin_agent_ref`、`group_members`。
-- 3) 兼容既有删除墓碑规则：已删除行（`deleted_at IS NOT NULL`）须清空 `agent_ref`、
--    `group_admin_agent_ref` 并将 `group_members` 置为空数组，只保留不透明 ID 与时间。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'code_ui_sessions'
      AND column_name = 'canvas_id'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.code_ui_sessions
      ALTER COLUMN canvas_id DROP NOT NULL;
  END IF;
END $$;

ALTER TABLE public.code_ui_sessions
  ADD COLUMN IF NOT EXISTS conversation_kind text NOT NULL DEFAULT 'single',
  ADD COLUMN IF NOT EXISTS agent_ref text,
  ADD COLUMN IF NOT EXISTS group_admin_agent_ref text,
  ADD COLUMN IF NOT EXISTS group_members jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'code_ui_sessions_conversation_kind_check'
      AND conrelid = 'public.code_ui_sessions'::regclass
  ) THEN
    ALTER TABLE public.code_ui_sessions
      ADD CONSTRAINT code_ui_sessions_conversation_kind_check
      CHECK (conversation_kind IN ('single', 'group'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'code_ui_sessions_group_members_array_check'
      AND conrelid = 'public.code_ui_sessions'::regclass
  ) THEN
    ALTER TABLE public.code_ui_sessions
      ADD CONSTRAINT code_ui_sessions_group_members_array_check
      CHECK (jsonb_typeof(group_members) = 'array');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'code_ui_sessions_group_admin_check'
      AND conrelid = 'public.code_ui_sessions'::regclass
  ) THEN
    ALTER TABLE public.code_ui_sessions
      ADD CONSTRAINT code_ui_sessions_group_admin_check
      CHECK (
        deleted_at IS NOT NULL
        OR (conversation_kind = 'single' AND group_admin_agent_ref IS NULL)
        OR (conversation_kind = 'group' AND group_admin_agent_ref IS NOT NULL)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_code_ui_sessions_kind_updated
  ON public.code_ui_sessions (instance_id, conversation_kind, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_code_ui_sessions_agent_ref
  ON public.code_ui_sessions (instance_id, agent_ref)
  WHERE agent_ref IS NOT NULL AND deleted_at IS NULL;

COMMENT ON COLUMN public.code_ui_sessions.conversation_kind IS
  '会话类型：single 普通单 Agent 对话，group 多 Agent 群聊（区别于 Task 折叠分组）';
COMMENT ON COLUMN public.code_ui_sessions.agent_ref IS
  '单人对话绑定的 Agent 标识（如 first-party、opencode:default）；历史为空按 first-party 展示；删除墓碑清空';
COMMENT ON COLUMN public.code_ui_sessions.group_admin_agent_ref IS
  '群聊管理员 Agent 标识；未删除且 conversation_kind=group 时非空；删除墓碑清空';
COMMENT ON COLUMN public.code_ui_sessions.group_members IS
  '群聊成员列表 jsonb 数组（agentRef/displayName/iconKind/role）；删除墓碑清空为 []';

CREATE TABLE IF NOT EXISTS public.group_chat_dispatch_receipts (
  instance_id uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES public.code_ui_sessions(id) ON DELETE CASCADE,
  send_id text NOT NULL,
  fingerprint text NOT NULL,
  message_id uuid NOT NULL,
  targets jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, conversation_id, send_id),
  CHECK (jsonb_typeof(targets) = 'array')
);

CREATE INDEX IF NOT EXISTS idx_group_chat_dispatch_receipts_conv
  ON public.group_chat_dispatch_receipts (instance_id, conversation_id);

COMMENT ON TABLE public.group_chat_dispatch_receipts IS
  '群聊消息发送幂等回执表：按 (instance_id, conversation_id, send_id) 持久去重并检测同键异参冲突，随群聊删除一并清理';
