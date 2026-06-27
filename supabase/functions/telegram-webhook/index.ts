import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const SECRET = "whk_pnl_7Qm2Zt9Lp4Xv1Bd8Ns";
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
  let m = t.match(/(\d{1,2})\s*[-\s]\s*([A-Za-z]{3,9})\s*[-\s]\s*(\d{4})/);
  if (m) { const mm = MONTHS[m[2].slice(0,3).toUpperCase()]; if (mm) return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[1]).padStart(2,"0")}`; }
  m = t.match(/([A-Za-z]{3,9})\s+(\d{1,2})[, ]+(\d{4})/);
  if (m) { const mm = MONTHS[m[1].slice(0,3).toUpperCase()]; if (mm) return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[2]).padStart(2,"0")}`; }
  return null;
}
function parseTime(t: string): string | null {
  const m = t.match(/\b(\d{3,4})\s*H\b/i); if (!m) return null;
  const h = m[1].padStart(4, "0"); let hh = +h.slice(0,2); const mn = +h.slice(2); if (hh === 24) hh = 0;
  return hh < 24 && mn < 60 ? `${String(hh).padStart(2,"0")}:${String(mn).padStart(2,"0")}` : null;
}
function findRob(t: string): {rob: number|null, ft: string|null, flag: string|null} {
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
function loc(t: string): string | null {
  const m = t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i) || t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);
  if (!m) return null;
  let s = m[1].replace(/\s+/g, " ").trim().replace(/^[.:\-]+|[.:\-]+$/g, "");
  s = s.split(/\b(DETAILED|STATUS|ACTIVITY|LAT|POSITION|DEP\.|ROB)\b/i)[0].trim();
  return s.slice(0, 50) || null;
}
function voy(t: string): string | null { const m = t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i); return m ? m[1] : null; }
function repBy(t: string): string | null {
  const m = t.match(/REPORTED\s*BY\s*[:=]\s*([^\n|]+)/i); if (!m) return null;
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
  if (req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return new Response("forbidden", { status: 401 });
  let body: any; try { body = await req.json(); } catch { return new Response("ok", { status: 200 }); }
  const msg = body.message || body.channel_post || body.edited_message;
  const text: string | undefined = msg?.text || msg?.caption;
  if (!msg || !text || text.length < 20) return new Response("ok", { status: 200 });
  if (String(msg.chat?.id) !== GROUP_ID) return new Response("ignored", { status: 200 });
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
    const newId = await insert("fuel_daily_log", { vessel_id: vessel, log_date: d ?? msgTs?.slice(0, 10), report_ts: reportTs, leg_status: legStatus(text), fuel_type: ft, rob, unit: "L", location, voyage, reported_by: reportedBy, raw_id: rawId, confidence: Math.max(conf, 0), parsed_by: "bot" });
    if (newId) { const p = fetch(`${URL}/functions/v1/interpret-report?pw=PNLfuel2026`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: newId, text }) }).catch(() => {}); try { (globalThis as any).EdgeRuntime?.waitUntil ? (globalThis as any).EdgeRuntime.waitUntil(p) : await p; } catch (_) { try { await p; } catch (_2) {} } }
  }
  return new Response(JSON.stringify({ ok: true, vessel: !!vessel, rob, location, voyage, reported_by: reportedBy, leg: legStatus(text), flag }), { headers: { "content-type": "application/json" } });
});
