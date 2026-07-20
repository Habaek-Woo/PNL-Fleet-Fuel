// Smallest thing that fails if the export logic breaks. Run: node ops/test-export.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

// Pull the real functions out of app.js so this tests the shipped code, not a copy.
const src = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const grab = (name) => {
  const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
  if (!m) throw new Error('function ' + name + ' not found in app.js — did it get renamed?');
  return m[0];
};
const names = ['isActionCell', 'dataCols', 'tableMatrix', 'tableCsv', 'cellValue'];
const api = new Function(names.map(grab).join('\n') + '; return {' + names.join(',') + '};')();
const { dataCols, tableMatrix, tableCsv, cellValue } = api;

// Minimal stand-in for an HTMLTableElement: rows -> cells -> textContent.
const table = (rows) => ({ rows: rows.map((cells) => ({ cells: cells.map((textContent) => ({ textContent })) })) });

assert.strictEqual(
  tableCsv(table([['Vessel', 'ROB (L)'], ['Balyena', '19850']])),
  '"Vessel","ROB (L)"\r\n"Balyena","19850"'
);

// A comma in a cell must not split the column.
assert.strictEqual(tableCsv(table([['Manila, PH']])), '"Manila, PH"');

// A quote must be doubled, not dropped.
assert.strictEqual(tableCsv(table([['say "hi"']])), '"say ""hi"""');

// Newlines/tabs from the DOM collapse to single spaces so a row stays one line.
assert.strictEqual(tableCsv(table([['a\n  b\tc ']])), '"a b c"');

// Empty cells stay as empty columns rather than vanishing.
assert.strictEqual(tableCsv(table([['a', '', 'c']])), '"a","","c"');

// ---- cellValue: what Excel receives. Getting this wrong means nobody can sum a column.
const val = (s) => { const r = cellValue(s); return r && r.v; };
const fmt = (s) => { const r = cellValue(s); return r && r.fmt; };

// Plain and thousand-separated numbers become real numbers.
assert.strictEqual(val('19850'), 19850);
assert.strictEqual(val('19,850'), 19850);
assert.strictEqual(fmt('19,850'), '#,##0');

// Currency keeps 2 decimals; the peso sign is stripped from the value.
assert.strictEqual(val('₱58.50'), 58.5);
assert.strictEqual(fmt('₱58.50'), '#,##0.00');

// Percentages are stored as fractions, which is what Excel's % format expects.
assert.strictEqual(val('12.5%'), 0.125);
assert.strictEqual(fmt('12.5%'), '0.0%');

// Negatives survive (variance columns go both ways).
assert.strictEqual(val('-1,200'), -1200);

// Dates become Date objects so Excel can sort them chronologically.
assert.ok(val('2026-07-20') instanceof Date);
assert.strictEqual(fmt('2026-07-20'), 'yyyy-mm-dd');
assert.strictEqual(fmt('2026-07-20 14:30'), 'yyyy-mm-dd hh:mm');

// The tables render dates with toLocaleString(), never ISO — this is the shape that actually reaches us.
assert.ok(val('7/20/2026, 6:45:00 AM') instanceof Date);
assert.strictEqual(fmt('7/20/2026, 6:45:00 AM'), 'yyyy-mm-dd hh:mm');
assert.strictEqual(val('7/20/2026, 6:45:00 AM').getFullYear(), 2026);
assert.strictEqual(val('7/20/2026, 6:45:00 AM').getHours(), 6);
assert.strictEqual(val('7/20/2026, 6:00:00 PM').getHours(), 18);
assert.ok(val('7/20/2026') instanceof Date);
assert.strictEqual(fmt('7/20/2026'), 'yyyy-mm-dd');

// xlDate shifts to wall-clock: an .xlsx serial carries no timezone, so what Excel shows must be
// the local time, not the UTC instant. This is what stopped 06:45 Manila landing as 22:45 the day before.
const xlDate = new Function(grab('xlDate') + '; return xlDate;')();
const shifted = xlDate(val('7/20/2026, 6:45:00 AM'));
assert.strictEqual(shifted.getUTCFullYear(), 2026);
assert.strictEqual(shifted.getUTCMonth(), 6); // July
assert.strictEqual(shifted.getUTCDate(), 20);
assert.strictEqual(shifted.getUTCHours(), 6);
assert.strictEqual(shifted.getUTCMinutes(), 45);

// Dates and numbers both right-align in the sheet. A Date is typeof 'object', so the alignment
// rule has to test instanceof too — testing only for 'number' left every timestamp left-aligned.
const alignSrc = src.match(/var num=typeof c\.value==='number'\|\|c\.value instanceof Date;/);
assert.ok(alignSrc, 'xlsx alignment must treat Date as numeric, not fall through to left');

// Date parsing must stay anchored, or Date.parse turns names and codes into bogus dates.
assert.strictEqual(val('FS-2'), 'FS-2');
assert.strictEqual(val('Phil Mindanao'), 'Phil Mindanao');
assert.strictEqual(val('MPI CEBU'), 'MPI CEBU');
assert.strictEqual(val('Batangas,Balayan'), 'Batangas,Balayan');
assert.strictEqual(val('12.8Nm.Passing of Sibulan Isl.'), '12.8Nm.Passing of Sibulan Isl.');

// Things that only look numeric must stay text, or Excel mangles them.
assert.strictEqual(val('007'), '007');          // leading zero = an ID
assert.strictEqual(val('19,850 L'), '19,850 L'); // a unit suffix is not a number
assert.strictEqual(val('Balyena'), 'Balyena');
assert.strictEqual(fmt('Balyena'), null);

// Empty and em-dash placeholders become blank cells, not the string "—".
assert.strictEqual(cellValue('—'), null);
assert.strictEqual(cellValue(''), null);
assert.strictEqual(cellValue('   '), null);

// ---- dataCols: the "view"/"fix" link columns must not reach the export.
// Cell stub: `link` marks a cell whose entire content is an <a>/<button>.
const cell = (text, link) => ({
  textContent: text,
  querySelector: () => (link ? { textContent: text } : null),
});
const tbl = (rows) => ({ rows: rows.map((cells) => ({ cells })) });

const logTable = tbl([
  [cell('When'), cell('Vessel'), cell('ROB (L)'), cell('View'), cell('Fix')],
  [cell('7/20/2026, 6:45:00 AM'), cell('Bariles'), cell('24,414'), cell('view', true), cell('fix', true)],
  [cell('7/20/2026, 6:00:00 AM'), cell('Viana'), cell('11,152'), cell('view', true), cell('fix', true)],
]);
assert.deepStrictEqual(dataCols(logTable), [0, 1, 2]);

// Price book: the "remove" column is blank on baseline rows. Blanks must not save the column.
assert.deepStrictEqual(
  dataCols(tbl([
    [cell('Fuel'), cell('Price/L'), cell('')],
    [cell('FO'), cell('58.50'), cell('remove', true)],
    [cell('DO'), cell('61.00'), cell('')],
  ])),
  [0, 1]
);

// A cell holding a link plus other text is data, not an action.
const mixed = { textContent: 'Bariles view', querySelector: () => ({ textContent: 'view' }) };
assert.deepStrictEqual(dataCols(tbl([[cell('Vessel')], [mixed]])), [0]);

// A header-only table keeps its columns rather than exporting nothing.
assert.deepStrictEqual(dataCols(tbl([[cell('When'), cell('Fix')]])), [0, 1]);

console.log('ok');
