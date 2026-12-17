-- ============================================================
-- 移动仓储台账 · 旧共享版数据迁移（可选）
-- 适用：之前在「共享工作区版」里已经录过数据（云端 main 行），
--       现在要把它迁到某个正式账号下。
-- 用法：把下方 YOU@EXAMPLE.COM 改成你的注册邮箱，
--       在 SQL Editor 执行（需已执行过 01_warehouse_data.sql）。
--       已存在的数据不会被覆盖（on conflict do nothing）。
-- ============================================================

do $$
declare
  v_uid uuid;
  v_n   bigint;
begin
  select id into v_uid from auth.users where email = 'YOU@EXAMPLE.COM';

  if v_uid is null then
    raise notice '未找到该邮箱对应的用户，请先用该邮箱在系统中注册账号';
    return;
  end if;

  insert into public.warehouse_data (id, data, updated_at)
  select v_uid::text, data, now()
    from public.warehouse_data
   where id = 'main'
  on conflict (id) do nothing;

  get diagnostics v_n = row_count;
  if v_n > 0 then
    raise notice '已把旧共享数据迁移到账号 %', v_uid;
  else
    raise notice '该账号已有数据，未覆盖（如需覆盖请先备份）';
  end if;
end $$;
