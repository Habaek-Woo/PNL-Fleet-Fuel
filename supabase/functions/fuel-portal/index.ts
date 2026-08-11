import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SURL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,OPTIONS", "access-control-allow-headers": "*" };

// PostgREST caps every response at db-max-rows (Supabase default 1000), so `limit=100000` silently
// dropped ~92 rows and left some vessels (e.g. Viana) stale. Page with Range headers until exhausted.
// ponytail: PAGE matches the 1000 cap; stable order (report_ts,id) so page boundaries don't dup/skip
// rows that share a timestamp. Scales to any row count without touching the project's Max-Rows setting.
async function fetchAll(view: string): Promise<any[]> {
  const PAGE = 1000, out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(`${SURL}/rest/v1/${view}?select=*&order=report_ts.asc,id.asc`, {
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Range: `${from}-${from + PAGE - 1}` },
    });
    const chunk = await r.json();
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    out.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return out;
}

import { verifyUser, isAdminUser } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  // One way in: a valid Supabase login. The pw=/k= shared passwords are gone — they leaked the whole fleet (and admin
  // prices) to anyone who had the URL, and every caller now sends a user JWT.
  const user = await verifyUser(req);
  if (!user) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { ...CORS, "content-type": "application/json" } });
  const isAdmin = isAdminUser(user); // server-set app_metadata.role; users cannot edit it
  let rows = await fetchAll("vw_fuel_rows");
  if (!isAdmin) rows = rows.map((x: any) => ({ ...x, price: 0 }));
  return new Response(JSON.stringify(rows), { headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
});
