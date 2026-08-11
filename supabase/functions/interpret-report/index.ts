import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { verifyUser, isAdminUser } from "../_shared/auth.ts";
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AI_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = "claude-haiku-4-5-20251001";
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS" };
const BASE = `You are a marine fuel-audit analyst reviewing a vessel's fuel/engine report. Read the WHOLE message carefully - the activity narrative, the engine start/stop log, fuel consumption and transfers - and judge what actually happened. Be precise and conservative: if the message is ambiguous, lower your confidence rather than guessing. Return ONLY a JSON object, no other text, with these keys:
"status": one of "sailing","maneuvering","anchored","docked","drydock","loading","discharging","unknown"
"main_engine_running": true or false (did the MAIN engine / ME run at all during this report period)
"main_engine_justified": true or false - apply the operator rules below
"me_fuel_l": number or null - total MAIN engine fuel consumed this report in litres. Sum BOTH mains if twin (e.g. PME FC + SME FC), or the M/E line. null if not stated.
"ae_fuel_l": number or null - total AUXILIARY engine / generator fuel consumed (AE, A/E, S.A/E, P.A/E, generator lines, summed). null if not stated.
"pump_fuel_l": number or null - cargo pump / CPE fuel consumed (CPE FC lines, summed). null if not stated.
"fuel_events": array of short strings for notable events (e.g. "bunkered 20000L","internal transfer 634L","ME ran ~4h")
"concern": one of "none","me_idle_waste","high_burn","possible_transfer","data_error","status_mismatch"
"summary": ONE sentence, plain English, of what the vessel did and any fuel concern
"confidence": number 0 to 1`;
async function getRules(): Promise<string> {
  try { const r = await fetch(`${SB_URL}/rest/v1/ai_rules?select=rule&active=is.true&order=created_at.asc`, { headers: H }); if (!r.ok) return ""; const j = await r.json(); if (!Array.isArray(j) || !j.length) return ""; return "\n\nOPERATOR RULES (lessons taught by this fleet's managers - apply them STRICTLY, they override your defaults):\n" + j.map((x: any, i: number) => `${i + 1}. ${x.rule}`).join("\n"); } catch { return ""; }
}
async function interpret(text: string, rules: string) {
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": AI_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ model: MODEL, max_tokens: 600, messages: [{ role: "user", content: BASE + rules + "\n\nReport:\n" + text.slice(0, 4000) }] }) });
  if (!r.ok) throw new Error("ai " + r.status + " " + (await r.text()).slice(0, 200));
  const j = await r.json();
  let t = (j.content && j.content[0] && j.content[0].text || "").trim();
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  return JSON.parse(t);
}
const nn = (x: any) => (typeof x === "number" && !isNaN(x)) ? x : null;
async function save(id: string, v: any) {
  const fields = { ai_status: v.status ?? null, ai_me_running: v.main_engine_running ?? null, ai_me_justified: v.main_engine_justified ?? null, ai_concern: v.concern ?? null, ai_summary: (v.summary ?? "").slice(0, 500), ai_confidence: typeof v.confidence === "number" ? v.confidence : null, me_fc: nn(v.me_fuel_l), ae_fc: nn(v.ae_fuel_l), pump_fc: nn(v.pump_fuel_l), ai_at: new Date().toISOString() };
  await fetch(`${SB_URL}/rest/v1/fuel_daily_log?id=eq.${id}`, { method: "PATCH", headers: { ...H, Prefer: "return=minimal" }, body: JSON.stringify(fields) });
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });
  // Two callers, no shared password: telegram-webhook (server-to-server, presents the service-role key) and the
  // admin rulebook UI (user JWT with role=admin). Everyone else — including a logged-in cadet — gets 401.
  const svc = (req.headers.get("authorization") || "") === `Bearer ${SB_KEY}`;
  if (!svc && !isAdminUser(await verifyUser(req))) return J({ error: "unauthorized" }, 401);
  let bodyText: string | null = u.searchParams.get("text"); let bodyId: string | null = null; let addRule: string | null = null;
  if (req.method === "POST") { try { const b = await req.json(); bodyText = bodyText || b.text || null; bodyId = b.id || null; addRule = b.addRule || null; } catch (_) {} }
  if (u.searchParams.get("rules") === "1") { const r = await fetch(`${SB_URL}/rest/v1/ai_rules?select=id,rule,active&order=created_at.asc`, { headers: H }); return J(await r.json()); }
  if (addRule) { const r = await fetch(`${SB_URL}/rest/v1/ai_rules`, { method: "POST", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify({ rule: String(addRule).slice(0, 1000), source: "ops" }) }); return J({ ok: r.ok, added: true }); }
  if (req.method === "DELETE") { const rid = u.searchParams.get("ruleId"); if (rid) { await fetch(`${SB_URL}/rest/v1/ai_rules?id=eq.${rid}`, { method: "DELETE", headers: H }); return J({ ok: true, deleted: true }); } }
  if (!AI_KEY) return J({ ok: false, error: "ANTHROPIC_API_KEY not set in Supabase secrets" }, 400);
  const rules = await getRules();
  if (bodyText) { try { const v = await interpret(bodyText, rules); if (bodyId) await save(bodyId, v); return J({ ok: true, saved: !!bodyId, result: v }); } catch (e) { return J({ ok: false, error: String(e) }, 500); } }
  const n = Math.min(parseInt(u.searchParams.get("backfill") || "0") || 0, 50);
  if (n > 0) {
    const q = await fetch(`${SB_URL}/rest/v1/fuel_daily_log?select=id,fuel_msg_raw(raw_text)&ai_at=is.null&raw_id=not.is.null&order=report_ts.desc&limit=${n}`, { headers: H });
    const rows: any[] = await q.json();
    let done = 0; const errs: string[] = [];
    for (const row of rows) { const txt = row.fuel_msg_raw && row.fuel_msg_raw.raw_text; if (!txt) continue; try { const v = await interpret(txt, rules); await save(row.id, v); done++; } catch (e) { errs.push(String(e).slice(0, 120)); } }
    return J({ ok: true, processed: done, found: rows.length, errors: errs.slice(0, 3) });
  }
  return J({ ok: true, rules_loaded: rules ? rules.split("\n").length - 3 : 0 });
});
