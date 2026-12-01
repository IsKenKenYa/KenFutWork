-- T31：权限第 5 档「自动审查（auto-review）」。
--
-- 档位是封闭集合（与 packages/shared 的 permissionTierSchema 同一口径）。
-- 20260917 的迁移把两个档位列的 CHECK 定在四档；这里按前向迁移放宽到含
-- 'auto-review'，旧值仍合法，不改写任何历史迁移。
--
-- 约束名以既有 schema 为准：常规档为 app_config_permission_tier_check，
-- 自动化档为 app_config_automation_tier_check（见 20260917140000）。
ALTER TABLE public.app_config
  DROP CONSTRAINT IF EXISTS app_config_permission_tier_check;

ALTER TABLE public.app_config
  ADD CONSTRAINT app_config_permission_tier_check
  CHECK (permission_tier IS NULL OR permission_tier IN ('default', 'auto-approve', 'full-access', 'custom', 'auto-review'));

ALTER TABLE public.app_config
  DROP CONSTRAINT IF EXISTS app_config_automation_tier_check;

ALTER TABLE public.app_config
  ADD CONSTRAINT app_config_automation_tier_check
  CHECK (automation_permission_tier IN ('default', 'auto-approve', 'full-access', 'custom', 'auto-review'));
