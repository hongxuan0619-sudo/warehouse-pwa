
"use strict";
/* ================= 纯业务逻辑（不依赖 DOM，可在 Node 中单测） ================= */

const APP_TITLE = "移动仓储台账";
const LOCAL_KEY = "warehouse_pwa_v1";
/* Backend config: copy your own Supabase project URL + anon key into assets/js/config.js.
   The anon key is public by design; row-level security protects the data. */
const _cfg = (typeof window !== "undefined" && window.WAREHOUSE_CONFIG) || {};
const DEFAULT_CLOUD_URL = _cfg.supabaseUrl || "YOUR_SUPABASE_URL";
const DEFAULT_CLOUD_KEY = _cfg.supabaseAnonKey || "YOUR_SUPABASE_ANON_KEY";
const BACKEND_CONFIGURED = !/YOUR_SUPABASE/.test(DEFAULT_CLOUD_URL + DEFAULT_CLOUD_KEY);
/** 同域代理路径（Cloudflare Pages Function → Supabase）。手机/国内网络直连 supabase.co 失败时走这里。 */
const CLOUD_PROXY_PATH = "/sb";
const TYPES = ["工具", "设备", "消耗品", "紧固件", "其他"];
const UNITS = ["个", "只", "套", "盒", "包", "箱", "公斤", "米", "卷"];
const CUSTOM_UNITS_KEY = "warehouse_custom_units";
/** 无 localStorage（单测 vm）时用内存兜底 */
let customUnitsMem = [];
function loadCustomUnits() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      const raw = localStorage.getItem(CUSTOM_UNITS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        customUnitsMem = arr.map(String).filter(Boolean);
        return customUnitsMem.slice();
      }
    }
  } catch (e) { /* ignore */ }
  return customUnitsMem.slice();
}
function rememberCustomUnit(unit) {
  const u = String(unit || "").trim();
  if (!u || UNITS.indexOf(u) >= 0) return;
  customUnitsMem = [...new Set([...loadCustomUnits(), u])];
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      localStorage.setItem(CUSTOM_UNITS_KEY, JSON.stringify(customUnitsMem));
    }
  } catch (e) { /* ignore */ }
  try {
    if (typeof state !== "undefined" && state && state.data) {
      const cur = Array.isArray(state.data.units) ? state.data.units : [];
      if (cur.indexOf(u) < 0) state.data.units = [...cur, u];
    }
  } catch (e) { /* ignore */ }
}
function isBuiltinUnit(u) {
  return UNITS.indexOf(String(u || "").trim()) >= 0;
}
function isCustomUnit(u) {
  const s = String(u || "").trim();
  if (!s || isBuiltinUnit(s)) return false;
  const customs = loadCustomUnits();
  const fromData = (typeof state !== "undefined" && state && state.data && Array.isArray(state.data.units)) ? state.data.units : [];
  return customs.indexOf(s) >= 0 || fromData.indexOf(s) >= 0;
}
/** 删自建单位名单；物料上已写的单位文字保留不动 */
function forgetCustomUnit(unit) {
  const u = String(unit || "").trim();
  if (!u || isBuiltinUnit(u)) return { ok: false, reason: "builtin" };
  customUnitsMem = loadCustomUnits().filter(function (x) { return x !== u; });
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      localStorage.setItem(CUSTOM_UNITS_KEY, JSON.stringify(customUnitsMem));
    }
  } catch (e) { /* ignore */ }
  let used = 0;
  try {
    if (typeof state !== "undefined" && state && state.data) {
      const cur = Array.isArray(state.data.units) ? state.data.units : [];
      state.data.units = cur.filter(function (x) { return x !== u; });
      used = (state.data.items || []).filter(function (it) { return String(it.unit || "").trim() === u; }).length;
    }
  } catch (e) { /* ignore */ }
  return { ok: true, used: used };
}
const REASONS = ["与领用相符", "未登记领用", "找不到", "放错货位", "报废损耗"];

/** 3D 过道货位（与 shelf-3d AISLES.locationKey 对齐；幂等写入 settings） */
const DEFAULT_AISLE_LOCATIONS = [
  { id: "aisle-wh-c-east", name: "仓库C侧过道" },
  { id: "aisle-wh-ab-south", name: "仓库A-B南侧过道" },
  { id: "aisle-wh-cd-corner", name: "仓库C-D间过道" },
  { id: "aisle-wh-d-east", name: "仓库D东侧过道" },
];

/* ================= 货位编码：货架A-D + 竖节小写字母 + 层数（例 Ab2、Cc4、Dd5） =================
   A/B/C 竖节 a-c（3 节），D 竖节 a-d（4 节）；A/B/D 5 层(1-5)，C 4 层(1-4)，从下到上。共 62 个货位。
   与 shelf-3d/src/utils/slot.ts 规则一致。旧位置字段不改写：不符合编码的原样保留。 */
const SLOT_LEVELS = 5; // 最大层数
const SLOT_SHELVES = { A: 3, B: 3, C: 3, D: 4 }; // 竖节数
const SLOT_SHELF_LEVELS = { A: 5, B: 5, C: 4, D: 5 }; // 层数
const SLOT_BAY_LETTERS = "abcd";

function slotCode(shelf, bayIndex, level) {
  const s = String(shelf || "").toUpperCase();
  const bays = SLOT_SHELVES[s];
  if (!bays) return "";
  if (!Number.isInteger(bayIndex) || bayIndex < 0 || bayIndex >= bays) return "";
  if (!Number.isInteger(level) || level < 1 || level > SLOT_SHELF_LEVELS[s]) return "";
  return s + SLOT_BAY_LETTERS[bayIndex] + String(level);
}
/** 大小写不敏感，忽略空格 - _ · . ；非法返回 null */
function parseSlot(raw) {
  const s = String(raw == null ? "" : raw).trim().replace(/[\s\-_·.]/g, "");
  const m = /^([A-Da-d])([A-Da-d])([1-5])$/.exec(s);
  if (!m) return null;
  const shelf = m[1].toUpperCase();
  const bayIndex = SLOT_BAY_LETTERS.indexOf(m[2].toLowerCase());
  const level = Number(m[3]);
  const code = slotCode(shelf, bayIndex, level);
  if (!code) return null;
  return { shelf: shelf, bayIndex: bayIndex, bayLetter: SLOT_BAY_LETTERS[bayIndex], level: level, code: code };
}
/** 合法编码规范化为 Ab2；其它（旧位置/自由文本）仅去首尾空格 */
function canonLoc(raw) {
  const s = String(raw == null ? "" : raw).trim();
  const p = parseSlot(s);
  return p ? p.code : s;
}
/** 形似编码但不合法（如 Cd2、Ab6）→ 返回提示；否则 "" */
function slotProblem(raw) {
  const s = String(raw == null ? "" : raw).trim().replace(/[\s\-_·.]/g, "");
  if (!/^[A-Da-d][A-Za-z]\d+$/.test(s) || parseSlot(s)) return "";
  const shelf = s[0].toUpperCase();
  return "「" + String(raw).trim() + "」不是有效货位：" + shelf + " 货架竖节为 a-" + SLOT_BAY_LETTERS[SLOT_SHELVES[shelf] - 1] + "，层数 1-" + SLOT_SHELF_LEVELS[shelf];
}
function allSlotCodes() {
  const out = [];
  Object.keys(SLOT_SHELVES).forEach((sh) => {
    for (let b = 0; b < SLOT_SHELVES[sh]; b++) for (let l = 1; l <= SLOT_SHELF_LEVELS[sh]; l++) out.push(slotCode(sh, b, l));
  });
  return out;
}
/** "A/B" 这类多货位拼接文本逐段规范化 */
function canonLocText(raw) {
  return String(raw == null ? "" : raw).split("/").map(canonLoc).join("/");
}

const defaultData = () => ({
  categories: [
    { id: "A", name: "A类 - 重点工具/设备" },
    { id: "B", name: "B类 - 普通工具" },
    { id: "C", name: "C类 - 低值消耗品" },
    { id: "D", name: "D类 - 螺栓紧固件" },
  ],
  locations: [
    { id: "L1", name: "A区-01" },
    { id: "L2", name: "B区-工具柜" },
    { id: "L3", name: "C区-耗材架" },
  ],
  persons: [],
  units: [],
  items: [],
  issues: [],
  receipts: [],
  countSessions: [],
  currentCount: null,
  revision: 0,
  syncedRevision: 0,
});

function uid(prefix) {
  return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}
const newId = (prefix) => uid(prefix);

function asPhotos(raw) {
  if (Array.isArray(raw)) return raw.filter((p) => typeof p === "string" && p.length > 0);
  if (typeof raw === "string" && raw) return [raw];
  return [];
}

function normalizeRemote(raw) {
  const base = defaultData();
  if (!raw || typeof raw !== "object") return base;
  const r = raw;
  const categories = Array.isArray(r.categories) ? r.categories : base.categories;
  const locations = Array.isArray(r.locations) ? r.locations : base.locations;
  const persons = Array.isArray(r.persons) ? r.persons : [];
  const units = Array.isArray(r.units) ? r.units.map(String).filter(Boolean) : [];
  const itemsRaw = Array.isArray(r.items) ? r.items : [];
  const items = itemsRaw.map((it) => {
    const o = it;
    const qty =
      typeof o.qty === "number" ? o.qty
      : typeof o.bookQty === "number" ? o.bookQty
      : Number(o.qty ?? o.bookQty ?? 0) || 0;
    return {
      id: String(o.id ?? uid("item")),
      name: String(o.name ?? ""),
      code: String(o.code ?? ""),
      category: String(o.category ?? categories[0]?.id ?? "A"),
      type: String(o.type ?? "工具"),
      location: String(o.location ?? ""),
      qty,
      responsible: String(o.responsible ?? ""),
      remark: String(o.remark ?? ""),
      photos: asPhotos(o.photos ?? o.photo),
      unit: typeof o.unit === "string" && o.unit.trim() ? o.unit.trim() : "个",
      updatedAt: String(o.updatedAt ?? new Date().toISOString()),
    };
  });
  const issues = Array.isArray(r.issues) ? r.issues : [];
  const countSessions = Array.isArray(r.countSessions)
    ? r.countSessions.map((s) => ({
        ...s,
        items: (s.items ?? []).map((line) => ({ ...line, photos: asPhotos(line.photos) })),
      }))
    : [];
  const currentCount = r.currentCount ?? null;
  const revision = typeof r.revision === "number" ? r.revision : items.length || countSessions.length ? 1 : 0;
  return {
    categories: categories.length ? categories : base.categories,
    locations: locations.length ? locations : base.locations,
    persons,
    units: [...new Set([...units, ...loadCustomUnits()])],
    items,
    issues,
    receipts: Array.isArray(r.receipts) ? r.receipts : [],
    countSessions,
    currentCount,
    revision,
    syncedRevision: revision,
  };
}

/* localStorage 不再镜像业务数据（5~10MB 上限与整包同步问题已移除）；
   数据全部经云表读写，这两个函数保留仅为兼容旧引用。 */
function localKey() { return LOCAL_KEY + "_unused"; }
function loadLocal() { return defaultData(); }
function saveLocal() { /* 业务数据直接入云，不落本地 */ }

const bump = (data) => ({ ...data, revision: data.revision + 1 });

/* ---------- 账号与云端同步（Supabase Auth + 用户级数据行） ---------- */

let sbClient = null;
/** 浏览器优先走同域 /sb 代理；无 window（单测）或不在 http(s) 页时直连。 */
function resolveCloudUrl() {
  try {
    if (_cfg.useSameOriginProxy && typeof location !== "undefined" && /^https?:$/.test(location.protocol) && location.host) {
      return location.origin + CLOUD_PROXY_PATH;
    }
  } catch (e) { /* ignore */ }
  return DEFAULT_CLOUD_URL;
}

function getSb() {
  if (!sbClient) {
    sbClient = window.supabase.createClient(resolveCloudUrl(), DEFAULT_CLOUD_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
  return sbClient;
}

function currentUser() {
  return state.user || null;
}

function friendlyCloudError(error) {
  const msg = (error && (error.message || error.error_description || error.msg)) || String(error || "云端错误");
  if (/Failed to fetch|NetworkError|Load failed|network|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|fetch|CORS|TypeError:\s*Failed/i.test(msg)) {
    return "无法连接云端数据库（网络失败）。请确认网络/VPN 可用后重试；若仍失败请联系维护者检查 Supabase 服务。";
  }
  if (/invalid[_ ]login[_ ]credentials|invalid credentials|email not confirmed/i.test(msg)) {
    return /email not confirmed/i.test(msg) ? "请先到邮箱完成验证再登录" : "邮箱或密码不正确";
  }
  if (/row-level security|permission denied|not authenticated|JWT|RLS/i.test(msg)) {
    return "云端拒绝访问：请确认已登录，且数据库表权限已按账号体系配置";
  }
  if (/column\s+"?id"?\s+does not exist/i.test(msg)) {
    return "同步字段不匹配（责任人表无 id 列）。请刷新页面使用最新版本后重试。";
  }
  if (/column\s+".+"\s+does not exist/i.test(msg)) {
    return "云端表结构与客户端不一致，请刷新或联系维护者。" + "（详情已隐藏技术信息）";
  }
  if (/duplicate key|unique constraint|already exists/i.test(msg)) {
    return "数据已存在，请勿重复保存";
  }
  if (/violates check constraint|check constraint|null value|not-null|invalid input/i.test(msg)) {
    return "填写内容不符合规则，请检查数量、货位与必填项后重试";
  }
  if (/Payload too large|entity too large|413|maximum allowed size|Object exceeded/i.test(msg)) {
    return "照片过大，请减少张数或换更小的图片后重试";
  }
  if (/Bucket not found|storage|mime type|not allowed/i.test(msg)) {
    return "照片上传失败：存储服务异常或格式不支持，请换一张图重试";
  }
  if (/^[A-Za-z0-9_ ."'\[\]-]+$/.test(msg) && /[A-Za-z]{4,}/.test(msg)) {
    return "保存失败，请检查网络后重试。若反复出现请联系维护者。";
  }
  return msg;
}



async function authSignUp(email, password) {
  try {
    const { data, error } = await getSb().auth.signUp({ email, password });
    if (error) return { error: friendlyCloudError(error) };
    if (data && data.session) return { ok: true };
    return { ok: true, needConfirm: true };
  } catch (err) {
    return { error: friendlyCloudError(err) };
  }
}

async function authSignIn(email, password) {
  try {
    const { data, error } = await getSb().auth.signInWithPassword({ email, password });
    if (error) return { error: friendlyCloudError(error) };
    return { ok: true };
  } catch (err) {
    return { error: friendlyCloudError(err) };
  }
}

async function authSignOut() {
  try { await getSb().auth.signOut(); } catch { /* ignore */ }
}


function compressImage(file, maxWidth = 900, quality = 0.68) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("img"));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("canvas"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

const catName = (data, id) => data.categories.find((c) => c.id === id)?.name ?? id;
const unitOf = (unit) => (unit && unit.trim() ? unit : "个");

function localMonthKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 7);
  const pad = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1);
}

function scopeLabel(data, scope) {
  if (!scope || scope === "all") return "全部";
  if (scope.startsWith("loc::")) return "货位 " + (scope.slice(5) || "未填");
  return catName(data, scope);
}

function monthIssues(data) {
  const month = localMonthKey(new Date().toISOString());
  return data.issues.filter((issue) => localMonthKey(issue.time) === month);
}

function itemStocks(item) {
  /* 读取时把合法货位规范化（ab2→Ab2）；旧位置原样 */
  if (item && item.stocks && item.stocks.length) return item.stocks.map((s) => ({ ...s, loc: canonLoc(s && s.loc) }));
  return [{ loc: canonLoc((item && item.location) || ""), qty: (item && item.qty) || 0 }];
}
/** 物料是否在某货位（大小写不敏感） */
function itemInLoc(item, loc) {
  const want = canonLoc(loc);
  return itemStocks(item).some((s) => s.loc === want);
}
/** 货位搜索：名称/编号/责任人/各货位文本；查询词若是货位编码也按规范编码匹配 */
function itemLocBlob(item) {
  return (itemStocks(item).map((s) => s.loc).join(" ") + " " + canonLocText(item.location || "")).toLowerCase();
}
function locQueryMatches(item, rawQ) {
  const q = String(rawQ || "").trim().toLowerCase();
  if (!q) return true;
  const blob = itemLocBlob(item);
  if (blob.includes(q)) return true;
  const p = parseSlot(q);
  return !!(p && blob.includes(p.code.toLowerCase()));
}
function stocksTotal(stocks) {
  return (stocks || []).reduce((s, x) => s + (Number(x && x.qty) || 0), 0);
}
function stocksText(item) {
  const rows = itemStocks(item).filter((x) => x.loc);
  return rows.map((x) => x.loc + " ×" + (Number(x.qty) || 0)).join(" · ");
}
function mergeStocks(stocks) {
  const m = {};
  (stocks || []).forEach((s) => {
    const loc = canonLoc(s && s.loc ? String(s.loc) : "");
    const qty = Math.max(0, Number(s && s.qty) || 0);
    if (!loc && qty === 0) return;
    const key = loc || "__none__";
    m[key] = (m[key] || 0) + qty;
  });
  return Object.keys(m).map((k) => ({ loc: k === "__none__" ? "" : k, qty: m[k] }));
}
function locationOptions(data) {
  const names = new Set();
  data.locations.forEach((loc) => { if (loc.name) names.add(loc.name); });
  data.items.forEach((item) => {
    if (item.location) names.add(canonLocText(item.location));
    itemStocks(item).forEach((s) => { if (s.loc) names.add(s.loc); });
  });
  return [...names];
}

function issueError(item, qty, person, loc) {
  if (!item) return "请选择货物";
  if (!person.trim()) return "请填写领取人";
  if (!qty || qty <= 0) return "数量要大于 0";
  if (qty > item.qty) return "现有只有 " + item.qty + unitOf(item.unit) + "，不能领这么多";
  if (loc) {
    const row = itemStocks(item).find((s) => s.loc === loc);
    if (!row) return "货位不存在";
    if (qty > (Number(row.qty) || 0)) {
      return loc + " 货位只有 " + (Number(row.qty) || 0) + unitOf(item.unit) + "，不能领这么多";
    }
  }
  return "";
}

function withIssue(data, item, input) {
  const current = data.items.find((row) => row.id === item.id) ?? item;
  const stocks = itemStocks(current).map((s) => ({ loc: s.loc || "", qty: Number(s.qty) || 0 }));
  let remaining = Number(input.qty) || 0;
  let usedLoc = input.loc || "";
  if (usedLoc) {
    stocks.forEach((s, i) => {
      if (s.loc === usedLoc) stocks[i] = { ...s, qty: Math.max(0, s.qty - remaining) };
    });
  } else {
    for (let i = 0; i < stocks.length && remaining > 0; i++) {
      const take = Math.min(stocks[i].qty, remaining);
      if (take > 0 && !usedLoc) usedLoc = stocks[i].loc;
      stocks[i] = { ...stocks[i], qty: stocks[i].qty - take };
      remaining -= take;
    }
  }
  const issue = {
    id: newId("issue"),
    itemId: current.id,
    itemName: current.name,
    qty: input.qty,
    unit: current.unit,
    person: input.person.trim(),
    time: input.time,
    note: input.note.trim(),
    loc: usedLoc,
  };
  const persons = data.persons.includes(issue.person) ? data.persons : [...data.persons, issue.person];
  return bump({
    ...data,
    persons,
    issues: [issue, ...data.issues],
    items: data.items.map((row) =>
      row.id === current.id
        ? { ...row, qty: stocksTotal(stocks), stocks: stocks, updatedAt: new Date().toISOString() }
        : row,
    ),
  });
}

function withoutIssue(data, issue, restore) {
  let items = data.items;
  if (restore) {
    items = data.items.map((row) => {
      if (row.id !== issue.itemId) return row;
      const stocks = itemStocks(row).map((s) => ({ loc: s.loc || "", qty: Number(s.qty) || 0 }));
      const loc = issue.loc || "";
      const hit = stocks.findIndex((s) => s.loc === loc);
      if (loc && hit >= 0) stocks[hit] = { ...stocks[hit], qty: stocks[hit].qty + issue.qty };
      else if (loc) stocks.push({ loc: loc, qty: issue.qty });
      else if (stocks.length) stocks[0] = { ...stocks[0], qty: stocks[0].qty + issue.qty };
      else stocks.push({ loc: row.location || "", qty: issue.qty });
      return { ...row, qty: stocksTotal(stocks), stocks: stocks, updatedAt: new Date().toISOString() };
    });
  }
  return bump({ ...data, issues: data.issues.filter((row) => row.id !== issue.id), items });
}

/* ---------- 入库（新一批到货）：给已有物料加数量并记入库记录 ---------- */
function receiptError(item, qty) {
  if (!item) return "请选择要入库的物料";
  if (!qty || qty <= 0 || !Number.isFinite(qty)) return "入库数量要大于 0";
  if (Math.floor(qty) !== qty) return "入库数量请填整数";
  return "";
}

function withReceipt(data, item, input) {
  const current = data.items.find((row) => row.id === item.id) ?? item;
  const qty = Number(input.qty) || 0;
  const stocks = itemStocks(current).map((s) => ({ loc: s.loc || "", qty: Number(s.qty) || 0 }));
  const loc = canonLocText(String(input.loc || "").trim());
  let usedLoc = loc;
  const hit = stocks.findIndex((s) => (s.loc || "") === loc);
  if (hit >= 0) stocks[hit] = { ...stocks[hit], qty: stocks[hit].qty + qty };
  else if (loc) stocks.push({ loc: loc, qty: qty });
  else if (stocks.length) { usedLoc = stocks[0].loc || ""; stocks[0] = { ...stocks[0], qty: stocks[0].qty + qty }; }
  else stocks.push({ loc: current.location || "", qty: qty });
  const receipt = {
    id: newId("rcpt"),
    itemId: current.id,
    itemName: current.name,
    qty: qty,
    unit: current.unit,
    loc: usedLoc,
    source: String(input.source || "").trim(),
    note: String(input.note || "").trim(),
    time: input.time,
    photos: Array.isArray(input.photos) ? input.photos : [],
  };
  const locText = stocks.filter((s) => s.loc).map((s) => s.loc);
  return bump({
    ...data,
    receipts: [receipt, ...(data.receipts || [])],
    items: data.items.map((row) =>
      row.id === current.id
        ? { ...row, qty: stocksTotal(stocks), stocks: stocks,
            location: row.location || (locText[0] || ""), updatedAt: new Date().toISOString() }
        : row,
    ),
  });
}

function buildCountSession(data, who, activeScope, scopedItems) {
  const ordered = [...scopedItems].sort(
    (a, b) => a.location.localeCompare(b.location, "zh-CN") || a.name.localeCompare(b.name, "zh-CN"),
  );
  const session = {
    id: newId("count"),
    startTime: new Date().toISOString(),
    counter: who,
    category: activeScope,
    currentIndex: 0,
    items: ordered.map((item) => ({
      itemId: item.id,
      name: item.name,
      code: item.code,
      category: item.category,
      location: item.location,
      unit: item.unit,
      bookQty: item.qty,
      actualQty: null,
      reason: "",
      photos: [],
      counted: false,
    })),
  };
  const persons = data.persons.includes(who) ? data.persons : [...data.persons, who];
  return bump({ ...data, persons, currentCount: session });
}

function countSaveLine(data, nextIndex, n, reason, markCounted, valid) {
  const current = data.currentCount;
  if (!current) return data;
  const idx = current.currentIndex ?? 0;
  const items = current.items.map((line, i) => {
    if (i !== idx) return line;
    if (!valid) return reason === line.reason ? line : { ...line, reason };
    return { ...line, actualQty: n, reason, counted: markCounted ? true : line.counted };
  });
  const last = items.length - 1;
  const index = Math.min(last, Math.max(0, nextIndex));
  return bump({ ...data, currentCount: { ...current, items, currentIndex: index } });
}

function countFinishApply(data, n, reason, valid) {
  const sessionNow = data.currentCount;
  if (!sessionNow) return null;
  const index = sessionNow.currentIndex ?? 0;
  const items = sessionNow.items.map((line, i) => {
    if (i !== index) return line;
    if (!valid) return line;
    return { ...line, actualQty: n, reason, counted: true };
  });
  const closed = {
    ...sessionNow,
    items: items.map((line) => ({
      ...line,
      diff: line.counted && line.actualQty !== null ? line.actualQty - line.bookQty : line.diff,
    })),
    endTime: new Date().toISOString(),
    currentIndex: undefined,
  };
  const stock = data.items.map((item) => {
    const line = closed.items.find((l) => l.itemId === item.id && l.counted && l.actualQty !== null);
    if (!line || line.actualQty === null) return item;
    return { ...item, qty: line.actualQty, updatedAt: new Date().toISOString() };
  });
  return bump({
    ...data,
    items: stock,
    countSessions: [closed, ...data.countSessions],
    currentCount: null,
  });
}

/* ---------- Excel 导出（按需从 CDN 加载 SheetJS） ---------- */

let xlsxCache = null;
async function workbook() {
  if (!xlsxCache) xlsxCache = await import("./assets/vendor/xlsx.mjs");
  return xlsxCache;
}

function sheet(XLSX, rows, widths, name) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!cols"] = widths.map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  return wb;
}

function stamp() {
  return new Date().toISOString().slice(0, 10);
}

async function exportInventory(data) {
  const XLSX = await workbook();
  const rows = [
    [APP_TITLE + " · 库存台账"],
    ["导出时间", new Date().toLocaleString("zh-CN")],
    [],
    ["序号", "分类", "名称", "编号", "类型", "货位", "数量", "单位", "责任人", "备注"],
  ];
  const sorted = [...data.items].sort(
    (a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
  );
  sorted.forEach((item, i) => {
    rows.push([
      i + 1,
      catName(data, item.category),
      item.name,
      item.code,
      item.type,
      item.location,
      item.qty,
      unitOf(item.unit),
      item.responsible,
      item.remark,
    ]);
  });
  rows.push([]);
  rows.push(["合计", "", "", "", "", "", sorted.reduce((s, i) => s + (i.qty || 0), 0)]);
  XLSX.writeFile(
    sheet(XLSX, rows, [6, 18, 22, 14, 10, 14, 10, 8, 12, 18], "库存台账"),
    "库存台账_" + stamp() + ".xlsx",
  );
}

function sessionRows(data, session) {
  const counted = session.items.filter((i) => i.counted);
  const rows = [
    [APP_TITLE + " · 盘点表"],
    ["盘点时间", new Date(session.startTime).toLocaleString("zh-CN")],
    ["盘点人", session.counter, "范围", scopeLabel(data, session.category)],
    [],
    ["序号", "分类", "名称", "编号", "货位", "单位", "盘点前数量", "实盘数量", "差异", "原因"],
  ];
  counted.forEach((line, i) => {
    const diff = line.diff ?? (line.actualQty ?? 0) - line.bookQty;
    rows.push([
      i + 1,
      catName(data, line.category),
      line.name,
      line.code,
      line.location,
      unitOf(line.unit),
      line.bookQty,
      line.actualQty ?? "",
      diff,
      line.reason,
    ]);
  });
  const match = counted.filter((i) => (i.diff ?? 0) === 0).length;
  rows.push([]);
  rows.push([
    "相符", match, "差异", counted.length - match, "相符率",
    counted.length ? ((match / counted.length) * 100).toFixed(1) + "%" : "-",
  ]);
  return rows;
}

async function exportSessions(data, sessions) {
  const XLSX = await workbook();
  const wb = XLSX.utils.book_new();
  if (!sessions.length) return;
  sessions.forEach((session, idx) => {
    const rows = sessionRows(data, session);
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = [6, 16, 20, 12, 12, 8, 12, 10, 8, 16].map((wch) => ({ wch }));
    const label = (idx + 1 + "-" + new Date(session.startTime).toLocaleDateString("zh-CN")).slice(0, 31);
    XLSX.utils.book_append_sheet(wb, ws, label || "盘点" + (idx + 1));
  });
  XLSX.writeFile(wb, "盘点表_" + stamp() + ".xlsx");
}

async function exportVariance(data, month, kind) {
  const rows = [
    [APP_TITLE + (kind === "gain" ? " · 月度盘盈" : " · 月度盘亏")],
    ["月份", month],
    [],
    ["盘点时间", "盘点人", "分类", "名称", "编号", "货位", "单位", "盘点前数量", "实盘数量", "差异", "原因"],
  ];
  let n = 0;
  data.countSessions.forEach((session) => {
    if (localMonthKey(session.startTime) !== month) return;
    session.items.forEach((line) => {
      if (!line.counted) return;
      const diff = line.diff ?? (line.actualQty ?? 0) - line.bookQty;
      if (kind === "gain" && diff <= 0) return;
      if (kind === "loss" && diff >= 0) return;
      n += 1;
      rows.push([
        new Date(session.startTime).toLocaleString("zh-CN"),
        session.counter,
        catName(data, line.category),
        line.name,
        line.code,
        line.location,
        unitOf(line.unit),
        line.bookQty,
        line.actualQty ?? "",
        diff,
        line.reason,
      ]);
    });
  });
  if (n === 0) return 0;
  const XLSX = await workbook();
  XLSX.writeFile(
    sheet(XLSX, rows, [20, 10, 16, 18, 12, 12, 8, 12, 10, 8, 16], kind === "gain" ? "盘盈" : "盘亏"),
    (kind === "gain" ? "盘盈" : "盘亏") + "_" + month + ".xlsx",
  );
  return n;
}

async function exportIssues(data) {
  const XLSX = await workbook();
  const rows = [
    [APP_TITLE + " · 领用记录"],
    ["导出时间", new Date().toLocaleString("zh-CN")],
    [],
    ["日期", "货物", "数量", "单位", "领取人", "备注"],
  ];
  [...data.issues]
    .sort((a, b) => b.time.localeCompare(a.time))
    .forEach((issue) => {
      rows.push([
        fmtDate(issue.time),
        issue.itemName,
        issue.qty,
        unitOf(issue.unit),
        issue.person,
        issue.note,
      ]);
    });
  XLSX.writeFile(
    sheet(XLSX, rows, [20, 22, 8, 8, 12, 24], "领用记录"),
    "领用记录_" + stamp() + ".xlsx",
  );
}

/* ================= 浏览器 UI 层 ================= */

const ICONS = {
  cube: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/>',
  package: '<path d="M16.5 9.4 7.55 4.24"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  truck: '<path d="M5 18H3V6a1 1 0 0 1 1-1h10v13"/><path d="M14 9h3.6a1 1 0 0 1 .8.4l2.4 3.2a1 1 0 0 1 .2.6V16h-2"/><path d="M15 18H9"/><circle cx="6.5" cy="18" r="2"/><circle cx="15.5" cy="18" r="2"/>',
  clipboard: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 15h.01"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M12 3v7"/><path d="m9 7 3 3 3-3"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  settings: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  mappin: '<path d="M20 10c0 4.5-8 12-8 12s-8-7.5-8-12a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y2="12" x2="9"/>',
};

function icon(name, cls) {
  return '<svg class="ic ' + (cls || "") + '" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || "") + "</svg>";
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function toLocalInput(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d.getTime()) ? "" : d.toLocaleDateString("zh-CN"); };
/* 只取日期（YYYY-MM-DD），领用/入库只记到天 */
function toLocalDate(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}
function dateValue(v) {
  const s = String(v || "");
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : toLocalDate(new Date());
}
/* 日期按当地中午入库，避免跨时区显示成前一天 */
function dateToISO(v) {
  const d = new Date(dateValue(v) + "T12:00:00");
  return (isNaN(d.getTime()) ? new Date() : d).toISOString();
}
const fmtDT = (iso) => new Date(iso).toLocaleString("zh-CN");

const state = {
  data: defaultData(),
  tab: "items",
  syncLabel: "本地",
  toast: null,
  ready: false,
  user: null,
  authed: false,
  authBusy: false,
  guest: { showGate: false, loading: false, loaded: false, q: "", sel: null, selIndex: 0, err: "", lastTry: 0, items: [], categories: [], locations: [], persons: [] },
};

const ui = {
  ledger: { filter: "all", loc: "all", q: "", view: "stock", viewing: null, viewPhotoIndex: 0, receiving: null, confirmDel: null, editing: null, issuing: null, preview: null, previewIndex: 0 },
  combo: null,
  issues: { itemId: "", itemQuery: "", qty: "1", person: "", time: toLocalDate(new Date()), note: "", loc: "", pendingDelete: null, imageHits: null, imageSearching: false, viewing: null, viewPhotoIndex: 0 },
  count: { view: "count", scopeKind: "all", scopeValue: "", counter: "", card: { actual: "", reason: "" }, cardFor: null },
  history: { picked: [], open: null, month: localMonthKey(new Date().toISOString()) },
  auth: { mode: "login", email: "", password: "", error: "" },
  settings: { cat: "", loc: "", person: "", renameCat: null, renameLoc: null },
  form: null,
  receiptForm: { itemId: "", itemQuery: "", imageHits: null, imageSearching: false, fixed: false, qty: "", loc: "", source: "", note: "", time: toLocalDate(new Date()), photos: [] },
  issueForm: { qty: "1", person: "", time: toLocalDate(new Date()), note: "", loc: "" },
};

/* ---------- 渲染核心（含焦点/滚动位置保持） ---------- */

let lastTab = null;

function restoreChipScroll(keepX) {
  if (typeof document === "undefined") return;
  document.querySelectorAll("[data-keep-scroll]").forEach(function (el) {
    const k = el.getAttribute("data-keep-scroll");
    if (keepX && typeof keepX[k] === "number") el.scrollLeft = keepX[k];
    const on = el.querySelector(".active");
    if (!on || !el.getBoundingClientRect) return;
    const a = on.getBoundingClientRect(); const b = el.getBoundingClientRect();
    if (!b.width) return;
    if (a.left < b.left) el.scrollLeft -= (b.left - a.left) + 8;
    else if (a.right > b.right) el.scrollLeft += (a.right - b.right) + 8;
  });
}
function render() {
  const app = document.getElementById("app");
  const active = document.activeElement;
  const bindPath = active && active.dataset && active.dataset.bind ? active.dataset.bind : null;
  const selStart = active && typeof active.selectionStart === "number" ? active.selectionStart : null;
  const selEnd = active && typeof active.selectionEnd === "number" ? active.selectionEnd : null;
  const scrollY = window.scrollY;
  /* 横向滚动的分类条重绘后保持原位置（否则点了靠右的 D 类，条会跳回「全部物料」） */
  const keepX = {};
  if (app && app.querySelectorAll) app.querySelectorAll("[data-keep-scroll]").forEach(function (el) { keepX[el.getAttribute("data-keep-scroll")] = el.scrollLeft; });
  if (!state.ready) {
    app.innerHTML = '<main class="loading">正在打开仓储台账…</main>';
    return;
  }
  if (!state.authed) {
    if (state.guest.showGate) {
      app.innerHTML = gateHTML();
    } else {
      app.innerHTML = guestHTML();
      void hydratePhotos();
      if (!state.guest.loaded && !state.guest.loading && Date.now() - (state.guest.lastTry || 0) > 10000) void guestLoad();
    }
    renderOverlay();
    return;
  }
  if (filePickActive() && app.querySelector('input[type="file"][data-photo]')) {
    filePickDeferred.app = true;
    renderOverlay();
    return;
  }
  const switched = state.tab !== lastTab;
  lastTab = state.tab;
  app.innerHTML = '<a class="skip" href="#main-content">跳到主内容</a>' + headerHTML() + '<main id="main-content" class="wrap' + (switched ? " anim-tab" : "") + '">' + tabHTML() + "</main>";
  renderOverlay();
  if (bindPath) {
    const el = document.querySelector('[data-bind="' + bindPath + '"]');
    if (el) {
      el.focus();
      if (selStart !== null && selEnd !== null) {
        try { el.setSelectionRange(selStart, selEnd); } catch (e) { /* select 等元素忽略 */ }
      }
    }
  }
  window.scrollTo(0, scrollY);
  restoreChipScroll(keepX);
  bindFileInputs();
  void hydratePhotos();
  ensureLayerHistory();
  scheduleSaveRoute();
}

let lastOverlayHTML = null;

function renderSyncLabel() {
  const pill = document.querySelector(".sync-pill");
  if (pill && pill.textContent !== state.syncLabel) pill.textContent = state.syncLabel;
}

/* ---------- 系统返回键：有全屏层时先关层，不直接退出 App ---------- */
let htHistLayer = false;
let htIgnorePop = false;

function hasBlockingLayer() {
  if (typeof view3d !== "undefined" && view3d) return true;
  if (ui.combo) return true;
  if (ui.ledger && (ui.ledger.editing || ui.ledger.issuing || ui.ledger.preview || ui.ledger.viewing || ui.ledger.receiving || ui.ledger.confirmDel)) return true;
  if (ui.issues && (ui.issues.pendingDelete || ui.issues.viewing)) return true;
  if (ui.form) return true;
  if (state.guest && state.guest.sel) return true;
  if (!state.authed && state.guest && state.guest.showGate) return true;
  return false;
}

function dismissBlockingLayer() {
  if (typeof view3d !== "undefined" && view3d) { close3D(); return true; }
  if (ui.combo) { ui.combo = null; renderOverlay(); return true; }
  if (ui.ledger && ui.ledger.preview) { ui.ledger.preview = null; renderOverlay(); return true; }
  if (ui.ledger && ui.ledger.confirmDel) { ui.ledger.confirmDel = null; renderOverlay(); return true; }
  if (ui.ledger && ui.ledger.receiving) { ui.ledger.receiving = null; renderOverlay(); return true; }
  if ((ui.ledger && ui.ledger.editing) || ui.form) {
    ui.ledger.editing = null;
    ui.ledger.issuing = null;
    ui.form = null;
    ui.combo = null;
    renderOverlay();
    return true;
  }
  if (ui.ledger && ui.ledger.issuing) {
    ui.ledger.issuing = null;
    renderOverlay();
    return true;
  }
  if (ui.ledger && ui.ledger.preview) {
    ui.ledger.preview = null;
    renderOverlay();
    return true;
  }
  if (ui.ledger && ui.ledger.viewing) {
    ui.ledger.viewing = null;
    ui.ledger.viewPhotoIndex = 0;
    renderOverlay();
    return true;
  }
  if (ui.issues && ui.issues.viewing) {
    ui.issues.viewing = null;
    ui.issues.viewPhotoIndex = 0;
    renderOverlay();
    return true;
  }
  if (ui.issues && ui.issues.pendingDelete) {
    ui.issues.pendingDelete = null;
    renderOverlay();
    return true;
  }
  if (state.guest && state.guest.sel) {
    state.guest.sel = null;
    render();
    return true;
  }
  if (!state.authed && state.guest && state.guest.showGate) {
    state.guest.showGate = false;
    ui.auth.error = "";
    render();
    return true;
  }
  return false;
}

function ensureLayerHistory() {
  if (typeof history === "undefined" || typeof window === "undefined") return;
  if (hasBlockingLayer()) {
    if (!htHistLayer) {
      try { history.pushState({ htLayer: 1 }, ""); } catch (e) { /* ignore */ }
      htHistLayer = true;
    }
  }
}

function releaseLayerHistory() {
  if (typeof history === "undefined") return;
  if (htHistLayer && !hasBlockingLayer()) {
    htHistLayer = false;
    htIgnorePop = true;
    try { history.back(); } catch (e) { /* ignore */ }
    setTimeout(function () { htIgnorePop = false; }, 100);
  }
}

/* ---------- 拍照/选图稳健性 ----------
   安卓上点开相机/相册后页面会进入后台，返回时先触发 visibilitychange/focus，文件稍后才交付。
   若此时整页或弹层被重绘，原来的 <input type=file> 被替换成新节点，change 事件落在已脱离文档的旧节点上，
   照片就“丢了”。因此：选择器打开期间暂停重绘与云端刷新；每个文件输入直接绑定 change（脱离文档也能收到）。 */
let filePickPending = 0;
let filePickDeferred = { app: false, overlay: false };
let filePickTimer = null;
function filePickActive() { return filePickPending && Date.now() - filePickPending < 90000; }
function filePickDone() {
  if (!filePickPending) return;
  filePickPending = 0;
  if (filePickTimer) { clearTimeout(filePickTimer); filePickTimer = null; }
  const d = filePickDeferred;
  filePickDeferred = { app: false, overlay: false };
  if (d.app) render();
  else if (d.overlay) renderOverlay();
}
function onFileInputChange(e) {
  const inp = e.currentTarget || e.target;
  filePickDone();
  void handleFiles(inp);
}
function onFileInputCancel() { filePickDone(); }
function bindFileInputs() {
  if (typeof document === "undefined") return;
  document.querySelectorAll('input[type="file"][data-photo]').forEach(function (inp) {
    if (inp.__htBound) return;
    inp.__htBound = true;
    inp.addEventListener("change", onFileInputChange);
    inp.addEventListener("cancel", onFileInputCancel);
  });
}

/* ---------- 刷新后回到原页面：会话内保存当前视图/打开的弹层 ---------- */
const ROUTE_KEY = "warehouse_route";
let routeReady = false;
let routeSaveTimer = null;
function routeSnapshot(withPhotos) {
  const strip = function (arr) { return (arr || []).filter(function (p) { return withPhotos || String(p).indexOf("data:") !== 0; }); };
  return {
    tab: state.tab, countView: ui.count.view, ledgerView: ui.ledger.view,
    ledgerFilter: ui.ledger.filter, ledgerLoc: ui.ledger.loc, ledgerQ: ui.ledger.q,
    viewing: ui.ledger.viewing || null, viewPhotoIndex: ui.ledger.viewPhotoIndex || 0,
    form: ui.ledger.editing && ui.form ? Object.assign({}, ui.form, { photos: strip(ui.form.photos) }) : null,
    receiving: ui.ledger.receiving || null,
    receiptForm: ui.ledger.receiving ? Object.assign({}, ui.receiptForm, { imageHits: null, imageSearching: false, photos: strip(ui.receiptForm.photos) }) : null,
    issuing: ui.ledger.issuing || null, issueForm: ui.ledger.issuing ? ui.issueForm : null,
    issues: { itemId: ui.issues.itemId, qty: ui.issues.qty, person: ui.issues.person, time: ui.issues.time, note: ui.issues.note, loc: ui.issues.loc, viewing: ui.issues.viewing || null },
  };
}
function saveRoute() {
  if (!routeReady || !state.authed || typeof sessionStorage === "undefined") return;
  try { sessionStorage.setItem(ROUTE_KEY, JSON.stringify(routeSnapshot(true))); }
  catch (e) {
    try { sessionStorage.setItem(ROUTE_KEY, JSON.stringify(routeSnapshot(false))); } catch (e2) { /* ignore */ }
  }
}
function scheduleSaveRoute() {
  if (routeSaveTimer) clearTimeout(routeSaveTimer);
  routeSaveTimer = setTimeout(saveRoute, 250);
}
function loadRoute() {
  try { return JSON.parse(sessionStorage.getItem(ROUTE_KEY) || "null"); } catch (e) { return null; }
}
function restoreRouteEarly() {
  const r = loadRoute();
  if (!r) return;
  if (["items", "issues", "count", "settings"].indexOf(r.tab) >= 0) state.tab = r.tab;
  if (r.countView) ui.count.view = r.countView === "history" ? "history" : "count";
  /* 分类/货位筛选与搜索词在首屏就恢复，不等云端同步 */
  ui.ledger.view = r.ledgerView === "empty" ? "empty" : "stock";
  if (r.ledgerFilter) ui.ledger.filter = r.ledgerFilter;
  if (r.ledgerLoc) ui.ledger.loc = r.ledgerLoc;
  if (typeof r.ledgerQ === "string") ui.ledger.q = r.ledgerQ;
}
function restoreRouteFull() {
  const r = loadRoute();
  routeReady = true;
  if (!r) return;
  const items = state.data.items;
  const has = function (id) { return !!id && items.some(function (i) { return i.id === id; }); };
  ui.ledger.view = r.ledgerView === "empty" ? "empty" : "stock";
  if (r.ledgerFilter) ui.ledger.filter = r.ledgerFilter;
  if (r.ledgerLoc) ui.ledger.loc = r.ledgerLoc;
  if (typeof r.ledgerQ === "string") ui.ledger.q = r.ledgerQ;
  if (r.issues) {
    ui.issues.itemId = has(r.issues.itemId) ? r.issues.itemId : "";
    ["qty", "person", "time", "note", "loc"].forEach(function (k) { if (r.issues[k] != null) ui.issues[k] = r.issues[k]; });
    if (has(r.issues.viewing)) ui.issues.viewing = r.issues.viewing;
  }
  if (has(r.viewing)) { ui.ledger.viewing = r.viewing; ui.ledger.viewPhotoIndex = r.viewPhotoIndex || 0; }
  if (r.form && (!r.form.id || has(r.form.id))) { ui.form = r.form; ui.ledger.editing = "open"; }
  else if (r.receiving && r.receiptForm) {
    ui.receiptForm = Object.assign({}, ui.receiptForm, r.receiptForm);
    if (ui.receiptForm.itemId && !has(ui.receiptForm.itemId)) ui.receiptForm.itemId = "";
    ui.ledger.receiving = r.receiving;
  } else if (has(r.issuing) && r.issueForm) { ui.issueForm = r.issueForm; ui.ledger.issuing = r.issuing; }
}
function clearRoute() { try { sessionStorage.removeItem(ROUTE_KEY); } catch (e) { /* ignore */ } }

function renderOverlay() {
  const root = document.getElementById("overlay");
  let html = "";
  if (ui.ledger.preview) html = lightboxHTML();
  else if (ui.ledger.editing) html = itemDialogHTML() + comboSheetHTML();
  else if (ui.ledger.confirmDel) html = itemDeleteConfirmHTML();
  else if (ui.ledger.receiving) html = receiptDialogHTML() + comboSheetHTML();
  else if (ui.ledger.issuing) html = issueDialogHTML();
  else if (ui.ledger.viewing) html = itemDetailHTML();
  else if (ui.issues && ui.issues.viewing) html = issuesItemDetailHTML();
  else if (ui.issues.pendingDelete) html = issueDeleteHTML();
  if (html === lastOverlayHTML) {
    ensureLayerHistory();
    scheduleSaveRoute();
    return;
  }
  if (filePickActive() && root.querySelector('input[type="file"][data-photo]')) {
    filePickDeferred.overlay = true;
    return;
  }
  lastOverlayHTML = html;
  root.innerHTML = html;
  bindFileInputs();
  void hydratePhotos();
  ensureLayerHistory();
  scheduleSaveRoute();
}

let toastTimer = null;
function notify(text, tone) {
  state.toast = { text: text, tone: tone || "ok" };
  renderToast();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { state.toast = null; renderToast(); }, 2400);
}

function renderToast() {
  const root = document.getElementById("toast-root");
  if (!state.toast) { root.innerHTML = ""; return; }
  root.innerHTML = '<div class="toast ' + esc(state.toast.tone) + '">' + esc(state.toast.text) + "</div>";
}

/* ---------- 同步 ---------- */

/* ---------- 云同步：差异写入（只写变动的行，不再整包上传） ---------- */

let syncTimer = null;
let shadow = null;            /* 上次同步成功时的数据快照（内存） */
let refreshing = false;
const photoUrlCache = {};     /* Storage 路径 -> 签名 URL */

function commit(next, immediate) {
  const resolved = typeof next === "function" ? next(state.data) : next;
  state.data = resolved;
  scheduleSync(!!immediate);
  render();
}

function scheduleSync(immediate) {
  if (!state.user) return;
  if (syncTimer) window.clearTimeout(syncTimer);
  if (immediate) { void syncCloud(); return; }
  syncTimer = window.setTimeout(function () { void syncCloud(); }, 1600);
}

function cloneData(d) { return JSON.parse(JSON.stringify(d)); }

function diffKeys(next, prev, keyOf) {
  const prevMap = {};
  (prev || []).forEach(function (x) { prevMap[keyOf(x)] = x; });
  const upserts = [];
  (next || []).forEach(function (x) {
    const k = keyOf(x);
    const p = prevMap[k];
    if (!p || JSON.stringify(p) !== JSON.stringify(x)) upserts.push(x);
    delete prevMap[k];
  });
  return { upserts: upserts, removes: Object.keys(prevMap) };
}

async function writeRows(table, rows) {
  if (!rows.length) return;
  /* wh_persons PK is (user_id, name) — no id column */
  const conflict = table === "wh_persons" ? "user_id,name" : "user_id,id";
  const res = await getSb().from(table).upsert(rows, { onConflict: conflict });
  if (res.error) throw res.error;
}

async function removeRows(table, ids) {
  if (!ids.length) return;
  /* wh_persons deletes by name; other tables by id */
  const col = table === "wh_persons" ? "name" : "id";
  const res = await getSb().from(table).delete().in(col, ids);
  if (res.error) throw res.error;
}

/* 照片：data URL 上传 Storage 返回路径；已是路径的原样返回 */
async function uploadPhoto(pathPrefix, dataUrl) {
  if (!dataUrl || dataUrl.indexOf("data:") !== 0) return dataUrl || "";
  let blob;
  try { blob = await (await fetch(dataUrl)).blob(); } catch (e) {
    throw new Error("照片读取失败，请重新拍照或选择文件");
  }
  const path = pathPrefix + "/" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + ".jpg";
  const res = await getSb().storage.from("item-photos").upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
  if (res.error) throw res.error;
  return path;
}

async function syncCloud() {
  const user = state.user;
  if (!user || !shadow) return;
  const d = state.data;
  const wrote = [];
  try {
    const dc = diffKeys(d.categories, shadow.categories, function (x) { return String(x.id); });
    await writeRows("wh_categories", dc.upserts.map(function (x) { return { user_id: user.id, id: String(x.id), name: x.name || "" }; }));
    await removeRows("wh_categories", dc.removes);
    if (dc.upserts.length || dc.removes.length) wrote.push("分类");

    const dl = diffKeys(d.locations, shadow.locations, function (x) { return String(x.id); });
    await writeRows("wh_locations", dl.upserts.map(function (x) { return { user_id: user.id, id: String(x.id), name: x.name || "" }; }));
    await removeRows("wh_locations", dl.removes);
    if (dl.upserts.length || dl.removes.length) wrote.push("货位");

    const dp = diffKeys(d.persons, shadow.persons, function (x) { return String(x); });
    await writeRows("wh_persons", dp.upserts.map(function (x) { return { user_id: user.id, name: String(x) }; }));
    await removeRows("wh_persons", dp.removes);
    if (dp.upserts.length || dp.removes.length) wrote.push("责任人");

    const di = diffKeys(d.items, shadow.items, function (x) { return String(x.id); });
    for (const it of di.upserts) {
      const photos = [];
      for (const p of (Array.isArray(it.photos) ? it.photos : [])) {
        photos.push(await uploadPhoto(user.id + "/" + it.id, p));
      }
      await writeRows("wh_items", [{
        user_id: user.id, id: it.id, name: it.name || "", code: it.code || "",
        category: it.category || "", type: it.type || "", location: it.location || "",
        qty: Math.max(0, Number(it.qty) || 0), unit: it.unit || "个",
        responsible: it.responsible || "", remark: it.remark || "", photos: photos,
        stocks: mergeStocks(it.stocks),
      }]);
    }
    await removeRows("wh_items", di.removes);
    if (di.upserts.length || di.removes.length) wrote.push("物料");

    const dss = diffKeys(d.issues, shadow.issues, function (x) { return String(x.id); });
    await writeRows("wh_issues", dss.upserts.map(function (x) {
      return { user_id: user.id, id: x.id, item_id: x.itemId || "", item_name: x.itemName || "",
        qty: Number(x.qty) || 0, unit: x.unit || "个", person: x.person || "", loc: x.loc || "",
        time: x.time ? new Date(x.time).toISOString() : null, note: x.note || "" };
    }));
    await removeRows("wh_issues", dss.removes);
    if (dss.upserts.length || dss.removes.length) wrote.push("领用");

    const drc = diffKeys(d.receipts || [], shadow.receipts || [], function (x) { return String(x.id); });
    const rcRows = [];
    for (const x of drc.upserts) {
      const ph = [];
      for (const p of (Array.isArray(x.photos) ? x.photos : [])) ph.push(await uploadPhoto(user.id + "/rcpt_" + x.id, p));
      x.photos = ph;
      rcRows.push(x);
    }
    await writeRows("wh_receipts", rcRows.map(function (x) {
      return { user_id: user.id, id: x.id, photos: x.photos || [], item_id: x.itemId || "", item_name: x.itemName || "",
        qty: Number(x.qty) || 0, unit: x.unit || "个", loc: x.loc || "", source: x.source || "",
        time: x.time ? new Date(x.time).toISOString() : null, note: x.note || "" };
    }));
    await removeRows("wh_receipts", drc.removes);
    if (drc.upserts.length || drc.removes.length) wrote.push("入库");

    const cur = d.currentCount ? [{ s: d.currentCount, active: true }] : [];
    const all = cur.concat(d.countSessions.map(function (s) { return { s: s, active: false }; }));
    const prevAll = [];
    if (shadow.currentCount) prevAll.push({ s: shadow.currentCount, active: true });
    shadow.countSessions.forEach(function (s) { prevAll.push({ s: s, active: false }); });
    const ds = diffKeys(all.map(function (x) { return x.s; }), prevAll.map(function (x) { return x.s; }), function (x) { return String(x.id); });
    for (const s of ds.upserts) {
      const active = all.find(function (x) { return x.s.id === s.id; }).active;
      await writeRows("wh_count_sessions", [{
        user_id: user.id, id: s.id, counter: s.counter || "", scope: s.category || "",
        start_time: s.startTime ? new Date(s.startTime).toISOString() : null,
        end_time: s.endTime ? new Date(s.endTime).toISOString() : null,
        status: active ? "active" : "finished",
      }]);
      await getSb().from("wh_count_lines").delete().eq("session_id", s.id);
      const lines = [];
      for (const li of (s.items || [])) {
        const photos = [];
        for (const p of (Array.isArray(li.photos) ? li.photos : [])) {
          photos.push(await uploadPhoto(user.id + "/count/" + s.id, p));
        }
        lines.push({ user_id: user.id,
          id: s.id + "_" + (li.itemId || Math.random().toString(36).slice(2, 8)),
          session_id: s.id, item_id: li.itemId || "", name: li.name || "", code: li.code || "",
          category: li.category || "", location: li.location || "", unit: li.unit || "个",
          book_qty: Number(li.bookQty) || 0,
          actual_qty: li.actualQty === null || li.actualQty === undefined ? null : Number(li.actualQty),
          diff: li.diff === null || li.diff === undefined ? null : Number(li.diff),
          reason: li.reason || "", counted: !!li.counted, photos: photos });
      }
      if (lines.length) {
        const res = await getSb().from("wh_count_lines").insert(lines);
        if (res.error) throw res.error;
      }
    }
    for (const sid of ds.removes) {
      await getSb().from("wh_count_lines").delete().eq("session_id", sid);
    }
    await removeRows("wh_count_sessions", ds.removes);
    if (ds.upserts.length || ds.removes.length) wrote.push("盘点");

    shadow = cloneData(d);
    state.syncLabel = wrote.length ? "已自动同步（" + wrote.join("/") + "）" : "已是最新";
  } catch (err) {
    state.syncLabel = "同步失败";
    notify("同步失败：" + friendlyCloudError(err), "bad");
  }
  renderSyncLabel();
}

/* ---------- 按表云加载 ---------- */

async function refreshFromCloud() {
  if (refreshing) return;
  refreshing = true;
  try {
    const sb = getSb();
    const res = await Promise.all([
      sb.from("wh_categories").select("id,name").order("id"),
      sb.from("wh_locations").select("id,name").order("id"),
      sb.from("wh_persons").select("name").order("name"),
      sb.from("wh_items").select("*").order("name"),
      sb.from("wh_issues").select("*").order("time", { ascending: false }),
      sb.from("wh_count_sessions").select("*").order("start_time", { ascending: false }),
      sb.from("wh_count_lines").select("*"),
    ]);
    for (const r of res) if (r.error) throw r.error;
    /* 入库记录表单独取：表缺失/异常不影响主台账加载 */
    let receiptRows = [];
    try {
      const rr = await sb.from("wh_receipts").select("*").order("time", { ascending: false });
      if (!rr.error && Array.isArray(rr.data)) receiptRows = rr.data;
    } catch (e) { /* ignore */ }

    const linesBySession = {};
    res[6].data.forEach(function (l) {
      const line = { itemId: l.item_id, name: l.name, code: l.code, category: l.category,
        location: l.location, unit: l.unit, bookQty: l.book_qty,
        actualQty: l.actual_qty === null ? null : l.actual_qty,
        reason: l.reason, counted: l.counted, diff: l.diff, photos: l.photos || [] };
      (linesBySession[l.session_id] = linesBySession[l.session_id] || []).push(line);
    });
    let currentCount = null;
    const countSessions = [];
    res[5].data.forEach(function (s) {
      const sess = { id: s.id, startTime: s.start_time, endTime: s.end_time || undefined,
        counter: s.counter, category: s.scope, currentIndex: 0, items: linesBySession[s.id] || [] };
      if (s.status === "active" && !currentCount) currentCount = sess;
      else countSessions.push(sess);
    });

    const base = defaultData();
    const d = {
      categories: res[0].data.length ? res[0].data.map(function (c) { return { id: c.id, name: c.name }; }) : base.categories,
      locations: res[1].data.length ? res[1].data.map(function (l) { return { id: l.id, name: l.name }; }) : base.locations,
      persons: res[2].data.map(function (p) { return p.name; }),
      items: res[3].data.map(function (it) {
        return { id: it.id, name: it.name, code: it.code, category: it.category, type: it.type,
          location: it.location, qty: it.qty, unit: it.unit, responsible: it.responsible,
          remark: it.remark, photos: it.photos || [], stocks: it.stocks || [], updatedAt: it.updated_at };
      }),
      issues: res[4].data.map(function (r) {
        return { id: r.id, itemId: r.item_id, itemName: r.item_name, qty: r.qty, unit: r.unit,
          person: r.person, time: r.time ? toLocalInput(new Date(r.time)) : "", note: r.note, loc: r.loc || "" };
      }),
      receipts: receiptRows.map(function (r) {
        return { id: r.id, itemId: r.item_id, itemName: r.item_name, qty: r.qty, unit: r.unit,
          loc: r.loc || "", source: r.source || "", note: r.note || "", photos: r.photos || [],
          time: r.time ? toLocalInput(new Date(r.time)) : "" };
      }),
      countSessions: countSessions,
      currentCount: currentCount,
      revision: 0, syncedRevision: 0,
    };
    state.data = d;
    shadow = cloneData(d);
    state.syncLabel = "已同步";
  } catch (err) {
    state.syncLabel = "加载失败";
    notify("云端加载失败：" + friendlyCloudError(err), "bad");
  }
  refreshing = false;
}

/* ---------- 照片：路径 -> 签名 URL 水合 ---------- */

async function hydratePhotos() {
  const imgs = Array.from(document.querySelectorAll("img[data-photo-path]"));
  if (!imgs.length) return;
  const pending = [];
  imgs.forEach(function (img) {
    const p = img.getAttribute("data-photo-path");
    if (!p || p.indexOf("data:") === 0) return;
    if (photoUrlCache[p] && img.getAttribute("src") !== photoUrlCache[p]) img.setAttribute("src", photoUrlCache[p]);
    else if (!photoUrlCache[p] && pending.indexOf(p) === -1) pending.push(p);
  });
  if (!pending.length) return;
  try {
    const res = await getSb().storage.from("item-photos").createSignedUrls(pending, 3600);
    if (res.error) return;
    (res.data || []).forEach(function (r) { if (r.signedUrl) photoUrlCache[r.path] = r.signedUrl; });
    document.querySelectorAll("img[data-photo-path]").forEach(function (img) {
      const u = photoUrlCache[img.getAttribute("data-photo-path")];
      if (u) img.setAttribute("src", u);
    });
  } catch (e) { /* ignore */ }
}

function photoImg(p, cls) {
  if (!p) return "";
  const isData = p.indexOf("data:") === 0;
  const url = isData ? p : (photoUrlCache[p] || "");
  return '<img class="' + (cls || "") + '" data-photo-path="' + esc(p) + '" src="' + esc(url) + '" alt="">';
}

function onShow() {
  if (document.visibilityState !== "visible") { saveRoute(); return; }
  if (filePickActive()) {
    /* 从相机/相册返回：先等文件交付，不刷新不重绘；若用户取消且浏览器不发 cancel，3 秒后恢复 */
    if (filePickTimer) clearTimeout(filePickTimer);
    filePickTimer = setTimeout(filePickDone, 3000);
    return;
  }
  if (!state.authed) { void guestLoad(true); return; }
  if (!state.user || !shadow) return;
  if (syncTimer) return;
  void refreshFromCloud().then(function () { render(); void hydratePhotos(); });
}

/* ---------- 页头与 Tab ---------- */

/* 全站唯一主导航：手机固定在底部，宽屏显示在页头下方（同一个 nav 元素，不重复渲染） */
const TABS = [
  ["items", "台账", "package"],
  ["issues", "领用", "truck"],
  ["count", "盘点", "clipboard"],
  ["3d", "3D", "cube"],
  ["settings", "设置", "settings"],
];

function navTabActive(key) {
  if (key === "count") return state.tab === "count" || state.tab === "history";
  return state.tab === key;
}

function headerHTML() {
  return '<header class="head">' +
    '<div class="head-inner">' +
      '<div class="brand">' +
        '<span class="brand-mark" aria-hidden="true">WH</span>' +
        '<span class="brand-text" translate="no"><b>' + esc(APP_TITLE) + "</b><i>DAY OPS</i></span>" +
      "</div>" +
      '<div class="head-side">' +
        '<span class="pill acct hide-sm" title="' + esc(state.user && state.user.email ? state.user.email : "") + '">' + esc(state.user && state.user.email ? state.user.email : "") + "</span>" +
        '<button type="button" class="ghost-btn" data-act="sync" aria-label="同步云端">' + icon("refresh") + "<span>同步</span></button>" +
        '<span class="pill sync-pill" role="status" aria-live="polite">' + esc(state.syncLabel) + "</span>" +
      "</div>" +
    "</div>" +
  "</header>" +
  '<nav class="main-nav" aria-label="主导航">' +
    TABS.map(function (t) {
      const on = navTabActive(t[0]);
      const act = t[0] === "3d" ? 'data-act="open-3d"' : 'data-act="tab" data-v="' + t[0] + '"';
      return '<button type="button" class="nav-btn' + (on ? " active" : "") + '" ' + act +
        (on ? ' aria-current="page"' : "") + ">" + icon(t[2]) + "<span>" + t[1] + "</span></button>";
    }).join("") +
  "</nav>";
}

function tabHTML() {
  if (state.tab === "items") return ledgerHTML();
  if (state.tab === "issues") return issuesHTML();
  if (state.tab === "count" || state.tab === "history") return countPageHTML();
  return settingsHTML();
}

/* 盘点页：新建/进行中盘点 与 历史报表 合并为一个页面，用分段切换 */
function countPageHTML() {
  const view = state.tab === "history" || ui.count.view === "history" ? "history" : "count";
  const seg = '<div class="seg" role="tablist" aria-label="盘点视图">' +
    '<button type="button" role="tab" class="seg-btn' + (view === "count" ? " active" : "") + '" data-act="count-view" data-v="count" aria-selected="' + (view === "count") + '">' +
      icon("clipboard") + (state.data.currentCount ? "进行中的盘点" : "开始盘点") + "</button>" +
    '<button type="button" role="tab" class="seg-btn' + (view === "history" ? " active" : "") + '" data-act="count-view" data-v="history" aria-selected="' + (view === "history") + '">' +
      icon("history") + "历史报表" + (state.data.countSessions.length ? '<span class="seg-n">' + state.data.countSessions.length + "</span>" : "") + "</button>" +
  "</div>";
  return '<div class="count-page">' + seg + (view === "history" ? historyHTML() : countHTML()) + "</div>";
}

/* ---------- 库存台账 ---------- */

function ledgerHTML() {
  const d = state.data;
  const locs = locationOptions(d);
  const locOpts =
    '<option value="all"' + (ui.ledger.loc === "all" ? " selected" : "") + ">全部货位</option>" +
    locs.map((n) => '<option value="' + esc(n) + '"' + (ui.ledger.loc === n ? " selected" : "") + ">" + esc(n) + "</option>").join("") +
    '<option value="__empty"' + (ui.ledger.loc === "__empty" ? " selected" : "") + ">未填货位</option>";
  const low = d.items.filter((i) => i.qty > 0 && i.qty <= 2).length;
  const emptyN = d.items.filter((i) => i.qty <= 0).length;
  const viewItems = d.items.filter((i) => (ui.ledger.view === "empty" ? i.qty <= 0 : i.qty > 0));
  const shelfMobile =
    '<div class="shelf-rail-mobile" data-keep-scroll="ledger-cats" role="group" aria-label="按分类查看">' +
    '<button type="button" class="shelf' + (ui.ledger.filter === "all" ? " active" : "") + '" data-act="ledger-filter" data-v="all">' +
      '<span class="shelf-top"><span class="shelf-mark" aria-hidden="true">全</span><span class="shelf-name">全部物料</span></span>' +
      '<span class="shelf-num"><b>' + viewItems.length + "</b> 项</span>" +
    "</button>" +
    d.categories.map((c) =>
      '<button type="button" class="shelf' + (ui.ledger.filter === c.id ? " active" : "") + '" data-act="ledger-filter" data-v="' + esc(c.id) + '">' +
        '<span class="shelf-top"><span class="shelf-mark" aria-hidden="true">' + esc(String(c.id).slice(0, 1)) + '</span><span class="shelf-name">' + esc(c.name) + "</span></span>" +
        '<span class="shelf-num"><b>' + viewItems.filter((i) => i.category === c.id).length + "</b></span>" +
      "</button>",
    ).join("") +
    "</div>";
  const railCats =
    '<button type="button" class="rail-item' + (ui.ledger.filter === "all" ? " active" : "") + '" data-act="ledger-filter" data-v="all">' +
      "<span>全部物料</span><span class=\"rail-count\">" + viewItems.length + "</span></button>" +
    d.categories.map((c) =>
      '<button type="button" class="rail-item' + (ui.ledger.filter === c.id ? " active" : "") + '" data-act="ledger-filter" data-v="' + esc(c.id) + '">' +
        "<span>" + esc(c.name) + '</span><span class="rail-count">' + viewItems.filter((i) => i.category === c.id).length + "</span></button>",
    ).join("");
  const railLocs =
    '<button type="button" class="rail-item' + (ui.ledger.loc === "all" ? " active" : "") + '" data-act="ledger-loc" data-v="all">' +
      "<span>全部货位</span></button>" +
    locs.map((n) =>
      '<button type="button" class="rail-item' + (ui.ledger.loc === n ? " active" : "") + '" data-act="ledger-loc" data-v="' + esc(n) + '">' +
        "<span>" + esc(n) + "</span></button>",
    ).join("") +
    '<button type="button" class="rail-item' + (ui.ledger.loc === "__empty" ? " active" : "") + '" data-act="ledger-loc" data-v="__empty">' +
      "<span>未填货位</span></button>";
  const inStock = d.items.length - emptyN;
  const isEmptyView = ui.ledger.view === "empty";
  const metrics =
    '<div class="metric-strip" role="group" aria-label="库存概览">' +
      '<button type="button" class="metric' + (!isEmptyView ? " on" : "") + '" data-act="ledger-view" data-v="stock"><span class="metric-label">在库物料</span><span class="metric-val">' + inStock + "</span></button>" +
      '<div class="metric warn"><span class="metric-label">低库存</span><span class="metric-val">' + low + "</span></div>" +
      '<button type="button" class="metric bad' + (isEmptyView ? " on" : "") + '" data-act="ledger-view" data-v="empty"><span class="metric-label">已领完 ›</span><span class="metric-val">' + emptyN + "</span></button>" +
    "</div>";
  return '<section class="dayops">' +
    metrics +
    '<div class="ledger-layout">' +
      '<aside class="ledger-rail" aria-label="筛选导航">' +
        '<div class="rail-card"><p class="rail-title">分类</p><div class="rail-nav">' + railCats + "</div></div>" +
        '<div class="rail-card"><p class="rail-title">货位</p><div class="rail-nav">' + railLocs + "</div></div>" +
        '<div class="rail-card"><p class="rail-title">汇总</p><div class="rail-mini">' +
          '<div class="rail-mini-row"><span>在库</span><b>' + inStock + "</b></div>" +
          '<div class="rail-mini-row"><span>低库存</span><b>' + low + "</b></div>" +
          '<div class="rail-mini-row"><span>已领完</span><b>' + emptyN + "</b></div>" +
          '<div class="rail-mini-row"><span>本月领用</span><b>' + monthIssues(d).length + "</b></div>" +
        "</div></div>" +
      "</aside>" +
      '<div class="ledger-main">' +
        shelfMobile +
        '<div class="search-sticky">' +
          '<div class="row toolbar">' +
            '<input class="input grow" data-bind="ledger.q" value="' + esc(ui.ledger.q) + '" placeholder="搜索名称、编号、货位、责任人" aria-label="搜索存货" inputmode="search">' +
            '<select class="input sel" data-bind="ledger.loc" aria-label="按货位筛选">' + locOpts + "</select>" +
            '<button type="button" class="btn btn-ink tb-export" data-act="export-inventory" aria-label="导出台账">' + icon("download") + '<span class="hide-xs">导出</span></button>' +
            '<button type="button" class="btn btn-in" data-act="receipt-open">' + icon("inbox") + "入库</button>" +
            '<button type="button" class="btn btn-primary" data-act="item-new">' + icon("plus") + "新增</button>" +
          "</div>" +
        "</div>" +
        '<div id="ledger-body">' + ledgerBodyHTML() + "</div>" +
      "</div>" +
    "</div>" +
  "</section>";
}

/* 台账筛选模型与列表：检索/货位变更时只更新这一块，输入框不重建（保住焦点与软键盘） */
function ledgerModel() {
  const d = state.data;
  const q = ui.ledger.q.trim().toLowerCase();
  const emptyView = ui.ledger.view === "empty";
  const matched = d.items.filter((item) => {
    if (ui.ledger.filter !== "all" && item.category !== ui.ledger.filter) return false;
    if (ui.ledger.loc === "__empty" && itemStocks(item).some((s) => s.loc)) return false;
    if (ui.ledger.loc !== "all" && ui.ledger.loc !== "__empty" && !itemInLoc(item, ui.ledger.loc)) return false;
    const blob = (item.name + " " + item.code + " " + item.responsible).toLowerCase();
    return !q || blob.includes(q) || locQueryMatches(item, q);
  });
  /* 已领完（数量≤0）默认不进主列表，统一归到「已领完」分区；数据不删 */
  const shown = matched.filter((item) => (emptyView ? item.qty <= 0 : item.qty > 0));
  const hiddenEmpty = emptyView ? 0 : matched.filter((item) => item.qty <= 0).length;
  const groups =
    ui.ledger.filter === "all"
      ? d.categories
          .map((c) => ({ cat: c, items: shown.filter((i) => i.category === c.id) }))
          .filter((g) => g.items.length)
      : [{ cat: d.categories.find((c) => c.id === ui.ledger.filter) ?? { id: ui.ledger.filter, name: ui.ledger.filter }, items: shown }];
  return { d, shown, groups, hiddenEmpty, emptyView };
}

function ledgerBodyHTML() {
  const { shown, hiddenEmpty, emptyView } = ledgerModel();
  const head = emptyView
    ? '<div class="empty-banner"><span>' + icon("inbox") + "<span><b>已领完 " + shown.length + " 件</b>　记录都保留，来货点「入库」即回到在库列表</span></span>" +
      '<button type="button" class="btn btn-sm" data-act="ledger-view" data-v="stock">返回在库</button></div>'
    : "";
  const fold = !emptyView && hiddenEmpty > 0
    ? '<button type="button" class="empty-fold" data-act="ledger-view" data-v="empty">' + icon("inbox") +
      "<span>已领完 <b>" + hiddenEmpty + "</b> 件（已收起）</span><span class=\"fold-go\">查看 ›</span></button>"
    : "";
  if (shown.length === 0) {
    return head + (emptyView
      ? '<div class="empty">' + icon("inbox", "ic-lg") + "<span>没有已领完的物料。</span></div>"
      : '<div class="empty">' + icon("package", "ic-lg") + "<span>当前筛选没有在库物料。换个分类或货位，或点新增录入。</span>" +
        '<button type="button" class="btn btn-primary" data-act="item-new">' + icon("plus") + "新增物料</button></div>") + fold;
  }
  const rows = shown.slice().sort((a, b) => a.name.localeCompare(b.name)).map(itemRowHTML).join("");
  return head + '<div class="ledger-table-wrap">' +
    '<table class="ledger-table">' +
      "<thead><tr>" +
        '<th class="col-photo" scope="col">照片</th>' +
        '<th class="col-name" scope="col">名称 / 编码</th>' +
        '<th class="col-loc" scope="col">货位</th>' +
        '<th class="col-qty" scope="col">数量</th>' +
        '<th class="col-status" scope="col">状态</th>' +
      "</tr></thead>" +
      "<tbody>" + rows + "</tbody>" +
    "</table></div>" + fold;
}

function applyLedgerFilter() {
  const box = document.getElementById("ledger-body");
  if (box) box.innerHTML = ledgerBodyHTML();
}

function stat(label, value) {
  return '<div class="stat"><dt>' + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>";
}

function itemCard(item) {
  return itemRowHTML(item);
}

function itemRowHTML(item) {
  const d = state.data;
  const catName = (d.categories.find((c) => c.id === item.category) || {}).name || item.category || "";
  const thumb = item.photos[0]
    ? (String(item.photos[0]).indexOf("data:") === 0
        ? '<img class="thumb" src="' + esc(item.photos[0]) + '" alt="">'
        : '<img class="thumb" data-photo-path="' + esc(item.photos[0]) + '" src="' + esc(photoUrlCache[item.photos[0]] || "") + '" alt="">')
    : '<div class="thumb-none">' + icon("package", "ic-lg") + "</div>";
  const stockCls = item.qty <= 0 ? "stock-bad" : (item.qty <= 2 ? "stock-warn" : "stock-ok");
  const status = item.qty <= 0
    ? '<span class="status-pill status-bad">已领完</span>'
    : (item.qty <= 2 ? '<span class="status-pill status-warn">低库存</span>' : '<span class="status-pill status-ok">正常</span>');
  const locText = stocksText(item) || canonLocText(item.location || "") || "未填货位";
  const metaLine = esc(locText) + (catName ? " · " + esc(catName) : "");
  /* 卡片只保留紧凑信息，整行点开详情；已领完的给一个「入库」快捷键 */
  const quick = item.qty <= 0
    ? '<button type="button" class="btn btn-sm btn-primary row-quick" data-act="item-receive" data-id="' + esc(item.id) + '">' + icon("inbox") + "入库</button>"
    : "";
  return '<tr class="item-row ' + stockCls + '" data-act="item-view" data-id="' + esc(item.id) + '" tabindex="0" aria-label="查看 ' + esc(item.name) + ' 详情">' +
    '<td class="td-photo">' + thumb + "</td>" +
    '<td class="td-name">' +
      '<p class="item-name">' + esc(item.name) + "</p>" +
      (item.code ? '<p class="item-code">' + esc(item.code) + "</p>" : "") +
      '<p class="item-meta-line">' + metaLine + "</p>" +
    "</td>" +
    '<td class="td-loc">' + esc(locText) + "</td>" +
    '<td class="td-qty">' + (quick ||
      '<div class="item-qty' + (item.qty <= 2 ? " warn" : "") + '"><b>' + esc(item.qty) + '</b><span class="unit">' + esc(unitOf(item.unit)) + "</span></div>") + "</td>" +
    '<td class="td-status">' + status + "</td>" +
  "</tr>";
}


/* ---------- 按图搜货：平均哈希 aHash（浏览器端，无外部 API） ---------- */
const photoHashCache = {}; /* photo path/dataURL -> 64-bit aHash string */

function aHashFromImageData(imgData) {
  const data = imgData.data;
  const n = imgData.width * imgData.height;
  const grays = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const g = data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114;
    grays[i] = g;
    sum += g;
  }
  const avg = sum / n;
  let bits = "";
  for (let i = 0; i < n; i++) bits += grays[i] >= avg ? "1" : "0";
  return bits;
}

function hammingDistance(a, b) {
  if (!a || !b) return 64;
  const len = Math.max(a.length, b.length);
  let d = 0;
  for (let i = 0; i < len; i++) {
    if ((a[i] || "0") !== (b[i] || "0")) d++;
  }
  return d;
}

async function loadImageForHash(src) {
  return new Promise(function (resolve, reject) {
    if (!src) return reject(new Error("empty"));
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error("img")); };
    img.src = src;
  });
}

async function computeAHash(src) {
  if (!src) return "";
  if (photoHashCache[src]) return photoHashCache[src];
  const img = await loadImageForHash(src);
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 8;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(img, 0, 0, 8, 8);
  const hash = aHashFromImageData(ctx.getImageData(0, 0, 8, 8));
  photoHashCache[src] = hash;
  return hash;
}

async function resolvePhotoSrc(path) {
  if (!path) return "";
  if (String(path).indexOf("data:") === 0) return path;
  if (photoUrlCache[path]) return photoUrlCache[path];
  try {
    const res = await getSb().storage.from("item-photos").createSignedUrls([path], 3600);
    if (res.error) return "";
    const row = (res.data || [])[0];
    if (row && row.signedUrl) {
      photoUrlCache[path] = row.signedUrl;
      return row.signedUrl;
    }
  } catch (e) { /* ignore */ }
  return "";
}

/** 用查询图 dataURL 对所有带照片的物料做 aHash 比对，返回按相似度排序的 {item, dist, score} */
async function searchItemsByImage(queryDataUrl, limit) {
  const qHash = await computeAHash(queryDataUrl);
  const items = (state.data && state.data.items) || [];
  const scored = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const photos = Array.isArray(it.photos) ? it.photos : [];
    if (!photos.length) continue;
    let best = 64;
    for (let p = 0; p < photos.length; p++) {
      try {
        const src = await resolvePhotoSrc(photos[p]);
        if (!src) continue;
        const h = await computeAHash(src);
        const d = hammingDistance(qHash, h);
        if (d < best) best = d;
      } catch (e) { /* skip broken photo */ }
    }
    if (best < 64) {
      scored.push({ item: it, dist: best, score: Math.max(0, Math.round((1 - best / 64) * 100)) });
    }
  }
  scored.sort(function (a, b) { return a.dist - b.dist || a.item.name.localeCompare(b.item.name, "zh"); });
  return scored.slice(0, limit || 20);
}

/* ---------- 通用货物选择器（领用 / 入库共用）：先搜后出结果，点结果直接选中 ---------- */
function pickerState(ns) { return ns === "receiptForm" ? ui.receiptForm : ui.issues; }

function pickerFilteredItems(ns) {
  const st = pickerState(ns);
  const d = state.data;
  const hits = st.imageHits;
  if (hits && hits.length) return hits.map(function (h) { return h.item; });
  const q = (st.itemQuery || "").trim().toLowerCase();
  if (!q) return [];
  return d.items.filter(function (item) {
    const blob = (item.name + " " + item.code + " " + (item.responsible || "")).toLowerCase();
    return blob.includes(q) || locQueryMatches(item, q);
  });
}
function issuesFilteredItems() { return pickerFilteredItems("issues"); }

function pickerThumbHTML(item, cls) {
  const p = item.photos && item.photos[0];
  if (!p) return '<div class="' + cls + ' issues-goods-thumb-empty">' + icon("package") + "</div>";
  const isData = String(p).indexOf("data:") === 0;
  return '<img class="' + cls + '" data-photo-path="' + esc(isData ? "" : p) + '" src="' + esc(isData ? p : (photoUrlCache[p] || "")) + '" alt="">';
}

function pickerListHTML(ns) {
  const st = pickerState(ns);
  const hits = st.imageHits;
  const q = (st.itemQuery || "").trim();
  if (st.imageSearching) return '<p class="muted small issues-goods-hint">正在按图比对库存照片…</p>';
  if (!q && !hits) return "";
  const goods = pickerFilteredItems(ns);
  const notFound = ns === "receiptForm"
    ? '<button type="button" class="btn btn-block picker-new" data-act="receipt-new-item">' + icon("plus") + "找不到？新增物料</button>"
    : "";
  if (!goods.length) {
    return '<p class="muted small issues-goods-hint">' +
      (hits ? "没有找到相似货物，可换一张图或改用文字搜索" : "没有匹配「" + esc(q) + "」的货物") + "</p>" + notFound;
  }
  const mode = hits ? "按图相似" : "搜索结果";
  return '<p class="muted small issues-goods-hint">' + mode + " · " + goods.length + " 件（点一下即选中）</p>" +
    '<div class="issues-goods-list">' + goods.slice(0, 40).map(function (item) {
      const hit = hits && hits.find(function (h) { return h.item.id === item.id; });
      const sim = hit ? '<span class="issues-sim">' + hit.score + "%</span>" : "";
      return '<button type="button" class="issues-goods-item" data-act="pick-item" data-ns="' + ns + '" data-id="' + esc(item.id) + '">' +
        pickerThumbHTML(item, "issues-goods-thumb") +
        '<span class="issues-goods-meta">' +
          "<b>" + esc(item.name) + "</b>" +
          '<span class="muted small">' + esc(item.code || "无编号") + " · 余 " + esc(item.qty) + esc(unitOf(item.unit)) +
          (stocksText(item) || item.location ? " · " + esc(stocksText(item) || item.location) : "") + "</span>" +
        "</span>" + sim +
      "</button>";
    }).join("") + "</div>" + notFound;
}
function issuesGoodsListHTML() { return pickerListHTML("issues"); }

function pickerHTML(ns, label) {
  const st = pickerState(ns);
  const sel = st.itemId ? state.data.items.find(function (i) { return i.id === st.itemId; }) : null;
  const kind = ns === "receiptForm" ? "receipt-search" : "issue-search";
  if (sel) {
    return '<div class="field picker-field"><span class="issues-lbl">' + esc(label) + "</span>" +
      '<div class="picked-chip" data-picked="' + esc(sel.id) + '">' +
        pickerThumbHTML(sel, "picked-thumb") +
        '<span class="picked-meta"><b>' + esc(sel.name) + "</b><i>" + esc(stocksText(sel) || sel.location || "未填货位") +
          " · 现有 " + esc(sel.qty) + esc(unitOf(sel.unit)) + "</i></span>" +
        (ns === "issues" ? '<button type="button" class="picked-btn" data-act="issues-view-item" data-id="' + esc(sel.id) + '">详情</button>' : "") +
        (st.fixed ? "" : '<button type="button" class="picked-btn picked-x" data-act="pick-clear" data-ns="' + ns + '" aria-label="更换货物">更换</button>') +
      "</div></div>";
  }
  return '<div class="field picker-field"><span class="issues-lbl">' + esc(label) + "</span>" +
    '<div class="ctl issues-search-row">' +
      '<input class="input grow" data-bind="' + ns + '.itemQuery" value="' + esc(st.itemQuery || "") + '" placeholder="输入名称、编号、货位搜索" aria-label="搜索货物" inputmode="search" autocomplete="off">' +
      '<label class="issues-photo-btn" title="拍照搜货">' + icon("camera") + "<span>拍照</span>" +
        '<input type="file" accept="image/*" capture="environment" data-photo="' + kind + '"></label>' +
      '<label class="issues-photo-btn" title="选图搜货">' + icon("plus") + "<span>选图</span>" +
        '<input type="file" accept="image/*" data-photo="' + kind + '"></label>' +
    "</div>" +
    (st.imageHits ? '<button type="button" class="btn-link issues-clear-img" data-act="pick-clear-image" data-ns="' + ns + '">清除按图结果</button>' : "") +
    '<div id="' + (ns === "receiptForm" ? "receipt" : "issues") + '-goods-list" class="issues-goods-wrap">' + pickerListHTML(ns) + "</div>" +
  "</div>";
}

function applyPickerFilter(ns) {
  const st = pickerState(ns);
  if (st.imageHits && (st.itemQuery || "").trim()) st.imageHits = null;
  const box = document.getElementById((ns === "receiptForm" ? "receipt" : "issues") + "-goods-list");
  if (!box) return;
  /* 内容不变不重写：输入框失焦触发的 change 若重建结果按钮，会吞掉手指正在点的那一下 */
  const html = pickerListHTML(ns);
  if (box.__whHTML === html) return;
  box.__whHTML = html;
  box.innerHTML = html;
  void hydratePhotos();
}

/* 图优先的大图区（台账详情与领用详情共用） */
function photoSrcAttrs(p) {
  const isData = typeof p === "string" && p.indexOf("data:") === 0;
  return 'data-photo-path="' + esc(isData ? "" : p) + '" src="' + esc(isData ? p : (photoUrlCache[p] || "")) + '"';
}

function itemHeroHTML(item, index, actPrefix) {
  const photos = Array.isArray(item.photos) ? item.photos : [];
  const n = photos.length;
  const idx = Math.min(Math.max(0, index || 0), Math.max(0, n - 1));
  if (!n) {
    return '<div class="item-detail-hero item-detail-hero-empty">' + icon("package", "ic-lg") + "<span>暂无照片</span></div>";
  }
  return '<div class="item-detail-hero" data-swipe="' + actPrefix + '">' +
    '<button type="button" class="hero-img-btn" data-act="' + actPrefix + '-zoom" aria-label="全屏查看">' +
      '<img class="item-detail-hero-img" ' + photoSrcAttrs(photos[idx]) + ' alt="' + esc(item.name) + '"></button>' +
    (n > 1
      ? '<button type="button" class="hero-arrow hero-prev" data-act="' + actPrefix + '-prev" aria-label="上一张">‹</button>' +
        '<button type="button" class="hero-arrow hero-next" data-act="' + actPrefix + '-next" aria-label="下一张">›</button>'
      : "") +
    '<span class="hero-count">' + (idx + 1) + "/" + n + "</span>" +
  "</div>" +
  (n > 1
    ? '<div class="item-detail-thumbs" role="tablist" aria-label="照片缩略图">' + photos.map(function (ph, i) {
        return '<button type="button" class="item-detail-thumb' + (i === idx ? " on" : "") + '" data-act="' + actPrefix + '-photo" data-i="' + i + '" aria-label="第 ' + (i + 1) + ' 张"' + (i === idx ? ' aria-current="true"' : "") + ">" +
          "<img " + photoSrcAttrs(ph) + ' alt=""></button>';
      }).join("") + "</div>"
    : "");
}

function issuesItemDetailHTML() {
  const item = state.data.items.find(function (i) { return i.id === ui.issues.viewing; });
  if (!item) return "";
  const hero = itemHeroHTML(item, ui.issues.viewPhotoIndex, "issues-view");
  const cat = categoryName(item.category);
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal modal-item-detail" data-no-act>' +
      '<div class="modal-head modal-head-sticky">' +
        '<button type="button" class="btn" data-act="modal-close">关闭</button>' +
        "<h2>" + esc(item.name) + "</h2>" +
        '<button type="button" class="btn btn-primary" data-act="issues-pick-item" data-id="' + esc(item.id) + '">选用</button>' +
      "</div>" +
      hero +
      '<div class="item-detail-body">' +
        '<dl class="item-detail-dl">' +
          "<div><dt>编号</dt><dd>" + esc(item.code || "—") + "</dd></div>" +
          "<div><dt>分类</dt><dd>" + esc(cat || "—") + "</dd></div>" +
          "<div><dt>库存</dt><dd>" + esc(item.qty) + esc(unitOf(item.unit)) + "</dd></div>" +
          "<div><dt>货位</dt><dd>" + esc(stocksText(item) || item.location || "—") + "</dd></div>" +
          "<div><dt>责任人</dt><dd>" + esc(item.responsible || "—") + "</dd></div>" +
          (item.remark ? "<div><dt>备注</dt><dd>" + esc(item.remark) + "</dd></div>" : "") +
        "</dl>" +
        '<button type="button" class="btn btn-primary btn-block" data-act="issues-pick-item" data-id="' + esc(item.id) + '">选用此货并继续领用</button>' +
      "</div>" +
    "</div>" +
  "</div>";
}

/* ---------- 领用记录 ---------- */

function issuesHTML() {
  const d = state.data;
  const personOpts = d.persons.map((p) => '<option value="' + esc(p) + '"></option>').join("");
  const list = d.issues.map((issue) =>
    '<article class="card issue-row">' +
      '<div class="issue-main">' +
        '<p class="strong">' + esc(issue.itemName) + "</p>" +
        '<p class="muted small">' + esc(issue.person) + " · " + fmtDate(issue.time) + (issue.loc ? " · " + esc(issue.loc) + " 出库" : "") + "</p>" +
        (issue.note ? '<p class="small">' + esc(issue.note) + "</p>" : "") +
      "</div>" +
      '<div class="issue-side">' +
        '<span class="issue-qty">-' + esc(issue.qty) + "<i>" + esc(unitOf(issue.unit)) + "</i></span>" +
        '<button type="button" class="btn-link-danger" data-act="issue-del-open" data-id="' + esc(issue.id) + '">删除</button>' +
      "</div>" +
    "</article>",
  ).join("");
  const sel = d.items.find((i) => i.id === ui.issues.itemId) || null;
  return '<section class="stack">' +
    '<div class="card">' +
      '<h2 class="card-title">登记领用</h2>' +
      '<p class="muted small">记录谁领走了多少，库存会同步扣减。</p>' +
      '<div class="issues-form">' +
      pickerHTML("issues", "领用货物") +
      (sel && itemStocks(sel).filter((x) => x.loc || Number(x.qty) > 0).length > 1
        ? '<label class="field">从哪个货位出<div class="ctl"><select class="input" data-bind="issues.loc">' +
          '<option value="">自动分配（按货位顺序扣）</option>' +
          itemStocks(sel).filter((x) => x.loc || Number(x.qty) > 0).map((s) =>
            '<option value="' + esc(s.loc) + '"' + (ui.issues.loc === s.loc ? " selected" : "") + ">" +
            esc(s.loc || "未填货位") + "（余 " + (Number(s.qty) || 0) + "）</option>").join("") +
        "</select></div></label>"
        : "") +
      '<div class="issues-grid">' +
        '<label class="field issues-f-qty"><span class="issues-lbl">数量' + (sel ? "（" + esc(unitOf(sel.unit)) + "）" : "") + '</span><div class="ctl">' +
          '<input type="number" min="0" inputmode="numeric" class="input" data-bind="issues.qty" value="' + esc(ui.issues.qty) + '"></div></label>' +
        '<label class="field issues-f-person"><span class="issues-lbl">领取人</span><div class="ctl">' +
          '<input class="input" list="issue-persons" data-bind="issues.person" value="' + esc(ui.issues.person) + '" placeholder="姓名" autocomplete="off">' +
          '<datalist id="issue-persons">' + personOpts + "</datalist></div></label>" +
        '<label class="field issues-f-time"><span class="issues-lbl">领取日期</span><div class="ctl">' +
          '<input type="date" class="input" data-bind="issues.time" value="' + esc(dateValue(ui.issues.time)) + '"></div></label>' +
      "</div>" +
      '<label class="field">用途 / 备注<div class="ctl"><input class="input" data-bind="issues.note" value="' + esc(ui.issues.note) + '" placeholder="例如：技术部检修用"></div></label>' +
      "</div>" +
      '<button type="button" class="btn btn-primary btn-block issues-submit" data-act="issues-submit">保存领用并扣减数量</button>' +
    "</div>" +
    '<div class="row between section-head">' +
      '<h2 class="card-title">最近领用</h2>' +
      '<button type="button" class="btn-link" data-act="export-issues">' + icon("download") + "导出</button>" +
    "</div>" +
    (d.issues.length === 0 ? '<p class="empty">' + icon("truck", "ic-lg") + "<span>还没有领用记录。</span></p>" : "") +
    '<div class="stack">' + list + "</div>" +
    ((d.receipts || []).length
      ? '<div class="row between section-head"><h2 class="card-title">最近入库</h2></div>' +
        '<div class="stack">' + d.receipts.slice(0, 20).map((r) =>
          '<article class="card issue-row receipt-row">' +
            '<div class="issue-main">' +
              '<p class="strong">' + esc(r.itemName) + "</p>" +
              '<p class="muted small">' + esc(r.source || "入库") + " · " + fmtDate(r.time) + (r.loc ? " · 入 " + esc(r.loc) : "") + "</p>" +
              (r.note ? '<p class="small">' + esc(r.note) + "</p>" : "") +
            "</div>" +
            '<div class="issue-side"><span class="issue-qty receipt-qty">+' + esc(r.qty) + "<i>" + esc(unitOf(r.unit)) + "</i></span></div>" +
          "</article>").join("") + "</div>"
      : "") +
  "</section>";
}

function applyIssuesFilter() { applyPickerFilter("issues"); }

function issuesSubmit() {
  const d = state.data;
  const sel = d.items.find((i) => i.id === ui.issues.itemId) || null;
  const n = Number(ui.issues.qty);
  const error = issueError(sel, n, ui.issues.person, ui.issues.loc || "");
  if (error || !sel) {
    notify(error || "请选择货物", "bad");
    return;
  }
  commit((prev) =>
    withIssue(prev, sel, {
      qty: n,
      person: ui.issues.person,
      time: dateToISO(ui.issues.time),
      note: ui.issues.note,
      loc: ui.issues.loc || "",
    }),
    true,
  );
  ui.issues.note = "";
  notify("已记录 " + sel.name + " 领用 " + n + unitOf(sel.unit));
}

/* ---------- 盲盘 ---------- */

function countHTML() {
  const d = state.data;
  const session = d.currentCount;
  if (!session) {
    const scoped = scopedItems(d);
    const scopeChips = [["all", "全库"], ["cat", "按分类"], ["loc", "按货位"]].map((s) =>
      '<button type="button" class="chip' + (ui.count.scopeKind === s[0] ? " active" : "") + '" data-act="count-scope" data-v="' + s[0] + '">' + s[1] + "</button>",
    ).join("");
    const locs = locationOptions(d);
    const catSel = d.categories.map((c) =>
      '<option value="' + esc(c.id) + '"' + (ui.count.scopeValue === c.id || (!ui.count.scopeValue && c.id === (d.categories[0] ? d.categories[0].id : "")) ? " selected" : "") + ">" + esc(c.name) + "</option>",
    ).join("");
    const locSel = '<option value="">未填货位</option>' + locs.map((n) =>
      '<option value="' + esc(n) + '"' + (ui.count.scopeValue === n ? " selected" : "") + ">" + esc(n) + "</option>",
    ).join("");
    const month = monthIssues(d);
    return '<div class="stack">' +
      '<section class="card">' +
        '<h2 class="card-title">新建盲盘</h2>' +
        '<p class="muted small">账面数量会藏起来，按货架实物填写。先选范围，再填盘点人。</p>' +
        '<div class="chips" style="margin-top:12px">' + scopeChips + "</div>" +
        '<div class="row">' +
          (ui.count.scopeKind === "cat" ? '<div class="grow"><label class="field" style="margin-top:0">分类<div class="ctl"><select class="input" data-bind="count.scopeValue" aria-label="盘点分类">' + catSel + "</select></div></label></div>" : "") +
          (ui.count.scopeKind === "loc" ? '<div class="grow"><label class="field" style="margin-top:0">货位<div class="ctl"><select class="input" data-bind="count.scopeValue" aria-label="盘点货位">' + locSel + "</select></div></label></div>" : "") +
          '<div class="grow"><label class="field" style="margin-top:0">盘点人<div class="ctl">' +
            '<input class="input" list="count-persons" data-bind="count.counter" value="' + esc(ui.count.counter) + '" placeholder="这次谁在盘">' +
            '<datalist id="count-persons">' + d.persons.map((p) => '<option value="' + esc(p) + '"></option>').join("") + "</datalist></div></label></div>" +
        "</div>" +
        '<button type="button" class="btn btn-primary btn-block" style="margin-top:16px" data-act="count-start">开始盲盘 · ' + scoped.length + " 项</button>" +
      "</section>" +
      (month.length > 0
        ? '<section class="card"><h2 class="card-title">本月已领走</h2>' +
          '<p class="muted small">盘点对不上时，先对照这些领用，再判断是不是丢失。</p>' +
          '<ul class="stack" style="margin-top:10px;list-style:none">' +
          month.slice(0, 8).map((issue) =>
            '<li class="row between small" style="border-bottom:1px solid var(--line);padding-bottom:8px"><span>' +
            esc(issue.itemName) + '<span class="muted"> · ' + esc(issue.person) + "</span></span>" +
            '<span style="color:var(--danger)">-' + esc(issue.qty) + esc(unitOf(issue.unit)) + "</span></li>",
          ).join("") + "</ul></section>"
        : "") +
    "</div>";
  }
  const idx = session.currentIndex ?? 0;
  const line = session.items[idx];
  if (!line) return "";
  const cardKey = idx + ":" + line.itemId;
  if (ui.count.cardFor !== cardKey) {
    ui.count.card = {
      actual: line.actualQty === null ? "" : String(line.actualQty),
      reason: line.reason,
    };
    ui.count.cardFor = cardKey;
  }
  const done = session.items.filter((i) => i.counted).length;
  const pct = session.items.length ? Math.round((done / session.items.length) * 100) : 0;
  const upcoming = session.items[idx + 1];
  const picked = monthIssues(d).filter((issue) => issue.itemId === line.itemId);
  const pickedQty = picked.reduce((sum, issue) => sum + issue.qty, 0);
  const pickedBox = picked.length === 0
    ? '<p class="muted small">还没有领用记录。若实物少了，原因里可以选「未登记领用」。</p>'
    : '<ul class="picked-list">' +
      picked.slice(0, 4).map((issue) =>
        "<li>" + fmtDate(issue.time) + " " + esc(issue.person) + " 领走 " + esc(issue.qty) + esc(unitOf(issue.unit)) +
        (issue.note ? " · " + esc(issue.note) : "") + "</li>",
      ).join("") +
      '<li class="muted">合计 ' + pickedQty + esc(unitOf(line.unit)) + "，账面数字仍然不显示。</li></ul>";
  const photos = line.photos.map((src, i) =>
    '<div class="pcell"><img data-photo-path="' + esc(src) + '" src="' + esc(photoUrlCache[src] || "") + '" alt=""><button type="button" class="pdel" data-act="count-photo-remove" data-i="' + i + '" aria-label="删除照片">×</button></div>',
  ).join("");
  const reasonChips = REASONS.map((text) =>
    '<button type="button" class="reason-btn' + (ui.count.card.reason === text ? " active" : "") + '" data-act="count-reason" data-v="' + esc(text) + '">' + esc(text) + "</button>",
  ).join("");
  const isLast = idx >= session.items.length - 1;
  return '<section class="card count-card">' +
    '<div class="count-progress"><span class="muted small">已盘 <b class="tnum">' + done + "</b> / " + session.items.length +
      (line.counted ? " · 这项已记过" : "") + '</span><button type="button" class="btn-link-danger" data-act="count-abort">放弃本次</button></div>' +
    '<div class="progress"><i style="width:' + pct + '%"></i></div>' +
    '<div class="count-place"><span class="loc-chip">' + icon("mappin") + esc(line.location || "未填货位") + "</span>" +
      '<span class="cat-label">' + esc(catName(d, line.category)) + "</span></div>" +
    '<h2 class="count-name">' + esc(line.name) + "</h2>" +
    '<p class="muted small">' + (line.code ? "编号 " + esc(line.code) : "未填编号") + "</p>" +
    '<p class="hint-gain">' + icon("clipboard") + "<span>盲盘中：账面数量已隐藏，请按货架实物填写。</span></p>" +
    '<div class="picked-box"><p class="strong small">本月这项被领走</p>' + pickedBox + "</div>" +
    '<label class="field">实盘数量（' + esc(unitOf(line.unit)) + '）<div class="ctl">' +
      '<input type="number" inputmode="decimal" min="0" class="bigqty" data-bind="count.card.actual" value="' + esc(ui.count.card.actual) + '"></div></label>' +
    '<div class="field">差异原因<div class="ctl"><div class="chips" style="margin-bottom:8px">' + reasonChips + "</div>" +
      '<input class="input" data-bind="count.card.reason" value="' + esc(ui.count.card.reason) + '" placeholder="也可以自己写"></div></div>' +
    '<div class="field">现场照片<div class="ctl photos">' + photos +
      '<div class="photo-add">' +
        '<label class="padd padd-cam" title="拍照">' +
          '<span class="padd-ico">' + icon("camera", "ic-lg") + '</span><span class="padd-txt">拍照</span>' +
          '<input type="file" accept="image/*" capture="environment" data-photo="count">' +
        '</label>' +
        '<label class="padd padd-file" title="选图">' +
          '<span class="padd-ico">＋</span><span class="padd-txt">选图</span>' +
          '<input type="file" accept="image/*" multiple data-photo="count">' +
        '</label>' +
      '</div></div></div>' +
    (upcoming ? '<p class="muted small">下一项：' + esc(upcoming.location || "未填货位") + " · " + esc(upcoming.name) + "</p>" : "") +
    '<div class="grid2">' +
      '<button type="button" class="btn" data-act="count-prev">上一个</button>' +
      '<button type="button" class="btn" data-act="count-skip">稍后盘</button>' +
      '<button type="button" class="btn btn-primary span2" data-act="count-next">' + (isLast ? "完成盘点" : "下一个") + "</button>" +
    "</div>" +
  "</section>";
}

function scopedItems(d) {
  if (ui.count.scopeKind === "cat") {
    const cat = ui.count.scopeValue || (d.categories[0] ? d.categories[0].id : "");
    return d.items.filter((item) => item.category === cat);
  }
  if (ui.count.scopeKind === "loc") return d.items.filter((item) => itemInLoc(item, ui.count.scopeValue));
  return d.items;
}

/* ---------- 历史报表 ---------- */

/* 历史报表：当月领用与入库流水（按日期） */
function flowReportHTML(d, month) {
  const rows = []
    .concat((d.issues || []).filter((x) => localMonthKey(x.time) === month).map((x) => ({ k: "out", x: x })))
    .concat((d.receipts || []).filter((x) => localMonthKey(x.time) === month).map((x) => ({ k: "in", x: x })))
    .sort((a, b) => String(b.x.time || "").localeCompare(String(a.x.time || "")));
  const inQty = rows.filter((r) => r.k === "in").length;
  const outQty = rows.filter((r) => r.k === "out").length;
  return '<div class="card flow-card">' +
    '<div class="row between"><h2 class="card-title">本月出入库</h2>' +
      '<span class="muted small">入库 ' + inQty + " 笔 · 领用 " + outQty + " 笔</span></div>" +
    (rows.length
      ? '<ul class="rec-list flow-list">' + rows.slice(0, 60).map(function (r) {
          const x = r.x;
          const who = r.k === "in" ? (x.source || "入库") : (x.person || "领用");
          return '<li class="rec ' + (r.k === "in" ? "rec-in" : "rec-out") + '">' +
            '<span class="rec-tag">' + (r.k === "in" ? "入库" : "领用") + "</span>" +
            '<span class="rec-main"><b>' + esc(x.itemName) + "</b>" +
              "<i>" + esc(fmtDate(x.time)) + " · " + esc(who) + (x.loc ? " · " + esc(x.loc) : "") + (x.note ? " · " + esc(x.note) : "") + "</i></span>" +
            '<b class="rec-qty">' + (r.k === "in" ? "+" : "-") + esc(x.qty) + esc(unitOf(x.unit)) + "</b></li>";
        }).join("") + "</ul>"
      : '<p class="muted small">这个月还没有领用或入库记录。</p>') +
  "</div>";
}

function historyHTML() {
  const d = state.data;
  const sessions = d.countSessions.map((session) => {
    const counted = session.items.filter((i) => i.counted);
    const diffN = counted.filter((i) => (i.diff ?? 0) !== 0).length;
    const rate = counted.length ? (((counted.length - diffN) / counted.length) * 100).toFixed(1) : "0";
    const matchPct = counted.length ? Math.round(((counted.length - diffN) / counted.length) * 100) : 0;
    const detail = ui.history.open === session.id
      ? '<div class="stack detail">' + counted.map((line) => {
          const diff = line.diff ?? 0;
          return '<div class="' + (diff === 0 ? "line-gain" : "line-loss") + '">' +
            '<p class="strong">' + esc(line.name) + '<span class="muted" style="margin-left:8px;font-weight:400">' + esc(catName(d, line.category)) + "</span></p>" +
            "<p>盘前 " + esc(line.bookQty) + esc(unitOf(line.unit)) + " → 实盘 " + esc(line.actualQty) + esc(unitOf(line.unit)) +
            " · 差异 " + (diff > 0 ? "+" + diff : diff) + "</p>" +
            (line.reason ? '<p class="muted">原因：' + esc(line.reason) + "</p>" : "") +
            (line.photos && line.photos.length
              ? '<div class="thumbs">' + line.photos.map((src) => photoImg(src)).join("") + "</div>"
              : "") +
          "</div>";
        }).join("") + "</div>"
      : "";
    return '<article class="card hist-card">' +
      '<div class="hist-top">' +
        '<label class="hist-check"><input type="checkbox" data-act="hist-pick" data-id="' + esc(session.id) + '"' + (ui.history.picked.includes(session.id) ? " checked" : "") + ' aria-label="选择这张盘点表"></label>' +
        '<div class="hist-main">' +
          '<p class="strong">' + fmtDT(session.startTime) + "</p>" +
          '<p class="muted small">' + esc(session.counter) + " · " + esc(scopeLabel(d, session.category)) + "</p>" +
          '<p class="muted small">已盘 ' + counted.length + " 项，差异 " + diffN + " 项</p>" +
        "</div>" +
        '<div class="hist-rate"><span class="rate">' + rate + '%</span><span class="rate-cap">相符率</span></div>' +
      "</div>" +
      '<div class="rate-bar" aria-hidden="true"><i style="width:' + matchPct + '%;background:var(--gain)"></i><i style="width:' + (100 - matchPct) + '%;background:var(--danger)"></i></div>' +
      '<div class="row between hist-foot">' +
        '<button type="button" class="btn" data-act="hist-toggle" data-id="' + esc(session.id) + '">' + (ui.history.open === session.id ? "收起明细" : "查看明细") + "</button>" +
        '<button type="button" class="btn btn-danger" data-act="hist-del" data-id="' + esc(session.id) + '">' + icon("trash") + "删除</button>" +
      "</div>" +
      detail +
    "</article>";
  }).join("");
  return '<section class="stack">' +
    '<div class="card">' +
      '<h2 class="card-title" style="margin-bottom:12px">导出盘点报表</h2>' +
      '<div class="hist-export">' +
        '<label class="field hist-month"><span class="issues-lbl">月份</span><div class="ctl"><input type="month" class="input" data-bind="history.month" value="' + esc(ui.history.month) + '"></div></label>' +
        '<button type="button" class="btn btn-gain" data-act="export-gain">导出盘盈</button>' +
        '<button type="button" class="btn btn-loss" data-act="export-loss">导出盘亏</button>' +
        '<button type="button" class="btn btn-ink hist-sel" data-act="export-sessions">' + icon("download") + "导出所选盘点表</button>" +
      "</div>" +
    "</div>" +
    flowReportHTML(d, ui.history.month) +
    '<h2 class="card-title hist-sub">盘点表</h2>' +
    (d.countSessions.length === 0 ? '<p class="empty">' + icon("history", "ic-lg") + "<span>还没有完成的盘点。切到「开始盘点」走第一轮。</span></p>" : "") +
    '<div class="stack">' + sessions + "</div>" +
  "</section>";
}

/* ---------- 设置 ---------- */

function namedEditorHTML(title, rows, rename, inputKey, acts) {
  return '<div class="card">' +
    '<h2 class="card-title" style="margin-bottom:12px">' + esc(title) + "</h2>" +
    '<div class="stack">' +
    rows.map((row) =>
      '<div class="named-row">' +
        (rename && rename.id === row.id
          ? '<input class="input" data-bind="settings.' + inputKey + 'Name" value="' + esc(rename.name) + '">'
          : "<span>" + esc(row.name) + "</span>") +
        '<div class="row" style="gap:2px">' +
        (rename && rename.id === row.id
          ? '<button type="button" class="btn-link" data-act="' + acts.rename + '" data-id="' + esc(row.id) + '">保存</button>'
          : '<button type="button" class="btn-link" data-act="' + acts.edit + '" data-id="' + esc(row.id) + '">改名</button>') +
        '<button type="button" class="btn-link-danger" data-act="' + acts.del + '" data-id="' + esc(row.id) + '">删除</button>' +
        "</div>" +
      "</div>",
    ).join("") +
    "</div>" +
    '<div class="row" style="margin-top:12px">' +
      '<input class="input grow" data-bind="settings.' + inputKey + '" value="' + esc(ui.settings[inputKey]) + '" placeholder="新' + esc(title) + '">' +
      '<button type="button" class="btn btn-primary" data-act="' + acts.add + '">添加</button>' +
    "</div>" +
  "</div>";
}

function settingsUnitsHTML() {
  const customs = [...new Set([...(state.data.units || []), ...loadCustomUnits()])]
    .filter(function (u) { return u && !isBuiltinUnit(u); })
    .sort(function (a, b) { return a.localeCompare(b, "zh"); });
  return '<div class="card">' +
    '<h2 class="card-title" style="margin-bottom:8px">自建单位</h2>' +
    '<p class="muted small" style="margin:0 0 10px">系统默认（个/只/套…）不可删。删名单不影响已填在物料上的单位文字。</p>' +
    (customs.length === 0
      ? '<p class="muted small">暂无自建单位。新增存货时手输新单位会自动加入。</p>'
      : '<div class="row">' + customs.map(function (u) {
          return '<span class="person-chip">' + esc(u) +
            '<button type="button" data-act="unit-forget" data-v="' + esc(u) + '" aria-label="删除单位">' + icon("x") + "</button></span>";
        }).join("") + "</div>") +
  "</div>";
}
function settingsHTML() {
  const d = state.data;
  return '<section class="stack">' +
    '<div class="card">' +
      '<h2 class="card-title">账号与云同步</h2>' +
      '<p class="muted small">当前账号：<b>' + esc(state.user && state.user.email ? state.user.email : "") + '</b>，数据按账号隔离，仅本人可见。</p>' +
      '<p class="muted small">修改、删除会自动上传到云端；打开页面或点同步时，只在云端更新时才覆盖本地。</p>' +
      '<div class="row" style="margin-top:12px">' +
        '<button type="button" class="btn" data-act="settings-pull">从云端拉取</button>' +
        '<button type="button" class="btn btn-danger" data-act="logout">退出登录</button>' +
      "</div>" +
    "</div>" +
    namedEditorHTML("分类", d.categories, ui.settings.renameCat, "cat", { add: "cat-add", edit: "cat-edit", rename: "cat-rename", del: "cat-del" }) +
    namedEditorHTML("货位", d.locations, ui.settings.renameLoc, "loc", { add: "loc-add", edit: "loc-edit", rename: "loc-rename", del: "loc-del" }) +
    '<div class="card">' +
      '<h2 class="card-title" style="margin-bottom:12px">责任人</h2>' +
      '<div class="row" style="margin-bottom:12px">' +
        '<input class="input grow" data-bind="settings.person" value="' + esc(ui.settings.person) + '" placeholder="姓名">' +
        '<button type="button" class="btn btn-primary" data-act="person-add">添加</button>' +
      "</div>" +
      '<div class="row">' +
      d.persons.map((name) =>
        '<span class="person-chip">' + esc(name) +
        '<button type="button" data-act="person-del" data-v="' + esc(name) + '" aria-label="删除">' + icon("x") + "</button></span>",
      ).join("") +
      (d.persons.length === 0 ? '<p class="muted small">在这里维护常用责任人和领取人。</p>' : "") +
      "</div>" +
    "</div>" +
    settingsUnitsHTML() +
    '<p class="muted small" style="margin-top:14px">数据安全：<button type="button" class="btn-link" data-act="backup-export" style="font-size:13px;color:var(--muted)">导出完整备份</button>（JSON 含照片，建议定期保存到自己电脑）</p>' +
    '<p class="muted small" style="margin-top:6px">架构升级：<button type="button" class="btn-link" data-act="migrate-open" style="font-size:13px;color:var(--muted)">迁移到新版数据结构</button>（一次性操作，旧数据保留不动）</p>' +
  "</section>";
}

/* ---------- 完整备份导出（数据主权保险，与后端平台无关） ---------- */

function doBackup() {
  const d = state.data;
  const payload = {
    app: APP_TITLE,
    version: "v7-backup-1",
    exportedAt: new Date().toISOString(),
    data: {
      categories: d.categories,
      locations: d.locations,
      persons: d.persons,
      units: d.units || loadCustomUnits(),
      items: d.items,
      issues: d.issues,
      countSessions: d.countSessions,
      currentCount: d.currentCount,
      revision: d.revision,
    },
  };
  try {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "warehouse-backup_" + stamp() + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    notify("备份文件已开始下载", "ok");
  } catch (e) {
    notify("备份失败：浏览器无法生成文件", "bad");
  }
}

/* ---------- 数据架构迁移（旧快照 → 规范表 + Storage） ---------- */

const migrateState = { running: false };

async function loadOldSnapshot() {
  try {
    const res = await getSb().from("warehouse_data").select("data").eq("id", state.user.id);
    if (res.error || !res.data || !res.data.length) return null;
    const d = res.data[0].data;
    if (!d) return null;
    const has = (d.items || []).length + (d.persons || []).length + (d.issues || []).length
      + (d.countSessions || []).length + (d.currentCount ? 1 : 0);
    if (!has) return null;
    return normalizeRemote(d);
  } catch (e) {
    return null;
  }
}

async function maybeAutoMigrate() {
  const d = state.data;
  if (d.items.length || d.persons.length || d.issues.length || d.countSessions.length || d.currentCount) return;
  const old = await loadOldSnapshot();
  if (!old) return;
  state.data = old;
  migrateOpen();
  mlog("检测到旧版云端数据，开始自动迁移…");
  await migrateStart();
  await refreshFromCloud();
  render();
  void hydratePhotos();
}

function migrateOpen() {
  const host = document.getElementById("migrate-view");
  host.innerHTML =
    '<div class="modal-mask" data-act="migrate-close">' +
      '<div class="modal" data-no-act>' +
        '<div class="modal-head"><h2>升级数据架构</h2>' +
        '<button type="button" class="modal-close" data-act="migrate-close" aria-label="关闭">' + icon("x") + "</button></div>" +
        '<div style="padding:4px 0 12px">' +
          '<p class="muted small" style="margin-bottom:10px">把云端旧版数据（整包快照）迁移到新版结构：记录进规范表、照片移入独立存储。旧数据原样保留，可随时回退。照片较多时耗时较长，请勿关闭页面。</p>' +
          '<div id="migrate-log" class="migrate-log"></div>' +
        "</div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn" data-act="migrate-close">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="migrate-start-btn" data-act="migrate-start">开始迁移</button>' +
        "</div>" +
      "</div>" +
    "</div>";
  host.classList.remove("hidden");
}

function migrateClose() {
  const host = document.getElementById("migrate-view");
  host.classList.add("hidden");
  host.innerHTML = "";
}

function mlog(text) {
  const box = document.getElementById("migrate-log");
  if (!box) return;
  const line = document.createElement("p");
  line.className = "migrate-log-line";
  line.textContent = text;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

async function migrateStart() {
  if (migrateState.running) return;
  const user = state.user;
  if (!user) { notify("请先登录", "bad"); return; }
  const btn = document.getElementById("migrate-start-btn");
  btn.disabled = true;
  migrateState.running = true;
  try {
    const d = state.data;
    const { count: itemCount } = await getSb().from("wh_items").select("id", { count: "exact", head: true });
    if (itemCount && itemCount > 0) {
      mlog("新版结构中已有 " + itemCount + " 条物料，无需重复迁移。");
      return;
    }
    mlog("开始：物料 " + d.items.length + "、领用 " + d.issues.length + "、盘点会话 " + d.countSessions.length + (d.currentCount ? "（含进行中 1 个）" : ""));

    if (d.categories.length) {
      const { error } = await getSb().from("wh_categories").upsert(
        d.categories.map((c) => ({ user_id: user.id, id: String(c.id), name: c.name || "" })),
        { onConflict: "user_id,id" });
      if (error) throw error;
    }
    mlog("分类 " + d.categories.length + " 条已写入");
    if (d.locations.length) {
      const { error } = await getSb().from("wh_locations").upsert(
        d.locations.map((l) => ({ user_id: user.id, id: String(l.id), name: l.name || "" })),
        { onConflict: "user_id,id" });
      if (error) throw error;
    }
    mlog("货位 " + d.locations.length + " 条已写入");
    if (d.persons.length) {
      const { error } = await getSb().from("wh_persons").upsert(
        d.persons.map((p) => ({ user_id: user.id, name: String(p) })),
        { onConflict: "user_id,name" });
      if (error) throw error;
    }
    mlog("责任人 " + d.persons.length + " 条已写入");

    let photoTotal = 0;
    for (let idx = 0; idx < d.items.length; idx++) {
      const it = d.items[idx];
      const photos = Array.isArray(it.photos) ? it.photos : [];
      const paths = [];
      for (let i = 0; i < photos.length; i++) {
        const p = photos[i];
        if (typeof p !== "string" || !p) continue;
        if (p.indexOf("data:") !== 0) { paths.push(p); continue; }
        let blob;
        try { blob = await (await fetch(p)).blob(); } catch (e) { continue; }
        const path = user.id + "/" + it.id + "/" + i + ".jpg";
        const { error } = await getSb().storage.from("item-photos").upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
        if (!error) { paths.push(path); photoTotal++; }
      }
      mlog("物料 " + (idx + 1) + "/" + d.items.length + "：" + it.name + (photos.length ? "（照片 " + paths.length + "/" + photos.length + "）" : ""));
      const stocks = mergeStocks(Array.isArray(it.stocks) && it.stocks.length
        ? it.stocks : [{ loc: it.location || "", qty: Number(it.qty) || 0 }]);
      const { error } = await getSb().from("wh_items").upsert({
        user_id: user.id, id: it.id, name: it.name || "", code: it.code || "",
        category: it.category || "", type: it.type || "", location: it.location || "",
        qty: Math.max(0, Number(it.qty) || 0), unit: it.unit || "个",
        responsible: it.responsible || "", remark: it.remark || "",
        photos: paths, stocks: stocks,
      }, { onConflict: "user_id,id" });
      if (error) throw error;
    }
    mlog("物料全部写入，照片上传 " + photoTotal + " 张");

    if (d.issues.length) {
      const { error } = await getSb().from("wh_issues").upsert(
        d.issues.map((r) => ({
          user_id: user.id, id: r.id, item_id: r.itemId || "", item_name: r.itemName || "",
          qty: Number(r.qty) || 0, unit: r.unit || "个", person: r.person || "", loc: r.loc || "",
          time: r.time ? new Date(r.time).toISOString() : null, note: r.note || "",
        })),
        { onConflict: "user_id,id" });
      if (error) throw error;
    }
    mlog("领用记录 " + d.issues.length + " 条已写入");

    const sessions = [];
    if (d.currentCount) sessions.push({ s: d.currentCount, active: true });
    d.countSessions.forEach((s) => sessions.push({ s: s, active: false }));
    for (const pair of sessions) {
      const s = pair.s;
      const { error } = await getSb().from("wh_count_sessions").upsert({
        user_id: user.id, id: s.id, counter: s.counter || "", scope: s.category || "",
        start_time: s.startTime ? new Date(s.startTime).toISOString() : null,
        end_time: s.endTime ? new Date(s.endTime).toISOString() : null,
        status: pair.active ? "active" : "finished",
      }, { onConflict: "user_id,id" });
      if (error) throw error;
      const lines = (s.items || []).map((li) => ({
        user_id: user.id,
        id: s.id + "_" + (li.itemId || Math.random().toString(36).slice(2, 8)),
        session_id: s.id, item_id: li.itemId || "", name: li.name || "", code: li.code || "",
        category: li.category || "", location: li.location || "", unit: li.unit || "个",
        book_qty: Number(li.bookQty) || 0,
        actual_qty: li.actualQty === null || li.actualQty === undefined ? null : Number(li.actualQty),
        diff: li.diff === null || li.diff === undefined ? null : Number(li.diff),
        reason: li.reason || "", counted: !!li.counted,
        photos: [],
      }));
      if (lines.length) {
        const { error: le } = await getSb().from("wh_count_lines").upsert(lines, { onConflict: "user_id,id" });
        if (le) throw le;
      }
    }
    mlog("盘点会话 " + sessions.length + " 个（含明细行）已写入");

    const counts = {};
    for (const t of ["wh_categories", "wh_locations", "wh_persons", "wh_items", "wh_issues", "wh_count_sessions", "wh_count_lines"]) {
      const { count } = await getSb().from(t).select("*", { count: "exact", head: true });
      counts[t] = count || 0;
    }
    mlog("———— 对账（新表实际条数）————");
    mlog("分类 " + counts.wh_categories + "｜货位 " + counts.wh_locations + "｜责任人 " + counts.wh_persons);
    mlog("物料 " + counts.wh_items + "｜领用 " + counts.wh_issues + "｜盘点会话 " + counts.wh_count_sessions + "｜盘点明细 " + counts.wh_count_lines);
    mlog("照片上传 " + photoTotal + " 张；旧快照原样保留，未删除。");
    btn.textContent = "已完成";
    notify("迁移完成，请核对上方数字", "ok");
  } catch (err) {
    mlog("迁移中断：" + friendlyCloudError(err));
    mlog("已写入的部分会保留（重跑自动跳过重复）；请把本日志截图保存。");
    notify("迁移中断，详见日志", "bad");
    btn.disabled = false;
  } finally {
    migrateState.running = false;
  }
}

/* ---------- 弹层：新增/编辑存货 ---------- */

function usedValues(field) {
  const s = new Set();
  const items = (typeof state !== "undefined" && state && state.data && Array.isArray(state.data.items)) ? state.data.items : [];
  items.forEach((i) => { const v = (i[field] || "").trim(); if (v) s.add(v); });
  return [...s];
}
function typeOptions() { return [...new Set([...TYPES, ...usedValues("type")])]; }
function unitOptions() {
  const fromData = (typeof state !== "undefined" && state && state.data && Array.isArray(state.data.units)) ? state.data.units : [];
  return [...new Set([...UNITS, ...fromData, ...loadCustomUnits(), ...usedValues("unit")])];
}
function categoryOptions() {
  const cats = (typeof state !== "undefined" && state && state.data && state.data.categories) || [];
  return cats.map((c) => c.name).filter(Boolean);
}
function personOptions() {
  const persons = (typeof state !== "undefined" && state && state.data && state.data.persons) || [];
  return [...new Set([...persons, ...usedValues("responsible")])];
}
function categoryName(id) {
  return ((state.data.categories.find((c) => c.id === id) || {}).name) || id || "";
}
/** 可选可填：输入框 + ▾ 打开选项板（手机 datalist 几乎不可用，必须自绘） */
function comboFieldHTML(bind, value, kind, placeholder) {
  return '<div class="combo">' +
    '<input class="input" data-bind="' + bind + '" value="' + esc(value) + '" placeholder="' + esc(placeholder) + '" autocomplete="off">' +
    '<button type="button" class="combo-btn" data-act="combo-open" data-bind-path="' + esc(bind) +
    '" data-opts="' + esc(kind) + '" data-title="' + esc(placeholder) + '" aria-label="打开选项">▾</button>' +
  "</div>";
}
function comboOptionsFor(kind) {
  if (kind === "type") return typeOptions();
  if (kind === "cat") return categoryOptions();
  if (kind === "unit") return unitOptions();
  if (kind === "person") return personOptions();
  if (kind === "loc") return locComboOptions();
  return [];
}
function locComboOptions() {
  const d = (typeof state !== "undefined" && state && state.data) ? state.data : null;
  const named = d ? locationOptions(d) : [];
  const slots = allSlotCodes();
  return [...new Set([...named, ...slots])];
}
function getBindCurrent(path) {
  if (!path) return "";
  const parts = String(path).split(".");
  let obj = ui;
  for (let i = 0; i < parts.length; i++) {
    if (obj == null) return "";
    obj = obj[parts[i]];
  }
  return obj == null ? "" : obj;
}
function comboSheetHTML() {
  const c = ui.combo;
  if (!c) return "";
  const opts = (c.options || []).map((o) => {
    const canDel = c.kind === "unit" && isCustomUnit(o);
    return '<div class="combo-option-row">' +
      '<button type="button" class="combo-option' + (String(o) === String(c.current || "") ? " on" : "") +
      '" data-act="combo-pick" data-v="' + esc(o) + '">' + esc(o) + "</button>" +
      (canDel
        ? '<button type="button" class="combo-del" data-act="unit-forget" data-v="' + esc(o) + '" aria-label="删除单位 ' + esc(o) + '">删除</button>'
        : "") +
    "</div>";
  }).join("");
  const hint = c.kind === "unit"
    ? "点选一项；自建单位可点右侧「删除」从名单去掉（物料上已填的单位文字保留）"
    : "点选一项，或关闭后直接在输入框填写新值";
  return '<div class="combo-sheet-mask" data-act="combo-close">' +
    '<div class="combo-sheet" data-no-act role="listbox" aria-label="' + esc(c.title || "选择") + '">' +
      '<div class="combo-sheet-head"><b>' + esc(c.title || "选择") + '</b>' +
      '<button type="button" class="modal-close" data-act="combo-close" aria-label="关闭">×</button></div>' +
      '<p class="combo-sheet-hint muted small">' + hint + "</p>" +
      '<div class="combo-sheet-list">' + (opts || '<p class="muted small" style="padding:12px">暂无选项，请直接填写</p>') + "</div>" +
    "</div></div>";
}
function openItemDialog(item) {
  const d = state.data;
  ui.form = {
    id: item ? item.id : null,
    name: item ? item.name : "",
    code: item ? item.code : "",
    category: item ? categoryName(item.category) : (d.categories[0] ? d.categories[0].name : ""),
    type: "", /* merged into 分类; kept empty in form */
    location: item ? item.location : (d.locations[0] ? d.locations[0].name : ""),
    stocks: item
      ? itemStocks(item).map((s) => ({ loc: s.loc || "", qty: Number(s.qty) || 0 }))
      : [{ loc: d.locations[0] ? d.locations[0].name : "", qty: 0 }],
    unit: unitOf(item ? item.unit : undefined),
    responsible: item ? item.responsible : "",
    remark: item ? item.remark : "",
    photos: item ? item.photos.slice() : [],
  };
  ui.ledger.editing = "open";
  renderOverlay();
}

function stockRowsHTML() {
  const f = ui.form;
  if (!f) return "";
  return f.stocks.map((s, i) =>
    '<div class="row stock-row" style="gap:6px;margin-bottom:6px;align-items:stretch">' +
      '<div class="grow">' + comboFieldHTML("form.stocks." + i + ".loc", s.loc, "loc", "货位如 Ab2") + "</div>" +
      '<input type="number" min="0" class="input" style="width:72px;flex:0 0 72px" data-bind="form.stocks.' + i + '.qty" value="' + esc(s.qty) + '" placeholder="数量" inputmode="numeric">' +
      (f.stocks.length > 1
        ? '<button type="button" class="btn" style="padding:6px 10px;color:var(--danger);flex:0 0 auto" data-act="form-stock-del" data-i="' + i + '" aria-label="删除该货位行">×</button>'
        : "") +
    "</div>",
  ).join("") +
    '<button type="button" class="btn" style="margin-top:2px" data-act="form-stock-add">＋ 添加货位</button>' +
    '<p class="small muted" id="form-stock-total" style="margin:6px 0 0">合计 ' + stocksTotal(f.stocks) + " " + esc(f.unit) +
    ' · 编码如 Ab2（A–D + 竖节 + 层）</p>';
}
function renderStockRows() {
  const box = document.getElementById("stock-rows");
  if (box) box.innerHTML = stockRowsHTML();
}
/* 新增时按名称/编号匹配已有物料：已有的直接「入库」，避免重复建同名物料 */
function dupMatches(q) {
  const t = String(q || "").trim().toLowerCase();
  if (!t) return [];
  return state.data.items.filter((i) =>
    i.name.toLowerCase().includes(t) || (i.code && i.code.toLowerCase() === t),
  ).sort((a, b) => (a.name.toLowerCase() === t ? -1 : 0) - (b.name.toLowerCase() === t ? -1 : 0)).slice(0, 4);
}

function dupHintHTML(q) {
  const hits = dupMatches(q);
  if (!String(q || "").trim()) {
    return '<p class="muted small dup-tip">' + icon("inbox") + "已有物料来了新一批？输入名称会提示，直接点「入库」加数量。</p>";
  }
  if (!hits.length) return "";
  return '<div class="dup-box"><p class="dup-title">已有相似物料，来新货请直接入库：</p>' +
    hits.map((i) =>
      '<div class="dup-row"><span class="dup-name"><b>' + esc(i.name) + "</b><i>" + esc(stocksText(i) || i.location || "未填货位") +
        " · 现有 " + esc(i.qty) + esc(unitOf(i.unit)) + (i.qty <= 0 ? "（已领完）" : "") + "</i></span>" +
        '<button type="button" class="btn btn-sm btn-primary" data-act="item-receive" data-id="' + esc(i.id) + '">' + icon("inbox") + "入库</button></div>",
    ).join("") + "</div>";
}

function itemDialogHTML() {
  const f = ui.form;
  if (!f) return "";
  const title = f.id ? "编辑存货" : "新增存货";
  const photos = f.photos.map((p, i) =>
    '<div class="pg-cell pcell' + (i === 0 ? " is-cover" : "") + '"><img ' + photoSrcAttrs(p) + ' alt="">' +
      '<button type="button" class="pg-del" data-act="form-photo-remove" data-i="' + i + '" aria-label="删除第 ' + (i + 1) + ' 张">×</button>' +
      (i === 0
        ? '<span class="pg-cover">封面</span>'
        : '<button type="button" class="pg-setcover" data-act="form-photo-cover" data-i="' + i + '">设为封面</button>') +
    "</div>",
  ).join("");
  const canAddPhoto = f.photos.length < 6;
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal modal-item" data-no-act>' +
      '<div class="modal-head modal-head-sticky">' +
        '<button type="button" class="btn" data-act="modal-close">取消</button>' +
        "<h2>" + esc(title) + "</h2>" +
        '<button type="button" class="btn btn-primary" data-act="item-save">保存</button>' +
      "</div>" +
      '<div class="modal-body-compact">' +
        '<label class="field">名称<div class="ctl"><input class="input" data-bind="form.name" value="' + esc(f.name) + '" placeholder="必填（已有物料来新货请直接入库）" autocomplete="off"></div></label>' +
        (f.id ? "" : '<div id="form-dup" class="form-dup">' + dupHintHTML(f.name) + "</div>") +
        '<div class="row" style="gap:8px">' +
          '<label class="field grow" style="margin:0">编号<div class="ctl"><input class="input" data-bind="form.code" value="' + esc(f.code) + '" placeholder="可选"></div></label>' +
          '<label class="field grow" style="margin:0">分类<div class="ctl">' +
            comboFieldHTML("form.category", f.category, "cat", "选择或填写") +
          "</div></label>" +
        "</div>" +
        '<div class="row" style="gap:8px">' +
          '<label class="field grow" style="margin:0">单位<div class="ctl">' +
            comboFieldHTML("form.unit", f.unit, "unit", "选择或填写") +
          "</div></label>" +
          '<label class="field grow" style="margin:0">责任人<div class="ctl">' +
            comboFieldHTML("form.responsible", f.responsible, "person", "选择或填写") +
          "</div></label>" +
        "</div>" +
        '<div class="field">货位分布<span class="muted small" style="font-weight:400">（可 ▾ 选）</span><div class="ctl" id="stock-rows">' + stockRowsHTML() + "</div></div>" +
        '<label class="field">备注<div class="ctl"><textarea class="input input-sm" rows="1" data-bind="form.remark">' + esc(f.remark) + "</textarea></div></label>" +
        '<div class="field">照片（' + f.photos.length + '/6）<span class="muted small" style="font-weight:400">　第 1 张为封面</span><div class="ctl photos"><div class="photo-grid">' + photos +
          (canAddPhoto
            ? '<label class="pg-add padd padd-cam" title="拍照">' +
                  '<span class="padd-ico">' + icon("camera", "ic-lg") + '</span><span class="padd-txt">拍照</span>' +
                  '<input type="file" accept="image/*" capture="environment" data-photo="form">' +
                '</label>' +
                '<label class="pg-add padd padd-file" title="选图">' +
                  '<span class="padd-ico">＋</span><span class="padd-txt">选图</span>' +
                  '<input type="file" accept="image/*" multiple data-photo="form">' +
                '</label>'
            : "") +
        "</div></div></div>" +
      "</div>" +
    "</div>" +
  "</div>";
}

function itemSave() {
  try {
    const f = ui.form;
    if (!f) return;
    const name = (f.name || "").trim();
    if (!name) {
      notify("请填写名称", "bad");
      return;
    }
    const d = state.data;
    const catName = (f.category || "").trim();
    let categories = d.categories;
    let catId = catName ? ((d.categories.find((c) => c.name === catName) || {}).id || "") : "";
    if (catName && !catId) {
      catId = newId("cat");
      categories = [...d.categories, { id: catId, name: catName }];
    }
    const badSlot = (f.stocks || []).map((s) => slotProblem(s && s.loc)).find(Boolean);
    if (badSlot) { notify(badSlot, "bad"); return; }
    const stockArr = mergeStocks(f.stocks || []);
    const locText = stockArr.length === 0 ? (f.location || "").trim()
      : stockArr.length === 1 ? stockArr[0].loc
      : stockArr.map((s) => s.loc).join("/");
    /* 分类与类型合并：type 字段写入分类名，兼容旧库 type 列 */
    const item = {
      id: f.id || newId("item"),
      name: name,
      code: (f.code || "").trim(),
      category: catId,
      type: catName || "",
      location: locText,
      qty: stocksTotal(stockArr),
      unit: (f.unit || "").trim() || "个",
      responsible: (f.responsible || "").trim(),
      remark: (f.remark || "").trim(),
      photos: (f.photos || []).slice(),
      stocks: stockArr,
      updatedAt: new Date().toISOString(),
    };
    rememberCustomUnit(item.unit);
    let persons = d.persons.slice();
    if (item.responsible && persons.indexOf(item.responsible) < 0) persons = [...persons, item.responsible];
    let units = [...new Set([...(d.units || []), ...loadCustomUnits()])];
    if (item.unit && UNITS.indexOf(item.unit) < 0 && units.indexOf(item.unit) < 0) units = [...units, item.unit];
    /* 新货位名写入 locations，便于下次 ▾ 出现 */
    let locations = d.locations.slice();
    stockArr.forEach(function (s) {
      const loc = (s.loc || "").trim();
      if (!loc) return;
      if (locations.some(function (l) { return l.name === loc; })) return;
      if (allSlotCodes().indexOf(loc) >= 0) return; /* 标准货位不必入货位表 */
      locations.push({ id: newId("loc"), name: loc });
    });
    const base = { ...d, categories, persons, units, locations };
    const exists = base.items.some((i) => i.id === item.id);
    const items = exists ? base.items.map((i) => (i.id === item.id ? item : i)) : [item, ...base.items];
    ui.ledger.editing = null;
    ui.form = null;
    ui.combo = null;
    commit(bump({ ...base, items }), true);
    const tips = [];
    if (catName && categories !== d.categories) tips.push("新分类「" + catName + "」已加入选项");
    if (item.unit && UNITS.indexOf(item.unit) < 0) tips.push("单位「" + item.unit + "」下次可选");
    if (item.responsible && d.persons.indexOf(item.responsible) < 0) tips.push("责任人已加入名单");
    notify(exists ? "已保存修改" : ("已新增存货" + (tips.length ? "（" + tips.join("；") + "）" : "")));
  } catch (err) {
    notify("保存失败：" + friendlyCloudError(err), "bad");
  }
}

/* ---------- 弹层：物料详情（图优先，顶部操作：编辑/入库/领用/删除） ---------- */

function itemRecordsHTML(item) {
  const d = state.data;
  const recs = []
    .concat((d.issues || []).filter((x) => x.itemId === item.id).map((x) => ({ kind: "out", x: x })))
    .concat((d.receipts || []).filter((x) => x.itemId === item.id).map((x) => ({ kind: "in", x: x })))
    .sort((a, b) => String(b.x.time || "").localeCompare(String(a.x.time || "")))
    .slice(0, 8);
  if (!recs.length) return '<p class="muted small">还没有出入库记录。</p>';
  return '<ul class="rec-list">' + recs.map(function (r) {
    const x = r.x;
    const sign = r.kind === "in" ? "+" : "-";
    const who = r.kind === "in" ? (x.source || "入库") : (x.person || "领用");
    return '<li class="rec ' + (r.kind === "in" ? "rec-in" : "rec-out") + '">' +
      '<span class="rec-tag">' + (r.kind === "in" ? "入库" : "领用") + "</span>" +
      '<span class="rec-main">' + esc(who) + (x.loc ? " · " + esc(x.loc) : "") + (x.note ? " · " + esc(x.note) : "") +
        '<i>' + esc(x.time ? fmtDate(x.time) : "") + "</i></span>" +
      '<b class="rec-qty">' + sign + esc(x.qty) + esc(unitOf(x.unit)) + "</b></li>";
  }).join("") + "</ul>";
}

function itemDetailHTML() {
  const item = state.data.items.find((i) => i.id === ui.ledger.viewing);
  if (!item) return "";
  const cat = categoryName(item.category);
  const empty = item.qty <= 0;
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal modal-item-detail modal-ledger-detail" data-no-act role="dialog" aria-label="' + esc(item.name) + ' 详情">' +
      '<div class="modal-head modal-head-sticky">' +
        '<button type="button" class="btn" data-act="modal-close">关闭</button>' +
        "<h2>" + esc(item.name) + "</h2>" +
        '<span class="head-qty' + (empty ? " empty" : "") + '">' + esc(item.qty) + esc(unitOf(item.unit)) + "</span>" +
      "</div>" +
      '<div class="detail-actions" role="toolbar" aria-label="物料操作">' +
        '<button type="button" class="dact" data-act="item-edit" data-id="' + esc(item.id) + '">' + icon("pencil") + "<span>编辑</span></button>" +
        '<button type="button" class="dact dact-in" data-act="item-receive" data-id="' + esc(item.id) + '">' + icon("inbox") + "<span>入库</span></button>" +
        '<button type="button" class="dact dact-out" data-act="item-issue" data-id="' + esc(item.id) + '"' + (empty ? " disabled" : "") + ">" + icon("truck") + "<span>领用</span></button>" +
        '<button type="button" class="dact dact-del" data-act="item-del" data-id="' + esc(item.id) + '">' + icon("trash") + "<span>删除</span></button>" +
      "</div>" +
      itemHeroHTML(item, ui.ledger.viewPhotoIndex, "item-view") +
      '<div class="item-detail-body">' +
        '<dl class="item-detail-dl">' +
          "<div><dt>数量</dt><dd>" + esc(item.qty) + esc(unitOf(item.unit)) + (empty ? '<span class="badge-empty">已领完</span>' : "") + "</dd></div>" +
          "<div><dt>货位</dt><dd>" + esc(stocksText(item) || item.location || "—") + "</dd></div>" +
          "<div><dt>分类</dt><dd>" + esc(cat || "—") + "</dd></div>" +
          "<div><dt>编号</dt><dd>" + esc(item.code || "—") + "</dd></div>" +
          "<div><dt>责任人</dt><dd>" + esc(item.responsible || "—") + "</dd></div>" +
          (item.remark ? "<div><dt>备注</dt><dd>" + esc(item.remark) + "</dd></div>" : "") +
        "</dl>" +
        '<h3 class="sub-title">最近出入库</h3>' + itemRecordsHTML(item) +
      "</div>" +
    "</div>" +
  "</div>";
}

function itemDeleteConfirmHTML() {
  const item = state.data.items.find((i) => i.id === ui.ledger.confirmDel);
  if (!item) return "";
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal modal-confirm" data-no-act role="alertdialog" aria-label="确认删除">' +
      '<h2 class="confirm-title">删除「' + esc(item.name) + "」？</h2>" +
      '<p class="muted small">删除后台账里不再显示这件物料（领用/入库记录保留）。此操作不能撤销。</p>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn" data-act="item-del-cancel">取消</button>' +
        '<button type="button" class="btn btn-danger-solid" data-act="item-del-confirm" data-id="' + esc(item.id) + '">确认删除</button>' +
      "</div>" +
    "</div>" +
  "</div>";
}

/* ---------- 弹层：入库（新一批到货） ---------- */

function openReceiptDialog(itemId) {
  const item = itemId ? state.data.items.find((i) => i.id === itemId) : null;
  const st = item ? itemStocks(item).find((x) => x.loc) : null;
  ui.receiptForm = {
    itemId: item ? item.id : "", itemQuery: "", imageHits: null, imageSearching: false, fixed: !!item,
    qty: "", loc: item ? (st ? st.loc : canonLocText(item.location || "")) : "",
    source: "", note: "", time: toLocalDate(new Date()), photos: [],
  };
  ui.ledger.receiving = item ? item.id : "__pick";
  renderOverlay();
}

function receiptPhotosHTML() {
  const ph = ui.receiptForm.photos || [];
  return '<div class="photo-grid photo-grid-sm">' +
    ph.map((p, i) =>
      '<div class="pg-cell"><img src="' + esc(p) + '" alt="">' +
        '<button type="button" class="pg-del" data-act="receipt-photo-remove" data-i="' + i + '" aria-label="删除照片">×</button></div>',
    ).join("") +
    (ph.length < 3
      ? '<label class="pg-add padd padd-cam" title="拍照">' + '<span class="padd-ico">' + icon("camera", "ic-lg") + '</span><span class="padd-txt">拍照</span>' +
          '<input type="file" accept="image/*" capture="environment" data-photo="receipt"></label>' +
        '<label class="pg-add padd padd-file" title="选图">' + '<span class="padd-ico">＋</span><span class="padd-txt">选图</span>' +
          '<input type="file" accept="image/*" multiple data-photo="receipt"></label>'
      : "") +
  "</div>";
}

function receiptDialogHTML() {
  if (!ui.ledger.receiving) return "";
  const f = ui.receiptForm;
  const item = f.itemId ? state.data.items.find((i) => i.id === f.itemId) : null;
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal modal-receipt" data-no-act role="dialog" aria-label="入库">' +
      '<div class="modal-head modal-head-sticky">' +
        '<button type="button" class="btn" data-act="modal-close">取消</button>' +
        "<h2>" + (item ? "入库 · " + esc(item.name) : "入库已有物料") + "</h2>" +
        '<button type="button" class="btn btn-primary" data-act="receipt-save">保存</button>' +
      "</div>" +
      '<div class="issues-form receipt-form">' +
        pickerHTML("receiptForm", "入库物料") +
        (item
          ? '<div class="issues-grid">' +
              '<label class="field issues-f-qty"><span class="issues-lbl">入库数量（' + esc(unitOf(item.unit)) + '）</span><div class="ctl">' +
                '<input type="number" min="1" step="1" inputmode="numeric" class="input" data-bind="receiptForm.qty" value="' + esc(f.qty) + '" placeholder="必填"></div></label>' +
              '<div class="field issues-f-person"><span class="issues-lbl">入到货位</span><div class="ctl">' +
                comboFieldHTML("receiptForm.loc", f.loc, "loc", "选择或填写") + "</div></div>" +
              '<label class="field issues-f-time"><span class="issues-lbl">入库日期</span><div class="ctl">' +
                '<input type="date" class="input" data-bind="receiptForm.time" value="' + esc(dateValue(f.time)) + '"></div></label>' +
            "</div>" +
            '<label class="field"><span class="issues-lbl">来源 / 供应商</span><div class="ctl"><input class="input" data-bind="receiptForm.source" value="' + esc(f.source) + '" placeholder="可选，例如：XX 五金"></div></label>' +
            '<label class="field"><span class="issues-lbl">备注</span><div class="ctl"><input class="input" data-bind="receiptForm.note" value="' + esc(f.note) + '" placeholder="可选，例如：第二批到货"></div></label>' +
            '<div class="field"><span class="issues-lbl">到货照片（可选，' + (f.photos || []).length + "/3）</span>" + receiptPhotosHTML() + "</div>" +
            '<button type="button" class="btn btn-primary btn-block issues-submit" data-act="receipt-save">' + icon("inbox") + "确认入库并增加数量</button>"
          : '<p class="muted small receipt-tip">先搜索并点选要入库的物料；全新的物料请点「找不到？新增物料」。</p>' +
            '<button type="button" class="btn btn-block picker-new" data-act="receipt-new-item">' + icon("plus") + "找不到？新增物料</button>") +
      "</div>" +
    "</div>" +
  "</div>";
}

function receiptSave() {
  const f = ui.receiptForm;
  const item = f.itemId ? state.data.items.find((i) => i.id === f.itemId) : null;
  if (!item) { notify("请先搜索并选择要入库的物料", "bad"); return; }
  const qty = Number(f.qty);
  const err = receiptError(item, qty);
  if (err) { notify(err, "bad"); return; }
  const wasEmpty = item.qty <= 0;
  ui.ledger.receiving = null;
  commit((prev) => withReceipt(prev, item, {
    qty: qty, loc: f.loc, source: f.source, note: f.note,
    time: dateToISO(f.time), photos: (f.photos || []).slice(0, 3),
  }), true);
  if (wasEmpty && ui.ledger.view === "empty") ui.ledger.view = "stock";
  render();
  releaseLayerHistory();
  notify("已入库 " + item.name + " +" + qty + unitOf(item.unit) + (wasEmpty ? "，已回到在库列表" : ""));
}

/* ---------- 弹层：卡片领用 ---------- */

function openIssueDialog(itemId) {
  const item = state.data.items.find((i) => i.id === itemId);
  if (!item) return;
  ui.issueForm = { qty: "1", person: "", time: toLocalDate(new Date()), note: "", loc: "" };
  ui.ledger.issuing = itemId;
  renderOverlay();
}

function issueDialogHTML() {
  const item = state.data.items.find((i) => i.id === ui.ledger.issuing);
  if (!item) return "";
  const f = ui.issueForm;
  const stockRows = itemStocks(item).filter((x) => x.loc || Number(x.qty) > 0);
  const personOpts = state.data.persons.map((p) => '<option value="' + esc(p) + '"></option>').join("");
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal" data-no-act>' +
      '<div class="modal-head"><h2>领用 ' + esc(item.name) + '</h2>' +
      '<button type="button" class="modal-close" data-act="modal-close" aria-label="关闭">' + icon("x") + "</button></div>" +
      '<p class="muted small">现有 ' + esc(item.qty) + esc(unitOf(item.unit)) + " · " + esc(stocksText(item) || "未填货位") + "</p>" +
      (stockRows.length > 1
        ? '<label class="field">从哪个货位出<div class="ctl"><select class="input" data-bind="issueForm.loc">' +
          '<option value="">自动分配（按货位顺序扣）</option>' +
          stockRows.map((s) => '<option value="' + esc(s.loc) + '"' + (f.loc === s.loc ? " selected" : "") + ">" +
            esc(s.loc || "未填货位") + "（余 " + (Number(s.qty) || 0) + "）</option>").join("") +
        "</select></div></label>"
        : "") +
      '<label class="field">数量（' + esc(unitOf(item.unit)) + '）<div class="ctl"><input type="number" min="0" class="input" data-bind="issueForm.qty" value="' + esc(f.qty) + '"></div></label>' +
      '<label class="field">领取人<div class="ctl"><input class="input" list="card-persons" data-bind="issueForm.person" value="' + esc(f.person) + '">' +
        '<datalist id="card-persons">' + personOpts + "</datalist></div></label>" +
      '<label class="field">领取日期<div class="ctl"><input type="date" class="input" data-bind="issueForm.time" value="' + esc(dateValue(f.time)) + '"></div></label>' +
      '<label class="field">用途 / 备注<div class="ctl"><input class="input" data-bind="issueForm.note" value="' + esc(f.note) + '" placeholder="例如：技术部检修用"></div></label>' +
      '<div class="modal-actions">' +
        '<button type="button" class="btn" data-act="modal-close">取消</button>' +
        '<button type="button" class="btn btn-primary" data-act="issue-card-save">保存并扣减</button>' +
      "</div>" +
    "</div>" +
  "</div>";
}

function issueCardSave() {
  const item = state.data.items.find((i) => i.id === ui.ledger.issuing);
  if (!item) return;
  const f = ui.issueForm;
  const error = issueError(item, Number(f.qty), f.person, f.loc || "");
  if (error) {
    notify(error, "bad");
    return;
  }
  ui.ledger.issuing = null;
  commit((prev) =>
    withIssue(prev, item, {
      qty: Number(f.qty),
      person: f.person,
      time: dateToISO(f.time),
      note: f.note,
      loc: f.loc || "",
    }),
    true,
  );
  notify("已记录 " + item.name + " 领用 " + Number(f.qty) + unitOf(item.unit));
}

/* ---------- 弹层：照片预览 / 删除领用确认 ---------- */

function lightboxHTML() {
  const photos = ui.ledger.preview || [];
  const n = photos.length;
  const i = Math.min(Math.max(0, ui.ledger.previewIndex || 0), Math.max(0, n - 1));
  return '<div class="lightbox" data-swipe="lb" role="dialog" aria-label="照片全屏查看">' +
    '<div class="lb-top"><span class="lb-count">' + (i + 1) + "/" + n + "</span>" +
      '<button type="button" class="lb-x" data-act="lb-close" aria-label="关闭">×</button></div>' +
    '<div class="lb-stage" data-act="lb-close"><img class="lb-img" ' + photoSrcAttrs(photos[i]) + ' alt="" data-no-act></div>' +
    (n > 1
      ? '<button type="button" class="lb-arrow lb-prev" data-act="lb-prev" aria-label="上一张">‹</button>' +
        '<button type="button" class="lb-arrow lb-next" data-act="lb-next" aria-label="下一张">›</button>' +
        '<div class="lb-dots">' + photos.map((_, idx) =>
          '<button type="button" class="lb-dot' + (idx === i ? " active" : "") + '" data-act="lb-dot" data-i="' + idx + '" aria-label="照片 ' + (idx + 1) + '"></button>',
        ).join("") + "</div>"
      : "") +
  "</div>";
}

function issueDeleteHTML() {
  const issue = ui.issues.pendingDelete;
  return '<div class="modal-mask" data-act="modal-close">' +
    '<div class="modal" data-no-act>' +
      '<div class="modal-head"><h2>删除领用记录</h2>' +
      '<button type="button" class="modal-close" data-act="modal-close" aria-label="关闭">' + icon("x") + "</button></div>" +
      '<p class="small">' + esc(issue.itemName) + " · " + esc(issue.person) + " 领走 " + esc(issue.qty) + esc(unitOf(issue.unit)) + "</p>" +
      '<div class="stack" style="margin-top:16px">' +
        '<button type="button" class="btn btn-primary" data-act="issue-del-restore">加回库存并删除</button>' +
        '<button type="button" class="btn" style="color:var(--danger)" data-act="issue-del-purge">只删记录，不加回</button>' +
      "</div>" +
    "</div>" +
  "</div>";
}

/* ---------- 事件处理 ---------- */

function setBind(path, value) {
  if (path.indexOf("guest.") === 0) {
    const key = path.slice(6);
    state.guest[key] = value;
    if (key === "q") applyGuestFilter();
    return;
  }
  if (path.indexOf("form.stocks.") === 0) {
    const parts = path.split(".");
    let obj = ui;
    for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
    obj[parts[parts.length - 1]] = value;
    const total = document.getElementById("form-stock-total");
    if (total && ui.form) total.textContent = "合计 " + stocksTotal(ui.form.stocks) + " " + ui.form.unit;
    return;
  }
  const parts = path.split(".");
  let obj = ui;
  for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
  obj[parts[parts.length - 1]] = value;
  if (path === "form.name") {
    const box = document.getElementById("form-dup");
    /* 内容不变不重写：失焦触发的 change 若重建按钮，会吞掉紧接着的点击 */
    const html = dupHintHTML(value);
    if (box && box.getAttribute("data-q") !== String(value)) { box.innerHTML = html; box.setAttribute("data-q", String(value)); }
  }
  if (path === "ledger.q" || path === "ledger.loc") applyLedgerFilter();
  else if (path === "issues.itemQuery") applyIssuesFilter();
  else if (path === "receiptForm.itemQuery") applyPickerFilter("receiptForm");
  else if (path === "guest.q") applyGuestFilter();
  else if (path === "count.scopeValue") render();
  else if (path === "history.month") render();
}

async function handleFiles(input) {
  const kind = input.dataset.photo;
  const files = input.files;
  if (!files || !files.length) return;
  try {
    if (kind === "form" && (!ui.form || !Array.isArray(ui.form.photos))) {
      notify("请先打开新增/编辑表单再添加照片", "bad");
      input.value = "";
      return;
    }
    const additions = [];
    for (const file of Array.from(files)) {
      if (kind === "form" && additions.length + ui.form.photos.length >= 6) break;
      if ((kind === "issue-search" || kind === "receipt-search") && additions.length >= 1) break;
      if (kind === "receipt" && additions.length + (ui.receiptForm.photos || []).length >= 3) break;
      if (kind === "count" && additions.length >= 4) break;
      const mime = (file.type || "").toLowerCase();
      const name = (file.name || "").toLowerCase();
      const looksImg = !mime || mime.indexOf("image/") === 0 || /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i.test(name);
      if (!looksImg) {
        notify("只能选择图片文件", "bad");
        continue;
      }
      additions.push(await compressImage(file));
    }
    if (!additions.length) {
      notify("未读到可用图片，请重试拍照或换一张图", "bad");
      input.value = "";
      return;
    }
    if (kind === "form") {
      ui.form.photos = [...ui.form.photos, ...additions].slice(0, 6);
      renderOverlay();
    } else if (kind === "receipt") {
      ui.receiptForm.photos = [...(ui.receiptForm.photos || []), ...additions].slice(0, 3);
      renderOverlay();
    } else if (kind === "issue-search" || kind === "receipt-search") {
      const ns = kind === "receipt-search" ? "receiptForm" : "issues";
      const st = pickerState(ns);
      const rerender = function () { if (ns === "issues") render(); else renderOverlay(); };
      const queryUrl = additions[0];
      if (!queryUrl) { notify("未读到搜货图片", "bad"); return; }
      st.imageSearching = true;
      st.itemQuery = "";
      st.itemId = "";
      rerender();
      notify("正在按图搜索…");
      try {
        const hits = await searchItemsByImage(queryUrl, 20);
        st.imageHits = hits;
        st.imageSearching = false;
        if (hits.length) notify("找到 " + hits.length + " 件相似货物（最相似 " + hits[0].score + "%），点一下选中");
        else notify("未找到相似货物，请换图或改用文字搜索", "bad");
        rerender();
      } catch (err) {
        st.imageSearching = false;
        st.imageHits = null;
        notify("按图搜索失败：" + friendlyCloudError(err), "bad");
        rerender();
      }
    } else if (kind === "count") {
      commit((prev) => {
        const current = prev.currentCount;
        if (!current) return prev;
        const index = current.currentIndex ?? 0;
        const items = current.items.map((row, i) =>
          i === index ? { ...row, photos: [...row.photos, ...additions].slice(0, 4) } : row,
        );
        return bump({ ...prev, currentCount: { ...current, items } });
      });
    }
  } catch (err) {
    notify("照片处理失败：" + friendlyCloudError(err), "bad");
  }
  input.value = "";
}

function handleAct(act, el) {
  const d = state.data;
  const id = el.dataset.id;
  const v = el.dataset.v;
  switch (act) {
    case "guest-login":
      state.guest.showGate = true;
      ui.auth.error = "";
      render();
      break;
    case "guest-back":
      state.guest.showGate = false;
      ui.auth.error = "";
      render();
      break;
    case "guest-open":
      state.guest.sel = state.guest.items.find(function (x) { return x.id === id; }) || null;
      state.guest.selIndex = 0;
      render();
      break;
    case "guest-prev":
    case "guest-next": {
      const s = state.guest.sel;
      if (s && s.photos && s.photos.length) {
        const total = s.photos.length;
        state.guest.selIndex = (state.guest.selIndex + (act === "guest-next" ? 1 : total - 1)) % total;
        render();
      }
      break;
    }
    case "guest-thumb":
      if (state.guest.sel) {
        state.guest.selIndex = Math.max(0, parseInt(v || "0", 10) || 0);
        render();
      }
      break;
    case "guest-close":
      state.guest.sel = null;
      render();
      break;
    case "guest-refresh":
      void guestLoad(true);
      break;
    case "tab":
      state.tab = v === "history" ? "count" : v;
      if (v === "history") ui.count.view = "history";
      if (v === "count") ui.count.view = "count";
      render();
      break;
    case "count-view":
      ui.count.view = v === "history" ? "history" : "count";
      if (state.tab === "history") state.tab = "count";
      render();
      break;
    case "sync":
      void doPull(false);
      break;
    case "open-3d":
      open3D();
      break;
    case "close-3d":
      close3D();
      break;
    case "modal-close":
      ui.ledger.editing = null;
      ui.ledger.issuing = null;
      ui.ledger.viewing = null;
      ui.ledger.viewPhotoIndex = 0;
      ui.ledger.receiving = null;
      ui.ledger.confirmDel = null;
      ui.ledger.preview = null;
      ui.issues.pendingDelete = null;
      ui.issues.viewing = null;
      ui.issues.viewPhotoIndex = 0;
      ui.form = null;
      ui.combo = null;
      renderOverlay();
      releaseLayerHistory();
      break;
    case "combo-open": {
      const path = el.getAttribute("data-bind-path") || "";
      const kind = el.getAttribute("data-opts") || "";
      const titleMap = { type: "选择类型", cat: "选择分类", unit: "选择单位", person: "选择责任人", loc: "选择货位" };
      ui.combo = {
        bind: path,
        kind: kind,
        title: titleMap[kind] || el.getAttribute("data-title") || "选择",
        options: comboOptionsFor(kind),
        current: getBindCurrent(path),
      };
      renderOverlay();
      break;
    }
    case "combo-pick": {
      if (!ui.combo || !ui.combo.bind) break;
      setBind(ui.combo.bind, v || "");
      ui.combo = null;
      renderOverlay();
      break;
    }
    case "combo-close":
      ui.combo = null;
      renderOverlay();
      break;
    case "ledger-filter":
      ui.ledger.filter = v;
      render();
      saveRoute();
      break;
    case "ledger-view":
      ui.ledger.view = v === "empty" ? "empty" : "stock";
      render();
      saveRoute();
      break;
    case "ledger-loc":
      ui.ledger.loc = v || "all";
      render();
      break;
    case "export-inventory":
      exportInventory(d).then(() => notify("库存台账已导出")).catch(() => notify("导出失败：需联网加载导出组件", "bad"));
      break;
    case "export-issues":
      exportIssues(d).then(() => notify("领用记录已导出")).catch(() => notify("导出失败：需联网加载导出组件", "bad"));
      break;
    case "export-gain":
      exportVariance(d, ui.history.month, "gain")
        .then((n) => notify(n ? "已导出 " + n + " 条盘盈" : "这个月没有盘盈", n ? "ok" : "info"))
        .catch(() => notify("导出失败：需联网加载导出组件", "bad"));
      break;
    case "export-loss":
      exportVariance(d, ui.history.month, "loss")
        .then((n) => notify(n ? "已导出 " + n + " 条盘亏" : "这个月没有盘亏", n ? "ok" : "info"))
        .catch(() => notify("导出失败：需联网加载导出组件", "bad"));
      break;
    case "export-sessions": {
      const sessions = d.countSessions.filter((s) => ui.history.picked.includes(s.id));
      if (!sessions.length) {
        notify("请先勾选要导出的盘点表", "bad");
        return;
      }
      exportSessions(d, sessions).then(() => notify("已导出 " + sessions.length + " 张盘点表"))
        .catch(() => notify("导出失败：需联网加载导出组件", "bad"));
      break;
    }
    case "item-new":
      openItemDialog(null);
      break;
    case "item-edit": {
      const item = d.items.find((i) => i.id === id);
      ui.ledger.viewing = null;
      if (item) openItemDialog(item);
      break;
    }
    case "item-view":
      if (!d.items.find((i) => i.id === id)) break;
      ui.ledger.viewing = id;
      ui.ledger.viewPhotoIndex = 0;
      renderOverlay();
      break;
    case "item-view-prev":
    case "item-view-next":
    case "item-view-photo": {
      const it = d.items.find((i) => i.id === ui.ledger.viewing);
      const n = it && it.photos ? it.photos.length : 0;
      if (!n) break;
      const cur = ui.ledger.viewPhotoIndex || 0;
      ui.ledger.viewPhotoIndex = act === "item-view-photo" ? Number(el.dataset.i || 0)
        : (cur + (act === "item-view-next" ? 1 : n - 1)) % n;
      renderOverlay();
      break;
    }
    case "item-receive":
      ui.ledger.viewing = null;
      ui.form = null;
      ui.ledger.editing = null;
      openReceiptDialog(id);
      break;
    case "receipt-save":
      receiptSave();
      break;
    case "receipt-open":
      openReceiptDialog(null);
      break;
    case "receipt-photo-remove":
      ui.receiptForm.photos = (ui.receiptForm.photos || []).filter((_, i) => i !== Number(el.dataset.i || 0));
      renderOverlay();
      break;
    case "receipt-new-item": {
      const q = (ui.receiptForm.itemQuery || "").trim();
      ui.ledger.receiving = null;
      openItemDialog(null);
      if (ui.form && q) { ui.form.name = q; renderOverlay(); }
      break;
    }
    case "item-del-cancel":
      ui.ledger.confirmDel = null;
      renderOverlay();
      break;
    case "item-del-confirm": {
      const item = d.items.find((i) => i.id === id);
      ui.ledger.confirmDel = null;
      ui.ledger.viewing = null;
      if (!item) { renderOverlay(); return; }
      commit(bump({ ...d, items: d.items.filter((i) => i.id !== id) }), true);
      renderOverlay();
      releaseLayerHistory();
      notify("已删除「" + item.name + "」，并同步到云端");
      break;
    }
    case "item-save":
      itemSave();
      break;
    case "item-issue":
      ui.ledger.viewing = null;
      openIssueDialog(id);
      break;
    case "issue-card-save":
      issueCardSave();
      break;
    case "item-cat":
      commit(bump({
        ...d,
        items: d.items.map((i) =>
          i.id === id ? { ...i, category: el.value, updatedAt: new Date().toISOString() } : i,
        ),
      }));
      notify("分类已更新");
      break;
    case "item-del": {
      const item = d.items.find((i) => i.id === id);
      if (!item) return;
      /* 二次确认：应用内确认层，不直接删 */
      ui.ledger.confirmDel = id;
      renderOverlay();
      break;
    }
    case "photo-preview": {
      const target = d.items.find((i) => i.id === id);
      if (!target || !target.photos.length) {
        notify("这件存货还没有照片", "info");
        return;
      }
      ui.ledger.preview = target.photos;
      ui.ledger.previewIndex = Number(el.dataset.i || 0);
      renderOverlay();
      break;
    }
    case "lb-dot":
      ui.ledger.previewIndex = Number(el.dataset.i || 0);
      renderOverlay();
      break;
    case "lb-prev":
    case "lb-next": {
      const n = (ui.ledger.preview || []).length;
      if (n) ui.ledger.previewIndex = ((ui.ledger.previewIndex || 0) + (act === "lb-next" ? 1 : n - 1)) % n;
      renderOverlay();
      break;
    }
    case "item-view-zoom": {
      const it = d.items.find((i) => i.id === ui.ledger.viewing);
      if (!it || !it.photos.length) break;
      ui.ledger.preview = it.photos.slice();
      ui.ledger.previewIndex = ui.ledger.viewPhotoIndex || 0;
      renderOverlay();
      break;
    }
    case "issues-view-zoom": {
      const it = d.items.find((i) => i.id === ui.issues.viewing);
      if (!it || !it.photos.length) break;
      ui.ledger.preview = it.photos.slice();
      ui.ledger.previewIndex = ui.issues.viewPhotoIndex || 0;
      renderOverlay();
      break;
    }
    case "form-photo-cover":
      if (ui.form) {
        const i = Number(el.dataset.i || 0);
        const ph = ui.form.photos.slice();
        const [x] = ph.splice(i, 1);
        if (x) ph.unshift(x);
        ui.form.photos = ph;
        renderOverlay();
        notify("已设为封面");
      }
      break;
    case "lb-close":
      ui.ledger.preview = null;
      renderOverlay();
      break;
    case "form-stock-add":
      if (ui.form) { ui.form.stocks = ui.form.stocks.concat([{ loc: "", qty: 0 }]); renderStockRows(); }
      break;
    case "form-stock-del":
      if (ui.form && ui.form.stocks.length > 1) {
        ui.form.stocks.splice(Math.max(0, parseInt(el.dataset.i, 10) || 0), 1);
        renderStockRows();
      }
      break;
    case "photo-pick": {
      const tid = el.getAttribute("data-photo-target") || "";
      const inp = tid ? document.getElementById(tid) : null;
      if (!inp) { notify("找不到文件选择器，请刷新后重试", "bad"); break; }
      try { inp.value = ""; } catch (e) { /* ignore */ }
      try { inp.click(); } catch (err) {
        notify("无法打开相册/相机，请检查浏览器权限", "bad");
      }
      break;
    }
    case "unit-forget": {
      const name = (el.dataset.v || v || "").trim();
      if (!name) break;
      if (isBuiltinUnit(name)) { notify("系统默认单位不可删除", "bad"); break; }
      const res = forgetCustomUnit(name);
      if (!res.ok) { notify("无法删除该单位", "bad"); break; }
      if (ui.combo && ui.combo.kind === "unit") {
        ui.combo.options = comboOptionsFor("unit");
      }
      const tip = res.used > 0
        ? ("已从名单删除「" + name + "」，仍有 " + res.used + " 件物料使用该单位（物料文字保留）")
        : ("已从名单删除单位「" + name + "」");
      notify(tip);
      if (state.tab === "settings") render();
      else renderOverlay();
      break;
    }
    case "form-photo-del":
    case "form-photo-remove":
      if (ui.form) {
        ui.form.photos = ui.form.photos.filter((_, i) => i !== Number(el.dataset.i || 0));
        renderOverlay();
      }
      break;
    case "issues-view-item":
      ui.issues.viewing = id;
      ui.issues.viewPhotoIndex = 0;
      renderOverlay();
      break;
    case "issues-view-prev": {
      const it = state.data.items.find(function (x) { return x.id === ui.issues.viewing; });
      const n = it && it.photos ? it.photos.length : 0;
      if (n) ui.issues.viewPhotoIndex = (ui.issues.viewPhotoIndex + n - 1) % n;
      renderOverlay();
      break;
    }
    case "issues-view-next": {
      const it = state.data.items.find(function (x) { return x.id === ui.issues.viewing; });
      const n = it && it.photos ? it.photos.length : 0;
      if (n) ui.issues.viewPhotoIndex = (ui.issues.viewPhotoIndex + 1) % n;
      renderOverlay();
      break;
    }
    case "issues-view-photo":
      ui.issues.viewPhotoIndex = Math.max(0, parseInt(el.dataset.i || "0", 10) || 0);
      renderOverlay();
      break;
    case "issues-pick-item":
      ui.issues.itemId = id;
      ui.issues.loc = "";
      ui.issues.viewing = null;
      ui.issues.viewPhotoIndex = 0;
      renderOverlay();
      releaseLayerHistory();
      render();
      notify("已选用该货物，请填写领用数量");
      break;
    case "pick-item": {
      const ns = el.dataset.ns === "receiptForm" ? "receiptForm" : "issues";
      const st = pickerState(ns);
      const it = d.items.find((i) => i.id === id);
      if (!it) break;
      st.itemId = id;
      st.itemQuery = "";
      st.imageHits = null;
      st.imageSearching = false;
      if (ns === "issues") { ui.issues.loc = ""; render(); }
      else {
        const stk = itemStocks(it).find((x) => x.loc);
        if (!ui.receiptForm.loc) ui.receiptForm.loc = stk ? stk.loc : canonLocText(it.location || "");
        renderOverlay();
      }
      break;
    }
    case "pick-clear": {
      const ns = el.dataset.ns === "receiptForm" ? "receiptForm" : "issues";
      const st = pickerState(ns);
      st.itemId = "";
      st.itemQuery = "";
      st.imageHits = null;
      if (ns === "issues") { ui.issues.loc = ""; render(); } else { ui.receiptForm.loc = ""; renderOverlay(); }
      const inp = document.querySelector('[data-bind="' + ns + '.itemQuery"]');
      if (inp) inp.focus();
      break;
    }
    case "pick-clear-image": {
      const ns = el.dataset.ns === "receiptForm" ? "receiptForm" : "issues";
      pickerState(ns).imageHits = null;
      pickerState(ns).imageSearching = false;
      if (ns === "issues") render(); else renderOverlay();
      break;
    }
    case "issues-clear-image-search":
      ui.issues.imageHits = null;
      ui.issues.imageSearching = false;
      render();
      break;
    case "issues-submit":
      issuesSubmit();
      break;
    case "issue-del-open": {
      const issue = d.issues.find((i) => i.id === id);
      if (issue) {
        ui.issues.pendingDelete = issue;
        renderOverlay();
      }
      break;
    }
    case "issue-del-restore": {
      const issue = ui.issues.pendingDelete;
      ui.issues.pendingDelete = null;
      commit((prev) => withoutIssue(prev, issue, true), true);
      notify("已删除，数量已加回");
      break;
    }
    case "issue-del-purge": {
      const issue = ui.issues.pendingDelete;
      ui.issues.pendingDelete = null;
      commit((prev) => withoutIssue(prev, issue, false), true);
      notify("已删除记录，数量未加回");
      break;
    }
    case "count-scope":
      ui.count.scopeKind = v;
      if (v === "loc") ui.count.scopeValue = locationOptions(d)[0] ?? "";
      else if (v === "cat") ui.count.scopeValue = d.categories[0] ? d.categories[0].id : "";
      else ui.count.scopeValue = "";
      render();
      break;
    case "count-scope-value":
      ui.count.scopeValue = el.value;
      render();
      break;
    case "count-reason":
      ui.count.card.reason = v;
      render();
      break;
    case "count-photo-remove":
      commit((prev) => {
        const current = prev.currentCount;
        if (!current) return prev;
        const index = current.currentIndex ?? 0;
        const items = current.items.map((row, i) =>
          i === index ? { ...row, photos: row.photos.filter((_, p) => p !== Number(el.dataset.i || 0)) } : row,
        );
        return bump({ ...prev, currentCount: { ...current, items } });
      });
      break;
    case "count-start": {
      const who = ui.count.counter.trim();
      if (!who) {
        notify("请填写盘点人", "bad");
        return;
      }
      const scoped = scopedItems(d);
      if (!scoped.length) {
        notify("这个范围没有存货", "bad");
        return;
      }
      const activeScope =
        ui.count.scopeKind === "all"
          ? "all"
          : ui.count.scopeKind === "cat"
            ? ui.count.scopeValue || (d.categories[0] ? d.categories[0].id : "all")
            : "loc::" + ui.count.scopeValue;
      commit((prev) => buildCountSession(prev, who, activeScope, scoped));
      ui.count.cardFor = null;
      notify("已开始，共 " + scoped.length + " 项，按货位往下走");
      break;
    }
    case "count-prev": {
      const session = d.currentCount;
      if (!session) return;
      const idx = session.currentIndex ?? 0;
      const actual = ui.count.card.actual;
      const n = Number(actual);
      const valid = actual !== "" && !Number.isNaN(n) && n >= 0;
      commit((prev) => countSaveLine(prev, idx - 1, n, ui.count.card.reason, valid, valid));
      break;
    }
    case "count-next": {
      const session = d.currentCount;
      if (!session) return;
      const idx = session.currentIndex ?? 0;
      const actual = ui.count.card.actual;
      const reason = ui.count.card.reason;
      const n = Number(actual);
      const valid = actual !== "" && !Number.isNaN(n) && n >= 0;
      if (idx >= session.items.length - 1) {
        const preview = session.items.map((line, i) => (i !== idx || !valid) ? line : { ...line, counted: true });
        const open = preview.filter((line) => !line.counted).length;
        if (open && !window.confirm("还有 " + open + " 项未盘，确定结束？")) return;
        const next = countFinishApply(d, n, reason, valid);
        if (next) {
          commit(next, true);
          notify("盘点已完成，数量已按实盘更新");
        }
      } else {
        if (!valid) {
          notify("请填写实盘数量", "bad");
          return;
        }
        commit((prev) => countSaveLine(prev, idx + 1, n, reason, true, true));
      }
      break;
    }
    case "count-skip": {
      const session = d.currentCount;
      if (!session) return;
      const idx = session.currentIndex ?? 0;
      const actual = ui.count.card.actual;
      const n = Number(actual);
      const valid = actual !== "" && !Number.isNaN(n) && n >= 0;
      if (idx >= session.items.length - 1) {
        const other = session.items.findIndex((item, i) => i !== idx && !item.counted);
        if (other < 0) {
          notify("没有可跳过的下一项", "info");
          return;
        }
        commit((prev) => countSaveLine(prev, other, n, ui.count.card.reason, false, valid));
        return;
      }
      commit((prev) => countSaveLine(prev, idx + 1, n, ui.count.card.reason, false, valid));
      break;
    }
    case "count-abort":
      if (!window.confirm("放弃本次未完成的盘点？已填数量不会入账。")) return;
      commit((prev) => bump({ ...prev, currentCount: null }), true);
      ui.count.cardFor = null;
      notify("已放弃这次盘点");
      break;
    case "hist-pick":
      ui.history.picked = ui.history.picked.includes(id)
        ? ui.history.picked.filter((x) => x !== id)
        : [...ui.history.picked, id];
      render();
      break;
    case "hist-toggle":
      ui.history.open = ui.history.open === id ? null : id;
      render();
      break;
    case "hist-del":
      if (!window.confirm("删除这张历史盘点表？库存数量不会回滚。")) return;
      commit(bump({ ...d, countSessions: d.countSessions.filter((s) => s.id !== id) }), true);
      ui.history.picked = ui.history.picked.filter((x) => x !== id);
      notify("盘点表已删除");
      break;
    case "auth-toggle":
      ui.auth.mode = ui.auth.mode === "login" ? "register" : "login";
      ui.auth.error = "";
      render();
      break;
    case "auth-submit":
      if (!state.authBusy) void handleAuthSubmit();
      break;
    case "logout":
      clearRoute();
      routeReady = false;
      void handleLogout();
      break;
    case "settings-pull":
      void doPull(false);
      break;
    case "backup-export":
      doBackup();
      break;
    case "migrate-open":
      migrateOpen();
      break;
    case "migrate-close":
      migrateClose();
      break;
    case "migrate-start":
      if (!migrateState.running) void migrateStart();
      break;
    case "cat-add": {
      const name = ui.settings.cat.trim();
      if (!name) return;
      commit(bump({ ...d, categories: [...d.categories, { id: newId("cat"), name }] }), true);
      ui.settings.cat = "";
      break;
    }
    case "cat-edit":
      ui.settings.renameCat = { id: id, name: (d.categories.find((c) => c.id === id) || { name: "" }).name };
      render();
      break;
    case "cat-rename": {
      const r = ui.settings.renameCat;
      if (r && r.name.trim()) {
        commit(bump({
          ...d,
          categories: d.categories.map((c) => (c.id === id ? { ...c, name: r.name.trim() } : c)),
        }), true);
      }
      ui.settings.renameCat = null;
      break;
    }
    case "cat-del":
      if (d.items.some((i) => i.category === id)) {
        notify("这个分类下还有存货，请先改分类", "bad");
        return;
      }
      commit(bump({ ...d, categories: d.categories.filter((c) => c.id !== id) }), true);
      break;
    case "loc-add": {
      const name = ui.settings.loc.trim();
      if (!name) return;
      commit(bump({ ...d, locations: [...d.locations, { id: newId("loc"), name }] }), true);
      ui.settings.loc = "";
      break;
    }
    case "loc-edit":
      ui.settings.renameLoc = { id: id, name: (d.locations.find((l) => l.id === id) || { name: "" }).name };
      render();
      break;
    case "loc-rename": {
      const r = ui.settings.renameLoc;
      const prev = (d.locations.find((l) => l.id === id) || {}).name;
      if (r && r.name.trim()) {
        commit(bump({
          ...d,
          locations: d.locations.map((l) => (l.id === id ? { ...l, name: r.name.trim() } : l)),
          items: d.items.map((i) => (prev && i.location === prev ? { ...i, location: r.name.trim() } : i)),
        }), true);
      }
      ui.settings.renameLoc = null;
      break;
    }
    case "loc-del": {
      const name = (d.locations.find((l) => l.id === id) || {}).name;
      if (name && d.items.some((i) => i.location === name)) {
        notify("还有存货使用这个货位", "bad");
        return;
      }
      commit(bump({ ...d, locations: d.locations.filter((l) => l.id !== id) }), true);
      break;
    }
    case "person-add": {
      const name = ui.settings.person.trim();
      if (!name || d.persons.includes(name)) return;
      commit(bump({ ...d, persons: [...d.persons, name] }), true);
      ui.settings.person = "";
      break;
    }
    case "person-del":
      commit(bump({ ...d, persons: d.persons.filter((p) => p !== v) }), true);
      break;
    default:
      break;
  }
}

/* ---------- 启动 ---------- */

function gateHTML() {
  const isLogin = ui.auth.mode === "login";
  const busy = state.authBusy;
  return '<main class="gate">' +
    '<div class="gate-card">' +
      '<div class="gate-brand">' +
        '<span class="brand-mark" aria-hidden="true">WH</span>' +
        '<span class="brand-text"><b>' + esc(APP_TITLE) + '</b><i>WAREHOUSE OPS</i></span>' +
      "</div>" +
      '<div class="gate-tabs" role="tablist">' +
        '<button type="button" class="gate-tab' + (isLogin ? " active" : "") + '" data-act="auth-toggle" data-v="login">登录</button>' +
        '<button type="button" class="gate-tab' + (!isLogin ? " active" : "") + '" data-act="auth-toggle" data-v="register">注册</button>' +
      "</div>" +
      '<label class="field">邮箱<div class="ctl"><input class="input" type="email" data-bind="auth.email" value="' + esc(ui.auth.email) + '" placeholder="you@example.com" autocomplete="email"></div></label>' +
      '<label class="field">密码<div class="ctl"><input class="input" type="password" data-bind="auth.password" value="' + esc(ui.auth.password) + '" placeholder="至少 6 位" autocomplete="' + (isLogin ? "current-password" : "new-password") + '"></div></label>' +
      (ui.auth.error ? '<p class="gate-error">' + esc(ui.auth.error) + "</p>" : "") +
      '<button type="button" class="btn btn-primary btn-block gate-submit" data-act="auth-submit"' + (busy ? " disabled" : "") + ">" +
        (busy ? "处理中…" : isLogin ? "登 录" : "注册并登录") +
      "</button>" +
      '<p class="gate-back"><button type="button" class="glink" data-act="guest-back">← 返回访客浏览</button></p>' +
      '<p class="gate-hint">数据保存在云数据库（经本站安全通道同步），按账号隔离；多台设备登录同一账号即可共享同一份台账。</p>' +
    "</div>" +
  "</main>";
}

async function handleAuthSubmit() {
  const email = ui.auth.email.trim();
  const password = ui.auth.password;
  ui.auth.error = "";
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    ui.auth.error = "请输入正确的邮箱地址";
    render();
    return;
  }
  if (password.length < 6) {
    ui.auth.error = "密码至少 6 位";
    render();
    return;
  }
  state.authBusy = true;
  render();
  const res = ui.auth.mode === "login"
    ? await authSignIn(email, password)
    : await authSignUp(email, password);
  state.authBusy = false;
  if (res.error) {
    ui.auth.error = res.error;
    render();
    return;
  }
  if (res.needConfirm) {
    ui.auth.mode = "login";
    ui.auth.password = "";
    ui.auth.error = "注册成功，请先到邮箱完成验证再登录";
    render();
    return;
  }
  ui.auth.password = "";
}

async function handleLogout() {
  await authSignOut();
}

async function enterApp(user) {
  state.user = user;
  state.authed = true;
  state.ready = true;
  state.syncLabel = "加载中…";
  restoreRouteEarly();
  render();
  await refreshFromCloud();
  if (state.syncLabel !== "加载失败") {
    state.syncLabel = "已同步";
    await maybeAutoMigrate();
    ensureAisleLocations();
  }
  restoreRouteFull();
  render();
  /* 刷新前停在弹层历史项上、但弹层已不在：退掉那一格，返回键行为保持一致 */
  releaseLayerHistory();
  void hydratePhotos();
}

function exitApp() {
  state.user = null;
  state.authed = false;
  shadow = null;
  state.data = defaultData();
  ui.auth.password = "";
  state.syncLabel = "本地";
  state.guest.showGate = false;
  state.guest.sel = null;
  if (!state.guest.loaded && !state.guest.loading && Date.now() - (state.guest.lastTry || 0) > 10000) void guestLoad();
  render();
}

async function boot() {
  if (!BACKEND_CONFIGURED) {
    state.ready = true;
    state.guest.err = "Backend not configured yet: edit assets/js/config.js with your own Supabase URL and anon key, then reload. See README.";
    state.guest.loaded = true;
    render();
    return;
  }
  let session = null;
  try {
    const res = await getSb().auth.getSession();
    session = res.data && res.data.session ? res.data.session : null;
  } catch {
    /* ignore */
  }
  if (session && session.user) {
    await enterApp(session.user);
  } else {
    state.ready = true;
    render();
  }
  getSb().auth.onAuthStateChange(function (event, s) {
    if (event === "SIGNED_IN" && s && s.user && (!state.user || state.user.id !== s.user.id)) {
      void enterApp(s.user);
    } else if (event === "SIGNED_OUT" && state.authed) {
      exitApp();
    }
  });
  document.addEventListener("visibilitychange", onShow);
  window.addEventListener("focus", onShow);
}

/* ---------- 访客只读视图 ---------- */

function guestLoad(force) {
  if (state.authed || state.guest.showGate) return;
  const g = state.guest;
  if (g.loading && !force) return;
  g.loading = true;
  g.lastTry = Date.now();
  if (force) render();
  try {
    const sb = getSb();
    Promise.all([
      sb.from("wh_categories").select("id,name").order("id"),
      sb.from("wh_locations").select("id,name").order("id"),
      sb.from("wh_persons").select("name").order("name"),
      sb.from("wh_items").select("*").order("name"),
    ]).then(function (res) {
      let bad = null;
      for (const r of res) if (r.error) bad = r.error;
      if (bad) throw bad;
      g.categories = res[0].data.map(function (c) { return c.name; });
      g.locations = res[1].data.map(function (l) { return l.name; });
      g.persons = res[2].data.map(function (p) { return p.name; });
      g.items = res[3].data.map(function (it) {
        return { id: it.id, name: it.name, code: it.code, category: it.category,
          type: it.type, location: it.location, qty: it.qty, unit: it.unit,
          responsible: it.responsible, remark: it.remark, photos: it.photos || [],
          updatedAt: it.updated_at };
      });
      g.err = "";
      g.loaded = true;
    }).catch(function () {
      g.err = "库房信息暂时无法读取，请稍后重试";
    }).then(function () {
      g.loading = false;
      if (!state.authed) { render(); void hydratePhotos(); }
    });
  } catch (e) {
    g.loading = false;
    g.err = "库房信息暂时无法读取，请稍后重试";
  }
}

function guestStockRows(it) {
  const rows = itemStocks(it).filter((x) => x.loc || Number(x.qty) > 0);
  if (rows.length <= 1) return "";
  return rows.map((x) =>
    '<div class="gstock-row"><span class="gstock-loc">' + esc(x.loc || "未填货位") + "</span>" +
    '<span class="gstock-qty">' + (Number(x.qty) || 0) + " " + esc(it.unit || "个") + "</span></div>",
  ).join("");
}
function stockRowsText(it) {
  const rows = itemStocks(it).filter((x) => x.loc);
  if (!rows.length) return "";
  if (rows.length === 1) return rows[0].loc + " ×" + (Number(rows[0].qty) || 0);
  return "分放 " + rows.length + " 处 · " + rows.map((x) => x.loc + "×" + (Number(x.qty) || 0)).join(" ");
}
function guestFiltered() {
  const q = state.guest.q.trim().toLowerCase();
  if (!q) return state.guest.items;
  return state.guest.items.filter(function (it) {
    return (it.name || "").toLowerCase().indexOf(q) >= 0
      || (it.code || "").toLowerCase().indexOf(q) >= 0
      || (it.category || "").toLowerCase().indexOf(q) >= 0
      || locQueryMatches(it, q);
  });
}

function guestCardsHTML(items) {
  if (!items.length) return "";
  return items.map(function (it) {
    let photo;
    if (it.photos && it.photos.length) {
      photo = photoImg(it.photos[0], "gimg");
      if (it.photos.length > 1) {
        photo += '<span class="gimg-badge"><svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true"><rect x="1" y="1" width="4.5" height="4.5" rx="1" fill="#fff"/><rect x="6.5" y="1" width="4.5" height="4.5" rx="1" fill="#fff" opacity=".55"/><rect x="1" y="6.5" width="4.5" height="4.5" rx="1" fill="#fff" opacity=".55"/><rect x="6.5" y="6.5" width="4.5" height="4.5" rx="1" fill="#fff" opacity=".55"/></svg>' + it.photos.length + "</span>";
      }
    } else {
      photo = '<div class="gimg gimg-empty" aria-hidden="true">无图</div>';
    }
    return '<article class="gcard" role="button" tabindex="0" data-act="guest-open" data-id="' + esc(it.id) + '">' +
      '<div class="gcard-photo">' + photo + "</div>" +
      '<div class="gcard-body">' +
        "<h3>" + esc(it.name || "未命名物料") + "</h3>" +
        '<p class="gcard-code">' + esc(it.code || "—") + "</p>" +
        '<p class="gcard-meta">' +
          esc(stockRowsText(it) || it.category || "未分类") +
        "</p>" +
        '<p class="gcard-qty"><b>' + (it.qty || 0) + "</b><span>" + esc(it.unit || "个") + "</span></p>" +
      "</div>" +
    "</article>";
  }).join("");
}

function guestDetailHTML(it) {
  const photos = (it.photos && it.photos.length) ? it.photos : [];
  const n = photos.length;
  let idx = state.guest.selIndex || 0;
  if (idx >= n) idx = 0;
  let photo;
  if (n > 1) {
    photo = '<div class="gcarousel">' +
      photoImg(photos[idx], "gmodal-img") +
      '<span class="gcar-count">' + (idx + 1) + " / " + n + "</span>" +
      '<button type="button" class="gcar-arrow left" data-act="guest-prev" aria-label="上一张">\u2039</button>' +
      '<button type="button" class="gcar-arrow right" data-act="guest-next" aria-label="下一张">\u203a</button>' +
      "</div>" +
      '<div class="gcar-strip">' + photos.map(function (p, i) {
        return '<button type="button" class="gcar-thumb' + (i === idx ? " on" : "") + '" data-act="guest-thumb" data-v="' + i + '" aria-label="第 ' + (i + 1) + ' 张">' + photoImg(p, "gcar-thumb-img") + "</button>";
      }).join("") + "</div>";
  } else if (n === 1) {
    photo = '<div class="gcarousel">' + photoImg(photos[0], "gmodal-img") + "</div>";
  } else {
    photo = '<div class="gcarousel"><div class="gmodal-img gimg-empty">无图</div></div>';
  }
  const row = function (k, v) {
    return v ? "<div><dt>" + esc(k) + "</dt><dd>" + esc(v) + "</dd></div>" : "";
  };
  const upd = it.updatedAt ? new Date(it.updatedAt).toLocaleString("zh-CN", { hour12: false }) : "";
  return '<div class="gmodal" data-act="guest-close">' +
    '<div class="gmodal-card" role="dialog" aria-modal="true" data-no-act>' +
      '<button type="button" class="gmodal-x" data-act="guest-close" aria-label="关闭">×</button>' +
      photo +
      "<h2>" + esc(it.name || "未命名物料") + "</h2>" +
      '<p class="gcard-code">编号 ' + esc(it.code || "—") + "</p>" +
      '<dl class="gmodal-meta">' +
        row("分类", it.category) + row("货位", it.location) +
        row("责任人", it.responsible) + row("备注", it.remark) + row("更新时间", upd) +
      "</dl>" +
      (stockRowsText(it)
        ? '<div class="gmodal-stocks"><p class="gmodal-stocks-title">货位分布</p>' +
          guestStockRows(it) +
        "</div>"
        : "") +
      '<p class="gmodal-qty">当前库存 <b>' + (it.qty || 0) + "</b> " + esc(it.unit || "个") + "</p>" +
      '<p class="gmodal-note">访客只读视图 · 如需修改请联系管理员</p>' +
    "</div>" +
  "</div>";
}

function guestHTML() {
  const g = state.guest;
  const shown = guestFiltered();
  const totalQty = g.items.reduce(function (s, x) { return s + (x.qty || 0); }, 0);
  const listBody = g.loaded
    ? (shown.length
        ? '<div class="guest-grid">' + guestCardsHTML(shown) + "</div>"
        : '<div class="empty">' + (g.q.trim() ? "没有匹配「" + esc(g.q.trim()) + "」的物料" : "暂无物料数据") + "</div>")
    : "";
  return '<header class="head">' +
    '<div class="head-inner">' +
      '<div class="brand">' +
        '<span class="brand-mark" aria-hidden="true">WH</span>' +
        '<span class="brand-text" translate="no"><b>' + esc(APP_TITLE) + "</b><i>访客浏览 · 只读</i></span>" +
      "</div>" +
      '<div class="head-side">' +
        '<button type="button" class="ghost-btn" data-act="open-3d" aria-label="3D 总览">' + icon("cube") + "<span>3D 总览</span></button>" +
        '<button type="button" class="gbtn" data-act="guest-login">管理员登录</button>' +
      "</div>" +
    "</div>" +
    '<p class="guest-ro" role="status">访客只读 · 库存不可改 · 需出入库请管理员登录</p>' +
  "</header>" +
  '<main class="guest-wrap">' +
    '<section class="guest-stats">' +
      '<div class="gstat"><b>' + g.items.length + "</b><span>物料种类</span></div>" +
      '<div class="gstat"><b>' + totalQty + "</b><span>库存总数</span></div>" +
      '<div class="gstat"><b>' + g.persons.length + "</b><span>管理责任人</span></div>" +
    "</section>" +
    '<div class="guest-search">' +
      '<input class="input" type="search" data-bind="guest.q" value="' + esc(g.q) + '" placeholder="搜索名称 / 编号 / 分类 / 货位">' +
      '<button type="button" class="gbtn gbtn-ghost" data-act="guest-refresh"' + (g.loading ? " disabled" : "") + ">" + (g.loading && g.loaded ? "刷新中…" : "刷新") + "</button>" +
    "</div>" +
    (g.err ? '<p class="guest-err">' + esc(g.err) + "</p>" : "") +
    '<p class="guest-count">' + (g.loaded ? "共 " + shown.length + " 项" : "正在加载库存信息…") + "</p>" +
    listBody +
    '<footer class="guest-foot">访客只读浏览 · 数据由管理员维护 · ' + esc(APP_TITLE) + "</footer>" +
  "</main>" +
  (g.sel ? guestDetailHTML(g.sel) : "");
}

function applyGuestFilter() {
  const grid = document.querySelector(".guest-grid");
  const cnt = document.querySelector(".guest-count");
  const shown = guestFiltered();
  if (cnt) cnt.textContent = g_loaded_count_text();
  if (grid) {
    grid.innerHTML = guestCardsHTML(shown);
    void hydratePhotos();
  }
}

function g_loaded_count_text() {
  return "共 " + guestFiltered().length + " 项";
}


/** 幂等：把默认过道货位并入 settings.locations（按 name 去重） */
function ensureAisleLocations() {
  const d = state.data;
  if (!d || !Array.isArray(d.locations)) return;
  const names = new Set(d.locations.map(function (l) { return l.name; }));
  const ids = new Set(d.locations.map(function (l) { return String(l.id); }));
  let added = false;
  const next = d.locations.slice();
  DEFAULT_AISLE_LOCATIONS.forEach(function (a) {
    if (names.has(a.name)) return;
    let id = a.id;
    if (ids.has(id)) id = newId("loc");
    next.push({ id: id, name: a.name });
    names.add(a.name);
    ids.add(id);
    added = true;
  });
  if (added) commit(bump({ ...d, locations: next }), true);
}

function openItemDialogAtLocation(locName) {
  openItemDialog(null);
  if (!ui.form) return;
  const name = String(locName || "").trim();
  if (!name) return;
  ui.form.location = name;
  ui.form.stocks = [{ loc: name, qty: 0 }];
  renderOverlay();
}

function applyAisleLocationSelect(locName, aisleLabel) {
  const name = String(locName || "").trim();
  if (!name) return;
  /* 点过道：只提示 + 记住货位筛选；不关 3D、不弹新增 */
  if (state.authed && state.user) {
    ensureAisleLocations();
    ui.ledger.loc = name;
    notify((aisleLabel || name) + " · 已选过道（关闭 3D 后可在台账筛选/新增）", "info");
  } else {
    notify((aisleLabel || name) + " · 过道可存物料（登录后可登记）", "info");
  }
}

/* ================= 3D 总览（iframe 嵌入 3d/index.html，经 postMessage 通信） ================= */
let view3d = null; // { box, frame }
let _ht3dPrefetchStarted = false;

/** 空闲时预取 3d 入口与 hashed chunk，缩短首次打开等待 */
function prefetch3DAssets() {
  if (_ht3dPrefetchStarted) return;
  if (typeof fetch !== "function" || typeof document === "undefined") return;
  _ht3dPrefetchStarted = true;
  const add = function (href, as) {
    if (!href) return;
    try {
      const abs = new URL(href, window.location.href).href;
      if (document.querySelector('link[data-ht3d="' + abs + '"]')) return;
      const link = document.createElement("link");
      link.rel = as === "script" ? "modulepreload" : "preload";
      if (as) link.as = as;
      link.href = abs;
      link.setAttribute("data-ht3d", abs);
      document.head.appendChild(link);
    } catch (err) { /* ignore */ }
  };
  fetch("3d/index.html", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.text() : Promise.reject(); })
    .then(function (html) {
      add("3d/index.html", "document");
      const css = html.match(/href=["'](\.\/?assets\/[^"']+\.css)["']/);
      if (css) add("3d/" + css[1].replace(/^\.\//, ""), "style");
      const scripts = [];
      const reJs = /(?:src|href)=["'](\.\/?assets\/[^"']+\.js)["']/g;
      let m;
      while ((m = reJs.exec(html))) scripts.push(m[1]);
      scripts.forEach(function (rel) {
        add("3d/" + rel.replace(/^\.\//, ""), "script");
      });
      const entry = scripts[0];
      if (!entry) return null;
      return fetch("3d/" + entry.replace(/^\.\//, ""), { credentials: "same-origin" }).then(function (r) {
        return r.ok ? r.text() : "";
      });
    })
    .then(function (jsText) {
      if (!jsText) return;
      const reImp = /from\s*["'](\.?\.?\/[^"']+\.js)["']/g;
      let m;
      while ((m = reImp.exec(jsText))) {
        let rel = m[1];
        if (rel.indexOf("./") === 0 || rel.indexOf("../") === 0) {
          // entry lives in 3d/assets/ — resolve sibling chunks
          add("3d/assets/" + rel.replace(/^\.\//, ""), "script");
        }
      }
      const reDyn = /import\(["'](\.?\.?\/[^"']+\.js)["']\)/g;
      while ((m = reDyn.exec(jsText))) {
        const rel = m[1].replace(/^\.\//, "");
        add("3d/assets/" + rel, "script");
      }
    })
    .catch(function () { _ht3dPrefetchStarted = false; });
}

function open3D() {
  if (view3d) return;
  prefetch3DAssets();
  const box = document.createElement("div");
  box.id = "view3d";
  box.className = "view3d";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "3D 总览");
  box.innerHTML =
    '<div class="view3d-bar"><b>3D 总览</b>' +
    '<button type="button" class="ghost-btn" data-act="close-3d" aria-label="关闭 3D 总览">关闭</button></div>' +
    '<div class="view3d-stage">' +
    '<div class="view3d-loading" data-role="view3d-loading">厂区加载中…</div>' +
    '</div>';
  const stage = box.querySelector(".view3d-stage");
  const loading = box.querySelector('[data-role="view3d-loading"]');
  const frame = document.createElement("iframe");
  frame.className = "view3d-frame";
  frame.title = "3D 总览";
  frame.src = "3d/index.html?parentOrigin=" + encodeURIComponent(window.location.origin);
  const hideLoading = function () {
    if (loading) loading.hidden = true;
  };
  frame.addEventListener("load", hideLoading);
  // 兜底：极慢网络也不永久挡交互（iframe 内仍可点）
  setTimeout(hideLoading, 8000);
  stage.appendChild(frame);
  document.body.appendChild(box);
  view3d = { box: box, frame: frame };
  ensureLayerHistory();
}

function close3D() {
  if (!view3d) return;
  if (view3d.box.parentNode) view3d.box.parentNode.removeChild(view3d.box);
  view3d = null;
  releaseLayerHistory();
}

/** 某货位里的物料（管理员用台账数据，访客用只读数据） */
function slotItemsFor(code) {
  const src = state.authed && state.data ? state.data.items : (state.guest && state.guest.items) || [];
  const out = [];
  src.forEach((it) => {
    itemStocks(it).forEach((s) => {
      if (s.loc === code) out.push({ name: it.name || "", code: it.code || "", qty: Number(s.qty) || 0, unit: unitOf(it.unit) });
    });
  });
  return out.slice(0, 60);
}

/** 单货架视图概况：某货架（A-D）各货位的物料种数/数量合计；只含有物料的货位，缺省即空。
 *  与 slotItemsFor 同源同口径（同一 itemStocks 行）。 */
function shelfSlotSummary(shelfId) {
  const sid = String(shelfId || "").trim().toUpperCase();
  if (!SLOT_SHELVES[sid]) return null;
  const src = state.authed && state.data ? state.data.items : (state.guest && state.guest.items) || [];
  const out = {};
  src.forEach((it) => {
    itemStocks(it).forEach((s) => {
      const info = parseSlot(s.loc);
      if (!info || info.shelf !== sid || info.code !== s.loc) return;
      const cur = out[info.code] || (out[info.code] = { n: 0, qty: 0 });
      cur.n += 1;
      cur.qty += Number(s.qty) || 0;
    });
  });
  return out;
}

function post3D(type, payload) {
  try {
    view3d.frame.contentWindow.postMessage({ source: "warehouse-pwa", type: type, payload: payload }, window.location.origin);
  } catch (err) { /* iframe 未就绪时忽略 */ }
}

function on3DMessage(e) {
  if (!view3d) return;
  if (e.origin !== window.location.origin) return;
  if (e.source !== view3d.frame.contentWindow) return;
  const d = e.data;
  if (!d || typeof d !== "object" || d.source !== "warehouse-3d") return;
  const p = d.payload || {};
  if (d.type === "SELECT_SHELF") {
    const n = p.shelfName || p.shelfId;
    if (n) notify(String(n).indexOf("货架") === 0 ? String(n) : "货架 " + n, "info");
  } else if (d.type === "SELECT_ZONE") {
    const n = p.zoneName || p.zoneId;
    if (n) notify(String(n), "info");
  } else if (d.type === "SELECT_AISLE") {
    const loc = p.locationKey || p.aisleName || p.aisleId;
    applyAisleLocationSelect(loc, p.aisleName || loc);
  } else if (d.type === "SELECT_SLOT") {
    const info = parseSlot(p.slot);
    if (!info) return;
    const items = slotItemsFor(info.code);
    notify("货位 " + info.code + " · " + (items.length ? items.length + " 种物料" : "暂无物料"), "info");
    post3D("SLOT_ITEMS", { slot: info.code, items: items });
  } else if (d.type === "REQUEST_SHELF_SLOTS") {
    /* 单货架视图：回传该货架各货位概况，不 toast、不关 3D */
    const slots = shelfSlotSummary(p.shelfId);
    if (!slots) return;
    post3D("SHELF_SLOTS", { shelfId: String(p.shelfId).trim().toUpperCase(), slots: slots });
  } else if (d.type === "CLEAR_SELECTION") {
    /* 子页详情 ×：仅取消选中，不关 3D、不 toast */
  } else if (d.type === "CLOSE_3D") {
    close3D();
  }
}

function init() {
  void boot();
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.addEventListener("click", function (e) {
    let node = e.target;
    let actEl = null;
    while (node && node !== document) {
      if (node.hasAttribute && node.hasAttribute("data-no-act")) return;
      if (node.hasAttribute && node.hasAttribute("data-act")) {
        if (node.tagName === "SELECT") return;
        actEl = node;
        break;
      }
      node = node.parentElement;
    }
    if (actEl) handleAct(actEl.dataset.act, actEl);
  });
  /* 点拍照/选图：记下“选择器已打开”，期间不重绘，避免替换掉正在等待文件的 input */
  document.addEventListener("click", function (e) {
    const lab = e.target && e.target.closest ? e.target.closest("label") : null;
    const inp = lab ? lab.querySelector('input[type="file"][data-photo]') : null;
    if (inp) { bindFileInputs(); filePickPending = Date.now(); }
    else if (filePickPending) filePickDone(); /* 用户又点了别处：选择器早已关闭 */
  }, true);
  /* 左右滑动切换照片（详情大图 / 全屏查看） */
  let swipeX = null; let swipeY = null; let swipeEl = null;
  document.addEventListener("touchstart", function (e) {
    const el = e.target.closest ? e.target.closest("[data-swipe]") : null;
    if (!el || !e.touches || e.touches.length !== 1) { swipeEl = null; return; }
    swipeEl = el; swipeX = e.touches[0].clientX; swipeY = e.touches[0].clientY;
  }, { passive: true });
  document.addEventListener("touchend", function (e) {
    if (!swipeEl || !e.changedTouches || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - swipeX;
    const dy = e.changedTouches[0].clientY - swipeY;
    const prefix = swipeEl.getAttribute("data-swipe");
    swipeEl = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    handleAct(prefix + (dx < 0 ? "-next" : "-prev"), document.body);
  }, { passive: true });
  window.addEventListener("pagehide", saveRoute);
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    const t = e.target;
    if (t && t.tagName === "TR" && t.dataset && t.dataset.act) { e.preventDefault(); handleAct(t.dataset.act, t); }
  });
  document.addEventListener("input", function (e) {
    const el = e.target.closest("[data-bind]");
    if (el) { setBind(el.dataset.bind, el.value); scheduleSaveRoute(); }
  });
  document.addEventListener("change", function (e) {
    const t = e.target;
    if (t.matches && t.matches('input[type="file"][data-photo]')) {
      if (!t.__htBound) { filePickDone(); void handleFiles(t); }
      return;
    }
    const actEl = t.closest && t.closest("[data-act][data-id]");
    if (actEl && actEl.tagName === "SELECT") {
      handleAct(actEl.dataset.act, actEl);
      return;
    }
    const b = t.closest && t.closest("[data-bind]");
    if (b) setBind(b.dataset.bind, b.value);
  });
  window.addEventListener("message", on3DMessage);
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (dismissBlockingLayer()) { releaseLayerHistory(); }
  });
  try { if (history.state && history.state.htLayer) htHistLayer = true; } catch (e) { /* ignore */ }
  window.addEventListener("popstate", function () {
    if (htIgnorePop) return;
    /* 这次返回已经消耗了图层历史条目；先清标记，避免 close3D 等关闭函数再 history.back() 一次而退出应用 */
    htHistLayer = false;
    if (dismissBlockingLayer()) {
      if (hasBlockingLayer()) {
        htHistLayer = false;
        ensureLayerHistory();
      } else {
        htHistLayer = false;
      }
      return;
    }
    htHistLayer = false;
  });
  init();
}

/* PWA：注册 Service Worker（安装到主屏幕后可离线打开） */
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("sw.js").catch(function () { /* 静默失败不影响使用 */ });
    /* 新版本 SW 接管后最多自动刷新一次（每个版本只一次）：
       刚打开、尚未操作时立即刷新；用户正在操作时绝不打断，等切到后台时再静默刷新（当前页面会被恢复）。 */
    const hadController = !!navigator.serviceWorker.controller;
    const loadedAt = Date.now();
    let touched = false;
    ["pointerdown", "keydown", "touchstart"].forEach(function (ev) { document.addEventListener(ev, function () { touched = true; }, { capture: true, passive: true }); });
    let swHandled = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (!hadController || swHandled) return;
      swHandled = true;
      fetch("sw.js", { cache: "no-store" }).then(function (r) { return r.text(); }).catch(function () { return ""; }).then(function (txt) {
        const m = String(txt).match(/ht-warehouse-v\d+/);
        const ver = m ? m[0] : "unknown";
        let done = "";
        try { done = localStorage.getItem("ht_sw_reloaded") || ""; } catch (e) { /* ignore */ }
        if (done === ver) return;
        const go = function () {
          try { localStorage.setItem("ht_sw_reloaded", ver); } catch (e) { /* ignore */ }
          saveRoute();
          window.location.reload();
        };
        if (!touched && Date.now() - loadedAt < 15000 && !hasBlockingLayer() && !filePickActive()) { go(); return; }
        const onHide = function () {
          if (document.visibilityState !== "hidden" || filePickActive()) return;
          document.removeEventListener("visibilitychange", onHide);
          go();
        };
        document.addEventListener("visibilitychange", onHide);
      });
    });
  });
}

/* 首屏空闲预取 3D 包，点击「3D 总览」时更快 */
if (typeof window !== "undefined") {
  window.addEventListener("load", function () {
    const run = function () { prefetch3DAssets(); };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2500 });
    else setTimeout(run, 1200);
  });
}

/* Node 单测导出（浏览器中无副作用） */
if (typeof window !== "undefined") {
  window.hasBlockingLayer = hasBlockingLayer;
  window.htDebug = { ui: ui, render: render, renderOverlay: renderOverlay, filePickActive: filePickActive };
  window.dismissBlockingLayer = dismissBlockingLayer;
  window.forgetCustomUnit = forgetCustomUnit;
}
if (typeof globalThis !== "undefined") {
  globalThis.WarehouseCore = {
    resolveCloudUrl, CLOUD_PROXY_PATH, DEFAULT_CLOUD_URL, DEFAULT_CLOUD_KEY,
    APP_TITLE, TYPES, UNITS, REASONS, DEFAULT_AISLE_LOCATIONS,
    defaultData, newId, normalizeRemote, loadLocal, saveLocal, bump,
    catName, unitOf, localMonthKey, scopeLabel, monthIssues, locationOptions,
    issueError, withIssue, withoutIssue, buildCountSession, countSaveLine, countFinishApply,
    ensureAisleLocations, applyAisleLocationSelect,
    unitOptions, categoryOptions, personOptions, loadCustomUnits, rememberCustomUnit, forgetCustomUnit, isBuiltinUnit, isCustomUnit, CUSTOM_UNITS_KEY,
    hasBlockingLayer, dismissBlockingLayer,
    SLOT_SHELVES, SLOT_SHELF_LEVELS, SLOT_LEVELS, slotCode, parseSlot, canonLoc, canonLocText, slotProblem, allSlotCodes, itemInLoc, locQueryMatches, slotItemsFor,
    shelfSlotSummary,
    aHashFromImageData, hammingDistance, searchItemsByImage,
  };
}
