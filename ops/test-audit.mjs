// Audit-trail display logic. Run: node ops/test-audit.mjs
// The server writes {field:{from,to}}; these two functions are what an officer actually reads,
// so a wrong "(empty)" or a dropped field here is a wrong accusation.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (name, re) => {
  const m = src.match(re);
  if (!m) throw new Error(name + ' not found in app.js — did it get renamed?');
  return m[0];
};
const api = new Function(
  'var lit=function(n){return Math.round(n).toLocaleString("en-US");};' +
  grab('EDITLBL', /var EDITLBL=\{[\s\S]*?\};/) + '\n' +
  grab('editVal', /function editVal\(field,v\)\{[\s\S]*?\n\}/) + '\n' +
  grab('editLines', /function editLines\(changes\)\{[\s\S]*?\n\}/) +
  '; return {editVal, editLines};'
)();
const { editVal, editLines } = api;

// ROB is the number people get accused over — it must read like it does everywhere else.
assert.strictEqual(editVal('rob', 24414), '24,414 L');
assert.strictEqual(editVal('rob', '24414'), '24,414 L');
assert.strictEqual(editVal('rob', 0), '0 L');           // an empty tank is a real reading
assert.strictEqual(editVal('rob', 'abc'), 'abc');        // never render NaN

// Blank must read as deliberately empty, not as unknown.
assert.strictEqual(editVal('location', null), '(empty)');
assert.strictEqual(editVal('location', ''), '(empty)');
assert.strictEqual(editVal('location', undefined), '(empty)');
assert.strictEqual(editVal('location', 'MPI CEBU'), 'MPI CEBU');

// A correction of ROB plus a filled-in location, the common real case.
assert.deepStrictEqual(
  editLines({ rob: { from: 24414, to: 24441 }, location: { from: null, to: 'MPI CEBU' } }),
  [
    { field: 'ROB', from: '24,414 L', to: '24,441 L' },
    { field: 'Location', from: '(empty)', to: 'MPI CEBU' },
  ]
);

// Field names are shown as ops says them, not as database columns.
assert.strictEqual(editLines({ reported_by: { from: 'A', to: 'B' } })[0].field, 'Reported by');
assert.strictEqual(editLines({ handled_note: { from: null, to: 'x' } })[0].field, 'Note');
// An unmapped column still renders rather than vanishing.
assert.strictEqual(editLines({ some_new_col: { from: 1, to: 2 } })[0].field, 'some_new_col');

// Malformed or empty entries render as nothing, not as a stray arrow.
assert.deepStrictEqual(editLines(null), []);
assert.deepStrictEqual(editLines(undefined), []);
assert.deepStrictEqual(editLines({}), []);
assert.deepStrictEqual(editLines('not an object'), []);
// A half-written entry must not throw.
assert.deepStrictEqual(editLines({ rob: null }), [{ field: 'ROB', from: '(empty)', to: '(empty)' }]);

console.log('ok');
