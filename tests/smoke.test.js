"use strict";
// jsdom 冒烟测试：加载真实 index.html + assets/js/app.js，Supabase 用内存 mock。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { createMock } = require("./mock-supabase");

const ROOT = path.join(__dirname, "..");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function settle() { for (let i = 0; i < 6; i++) await tick(10); }

const SEED = () => ({
  wh_categories: [{ id: "c1", name: "工具" }],
  wh_locations: [{ id: "l1", name: "A-1" }, { id: "l2", name: "B-2" }],
  wh_persons: [],
  wh_items: [{ id: "it1", name: "测试扳手", code: "T-001", category: "c1", type: "工具", location: "A-1/B-2",
    qty: 10, unit: "把", responsible: "", remark: "", photos: [],
    stocks: [{ loc: "A-1", qty: 4 }, { loc: "B-2", qty: 6 }], updated_at: "2026-10-01T00:00:00Z" }],
});

async function boot(opts = {}) {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/<script[^>]*src=[^>]*><\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
  const w = dom.window;
  const sb = createMock({ tables: opts.tables || SEED(), session: opts.session });
  if (opts.sessionStore) Object.keys(opts.sessionStore).forEach((k) => w.sessionStorage.setItem(k, opts.sessionStore[k]));
  w.WAREHOUSE_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "test-anon-key" };
  w.supabase = { createClient: () => sb };
  w.scrollTo = () => {};
  w.eval(fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8"));
  await settle();
  const $ = (s) => w.document.querySelector(s);
  const $$ = (s) => Array.from(w.document.querySelectorAll(s));
  const click = (el) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); };
  const type = (bind, v) => {
    const el = $('[data-bind="' + bind + '"]');
    assert.ok(el, "missing input " + bind);
    el.value = v;
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  return { dom, w, sb, $, $$, click, type, close: () => w.close() };
}

async function openDetail(t, id) {
  const row = t.$('tr[data-act="item-view"][data-id="' + id + '"]');
  assert.ok(row, "台账行 " + id);
  t.click(row);
  await settle();
  assert.ok(t.$(".modal-ledger-detail"), "详情层打开");
}

async function login(t) {
  t.click(t.$('[data-act="guest-login"]'));
  t.type("auth.email", "admin@example.test");
  t.type("auth.password", "correct-horse");
  t.click(t.$('[data-act="auth-submit"]'));
  await settle(); await settle();
}

test("login gate renders (admin login view reachable from guest page)", async () => {
  const t = await boot();
  try {
    t.click(t.$('[data-act="guest-login"]'));
    assert.ok(t.$('[data-act="auth-submit"]'), "submit button");
    assert.ok(t.$('[data-bind="auth.email"]'), "email input");
    assert.ok(t.$('input[type="password"]'), "password input");
    assert.ok(t.$('[data-act="guest-back"]'), "back to guest link");
  } finally { t.close(); }
});

test("wrong password keeps user on gate and shows no admin UI", async () => {
  const t = await boot();
  try {
    t.click(t.$('[data-act="guest-login"]'));
    t.type("auth.email", "admin@example.test");
    t.type("auth.password", "wrong");
    t.click(t.$('[data-act="auth-submit"]'));
    await settle();
    assert.ok(t.$('[data-act="auth-submit"]'));
    assert.equal(t.$('[data-act="item-new"]'), null);
  } finally { t.close(); }
});

test("guest mode is read-only: shows items, no write controls, no writes to backend", async () => {
  const t = await boot();
  try {
    await settle();
    assert.ok(t.$$('[data-act="guest-open"]').length >= 1, "guest sees item cards");
    assert.match(t.$("#app").textContent, /测试扳手/);
    for (const act of ["item-new", "item-edit", "item-issue", "item-del", "issue-card-save", "issues-submit",
      "form-stock-add", "item-save", "person-add", "backup-export", "migrate-open", "count-start", "logout"]) {
      assert.equal(t.$('[data-act="' + act + '"]'), null, "guest must not see " + act);
    }
    // 访客点开详情也不应出现写控件
    t.click(t.$('[data-act="guest-open"]'));
    assert.equal(t.$('[data-act="item-edit"]'), null);
    assert.equal(t.$('[data-act="item-issue"]'), null);
    assert.equal(t.sb.__writes.length, 0, "no writes issued by guest");
  } finally { t.close(); }
});

test("admin: add item with multi-location stocks, then edit", async () => {
  const t = await boot();
  try {
    await login(t);
    assert.ok(t.$('[data-act="item-new"]'), "admin sees add button");
    t.click(t.$('[data-act="item-new"]'));
    t.type("form.name", "新螺丝");
    t.type("form.code", "S-100");
    t.type("form.unit", "盒");
    t.type("form.stocks.0.loc", "A-1");
    t.type("form.stocks.0.qty", "5");
    t.click(t.$('[data-act="form-stock-add"]'));
    t.type("form.stocks.1.loc", "B-2");
    t.type("form.stocks.1.qty", "7");
    assert.match(t.$("#form-stock-total").textContent, /合计 12/);
    t.click(t.$('[data-act="item-save"]'));
    await settle();
    const rows = t.sb.__tables.wh_items;
    const created = rows.find((r) => r.name === "新螺丝");
    assert.ok(created, "item upserted to backend");
    assert.equal(created.qty, 12);
    assert.deepEqual(JSON.parse(JSON.stringify(created.stocks)), [{ loc: "A-1", qty: 5 }, { loc: "B-2", qty: 7 }]);

    // 编辑：改第二个货位数量
    await openDetail(t, created.id);
    t.click(t.$('.modal-ledger-detail [data-act="item-edit"]'));
    t.type("form.stocks.1.qty", "1");
    t.click(t.$('[data-act="item-save"]'));
    await settle();
    const after = t.sb.__tables.wh_items.find((r) => r.id === created.id);
    assert.equal(after.qty, 6);
  } finally { t.close(); }
});

test("admin: issue (领用) decreases stock from chosen location and records issue", async () => {
  const t = await boot();
  try {
    await login(t);
    await openDetail(t, "it1");
    t.click(t.$('.modal-ledger-detail [data-act="item-issue"]'));
    const sel = t.$('select[data-bind="issueForm.loc"]');
    assert.ok(sel, "multi-location item offers a location picker");
    sel.value = "B-2";
    sel.dispatchEvent(new t.w.Event("change", { bubbles: true }));
    t.type("issueForm.qty", "2");
    t.type("issueForm.person", "李四");
    t.click(t.$('[data-act="issue-card-save"]'));
    await settle();
    const row = t.sb.__tables.wh_items.find((r) => r.id === "it1");
    assert.equal(row.qty, 8);
    assert.deepEqual(JSON.parse(JSON.stringify(row.stocks)), [{ loc: "A-1", qty: 4 }, { loc: "B-2", qty: 4 }]);
    const issues = t.sb.__tables.wh_issues;
    assert.equal(issues.length, 1);
    assert.equal(issues[0].qty, 2);
    assert.equal(issues[0].loc, "B-2");
    assert.equal(issues[0].person, "李四");
  } finally { t.close(); }
});

test("admin: over-issue is rejected and stock unchanged", async () => {
  const t = await boot();
  try {
    await login(t);
    await openDetail(t, "it1");
    t.click(t.$('.modal-ledger-detail [data-act="item-issue"]'));
    t.type("issueForm.qty", "99");
    t.type("issueForm.person", "李四");
    t.click(t.$('[data-act="issue-card-save"]'));
    await settle();
    assert.equal(t.sb.__tables.wh_items.find((r) => r.id === "it1").qty, 10);
    assert.equal(t.sb.__tables.wh_issues.length, 0);
  } finally { t.close(); }
});


test("新增存货：分类/单位/责任人有 ▾ 选择器，点开可选，自定义单位可入池", async () => {
  const t = await boot();
  try {
    await login(t);
    assert.ok(t.$('[data-act="item-new"]'), "新增入口");
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    assert.ok(t.$('.combo-btn[data-opts="cat"]'), "分类 ▾");
    assert.ok(t.$('.combo-btn[data-opts="unit"]'), "单位 ▾");
    assert.ok(t.$('.combo-btn[data-opts="person"]'), "责任人 ▾");
    t.click(t.$('.combo-btn[data-opts="cat"]'));
    await settle();
    assert.ok(t.$(".combo-sheet"), "分类选项板打开");
    const catOpt = t.$$(".combo-option").find((el) => /A类|工具/.test(el.textContent));
    assert.ok(catOpt, "有分类选项");
    t.click(catOpt);
    await settle();
    assert.equal(t.$$(".combo-sheet").length, 0, "选后关闭");
    t.click(t.$('.combo-btn[data-opts="unit"]'));
    await settle();
    const opt = t.$$(".combo-option").find((el) => el.textContent === "套");
    assert.ok(opt, "有「套」");
    t.click(opt);
    await settle();
    assert.equal(t.$('[data-bind="form.unit"]').value, "套");
    t.type("form.name", "测试钻头");
    t.type("form.unit", "捆");
    t.type("form.responsible", "张工");
    t.click(t.$('[data-act="item-save"]'));
    await settle();
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    t.click(t.$('.combo-btn[data-opts="unit"]'));
    await settle();
    assert.ok(t.$$(".combo-option").some((el) => el.textContent === "捆"), "自定义单位入选项");
    t.click(t.$('[data-act="combo-close"]'));
    await settle();
    t.click(t.$('.combo-btn[data-opts="person"]'));
    await settle();
    assert.ok(t.$$(".combo-option").some((el) => el.textContent === "张工"), "责任人入名单");
  } finally { t.close(); }
});



test("v26: 货位▾ + sticky 取消|保存 + 拍照/选图 + 责任人新增同步无 id 错", async () => {
  const t = await boot();
  try {
    await login(t);
    assert.ok(t.$('[data-act="item-new"]'));
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    assert.ok(t.$(".modal-head-sticky"), "sticky 顶栏");
    const head = t.$(".modal-head-sticky");
    assert.ok(head.querySelector('[data-act="modal-close"]'), "顶栏取消");
    assert.ok(head.querySelector('[data-act="item-save"]'), "顶栏保存");
    assert.match(head.textContent, /新增存货/);
    assert.equal(t.$$("label.field").filter((el) => /^类型/.test(el.textContent.trim())).length, 0, "无独立类型字段");
    assert.ok(t.$('.combo-btn[data-opts="loc"]'), "货位 ▾");
    t.click(t.$('.combo-btn[data-opts="loc"]'));
    await settle();
    assert.ok(t.$(".combo-sheet"), "货位选项板");
    const slot = t.$$(".combo-option").find((el) => el.textContent === "Ab2");
    assert.ok(slot, "含标准货位 Ab2");
    t.click(slot);
    await settle();
    t.type("form.name", "液压钳-v26");
    t.type("form.unit", "台");
    t.type("form.responsible", "新责任人王工");
    t.type("form.stocks.0.qty", "3");
    const cams = t.$$('input[type="file"][data-photo="form"][capture]');
    const galleries = t.$$('input[type="file"][data-photo="form"]:not([capture])');
    assert.equal(cams.length, 1, "拍照 input");
    assert.equal(galleries.length, 1, "选图 input");
    assert.ok(t.$(".padd-cam"), "拍照按钮");
    assert.ok(t.$(".padd-file"), "选图按钮");
    t.click(t.$('[data-act="item-save"]'));
    await settle(); await settle(); await settle(); await settle();
    const toast = t.$(".toast");
    if (toast) {
      assert.doesNotMatch(toast.textContent, /column\s+"?id"?/i, "toast: " + toast.textContent);
      assert.doesNotMatch(toast.textContent, /does not exist/i, "toast: " + toast.textContent);
    }
    const created = t.sb.__tables.wh_items.find((x) => x.name === "液压钳-v26");
    assert.ok(created, "物料已写入 mock 库");
    assert.ok(t.sb.__tables.wh_persons.some((p) => p.name === "新责任人王工"), "责任人写入 wh_persons");
    await openDetail(t, created.id);
    const rowEdit = t.$('.modal-ledger-detail [data-act="item-edit"]');
    assert.ok(rowEdit, "编辑按钮");
    t.click(rowEdit);
    await settle();
    assert.ok(t.$(".modal-head-sticky"), "编辑 sticky");
    assert.ok(t.$('.modal-head-sticky [data-act="item-save"]'));
    assert.ok(t.$('.modal-head-sticky [data-act="modal-close"]'));
    assert.ok(t.$('.combo-btn[data-opts="loc"]'));
  } finally { t.close(); }
});

test("friendlyCloudError maps column id missing to Chinese", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const src = fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8");
  const m = src.match(/function friendlyCloudError\([\s\S]*?\n\}/);
  assert.ok(m, "friendlyCloudError present");
  const sandbox = {};
  vm.runInNewContext(m[0], sandbox);
  const msg = sandbox.friendlyCloudError({ message: 'column "id" does not exist' });
  assert.match(msg, /责任人|字段|刷新/);
  assert.doesNotMatch(msg, /does not exist/);
});



test("v27: 选图按钮触发 input 且 change 后出现预览", async () => {
  const t = await boot();
  try {
    await login(t);
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    assert.ok(t.$('label.padd-file input[data-photo="form"]'), "选图：label.padd 包裹 input");
    assert.ok(t.$('label.padd-cam input[data-photo="form"][capture]'), "拍照：label + capture");
    const fileInp = t.$('label.padd-file input[data-photo="form"]');
    const cs = t.w.getComputedStyle(fileInp);
    assert.equal(cs.display, "none", "v11 风格：input display:none，由 label 触发");
    // 页面正文不得出现原生文案
    assert.doesNotMatch(t.$(".modal-item").textContent, /选择文件|未选择任何文件/);
    t.w.Image = function () {
      const o = { width: 0, height: 0, onload: null, onerror: null };
      Object.defineProperty(o, "src", {
        set() {
          o.width = 32; o.height = 32;
          setTimeout(() => o.onload && o.onload(), 0);
        },
      });
      return o;
    };
    t.w.HTMLCanvasElement.prototype.getContext = function () { return { drawImage() {} }; };
    t.w.HTMLCanvasElement.prototype.toDataURL = function () { return "data:image/jpeg;base64,PREVIEW27"; };
    t.w.FileReader = function () {
      this.onload = null;
      this.onerror = null;
      this.result = "";
      this.readAsDataURL = function () {
        this.result = "data:image/jpeg;base64,AAAA";
        const self = this;
        setTimeout(() => self.onload && self.onload({}), 0);
      };
    };
    const input = t.$('label.padd-file input[data-photo="form"]');
    const file = new t.w.File([new Uint8Array([255, 216, 255, 217])], "a.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { configurable: true, get: () => [file] });
    input.dispatchEvent(new t.w.Event("change", { bubbles: true }));
    await settle(); await settle(); await settle(); await settle();
    assert.ok(t.$$(".pcell img").length >= 1, "预览出现");
    assert.match(t.$(".pcell img").getAttribute("src") || "", /^data:image\//);
  } finally { t.close(); }
});

test("v27: 自建单位可删除，默认单位不可删", async () => {
  const t = await boot();
  try {
    await login(t);
    t.w.localStorage.setItem("warehouse_custom_units", JSON.stringify(["捆"]));
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    t.click(t.$('.combo-btn[data-opts="unit"]'));
    await settle();
    const del = t.$$('[data-act="unit-forget"]').find((el) => el.getAttribute("data-v") === "捆");
    assert.ok(del, "自建单位有删除");
    t.click(del);
    await settle();
    assert.ok(!JSON.parse(t.w.localStorage.getItem("warehouse_custom_units") || "[]").includes("捆"));
    // builtin has no delete
    assert.ok(!t.$$('[data-act="unit-forget"]').some((el) => el.getAttribute("data-v") === "个"));
  } finally { t.close(); }
});

test("v27: 返回键 dismissBlockingLayer 先关编辑层", async () => {
  const t = await boot();
  try {
    await login(t);
    assert.equal(typeof t.w.hasBlockingLayer, "function");
    assert.equal(t.w.hasBlockingLayer(), false);
    t.click(t.$('[data-act="item-new"]'));
    await settle();
    assert.equal(t.w.hasBlockingLayer(), true);
    assert.equal(t.w.dismissBlockingLayer(), true);
    await settle();
    assert.equal(t.$(".modal-item"), null);
    assert.equal(t.w.hasBlockingLayer(), false);
  } finally { t.close(); }
});

test("v29: 领用登记对齐 + 无库位/aHash 可见文案", async () => {
  const t = await boot();
  try {
    await login(t);
    t.click(t.$('[data-act="tab"][data-v="issues"]'));
    await settle();
    const body = t.w.document.body.textContent;
    assert.doesNotMatch(body, /库位/, "不应出现库位");
    assert.doesNotMatch(body, /aHash/i, "不应出现 aHash");
    const grid = t.$(".issues-grid");
    assert.ok(grid, "issues-grid");
    for (const b of ["issues.qty", "issues.person", "issues.time"]) {
      const el = grid.querySelector('[data-bind="' + b + '"]');
      assert.ok(el && el.classList.contains("input"), b);
    }
    assert.equal(t.$$(".issues-search-row .issues-photo-btn").length, 2);
    assert.equal(t.$$('.issues-photo-btn input[type="file"]').length, 2);
    t.click(t.$$('[data-act="tab"]')[0]);
    await settle();
    assert.doesNotMatch(t.w.document.body.textContent, /库位/);
  } finally { t.close(); }
});

test("v29: CSS 领用三字段同高 44px、标签单行", () => {
  const css = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(css, /\.issues-form \.input,\.issues-form select\.input\{height:44px;min-height:44px/);
  assert.match(css, /\.issues-lbl\{display:block;white-space:nowrap/);
  assert.match(css, /\.issues-photo-btn\{[^}]*height:44px/);
});

test("v30: 领完→已领完分区→入库→回到主列表，入库记录写 wh_receipts", async () => {
  const t = await boot();
  try {
    await login(t);
    // 领用到 0
    await openDetail(t, "it1");
    t.click(t.$('.modal-ledger-detail [data-act="item-issue"]'));
    t.type("issueForm.qty", "10");
    t.type("issueForm.person", "张三");
    t.click(t.$('[data-act="issue-card-save"]'));
    await settle();
    assert.equal(t.sb.__tables.wh_items.find((r) => r.id === "it1").qty, 0);
    // 主列表不再显示，底部有「已领完 1 件」
    assert.equal(t.$('tr[data-act="item-view"][data-id="it1"]'), null, "已领完不在主列表");
    const fold = t.$('.empty-fold[data-act="ledger-view"][data-v="empty"]');
    assert.ok(fold && /已领完\s*1\s*件/.test(fold.textContent), "折叠提示");
    // 顶部统计卡可进入已领完分区
    t.click(t.$('button.metric[data-v="empty"]'));
    await settle();
    assert.ok(t.$('tr[data-act="item-view"][data-id="it1"]'), "已领完分区里有");
    // 卡片快捷入库
    t.click(t.$('tr[data-id="it1"] [data-act="item-receive"]'));
    await settle();
    assert.ok(t.$(".modal-receipt"), "入库弹层");
    t.type("receiptForm.qty", "0");
    t.click(t.$('.modal-receipt .issues-submit[data-act="receipt-save"]'));
    await settle();
    assert.equal(t.sb.__tables.wh_items.find((r) => r.id === "it1").qty, 0, "0 不入库");
    t.type("receiptForm.qty", "5");
    t.type("receiptForm.loc", "B-2");
    t.type("receiptForm.source", "五金店");
    t.click(t.$('.modal-receipt .issues-submit[data-act="receipt-save"]'));
    await settle(); await settle();
    const row = t.sb.__tables.wh_items.find((r) => r.id === "it1");
    assert.equal(row.qty, 5);
    assert.equal(JSON.parse(JSON.stringify(row.stocks)).find((s) => s.loc === "B-2").qty, 5);
    const rc = t.sb.__tables.wh_receipts;
    assert.equal(rc.length, 1);
    assert.equal(rc[0].qty, 5);
    assert.equal(rc[0].loc, "B-2");
    assert.equal(rc[0].source, "五金店");
    assert.equal(rc[0].item_id, "it1");
    assert.ok(t.$('tr[data-act="item-view"][data-id="it1"]'), "入库后回到主列表");
    assert.equal(t.$(".empty-banner"), null, "已切回在库视图");
    // 详情里能看到入库记录
    await openDetail(t, "it1");
    assert.match(t.$(".rec-list").textContent, /入库[\s\S]*\+5/);
  } finally { t.close(); }
});

test("v30: 新增时输入已有物料名提示直接入库（不重复建）", async () => {
  const t = await boot();
  try {
    await login(t);
    t.click(t.$('.toolbar [data-act="item-new"]'));
    await settle();
    t.type("form.name", "扳手");
    const btn = t.$('#form-dup [data-act="item-receive"][data-id="it1"]');
    assert.ok(btn, "重复提示带入库按钮");
    t.click(btn);
    await settle();
    assert.ok(t.$(".modal-receipt"), "转到入库弹层");
    assert.equal(t.$(".modal-item"), null, "新增弹层已关");
  } finally { t.close(); }
});

test("v30: 卡片无编辑/领用/删除按钮排；详情顶部有四个操作；删除需二次确认", async () => {
  const t = await boot();
  try {
    await login(t);
    const row = t.$('tr[data-act="item-view"][data-id="it1"]');
    assert.ok(row);
    assert.equal(row.querySelector('[data-act="item-edit"],[data-act="item-issue"],[data-act="item-del"]'), null);
    await openDetail(t, "it1");
    const acts = t.$$(".modal-ledger-detail .detail-actions [data-act]").map((b) => b.dataset.act);
    assert.deepEqual(acts, ["item-edit", "item-receive", "item-issue", "item-del"]);
    const kids = Array.from(t.$(".modal-ledger-detail").children).map((c) => c.className);
    assert.ok(kids.indexOf("detail-actions") < kids.findIndex((c) => /item-detail-hero/.test(c)), "操作在图上方");
    t.click(t.$('.detail-actions [data-act="item-del"]'));
    await settle();
    assert.ok(t.$(".modal-confirm"), "确认层");
    assert.ok(t.sb.__tables.wh_items.find((r) => r.id === "it1"), "未确认前不删");
    t.click(t.$('[data-act="item-del-cancel"]'));
    await settle();
    assert.ok(t.$(".modal-ledger-detail"), "取消回到详情");
    t.click(t.$('.detail-actions [data-act="item-del"]'));
    await settle();
    t.click(t.$('[data-act="item-del-confirm"]'));
    await settle(); await settle();
    assert.equal(t.sb.__tables.wh_items.find((r) => r.id === "it1"), undefined, "确认后删除");
    assert.equal(t.$(".modal-confirm"), null);
  } finally { t.close(); }
});

test("v30: 只有一套主导航，设置唯一入口；历史报表并入盘点页", async () => {
  const t = await boot();
  try {
    await login(t);
    assert.equal(t.$$("nav").length, 1, "仅一个 nav");
    assert.equal(t.$(".tabs"), null);
    assert.equal(t.$(".ops-dock"), null);
    assert.equal(t.$$('[data-act="tab"][data-v="settings"]').length, 1, "设置入口唯一");
    assert.equal(t.$$('[data-act="open-3d"]').length, 1, "3D 入口唯一");
    assert.equal(t.$('[data-act="tab"][data-v="history"]'), null, "无历史报表 tab");
    const labels = t.$$(".main-nav .nav-btn").map((b) => b.textContent.trim());
    assert.deepEqual(labels, ["台账", "领用", "盘点", "3D", "设置"]);
    assert.equal(t.$$('.main-nav [data-act="item-new"]').length, 0, "新增不在导航里");
    t.click(t.$('.main-nav [data-v="count"]'));
    await settle();
    assert.ok(t.$('.seg [data-act="count-view"][data-v="history"]'), "盘点页有历史报表分段");
    t.click(t.$('.seg [data-v="history"]'));
    await settle();
    assert.match(t.$("#main-content").textContent, /导出盘点报表/);
    assert.ok(t.$('.main-nav [data-v="count"]').classList.contains("active"));
    assert.doesNotMatch(t.w.document.body.textContent, /库位/);
  } finally { t.close(); }
});


const PHOTO_SEED = () => {
  const t = SEED();
  t.wh_items = t.wh_items.concat([{ id: "it2", name: "多图电钻", code: "D-2", category: "c1", type: "工具", location: "A-1",
    qty: 3, unit: "台", responsible: "", remark: "", photos: ["u/it2/a.jpg", "u/it2/b.jpg", "u/it2/c.jpg"],
    stocks: [{ loc: "A-1", qty: 3 }], updated_at: "2026-10-01T00:00:00Z" }]);
  return t;
};

test("v31 领用：未搜索不出结果；搜索后出结果，点一下直接选中（小卡），无「已选货物」；日期只到天", async () => {
  const t = await boot();
  try {
    await login(t);
    t.click(t.$('.main-nav [data-v="issues"]'));
    await settle();
    assert.equal(t.$$(".issues-goods-item").length, 0, "未搜索时结果为空");
    assert.doesNotMatch(t.$("#main-content").textContent, /已选货物/);
    assert.equal(t.$('select[data-bind="issues.itemId"]'), null);
    const dt = t.$('[data-bind="issues.time"]');
    assert.equal(dt.getAttribute("type"), "date");
    assert.match(dt.value, /^\d{4}-\d{2}-\d{2}$/);
    t.type("issues.itemQuery", "扳手");
    await settle();
    const hit = t.$('.issues-goods-item[data-act="pick-item"][data-id="it1"]');
    assert.ok(hit, "搜索后出现结果");
    t.click(hit);
    await settle();
    assert.ok(t.$('.picked-chip[data-picked="it1"]'), "选中后显示小卡");
    assert.equal(t.$('[data-bind="issues.itemQuery"]'), null, "选中后搜索框收起为小卡");
    t.type("issues.qty", "1");
    t.type("issues.person", "王五");
    t.type("issues.time", "2026-10-18");
    t.click(t.$('[data-act="issues-submit"]'));
    await settle(); await settle();
    const iss = t.sb.__tables.wh_issues[0];
    assert.ok(iss, "领用写入");
    const local = new Date(iss.time);
    assert.equal(local.getDate(), 18, "按所选日期存储");
    const rowText = t.$(".issue-row .muted").textContent;
    assert.doesNotMatch(rowText, /\d{1,2}:\d{2}/, "记录只显示日期");
    // 更换
    t.click(t.$('[data-act="pick-clear"][data-ns="issues"]'));
    await settle();
    assert.ok(t.$('[data-bind="issues.itemQuery"]'));
  } finally { t.close(); }
});

test("v31 入库：台账入口→先搜后选→数量/货位(▾)/日期/来源→保存；找不到可新增；历史报表含出入库", async () => {
  const t = await boot();
  try {
    await login(t);
    const entry = t.$('.toolbar [data-act="receipt-open"]');
    assert.ok(entry, "台账有入库入口");
    t.click(entry);
    await settle();
    assert.ok(t.$(".modal-receipt"));
    assert.equal(t.$$(".modal-receipt .issues-goods-item").length, 0, "未搜索无结果");
    t.type("receiptForm.itemQuery", "不存在的东西");
    await settle();
    assert.ok(t.$('.modal-receipt [data-act="receipt-new-item"]'), "找不到？新增物料");
    t.type("receiptForm.itemQuery", "扳手");
    await settle();
    t.click(t.$('.modal-receipt [data-act="pick-item"][data-id="it1"]'));
    await settle();
    assert.ok(t.$('.modal-receipt .picked-chip[data-picked="it1"]'));
    assert.ok(t.$('.modal-receipt .combo-btn[data-opts="loc"]'), "货位 ▾ 选择器");
    assert.equal(t.$('[data-bind="receiptForm.loc"]').value, "A-1", "默认物料货位");
    assert.equal(t.$('[data-bind="receiptForm.time"]').getAttribute("type"), "date");
    assert.equal(t.$$('.modal-receipt input[type="file"][data-photo="receipt"]').length, 2, "可选拍照/选图");
    t.type("receiptForm.qty", "4");
    t.type("receiptForm.source", "供应商甲");
    t.click(t.$('.modal-receipt .issues-submit'));
    await settle(); await settle();
    assert.equal(t.sb.__tables.wh_items.find((r) => r.id === "it1").qty, 14);
    const rc = t.sb.__tables.wh_receipts[0];
    assert.equal(rc.qty, 4); assert.equal(rc.loc, "A-1"); assert.equal(rc.source, "供应商甲");
    assert.equal(t.$(".modal-receipt"), null);
    // 历史报表
    t.click(t.$('.main-nav [data-v="count"]')); await settle();
    t.click(t.$('.seg [data-v="history"]')); await settle();
    const flow = t.$(".flow-card").textContent;
    assert.match(flow, /入库[\s\S]*测试扳手[\s\S]*\+4/);
    // 找不到 → 新增物料（带上搜索词）
    t.click(t.$('.main-nav [data-v="items"]')); await settle();
    t.click(t.$('.toolbar [data-act="receipt-open"]')); await settle();
    t.type("receiptForm.itemQuery", "全新螺母");
    await settle();
    t.click(t.$('.modal-receipt [data-act="receipt-new-item"]'));
    await settle();
    assert.ok(t.$(".modal-item"), "打开新增物料");
    assert.equal(t.$('[data-bind="form.name"]').value, "全新螺母");
  } finally { t.close(); }
});

test("v31 多图：详情主图+箭头+计数+缩略条高亮，点图全屏；编辑为方形网格，可删/设封面", async () => {
  const t = await boot({ tables: PHOTO_SEED() });
  try {
    await login(t);
    await openDetail(t, "it2");
    assert.equal(t.$(".hero-count").textContent, "1/3");
    assert.equal(t.$$(".item-detail-thumbs .item-detail-thumb").length, 3);
    assert.ok(t.$$(".item-detail-thumb")[0].classList.contains("on"));
    t.click(t.$('.hero-next[data-act="item-view-next"]')); await settle();
    assert.equal(t.$(".hero-count").textContent, "2/3");
    assert.ok(t.$$(".item-detail-thumb")[1].classList.contains("on"));
    t.click(t.$$(".item-detail-thumb")[2]); await settle();
    assert.equal(t.$(".hero-count").textContent, "3/3");
    t.click(t.$('[data-act="item-view-zoom"]')); await settle();
    assert.ok(t.$(".lightbox"), "全屏查看");
    assert.equal(t.$(".lb-count").textContent, "3/3");
    t.click(t.$('[data-act="lb-next"]')); await settle();
    assert.equal(t.$(".lb-count").textContent, "1/3");
    t.click(t.$('.lb-x[data-act="lb-close"]')); await settle();
    assert.ok(t.$(".modal-ledger-detail"), "关闭全屏回到详情");
    t.click(t.$('.detail-actions [data-act="item-edit"]')); await settle();
    const cells = t.$$(".photo-grid .pg-cell");
    assert.equal(cells.length, 3);
    assert.ok(cells[0].classList.contains("is-cover"));
    assert.equal(t.$$(".photo-grid .pg-add").length, 2, "拍照/选图方格");
    assert.equal(t.$$(".photo-grid .pg-add input[type=file]").length, 2);
    t.click(t.$('[data-act="form-photo-cover"][data-i="2"]')); await settle();
    assert.equal(t.$$(".photo-grid .pg-cell img")[0].getAttribute("data-photo-path"), "u/it2/c.jpg", "设为封面后排第一");
    t.click(t.$('.pg-del[data-i="1"]')); await settle();
    assert.equal(t.$$(".photo-grid .pg-cell").length, 2);
    t.click(t.$('.modal-head-sticky [data-act="item-save"]')); await settle(); await settle();
    assert.deepEqual(Array.from(t.sb.__tables.wh_items.find((r) => r.id === "it2").photos), ["u/it2/c.jpg", "u/it2/b.jpg"]);
  } finally { t.close(); }
});

test("v31 刷新回到原页面：详情/盘点历史分段/编辑表单都能恢复", async () => {
  const t = await boot();
  let store;
  try {
    await login(t);
    await openDetail(t, "it1");
    await tick(400);
    store = { warehouse_route: t.w.sessionStorage.getItem("warehouse_route") };
    assert.ok(store.warehouse_route, "已保存路由");
  } finally { t.close(); }
  const t2 = await boot({ sessionStore: store });
  try {
    await login(t2);
    assert.ok(t2.$(".modal-ledger-detail"), "刷新后详情仍打开");
    t2.click(t2.$('.modal-ledger-detail [data-act="modal-close"]')); await settle();
    t2.click(t2.$('.main-nav [data-v="count"]')); await settle();
    t2.click(t2.$('.seg [data-v="history"]')); await settle();
    await tick(400);
    store = { warehouse_route: t2.w.sessionStorage.getItem("warehouse_route") };
  } finally { t2.close(); }
  const t3 = await boot({ sessionStore: store });
  try {
    await login(t3);
    assert.ok(t3.$('.main-nav [data-v="count"]').classList.contains("active"));
    assert.ok(t3.$('.seg [data-v="history"]').classList.contains("active"), "历史报表分段恢复");
    assert.equal(t3.$(".modal-ledger-detail"), null);
    t3.click(t3.$('.main-nav [data-v="items"]')); await settle();
    t3.click(t3.$('.toolbar [data-act="item-new"]')); await settle();
    t3.type("form.name", "未保存的草稿");
    await tick(400);
    store = { warehouse_route: t3.w.sessionStorage.getItem("warehouse_route") };
  } finally { t3.close(); }
  const t4 = await boot({ sessionStore: store });
  try {
    await login(t4);
    assert.ok(t4.$(".modal-item"), "编辑表单恢复");
    assert.equal(t4.$('[data-bind="form.name"]').value, "未保存的草稿");
  } finally { t4.close(); }
});

test("v31 拍照/选图：所有文件输入都在 label 内且隐藏、逐个直接绑定；选择器打开期间不重绘不刷新", async () => {
  const t = await boot();
  try {
    await login(t);
    const css = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    assert.match(css, /\.padd input\[type=file\][^{]*\{display:none!important\}/);
    assert.match(css, /\.issues-photo-btn input\[type=file\]\{display:none!important\}/);
    t.click(t.$('.toolbar [data-act="item-new"]')); await settle();
    const check = () => t.$$('input[type="file"][data-photo]').forEach((inp) => {
      assert.ok(inp.closest("label"), "input 在 label 内");
      assert.ok(inp.__htBound, "直接绑定 change: " + inp.dataset.photo);
    });
    check();
    assert.equal(t.$$('.modal-item input[type="file"][capture]').length, 1, "拍照(capture)");
    assert.equal(t.$$('.modal-item input[type="file"]:not([capture])').length, 1, "选图");
    const lbl = t.$(".modal-item label.padd-cam");
    const inp = lbl.querySelector("input");
    t.click(lbl);
    // 模拟从相机返回：focus/visibilitychange + 外部状态变化触发重绘
    let selects = 0;
    const orig = t.sb.from;
    t.sb.from = function (tb) { selects++; return orig.call(t.sb, tb); };
    t.w.dispatchEvent(new t.w.Event("focus"));
    t.w.document.dispatchEvent(new t.w.Event("visibilitychange"));
    t.w.htDebug.ui.form.name = "x"; t.w.htDebug.renderOverlay();
    await settle();
    assert.equal(selects, 0, "选择器打开期间不拉云端");
    assert.strictEqual(t.$(".modal-item label.padd-cam input"), inp, "等待文件的 input 未被替换");
    // 文件到达（change）后恢复重绘
    inp.dispatchEvent(new t.w.Event("change"));
    await settle();
    assert.equal(t.$('[data-bind="form.name"]').value, "x", "延后的重绘已执行");
    t.sb.from = orig;
    // 领用页与入库弹层的文件输入
    t.click(t.$('.modal-head-sticky [data-act="modal-close"]')); await settle();
    t.click(t.$('.main-nav [data-v="issues"]')); await settle();
    assert.equal(t.$$('.issues-search-row input[type="file"][data-photo="issue-search"]').length, 2);
    check();
    t.click(t.$('.main-nav [data-v="items"]')); await settle();
    await openDetail(t, "it1");
    t.click(t.$('.detail-actions [data-act="item-receive"]')); await settle();
    assert.equal(t.$$('.modal-receipt input[type="file"][data-photo="receipt"]').length, 2);
    check();
  } finally { t.close(); }
});

const CAT_SEED = () => {
  const cats = [["A", "A类 - 重点工具"], ["B", "B类 - 耗材"], ["C", "C类 - 电气"], ["D", "D类 - 螺栓紧固件"]];
  return {
    wh_categories: cats.map(([id, name]) => ({ id, name })),
    wh_locations: [{ id: "l1", name: "Ab2" }],
    wh_persons: [],
    wh_items: cats.map(([id], i) => ({ id: "ci" + id, name: "物料" + id, code: "", category: id, type: "", location: "Ab2",
      qty: i + 1, unit: "个", responsible: "", remark: "", photos: [], stocks: [{ loc: "Ab2", qty: i + 1 }], updated_at: "2026-10-01T00:00:00Z" })),
  };
};
test("v31 台账分类条：点 A–D 每个分类都正确筛选，重绘/同步/刷新后仍保持（不跳回全部物料）", async () => {
  for (const cid of ["A", "B", "C", "D"]) {
    const t = await boot({ tables: CAT_SEED() });
    let store;
    try {
      await login(t);
      const chip = t.$('.shelf-rail-mobile [data-act="ledger-filter"][data-v="' + cid + '"]');
      assert.ok(chip, "分类条有 " + cid);
      assert.ok(t.$(".shelf-rail-mobile").hasAttribute("data-keep-scroll"), "分类条重绘保持横向滚动");
      t.click(chip); await settle();
      const rows = () => t.$$('tr[data-act="item-view"]').map((r) => r.dataset.id);
      assert.deepEqual(rows(), ["ci" + cid], cid + " 只显示本类");
      assert.ok(t.$('.shelf-rail-mobile [data-v="' + cid + '"]').classList.contains("active"));
      assert.ok(!t.$('.shelf-rail-mobile [data-v="all"]').classList.contains("active"), "不跳回全部物料");
      t.w.htDebug.render(); await settle();
      t.w.document.dispatchEvent(new t.w.Event("visibilitychange")); await settle(); await settle();
      assert.deepEqual(rows(), ["ci" + cid], cid + " 重绘/同步后仍筛选");
      store = { warehouse_route: t.w.sessionStorage.getItem("warehouse_route") };
      assert.match(store.warehouse_route, new RegExp('"ledgerFilter":"' + cid + '"'), "点分类后立即保存");
    } finally { t.close(); }
    const t2 = await boot({ tables: CAT_SEED(), sessionStore: store });
    try {
      await login(t2);
      assert.deepEqual(t2.$$('tr[data-act="item-view"]').map((r) => r.dataset.id), ["ci" + cid], cid + " 刷新后仍筛选");
      assert.ok(t2.$('.shelf-rail-mobile [data-v="' + cid + '"]').classList.contains("active"), cid + " 刷新后高亮");
    } finally { t2.close(); }
  }
});

test("v31 SW 自动刷新：每个版本最多一次，用户操作中不刷新", () => {
  const src = fs.readFileSync(path.join(ROOT, "assets", "js", "app.js"), "utf8");
  const blk = src.slice(src.indexOf('addEventListener("controllerchange"'), src.indexOf('addEventListener("controllerchange"') + 1400);
  assert.match(blk, /ht_sw_reloaded/);
  assert.match(blk, /done === ver\) return/);
  assert.match(blk, /!touched/);
  assert.match(blk, /visibilitychange/);
  assert.match(blk, /filePickActive\(\)/);
});

test("v31 返回键关闭 3D 不会再多退一步（不退出应用）", async () => {
  const t = await boot();
  try {
    await login(t);
    let backs = 0;
    t.w.history.back = () => { backs++; };
    t.click(t.$('.main-nav [data-act="open-3d"]')); await settle();
    assert.ok(t.$("#view3d"), "3D 打开");
    t.w.dispatchEvent(new t.w.PopStateEvent("popstate", { state: null })); await settle();
    assert.equal(t.$("#view3d"), null, "返回键关闭 3D");
    assert.equal(backs, 0, "关闭 3D 时没有额外 history.back()");
    t.click(t.$('.main-nav [data-act="open-3d"]')); await settle();
    t.click(t.$('[data-act="close-3d"]')); await settle();
    assert.equal(backs, 1, "点关闭按钮时回收历史条目一次");
  } finally { t.close(); }
});
