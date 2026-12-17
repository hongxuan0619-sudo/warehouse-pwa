"use strict";
// 在 Node vm 中加载 assets/js/app.js（无 DOM），返回其导出的 WarehouseCore，
// 并通过追加一行补充未导出的纯函数（不修改源文件）。
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const APP = path.join(__dirname, "..", "assets", "js", "app.js");

module.exports = function loadCore() {
  const src = fs.readFileSync(APP, "utf8") +
    "\n;globalThis.__extra={itemStocks,stocksTotal,stocksText,mergeStocks};";
  const ctx = vm.createContext({ console });
  vm.runInContext(src, ctx, { filename: "app.js" });
  return { ...ctx.WarehouseCore, ...ctx.__extra };
};
