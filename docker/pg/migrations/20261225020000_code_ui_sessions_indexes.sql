-- 加速 code_ui_sessions 根会话按项目查询与启动期 inputOwner 恢复，避免全表扫描多 MB 的 state JSONB。
create index if not exists idx_code_ui_sessions_active_roots_by_project
  on public.code_ui_sessions (instance_id, project_id, updated_at desc, id)
  where parent_session_id is null and deleted_at is null;

create index if not exists idx_code_ui_sessions_input_owner_recovery
  on public.code_ui_sessions ((state->'inputOwner'->>'hostId'), (state->'inputOwner'->>'runtimeId'))
  where parent_session_id is null
    and deleted_at is null
    and (state->'inputOwner') is not null;
