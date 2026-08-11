// The Discharging section on the report-detail page. Run: node ops/test-discharge-render.mjs
// Why this exists: parse-raw-to-daily --selftest only proves each dis_* name appears somewhere in
// app.js. It cannot tell that the section is BUILT — and "I never saw it" is the actual complaint.
// No vessel is sending these yet, so the only reason it never appeared is that there is no row with
// them; this pins that the code shows it the moment one arrives, and hides it when one has not.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (re, what) => { const m = src.match(re); if (!m) throw new Error(what + ' not found in app.js — renamed?'); return m[0]; };

// The real source of the section, lifted verbatim: sec()/row() plus the three sec() calls up to and
// including Discharging. Stops before Cost so no admin/price plumbing is needed.
const build = new Function('r', 'SECICO',
  'var esc=function(s){return String(s==null?"":s).replace(/</g,"&lt;");};' +
  grab(/var secs='';[\s\S]*?sec\('Discharging',\[[\s\S]*?\]\);/, "viewLog's section builder") +
  '\nreturn secs;');
const SECICO = new Function(grab(/var _ico=function\(d\)\{[\s\S]*?\};/, '_ico') + '\n' +
  grab(/var SECICO=\{[\s\S]*?\n\};/, 'SECICO') + '\nreturn SECICO;')();

const base = { vessel: 'Phil Cebu', company: 'PNL', voyage: '211', report_ts: '2026-08-05T06:45:00+08:00', reported_by: 'DC TACATAC' };
const full = {
  ...base, dis_pump_used: 'CP#1 / A/E#2', dis_spare_last: 'CP#2 / A/E#1 - 05 AUG 2026',
  dis_rob_before: 'FO 24,414 L', dis_manifold: '4.5 BAR', dis_rate: '350 M3/HR',
};

// 1. A discharge report renders the section, with all five values as the crew wrote them.
const h = build(full, SECICO);
assert.ok(/>Discharging</.test(h), 'Discharging section header missing');
for (const v of ['CP#1 / A/E#2', 'CP#2 / A/E#1 - 05 AUG 2026', 'FO 24,414 L', '4.5 BAR', '350 M3/HR']) {
  assert.ok(h.includes(v), 'value not rendered verbatim: ' + v);
}
assert.ok(h.indexOf('>Report<') < h.indexOf('>Discharging<'), 'Discharging must come after Report');
assert.ok(h.includes(SECICO.Discharging), 'section icon missing — SECICO key must match the sec() title');

// 2. An ordinary daily report shows nothing extra — not five dashes. This is the branch that made
//    the section look broken: it is *correctly* invisible until a vessel sends the five points.
assert.ok(!/Discharging/.test(build(base, SECICO)), 'section must be dropped when no dis_* field is set');

// 3. A partial report shows only what was sent. A point the crew left blank is "not stated", and a
//    blank row would read as answered-with-nothing.
const part = build({ ...base, dis_rate: '350 M3/HR' }, SECICO);
assert.ok(/>Discharging</.test(part) && part.includes('350 M3/HR'));
assert.ok(!part.includes('Manifold pressure'), 'unstated point must not render an empty row');

// 4. Crew text is escaped — it comes from Telegram, which is not a trusted source.
assert.ok(build({ ...base, dis_manifold: '<img src=x onerror=alert(1)>' }, SECICO).includes('&lt;img'));

console.log('OK — 4 checks passed (renders when sent, hidden when not, partial, escaping)');
