-- v31: 入库可附到货照片（纯加法）
alter table public.wh_receipts add column if not exists photos text[] not null default '{}'::text[];
