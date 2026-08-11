import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS" };
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };

import { verifyUser, isAdminUser } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  // Whole endpoint is admin-only: a JWT with app_metadata.role=admin. The legacy pw+k pair is gone.
  const user = await verifyUser(req);
  if (!user) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { ...CORS, "content-type": "application/json" } });
  if (!isAdminUser(user)) return new Response(JSON.stringify({ error: "admin only" }), { status: 403, headers: { ...CORS, "content-type": "application/json" } });
  const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });

  if (req.method === "GET") {
    const r = await fetch(`${SB_URL}/rest/v1/fuel_prices?select=id,fuel_type,price,currency,effective_from,source,note&order=fuel_type.asc,effective_from.desc`, { headers: H });
    return J(await r.json());
  }
  if (req.method === "DELETE") {
    const id = u.searchParams.get("id"); if (!id) return J({ error: "id required" }, 400);
    const r = await fetch(`${SB_URL}/rest/v1/fuel_prices?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: H });
    return J({ ok: r.ok });
  }
  if (req.method === "POST") {
    let b: any; try { b = await req.json(); } catch { return J({ error: "bad json" }, 400); }
    const ft = String(b.fuel_type || "").toUpperCase();
    const price = Number(b.price);
    const eff = String(b.effective_from || "");
    if (!["FO", "DO"].includes(ft) || isNaN(price) || price <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(eff)) return J({ error: "need fuel_type FO|DO, positive price, effective_from YYYY-MM-DD" }, 400);
    const row = { fuel_type: ft, price, currency: b.currency || "PHP", effective_from: eff, source: b.source || "manual", note: b.note || null };
    const r = await fetch(`${SB_URL}/rest/v1/fuel_prices`, { method: "POST", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify(row) });
    if (!r.ok) return J({ error: await r.text() }, 500);
    return J({ ok: true, row: (await r.json())[0] });
  }
  return J({ error: "method" }, 405);
});
