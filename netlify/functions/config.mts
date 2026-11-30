import { getStore } from "@netlify/blobs";
import type { Config } from "@netlify/functions";

// One shared JSON document holds products (with small inline images),
// staff initials and label settings. Writes need the ADMIN_PIN.
const KEY = "config";
const store = () => getStore({ name: "date-labels", consistency: "strong" });

export default async (req: Request) => {
  const url = new URL(req.url);
  const pin = Netlify.env.get("ADMIN_PIN");

  if (req.method === "GET") {
    const data = await store().get(KEY, { type: "json" });
    return Response.json(data ?? null, { headers: { "cache-control": "no-store" } });
  }

  if (!pin) {
    return Response.json({ error: "ADMIN_PIN is not set on Netlify" }, { status: 500 });
  }
  if (req.headers.get("x-admin-pin") !== pin) {
    return Response.json({ error: "Wrong PIN" }, { status: 401 });
  }

  // POST /api/config?check=1 just verifies the PIN.
  if (req.method === "POST" && url.searchParams.get("check")) {
    return Response.json({ ok: true });
  }

  if (req.method === "PUT") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || !Array.isArray((body as any).products)) {
      return Response.json({ error: "Invalid config" }, { status: 400 });
    }
    (body as any).updatedAt = new Date().toISOString();
    await store().setJSON(KEY, body);
    return Response.json({ ok: true, updatedAt: (body as any).updatedAt });
  }

  return new Response("Method not allowed", { status: 405 });
};

export const config: Config = {
  path: "/api/config",
  method: ["GET", "POST", "PUT"],
};
