-- ============================================================
-- 移动仓储台账 · 隔离策略终版补丁（动态清理，不会漏）
-- 用法：SQL Editor → New query → 粘贴本文件全部内容 → Run
-- 成功标志：底部自检只返回 1 行（warehouse_data_own）
-- ============================================================

-- 1. 动态删除该表上现存的所有策略（不管叫什么名字）
do $$
declare r record;
begin
  for r in
    select policyname
      from pg_policies
     where schemaname = 'public' and tablename = 'warehouse_data'
  loop
    execute format('drop policy if exists %I on public.warehouse_data', r.policyname);
  end loop;
end $$;

-- 2. 确保 RLS 开启
alter table public.warehouse_data enable row level security;

-- 3. 建立唯一的账号隔离策略
create policy "warehouse_data_own"
  on public.warehouse_data
  for all
  using (id = auth.uid ()::text)
  with check (id = auth.uid ()::text);

-- 4. 权限复查
revoke all on public.warehouse_data from anon;
grant select, insert, update on public.warehouse_data to authenticated;

-- 5. 自检：必须只返回 1 行，cmd=ALL，qual 含 auth.uid()
select policyname, cmd, qual
  from pg_policies
 where schemaname = 'public' and tablename = 'warehouse_data';
