// fillSel must emit an EXPLICIT value= on every option.
// Without it the browser uses the option's TEXT as its value, so relabelling an option silently
// relabels its value too. That is not theoretical: uppercasing the charter vessel dropdown turned
// every value into "AMELIA", which blanked the Edit prefill, posted an unknown vessel name to the
// server, and dropped the user's selection on every refresh. One missing attribute, three bugs.
// The old test suite could not catch it — it tested pure functions and never the emitted markup.
// Run: node ops/test-fillsel.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (re, what) => { const m = src.match(re); if (!m) throw new Error(what + ' not found in app.js — renamed?'); return m[0]; };

// Just enough fake element to capture what fillSel writes. No jsdom, no dependency.
const el = { innerHTML: '', value: '' };
const ctx = new Function(`
  var el = arguments[0];
  function $(){ return el; }
  ${grab(/function esc\(s\)\{[\s\S]*?\n/, 'esc')}
  ${grab(/function fillSel\(id,opts,allLabel\)\{[\s\S]*?el\.value='';\}/, 'fillSel')}
  return fillSel;
`)(el);

const names = ['Amelia', 'Phil Cebu', 'IloIlo', 'FS-2'];
ctx('cVessel', names);

for (const n of names) {
  assert.ok(el.innerHTML.includes(`<option value="${n}">`),
    `option for ${n} has no explicit value= — its value would fall back to its label:\n${el.innerHTML}`);
}

// The "All" placeholder keeps an empty value, and it must be a real closing tag.
ctx('fVessel', names, 'All');
assert.ok(el.innerHTML.startsWith('<option value="">All</option>'), 'allLabel option malformed: ' + el.innerHTML.slice(0, 60));

// Text still escaped — an explicit value must not have opened an injection hole.
ctx('cVessel', ['A<b>&"x']);
assert.ok(!el.innerHTML.includes('<b>'), 'option text/value not escaped: ' + el.innerHTML);
assert.ok(el.innerHTML.includes('&quot;'), 'quotes must be escaped inside value="…" or the attribute breaks out');

// ---- the charter panel's "Filter vessel" dropdown -------------------------------------------------
// It is built as a markup string inside renderCharters, not through fillSel, so it does not inherit
// the explicit-value= fix above — it has to be checked separately. It now uppercases its labels to
// match the VESSEL dropdown in the same panel, which is precisely the change that caused the three
// bugs described at the top of this file the last time it was made without a value=.
{
  const line = grab(/<option value="">All vessels<\/option>'\+vessels\.map\([\s\S]*?\.join\(''\)/, "charterFilter option markup");
  assert.ok(/value="'\+esc\(v\)\+'"/.test(line),
    'charterFilter options must carry an explicit value= with the canonical name:\n' + line);
  assert.ok(/esc\(v\.toUpperCase\(\)\)/.test(line),
    'charterFilter labels must be uppercased to match the form dropdown:\n' + line);
  // The uppercasing must be inside esc(), not applied to escaped output: esc('<').toUpperCase() would
  // turn "&lt;" into "&LT;".
  assert.ok(!/esc\(v\)\.toUpperCase\(\)/.test(line),
    'uppercase the name then escape it, never the other way round:\n' + line);

  // And the order must come from charterOrder(), the fleet-board order, not .sort().
  const src2 = grab(/var vessels=[^\n]*CHARTERS\.map[^\n]*\n/, 'charterFilter vessel list');
  assert.ok(/charterOrder\(/.test(src2), 'Filter vessel must use charterOrder(), same as cVessel: ' + src2);

  // charterOrder itself: named vessels keep the board order, unknown ones fall to the end A-Z.
  const order = new Function(`
    ${grab(/var CHARTER_ORDER=\[[\s\S]*?\];/, 'CHARTER_ORDER')}
    ${grab(/function charterOrder\(names\)\{[\s\S]*?\}\);\}/, 'charterOrder')}
    return charterOrder;`)();
  assert.deepStrictEqual(order(['Amelia', 'Bariles', 'Modesto']), ['Bariles', 'Modesto', 'Amelia'],
    'board order, not alphabetical');
  assert.deepStrictEqual(order(['Zzz Newboat', 'Bariles']), ['Bariles', 'Zzz Newboat'],
    'an unlisted vessel sorts to the end rather than breaking');
}

console.log('OK — 9 checks passed (explicit option values, All placeholder, escaping, charter filter order + casing)');
