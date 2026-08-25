import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// The parser is ONE definition, shared with ops/parse-raw-to-daily.mjs. It used to be copied into both
// with "KEEP IN SYNC" comments; see _shared/parser.js for why that had to stop.
import {
  resolveVessel, parseDate, parseTime, findRob, legStatus, loc, voy, repBy, findBurn,
  discharge, disForm, ackText, reportDate,
} from "../_shared/parser.js";

const SECRET = Deno.env.get("TG_WEBHOOK_SECRET") || ""; // set in Supabase secrets; .env.example documents it
const GROUP_ID = "-5238067032";
// A private group to test in, so ingestion can be exercised without consequences. Unset = no test
// group and behaviour is exactly as before. A test chat is READ-ONLY on the database: the whole path
// runs (parse, /discharge, the ack the crew would see) but nothing is written, because a test report
// in the live tables is a fake ROB for a real vessel, and ROB deltas are how burn is calculated.
const TEST_GROUP_ID = Deno.env.get("TG_TEST_GROUP_ID") || "";
const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HDR = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const BOT = Deno.env.get("TG_BOT_TOKEN") || ""; // add to Supabase secrets; unset = replies silently off
// Fire-and-forget, in-thread. A failed or disabled reply must NEVER affect a stored report — the
// report is the product, the chat is a courtesy. No token set and this is a no-op, not a crash.
function reply(chatId: unknown, replyTo: number, text: string): void {
  if (!BOT) return;
  fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, reply_to_message_id: replyTo, text, disable_notification: true }),
  }).catch(() => {});
}
async function insert(table: string, row: Record<string, unknown>): Promise<string | null> {
  const r = await fetch(`${URL}/rest/v1/${table}`, { method: "POST", headers: { ...HDR, "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row) });
  if (!r.ok) { console.error(table, await r.text()); return null; }
  const j = await r.json(); return Array.isArray(j) && j[0] ? j[0].id : null;
}
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok", { status: 200 });
  if (!SECRET) return new Response("misconfigured", { status: 500 }); // fail closed: never accept when the secret isn't set
  if (req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return new Response("forbidden", { status: 401 });
  let body: any; try { body = await req.json(); } catch { return new Response("ok", { status: 200 }); }
  const msg = body.message || body.channel_post || body.edited_message;
  const text: string | undefined = msg?.text || msg?.caption;
  if (!msg) return new Response("ok", { status: 200 });
  const chatId = String(msg.chat?.id ?? "");
  const isTest = TEST_GROUP_ID !== "" && chatId === TEST_GROUP_ID;
  if (chatId !== GROUP_ID && !isTest) return new Response("ignored", { status: 200 });
  // /discharge hands the crew the blank form plus a worked example. Checked BEFORE the length gate:
  // the command is 10 characters and would otherwise be dropped as too short to be a report.
  if (text && /^\/discharge(@\w+)?\b/i.test(text.trim())) {
    reply(msg.chat.id, msg.message_id,
      "Copy this into a message, fill it in, and send it in this group:\n\n" + disForm(false) +
      "\n\nWorked example:\n\n" + disForm(true) +
      "\n\nOne point per line. Leave a line blank if it does not apply — a blank is recorded as \"not stated\", never as zero.");
    return new Response(JSON.stringify({ ok: true, cmd: "discharge" }), { headers: { "content-type": "application/json" } });
  }
  if (!text || text.length < 20) return new Response("ok", { status: 200 });
  // Dedup is keyed on telegram_msg_id, and Telegram numbers messages per chat — the test group's #412
  // collides with the live group's #412 and the message would be dropped as a duplicate, killing the
  // reply that is the entire point of testing. A test chat writes nothing, so it has no duplicates.
  if (!isTest) { try { const dq = await fetch(`${URL}/rest/v1/fuel_msg_raw?telegram_msg_id=eq.${msg.message_id}&select=id`, { headers: HDR }); const dj = await dq.json(); if (Array.isArray(dj) && dj.length) return new Response(JSON.stringify({ ok: true, dedup: true }), { headers: { "content-type": "application/json" } }); } catch (_) { /* ignore */ } }
  const sender = msg.from ? [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ") || msg.from.username : null;
  const msgTs = msg.date ? new Date(msg.date * 1000).toISOString() : null;
  const vessel = resolveVessel(text, sender);
  const stated = parseDate(text); const tm = parseTime(text);
  const d = reportDate(stated, msgTs); // PH-day clamp + fallback, one definition in _shared/parser.js
  const { rob, ft, flag } = findRob(text);
  const location = loc(text); const voyage = voy(text); const reportedBy = repBy(text);
  let conf = 1.0;
  if (!vessel) conf -= 0.5;
  if (!stated) conf -= 0.2; // confidence is about what the crew wrote, not the fallback
  if (rob === null) conf -= 0.2; else if (flag === "kl_conv") conf -= 0.1;
  // Everything above is pure parsing; the two inserts below are the only writes. A test chat stops
  // here: it still gets the ack, the /discharge form and the parse result in the response body, and
  // the fuel ledger never sees a made-up ROB for a real vessel.
  const rawId = isTest ? null : await insert("fuel_msg_raw", { telegram_msg_id: msg.message_id, chat_id: chatId, sender, raw_text: text.slice(0, 4000), msg_ts: msgTs, processed: !!(vessel && rob !== null), parse_confidence: Math.max(conf, 0), parsed_by: "bot" });
  if (!isTest && vessel && rob !== null) {
    const reportTs = stated ? `${d}T${tm ?? "12:00"}:00+08:00` : msgTs;
    const newId = await insert("fuel_daily_log", { vessel_id: vessel, log_date: d, report_ts: reportTs, leg_status: legStatus(text), fuel_type: ft, rob, unit: "L", total_cons: findBurn(text), location, voyage, reported_by: reportedBy, raw_id: rawId, confidence: Math.max(conf, 0), parsed_by: "bot", ...discharge(text) });
    if (newId) { const p = fetch(`${URL}/functions/v1/interpret-report`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ id: newId, text }) }).catch(() => {}); try { (globalThis as any).EdgeRuntime?.waitUntil ? (globalThis as any).EdgeRuntime.waitUntil(p) : await p; } catch (_) { try { await p; } catch (_2) {} } }
    // realtime: content-free ping so open dashboards re-fetch instantly. No row data on the wire → no price leak; the client re-reads through fuel-portal (which strips price for non-admins).
    fetch(`${URL}/realtime/v1/api/broadcast`, { method: "POST", headers: { ...HDR, "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ topic: "reports", event: "new", payload: {} }] }) }).catch(() => {});
  }
  // Answer the crew. Silence is what made ~20 reports vanish unnoticed: a message that failed to
  // parse was simply dropped, and nobody on the vessel ever learned it had not landed.
  const ack = ackText(text, vessel, rob, discharge(text), legStatus(text));
  if (ack) reply(msg.chat.id, msg.message_id, ack);
  return new Response(JSON.stringify({ ok: true, test: isTest, vessel: !!vessel, rob, location, voyage, reported_by: reportedBy, leg: legStatus(text), flag, ack }), { headers: { "content-type": "application/json" } });
});