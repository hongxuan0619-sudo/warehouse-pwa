-- ==================================================================
-- 11_guest_access.sql —— 访客只读模式授权（修正版）
-- ------------------------------------------------------------------
-- 作用：让"未登录的访客"能查看 owner 账号的物料数据（只读），
--       但不能看任何其他账号的数据，也不能写任何数据。
-- 执行一次即可；可重复执行（幂等）。
-- 修复记录：① PL/pgSQL 数组构造语法改用 unnest 循环；
--           ② wh_public_config 自身启用 RLS 并授予公开 SELECT
--              （策略子查询以 anon 身份执行，必须可读，否则访客读不到数据）。
-- ==================================================================

-- ---------- 1. 公开配置表（单行） ----------
create table if not exists public.wh_public_config (
  singleton     boolean     primary key default true check (singleton),
  owner_id      uuid        not null,
  guest_enabled boolean     not null default true,
  updated_at    timestamptz not null default now()
);

-- owner = your admin account UUID (replace the placeholder below)
insert into public.wh_public_config (singleton, owner_id, guest_enabled)
values (true, '00000000-0000-0000-0000-000000000001', true)
on conflict (singleton) do update
  set owner_id = excluded.owner_id,
      guest_enabled = true,
      updated_at = now();

-- 配置表自身：开 RLS + 公开只读（内容仅一个 uuid 标记，无敏感数据）
alter table public.wh_public_config enable row level security;
drop policy if exists wh_public_config_read on public.wh_public_config;
create policy wh_public_config_read on public.wh_public_config
  for select using (true);
grant select on public.wh_public_config to anon, authenticated;

-- ---------- 2. 重建四张表的 RLS 策略 ----------
-- 原 wh_xxx_own（for all）策略拆成两条：
--   wh_xxx_read  select：本人数据 OR（anon 访客读 owner 数据）
--   wh_xxx_own   for all：仅本人可写（with check 保持 user_id = auth.uid()，防越权写）
do $$
declare t text;
begin
  for t in
    select unnest(array['wh_categories', 'wh_locations', 'wh_persons', 'wh_items'])
  loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_own',  t);
    execute format(
      'create policy %I on public.%I for select using (
         user_id = auth.uid()
         or (auth.role() = ''anon''
             and user_id = (select owner_id from public.wh_public_config where guest_enabled))
       )', t || '_read', t);
    execute format(
      'create policy %I on public.%I for all
         using (user_id = auth.uid())
         with check (user_id = auth.uid())', t || '_own', t);
  end loop;
end $$;

-- ---------- 3. 匿名角色授予只读权限 ----------
revoke all on public.wh_categories from anon;
revoke all on public.wh_locations  from anon;
revoke all on public.wh_persons    from anon;
revoke all on public.wh_items      from anon;
grant select on public.wh_categories to anon;
grant select on public.wh_locations  to anon;
grant select on public.wh_persons    to anon;
grant select on public.wh_items      to anon;

-- ---------- 4. 照片：允许匿名读取 owner 路径的照片 ----------
drop policy if exists item_photos_guest_read on storage.objects;
create policy item_photos_guest_read on storage.objects
  for select using (
    bucket_id = 'item-photos'
    and (storage.foldername(name))[1]
        = (select owner_id::text from public.wh_public_config where guest_enabled)
  );

-- ---------- 5. 自检（应返回 4 条 read + 4 条 own + 1 条配置读策略，共 9 行） ----------
select tablename, policyname, cmd
  from pg_policies
 where schemaname = 'public'
   and tablename in ('wh_categories', 'wh_locations', 'wh_persons', 'wh_items', 'wh_public_config')
 order by tablename, policyname;
