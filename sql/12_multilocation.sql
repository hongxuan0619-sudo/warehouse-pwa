-- ==================================================================
-- 12_multilocation.sql —— 同一物料多货位分布
-- ------------------------------------------------------------------
-- 背景：同一种货物可能分放多个货位（如 电机×10 分放 A-2/B-1/C-5）。
-- 方案：wh_items 增加 stocks jsonb 列，存货位明细数组：
--       [{"loc":"A-2","qty":4},{"loc":"B-1","qty":3}]
--       qty 仍表示总数（= 各行之和），保持列表/搜索/预警按物料维度。
-- 兼容：保留原 location 列不动；stocks 为空时前端用 location+qty 兜底。
-- 执行一次即可；可重复执行（幂等）。
-- ==================================================================

-- ---------- 1. 新增 stocks 列（物料货位分布） ----------
alter table public.wh_items
  add column if not exists stocks jsonb not null default '[]'::jsonb;

-- ---------- 1b. 新增 loc 列（领用记录出库货位） ----------
alter table public.wh_issues
  add column if not exists loc text not null default '';

-- ---------- 2. 存量数据迁移（仅一次，幂等） ----------
-- 已存在的单货位物料：把 location/qty 转成 stocks 首项
update public.wh_items
   set stocks = jsonb_build_array(
         jsonb_build_object('loc', coalesce(location, ''), 'qty', qty)
       )
 where stocks = '[]'::jsonb
   and coalesce(location, '') <> '';

-- ---------- 3. 自检（每条物料应至少有一个货位项，总和 = qty） ----------
select id, name, qty, location, stocks
  from public.wh_items
 order by name;
