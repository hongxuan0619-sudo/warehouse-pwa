# warehouse-pwa 回归测试

无需真实 Supabase、无需浏览器下载：Node 20 内置 test runner + jsdom + 内存 mock。

```
cd tests && npm install && npm test
```

- `unit.test.js`：在 vm 中加载 `assets/js/app.js`，测试纯业务逻辑（领用扣减、多货位合并、校验等）。
- `smoke.test.js`：jsdom 加载真实 `index.html` + `app.js`，`mock-supabase.js` 替身：登录门、访客只读（无写控件、无写请求）、新增/编辑多货位、领用扣减、超量拒绝。
- 未覆盖：真实 RLS/隔离（需测试库）、样式/布局、照片上传、盘点流程。
