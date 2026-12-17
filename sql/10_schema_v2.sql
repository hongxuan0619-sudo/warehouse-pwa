-- ============================================================
-- 移动仓储台账 · 数据层升级（同库原地升级，不换平台）
-- 在 Supabase SQL Editor 执行本文件（只需一次，幂等）
--
-- 解决三个问题：
--   1. 每次编辑重传整包   → 每行一记录，写操作只动一行
--   2. 打开页面下载全量   → limit 分页 + 服务端搜索（ilike）
--   3. 照片撑爆数据库     → 照片进 Storage 桶，数据库只存路径
--
-- 不变的：Supabase 项目、账号体系、RLS 隔离模式（user_id = auth.uid()）
-- 旧表 warehouse_data 本方案不碰，迁移确认无恙后再归档。
-- ============================================================

-- ---------- 1. 分类 ----------
create table if not exists public.wh_categories (
  user_id uuid not null references auth.users (id) on delete cascade,
  id      text not null,
  name    text not null default '',
  primary key (user_id, id)
);

-- ---------- 2. 库位 ----------
create table if not exists public.wh_locations (
  user_id uuid not null references auth.users (id) on delete cascade,
  id      text not null,
  name    text not null default '',
  primary key (user_id, id)
);

-- ---------- 3. 责任人 ----------
create table if not exists public.wh_persons (
  user_id uuid not null references auth.users (id) on delete cascade,
  name    text not null,
  primary key (user_id, name)
);

-- ---------- 4. 物料 ----------
create table if not exists public.wh_items (
  user_id     uuid        not null references auth.users (id) on delete cascade,
  id          text        not null,
  name        text        not null default '',
  code        text        not null default '',
  category    text        not null default '',
  type        text        not null default '',
  location    text        not null default '',
  qty         integer     not null default 0 check (qty >= 0),
  unit        text        not null default '个',
  responsible text        not null default '',
  remark      text        not null default '',
  photos      text[]      not null default '{}',   -- Storage 对象路径（不再是 base64）
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists wh_items_user_name_idx on public.wh_items (user_id, name);
create index if not exists wh_items_user_code_idx on public.wh_items (user_id, code);

-- ---------- 5. 领用记录 ----------
create table if not exists public.wh_issues (
  user_id   uuid        not null references auth.users (id) on delete cascade,
  id        text        not null,
  item_id   text        not null default '',
  item_name text        not null default '',
  qty       integer     not null default 0,
  unit      text        not null default '个',
  person    text        not null default '',
  time      timestamptz,
  note      text        not null default '',
  primary key (user_id, id)
);
create index if not exists wh_issues_user_time_idx on public.wh_issues (user_id, time desc);

-- ---------- 6. 盘点会话 ----------
create table if not exists public.wh_count_sessions (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  id         text        not null,
  counter    text        not null default '',
  scope      text        not null default '',       -- 对应旧数据 category 字段（all / 分类id / loc::库位）
  start_time timestamptz,
  end_time   timestamptz,
  status     text        not null default 'active' check (status in ('active', 'finished')),
  primary key (user_id, id)
);

-- ---------- 7. 盘点明细行 ----------
create table if not exists public.wh_count_lines (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  id         text        not null,
  session_id text        not null,
  item_id    text        not null default '',
  name       text        not null default '',
  code       text        not null default '',
  category   text        not null default '',
  location   text        not null default '',
  unit       text        not null default '个',
  book_qty   integer     not null default 0,
  actual_qty integer,                                -- null = 未盘
  diff       integer,                                -- actual_qty - book_qty
  reason     text        not null default '',
  counted    boolean     not null default false,
  photos     text[]      not null default '{}',
  primary key (user_id, id)
);
create index if not exists wh_count_lines_user_session_idx on public.wh_count_lines (user_id, session_id);

-- ---------- 8. updated_at 自动维护（复用 01_schema.sql 里的函数） ----------
drop trigger if exists wh_items_set_updated_at on public.wh_items;
create trigger wh_items_set_updated_at
  before update on public.wh_items
  for each row execute function public.set_updated_at ();

-- ---------- 9. RLS：每人只能读写自己的行（模式与现表一致） ----------
alter table public.wh_categories     enable row level security;
alter table public.wh_locations      enable row level security;
alter table public.wh_persons        enable row level security;
alter table public.wh_items          enable row level security;
alter table public.wh_issues         enable row level security;
alter table public.wh_count_sessions enable row level security;
alter table public.wh_count_lines    enable row level security;

do $$
declare t text;
begin
  foreach t in array array[
    'wh_categories', 'wh_locations', 'wh_persons', 'wh_items',
    'wh_issues', 'wh_count_sessions', 'wh_count_lines'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format(
      'create policy %I on public.%I for all using (user_id = auth.uid ()) with check (user_id = auth.uid ())',
      t || '_own', t
    );
  end loop;
end $$;

-- ---------- 10. 授权：登录用户可读写，匿名零权限 ----------
revoke all on public.wh_categories     from anon;
revoke all on public.wh_locations      from anon;
revoke all on public.wh_persons        from anon;
revoke all on public.wh_items          from anon;
revoke all on public.wh_issues         from anon;
revoke all on public.wh_count_sessions from anon;
revoke all on public.wh_count_lines    from anon;

grant select, insert, update, delete on public.wh_categories     to authenticated;
grant select, insert, update, delete on public.wh_locations      to authenticated;
grant select, insert, update, delete on public.wh_persons        to authenticated;
grant select, insert, update, delete on public.wh_items          to authenticated;
grant select, insert, update, delete on public.wh_issues         to authenticated;
grant select, insert, update, delete on public.wh_count_sessions to authenticated;
grant select, insert, update, delete on public.wh_count_lines    to authenticated;

-- ---------- 11. 照片桶（私有 + 按用户路径隔离 + CDN） ----------
insert into storage.buckets (id, name, public)
values ('item-photos', 'item-photos', false)
on conflict (id) do nothing;

drop policy if exists "item_photos_own" on storage.objects;
create policy "item_photos_own"
  on storage.objects
  for all
  using (
    bucket_id = 'item-photos'
    and (storage.foldername (name))[1] = auth.uid ()::text
  )
  with check (
    bucket_id = 'item-photos'
    and (storage.foldername (name))[1] = auth.uid ()::text
  );

-- ---------- 12. 自检：应返回 7 张 wh_ 表的策略名 ----------
select tablename, policyname
  from pg_policies
 where schemaname = 'public' and tablename like 'wt\_%'
 order by tablename;
