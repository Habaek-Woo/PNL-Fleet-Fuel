// Speed performance. Two things must hold, and both are the kind of wrong that gets a person blamed:
//   1. The average is taken over UNDERWAY time only. Let berth or anchor hours into the divisor and
//      every vessel reads slow, and ops chases breaches that never happened.
//   2. The verdict names the right yardstick. "Below contract" is a charter claim and may only be
//      said when judging against a Fixture Note figure; against the hull's service speed it must say
//      "Below service speed". Getting that backwards accuses someone of a breach that does not exist.
// Run: node ops/test-speed.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (re, what) => { const m = src.match(re); if (!m) throw new Error(what + ' not found in app.js — renamed?'); return m[0]; };

const ctx = new Function(`
  var GPSTRACK={},VSPEC={},CHARTERS=[];
  function phToday(){return '2999-01-01';}
  ${grab(/function hav\(a,b,c,d\)\{[\s\S]*?\n/, 'hav')}
  ${grab(/function gpsDistBetween\(v,t0,t1\)\{[\s\S]*?\n/, 'gpsDistBetween')}
  ${grab(/function curCharter\(v,onDate\)\{[\s\S]*?\n/, 'curCharter')}
  ${grab(/var SPEED_TOL=[\s\S]*?\nfunction reqSpeed\(v\)\{[\s\S]*?\n/, 'SPEED_* + reqSpeed')}
  ${grab(/function speedTarget\(v,onDate\)\{[\s\S]*?\n\}/, 'speedTarget')}
  ${grab(/function speedRows\(rs\)\{[\s\S]*?\n\}/, 'speedRows')}
  ${grab(/function speedState\(r\)\{[\s\S]*?'hot';\}/, 'speedState')}
  ${grab(/function speedWhy\(r,st\)\{[\s\S]*?\n\}/, 'speedWhy')}
  // setters, not the objects themselves: returning them would hand back a reference that a later
  // reassignment silently detaches from the closure the functions actually read.
  return {setTracks:function(o){GPSTRACK=o;},setSpec:function(o){VSPEC=o;},setCharters:function(a){CHARTERS=a;},
          speedRows,speedState,speedWhy,SPEED_TOL};
`)();

const H = 3600000, T0 = Date.parse('2026-08-01T00:00:00Z');
// A straight run due east from the equator: 1 minute of longitude = 1 nautical mile, so the
// distance in NM is exactly the number of minutes travelled. Makes the expected speed hand-checkable.
const at = (nmEast, hours) => ({ t: T0 + hours * H, lat: 0, lng: nmEast / 60 });
const rep = (vessel, hours, leg) => ({ vessel, report_ts: new Date(T0 + hours * H).toISOString(), leg_status: leg });

function run(track, reports, spec, charters) {
  ctx.setTracks({ TESTBOAT: track });
  ctx.setSpec({ TESTBOAT: spec });
  ctx.setCharters(charters || []);
  return ctx.speedRows(reports)[0];
}
// A charter period that covers the whole test window (reports all sit on 2026-08-01).
const fixture = (speed_kn, speed_tol_kn) => [{ vessel: 'TESTBOAT', start_date: '2026-01-01', end_date: null, speed_kn, speed_tol_kn, created_at: '2026-01-01T00:00:00Z' }];

// --- 1. Plain case: 120 NM in 12 h = 10.0 kn, against a 10 kn contract ---------------------------
{
  const track = [at(0, 0), at(60, 6), at(120, 12)];
  const r = run(track, [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 6, 'sea'), rep('TESTBOAT', 12, 'sea')], { speed: 10 });
  assert.ok(Math.abs(r.act - 10) < 0.05, `expected ~10.0 kn, got ${r.act}`);
  assert.strictEqual(r.hrs, 12);
  assert.strictEqual(ctx.speedState(r), 'ok');
}

// --- 2. THE ONE THAT MATTERS: 12 h at anchor must not enter the divisor ---------------------------
// Same 120 NM / 12 h underway, then the vessel sits at berth for 12 h. If berth time leaked in the
// average would read 5 kn and the vessel would look 5 kn short of a contract it actually met.
{
  const track = [at(0, 0), at(60, 6), at(120, 12), at(120, 18), at(120, 24)];
  const reports = [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 6, 'sea'), rep('TESTBOAT', 12, 'sea'),
                   rep('TESTBOAT', 18, 'port'), rep('TESTBOAT', 24, 'port')];
  const r = run(track, reports, { speed: 10 });
  assert.ok(Math.abs(r.act - 10) < 0.05, `berth time leaked into the average: got ${r.act} kn, expected ~10.0`);
  assert.strictEqual(r.hrs, 12, `underway hours must exclude berth time, got ${r.hrs}`);
  assert.strictEqual(ctx.speedState(r), 'ok');
}

// --- 3. A genuine shortfall is still caught -------------------------------------------------------
{
  const track = [at(0, 0), at(36, 6), at(72, 12)];   // 72 NM in 12 h = 6.0 kn
  const r = run(track, [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 6, 'sea'), rep('TESTBOAT', 12, 'sea')], { speed: 10 });
  assert.ok(Math.abs(r.act - 6) < 0.05, `expected ~6.0 kn, got ${r.act}`);
  assert.strictEqual(ctx.speedState(r), 'hot');
  assert.ok(r.diff < 0, 'difference must be negative when short of contract');
}

// --- 4. Tolerance band: exactly TOL under contract still passes, just past it does not -------------
{
  const mk = (kn) => run([at(0, 0), at(kn * 10, 10)],
    [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 10, 'sea')], { speed: 10 });
  assert.strictEqual(ctx.speedState(mk(10 - ctx.SPEED_TOL)), 'ok', 'exactly at the allowance must pass');
  assert.strictEqual(ctx.speedState(mk(10 - ctx.SPEED_TOL - 0.2)), 'warn');
  assert.strictEqual(ctx.speedState(mk(10 - 2 * ctx.SPEED_TOL - 0.2)), 'hot');
}

// --- 5. A reporting hole is not a leg -------------------------------------------------------------
// Two "sea" reports 5 days apart are two separate legs with a gap, not one 120 h passage.
{
  const track = [at(0, 0), at(600, 120)];
  const r = run(track, [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 120, 'sea')], { speed: 10 });
  assert.strictEqual(r, undefined, 'a pair straddling a 5-day reporting hole must not become a leg');
}

// --- 6. No contract speed on record → reported, but never judged ----------------------------------
{
  const track = [at(0, 0), at(120, 12)];
  const r = run(track, [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 12, 'sea')], {});
  assert.strictEqual(r.req, null);
  assert.strictEqual(r.diff, null);
  assert.strictEqual(ctx.speedState(r), null, 'no contract speed must yield no verdict, not a false pass');
  assert.ok(r.act > 0, 'the actual speed is still worth showing');
}

// --- 7. Underway but no GPS cover → counted as a gap, never as 0 kn --------------------------------
{
  const r = run([], [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 6, 'sea')], { speed: 10 });
  assert.strictEqual(r.hrs, 0);
  assert.strictEqual(r.act, null, 'missing GPS must read "—", not 0 kn — 0 would look like a total breach');
  assert.ok(r.gaps > 0, 'the gap must be recorded so the row can explain itself');
}

// --- 8. Worst shortfall sorts first, unjudgeable rows sink ----------------------------------------
{
  ctx.setTracks({ FAST: [at(0, 0), at(120, 12)], SLOW: [at(0, 0), at(60, 12)], UNSET: [at(0, 0), at(120, 12)] });
  ctx.setSpec({ FAST: { speed: 10 }, SLOW: { speed: 10 }, UNSET: {} });
  const reports = ['FAST', 'SLOW', 'UNSET'].flatMap((v) => [rep(v, 0, 'sea'), rep(v, 12, 'sea')]);
  const order = ctx.speedRows(reports).map((r) => r.v);
  assert.deepStrictEqual(order, ['SLOW', 'FAST', 'UNSET'], `bad order: ${order}`);
}

// --- 9. Yardstick: a Fixture Note figure wins over service speed, and is named as such ------------
// Service speed 5.5 (met), FN warranty 10.0 (missed). Judging against the hull instead of the
// fixture would report "Meets service speed" and hide a real charter shortfall.
{
  const track = [at(0, 0), at(72, 12)];                       // 72 NM / 12 h = 6.0 kn
  const reports = [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 12, 'sea')];
  const r = run(track, reports, { speed: 5.5 }, fixture(10.0, null));
  assert.strictEqual(r.src, 'fn', 'a warranted speed on the covering period must win over service speed');
  assert.strictEqual(r.req, 10.0);
  assert.strictEqual(ctx.speedState(r), 'hot');
  assert.strictEqual(ctx.speedWhy(r, 'hot'), 'Below contract');
}

// --- 10. THE ONE THAT MATTERS: no FN figure → service speed, and it must NOT say "contract" -------
{
  const track = [at(0, 0), at(36, 12)];                       // 3.0 kn against a 5.5 service speed
  const reports = [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 12, 'sea')];
  const noFn = run(track, reports, { speed: 5.5 }, fixture(null, null));
  assert.strictEqual(noFn.src, 'service');
  assert.strictEqual(ctx.speedWhy(noFn, 'hot'), 'Below service speed',
    'without a fixture figure the verdict must never call a shortfall a contract breach');
  assert.strictEqual(ctx.speedWhy(noFn, 'ok'), 'Meets service speed');
  // and with no charter row at all, same story
  const noCh = run(track, reports, { speed: 5.5 }, []);
  assert.strictEqual(noCh.src, 'service');
  assert.strictEqual(ctx.speedWhy(noCh, 'hot'), 'Below service speed');
}

// --- 11. A zero/blank warranty is "not stated", never a target everyone passes --------------------
{
  const track = [at(0, 0), at(12, 12)];                       // 1.0 kn — hopeless against anything real
  const reports = [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 12, 'sea')];
  for (const bad of [0, null, undefined, '']) {
    const r = run(track, reports, { speed: 5.5 }, fixture(bad, null));
    assert.strictEqual(r.src, 'service', `speed_kn=${JSON.stringify(bad)} must fall back, not become the target`);
    assert.strictEqual(ctx.speedState(r), 'hot', 'a 1 kn passage must not pass because the warranty was blank');
  }
}

// --- 12. The FN allowance overrides the 0.5 kn default, and only when it is a real number ---------
{
  const mk = (kn, tol) => run([at(0, 0), at(kn * 10, 10)],
    [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 10, 'sea')], { speed: 5.5 }, fixture(10.0, tol));
  assert.strictEqual(ctx.speedState(mk(8.5, 1.5)), 'ok', 'a 1.5 kn FN allowance must be honoured');
  assert.strictEqual(ctx.speedState(mk(8.5, null)), 'hot', 'no allowance stated → 0.5 kn default applies');
  assert.strictEqual(mk(8.5, 0).tol, ctx.SPEED_TOL, 'a 0 kn allowance is not stated, not zero-tolerance');
}

// --- 13. Charter period must actually cover the leg to be used -----------------------------------
{
  const track = [at(0, 0), at(120, 12)];
  const reports = [rep('TESTBOAT', 0, 'sea'), rep('TESTBOAT', 12, 'sea')];   // legs on 2026-08-01
  const expired = [{ vessel: 'TESTBOAT', start_date: '2025-01-01', end_date: '2025-12-31', speed_kn: 10, created_at: '2025-01-01T00:00:00Z' }];
  assert.strictEqual(run(track, reports, { speed: 5.5 }, expired).src, 'service', 'an ended charter must not judge a later leg');
  const future = [{ vessel: 'TESTBOAT', start_date: '2027-01-01', end_date: null, speed_kn: 10, created_at: '2027-01-01T00:00:00Z' }];
  assert.strictEqual(run(track, reports, { speed: 5.5 }, future).src, 'service', 'a charter starting later must not judge an earlier leg');
}

console.log('OK — 13 checks passed (underway-only average, FN vs service yardstick, tolerance, gaps, sort order)');
