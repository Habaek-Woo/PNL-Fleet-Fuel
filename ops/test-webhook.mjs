// The telegram-webhook handler itself. Run: node ops/test-webhook.mjs
//
// Why this exists: the webhook decides what enters the fuel ledger, and until now nothing exercised it
// outside of a live deploy. Two things it must get right cannot be checked by reading the file:
//   1. it imports the shared parser and still parses (item 4 — the deleted duplicate)
//   2. a TEST group runs the whole path and writes NOTHING (item 3 — testing without consequences)
// A test report that reaches fuel_daily_log is a fake ROB for a real vessel, and burn is computed from
// ROB deltas, so "writes nothing" is a data-integrity promise, not a convenience.
//
// It runs the REAL index.ts: Node strips the types, the jsr: type-only import is dropped (Node cannot
// resolve jsr:, and it contributes no runtime code), Deno is stubbed, and every fetch is captured
// instead of sent. No network, no credentials, no Deno install.
import assert from 'node:assert';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const WEBHOOK = new URL('../supabase/functions/telegram-webhook/index.ts', import.meta.url);
const PARSER = new URL('../supabase/functions/_shared/parser.js', import.meta.url);
const SECRET = 'test-secret';
const LIVE_CHAT = '-5238067032';   // GROUP_ID in the function; a mismatch here should fail the test
const TEST_CHAT = '-1009999999999';

// ---- load the real handler ----------------------------------------------------------------------
let src = readFileSync(WEBHOOK, 'utf8')
  .replace(/^import\s+["']jsr:[^"']+["'];?\s*$/m, '')            // type-only side-effect import
  .replace(/from\s*["']\.\.\/_shared\/parser\.js["']/, `from ${JSON.stringify(PARSER.href)}`);
assert.ok(/_shared\/parser\.js/.test(readFileSync(WEBHOOK, 'utf8')),
  'webhook must import the shared parser — if this fails the duplicate came back');

let served = null;                                               // Deno.serve() hands us the handler
const fetches = [];                                              // every outbound call, unsent
globalThis.Deno = {
  env: { get: (k) => ({ TG_WEBHOOK_SECRET: SECRET, SUPABASE_URL: 'https://stub.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'stub-key', TG_BOT_TOKEN: 'stub-bot', TG_TEST_GROUP_ID: TEST_CHAT }[k]) },
  serve: (h) => { served = h; },
};
// Stays installed for the whole run: the handler fetches per REQUEST, not at import, so restoring the
// real fetch after loading the module would let the first test hit the network.
globalThis.fetch = async (url, opt = {}) => {
  fetches.push({ url: String(url), method: opt.method || 'GET', body: opt.body });
  // Only the dedup lookup reads a response; [] means "not a duplicate". Inserts want an id back.
  const body = String(url).includes('fuel_msg_raw?telegram_msg_id') ? '[]' : '[{"id":"stub-row-id"}]';
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};

const dir = mkdtempSync(join(tmpdir(), 'wh-'));
const file = join(dir, 'webhook.mjs');
writeFileSync(file, stripTypeScriptTypes(src, { mode: 'transform' }), 'utf8');
await import(`file:///${file.replace(/\\/g, '/')}`);
assert.ok(typeof served === 'function', 'Deno.serve was never called — module did not evaluate');

// ---- helpers ------------------------------------------------------------------------------------
const post = async (chat, text, msgId = 501) => {
  fetches.length = 0;
  const res = await served(new Request('https://x/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
    body: JSON.stringify({ message: { message_id: msgId, date: 1786000000, chat: { id: Number(chat) }, from: { first_name: 'Master' }, text } }),
  }));
  let json = null; try { json = JSON.parse(await res.clone().text()); } catch { /* plain-text reply */ }
  return { status: res.status, json, calls: [...fetches] };
};
const writes = (calls) => calls.filter((c) => c.method === 'POST' && /\/rest\/v1\//.test(c.url));
const replies = (calls) => calls.filter((c) => /api\.telegram\.org/.test(c.url)).map((c) => JSON.parse(c.body).text);

const REPORT = 'VESSEL NAME: PHIL CEBU\nDATE: 10 AUG 2026\nTIME: 1400H\nCURRENT LOCATION: PETRON LIMAY\n' +
  'DISCHARGING REPORT\nCARGO PUMP & ENGINE USED: CP#1 / A/E#2\nMANIFOLD PRESSURE: 4.5 BAR\n' +
  'CURRENT ROB\nFO: 23,900 L\nREPORTED BY: C/O J. SANTOS';

// ---- 1. the shared parser is actually wired in --------------------------------------------------
{
  const { json, calls } = await post(LIVE_CHAT, REPORT);
  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.rob, 23900, 'ROB must come back parsed — the import is live');
  assert.strictEqual(json.location, 'PETRON LIMAY');
  assert.strictEqual(json.leg, 'discharging');
  assert.strictEqual(json.reported_by, 'C/O J. SANTOS');
  assert.strictEqual(json.test, false);
  const w = writes(calls);
  assert.ok(w.some((c) => /fuel_msg_raw/.test(c.url)), 'live report must store the raw message');
  assert.ok(w.some((c) => /fuel_daily_log/.test(c.url)), 'live report must store the report row');
  // The six points ride along on the same insert, from the shared discharge().
  const row = JSON.parse(w.find((c) => /fuel_daily_log/.test(c.url)).body);
  assert.strictEqual(row.dis_pump_used, 'CP#1 / A/E#2');
  assert.strictEqual(row.dis_manifold, '4.5 BAR');
  assert.strictEqual(row.rob, 23900);
  // ...and the crew is told which of the six are still missing.
  assert.match(replies(calls)[0], /missing 4 of 6/);
}

// ---- 2. the test group: same answers, zero writes ------------------------------------------------
{
  const { json, calls } = await post(TEST_CHAT, REPORT);
  assert.strictEqual(json.test, true, 'response must mark the run as a test');
  assert.strictEqual(json.rob, 23900, 'a test chat still parses in full');
  assert.deepStrictEqual(writes(calls), [], 'A TEST CHAT MUST NEVER WRITE — this is the whole point');
  assert.ok(!calls.some((c) => /interpret-report|realtime/.test(c.url)), 'no AI call, no dashboard ping');
  assert.match(replies(calls)[0], /missing 4 of 6/, 'the ack the crew would see is still produced');
}

// ---- 3. /discharge works in both, and writes nothing in either -----------------------------------
for (const [label, chat] of [['live', LIVE_CHAT], ['test', TEST_CHAT]]) {
  const { json, calls } = await post(chat, '/discharge');
  assert.strictEqual(json.cmd, 'discharge', `/discharge must be handled in the ${label} group`);
  assert.deepStrictEqual(writes(calls), [], '/discharge is a read-only command');
  const form = replies(calls)[0];
  for (const lab of ['CARGO PUMP & ENGINE USED', 'CARGO PUMP FUEL USED', 'SPARE PUMP & ENGINE LAST USED',
                     'ROB BEFORE DISCHARGING', 'MANIFOLD PRESSURE', 'DISCHARGE RATE'])
    assert.ok(form.includes(lab), `/discharge form is missing "${lab}"`);
  assert.ok(form.includes('350 M3/HR'), 'the worked example must be included');
}
// @BotName suffix is how Telegram delivers a command in a group with several bots.
assert.strictEqual((await post(LIVE_CHAT, '/discharge@pnlfuelbot')).json.cmd, 'discharge');

// ---- 4. gates that must still hold ---------------------------------------------------------------
{
  // An unrelated chat is ignored outright — the test group is an addition, not a replacement.
  const other = await post('-1001111111111', REPORT);
  assert.strictEqual(other.status, 200);
  assert.strictEqual(other.json, null, 'an unknown chat gets the plain "ignored" response');
  assert.deepStrictEqual(writes(other.calls), []);

  // Wrong secret is rejected before anything is parsed.
  fetches.length = 0;
  const bad = await served(new Request('https://x/', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
    body: JSON.stringify({ message: { message_id: 1, chat: { id: Number(LIVE_CHAT) }, text: REPORT } }),
  }));
  assert.strictEqual(bad.status, 401);
  assert.deepStrictEqual(writes(fetches), []);

  // Ordinary group chatter: stored (it may be context) but never answered.
  const chat = await post(LIVE_CHAT, 'ok noted boss, will send the report later today thanks');
  assert.deepStrictEqual(replies(chat.calls), [], 'the bot must stay silent on conversation');

  // A report the parser cannot pin is refused out loud rather than dropped in silence.
  const noVessel = await post(LIVE_CHAT, 'CURRENT ROB\nFO: 900 L\nsome unnamed boat');
  assert.match(replies(noVessel.calls)[0], /could not tell which vessel/);
  assert.ok(!writes(noVessel.calls).some((c) => /fuel_daily_log/.test(c.url)),
    'an unidentified report must not become a report row');
}

console.log('OK — 4 groups passed (shared parser wired, test chat writes nothing, /discharge, gates)');
