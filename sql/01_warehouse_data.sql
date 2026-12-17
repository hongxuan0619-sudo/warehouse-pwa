-- ============================================================
-- 移动仓储台账 · 账号体系版云端数据表
-- 在 Supabase SQL Editor 中执行本文件（只需一次，幂等可重复执行）
--
-- 与旧「共享工作区版」的区别：
--   旧版：所有设备共用 id='main' 一行，无账号隔离
--   本版：每人一行（id = 用户 uuid），RLS 保证只能读写自己的行
-- 若旧版已有业务数据在 'main' 行，该行会被新策略隐藏（数据仍在，不删除）；
-- 需要迁移的话把情况告诉我。
--
-- 应用侧数据契约（勿改列名）：
--   id         登录用户 uuid（auth.users.id）
--   data       jsonb，保存该用户整个工作区快照（物料/领用/盘点/设置）
--   updated_at 最后同步时间
-- ============================================================

create table if not exists public.warehouse_data (
  id         text primary key,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ---------- 权限：仅登录用户，每人只能读写自己的行 ----------
revoke all on public.warehouse_data from anon;

grant select, insert, update on public.warehouse_data to authenticated;

alter table public.warehouse_data enable row level security;

-- 清理旧共享版策略（如执行过旧脚本）
drop policy if exists "warehouse_data_shared_all" on public.warehouse_data;

drop policy if exists "warehouse_data_own" on public.warehouse_data;
create policy "warehouse_data_own"
  on public.warehouse_data
  for all
  using (id = auth.uid ()::text)
  with check (id = auth.uid ()::text);
