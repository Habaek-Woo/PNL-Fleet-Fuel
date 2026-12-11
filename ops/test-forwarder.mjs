// Real operations handler; every external request is replaced with an in-memory stub.
// Run: node ops/test-forwarder.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../supabase/functions/rapid-service/index.ts', import.meta.url), 'utf8')
  .replace('"../_shared/parser.js"', JSON.stringify(new URL('../supabase/functions/_shared/parser.js', import.meta.url).href));
globalThis.Deno = {
  env: { get: key => ({ SUPABASE_URL: 'https://stub.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fake-key', TG_BOT_TOKEN: 'fake-token', TG_OPS_WEBHOOK_SECRET: 'fake-secret' }[key]) },
  serve() {},
};
const { handle, reportSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
let raw, ledger, events, routes, calls, failTable, nextId;
function reset() {
  raw = []; ledger = new Map(); events = new Map(); calls = []; failTable = null; nextId = 1;
  routes = new Map([['source:-123', { fleet: 'PNL - Tankers', vessel: 'Bariles' }], ['topic:PNL - Tankers', { thread_id: 12 }]]);
}
globalThis.fetch = async (url, options = {}) => {
  const u = new URL(url), method = options.method || 'GET';
  const body = options.body ? JSON.parse(options.body) : null;
  calls.push({ url: String(url), method, body, headers: options.headers });
  if (u.hostname === 'api.telegram.org') {
    assert.ok(u.pathname.endsWith('/forwardMessage'), 'test must not unexpectedly send a chat message');
    return Response.json({ ok: true, result: { message_id: 700 } });
  }
  assert.equal(u.hostname, 'stub.invalid');
  const table = u.pathname.split('/').at(-1);
  if (failTable === table && method === 'POST') return Response.json({ error: 'simulated outage' }, { status: 503 });
  if (table === 'telegram_forward_routes') {
    if (method === 'GET' && u.searchParams.get('key')?.startsWith('like.')) {
      const prefix = u.searchParams.get('key').slice(5, -1);
      return Response.json([...routes].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })));
    }
    const key = u.searchParams.get('key')?.slice(3);
    if (method === 'GET') return Response.json(routes.has(key) ? [{ value: routes.get(key) }] : []);
    routes.set(body.key, body.value);
  } else if (table === 'telegram_forward_events') {
    if (method === 'GET') {
      const event = events.get(Number(u.searchParams.get('update_id').slice(3)));
      return Response.json(event ? [event] : []);
    }
    events.set(body.update_id, body);
  } else if (table === 'fuel_msg_raw') {
    if (method === 'GET') return Response.json(raw.filter(row => row.chat_id === u.searchParams.get('chat_id').slice(3) && row.telegram_msg_id === Number(u.searchParams.get('telegram_msg_id').slice(3))));
    if (method === 'POST') {
      const row = { ...body, id: nextId++ }; raw.push(row); return Response.json([row], { status: 201 });
    }
    Object.assign(raw.find(row => row.id === Number(u.searchParams.get('id').slice(3))), body);
  } else if (table === 'fuel_daily_log') {
    if (method === 'GET') {
      const row = ledger.get(u.searchParams.get('vessel_id').slice(3) + '|' + u.searchParams.get('report_ts').slice(3));
      return Response.json(row ? [row] : []);
    }
    assert.match(options.headers.Prefer, /resolution=ignore-duplicates/);
    const key = body.vessel_id + '|' + body.report_ts;
    if (!ledger.has(key)) ledger.set(key, body);
  } else throw new Error('Unexpected table ' + table);
  return new Response(null, { status: 204 });
};
const text = 'VESSEL NAME: BARILES\nDATE: Dec. 11, 2026\nTIME: 0600H\nCURRENT LOCATION: BATANGAS ANCHORAGE\nCURRENT ROB\nFO: 5.262 KL\nREPORTED BY: MASTER';
const message = { chat: { id: -123, type: 'group' }, message_id: 20, date: Date.parse('2026-12-10T22:04:08Z') / 1000, text };
const post = (msg = message, id = 100) => handle(new Request('https://stub.invalid/', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'fake-secret' },
  body: JSON.stringify({ update_id: id, message: msg }),
}));
const forwardingCount = () => calls.filter(c => c.url.includes('/forwardMessage')).length;

reset();
assert.equal((await post()).status, 200);
assert.equal(raw.length, 1);
assert.equal(raw[0].processed, true);
assert.equal(ledger.size, 1);
assert.equal([...ledger.values()][0].rob, 5262);
assert.equal([...ledger.values()][0].log_date, '2026-12-11');
assert.equal(forwardingCount(), 1);
assert.equal((await post()).status, 200);
assert.equal(raw.length, 1);
assert.equal(ledger.size, 1);
assert.equal(forwardingCount(), 1, 'successful update retries must not forward twice');

reset(); failTable = 'fuel_daily_log';
assert.equal((await post()).status, 503, 'database failure must keep the Telegram update available for retry');
assert.equal(raw[0].processed, false);
assert.equal(forwardingCount(), 0);
failTable = null;
assert.equal((await post()).status, 200);
assert.equal(raw.length, 1, 'retry must reuse the saved raw message');
assert.equal(ledger.size, 1);
assert.equal(raw[0].processed, true);

reset(); failTable = 'fuel_msg_raw';
assert.equal((await post()).status, 503);
assert.equal(ledger.size, 0, 'a raw-message failure must stop ledger insertion');
assert.equal(forwardingCount(), 0);

reset();
routes.set('report:Bariles', { report_ts: '2026-12-11T04:00:00Z' });
assert.equal((await post()).status, 200);
assert.equal(ledger.size, 1, 'older reports still belong in fuel history');
assert.equal(routes.get('report:Bariles').report_ts, '2026-12-11T04:00:00Z');

reset();
const snapshot = reportSnapshot(message, { vessel: 'Bariles' });
ledger.set(snapshot.vessel_id + '|' + snapshot.report_ts, { rob: 6000, corrected_by: 'human' });
assert.equal((await post()).status, 200);
assert.equal([...ledger.values()][0].rob, 6000, 'retry must never overwrite an existing or corrected report');
assert.equal(raw[0].processed, false);
assert.equal(raw[0].flag, 'slot_collision');

reset();
assert.equal((await post({ ...message, text: text.replace('FO: 5.262 KL', 'FO: unreadable') })).status, 200);
assert.equal(raw.length, 1); assert.equal(raw[0].processed, false); assert.equal(ledger.size, 0);
assert.equal(forwardingCount(), 1, 'unreadable reports still forward as evidence');

reset();
assert.equal((await post({ ...message, text: undefined, photo: [{ file_id: 'photo' }] })).status, 200);
assert.equal(raw.length, 0); assert.equal(ledger.size, 0); assert.equal(forwardingCount(), 1);
reset();
assert.equal((await post({ ...message, chat: { id: -999 } })).status, 200);
assert.equal(calls.filter(c => c.method === 'POST').length, 0, 'unregistered sources must not write or forward');

reset();
routes.set('source:-456', { fleet: 'PNL - Tankers', vessel: 'Espada' });
await post();
await post({ ...message, chat: { id: -456 }, text: text.replace('BARILES', 'ESPADA') }, 101);
assert.equal(raw.length, 2, 'message IDs are scoped to a chat, never globally unique');
assert.equal(ledger.size, 2);

reset();
assert.equal((await post({ ...message, chat: { id: -1002325644246 }, message_thread_id: 12 })).status, 200);
assert.equal(ledger.size, 1, 'reports posted directly in a registered operations topic must reach the ledger');
assert.equal(forwardingCount(), 0, 'a report already in Operations must not be forwarded back there');

reset();
const unauthorized = await handle(new Request('https://stub.invalid/', {
  method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: '{}',
}));
assert.equal(unauthorized.status, 401); assert.equal(calls.length, 0);
console.log('OK — forwarder saves fuel history, retries failures, preserves corrections, and keeps evidence forwarding');
