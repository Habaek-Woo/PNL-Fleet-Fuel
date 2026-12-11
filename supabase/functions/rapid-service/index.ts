// Operations forwarder, recovered from production on 2026-12-11.
import { VESSELS, dezw, looksLikeReport, parseDate, parseTime, resolveVessel, reportDate, loc, findRob, findBurn, voy, legStatus, repBy, discharge } from "../_shared/parser.js";

// Deploy this slug: Telegram currently calls rapid-service.
// Native Telegram forwarding preserves the original sender, media and caption.
const env = Deno.env;
const URL = env.get("SUPABASE_URL");
const KEY = env.get("SUPABASE_SERVICE_ROLE_KEY");
const TOKEN = env.get("TG_BOT_TOKEN");
const SECRET = env.get("TG_OPS_WEBHOOK_SECRET");
const GROUP = -1002325644246;
const FLEETS = ["FLC - Cargo", "PNL - Tankers", "FLC - Tankers", "Tugboats", "PNL - Barges"];

async function db(path, method = "GET", body = undefined, prefer = "resolution=merge-duplicates,return=minimal") {
  const response = await fetch(`${URL}/rest/v1/${path}`, {
    method, signal: AbortSignal.timeout(15000),
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: prefer },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Database HTTP ${response.status}: ${await response.text()}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function tg(method, body) {
  const response = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!result.ok) {
    const error = new Error(`Telegram ${method}: ${result.description}`);
    error.telegramCode = result.error_code;
    throw error;
  }
  return result.result;
}

async function route(key) {
  const rows = await db(`telegram_forward_routes?key=eq.${encodeURIComponent(key)}&select=value`);
  return rows[0]?.value;
}

function command(text = "") {
  const match = text.trim().match(/^\/(register_topic|register_source|fleet_summary|silent_vessels)(?:@pnlfuelmonitoringbot)?(?:\s+(.+))?$/i);
  if (!match) return null;
  const requested = (match[2] || "").trim().replace(/\s+/g, " ").toLowerCase();
  return { name: match[1].toLowerCase(), fleet: FLEETS.find(f => f.toLowerCase() === requested) };
}

export function reportSnapshot(message, source) {
  const original = message.text || message.caption || "";
  const text = dezw(original);
  if (!looksLikeReport(text) || !Number.isSafeInteger(message.date)) return null;
  const statedDate = parseDate(text);
  // A dated report needs an actual report field. ROB discussions are not reports.
  if (!statedDate || !/^\s*(?:(?:CURRENT\s+)?R\.?O\.?B\.?|(?:CURRENT\s+)?LOCATION)\b/im.test(text)) return null;
  const expected = resolveVessel("", source.vessel);
  const statedVessel = resolveVessel(text);
  if (expected && statedVessel && expected !== statedVessel) return null;
  const id = expected || statedVessel;
  const vessel = VESSELS.find(v => v[1] === id);
  if (!vessel) return null;
  const received = new Date(message.date * 1000);
  const originalDate = message.forward_origin?.date ?? message.forward_date;
  const authored = Number.isSafeInteger(originalDate) ? new Date(Math.min(originalDate, message.date) * 1000) : received;
  const day = reportDate(statedDate, authored.toISOString());
  const statedTime = parseTime(text);
  const parsed = statedDate ? new Date(`${day}T${statedTime || "12:00"}:00+08:00`) : received;
  const timestamp = Number.isFinite(+parsed) ? new Date(Math.min(+parsed, +authored)) : authored;
  const coordinates = { latitude_text: null, longitude_text: null };
  for (const match of text.matchAll(/^[ \t]*["']?(LAT(?:ITUDE)?|LON(?:G(?:ITUDE)?)?)[ \t\u00a0.:=-]*([^\r\n]+)$/gim)) {
    coordinates[match[1].toUpperCase().startsWith("LAT") ? "latitude_text" : "longitude_text"] = match[2].trim().replace(/^["']+|["']+$/g, "");
  }
  return {
    vessel_id: id, vessel: vessel[0], source_chat_id: String(message.chat.id),
    report_ts: timestamp.toISOString(), received_at: received.toISOString(),
    location: loc(text), rob: findRob(text).rob, fuel_type: findRob(text).ft,
    total_cons: findBurn(text), voyage: voy(text), leg_status: legStatus(text),
    ...coordinates, status_text: text.match(/^[ \t]*STATUS[ \t:=-]+([^\r\n]+)/im)?.[1].trim() || null,
    raw_text: original,
  };
}

async function saveReport(message, source) {
  const report = reportSnapshot(message, source);
  if (!report) return false;
  // The fuel ledger keeps every report, even when the operations snapshot is newer.
  await saveFuelReport(message, report);
  const key = `report:${report.vessel}`;
  const previous = await route(key);
  if (previous && Date.parse(previous.report_ts) >= Date.parse(report.report_ts)) return false;
  await db("telegram_forward_routes?on_conflict=key", "POST", { key, value: report });
  return true;
}

export async function saveFuelReport(message, report) {
  const chat = encodeURIComponent(String(message.chat.id));
  let [raw] = await db(`fuel_msg_raw?chat_id=eq.${chat}&telegram_msg_id=eq.${message.message_id}&select=id&order=id.asc&limit=1`);
  if (!raw) {
    // ponytail: concurrent retries can duplicate raw evidence; the ledger's unique index prevents duplicate fuel reports.
    [raw] = await db("fuel_msg_raw", "POST", {
      telegram_msg_id: message.message_id, chat_id: String(message.chat.id),
      sender: [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || message.from?.username || null,
      raw_text: report.raw_text, msg_ts: report.received_at, processed: false, parsed_by: "ops-forwarder",
    }, "return=representation");
    if (!raw?.id) throw new Error("Raw report insert returned no ID");
  }
  if (report.rob == null) return; // keep unreadable reports as unprocessed evidence
  await db("fuel_daily_log?on_conflict=vessel_id,report_ts", "POST", {
    vessel_id: report.vessel_id, report_ts: report.report_ts,
    log_date: reportDate(parseDate(dezw(report.raw_text)), report.report_ts),
    rob: report.rob, fuel_type: report.fuel_type, total_cons: report.total_cons,
    location: report.location, voyage: report.voyage, leg_status: report.leg_status,
    reported_by: repBy(report.raw_text), ...discharge(report.raw_text),
    unit: "L", raw_id: raw.id, parsed_by: "bot", confidence: 1,
  }, "resolution=ignore-duplicates,return=minimal");
  const [stored] = await db(`fuel_daily_log?vessel_id=eq.${report.vessel_id}&report_ts=eq.${encodeURIComponent(report.report_ts)}&select=rob`);
  if (!stored) throw new Error("Fuel report was not persisted");
  const collision = Math.abs(Number(stored.rob) - report.rob) > 0.5;
  await db(`fuel_msg_raw?id=eq.${raw.id}`, "PATCH", { processed: !collision, flag: collision ? "slot_collision" : null });
}

const HOUR = 3600000;
const phDate = date => new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
const phSlot = date => new Date(+date + 8 * HOUR).toISOString().slice(0, 13);
const ageHours = (report, now) => {
  const time = Date.parse(report.report_ts);
  return Number.isFinite(time) && time <= +now ? (+now - time) / HOUR : Infinity;
};
const ageLabel = hours => !Number.isFinite(hours) ? "unknown" : hours >= 48 ? `${Math.floor(hours / 24)}d` : `${Math.floor(hours)}h`;
const lastDate = report => Number.isFinite(Date.parse(report.report_ts)) ? `${phDate(new Date(report.report_ts))} PHT` : "not available";

export function reportText(kind, reports, sources, charters, monitoring, now) {
  const registered = new Set(sources.map(s => resolveVessel("", s.vessel)));
  const silent = reports.filter(r => ageHours(r, now) > 24).sort((a, b) => a.vessel.localeCompare(b.vessel));
  const fresh = reports.filter(r => ageHours(r, now) <= 24).sort((a, b) => a.vessel.localeCompare(b.vessel));
  const grace = !monitoring?.started_at || +now - Date.parse(monitoring.started_at) < 24 * HOUR;
  const lines = [];
  if (kind === "silent_vessels") {
    lines.push(`🔕 Silent Vessels — over 24h\n${phDate(now)} PHT`, `${silent.length} vessel(s) have no report recorded in more than 24 hours:`);
    for (const r of silent) lines.push(`• ${r.vessel} — ${ageLabel(ageHours(r, now))}; last: ${lastDate(r)}${registered.has(r.vessel_id) ? "" : " — no reporting group registered"}`);
    if (!silent.length) lines.push("All monitored vessels have a report within the last 24 hours.");
  } else {
    lines.push(`⛽ PNL Fleet Summary — ${phDate(now)} PHT`, `🚫 NOT REPORTING — ${silent.length} vessel(s)\nPositions below are last known, not current.`);
    for (const r of silent) lines.push(`• ${r.vessel} — silent ${ageLabel(ageHours(r, now))}${registered.has(r.vessel_id) ? "" : " — no reporting group registered"}\n  Last known: ${r.location || "location not stated"} (${lastDate(r)})`);
    lines.push(`─── REPORTING (${fresh.length}) ───`);
    for (const r of fresh) {
      const charter = charters.find(c => c.vessel_id === r.vessel_id);
      const hire = charter ? ` · ${charter.status}${charter.charterer ? ` (${String(charter.charterer).slice(0, 80)})` : ""}` : "";
      lines.push(`${r.vessel} — ${r.leg_status || "status not stated"}${hire}\n${r.location || "Location not stated"}\nROB ${r.rob == null ? "not stated" : `${Number(r.rob).toLocaleString("en-US")} L`} · Cons ${r.total_cons == null ? "not stated" : `${Number(r.total_cons).toLocaleString("en-US")} L`} · Voy ${r.voyage || "—"}\nUpdated ${ageLabel(ageHours(r, now))} ago`);
    }
  }
  if (grace) lines.push("Monitoring has just restarted after an outage. Older missing records are not proof of crew silence. Crew reminders start after 24 hours of restored monitoring.");
  return { lines, silent, grace };
}

async function sendOnce(key, chatId, text) {
  if (await route(key)) return;
  const sent = await tg("sendMessage", { chat_id: chatId, text });
  await db("telegram_forward_routes?on_conflict=key", "POST", { key, value: { message_id: sent.message_id, sent_at: new Date().toISOString() } });
}

export async function runReport(kind, now = new Date(), runId = phSlot(now), nudge = false) {
  const [stored, sourceRows, monitoring, charters] = await Promise.all([
    db("telegram_forward_routes?key=like.report%3A*&select=value"),
    db("telegram_forward_routes?key=like.source%3A*&select=key,value"),
    route("monitoring"),
    db(`charter_periods?select=vessel_id,status,charterer,start_date,end_date&start_date=lte.${phSlot(now).slice(0, 10)}&or=(end_date.is.null,end_date.gte.${phSlot(now).slice(0, 10)})&order=start_date.desc`),
  ]);
  const result = reportText(kind, stored.map(r => r.value), sourceRows.map(r => r.value), charters, monitoring, now);
  if (!stored.length) throw new Error("No vessel reporting records are available");
  let part = "", index = 0;
  for (const line of result.lines) {
    if (part.length + line.length + 2 > 3800) {
      await sendOnce(`job:${kind}:${runId}:${index++}`, GROUP, part);
      part = "";
    }
    part += (part ? "\n\n" : "") + line;
  }
  if (part) await sendOnce(`job:${kind}:${runId}:${index}`, GROUP, part);
  if (kind === "silent_vessels" && nudge && !result.grace) {
    for (const report of result.silent) {
      const source = sourceRows.find(r => resolveVessel("", r.value.vessel) === report.vessel_id);
      if (source) await sendOnce(`nudge:${report.vessel_id}:${runId}`, source.key.slice(7), `🔔 Reporting reminder: no report is recorded for ${report.vessel} within the past 24 hours. Please send your latest vessel report here. Last recorded: ${lastDate(report)}.`);
    }
  }
  return { vessels: stored.length, silent: result.silent.length, monitoring_grace: result.grace };
}

function reply(message, text) {
  return tg("sendMessage", {
    chat_id: message.chat.id, message_thread_id: message.message_thread_id,
    reply_parameters: { message_id: message.message_id }, text,
  });
}

async function record(update, message, thread, status, target = null, error = null) {
  await db("telegram_forward_events?on_conflict=update_id", "POST", {
    update_id: update.update_id, source_chat_id: String(message.chat.id),
    source_message_id: message.message_id, destination_thread_id: thread,
    status, target_message_id: target, error, updated_at: new Date().toISOString(),
  });
}

export async function handle(req) {
  if (req.method === "GET") return Response.json({ service: "PNL Operations forwarder", ok: true });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!URL || !KEY || !TOKEN || !SECRET) return new Response("Missing server configuration", { status: 503 });
  if (req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return new Response("Forbidden", { status: 401 });
  let update;
  try { update = await req.json(); } catch { return new Response("Invalid JSON", { status: 400 }); }
  if (["fleet_summary", "silent_vessels"].includes(update.job)) {
    if (update.run_id != null && !/^[A-Za-z0-9_-]{1,80}$/.test(update.run_id)) return new Response("Invalid run ID", { status: 400 });
    try { return Response.json({ ok: true, ...await runReport(update.job, new Date(), update.run_id, update.nudge === true) }); }
    catch (error) { console.error(error.message); return new Response("Report delivery requires retry", { status: 503 }); }
  }
  if (!Number.isSafeInteger(update.update_id)) return new Response("Invalid update ID", { status: 400 });
  const message = update.message || update.channel_post;
  if (!message?.chat || !Number.isSafeInteger(message.message_id)) return Response.json({ ok: true });
  const cmd = command(message.text);
  const inOperations = String(message.chat.id) === String(GROUP);
  if (inOperations && cmd && !["register_topic", "fleet_summary", "silent_vessels"].includes(cmd.name)) return Response.json({ ok: true });
  if (inOperations && !cmd && (!message.message_thread_id || !looksLikeReport(message.text || message.caption || ""))) return Response.json({ ok: true });
  if (!inOperations && ["fleet_summary", "silent_vessels"].includes(cmd?.name)) return Response.json({ ok: true });
  if (message.text?.startsWith("/") && !cmd) return Response.json({ ok: true });
  let thread = null;
  let source;
  try {
    if (!cmd) {
      if (inOperations) {
        const topics = await db("telegram_forward_routes?key=like.topic%3A*&select=key,value");
        const topic = topics.find(t => t.value.thread_id === message.message_thread_id);
        if (!topic) return Response.json({ ok: true, ignored: "Unregistered topic" });
        source = { fleet: topic.key.slice(6) };
        if (!reportSnapshot(message, source)) return Response.json({ ok: true, ignored: "Not a vessel report" });
      } else source = await route(`source:${message.chat.id}`);
      if (!source) return Response.json({ ok: true, ignored: "Unregistered source" });
      if (!["text", "photo", "video", "document", "audio", "voice", "animation", "video_note", "sticker", "location", "contact", "poll"].some(k => k in message)) return Response.json({ ok: true });
    }
    const prior = await db(`telegram_forward_events?update_id=eq.${update.update_id}&select=status`);
    if (prior[0]?.status === "sent" || prior[0]?.status === "blocked") return Response.json({ ok: true, duplicate: true });
    if (["fleet_summary", "silent_vessels"].includes(cmd?.name)) {
      await runReport(cmd.name, new Date(), `update-${update.update_id}`, false);
      await record(update, message, null, "sent");
      return Response.json({ ok: true });
    }
    if (cmd) {
      // Only Operations administrators can enroll sources or redirect evidence.
      const admins = await tg("getChatAdministrators", { chat_id: GROUP });
      if (!admins.some(a => a.user.id === message.from?.id)) return Response.json({ ok: true, ignored: "Administrator required" });
      if (!cmd.fleet) {
        await reply(message, `Use /${cmd.name} followed by one of:\n${FLEETS.join("\n")}`);
      } else if (cmd.name === "register_topic") {
        if (!inOperations || !Number.isSafeInteger(message.message_thread_id)) return Response.json({ ok: true, ignored: "Use inside an Operations topic" });
        await db("telegram_forward_routes?on_conflict=key", "POST", { key: `topic:${cmd.fleet}`, value: { thread_id: message.message_thread_id } });
        await reply(message, `✅ This topic is now registered for ${cmd.fleet} — matching vessel messages and photos will be forwarded here automatically.`);
      } else {
        if (inOperations || !["group", "supergroup"].includes(message.chat.type)) return Response.json({ ok: true, ignored: "Use inside the vessel reporting group" });
        await db("telegram_forward_routes?on_conflict=key", "POST", { key: `source:${message.chat.id}`, value: { fleet: cmd.fleet, vessel: message.chat.title || "Vessel" } });
        await reply(message, `✅ This reporting group is registered for ${cmd.fleet}. New messages and photos will be forwarded to Operations.`);
      }
      await record(update, message, message.message_thread_id || null, "sent");
      return Response.json({ ok: true });
    }
    if (inOperations) {
      const saved = await saveReport(message, source);
      await record(update, message, message.message_thread_id, "sent", message.message_id);
      return Response.json({ ok: true, recorded: saved, already_in_operations: true });
    }
    const destination = await route(`topic:${source.fleet}`);
    thread = destination?.thread_id;
    if (!Number.isSafeInteger(thread) || thread < 1) throw new Error(`No registered topic for ${source.fleet}`);
    await saveReport(message, source);
    // ponytail: album items forward individually; batch them only if album layout is required.
    const forwarded = await tg("forwardMessage", {
      chat_id: GROUP, message_thread_id: thread,
      from_chat_id: message.chat.id, message_id: message.message_id,
    });
    // ponytail: at-least-once delivery; a crash between send and record can duplicate a message.
    await record(update, message, thread, "sent", forwarded.message_id);
    console.log(JSON.stringify({ forwarded: update.update_id, source: message.chat.id, topic: thread, target: forwarded.message_id }));
    return Response.json({ ok: true });
  } catch (error) {
    const blocked = error.telegramCode === 400 && /protected|can't be forwarded|cannot be forwarded|message to forward not found/i.test(error.message);
    console.error(JSON.stringify({ update_id: update.update_id, source: message.chat.id, error: error.message }));
    try { await record(update, message, thread, blocked ? "blocked" : "failed", null, error.message); } catch (auditError) {
      console.error(`Could not record failure: ${auditError.message}`);
      return new Response("Retry required", { status: 503 });
    }
    if (blocked) {
      try { await tg("sendMessage", { chat_id: GROUP, text: `⚠ Evidence forwarding blocked for ${source?.vessel || message.chat.id}, message ${message.message_id}. ${error.message}` }); } catch (alertError) { console.error(alertError.message); }
      return Response.json({ ok: true, blocked: true });
    }
    // Non-2xx keeps Telegram's update queued for retry; the failure is also stored for recovery.
    return new Response("Retry required", { status: 503 });
  }
}

Deno.serve(handle);
