-- ==================================================================
-- 13_owner_uid_param.sql —— 管理员 owner uid 参数化（新增，不改旧脚本）
-- ------------------------------------------------------------------
-- 背景：11_guest_access.sql 把 owner uid 硬编码在 insert 里，换库/换账号要手改 SQL。
-- 本脚本：owner uid 只在一处给出，且幂等（可重复执行）。
--
-- 用法 A（推荐，psql 命令行；uid 不进仓库）：
--   psql "$DATABASE_URL" -v owner_uid='<你的 auth.users.id>' -f sql/13_owner_uid_param.sql
--
-- 用法 B（Supabase SQL Editor 不支持 \if/psql 变量，请【不要】运行本文件，改为只执行下面的 update）：
--   把下面 \if 块之外的 set_config 行里的占位值改成你的 uid 后运行；
--   或直接执行：
--     update public.wh_public_config set owner_id = '<uid>', updated_at = now() where singleton;
--   （表为单行配置，owner_id 是唯一的 owner 来源；RLS 策略都从该表读取，无需改策略）
--
-- 不会修改 guest_enabled（访客可见性保持原状）。
-- ==================================================================

-- psql 变量 → 会话设置；未传 -v 时给出空值，后面会拒绝执行（不会写入占位 uid）
\if :{?owner_uid}
  select set_config('wt.owner_uid', :'owner_uid', false);
\else
  select set_config('wt.owner_uid', '', false);
\endif

do $$
declare
  v text := current_setting('wt.owner_uid', true);
  u uuid;
begin
  if v is null or v = '' then
    raise notice '未提供 owner_uid（psql -v owner_uid=...），跳过；现有 wh_public_config 保持不变。';
    return;
  end if;
  u := v::uuid;  -- 非法 uuid 会在此报错
  if not exists (select 1 from auth.users where id = u) then
    raise exception 'owner_uid % 不存在于 auth.users，已中止', u;
  end if;

  -- 单行配置：存在则只更新 owner_id；不存在则创建（guest_enabled 取默认 true，已存在时不动）
  insert into public.wh_public_config (singleton, owner_id)
  values (true, u)
  on conflict (singleton) do update
    set owner_id = excluded.owner_id,
        updated_at = now();
  raise notice 'wh_public_config.owner_id 已设置为 %', u;
end $$;

-- 自检：应恰好 1 行
select singleton, owner_id, guest_enabled, updated_at from public.wh_public_config;
