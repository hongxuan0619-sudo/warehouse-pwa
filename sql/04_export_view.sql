-- ============================================================
-- 移动仓储台账 · 数据呈现 / 取数脚本
-- 在 Supabase SQL Editor 中运行，结果区右上角可 Export 为 CSV / JSON
--
-- 说明：
--   1. 数据存在 warehouse_data.data（jsonb）中，本脚本把它拍平成表格；
--   2. SQL Editor 以管理员身份运行，不过滤 id 会看到所有用户的数据，
--      建议把下面每段开头注释里的 id 条件按需打开；
--   3. 每段查询独立，可只跑你需要的那几段。
-- ============================================================

-- ---------- 1. 库存物品清单 ----------
select
  i->>'code'        as 编号,
  i->>'name'        as 名称,
  i->>'category'    as 分类ID,
  i->>'type'        as 类型,
  i->>'location'    as 库位,
  (i->>'qty')::int  as 数量,
  i->>'unit'        as 单位,
  i->>'responsible' as 责任人,
  i->>'remark'      as 备注,
  i->>'updatedAt'   as 更新时间
from public.warehouse_data w,
     jsonb_array_elements(w.data->'items') i
-- where w.id = '你的用户uuid'
order by 分类ID, 名称;

-- ---------- 2. 领用记录 ----------
select
  r->>'itemName' as 物品,
  (r->>'qty')::int as 数量,
  r->>'unit'     as 单位,
  r->>'person'   as 领取人,
  r->>'time'     as 领用时间,
  r->>'note'     as 备注
from public.warehouse_data w,
     jsonb_array_elements(w.data->'issues') r
-- where w.id = '你的用户uuid'
order by 领用时间 desc;

-- ---------- 3. 盘点历史（每个会话一行：范围 / 盘点人 / 时间 / 条目数） ----------
select
  s->>'scope'     as 盘点范围,
  s->>'counter'   as 盘点人,
  s->>'createdAt' as 创建时间,
  s->>'finishedAt' as 完成时间,
  jsonb_array_length(coalesce(s->'items', '[]'::jsonb)) as 条目数
from public.warehouse_data w,
     jsonb_array_elements(w.data->'countSessions') s
-- where w.id = '你的用户uuid'
order by 创建时间 desc;

-- ---------- 4. 盘点明细（每个会话的每一行：账面 / 实盘 / 差异原因） ----------
select
  s->>'createdAt'          as 会话时间,
  li->>'name'              as 物品,
  (li->>'bookQty')::int    as 账面数量,
  (li->>'actualQty')::int  as 实盘数量,
  li->>'reason'            as 差异原因,
  (li->>'counted')::bool   as 已盘
from public.warehouse_data w,
     jsonb_array_elements(w.data->'countSessions') s,
     jsonb_array_elements(coalesce(s->'items', '[]'::jsonb)) li
-- where w.id = '你的用户uuid'
order by 会话时间 desc, 物品;

-- ---------- 5. 责任人 / 分类 / 库位 清单 ----------
select
  '责任人' as 类型, p->>0 as 名称
  from public.warehouse_data w, jsonb_array_elements(w.data->'persons') p
union all
select '分类', c->>'name'
  from public.warehouse_data w, jsonb_array_elements(w.data->'categories') c
union all
select '库位', l->>'name'
  from public.warehouse_data w, jsonb_array_elements(w.data->'locations') l;
-- where w.id = '你的用户uuid'   -- 三段 union 各自的数据来源相同，按需加

-- ---------- 6. 全量原始数据（备份 / 迁移用，整行 JSON） ----------
select id, data, updated_at
  from public.warehouse_data;
-- where id = '你的用户uuid'
