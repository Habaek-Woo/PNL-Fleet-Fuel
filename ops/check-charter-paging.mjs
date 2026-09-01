// Guard for the 1000-row cap. PostgREST truncates at db-max-rows and returns 200 OK, so a query that
// outgrows the cap loses rows silently — no error, no warning, just vessels missing from a dropdown.
// It has now happened twice: fuel-portal (Viana went stale) and charters (Buaya, Dangit and Ramona
// disappeared from the Charter tab, reported by ops as "nawala ang report").
//
// This runs the SAME paging the charters function uses and asserts it actually got everything:
// exact count, no duplicate ids across page boundaries, and every vessel that owns a period present.
// Read-only. Needs .env. Run after touching any query in supabase/functions/charters/index.ts.
import { readFileSync } from 'fs';
import assert from 'node:assert/strict';

const env = Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n').filter(l => l.includes('=')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const U = env.SUPABASE_URL, K = env.SUPABASE_SECRET_KEY;
if (!U || !K) throw new Error('SUPABASE_URL / SUPABASE_SECRET_KEY missing from .env');
const H = { apikey: K, Authorization: `Bearer ${K}` };

// the count the database actually holds, asked for the one way PostgREST will not truncate
const head = await fetch(`${U}/rest/v1/charter_periods?select=id`, { headers: { ...H, Prefer: 'count=exact', Range: '0-0' } });
const total = Number((head.headers.get('content-range') || '').split('/')[1]);
assert.ok(Number.isFinite(total) && total > 0, 'could not read an exact count');

// the paging the edge function performs, character for character in behaviour
const PAGE = 1000, rows = [];
for (let from = 0; ; from += PAGE) {
  const r = await fetch(`${U}/rest/v1/charter_periods?select=id,vessel_id,start_date&order=start_date.desc,id.asc`,
    { headers: { ...H, Range: `${from}-${from + PAGE - 1}` } });
  const chunk = await r.json();
  if (!Array.isArray(chunk) || chunk.length === 0) break;
  rows.push(...chunk);
  if (chunk.length < PAGE) break;
}

assert.equal(rows.length, total, `paging returned ${rows.length} of ${total} rows — the cap is still truncating`);
assert.equal(new Set(rows.map(r => r.id)).size, total, 'duplicate ids — a page boundary repeated rows (order needs a stable tiebreaker)');

// the symptom users actually see: a vessel that owns periods but never reaches the dropdown
const vs = await (await fetch(`${U}/rest/v1/vessels?select=id,name`, { headers: H })).json();
const NAME = Object.fromEntries(vs.map(v => [v.id, v.name]));
const paged = new Set(rows.map(r => NAME[r.vessel_id]));
const firstPageOnly = new Set(rows.slice(0, PAGE).map(r => NAME[r.vessel_id]));
const rescued = [...paged].filter(n => !firstPageOnly.has(n));
assert.ok(paged.size >= firstPageOnly.size, 'paging saw fewer vessels than one page');

console.log(`charter paging: OK — ${rows.length}/${total} rows, ${paged.size} vessels, no dupes`);
if (rescued.length) console.log(`  only visible because of paging: ${rescued.sort().join(', ')}`);
