"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./load-core")();

// vm 上下文的对象原型不同，deepEqual 前先 JSON 化
const P = (x) => JSON.parse(JSON.stringify(x));
const mk = (over) => ({ ...C.defaultData(), ...over });
const item = (o) => ({ id: "i1", name: "扳手", qty: 10, unit: "把", location: "A-1/B-2",
  stocks: [{ loc: "A-1", qty: 4 }, { loc: "B-2", qty: 6 }], ...o });

test("core exports exist", () => {
  for (const k of ["defaultData", "issueError", "withIssue", "withoutIssue", "mergeStocks", "stocksTotal"]) {
    assert.equal(typeof C[k], "function", k);
  }
});

test("stocksTotal / mergeStocks", () => {
  assert.equal(C.stocksTotal([{ loc: "A", qty: 2 }, { loc: "B", qty: "3" }]), 5);
  assert.equal(C.stocksTotal(undefined), 0);
  const m = C.mergeStocks([{ loc: "A-1", qty: 2 }, { loc: " A-1 ", qty: 3 }, { loc: "B", qty: -5 }, { loc: "", qty: 0 }]);
  assert.deepEqual(P(m), [{ loc: "A-1", qty: 5 }, { loc: "B", qty: 0 }]);
});

test("itemStocks falls back to legacy location/qty", () => {
  assert.deepEqual(P(C.itemStocks({ location: "C-3", qty: 7 })), [{ loc: "C-3", qty: 7 }]);
});

test("unitOf / catName", () => {
  assert.equal(C.unitOf(""), "个");
  assert.equal(C.unitOf("箱"), "箱");
  assert.equal(C.catName({ categories: [{ id: "c1", name: "工具" }] }, "c1"), "工具");
  assert.equal(C.catName({ categories: [] }, "zz"), "zz");
});

test("issueError validations", () => {
  const it = item();
  assert.match(C.issueError(null, 1, "张", ""), /选择货物/);
  assert.match(C.issueError(it, 1, "  ", ""), /领取人/);
  assert.match(C.issueError(it, 0, "张", ""), /大于 0/);
  assert.match(C.issueError(it, 11, "张", ""), /不能领这么多/);
  assert.match(C.issueError(it, 5, "张", "A-1"), /A-1 货位只有 4/);
  assert.match(C.issueError(it, 1, "张", "Z-9"), /货位不存在/);
  assert.equal(C.issueError(it, 4, "张", "A-1"), "");
  assert.equal(C.issueError(it, 10, "张", ""), "");
});

test("withIssue: specific location decreases only that stock", () => {
  const it = item();
  const d = mk({ items: [it], persons: [] });
  const out = C.withIssue(d, it, { qty: 3, person: " 李四 ", time: "2026-10-19T00:00:00.000Z", note: " 检修 ", loc: "B-2" });
  const row = out.items[0];
  assert.deepEqual(P(row.stocks), [{ loc: "A-1", qty: 4 }, { loc: "B-2", qty: 3 }]);
  assert.equal(row.qty, 7);
  assert.equal(out.issues.length, 1);
  assert.equal(out.issues[0].person, "李四");
  assert.equal(out.issues[0].note, "检修");
  assert.equal(out.issues[0].loc, "B-2");
  assert.deepEqual(P(out.persons), ["李四"]);
  assert.equal(out.revision, d.revision + 1);
  // 原对象不被修改
  assert.equal(d.items[0].qty, 10);
});

test("withIssue: auto allocation drains stocks in order", () => {
  const it = item();
  const out = C.withIssue(mk({ items: [it] }), it, { qty: 7, person: "王", time: "2026-10-19T00:00:00.000Z", note: "", loc: "" });
  assert.deepEqual(P(out.items[0].stocks), [{ loc: "A-1", qty: 0 }, { loc: "B-2", qty: 3 }]);
  assert.equal(out.items[0].qty, 3);
  assert.equal(out.issues[0].loc, "A-1");
});

test("withoutIssue restores stock when asked, not otherwise", () => {
  const it = item();
  const d1 = C.withIssue(mk({ items: [it] }), it, { qty: 3, person: "王", time: "2026-10-19T00:00:00.000Z", note: "", loc: "A-1" });
  const issue = d1.issues[0];
  const restored = C.withoutIssue(d1, issue, true);
  assert.equal(restored.issues.length, 0);
  assert.equal(restored.items[0].qty, 10);
  assert.deepEqual(P(restored.items[0].stocks), [{ loc: "A-1", qty: 4 }, { loc: "B-2", qty: 6 }]);
  const purged = C.withoutIssue(d1, issue, false);
  assert.equal(purged.issues.length, 0);
  assert.equal(purged.items[0].qty, 7);
});

test("locationOptions collects from locations, items and stocks", () => {
  const d = mk({ locations: [{ id: "l1", name: "A-1" }], items: [item({ location: "Q-1" })] });
  const opts = C.locationOptions(d);
  for (const n of ["A-1", "B-2", "Q-1"]) assert.ok(opts.includes(n), n);
});

test("monthIssues only returns this month", () => {
  const now = new Date().toISOString();
  const d = mk({ issues: [{ id: "a", time: now }, { id: "b", time: "2001-01-01T00:00:00.000Z" }] });
  assert.deepEqual(P(C.monthIssues(d).map((x) => x.id)), ["a"]);
});

test("normalizeRemote tolerates garbage", () => {
  const out = C.normalizeRemote(null);
  assert.ok(Array.isArray(out.items) && Array.isArray(out.issues));
  const out2 = C.normalizeRemote({ items: [{ id: "x", name: "n", qty: 2 }] });
  assert.equal(out2.items.length, 1);
});


test("DEFAULT_AISLE_LOCATIONS 与 3D 过道库位对齐", () => {
  assert.ok(Array.isArray(C.DEFAULT_AISLE_LOCATIONS));
  assert.equal(C.DEFAULT_AISLE_LOCATIONS.length, 4);
  const names = C.DEFAULT_AISLE_LOCATIONS.map((x) => x.name);
  for (const n of ["仓库C侧过道", "仓库A-B南侧过道", "仓库C-D间过道", "仓库D东侧过道"]) {
    assert.ok(names.includes(n), n);
  }
  const ids = C.DEFAULT_AISLE_LOCATIONS.map((x) => x.id);
  assert.ok(ids.includes("aisle-wh-c-east"));
  assert.ok(ids.includes("aisle-wh-cd-corner"));
  assert.ok(ids.includes("aisle-wh-d-east"));
  assert.ok(!ids.includes("aisle-eq-cross"));
});

/* ---------- 货位编码 Ab2 ---------- */
test("货位编码：生成（A/B/C a-c、D a-d；A/B/D 1-5 层、C 1-4 层）", () => {
  assert.equal(C.slotCode("A", 1, 2), "Ab2");
  assert.equal(C.slotCode("c", 2, 4), "Cc4");
  assert.equal(C.slotCode("D", 3, 5), "Dd5");
  assert.equal(C.slotCode("C", 2, 5), "", "C 只有 4 层");
  assert.equal(C.slotCode("A", 3, 1), "", "A 只有 a-c");
  assert.equal(C.slotCode("B", 3, 1), "", "B 只有 a-c");
  assert.equal(C.slotCode("C", 3, 1), "", "C 只有 a-c");
  assert.equal(C.slotCode("D", 4, 1), "", "D 只有 a-d");
  assert.equal(C.slotCode("E", 0, 1), "");
  assert.equal(C.slotCode("A", 0, 0), "");
  assert.equal(C.slotCode("A", 0, 6), "");
  assert.equal(C.slotCode("A", -1, 1), "");
  assert.equal(C.slotCode("A", 0.5, 1), "");
});

test("货位编码：解析（大小写不敏感）与非法输入", () => {
  const p = C.parseSlot("aB2");
  assert.deepEqual(JSON.parse(JSON.stringify(p)), { shelf: "A", bayIndex: 1, bayLetter: "b", level: 2, code: "Ab2" });
  assert.equal(C.parseSlot(" ab2 ").code, "Ab2");
  assert.equal(C.parseSlot("A-b-2").code, "Ab2");
  assert.equal(C.parseSlot("CC4").code, "Cc4");
  assert.equal(C.parseSlot("dd5").code, "Dd5");
  assert.equal(C.parseSlot("Ac5").code, "Ac5");
  for (const bad of ["", null, undefined, "Ad1", "Bd1", "Cd2", "Cc5", "Ca5", "De1", "Ae5", "Ab0", "Ab6", "Ab10", "Eb2", "A2", "A-2", "Ab", "2Ab", "A区-01", "仓库C侧过道", "Abc2"]) {
    assert.equal(C.parseSlot(bad), null, String(bad));
  }
});

test("货位编码：全集 62 个且互不重复，A/B 15、C 12、D 20", () => {
  const all = C.allSlotCodes();
  assert.equal(all.length, 62);
  assert.equal(new Set(all).size, all.length);
  const by = (s) => all.filter((c) => c[0] === s).length;
  assert.deepEqual([by("A"), by("B"), by("C"), by("D")], [15, 15, 12, 20]);
  assert.ok(all.includes("Dd5") && all.includes("Cc4") && !all.includes("Cc5") && !all.includes("Ad1"));
  assert.ok(all.every((c) => C.parseSlot(c) && C.parseSlot(c).code === c));
});

test("货位兼容：canonLoc 规范合法编码，旧位置原样；slotProblem 只拦形似编码的非法值", () => {
  assert.equal(C.canonLoc("ab2"), "Ab2");
  assert.equal(C.canonLoc("A-1"), "A-1");
  assert.equal(C.canonLoc("A区-01"), "A区-01");
  assert.equal(C.canonLoc("仓库C侧过道"), "仓库C侧过道");
  assert.equal(C.canonLocText("ab2/cC1/A-1"), "Ab2/Cc1/A-1");
  assert.match(C.slotProblem("Cd2"), /C 货架竖节为 a-c/);
  assert.match(C.slotProblem("Ad1"), /A 货架竖节为 a-c/);
  assert.match(C.slotProblem("Cc5"), /C 货架竖节为 a-c，层数 1-4/);
  assert.match(C.slotProblem("De1"), /D 货架竖节为 a-d，层数 1-5/);
  assert.match(C.slotProblem("Ab6"), /层数 1-5/);
  assert.equal(C.slotProblem("Dd5"), "");
  assert.equal(C.slotProblem("Cc4"), "");
  assert.equal(C.slotProblem("Ab2"), "");
  assert.equal(C.slotProblem("A-1"), "");
  assert.equal(C.slotProblem("A区-01"), "");
  assert.equal(C.slotProblem(""), "");
});

test("货位兼容：itemStocks/mergeStocks 规范大小写、不丢旧数据；按货位搜索大小写不敏感", () => {
  const item = { id: "1", name: "液压管", code: "H-01", location: "ab2/A-1", qty: 9,
    stocks: [{ loc: "ab2", qty: 4 }, { loc: "A-1", qty: 5 }] };
  assert.deepEqual(JSON.parse(JSON.stringify(C.itemStocks(item))), [{ loc: "Ab2", qty: 4 }, { loc: "A-1", qty: 5 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(C.mergeStocks([{ loc: "ab2", qty: 1 }, { loc: "Ab2", qty: 2 }, { loc: "旧架", qty: 3 }]))),
    [{ loc: "Ab2", qty: 3 }, { loc: "旧架", qty: 3 }]);
  assert.ok(C.itemInLoc(item, "AB2"));
  assert.ok(C.itemInLoc(item, "A-1"));
  assert.ok(!C.itemInLoc(item, "Ab3"));
  for (const q of ["ab2", "AB2", "Ab2", "a-b-2", "A-1", "a-1"]) assert.ok(C.locQueryMatches(item, q), q);
  assert.ok(!C.locQueryMatches(item, "cc1"));
  // 仅有旧 location（无 stocks）
  const legacy = { id: "2", name: "扳手", code: "", location: "B区-工具柜", qty: 2 };
  assert.ok(C.locQueryMatches(legacy, "b区-工具柜"));
  assert.deepEqual(JSON.parse(JSON.stringify(C.itemStocks(legacy))), [{ loc: "B区-工具柜", qty: 2 }]);
});

test("slotItemsFor：按货位列出物料（访客数据）", () => {
  // 在 vm 里没有 state.guest 数据时返回空数组而不抛错
  assert.ok(Array.isArray(C.slotItemsFor("Ab2")));
});

test("云端配置：开源版默认占位符，用户在 config.js 自备后端；同域代理路径 /sb", () => {
  assert.equal(C.DEFAULT_CLOUD_URL, "YOUR_SUPABASE_URL");
  assert.equal(C.DEFAULT_CLOUD_KEY, "YOUR_SUPABASE_ANON_KEY");
  assert.equal(C.CLOUD_PROXY_PATH, "/sb");
  // Node 无 location → 直连
  assert.equal(C.resolveCloudUrl(), C.DEFAULT_CLOUD_URL);
});

test("friendlyCloudError：网络失败给中文提示；登录捕获 throw；走同域代理", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "assets", "js", "app.js"), "utf8");
  assert.match(src, /无法连接云端数据库（网络失败）/);
  assert.match(src, /Failed to fetch\|NetworkError/);
  const auth = src.slice(src.indexOf("async function authSignIn"), src.indexOf("async function authSignOut"));
  assert.match(auth, /catch \(err\)/);
  assert.match(src, /location\.origin \+ CLOUD_PROXY_PATH/);
  assert.match(src, /functions\/sb|CLOUD_PROXY_PATH = "\/sb"/);
});

test("单位选项：常量 ∪ 自定义 ∪ 物料已用；rememberCustomUnit 持久化", () => {
  assert.ok(C.UNITS.includes("个"));
  C.rememberCustomUnit("捆");
  C.rememberCustomUnit("个"); // 常量不入自定义
  assert.ok(C.loadCustomUnits().includes("捆"));
  assert.ok(!C.loadCustomUnits().includes("个"));
  assert.ok(C.unitOptions().includes("捆"));
  assert.ok(C.unitOptions().includes("个"));
});

test("分类/责任人选项来自现有数据", () => {
  assert.ok(typeof C.categoryOptions === "function");
  assert.ok(typeof C.personOptions === "function");
});

test("aHashFromImageData + hammingDistance", () => {
  const C = require("./load-core")();
  assert.equal(typeof C.aHashFromImageData, "function");
  // 8x8 solid gray-ish via ImageData-like
  const data = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    const v = i < 32 ? 0 : 255;
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  const hash = C.aHashFromImageData({ data, width: 8, height: 8 });
  assert.equal(hash.length, 64);
  assert.equal(C.hammingDistance(hash, hash), 0);
  assert.ok(C.hammingDistance(hash, "0".repeat(64)) > 0);
});
