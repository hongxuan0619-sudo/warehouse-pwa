"use strict";
// 极简内存版 supabase-js 替身：auth + from().select/upsert/insert/delete + storage。无任何网络。
function createMock(opts = {}) {
  const tables = { wh_categories: [], wh_locations: [], wh_persons: [], wh_items: [], wh_issues: [], wh_count_sessions: [], wh_count_lines: [], ...(opts.tables || {}) };
  const writes = []; // 记录所有写操作，供断言（如访客不应有写）
  const listeners = [];
  let session = opts.session || null;
  const user = { id: "00000000-0000-0000-0000-000000000001", email: "admin@example.test" };
  const keyOf = (r) => r.id !== undefined ? r.id : r.name;

  function query(table) {
    const q = { filters: [], op: "select", payload: null };
    const run = () => {
      const rows = tables[table] || (tables[table] = []);
      const match = (r) => q.filters.every((f) => f(r));
      if (q.op === "select") return { data: rows.filter(match).map((r) => ({ ...r })), error: null };
      writes.push({ table, op: q.op });
      if (q.op === "upsert") {
        if (table === "wh_persons") {
          const conf = (q.onConflict || "");
          const cols = conf.split(",").map((s) => s.trim()).filter(Boolean);
          if (cols.includes("id") || !cols.includes("name")) {
            return { data: null, error: { message: 'column "id" does not exist', code: "42703" } };
          }
          for (const p of q.payload) {
            if (!("name" in p) || ("id" in p && p.id !== undefined && Object.keys(p).includes("id") && conf.includes("id"))) {
              /* payload ok if only user_id+name */
            }
            const i = rows.findIndex((r) => r.name === p.name && r.user_id === p.user_id);
            if (i >= 0) rows[i] = { ...rows[i], ...p }; else rows.push({ user_id: p.user_id, name: p.name });
          }
        } else {
          for (const p of q.payload) {
            const i = rows.findIndex((r) => keyOf(r) === keyOf(p));
            if (i >= 0) rows[i] = { ...rows[i], ...p }; else rows.push({ ...p });
          }
        }
      } else if (q.op === "insert") q.payload.forEach((p) => rows.push({ ...p }));
      else if (q.op === "delete") {
        if (table === "wh_persons" && q.filters.some((f) => f.__col === "id")) {
          return { data: null, error: { message: 'column "id" does not exist', code: "42703" } };
        }
        tables[table] = rows.filter((r) => !match(r));
      }
      return { data: null, error: null };
    };
    const api = {
      select() { return api; },
      order() { return api; },
      upsert(p, opts) { q.op = "upsert"; q.payload = Array.isArray(p) ? p : [p]; q.onConflict = (opts && opts.onConflict) || ""; return api; },
      insert(p) { q.op = "insert"; q.payload = Array.isArray(p) ? p : [p]; return api; },
      delete() { q.op = "delete"; return api; },
      in(col, vals) { const f = (r) => vals.includes(r[col]); f.__col = col; q.filters.push(f); return api; },
      eq(col, v) { const f = (r) => r[col] === v; f.__col = col; q.filters.push(f); return api; },
      then(res, rej) { return Promise.resolve().then(run).then(res, rej); },
    };
    return api;
  }

  const client = {
    __tables: tables, __writes: writes,
    from: query,
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      signInWithPassword: async ({ email, password }) => {
        if (email === user.email && password === (opts.password || "correct-horse")) {
          session = { user };
          listeners.forEach((l) => l("SIGNED_IN", session));
          return { data: { session }, error: null };
        }
        return { data: null, error: { message: "Invalid login credentials" } };
      },
      signUp: async () => ({ data: { session: null }, error: null }),
      signOut: async () => { session = null; listeners.forEach((l) => l("SIGNED_OUT", null)); return { error: null }; },
      onAuthStateChange: (cb) => { listeners.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
    },
    storage: { from: () => ({
      upload: async () => ({ error: null }),
      createSignedUrls: async () => ({ data: [], error: null }),
    }) },
  };
  return client;
}
module.exports = { createMock };
