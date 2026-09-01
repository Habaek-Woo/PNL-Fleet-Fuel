import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS" };
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
const STATUSES = ["on_hire", "off_hire", "drydock", "idle"];
// PostgREST caps every response at db-max-rows (Supabase default 1000) and says nothing when it does.
// charter_periods passed 1000 rows, so the plain fetch below returned the 1000 most recent by
// start_date and silently dropped 122 — which erased Buaya, Dangit and Ramona from the Charter tab
// entirely, because every one of their periods starts in 2022-2024 and sits in the cut tail.
// A vessel vanishing from a dropdown reads as deleted data, not as a paging limit; ops reported it
// as "nawala ang report".
// Identical bug and identical fix already in fuel-portal/index.ts (there it left Viana stale).
// ponytail: PAGE matches the 1000 cap; order carries an id tiebreaker so rows sharing a start_date
// cannot be duplicated or skipped across a page boundary.
async function fetchAllPeriods(select: string): Promise<any[]> {
  const PAGE = 1000, out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(`${SB_URL}/rest/v1/charter_periods?select=${select}&order=start_date.desc,id.asc`,
      { headers: { ...H, Range: `${from}-${from + PAGE - 1}` } });
    if (!r.ok) break;
    const chunk = await r.json();
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    out.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return out;
}
async function vesselId(name: string): Promise<string | null> { const r = await fetch(`${SB_URL}/rest/v1/vessels?name=eq.${encodeURIComponent(name)}&select=id`, { headers: H }); if (!r.ok) return null; const j = await r.json(); return j && j[0] ? j[0].id : null; }

import { verifyUser, isAdminUser } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  // Valid Supabase login only. pw=/k= deleted: a URL in a browser history handed over the fleet.
  const user = await verifyUser(req);
  if (!user) return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { ...CORS, "content-type": "application/json" } });
  const isAdmin = isAdminUser(user);
  const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });

  if (req.method === "GET") {
    if (u.searchParams.get("voydist") === "1") {
      const r = await fetch(`${SB_URL}/rest/v1/voyage_distance?select=vessel,voyage,nm,note`, { headers: H });
      return J(await r.json());
    }
    // Audit trail. Admin-only: it carries actor emails, and it is the record used when someone is
    // being accused of losing fuel. Capped at 500 — the panel shows recent activity, not forensics.
    if (u.searchParams.get("edits") === "1") {
      if (!isAdmin) return J({ error: "forbidden" }, 403);
      const rid = u.searchParams.get("row_id");
      const q = rid ? `&row_id=eq.${encodeURIComponent(rid)}` : "";
      const r = await fetch(`${SB_URL}/rest/v1/report_edits?select=id,row_id,vessel,edited_at,actor_email,actor_role,attributed_to,changes,note${q}&order=edited_at.desc&limit=500`, { headers: H });
      if (!r.ok) return J({ error: await r.text() }, 500);
      return J(await r.json());
    }
    if (u.searchParams.get("vessels") === "1") {
      const r = await fetch(`${SB_URL}/rest/v1/vessels?select=name,company,ops_officer,me,aux_sea,aux_port,pump,speed&order=name.asc`, { headers: H });
      return J(await r.json());
    }
    const rows = await fetchAllPeriods("id,status,charter_type,charterer,start_date,end_date,pays_bunkers,note,remarks,speed_kn,speed_tol_kn,created_at,updated_by,updated_at,updated_avatar,vessels(name)");
    return J((rows || []).map((x: any) => ({ id: x.id, vessel: x.vessels ? x.vessels.name : null, status: x.status, charter_type: x.charter_type, charterer: x.charterer, start_date: x.start_date, end_date: x.end_date, pays_bunkers: x.pays_bunkers, note: x.note, remarks: x.remarks, speed_kn: x.speed_kn, speed_tol_kn: x.speed_tol_kn, created_at: x.created_at, updated_by: x.updated_by, updated_at: x.updated_at, updated_avatar: x.updated_avatar })));
  }
  // Charter entry IS the cadet role (UI: "Cadet — charter updates only"), so charter writes stay open to any
  // logged-in user. Only officer/price below are admin-gated. ponytail: arbitrary-id edits are accepted — the team
  // is trusted/internal; tighten to per-owner only if that changes.
  if (req.method === "DELETE") {
    const id = u.searchParams.get("id"); if (!id) return J({ error: "id required" }, 400);
    const r = await fetch(`${SB_URL}/rest/v1/charter_periods?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: H });
    return J({ ok: r.ok });
  }
  let b: any; try { b = await req.json(); } catch { return J({ error: "bad json" }, 400); }
  if (b.set === "voydist") {
    if (!b.vessel || !b.voyage) return J({ error: "vessel & voyage required" }, 400);
    const row = { vessel: String(b.vessel), voyage: String(b.voyage), nm: (b.nm != null && !isNaN(Number(b.nm))) ? Number(b.nm) : null, note: b.note || null, logged_by: b.by || null, logged_at: new Date().toISOString() };
    const r = await fetch(`${SB_URL}/rest/v1/voyage_distance?on_conflict=vessel,voyage`, { method: "POST", headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(row) });
    if (!r.ok) return J({ error: await r.text() }, 500);
    return J({ ok: true });
  }
  if (b.set === "correct") {
    if (!b.id) return J({ error: "id required" }, 400);
    const fields: any = { corrected_by: b.by || "manual", corrected_at: new Date().toISOString() };
    if (b.rob != null && !isNaN(Number(b.rob))) fields.rob = Number(b.rob);
    if (b.location !== undefined) fields.location = b.location || null;
    if (b.reported_by !== undefined) fields.reported_by = b.reported_by || null;
    if (b.voyage !== undefined) fields.voyage = b.voyage || null;
    if (b.note !== undefined) fields.handled_note = b.note || null;
    if (b.vessel) { const vid = await vesselId(String(b.vessel)); if (vid) fields.vessel_id = vid; }

    // Read the row BEFORE patching so the audit entry can keep the old values. This app decides
    // whether fuel went missing, so "what did it say before" is the evidence, and the PATCH
    // destroys it. One extra GET per correction — corrections are rare.
    const AUDITED = ["rob", "location", "reported_by", "voyage", "handled_note"];
    let before: any = null;
    try {
      const pr = await fetch(`${SB_URL}/rest/v1/fuel_daily_log?id=eq.${encodeURIComponent(b.id)}&select=${AUDITED.join(",")},vessels(name)`, { headers: H });
      if (pr.ok) { const j = await pr.json(); before = j && j[0] ? j[0] : null; }
    } catch { /* audit is best-effort; never block the correction */ }

    const r = await fetch(`${SB_URL}/rest/v1/fuel_daily_log?id=eq.${encodeURIComponent(b.id)}`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(fields) });
    if (!r.ok) return J({ ok: false, error: await r.text() }, 500);

    // Log only what actually changed. Numbers are compared numerically so 24414 vs "24414" is not
    // recorded as an edit. Written after a successful PATCH, so the log never claims a failed edit.
    if (before) {
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const k of AUDITED) {
        if (!(k in fields)) continue;
        const a = before[k], z = fields[k];
        const same = (a == null && z == null) ||
          (typeof z === "number" ? Number(a) === Number(z) : String(a ?? "") === String(z ?? ""));
        if (!same) changes[k] = { from: a ?? null, to: z ?? null };
      }
      if (Object.keys(changes).length) {
        // actor_* come from the verified JWT. b.by is the officer the editor picked in the dialog —
        // a claim, kept separate from the fact of who was signed in.
        const entry = {
          row_id: String(b.id),
          vessel: b.vessel ? String(b.vessel) : (before.vessels ? before.vessels.name : null),
          actor_id: user?.id ?? null,
          actor_email: user?.email ?? null,
          // app_metadata only — user_metadata.role is self-settable, and a self-declared "admin"
          // label in the audit table would defeat the point of the table. isAdmin already reads
          // app_metadata; anything below admin is just "user" here, roles aren't provisioned finer.
          actor_role: isAdmin ? "admin" : "user",
          attributed_to: b.by ? String(b.by) : null,
          changes,
          note: b.note ? String(b.note) : null,
        };
        // Best-effort: a failed audit insert must not roll back or hide a successful correction.
        try {
          await fetch(`${SB_URL}/rest/v1/report_edits`, { method: "POST", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(entry) });
        } catch { /* ignore */ }
      }
    }
    return J({ ok: true });
  }
  if (b.set === "officer") {
    if (!isAdmin) return J({ error: "admin only" }, 403);
    const vid = await vesselId(String(b.vessel || "")); if (!vid) return J({ error: "unknown vessel" }, 400);
    const r = await fetch(`${SB_URL}/rest/v1/vessels?id=eq.${vid}`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify({ ops_officer: b.officer || null }) });
    return J({ ok: r.ok });
  }
  if (req.method === "POST" || req.method === "PATCH") {
    const status = String(b.status || "").toLowerCase();
    if (!STATUSES.includes(status)) return J({ error: "status must be on_hire|off_hire|drydock|idle" }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.start_date || ""))) return J({ error: "start_date YYYY-MM-DD required" }, 400);
    const end = b.end_date && /^\d{4}-\d{2}-\d{2}$/.test(b.end_date) ? b.end_date : null;
    // Speed figures from the Fixture Note. Blank/garbage → null, never 0: a 0 kn warranty would mark
    // every leg as meeting contract. Anything non-positive or unparseable is treated as "not stated".
    const kn = (x: unknown) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };
    const fields: any = { status, charter_type: b.charter_type || null, charterer: b.charterer || null, start_date: b.start_date, end_date: end, pays_bunkers: b.pays_bunkers || null, note: b.note || null, remarks: b.remarks || null, speed_kn: kn(b.speed_kn), speed_tol_kn: kn(b.speed_tol_kn), updated_by: b.updated_by || null, updated_at: new Date().toISOString(), updated_avatar: b.updated_avatar || null };
    if (req.method === "PATCH") {
      if (!b.id) return J({ error: "id required" }, 400);
      const r = await fetch(`${SB_URL}/rest/v1/charter_periods?id=eq.${encodeURIComponent(b.id)}`, { method: "PATCH", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify(fields) });
      if (!r.ok) return J({ error: await r.text() }, 500);
      return J({ ok: true });
    }
    const vid = await vesselId(String(b.vessel || ""));
    if (!vid) return J({ error: "unknown vessel: " + b.vessel }, 400);
    fields.vessel_id = vid;
    fields.created_at = new Date().toISOString(); // stamp on INSERT only — column has no DB default, so without this new rows got null created_at and couldn't sort to the top (looked "missing" after a refresh). PATCH must NOT set it (keeps the original submitted time).
    const r = await fetch(`${SB_URL}/rest/v1/charter_periods`, { method: "POST", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify(fields) });
    if (!r.ok) return J({ error: await r.text() }, 500);
    return J({ ok: true, row: (await r.json())[0] });
  }
  return J({ error: "method" }, 405);
});