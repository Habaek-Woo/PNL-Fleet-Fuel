// Pull any new/changed rows from the OLD project into the NEW one (one-way, idempotent upsert).
// Run whenever the boss adds data on the old site:  node sync-from-old.mjs
// ponytail: a manual catch-up, not a daemon. Real fix = move everyone onto the new backend (one DB, no sync).
//
// Credentials come from .env (gitignored) — see .env.example. These are service-role keys: they bypass every
// row-level security policy on BOTH projects, so they must never be hardcoded here again.
// process.loadEnvFile is native from Node 20.6; no dotenv dependency, and `node sync-from-old.mjs` still just works.
// Resolve .env next to THIS FILE, not the cwd: the Windows task "PNL-fuel-sync" runs every 5 min with no "Start In"
// directory, so a cwd-relative lookup would find nothing and the sync would die silently.
import { fileURLToPath } from 'node:url';
try { process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url))); } catch { /* no .env: the check below names what is missing */ }

const OLD = process.env.OLD_SUPABASE_URL, OSK = process.env.OLD_SUPABASE_SECRET_KEY;
const NEW = process.env.SUPABASE_URL,     NSK = process.env.SUPABASE_SECRET_KEY;

// Fail loudly and early. A missing key would otherwise become `Bearer undefined` and a wall of 401s.
const missing = Object.entries({ OLD_SUPABASE_URL: OLD, OLD_SUPABASE_SECRET_KEY: OSK, SUPABASE_URL: NEW, SUPABASE_SECRET_KEY: NSK })
  .filter(([, v]) => !v).map(([k]) => k);
if (missing.length && !process.argv.includes('--selftest')) {
  console.error('Missing in .env: ' + missing.join(', ') + '\nCopy .env.example to .env and fill it in.');
  process.exit(1);
}

// dependency order: parents before children (FKs enforce this — fuel_daily_log needs vessels/voyages/fuel_msg_raw first)
// ponytail: charter_periods dropped — it's now edited on the NEW dashboard (add/edit/delete). Re-pulling it from OLD
// resurrected rows the cadet deleted ("keeps coming back") and clobbered NEW edits. Same latent risk for other
// dashboard-managed tables (fuel_prices, ai_rules, tank_soundings, vessel_status_log) — pull them from OLD only until
// their edits move to NEW too, then drop them here as well.
// ponytail: fuel_msg_raw + fuel_daily_log dropped too (Jul 17 2026) — NEW's own bot already receives every
// message and parses it with the CURRENT parser; OLD still runs the old buggy one. Both projects assign their
// own serial fuel_msg_raw.id, so upserting by id let OLD's content overwrite NEW's row when the sequences
// drifted — that destroyed Espada's Jul-13 VISPET message and orphaned the row parsed from it. And OLD's
// fuel_daily_log rows still carry the pre-fix dates/units, so pulling them can only revert NEW's corrections
// (audited: of 544 OLD-only rows, 497 were duplicates, 36 uninsertable collisions, 11 misdated bug rows).
const TABLES = ['vessels','voyages','fin_config','fuel_prices','ai_rules','tracksolid_token',
  'vessel_status_log','tank_soundings','report_log','fuel_bunkering','fuel_engine_log'];

// OLD grew columns NEW never got (fuel_daily_log.destination/lat/lng). PostgREST rejects the whole batch on the
// first unknown key (PGRST204), so ONE extra column silently stops a table from ever syncing again — which is why
// fresh reports stopped landing and the dashboard's Refresh button looked broken. Project each row onto NEW's columns.
export const project = (rows, cols) => cols ? rows.map(r => { const o = {}; for (const c of cols) if (c in r) o[c] = r[c]; return o; }) : rows;
export const dropped = (rows, cols) => cols && rows[0] ? Object.keys(rows[0]).filter(c => !cols.includes(c)) : [];

// PostgREST publishes every table's columns at the API root. One fetch, no hardcoded schema to drift out of date.
const newColumns = async () => { const r = await fetch(`${NEW}/rest/v1/`, { headers:{ apikey:NSK, Authorization:'Bearer '+NSK } });
  const d = await r.json(); const m = {};
  for (const [t, def] of Object.entries(d.definitions || {})) m[t] = Object.keys(def.properties || {});
  return m; };

if (process.argv.includes('--selftest')) { // node sync-from-old.mjs --selftest  → checks the projection, touches neither DB
  const a = (c, m) => { if (!c) { console.error('FAIL: ' + m); process.exit(1); } };
  const cols = ['id','rob','location'];
  const rows = [{ id:1, rob:10, location:'Cebu', destination:'Manila', lat:1, lng:2 }];
  const p = project(rows, cols);
  a(JSON.stringify(p) === JSON.stringify([{ id:1, rob:10, location:'Cebu' }]), 'unknown columns are stripped: ' + JSON.stringify(p));
  a(JSON.stringify(dropped(rows, cols)) === JSON.stringify(['destination','lat','lng']), 'dropped names them all');
  a(JSON.stringify(project(rows, null)) === JSON.stringify(rows), 'unknown table -> passthrough, never silently empties a row');
  a(JSON.stringify(project([{ id:1 }], cols)) === JSON.stringify([{ id:1 }]), 'missing column is omitted, not sent as null (would clobber NEW values)');
  a(JSON.stringify(dropped([], cols)) === '[]', 'empty table -> nothing dropped');
  console.log('selftest: all asserts pass'); process.exit(0);
}

const pull = async (t) => { let rows = [], off = 0;
  for (;;) { const r = await fetch(`${OLD}/rest/v1/${t}?select=*&limit=1000&offset=${off}`, { headers:{ apikey:OSK, Authorization:'Bearer '+OSK } });
    const d = await r.json(); if (!Array.isArray(d)) break; rows = rows.concat(d); if (d.length < 1000) break; off += 1000; } return rows; };
const cnt = async (b,k,t) => { const r = await fetch(`${b}/rest/v1/${t}?select=*&limit=1`, { headers:{ apikey:k, Authorization:'Bearer '+k, Prefer:'count=exact', Range:'0-0' } });
  return +(r.headers.get('content-range')||'').split('/')[1] || 0; };
const H = { apikey:NSK, Authorization:'Bearer '+NSK, 'Content-Type':'application/json', Prefer:'resolution=merge-duplicates,return=minimal' };

const COLS = await newColumns();

for (const t of TABLES) {
  const o = await cnt(OLD,OSK,t), n = await cnt(NEW,NSK,t);
  // ponytail: always upsert (idempotent merge). Old `if (o<=n) continue` count-gate skipped a table whenever counts
  // matched — so an EDIT to an existing OLD row (boss flipping hire_status → off_hire, no new row added) never
  // propagated. Full re-pull each run is cheap at this scale; upgrade to an updated_at watermark only if it gets heavy.
  const raw = await pull(t);
  if (!raw.length) { console.log(`${t.padEnd(18)} old=${o} new=${n}  empty`); continue; }
  const gone = dropped(raw, COLS[t]), data = project(raw, COLS[t]);
  let done = 0, err = null;
  for (let i = 0; i < data.length; i += 500) {
    const r = await fetch(`${NEW}/rest/v1/${t}`, { method:'POST', headers:H, body:JSON.stringify(data.slice(i,i+500)) });
    if (!r.ok) { err = (await r.text()).slice(0,120); break; } done += Math.min(500, data.length - i);
  }
  // loud, not silent: dropping a column IS data loss. `ALTER TABLE ... ADD COLUMN` on NEW makes the warning go away.
  const warn = gone.length ? `  ⚠ dropped (not in NEW): ${gone.join(',')}` : '';
  console.log(`${t.padEnd(18)} old=${o} new=${n}  ${err ? '✗ '+err : '✓ synced '+done}${warn}`);
}
console.log('done.');
