-- 媒体驱动独立持有自身配置与密钥，不再强依赖文本供应商实例。
alter table public.media_driver_connections
  alter column provider_id drop not null;

do $$
declare
  constraint_name text;
begin
  select c.conname into constraint_name
  from pg_constraint c
  where c.conrelid = 'public.media_driver_connections'::regclass
    and c.contype = 'u'
  limit 1;
  if constraint_name is not null then
    execute format(
      'alter table public.media_driver_connections drop constraint %I',
      constraint_name
    );
  end if;
end
$$;

create unique index if not exists idx_media_driver_connections_standalone_rev
  on public.media_driver_connections (instance_id, installation_id, revision)
  where provider_id is null;

create unique index if not exists idx_media_driver_connections_provider_rev
  on public.media_driver_connections (instance_id, installation_id, provider_id, revision)
  where provider_id is not null;
