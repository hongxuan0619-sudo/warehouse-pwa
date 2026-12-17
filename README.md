# warehouse-pwa

A mobile-first warehouse inventory PWA for small teams: stock ledger, issue/receipt
records, blind stocktaking, item photos, multi-location stock, guest read-only view,
and a 3D shelf navigation view. It runs as a static site and uses your own
[Supabase](https://supabase.com) project (Auth + Postgres + Storage) as the backend.
Installable on Android/desktop as a PWA — no app store, no build step.

> This is a small, real-world project maintained by its author and used in daily
> warehouse work. The UI language is currently Simplified Chinese.

<!-- Screenshots: add your own under docs/screenshots/ and link them here. -->

## Features

- **Stock ledger** — items with category, type, unit, responsible person, remarks,
  multiple photos per item, search and category filtering.
- **Multi-location stock** — one item split across several shelf locations
  (e.g. `A-2 ×4 + B-1 ×3`), totals computed automatically, issue from a chosen
  location or auto-allocated in order, per-location shortage checks.
- **Issues & receipts** — checkout records with photo receipts, returns restore
  stock to the original location.
- **Blind stocktaking** — count sessions that hide book quantities while counting,
  then reconcile differences.
- **Guest read-only mode** — visitors can browse/search stock without logging in;
  all write controls are hidden and row-level security enforces read-only access.
- **Admin account** — email/password login (Supabase Auth), per-account data
  isolation via RLS, multi-device sync of the same ledger.
- **3D shelf view** — bundled Three.js scene (`3d/`) to navigate zones/aisles/shelves
  and jump back into the ledger filtered by location.
- **PWA** — standalone install, offline shell via service worker, safe-area aware
  mobile layout, JSON backup export.

## Quick start (local preview)

Any static file server works:

```bash
cd warehouse-pwa
python3 -m http.server 8080
# open http://localhost:8080
```

Without backend configuration the app shows a "Backend not configured" notice
instead of failing silently.

## Backend setup (bring your own Supabase)

1. Create a free project at [supabase.com](https://supabase.com).
2. In the SQL editor, run the files in `sql/` in numeric order
   (`01` → `31`). They create the `wh_*` tables, RLS policies, the private
   `item-photos` storage bucket, guest read-only access, multi-location columns
   and receipt-photo support. Replace the placeholder owner UUID in
   `sql/11_guest_access.sql` with your admin account's UUID if you enable the
   guest view.
3. Edit `assets/js/config.js` with your project URL and anon key:

   ```js
   window.WAREHOUSE_CONFIG = {
     supabaseUrl: "https://YOUR-PROJECT.supabase.co",
     supabaseAnonKey: "YOUR-ANON-KEY",
     useSameOriginProxy: false
   };
   ```

   The anon key is designed to be public in browser apps; data protection comes
   from the row-level security policies in `sql/`. Never put a `service_role`
   key in this file.
4. Register your admin account from the login screen, then sign in.

### Optional same-origin proxy

`functions/sb/[[path]].js` is a Cloudflare Pages Function that proxies
`/sb/*` to your Supabase project for networks where direct access is unreliable.
Set the `SUPABASE_URL` environment variable and flip `useSameOriginProxy` to
`true` in `config.js` if you deploy it.

## Deploy

The whole folder is static — deploy to Cloudflare Pages, GitHub Pages, Netlify,
or any static host. Serve over HTTPS so the PWA install and service worker work.

## Tests

```bash
cd tests
npm install
npm test
```

Node's built-in test runner + jsdom + an in-memory Supabase mock; no real
backend needed. Covers core stock logic, multi-location merging/deduction,
guest read-only guarantees and the 3D view messaging.

## Project layout

```
index.html            app shell + styles
assets/js/app.js      application logic (single file, no build step)
assets/js/config.js   your Supabase settings (placeholders by default)
assets/vendor/        bundled Supabase JS client
3d/                   bundled 3D shelf navigation scene
sql/                  database schema, RLS policies, migrations (run in order)
functions/sb/         optional Cloudflare Pages same-origin proxy
tests/                unit + smoke tests
sw.js                 service worker (offline shell)
manifest.webmanifest  PWA manifest
```

## License

[MIT](LICENSE)
