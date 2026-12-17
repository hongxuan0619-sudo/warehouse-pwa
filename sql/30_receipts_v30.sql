-- v30: 入库记录（新一批到货）。纯加法，不改已有表。
create table if not exists public.wh_receipts (
  user_id   uuid not null references auth.users(id) on delete cascade,
  id        text not null,
  item_id   text not null default '',
  item_name text not null default '',
  qty       integer not null default 0,
  unit      text not null default '个',
  loc       text not null default '',
  source    text not null default '',
  note      text not null default '',
  time      timestamptz,
  primary key (user_id, id)
);
create index if not exists wh_receipts_user_time_idx on public.wh_receipts (user_id, time desc);
alter table public.wh_receipts enable row level security;
drop policy if exists wh_receipts_own on public.wh_receipts;
create policy wh_receipts_own on public.wh_receipts for all using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.wh_receipts from anon;
grant select, insert, update, delete on public.wh_receipts to authenticated;
