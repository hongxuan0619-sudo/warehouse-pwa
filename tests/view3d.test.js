"use strict";
// 3D 总览：按钮存在（访客/管理员），消息处理校验 origin / source，并响应 SELECT_SHELF / SELECT_ZONE / SELECT_AISLE / CLOSE_3D
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { createMock } = require("./mock-supabase");

const ROOT = path.join(__dirname, "..");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function settle() { for (let i = 0; i < 8; i++) await tick(10); }

async function boot(session, items) {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
  const w = dom.window;
  const sb = createMock({ tables: { wh_categories: [], wh_locations: [], wh_persons: [], wh_items: items || [] }, session });
  w.WAREHOUSE_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "test-anon-key" };
  w.supabase = { createClient: () => sb };
  w.scrollTo = () => {};
  w.eval(fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8"));
  await settle();
  return w;
}
const post = async (w, init) => {
  w.dispatchEvent(new w.MessageEvent("message", init));
  await tick(5);
};
const SESSION = { user: { id: "u1", email: "admin@test.local" } };
const toastText = (w) => (w.document.querySelector("#toast-root .toast") || {}).textContent || "";

test("静态：CSP 允许同源 frame，sw 缓存版本已升级", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(html, /frame-src 'self'/);
  assert.doesNotMatch(html, /frame-src 'none'/);
  assert.match(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8"), /warehouse-pwa-v1/);
});

test("访客视图有 3D 总览按钮；消息 origin/source 校验", async () => {
  const w = await boot();
  const btn = w.document.querySelector('[data-act="open-3d"]');
  assert.ok(btn, "guest 3D button");
  assert.match(btn.textContent, /3D 总览/);
  btn.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const frame = w.document.querySelector("#view3d iframe");
  assert.ok(frame, "iframe opened");
  assert.equal(frame.getAttribute("src"), "3d/index.html?parentOrigin=" + encodeURIComponent("http://localhost"));
  const good = { source: "warehouse-3d", type: "SELECT_SHELF", payload: { shelfId: "A", shelfName: "货架 A" } };

  // 错误 origin
  await post(w, { data: good, origin: "http://evil.example", source: frame.contentWindow });
  assert.equal(toastText(w), "");
  // 正确 origin 但 source 不是 iframe
  await post(w, { data: good, origin: "http://localhost", source: w });
  assert.equal(toastText(w), "");
  // 错误 data.source
  await post(w, { data: { ...good, source: "x" }, origin: "http://localhost", source: frame.contentWindow });
  assert.equal(toastText(w), "");
  // 正确
  await post(w, { data: good, origin: "http://localhost", source: frame.contentWindow });
  assert.match(toastText(w), /货架 A/);
  await post(w, { data: { source: "warehouse-3d", type: "SELECT_ZONE", payload: { zoneId: "z1", zoneName: "设备区 1" } }, origin: "http://localhost", source: frame.contentWindow });
  assert.match(toastText(w), /设备区 1/);

  // SELECT_AISLE：访客只 toast，不关 3D、不弹窗
  await post(w, { data: { source: "warehouse-3d", type: "SELECT_AISLE", payload: { aisleId: "aisle-wh-c-east", aisleName: "仓库C侧过道", area: "warehouse", locationKey: "仓库C侧过道" } }, origin: "http://localhost", source: frame.contentWindow });
  assert.match(toastText(w), /仓库C侧过道/);
  assert.ok(w.document.querySelector("#view3d"), "aisle click keeps 3D open");
  const frame2 = frame;

  // 错误 origin 的 CLOSE 不关闭；正确的关闭
  await post(w, { data: { source: "warehouse-3d", type: "CLOSE_3D" }, origin: "http://evil.example", source: frame2.contentWindow });
  assert.ok(w.document.querySelector("#view3d"));
  await post(w, { data: { source: "warehouse-3d", type: "CLOSE_3D" }, origin: "http://localhost", source: frame2.contentWindow });
  assert.equal(w.document.querySelector("#view3d"), null);
  w.close();
});

test("关闭按钮可关闭 overlay；管理员视图同样有按钮", async () => {
  const w = await boot();
  w.document.querySelector('[data-act="open-3d"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  w.document.querySelector('[data-act="close-3d"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  assert.equal(w.document.querySelector("#view3d"), null);
  // 管理员视图（登录后）
  const c = (el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const type = (bind, v) => { const el = w.document.querySelector('[data-bind="' + bind + '"]'); el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); };
  c(w.document.querySelector('[data-act="guest-login"]'));
  type("auth.email", "admin@example.test");
  type("auth.password", "correct-horse");
  c(w.document.querySelector('[data-act="auth-submit"]'));
  await settle(); await settle();
  assert.ok(w.document.querySelector('[data-act="sync"]'), "已进入管理员视图");
  assert.ok(w.document.querySelector('.main-nav [data-act="open-3d"]'), "admin 3D button");
  w.close();
});


test("管理员 SELECT_AISLE：不关 3D、不弹新增，仅 toast + 记住库位", async () => {
  const w = await boot();
  const c = (el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const type = (bind, v) => { const el = w.document.querySelector('[data-bind="' + bind + '"]'); el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); };
  c(w.document.querySelector('[data-act="guest-login"]'));
  type("auth.email", "admin@example.test");
  type("auth.password", "correct-horse");
  c(w.document.querySelector('[data-act="auth-submit"]'));
  await settle(); await settle();
  assert.ok(w.document.querySelector('[data-act="sync"]'), "已进入管理员视图");
  c(w.document.querySelector('.head [data-act="open-3d"]') || w.document.querySelector('[data-act="open-3d"]'));
  const frame = w.document.querySelector("#view3d iframe");
  assert.ok(frame);
  await post(w, {
    data: {
      source: "warehouse-3d",
      type: "SELECT_AISLE",
      payload: { aisleId: "aisle-wh-ab-south", aisleName: "仓库A-B南侧过道", area: "warehouse", locationKey: "仓库A-B南侧过道" },
    },
    origin: "http://localhost",
    source: frame.contentWindow,
  });
  await settle();
  assert.ok(w.document.querySelector("#view3d"), "3D stays open");
  assert.match(toastText(w), /仓库A-B南侧过道/);
  assert.equal(w.document.querySelector('[data-bind="form.stocks.0.loc"]'), null, "no add dialog");
  w.close();
});

test("CLEAR_SELECTION 不关闭 3D；仅 CLOSE_3D 关闭", async () => {
  const w = await boot();
  w.document.querySelector('[data-act="open-3d"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const frame = w.document.querySelector("#view3d iframe");
  assert.ok(frame);
  await post(w, {
    data: { source: "warehouse-3d", type: "CLEAR_SELECTION" },
    origin: "http://localhost",
    source: frame.contentWindow,
  });
  assert.ok(w.document.querySelector("#view3d"), "CLEAR_SELECTION keeps 3D open");
  await post(w, {
    data: { source: "warehouse-3d", type: "CLOSE_3D" },
    origin: "http://localhost",
    source: frame.contentWindow,
  });
  assert.equal(w.document.querySelector("#view3d"), null);
  w.close();
});

test("SELECT_SLOT：校验编码、toast 货位、不关 3D；非法编码忽略", async () => {
  const w = await boot();
  w.document.querySelector('[data-act="open-3d"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const frame = w.document.querySelector("#view3d iframe");
  await post(w, { data: { source: "warehouse-3d", type: "SELECT_SLOT", payload: { slot: "Cd2" } }, origin: "http://localhost", source: frame.contentWindow });
  assert.equal(toastText(w), "", "非法编码忽略");
  await post(w, { data: { source: "warehouse-3d", type: "SELECT_SLOT", payload: { slot: "ab2" } }, origin: "http://evil.example", source: frame.contentWindow });
  assert.equal(toastText(w), "", "错误 origin 忽略");
  await post(w, { data: { source: "warehouse-3d", type: "SELECT_SLOT", payload: { slot: "ab2" } }, origin: "http://localhost", source: frame.contentWindow });
  assert.match(toastText(w), /货位 Ab2/);
  assert.ok(w.document.querySelector("#view3d"), "选货位不关 3D");
  w.close();
});

test("REQUEST_SHELF_SLOTS：单货架视图回传 SHELF_SLOTS 概况，不 toast、不关 3D；非法货架忽略", async () => {
  const items = [
    { id: "i1", name: "液压阀", code: "HV-1", category: "", type: "", location: "Ab2", qty: 3, unit: "个",
      responsible: "", remark: "", photos: [], stocks: [{ loc: "Ab2", qty: 3 }, { loc: "cc4", qty: 2 }, { loc: "Cc5", qty: 9 }], updated_at: "2026-10-01T00:00:00Z" },
    { id: "i2", name: "油管", code: "HP-2", category: "", type: "", location: "ab2", qty: 5, unit: "根",
      responsible: "", remark: "", photos: [], stocks: [{ loc: "ab2", qty: 5 }], updated_at: "2026-10-01T00:00:00Z" },
  ];
  const w = await boot(SESSION, items);
  w.document.querySelector('[data-act="open-3d"]').dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const frame = w.document.querySelector("#view3d iframe");
  const sent = [];
  frame.contentWindow.postMessage = (m, o) => sent.push({ m, o });
  const req = (shelfId, origin = "http://localhost") =>
    post(w, { data: { source: "warehouse-3d", type: "REQUEST_SHELF_SLOTS", payload: { shelfId } }, origin, source: frame.contentWindow });
  await req("Z");
  await req("A", "http://evil.example");
  assert.equal(sent.length, 0, "非法货架 / 错误 origin 不回传");
  await req("a");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].o, "http://localhost");
  assert.equal(sent[0].m.source, "warehouse-pwa");
  assert.equal(sent[0].m.type, "SHELF_SLOTS");
  assert.equal(sent[0].m.payload.shelfId, "A");
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0].m.payload.slots)), { Ab2: { n: 2, qty: 8 } }, "大小写归一、只含 A 货架");
  await req("C");
  assert.deepEqual(JSON.parse(JSON.stringify(sent[1].m.payload.slots)), { Cc4: { n: 1, qty: 2 } }, "Cc5 非法不计入");
  assert.equal(toastText(w), "", "概况请求不 toast");
  assert.ok(w.document.querySelector("#view3d"), "不关 3D");
  w.close();
});

test("SW 不接管 /sb 代理且仅同域 GET；开源版云端凭证为占位符", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /pathname === "\/sb"/);
  assert.match(sw, /req\.method !== "GET"/);
  const app = fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8");
  assert.match(app, /YOUR_SUPABASE_URL/);
  assert.doesNotMatch(app, /YOUR_PROJECT_REF/);
  assert.ok(fs.existsSync(path.join(ROOT, "functions", "sb", "[[path]].js")));
});

test("v30 单一主导航：底部 tab 含台账/领用/盘点/3D/设置，无顶部 tab 与 ops-dock 重复", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8");
  assert.doesNotMatch(app, /class="ops-dock"/);
  assert.doesNotMatch(app, /class="ghost-btn hide-when-dock"/);
  assert.doesNotMatch(app, /\["history", "历史报表"/);
  assert.match(app, /class="main-nav"/);
  assert.match(html, /@media\(max-width:719px\)\{\s*\.main-nav\{position:fixed;left:0;right:0;bottom:0/);
  assert.match(html, /\.brand-text b\{[^{}]*text-overflow:ellipsis/);
  assert.match(html, /\.brand\{[^{}]*flex:1 1 auto/);
});

test("新增表单：combo 选择器样式与脚本接线（非裸 datalist）", () => {
  const app = fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(app, /function comboFieldHTML/);
  assert.match(app, /data-act="combo-open"/);
  assert.match(app, /rememberCustomUnit/);
  assert.match(html, /\.combo-btn\{/);
  assert.match(html, /\.combo-sheet\{/);
  assert.doesNotMatch(app.slice(app.indexOf("function itemDialogHTML"), app.indexOf("function itemSave")), /list="cat-list"|list="unit-list"|list="person-list"/);
});
