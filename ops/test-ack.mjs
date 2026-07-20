// Acknowledge payload: mark an anomaly reviewed WITHOUT changing a figure.
// The one thing that must hold: the payload carries no rob/location/etc, only a note + who,
// so the correct handler sets corrected_by + handled_note and touches nothing else.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const m = src.match(/function ackPayload\(id,by,reason\)\{[\s\S]*?\n\}/);
if (!m) throw new Error('ackPayload not found in app.js — renamed?');
const ackPayload = new Function(m[0] + '; return ackPayload;')();

const p = ackPayload('row-1', 'DC TACATAC', 'confirmed with vessel by radio');
assert.strictEqual(p.set, 'correct');
assert.strictEqual(p.id, 'row-1');
assert.strictEqual(p.by, 'DC TACATAC');
assert.strictEqual(p.note, 'confirmed with vessel by radio');

// Must NOT carry any figure — that is the whole point of "no data change".
for (const k of ['rob', 'location', 'reported_by', 'voyage']) {
  assert.ok(!(k in p), 'ack payload must not include ' + k + ' or it would edit the report');
}

// A blank reason still records a marker, never an empty note (an empty handled_note reads as
// "handled but no idea why", which defeats the audit purpose).
assert.strictEqual(ackPayload('r', 'Admin', '').note, 'Reviewed — no data change');
assert.strictEqual(ackPayload('r', 'Admin', '   ').note, 'Reviewed — no data change');
assert.strictEqual(ackPayload('r', 'Admin', undefined).note, 'Reviewed — no data change');

// A real reason is trimmed but kept.
assert.strictEqual(ackPayload('r', 'Admin', '  ROB is right  ').note, 'ROB is right');

console.log('ok');
