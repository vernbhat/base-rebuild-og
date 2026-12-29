const API_PATHS = new Set(["/api/goofy", "/api/scan", "/api/align"]);

export async function onRequest({ request, env }) {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || !API_PATHS.has(path)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  if (!env.BASE_API_URL) {
    return Response.json({ error: "Hosted API is not configured" }, { status: 503 });
  }

  let base;
  try {
    base = new URL(env.BASE_API_URL);
  } catch {
    return Response.json({ error: "Hosted API URL is invalid" }, { status: 503 });
  }
  if (base.protocol !== "https:" || base.username || base.password) {
    return Response.json({ error: "Hosted API must use an HTTPS origin" }, { status: 503 });
  }

  try {
    const body = await request.arrayBuffer();
    if (body.byteLength > 16 * 1024 * 1024) {
      return Response.json({ error: "Request body is too large" }, { status: 413 });
    }
    const target = new URL(path.slice(1), base.href.endsWith("/") ? base : `${base.href}/`);
    const upstream = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": request.headers.get("Content-Type") || "application/json" },
      body
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "application/json",
        "Cache-Control": "no-store"
      }
    });
  } catch {
    return Response.json({ error: "Hosted API is temporarily unavailable" }, { status: 502 });
  }
}
