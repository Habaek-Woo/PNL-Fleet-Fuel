import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const PW = "PNLfuel2026";
const ADMINPW = "PNLadmin2016";
const SURL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,OPTIONS", "access-control-allow-headers": "*" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  if (u.searchParams.get("pw") !== PW) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { ...CORS, "content-type": "application/json" } });
  const isAdmin = u.searchParams.get("k") === ADMINPW;
  const r = await fetch(`${SURL}/rest/v1/vw_fuel_rows?select=*&limit=100000`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  let rows: any = await r.json();
  if (!isAdmin && Array.isArray(rows)) rows = rows.map((x: any) => ({ ...x, price: 0 }));
  return new Response(JSON.stringify(rows), { headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
});
