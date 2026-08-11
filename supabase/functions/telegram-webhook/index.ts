import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SECRET = Deno.env.get("TG_WEBHOOK_SECRET") || ""; // set in Supabase secrets; .env.example documents it
const GROUP_ID = "-5238067032";
const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const HDR = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const VESSELS: [string, string][] = [
  ["Amelia","12ec4a84-8621-43e7-9b40-24f0a9c4e47f"],["Balyena","2d1b080d-ef33-4140-8b06-28c3d18dca2d"],
  ["Bariles","fad04c83-2b64-45bf-85f3-c4fc72149bba"],["Buaya","0dba5ff2-5f92-41ea-93eb-ec16ce069fca"],
  ["Dangit","49cfa78b-c2cc-45bf-a954-f290f3daf506"],["Espada","879eb14b-5885-4b96-b924-edd35699dc63"],
  ["FS-2","b355675d-2fbd-439c-b905-d8ef1bc2d34f"],["Gindara","928cbab1-bb54-4d23-a34c-acc10bf5dfc8"],
  ["IloIlo","0df05c15-8050-4ca7-87ce-5f6d2c791eb7"],["Kanduli","557327de-4ec2-42b9-ae65-eb9196bcab1d"],
  ["Modesto","dcec3b53-e087-4f16-a5b4-8a5eca31c436"],["Phil Bataan","9b0cc9f4-447d-4922-b377-12c59a375f39"],
  ["Phil Bicol","2053770b-e68d-4c6d-bd7d-bd125a4b9297"],["Phil Bohol","1ff88791-6e68-4858-a2d0-fd68badf2d8b"],
  ["Phil Cebu","a460033e-8dbd-4beb-a626-faa5ebf4c5af"],["Phil Laguna","5f0905e5-8b16-4f49-9dff-841f439c905f"],
  ["Phil Laoag","277022c3-9916-41a1-b9b7-c11feab5a9c2"],["Phil Leyte","98662498-6f0b-4c53-9034-9882777b8d9f"],
  ["Phil Mindanao","b7d36042-d9b5-4d86-8b89-0f0ffe7afb4b"],["Phil Samar","f8181c0e-584d-4ece-abff-0fcf5a5a7435"],
  ["Phil Tarlac","f92a3817-032f-4862-a6a8-4f3e45a47d7f"],["Ramona","86fb745f-9a15-40f0-8a96-4efbc2ae3116"],
  ["Rosalinda","054bd8a7-c975-4e94-9854-3e4fefab7677"],["Tamban","49bf9183-b544-4553-8317-6f5108f14903"],
  ["Viana","1b45e305-b706-4330-8762-df5223cc39c5"],
];
const K = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const VKEYS = VESSELS.map(([n, id]) => [K(n), id] as [string, string]).sort((a, b) => b[0].length - a[0].length);
const MONTHS: Record<string, number> = {JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12};
function tryK(s: string | null | undefined): string | null { const u = K(s || ""); for (const [k, id] of VKEYS) if (u.includes(k)) return id; return null; }
function resolveVessel(t: string, sender?: string | null): string | null {
  const m = t.match(/(?:VESSEL|VSL)\s*NAME\s*[:=]\s*([^\n]+)/i);
  let id = m ? tryK(m[1]) : null;
  if (!id && sender) id = tryK(sender);
  if (!id) { const lines = t.split("\n").map((x) => x.trim()).filter(Boolean); id = tryK((lines[0] || "") + " " + (lines[1] || "")); }
  if (!id) id = tryK(t);
  return id;
}
function num(s: string | undefined): number | null { if (!s) return null; const v = parseFloat(s.replace(/[ ,]/g, "")); return isNaN(v) ? null : v; }
function parseDate(t: string): string | null {
  let m = t.match(/(\d{1,2})\s*[-\s]?\s*([A-Za-z]{3,9})\s*[-\s]?\s*(\d{4})/);
  if (m) { const mm = MONTHS[m[2].slice(0,3).toUpperCase()]; if (mm) return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[1]).padStart(2,"0")}`; }
  m = t.match(/([A-Za-z]{3,9})\s+(\d{1,2})[, ]+(\d{4})/);
  if (m) { const mm = MONTHS[m[1].slice(0,3).toUpperCase()]; if (mm) return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[2]).padStart(2,"0")}`; }
  return null;
}
function parseTime(t: string): string | null {
  // Anchor to the TIME field (H optional, "HH:MM" ok) so we never grab a stray NNNNH from the ROB line;
  // fall back to any HHMM+H token for reports that phrase the time differently.
  const field = t.match(/\bTIME\b\s*[:=]\s*(\d{1,2}[:.]?\d{2})\s*(?:H|HRS?)?/i);
  const raw = field ? field[1] : (t.match(/\b(\d{3,4})\s*H\b/i) || [])[1];
  if (!raw) return null;
  const h = raw.replace(/[:.]/g, "").padStart(4, "0"); let hh = +h.slice(0,2); const mn = +h.slice(2); if (hh === 24) hh = 0;
  return hh < 24 && mn < 60 ? `${String(hh).padStart(2,"0")}:${String(mn).padStart(2,"0")}` : null;
}
// "ROB BEFORE DISCHARGING: FO 24,414 L" is the CARGO in-transit figure, not the vessel's bunkers —
// but it contains "ROB" and a litre figure, so lastIndexOf("ROB") below would grab it whenever the
// discharge block sits after CURRENT ROB, and store the wrong fuel number. Same class as BURN_SKIP.
// KEEP IN SYNC with ops/parse-raw-to-daily.mjs — that copy holds the selftest.
const DIS_ROB_LINE = /IN[\s-]?TRANSIT|BEFORE\s+DISCHARG/i;
function findRob(t: string): {rob: number|null, ft: string|null, flag: string|null} {
  t = t.split("\n").filter((l) => !DIS_ROB_LINE.test(l)).join("\n");
  const robIdx = t.toUpperCase().lastIndexOf("ROB"); const block = robIdx >= 0 ? t.slice(robIdx) : t;
  const NUM = "(\\d[\\d,\\.\\s]*\\d|\\d)", UNIT = "(KL|KLTRS?|L|LTRS?|LITERS?)";
  for (const [lab, ft] of [["F\\.?\\s*O\\.?","FO"],["FUEL\\s*OIL","FO"],["D\\.?\\s*O\\.?","DO"],["DIESEL\\s*OIL","DO"]]) {
    const re = new RegExp(lab + "\\s*\\)?\\s*[:=\\s]*?" + NUM + "\\s*" + UNIT, "i");
    const m = block.match(re) || t.match(re);
    if (m) { const v = num(m[1]); const unit = m[2].toUpperCase(); if (v === null) continue;
      if (unit.startsWith("KL")) return {rob: v * 1000, ft, flag: "kl_conv"};
      return {rob: v, ft, flag: null}; }
  }
  return {rob: null, ft: null, flag: "no_rob"};
}
function legStatus(t: string): string | null {
  const u = t.toUpperCase();
  if (/\bSAILING\b|AT\s+SEA|STEAMING|\bUNDERWAY\b|EN ?ROUTE|BOUND FOR|PROCEED/.test(u)) return "sea";
  if (/SHIP\s?YARD|DRY\s?DOCK|DRYDOCK/.test(u)) return "standby";
  if (/DISCHARG/.test(u)) return "discharging";
  if (/\bLOADING\b|\bLOAD\b/.test(u)) return "loading";
  if (/ANCHOR/.test(u)) return "anchor";
  if (/DECK.*ENGINE.*WATCH|ENGINE.*WATCH|WATCH ?KEEPING|STAND ?BY/.test(u)) return "standby";
  if (/BERTH|\bPORT\b|JETTY|TERMINAL|PIER|WHARF/.test(u)) return "port";
  return null;
}
const dezw = (s: string): string => (s || "").replace(/[\u200E\u200F\u202A-\u202E]/g, ""); // Balyena's client injects LTR marks; not whitespace, so trim() leaves them
// ponytail: Balyena writes no "LOCATION:" label, and has no stable layout either — 4+ shapes across 25
// messages (place above the date, below it, or after LAT). So do NOT guess by position: a positional
// rule picks "MANEUVERING FOR DEPARTURE" as a place, and a wrong location beats a blank one only for
// the person who wrote the rule. Whitelist instead — a line is a place only if it names one.
// Only reached when the labeled form is absent, so the other 9 vessels (loc ~100%) never touch this.
// Ceiling: a berth with none of these words stays unparsed — that is the template's job to fix, not
// another heuristic's. KEEP IN SYNC with ops/parse-raw-to-daily.mjs — that copy holds the selftest.
const PLACEWORD = /\b(ANCHORAGE|SHIPYARD|DOCKYARD|DRY ?DOCK|BERTH|TERMINAL|JETTY|WHARF|PIER|PORT|HARBOU?R|BAY|ISLAND)\b/i;
// A place line often carries the position right after it: "NAVOTAS ANCHORAGE, LAT. 14°38.505N LONG.
// 120°56.424E". loc() trimmed that tail but locFree() did not, so Balyena's one-line form stored the
// whole string and the Report log row grew three lines tall. The asymmetry WAS the bug — one
// definition now, used by both paths. KEEP IN SYNC with ops/parse-raw-to-daily.mjs.
const LOC_TAIL = /\b(DETAILED|STATUS|ACTIVITY|LAT(?:ITUDE)?|LONG(?:ITUDE)?|POSITION|DEP\.|ROB)\b/i;
const locTail = (s: string): string => s.split(LOC_TAIL)[0].replace(/\s+/g, " ").trim().replace(/^[.,:\-]+|[.,:\-]+$/g, "");
function locFree(t: string): string | null {
  const L = dezw(t).split("\n").map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < Math.min(L.length, 8); i++) {
    let s = L[i];
    if (!PLACEWORD.test(s)) continue;
    if (parseDate(s)) continue;                        // "JULY 16, 2026 / 0600H" is not a place
    if (/^(DEP|ARR)\.?\s*ROB|ROB\b/i.test(s)) continue;
    s = s.replace(/^[^:]*\b(PORT OF ORIGIN|DESTINATION|LOCATION)\b\s*[:=]\s*/i, ""); // keep the place, drop the label
    s = locTail(s);                                    // drop any LAT/LONG/position tail on the same line
    if (s && !PLACEWORD.test(s)) continue;             // label stripped to nothing meaningful
    if (s) return s.slice(0, 50);
  }
  return null;
}
function loc(t: string): string | null {
  const m = t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i) || t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);
  if (!m) return locFree(t);
  const s = locTail(m[1]);
  return s.slice(0, 50) || null;
}
function voy(t: string): string | null { const m = t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i); return m ? m[1] : null; }
// ---- discharging report: the five points ops asked for ------------------------------------------
// No vessel sends these today, so these labels ARE the template the crew gets — parser and form are
// one spec. Kept as TEXT exactly as written: "4.5 BAR" and "350 M3/HR" carry units the crews are not
// consistent about, and a wrong unit guess silently corrupts a contract figure.
// ORDER MATTERS: SPARE is tested before PUMP…USED, or "SPARE PUMP & ENGINE LAST USED" — which
// contains both PUMP and USED — lands in dis_pump_used and the two fields swap.
// KEEP IN SYNC with ops/parse-raw-to-daily.mjs — that copy holds the selftest (`--selftest`).
const DIS_FIELDS: [string, RegExp][] = [
  ["dis_spare_last", /\bSPARE\b/i],
  ["dis_pump_used", /\bPUMP\b[^\n]*\bUSED\b/i],
  ["dis_rob_before", DIS_ROB_LINE], // same regex findRob uses to EXCLUDE the line — one definition, no drift
  ["dis_manifold", /\bMANIFOLD\b/i],
  ["dis_rate", /DISCHARG\w*\s*RATE/i],
];
function discharge(t: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of dezw(t).split("\n")) {
    // Label must be the whole left side of one line: "[^\n]*" not "[\s\S]*" so an empty label can
    // never swallow the next line's answer into the wrong field.
    const m = line.match(/^\s*([^:=\n]{3,48}?)\s*[:=]\s*([^\n]*)$/);
    if (!m) continue;
    const lab = m[1], val = m[2].replace(/\s+/g, " ").trim();
    if (!val) continue; // "MANIFOLD PRESSURE:" with nothing after it = not stated, stays NULL
    for (const [k, re] of DIS_FIELDS) {
      if (out[k]) continue; // first occurrence wins — a later restatement never overwrites
      if (re.test(lab)) { out[k] = val.slice(0, 120); break; }
    }
  }
  return out;
}
// ---- Phase 4: the form, and the bot answering back ----------------------------------------------
// ONE table drives three things that must never disagree: the blank form /discharge hands out, the
// worked example under it, and the "what's missing" list in the acknowledgement. Editing a label
// here changes all three at once, and the selftest re-parses this table through discharge() so a
// label that the parser can no longer read fails the build instead of the vessel.
// KEEP IN SYNC with ops/parse-raw-to-daily.mjs — that copy holds the selftest.
const DIS_FORM: [string, string, string][] = [
  ["CARGO PUMP & ENGINE USED", "dis_pump_used", "CP#1 / A/E#2"],
  ["SPARE PUMP & ENGINE LAST USED", "dis_spare_last", "CP#2 / A/E#1 - 05 AUG 2026"],
  ["ROB BEFORE DISCHARGING", "dis_rob_before", "FO 24,414 L"],
  ["MANIFOLD PRESSURE", "dis_manifold", "4.5 BAR"],
  ["DISCHARGE RATE", "dis_rate", "350 M3/HR"],
];
const disForm = (filled: boolean): string =>
  "DISCHARGING REPORT\n" + DIS_FORM.map(([lab, , eg]) => lab + ": " + (filled ? eg : "")).join("\n");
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
// Only answer messages that are TRYING to be a report. resolveVessel() falls back to the sender's
// Telegram display name, so gating on that would make the bot reply to every chat message from
// anyone whose name contains a vessel name. Gate on the text itself instead.
const looksLikeReport = (t: string): boolean => /\bROB\b/i.test(t) || /(?:VESSEL|VSL)\s*NAME\s*[:=]/i.test(t);
// What to say back, or null to stay quiet. Pure — no I/O — so the selftest can pin every branch.
// A rejected report is named as rejected: "we could not read X" beats silence, which reads to the
// crew as success. KEEP IN SYNC with ops/parse-raw-to-daily.mjs.
function ackText(t: string, vessel: string | null, rob: number | null, dis: Record<string, string>, leg: string | null): string | null {
  if (!looksLikeReport(t)) return null;                       // ordinary group chatter — say nothing
  if (!vessel) return "⚠ Not recorded — could not tell which vessel this is. Add a line: VESSEL NAME: <name>";
  if (rob === null) return "⚠ Not recorded — could not read the fuel figure. Use: CURRENT ROB then FO: 24,414 L on the next line";
  const done = "✅ Recorded" + (rob != null ? " — ROB " + rob.toLocaleString("en-US") + " L" : "");
  if (leg !== "discharging") return done;
  const missing = DIS_FORM.filter(([, key]) => !dis[key]).map(([lab]) => lab);
  if (!missing.length) return done + ". Discharging report complete — all 5 points received.";
  return done + ".\n⚠ Discharging report missing " + missing.length + " of 5:\n" +
    missing.map((l) => "  " + l + ":").join("\n") + "\nReply with those lines to complete it.";
}
// ---- reported burn (total_cons) ---------------------------------------------------------------
// Feeds "Unexplained loss" (ROB drop - reported burn > 80 L). Was dead on every live row: the parser
// read ROB and nothing else, so total_cons was null on 100% of bot rows. Crews type it in three
// notations: "AE2 FC = 138L" (FC section), "AE2 RH: 6H=108L" (litres on the hours line), and
// "A/E#1: 4x30 = 120 ltrs" (hours x rate = litres). FS-2 states the same litres in BOTH sections, so
// FC wins and RH litres are only a fallback — summing both doubled its burn.
// ponytail: engine HOURS are not extracted — those columns exist but nothing reads them.
// Tanks are the trap: "ME SVC TANK (L) = 770" is engine-shaped, so tank/ROB lines are skipped first.
// KEEP IN SYNC with ops/parse-raw-to-daily.mjs — that copy holds the selftest (`--selftest`).
const BURN_SKIP = /TANK|SVC|SOT|FOT|\bROB\b|GREASE|\bFW\b|\bL\.?O\.?\b|\bH\.?O\.?\b|\bG\.?O\.?\b|DRAFT|SOUNDING/i;
const isEngine = (s: string): boolean => /\bCPE|CPE#|A\.?\s?\/\s?E|\bAE\s?\d|M\s?\/\s?E|\bPME\b|\bSME\b|\bSMR\b/i.test(s);
function findBurn(t: string): number | null {
  let fc = 0, sawFC = false, rh = 0, sawRH = false;
  for (const line of dezw(t).split("\n")) {
    const s = line.trim();
    if (!s || BURN_SKIP.test(s) || !isEngine(s)) continue;
    if (/L\s*\/\s*HR/i.test(s)) continue;                                   // "AE2 FC: 6L/HR" is a rate, not a total
    let m;
    if ((m = s.match(/\d+(?:\.\d+)?\s*[xX]\s*\d+(?:\.\d+)?\s*=\s*([\d,]+(?:\.\d+)?)/))) { const l = num(m[1]); if (l != null) { rh += l; sawRH = true; } continue; }
    if ((m = s.match(/\d+(?:\.\d+)?\s*(?:H|HRS?)\s*[-=]\s*([\d,]+(?:\.\d+)?)\s*L/i))) { const l = num(m[1]); if (l != null) { rh += l; sawRH = true; } continue; }
    if (/\bFC\b|FUEL\s*CONSUM/i.test(s)) { if ((m = s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L\b/i))) { const l = num(m[1]); if (l != null) { fc += l; sawFC = true; } } continue; }
    if (/RH\b|RUNNING\s*HOUR/i.test(s)) continue;                           // hours only — no litres to take
    if ((m = s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L(?:TRS?)?\b/i))) { const l = num(m[1]); if (l != null) { rh += l; sawRH = true; } }
  }
  const v = sawFC ? fc : (sawRH ? rh : null);
  return v == null ? null : +v.toFixed(1);
}
// ponytail: Balyena signs off "-Capt. Marcelino E. Jaluag" instead of a "Reported by:" field.
// Gindara and FS-2 carry no name anywhere — no parser can invent one, that needs a template change.
function repByFree(t: string): string | null {
  const L = dezw(t).split("\n").map((x) => x.trim()).filter(Boolean);
  const m = (L[L.length - 1] || "").match(/^[-–—]\s*([A-Za-z][A-Za-z.,'’\s]{2,39})$/);
  return m ? m[1].trim() : null;
}
function repBy(t: string): string | null {
  const m = t.match(/REPORTED\s*BY\s*[:=]\s*([^\n|]+)/i); if (!m) return repByFree(t);
  let s = m[1].replace(/\s+/g, " ").trim().replace(/^[.:\-]+|[.:\-]+$/g, "");
  s = s.split(/\b(VESSEL|DATE|TIME|NOTED|CURRENT|ROB|VOY)\b/i)[0].trim().replace(/[.:\-]+$/, "").trim();
  return s.slice(0, 40) || null;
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
  if (String(msg.chat?.id) !== GROUP_ID) return new Response("ignored", { status: 200 });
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
  try { const dq = await fetch(`${URL}/rest/v1/fuel_msg_raw?telegram_msg_id=eq.${msg.message_id}&select=id`, { headers: HDR }); const dj = await dq.json(); if (Array.isArray(dj) && dj.length) return new Response(JSON.stringify({ ok: true, dedup: true }), { headers: { "content-type": "application/json" } }); } catch (_) { /* ignore */ }
  const sender = msg.from ? [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ") || msg.from.username : null;
  const msgTs = msg.date ? new Date(msg.date * 1000).toISOString() : null;
  const vessel = resolveVessel(text, sender);
  let d = parseDate(text); const tm = parseTime(text);
  if (d && msgTs && d > msgTs.slice(0, 10)) d = msgTs.slice(0, 10);
  const { rob, ft, flag } = findRob(text);
  const location = loc(text); const voyage = voy(text); const reportedBy = repBy(text);
  let conf = 1.0;
  if (!vessel) conf -= 0.5;
  if (!d) conf -= 0.2;
  if (rob === null) conf -= 0.2; else if (flag === "kl_conv") conf -= 0.1;
  const rawId = await insert("fuel_msg_raw", { telegram_msg_id: msg.message_id, chat_id: String(msg.chat?.id ?? ""), sender, raw_text: text.slice(0, 4000), msg_ts: msgTs, processed: !!(vessel && rob !== null), parse_confidence: Math.max(conf, 0), parsed_by: "bot" });
  if (vessel && rob !== null) {
    const reportTs = d ? `${d}T${tm ?? "12:00"}:00+08:00` : msgTs;
    const newId = await insert("fuel_daily_log", { vessel_id: vessel, log_date: d ?? msgTs?.slice(0, 10), report_ts: reportTs, leg_status: legStatus(text), fuel_type: ft, rob, unit: "L", total_cons: findBurn(text), location, voyage, reported_by: reportedBy, raw_id: rawId, confidence: Math.max(conf, 0), parsed_by: "bot", ...discharge(text) });
    if (newId) { const p = fetch(`${URL}/functions/v1/interpret-report`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ id: newId, text }) }).catch(() => {}); try { (globalThis as any).EdgeRuntime?.waitUntil ? (globalThis as any).EdgeRuntime.waitUntil(p) : await p; } catch (_) { try { await p; } catch (_2) {} } }
    // realtime: content-free ping so open dashboards re-fetch instantly. No row data on the wire → no price leak; the client re-reads through fuel-portal (which strips price for non-admins).
    fetch(`${URL}/realtime/v1/api/broadcast`, { method: "POST", headers: { ...HDR, "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ topic: "reports", event: "new", payload: {} }] }) }).catch(() => {});
  }
  // Answer the crew. Silence is what made ~20 reports vanish unnoticed: a message that failed to
  // parse was simply dropped, and nobody on the vessel ever learned it had not landed.
  const ack = ackText(text, vessel, rob, discharge(text), legStatus(text));
  if (ack) reply(msg.chat.id, msg.message_id, ack);
  return new Response(JSON.stringify({ ok: true, vessel: !!vessel, rob, location, voyage, reported_by: reportedBy, leg: legStatus(text), flag, ack }), { headers: { "content-type": "application/json" } });
});