// Format review shown on the report-detail page. Run: node ops/test-rawreview.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (re, what) => {
  const m = src.match(re);
  if (!m) throw new Error(what + ' not found in app.js — did it get renamed?');
  return m[0];
};
const api = new Function(
  grab(/var RAWSPEC=\[[\s\S]*?\n\];/, 'RAWSPEC') + '\n' +
  grab(/function rawReview\(raw,r\)\{[\s\S]*?\n\}/, 'rawReview') + '\n' +
  grab(/function isEmptyLabel\(line,next\)\{[\s\S]*?\n\}/, 'isEmptyLabel') + '\n' +
  grab(/function emptyLabelHurts\(line,review\)\{[\s\S]*?\n\}/, 'emptyLabelHurts') + '\n' +
  grab(/function flagReasons\(r,review\)\{[\s\S]*?\n\}/, 'flagReasons') + '\n' +
  grab(/function crewNote\(r,review\)\{[\s\S]*?\n\}/, 'crewNote') + '\n' +
  grab(/function egDate\(r\)\{[\s\S]*?\n\}/, 'egDate') + '\n' +
  grab(/function egTime\(r\)\{[\s\S]*?\n\}/, 'egTime') + '\n' +
  'function esc(s){return String(s==null?"":s).replace(/</g,"&lt;");}' +
  'var lit=function(n){return Math.round(n).toLocaleString("en-US");};' +
  '; return {rawReview, isEmptyLabel, emptyLabelHurts, flagReasons, crewNote, egDate, egTime, RAWSPEC};'
)();
const { rawReview, isEmptyLabel, emptyLabelHurts, flagReasons, crewNote, egDate, egTime, RAWSPEC } = api;

const state = (raw, r) => Object.fromEntries(rawReview(raw, r).map((f) => [f.id, f.state]));

// A well-formed Bariles report: every label present, every value extracted.
const good = `VESSEL NAME:  BARILES
DATE:      20 JULY 2026
TIME:      0645H
VOY. NO.:  211
CURRENT LOCATION : MPI CEBU
CURRENT ROB
FO:  24, 414L
REPORTED BY: DC TACATAC`;
const goodRow = {
  vessel: 'Bariles', report_ts: '2026-07-20T06:45:00Z', voyage_no: '211',
  location: 'MPI CEBU', rob: 24414, reported_by: 'DC TACATAC',
};
assert.deepStrictEqual(state(good, goodRow), {
  vessel: 'ok', date: 'ok', time: 'ok', voy: 'ok', loc: 'ok', rob: 'ok', by: 'ok',
});

// Nothing extracted for a field => missing, regardless of what the text looks like.
assert.strictEqual(state(good, { ...goodRow, location: null }).loc, 'missing');
assert.strictEqual(state(good, { ...goodRow, rob: null }).rob, 'missing');

// ROB of 0 is a real reading (empty tank), not a missing field.
assert.strictEqual(state(good, { ...goodRow, rob: 0 }).rob, 'ok');

// Balyena-style: no labels, but the parser's fallbacks still recovered the values.
// That is "loose" — worth flagging to the crew, but no data was lost.
const loose = `M/TKR BALYENA
JULY 16, 2026 / 0600H
NAVOTAS ANCHORAGE
LAT: 14°28.182'N`;
const looseState = state(loose, { ...goodRow, vessel: 'Balyena', location: 'NAVOTAS ANCHORAGE' });
assert.strictEqual(looseState.vessel, 'ok');   // "M/TKR" counts as a vessel line
assert.strictEqual(looseState.date, 'loose');  // no "DATE:" label
assert.strictEqual(looseState.loc, 'loose');   // no "LOCATION:" label
assert.strictEqual(looseState.by, 'loose');

// Vessel header shapes that all count as labelled.
for (const head of ['VESSEL NAME: X', 'M/V BARILES', 'M/T VIANA', 'M/TKR BALYENA', 'MV ESPADA']) {
  assert.strictEqual(state(head, goodRow).vessel, 'ok', head);
}

// ---- isEmptyLabel: a label with no value, which is the misalignment crews actually send.
assert.strictEqual(isEmptyLabel('DATE:', ''), true);            // nothing after
assert.strictEqual(isEmptyLabel('DATE:', 'TIME: 0600H'), true); // next line is another label
assert.strictEqual(isEmptyLabel('DATE:', '20 JULY 2026'), false); // value on the next line is fine
assert.strictEqual(isEmptyLabel('DATE: 20 JULY 2026', ''), false); // value on the same line
assert.strictEqual(isEmptyLabel('CURRENT LOCATION =', ''), true);  // "=" is used as often as ":"

// Body text must never be mistaken for an empty label.
assert.strictEqual(isEmptyLabel('0645H EOSP', ''), false);
assert.strictEqual(isEmptyLabel('', 'DATE:'), false);
assert.strictEqual(isEmptyLabel('NAVOTAS ANCHORAGE', ''), false);

// ---- emptyLabelHurts: a blank label only matters when it cost us a field.
// Real Bariles arrival report: in port, so Speed/rpm/Co/DTG/ETA are legitimately blank.
// Flagging all six taught nobody anything and buried the one blank that mattered.
const inPort = rawReview(good, goodRow);
for (const line of ['Speed:', 'rpm:', 'Co:', 'DTG:', 'ETA:', 'WC:', 'AE1 RH:', 'SD:']) {
  assert.strictEqual(emptyLabelHurts(line, inPort), null, line + ' should not be flagged');
}

// A second empty "Date:" lower in the message is harmless — the header DATE already gave us one.
assert.strictEqual(emptyLabelHurts('Date:', inPort), null);

// But when the field really is missing, the blank label is exactly what to point at.
const noTime = rawReview(good, { ...goodRow, report_ts: null });
assert.strictEqual(emptyLabelHurts('DATE:', noTime), 'Date');
const noLoc = rawReview(good, { ...goodRow, location: null });
assert.strictEqual(emptyLabelHurts('CURRENT LOCATION :', noLoc), 'Current location');
const noBy = rawReview(good, { ...goodRow, reported_by: null });
assert.strictEqual(emptyLabelHurts('REPORTED BY:', noBy), 'Reported by');

// Labels with digits are detected like any other — "AE1 RH:" used to slip through the
// structural test while "DTG:" was caught, which made the highlighting look arbitrary.
assert.strictEqual(isEmptyLabel('AE1 RH:', 'AE2 RH: 0.75 H'), true);
assert.strictEqual(isEmptyLabel('AE3 RH:', ''), true);
// Still not fooled by a label whose value sits on the following line.
assert.strictEqual(isEmptyLabel('VOY. NO.:', '211'), false);

// ---- flagReasons: explains the same verdict the ⚠ badge is based on.
const looseReview = rawReview(loose, { ...goodRow, vessel: 'Viana', location: 'Port San Pedro' });

// The real Viana case: ai_status equals leg_status, so claiming "says standby, reads as standby"
// would be nonsense. Only assert a status-vs-status difference when they actually differ.
const same = flagReasons(
  { location: 'Port San Pedro', leg_status: 'standby', ai_status: 'standby', ai_concern: 'status_mismatch' },
  looseReview
).find((x) => /Status/.test(x.t));
assert.ok(same, 'status_mismatch must produce a reason');
assert.ok(!/says .standby.*reads as .standby/.test(same.d), 'must not contradict itself');

const diff = flagReasons(
  { location: 'X', leg_status: 'port', ai_status: 'sailing', ai_concern: 'status_mismatch' },
  looseReview
).find((x) => /Status/.test(x.t));
assert.ok(/port/.test(diff.d) && /sailing/.test(diff.d), 'must name both statuses when they differ');

// Missing location is stated in its own right, not folded into the AI reasons.
assert.ok(flagReasons({ location: null }, looseReview).some((x) => /No location/.test(x.t)));

// Low confidence is only raised below the threshold reportFlags uses.
assert.ok(flagReasons({ location: 'X', ai_confidence: 0.42 }, looseReview).some((x) => /42%/.test(x.t)));
assert.strictEqual(
  flagReasons({ location: 'X', ai_confidence: 0.9 }, looseReview).some((x) => /confidence/i.test(x.t)),
  false
);

// ---- Worked examples. The crew copies a finished line; they don't follow instructions.
// These examples use the browser's local clock; the fixture must be local on UTC CI runners too.
const viana = { vessel: 'Viana', report_ts: '2026-07-20T06:00:00', location: 'Port San Pedro', rob: 11152, voyage_no: '101', reported_by: 'capt.J.Manzanillo' };
assert.strictEqual(egDate(viana), '20 JULY 2026');
assert.strictEqual(egTime(viana), '0600H');

const spec = (id) => RAWSPEC.find((s) => s.id === id);
// The ROB example must show the two-line shape the parser expects, not a made-up one-liner.
assert.strictEqual(spec('rob').eg(viana), 'CURRENT ROB\nFO:  11,152 L');
// Examples use this vessel's own figures, so the crew recognises their own report.
assert.strictEqual(spec('loc').eg(viana), 'CURRENT LOCATION:  Port San Pedro');
assert.strictEqual(spec('voy').eg(viana), 'VOY. NO.:  101');
assert.strictEqual(spec('date').eg(viana), 'DATE:  20 JULY 2026');
// Falls back to a sample rather than printing "null" when the field is the missing one.
assert.ok(!spec('loc').eg({ ...viana, location: null }).includes('null'));
assert.ok(!spec('rob').eg({ ...viana, rob: null }).includes('null'));

// ---- crewNote: must show the literal lines to type, or the crew can't act on it.
const note = crewNote(viana, looseReview);
assert.ok(note.includes('Viana'), 'names the vessel');
assert.ok(note.includes('WHAT WAS WRONG'));
assert.ok(note.includes('PLEASE WRITE IT LIKE THIS NEXT TIME'));
assert.ok(note.includes('CURRENT ROB\nFO:  11,152 L'), 'shows the finished example, not a description');
assert.ok(note.includes('SAME line'), 'states the one rule that causes most of these failures');
// The ROB block is two lines on purpose, so the "same line" rule must carve it out explicitly
// or it contradicts the example printed directly above it.
assert.ok(/CURRENT ROB. is a heading/.test(note), 'explains the two-line ROB exception');
// ...and that carve-out must not appear when no ROB example is shown.
const locOnly = crewNote({ ...viana, location: null }, rawReview('M.V VIANA\nDATE: 20 JULY 2026\nTIME: 0600H\nVOY 101\nCURRENT ROB\nFO: 11,152L\nREPORTED BY: X', { ...viana, location: null }));
assert.ok(!/is a heading/.test(locOnly), 'no ROB rule when ROB was fine');
assert.ok(!note.includes('undefined') && !note.includes('null'));

// Flagged for a non-format reason: nothing to fix in the layout, so don't demand a resend —
// ask them to confirm, and quote the system's own words.
const cleanNote = crewNote(
  { ...viana, vessel: 'Amelia', ai_concern: 'data_error', ai_summary: 'No fuel consumption figures for the period.' },
  rawReview(good, goodRow)
);
assert.ok(!cleanNote.includes('WHAT WAS WRONG'), 'no formatting demand when the format was fine');
assert.ok(cleanNote.includes('PLEASE CHECK AND CONFIRM'));
assert.ok(cleanNote.includes('No fuel consumption figures for the period.'), 'quotes the AI verbatim');

// Both problems at once: layout fixes AND a figure to confirm.
const bothNote = crewNote({ ...viana, ai_concern: 'data_error', ai_summary: 'ROB jumped.' }, looseReview);
assert.ok(bothNote.includes('WHAT WAS WRONG') && bothNote.includes('PLEASE CHECK AND CONFIRM'));

// A missing field reads differently from one that merely lost its label.
const missNote = crewNote({ ...viana, location: null }, rawReview(good, { ...goodRow, location: null }));
assert.ok(/could not find this line at all/.test(missNote));
assert.ok(missNote.includes('CURRENT LOCATION:'));

console.log('ok');
