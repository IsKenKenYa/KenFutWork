-- 实例外观与 KenFut DesignSystem 五维风格偏好持久化列（含自定义主题包与画布联动配置）。
alter table public.instance_settings
  add column if not exists appearance jsonb;
