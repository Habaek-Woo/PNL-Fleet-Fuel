// Real-time OLD → NEW replication. One row per call, fired by a Postgres trigger on OLD (see old-realtime-webhooks.sql).
// Replaces the 5-minute polling window of sync-from-old.mjs; that script stays as the nightly safety net, and
// sync-check.mjs is the audit that proves the two databases agree.
//
// Payload is Supabase's standard webhook shape: { type: INSERT|UPDATE|DELETE, table, schema, record, old_record }.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });

// charter_periods is edited on THIS dashboard (add/edit/delete). Replaying OLD's copy resurrected rows the cadet
// deleted, which is why the batch sync dropped it too. Never re-add it here.
const BLOCK = new Set(["charter_periods"]);

// OLD grows columns NEW never got; PostgREST rejects the whole body on the first unknown key (PGRST204). Project each
// row onto NEW's columns, same as sync-from-old.mjs. Cached per cold start — a new column on NEW is picked up on the
// next boot, and a missing one only ever drops a field, never fails the event.
let COLS: Record<string, string[]> | null = null;
async function columns(): Promise<Record<string, string[]>> {
  if (COLS) return COLS;
  const r = await fetch(`${SB_URL}/rest/v1/`, { headers: H });
  const d = await r.json();
  const m: Record<string, string[]> = {};
  for (const [t, def] of Object.entries<any>(d.definitions || {})) m[t] = Object.keys(def.properties || {});
  return (COLS = m);
}
const project = (row: any, cols?: string[]) => {
  if (!cols) return row; // unknown table -> pass through rather than silently empty the row
  const o: Record<string, unknown> = {};
  for (const c of cols) if (c in row) o[c] = row[c];
  return o;
};

Deno.serve(async (req) => {
  // Only OLD's trigger may call this: it presents NEW's service-role key, set in the trigger's header config.
  if ((req.headers.get("authorization") || "") !== `Bearer ${SB_KEY}`) return J({ error: "unauthorized" }, 401);

  let b: any;
  try { b = await req.json(); } catch { return J({ error: "bad json" }, 400); }
  const table: string = b?.table;
  if (!table) return J({ error: "no table" }, 400);
  if (BLOCK.has(table)) return J({ ok: true, skipped: table });

  const cols = (await columns())[table];

  if (b.type === "DELETE") {
    const id = b.old_record?.id;
    if (id == null) return J({ ok: true, skipped: "delete without id" }); // fin_config has no id; batch sync covers it
    const r = await fetch(`${SB_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers: H });
    return J({ ok: r.ok, deleted: id }, r.ok ? 200 : 500);
  }

  const row = project(b.record, cols);
  if (!row || !Object.keys(row).length) return J({ error: "empty row" }, 400);
  const r = await fetch(`${SB_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(row),
  });
  // Loud on failure: the trigger logs non-2xx in OLD's net._http_response table, so a broken table is findable.
  if (!r.ok) return J({ error: (await r.text()).slice(0, 200), table }, 500);
  return J({ ok: true, table, type: b.type });
});
