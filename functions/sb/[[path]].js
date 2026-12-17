/** 同域代理：浏览器 → /sb/* → YOUR_SUPABASE_URL/*
 *  解决国内/部分 VPN 直连 supabase.co 失败（Failed to fetch）。 */
const UPSTREAM = (typeof process !== "undefined" && process.env && process.env.SUPABASE_URL) || "YOUR_SUPABASE_URL";

export async function onRequest(context) {
  const incoming = new URL(context.request.url);
  const suffix = incoming.pathname.replace(/^\/sb\/?/, "") || "";
  const target = new URL(suffix + incoming.search, UPSTREAM + "/");

  const headers = new Headers(context.request.headers);
  headers.delete("host");
  headers.set("host", new URL(UPSTREAM).host);
  // Avoid compressing twice / hop-by-hop
  headers.delete("cf-connecting-ip");
  headers.delete("cf-ipcountry");
  headers.delete("cf-ray");
  headers.delete("cf-visitor");
  headers.delete("x-forwarded-proto");
  headers.delete("x-real-ip");
  headers.delete("content-length");

  const init = {
    method: context.request.method,
    headers,
    redirect: "manual",
  };
  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    init.body = context.request.body;
    // @ts-ignore — Workers streaming
    init.duplex = "half";
  }

  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (err) {
    return new Response(JSON.stringify({ error: "upstream_unreachable", message: String(err && err.message || err) }), {
      status: 502,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const out = new Headers(upstream.headers);
  out.set("cache-control", "no-store");
  // Same-origin for the browser; strip upstream CORS that may confuse
  out.delete("access-control-allow-origin");
  out.delete("access-control-allow-credentials");
  // Handle preflight for safety (though same-origin shouldn't need it)
  if (context.request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": incoming.origin,
        "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
        "access-control-allow-headers": context.request.headers.get("access-control-request-headers") || "*",
        "access-control-max-age": "86400",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
