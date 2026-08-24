// The What's new changelog. Run: node ops/test-updates-json.mjs
// Why this exists: the 143 entries used to be a literal inside app.js, where a typo was a syntax error
// you saw immediately. As updates.json a bad entry is silent — the modal just renders "undefined" for
// whoever opens it. This pins the shape the modal actually reads, and pins that the file stays OUT of
// the app bundle and out of the service worker precache, which is the entire point of moving it.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const raw = readFileSync(new URL('../updates.json', import.meta.url), 'utf8');
const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const sw  = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

let list;
assert.doesNotThrow(() => { list = JSON.parse(raw); }, 'updates.json is not valid JSON');
assert.ok(Array.isArray(list) && list.length > 100, `expected the full changelog, got ${list.length} entries`);

// One entry per line keeps "add an update" a one-line diff, the way it was inside app.js.
assert.strictEqual(raw.trim().split('\n').length, list.length + 2, 'one entry per line, plus the [ and ] lines');

// Exactly the fields openUpdates() reads. A missing one renders as "undefined" in the modal.
const TYPES = ['new', 'fix', 'up'];               // UPTYPE in app.js
const ROLES = ['all', 'admin', 'ops', 'cadet'];   // what visibleUpdates() can match
for (const [i, u] of list.entries()) {
  const where = `entry ${i} (${u.date || 'no date'})`;
  for (const f of ['date', 't', 'title', 'roles', 'note'])
    assert.ok(u[f], `${where}: missing ${f}`);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(u.date), `${where}: date is not YYYY-MM-DD`);
  assert.ok(TYPES.includes(u.t), `${where}: t="${u.t}" is not one of ${TYPES} — the badge would read "Improved"`);
  assert.ok(Array.isArray(u.roles) && u.roles.length, `${where}: roles must be a non-empty array`);
  for (const r of u.roles)
    assert.ok(ROLES.includes(r), `${where}: role "${r}" matches nobody in visibleUpdates()`);
}

// Newest first — the modal lists them in file order and its date dropdown follows.
for (let i = 1; i < list.length; i++)
  assert.ok(list[i].date <= list[i - 1].date, `entry ${i} (${list[i].date}) is newer than the one above it`);

// The whole point: out of the bundle, fetched on open, and NOT precached.
assert.ok(!app.includes('var UPDATES=['), 'the changelog array is back inside app.js — it belongs in updates.json');
assert.ok(app.includes("fetch('updates.json')"), 'app.js no longer fetches updates.json');
assert.ok(!sw.includes('updates.json'), 'updates.json is in the SW SHELL — precaching it undoes the saving');

console.log(`ok — ${list.length} changelog entries, valid and out of the bundle`);
