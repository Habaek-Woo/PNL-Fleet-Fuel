import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { verifyUser, isAdminUser } from "../_shared/auth.ts";
const SURL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "*" };
const VMAP: Record<string,string> = {"Amelia":"12ec4a84-8621-43e7-9b40-24f0a9c4e47f","Balyena":"2d1b080d-ef33-4140-8b06-28c3d18dca2d","Bariles":"fad04c83-2b64-45bf-85f3-c4fc72149bba","Buaya":"0dba5ff2-5f92-41ea-93eb-ec16ce069fca","Dangit":"49cfa78b-c2cc-45bf-a954-f290f3daf506","Espada":"879eb14b-5885-4b96-b924-edd35699dc63","FS-2":"b355675d-2fbd-439c-b905-d8ef1bc2d34f","Gindara":"928cbab1-bb54-4d23-a34c-acc10bf5dfc8","IloIlo":"0df05c15-8050-4ca7-87ce-5f6d2c791eb7","Kanduli":"557327de-4ec2-42b9-ae65-eb9196bcab1d","Modesto":"dcec3b53-e087-4f16-a5b4-8a5eca31c436","Phil Bataan":"9b0cc9f4-447d-4922-b377-12c59a375f39","Phil Bicol":"2053770b-e68d-4c6d-bd7d-bd125a4b9297","Phil Bohol":"1ff88791-6e68-4858-a2d0-fd68badf2d8b","Phil Cebu":"a460033e-8dbd-4beb-a626-faa5ebf4c5af","Phil Laguna":"5f0905e5-8b16-4f49-9dff-841f439c905f","Phil Laoag":"277022c3-9916-41a1-b9b7-c11feab5a9c2","Phil Leyte":"98662498-6f0b-4c53-9034-9882777b8d9f","Phil Mindanao":"b7d36042-d9b5-4d86-8b89-0f0ffe7afb4b","Phil Samar":"f8181c0e-584d-4ece-abff-0fcf5a5a7435","Phil Tarlac":"f92a3817-032f-4862-a6a8-4f3e45a47d7f","Ramona":"86fb745f-9a15-40f0-8a96-4efbc2ae3116","Rosalinda":"054bd8a7-c975-4e94-9854-3e4fefab7677","Tamban":"49bf9183-b544-4553-8317-6f5108f14903","Viana":"1b45e305-b706-4330-8762-df5223cc39c5"};
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  // Was pw=/k= only — no login required at all, and k= in a URL handed out every vessel's fuel price. Now: JWT only.
  const user = await verifyUser(req);
  if (!user) return new Response('{"error":"unauthorized"}', { status: 401, headers: { ...CORS, "content-type": "application/json" } });
  const isAdmin = isAdminUser(user);
  if (req.method === "POST") {
    let b: any; try { b = await req.json(); } catch { return new Response('{"error":"bad json"}', { status: 400, headers: { ...CORS, "content-type": "application/json" } }); }
    const vid = VMAP[b.vessel] || b.vessel_id;
    if (!vid || !b.sounded_at || b.sounded_rob == null) return new Response('{"error":"missing vessel / time / rob"}', { status: 400, headers: { ...CORS, "content-type": "application/json" } });
    const r = await fetch(`${SURL}/rest/v1/tank_soundings`, { method: "POST", headers: { ...H, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify({ vessel_id: vid, sounded_at: b.sounded_at, fuel_type: b.fuel_type || "FO", sounded_rob: b.sounded_rob, sounded_by: b.sounded_by || null, method: "manual_dip", remarks: b.remarks || null }) });
    return new Response(await r.text(), { status: r.ok ? 200 : 400, headers: { ...CORS, "content-type": "application/json" } });
  }
  if (u.searchParams.get("soundings") === "1") {
    const r = await fetch(`${SURL}/rest/v1/vw_sounding_reconciliation?select=*`, { headers: H });
    return new Response(await r.text(), { headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
  }
  const r = await fetch(`${SURL}/rest/v1/vw_fuel_rows?select=*&limit=5000`, { headers: H });
  let txt = await r.text();
  if (!isAdmin) { try { const arr = JSON.parse(txt); for (const x of arr) { x.price = 0; } txt = JSON.stringify(arr); } catch (_) { /* leave */ } }
  return new Response(txt, { headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
});
