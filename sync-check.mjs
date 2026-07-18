// Row-level audit: does NEW hold every row OLD has, byte for byte?
//   node sync-check.mjs            report only, touches nothing
//   node sync-check.mjs --fix      copy the MISSING rows into NEW (never overwrites, never deletes)
//   node sync-check.mjs --selftest check the diff logic, touches neither DB
//
// Counts alone lie: a table can match on count and still be missing a row while holding a stray one. This compares
// the actual id sets, then hashes every shared row (projected onto NEW's columns) to catch silent divergence.
//
// Credentials + .env resolution: same contract as sync-from-old.mjs (see its header).
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
try { process.loadEnvFile(fileURLToPath(new URL('.env', import.meta.url))); } catch { /* the check below names what is missing */ }

const OLD = process.env.OLD_SUPABASE_URL, OSK = process.env.OLD_SUPABASE_SECRET_KEY;
const NEW = process.env.SUPABASE_URL,     NSK = process.env.SUPABASE_SECRET_KEY;
const FIX = process.argv.includes('--fix');

// charter_periods is NEW-authoritative (edited on the dashboard); OLD's copy is stale by design. Auditing it would
// report hundreds of false "missing" rows and --fix would resurrect deleted ones. Same exclusion as the sync.
// fuel_msg_raw + fuel_daily_log excluded too (Jul 17 2026, same exclusion as the sync): NEW is authoritative
// for both — its own bot ingests every message and its parser is the fixed one. Auditing them against OLD
// reports OLD's buggy rows as "missing"/"differing" forever, and --fix would import them (misdated, unit-typo)
// or overwrite NEW's messages at drifted serial ids — the exact corruption that orphaned Espada's Jul-13 row.
const TABLES = ['vessels','voyages','fin_config','fuel_prices','ai_rules','tracksolid_token',
  'vessel_status_log','tank_soundings','report_log','fuel_bunkering','fuel_engine_log'];

// --- pure diff logic (selftested) -------------------------------------------------------------------------------
// Key order differs between PostgREST responses, so sort before hashing or every row looks changed.
export const stable = (row) => JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k]]));
export const hash = (row) => createHash('sha1').update(stable(row)).digest('hex').slice(0, 12);
export const project = (row, cols) => { if (!cols) return row; const o = {}; for (const c of cols) if (c in row) o[c] = row[c]; return o; };

// missing = in OLD, not in NEW. extra = in NEW only (backfill — expected, never touched). differing = same id, different content.
export function diff(oldRows, newRows, cols) {
  const key = (r) => (r.id != null ? String(r.id) : stable(project(r, cols))); // fin_config has no id: the row IS the key
  const N = new Map(newRows.map((r) => [key(r), r]));
  const missing = [], differing = [];
  for (const o of oldRows) {
    const k = key(o), n = N.get(k);
    const po = project(o, cols);
    if (!n) missing.push(po);
    else if (hash(po) !== hash(project(n, cols))) differing.push({ id: o.id ?? '(no id)', old: hash(po), new: hash(project(n, cols)) });
    N.delete(k);
  }
  return { missing, differing, extra: N.size };
}

if (process.argv.includes('--selftest')) {
  const a = (c, m) => { if (!c) { console.error('FAIL: ' + m); process.exit(1); } };
  const cols = ['id', 'rob'];
  a(stable({ b: 1, a: 2 }) === stable({ a: 2, b: 1 }), 'key order does not change the hash');
  let d = diff([{ id: 1, rob: 10 }, { id: 2, rob: 20 }], [{ id: 1, rob: 10 }], cols);
  a(d.missing.length === 1 && d.missing[0].id === 2, 'a row only OLD has is missing');
  a(d.differing.length === 0 && d.extra === 0, 'and nothing else is reported');
  d = diff([{ id: 1, rob: 10 }], [{ id: 1, rob: 99 }], cols);
  a(d.differing.length === 1 && d.missing.length === 0, 'same id, changed value -> differing, not missing');
  d = diff([{ id: 1, rob: 10 }], [{ id: 1, rob: 10 }, { id: 5, rob: 1 }], cols);
  a(d.extra === 1 && !d.missing.length && !d.differing.length, 'a NEW-only row is extra (backfill), not a fault');
  // the count-matches-but-wrong case that a count check would pass:
  d = diff([{ id: 1, rob: 1 }, { id: 2, rob: 2 }], [{ id: 1, rob: 1 }, { id: 9, rob: 9 }], cols);
  a(d.missing.length === 1 && d.extra === 1, 'equal counts still surface the missing row');
  // columns OLD grew and NEW never got must not register as a difference:
  d = diff([{ id: 1, rob: 10, lat: 5 }], [{ id: 1, rob: 10 }], cols);
  a(!d.differing.length && !d.missing.length, 'OLD-only columns are projected away, not flagged');
  d = diff([{ k: 'a', v: 1 }], [], ['k', 'v']);
  a(d.missing.length === 1, 'id-less table (fin_config) diffs on whole-row identity');
  console.log('selftest: all asserts pass'); process.exit(0);
}
// ----------------------------------------------------------------------------------------------------------------

const missingEnv = Object.entries({ OLD_SUPABASE_URL: OLD, OLD_SUPABASE_SECRET_KEY: OSK, SUPABASE_URL: NEW, SUPABASE_SECRET_KEY: NSK })
  .filter(([, v]) => !v).map(([k]) => k);
if (missingEnv.length) { console.error('Missing in .env: ' + missingEnv.join(', ')); process.exit(1); }

const pull = async (base, key, t) => { let rows = [], off = 0;
  for (;;) { const r = await fetch(`${base}/rest/v1/${t}?select=*&limit=1000&offset=${off}`, { headers: { apikey: key, Authorization: 'Bearer ' + key } });
    const d = await r.json(); if (!Array.isArray(d)) break; rows = rows.concat(d); if (d.length < 1000) break; off += 1000; } return rows; };

const newColumns = async () => { const r = await fetch(`${NEW}/rest/v1/`, { headers: { apikey: NSK, Authorization: 'Bearer ' + NSK } });
  const d = await r.json(); const m = {};
  for (const [t, def] of Object.entries(d.definitions || {})) m[t] = Object.keys(def.properties || {});
  return m; };

const COLS = await newColumns();
let faults = 0;
console.log('table               old    new  missing  differing  extra');
for (const t of TABLES) {
  const [o, n] = await Promise.all([pull(OLD, OSK, t), pull(NEW, NSK, t)]);
  const { missing, differing, extra } = diff(o, n, COLS[t]);
  faults += missing.length + differing.length;
  const flag = missing.length || differing.length ? '  <-- FIX ME' : '';
  console.log(`${t.padEnd(18)} ${String(o.length).padStart(5)} ${String(n.length).padStart(6)} ${String(missing.length).padStart(8)} ${String(differing.length).padStart(10)} ${String(extra).padStart(6)}${flag}`);

  if (differing.length) for (const d of differing.slice(0, 5)) console.log(`    differs  id=${d.id}  old:${d.old}  new:${d.new}`);

  // --fix only INSERTS what NEW lacks. It never patches a differing row: NEW is where corrections are made
  // (corrected_by / hire_status edits), so overwriting from OLD would silently undo the cadet's work.
  if (FIX && missing.length) {
    for (let i = 0; i < missing.length; i += 500) {
      const r = await fetch(`${NEW}/rest/v1/${t}`, { method: 'POST',
        headers: { apikey: NSK, Authorization: 'Bearer ' + NSK, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(missing.slice(i, i + 500)) });
      if (!r.ok) { console.log(`    ✗ insert failed: ${(await r.text()).slice(0, 140)}`); break; }
    }
    console.log(`    ✓ inserted ${missing.length} missing row(s)`);
  }
}
console.log(faults ? `\n${faults} row(s) out of sync.${FIX ? ' Missing rows inserted; differing rows left alone (NEW wins).' : ' Run with --fix to insert the missing ones.'}`
                   : '\nOLD and NEW agree on every row.');
process.exit(faults && !FIX ? 1 : 0); // non-zero so a scheduled task can alert
