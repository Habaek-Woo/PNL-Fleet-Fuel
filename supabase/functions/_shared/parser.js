// THE report parser. One definition, imported by both callers:
//   supabase/functions/telegram-webhook/index.ts  — live ingestion (Deno)
//   ops/parse-raw-to-daily.mjs                    — re-parse / gap recovery (Node)
//
// It used to exist twice, held together by "KEEP IN SYNC" comments and drift guards in the selftest.
// The guards worked, but they only ever caught drift after someone wrote it, and only for the handful
// of constants they named. Drift here is invisible and slow: live reports and re-parsed reports
// disagree about what a message said, and nobody finds out until a fuel figure is disputed.
//
// Plain .js, not .ts, on purpose — it is the one thing both runtimes read without a build step. Deno
// imports ESM JavaScript directly, Node imports it directly, and there is no transpile to get wrong.
// Type annotations would buy nothing here and cost the Node side a toolchain.
// The selftest lives in ops/parse-raw-to-daily.mjs (`--selftest`) and covers every function below.

export const VESSELS = [["Amelia","12ec4a84-8621-43e7-9b40-24f0a9c4e47f"],["Balyena","2d1b080d-ef33-4140-8b06-28c3d18dca2d"],["Bariles","fad04c83-2b64-45bf-85f3-c4fc72149bba"],["Buaya","0dba5ff2-5f92-41ea-93eb-ec16ce069fca"],["Dangit","49cfa78b-c2cc-45bf-a954-f290f3daf506"],["Espada","879eb14b-5885-4b96-b924-edd35699dc63"],["FS-2","b355675d-2fbd-439c-b905-d8ef1bc2d34f"],["Gindara","928cbab1-bb54-4d23-a34c-acc10bf5dfc8"],["IloIlo","0df05c15-8050-4ca7-87ce-5f6d2c791eb7"],["Kanduli","557327de-4ec2-42b9-ae65-eb9196bcab1d"],["Modesto","dcec3b53-e087-4f16-a5b4-8a5eca31c436"],["Phil Bataan","9b0cc9f4-447d-4922-b377-12c59a375f39"],["Phil Bicol","2053770b-e68d-4c6d-bd7d-bd125a4b9297"],["Phil Bohol","1ff88791-6e68-4858-a2d0-fd68badf2d8b"],["Phil Cebu","a460033e-8dbd-4beb-a626-faa5ebf4c5af"],["Phil Laguna","5f0905e5-8b16-4f49-9dff-841f439c905f"],["Phil Laoag","277022c3-9916-41a1-b9b7-c11feab5a9c2"],["Phil Leyte","98662498-6f0b-4c53-9034-9882777b8d9f"],["Phil Mindanao","b7d36042-d9b5-4d86-8b89-0f0ffe7afb4b"],["Phil Samar","f8181c0e-584d-4ece-abff-0fcf5a5a7435"],["Phil Tarlac","f92a3817-032f-4862-a6a8-4f3e45a47d7f"],["Ramona","86fb745f-9a15-40f0-8a96-4efbc2ae3116"],["Rosalinda","054bd8a7-c975-4e94-9854-3e4fefab7677"],["Tamban","49bf9183-b544-4553-8317-6f5108f14903"],["Viana","1b45e305-b706-4330-8762-df5223cc39c5"]];
const MONTHS={JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12};
const Kn=s=>s.toUpperCase().replace(/[^A-Z0-9]/g,"");
// Longest key first, so "Phil Bataan" is tested before a shorter name that is a substring of it.
const VKEYS=VESSELS.map(([n,id])=>[Kn(n),id]).sort((a,b)=>b[0].length-a[0].length);
function tryK(s){const u=Kn(s||"");for(const[k,id]of VKEYS)if(u.includes(k))return id;return null;}
export function resolveVessel(t,sender){const m=t.match(/(?:VESSEL|VSL)\s*NAME\s*[:=]\s*([^\n]+)/i);let id=m?tryK(m[1]):null;if(!id&&sender)id=tryK(sender);if(!id){const lines=t.split("\n").map(x=>x.trim()).filter(Boolean);id=tryK((lines[0]||"")+" "+(lines[1]||""));}if(!id)id=tryK(t);return id;}
// One rule for what calendar day a report is filed under. The crew's clock is Philippine (UTC+8);
// Telegram stamps UTC. Comparing the crew's stated date against the message's UTC date calls every
// 00:00-07:59 PH report "the future" and bumps it back a day — and that window IS the 0600H daily
// report, every vessel, every day. A wrong log_date puts two days of burn on one ROB delta and
// collides with yesterday's (vessel_id, report_ts) slot. It was fixed in ops/parse-raw-to-daily.mjs
// and not in the webhook, because this clamp lived OUTSIDE this file where no drift guard could see
// it. Same class as the parser copies: shared now, so there is one answer.
export function reportDate(stated,msgTs){
  const ph=msgTs?new Date(new Date(msgTs).getTime()+8*3600e3).toISOString().slice(0,10):null;
  if(!stated)return ph;                  // report states no readable date — file it under the PH day it arrived
  return ph&&stated>ph?ph:stated;        // never later than the PH day it was actually sent
}
export function num(s){if(!s)return null;const v=parseFloat(s.replace(/[\s,]/g,""));return isNaN(v)?null:v;}
export function parseDate(t){let m=t.match(/(\d{1,2})\s*[-\s]?\s*([A-Za-z]{3,9})\.?\s*[-\s]?\s*(\d{4})/);if(m){const mm=MONTHS[m[2].slice(0,3).toUpperCase()];if(mm)return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[1]).padStart(2,"0")}`;}m=t.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2})[, ]+(\d{4})/);if(m){const mm=MONTHS[m[1].slice(0,3).toUpperCase()];if(mm)return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[2]).padStart(2,"0")}`;}return null;}
// Anchor to the TIME field (H optional, "HH:MM" ok) so we never grab a stray NNNNH from the ROB line;
// fall back to any HHMM+H token for reports that phrase the time differently.
export function parseTime(t){const field=t.match(/\bTIME\b\s*[:=]\s*(\d{1,2}[:.]?\d{2})\s*(?:H|HRS?)?/i);const raw=field?field[1]:(t.match(/\b(\d{3,4})\s*H\b/i)||[])[1];if(!raw)return null;const h=raw.replace(/[:.]/g,"").padStart(4,"0");let hh=+h.slice(0,2);const mn=+h.slice(2);if(hh===24)hh=0;return hh<24&&mn<60?`${String(hh).padStart(2,"0")}:${String(mn).padStart(2,"0")}`:null;}
// "ROB BEFORE DISCHARGING: FO 24,414 L" is the CARGO in-transit figure, not the vessel's bunkers —
// but it contains "ROB" and a litre figure, so lastIndexOf("ROB") below would grab it whenever the
// discharge block sits after CURRENT ROB, and store the wrong fuel number. Same class as BURN_SKIP.
// Gindara writes "ADO = 27,075 KL" and means 27,075 LITRES — it labels litres as KL throughout
// ("Center= 259.04 cm / 26,189 KL" for one tank). Trusting the label multiplied by 1000 and put
// 16 rows of 17-34 MILLION litres into the ledger, which is 20,000 m3 of diesel on a coastal tanker.
// The fleet's real ROB is five digits: median 11,569 L, p99 45,364 L, largest genuine 200k, and the
// band 200k..1M is EMPTY — so a KL conversion landing over 1,000,000 L is a mislabel, not a
// supertanker, and the raw figure was litres all along. Genuine KL ("24 KL") still converts.
// ponytail: one fleet-wide ceiling, not per-vessel tank capacities. Add those if a vessel ever
// genuinely carries over 1,000 m3 — today none comes within 5x of it.
const KL_MAX=1_000_000;
export const DIS_ROB_LINE=/IN[\s-]?TRANSIT|BEFORE\s+DISCHARG/i;
// Cargo belongs to the client; ROB is the vessel's own bunkers. FS-2 had a cargo tank figure read as
// ROB, which puts a number in the fuel ledger that was never the vessel's fuel — and every ROB delta
// built on it is then wrong. Same class as the in-transit line above, different words.
// Kept as its OWN constant, not folded into DIS_ROB_LINE: that one doubles as the dis_rob_before
// matcher in DIS_FIELDS, so adding CARGO there would file a cargo line AS the discharge ROB
// instead of dropping it.
// ponytail: a LINE filter. It catches "CARGO TANK: FO 27,000 L" but not a bare "CARGO TANK" header
// with the figure on the NEXT line. Consuming the following line would be guessing by position,
// which the locFree() comment below rejects for good reason — a wrong ROB beats a blank one only
// for whoever wrote the rule. Extend this when a real message shows that shape, not before.
export const CARGO_LINE=/\bCARGO\b|\bC\/?TKS?\b/i;
export function findRob(t){t=t.split("\n").filter(l=>!DIS_ROB_LINE.test(l)&&!CARGO_LINE.test(l)).join("\n");const robIdx=t.toUpperCase().lastIndexOf("ROB");const block=robIdx>=0?t.slice(robIdx):t;const NUM="(\\d[\\d,\\.\\s]*\\d|\\d)",UNIT="(KL|KLTRS?|L|LTRS?|LITERS?)";for(const[lab,ft]of[["F\\.?\\s*O\\.?","FO"],["FUEL\\s*OIL","FO"],["D\\.?\\s*O\\.?","DO"],["DIESEL\\s*OIL","DO"]]){const re=new RegExp(lab+"\\s*\\)?\\s*[:=\\s]*?"+NUM+"\\s*"+UNIT,"i");const m=block.match(re)||t.match(re);if(m){const v=num(m[1]);const unit=m[2].toUpperCase();if(v===null)continue;if(unit.startsWith("KL"))return v*1000>KL_MAX?{rob:v,ft,flag:"kl_mislabel"}:{rob:v*1000,ft,flag:"kl_conv"};return{rob:v,ft,flag:null};}}return{rob:null,ft:null,flag:"no_rob"};}
export function legStatus(t){const u=t.toUpperCase();if(/\bSAILING\b|AT\s+SEA|STEAMING|\bUNDERWAY\b|EN ?ROUTE|BOUND FOR|PROCEED/.test(u))return "sea";if(/SHIP\s?YARD|DRY\s?DOCK|DRYDOCK/.test(u))return "standby";if(/DISCHARG/.test(u))return "discharging";if(/\bLOADING\b|\bLOAD\b/.test(u))return "loading";if(/ANCHOR/.test(u))return "anchor";if(/DECK.*ENGINE.*WATCH|ENGINE.*WATCH|WATCH ?KEEPING|STAND ?BY/.test(u))return "standby";if(/BERTH|\bPORT\b|JETTY|TERMINAL|PIER|WHARF/.test(u))return "port";return null;}
// Balyena's client injects LTR/RTL marks; they are not whitespace, so trim() leaves them in place.
// \u-escaped ON PURPOSE — the literal characters are invisible in every editor, and a paste that
// mangles one produces a regex that silently stops matching. Never write them literally here.
export const dezw=(s)=>(s||"").replace(/[\u200E\u200F\u202A-\u202E]/g,"");
// ponytail: Balyena writes no "LOCATION:" label, and has no stable layout either — 4+ shapes across 25
// messages (place above the date, below it, or after LAT). So do NOT guess by position: a positional
// rule picks "MANEUVERING FOR DEPARTURE" as a place, and a wrong location beats a blank one only for
// the person who wrote the rule. Whitelist instead — a line is a place only if it names one.
// Only reached when the labeled form is absent, so the other 9 vessels (loc ~100%) never touch this.
// Ceiling: a berth with none of these words stays unparsed — that is the template's job to fix, not
// another heuristic's.
const PLACEWORD=/\b(ANCHORAGE|SHIPYARD|DOCKYARD|DRY ?DOCK|BERTH|TERMINAL|JETTY|WHARF|PIER|PORT|HARBOU?R|BAY|ISLAND)\b/i;
// A place line often carries the position right after it: "NAVOTAS ANCHORAGE, LAT. 14°38.505N LONG.
// 120°56.424E". loc() trimmed that tail but locFree() did not, so Balyena's one-line form stored the
// whole string and the Report log row grew three lines tall. The asymmetry WAS the bug — one
// definition, used by both paths.
export const LOC_TAIL=/\b(DETAILED|STATUS|ACTIVITY|LAT(?:ITUDE)?|LONG(?:ITUDE)?|POSITION|DEP\.|ROB)\b/i;
const locTail=(s)=>s.split(LOC_TAIL)[0].replace(/\s+/g," ").trim().replace(/^[.,:\-]+|[.,:\-]+$/g,"");
export function locFree(t){const L=dezw(t).split("\n").map(x=>x.trim()).filter(Boolean);
  for(let i=0;i<Math.min(L.length,8);i++){let s=L[i];
    if(!PLACEWORD.test(s))continue;
    if(parseDate(s))continue;                       // "JULY 16, 2026 / 0600H" is not a place
    if(/^(DEP|ARR)\.?\s*ROB|ROB\b/i.test(s))continue;
    s=s.replace(/^[^:]*\b(PORT OF ORIGIN|DESTINATION|LOCATION)\b\s*[:=]\s*/i,""); // keep the place, drop the label
    s=locTail(s);                                   // drop any LAT/LONG/position tail on the same line
    if(s&&!PLACEWORD.test(s))continue;              // label stripped to nothing meaningful
    if(s)return s.slice(0,50);}
  return null;}
export function loc(t){const m=t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i)||t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);if(!m)return locFree(t);const s=locTail(m[1]);return s.slice(0,50)||null;}
export function voy(t){const m=t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i);return m?m[1]:null;}
// ---- the discharging form, and the bot answering back -------------------------------------------
// ONE table drives four things that must never disagree: the blank form /discharge hands out, the
// worked example under it, the "what's missing" list in the acknowledgement, and (via DIS_FIELDS
// below) what the parser recognises when the crew sends it back. The selftest re-parses this table
// through discharge(), so a label the parser can no longer read fails the build, not the vessel.
export const DIS_FORM=[
  ["CARGO PUMP & ENGINE USED","dis_pump_used","CP#1 / A/E#2"],
  ["CARGO PUMP FUEL USED","dis_pump_fuel","CPE1 FC = 599 L"],
  ["SPARE PUMP & ENGINE LAST USED","dis_spare_last","CP#2 / A/E#1 - 05 AUG 2026"],
  ["ROB BEFORE DISCHARGING","dis_rob_before","FO 24,414 L"],
  ["MANIFOLD PRESSURE","dis_manifold","4.5 BAR"],
  ["DISCHARGE RATE","dis_rate","350 M3/HR"],
];
export const disForm=(filled)=>"DISCHARGING REPORT\n"+DIS_FORM.map(([lab,,eg])=>lab+": "+(filled?eg:"")).join("\n");
// resolveVessel() falls back to the sender's Telegram display name, so gating on that would make the
// bot reply to every chat message from anyone whose name contains a vessel name. Gate on the text.
export const looksLikeReport=(t)=>/\bROB\b/i.test(t)||/(?:VESSEL|VSL)\s*NAME\s*[:=]/i.test(t);
// What to say back, or null to stay quiet. Pure — no I/O — so the selftest can pin every branch.
// A rejected report is named as rejected: "we could not read X" beats silence, which reads to the
// crew as success. Silence is what made ~20 reports vanish unnoticed.
export function ackText(t,vessel,rob,dis,leg){
  if(!looksLikeReport(t))return null;                       // ordinary group chatter — say nothing
  if(!vessel)return "⚠ Not recorded — could not tell which vessel this is. Add a line: VESSEL NAME: <name>";
  if(rob===null)return "⚠ Not recorded — could not read the fuel figure. Use: CURRENT ROB then FO: 24,414 L on the next line";
  const done="✅ Recorded"+(rob!=null?" — ROB "+rob.toLocaleString("en-US")+" L":"");
  if(leg!=="discharging")return done;
  const missing=DIS_FORM.filter(([,key])=>!dis[key]).map(([lab])=>lab);
  if(!missing.length)return done+". Discharging report complete — all "+DIS_FORM.length+" points received.";
  return done+".\n⚠ Discharging report missing "+missing.length+" of "+DIS_FORM.length+":\n"+
    missing.map((l)=>"  "+l+":").join("\n")+"\nReply with those lines to complete it.";
}
// ---- reported burn (total_cons) ---------------------------------------------------------------
// Feeds "Unexplained loss" (ROB drop - reported burn > 200 L = fuel gone beyond what was burned).
// The 200 lives in js/app.js (the anomaly scan); this line said 80 and never matched it.
// That check was dead on every live row: the parser read ROB and nothing else, so total_cons was
// null on 100% of bot rows and the `total_cons!=null` guard never passed. The crews type it in
// every report, in three notations (all real, all in the selftest):
//   "AE2 FC = 138L"           FUEL CONSUMPTION section  Phil Mindanao, Espada, Bariles, FS-2, Phil Cebu
//   "AE2 RH: 6H=108L"         litres on the hours line   Modesto, FS-2
//   "A/E#1: 4x30 = 120 ltrs"  hours x rate = litres      Viana, Balyena, Gindara
// FS-2 states the SAME litres in both sections, so FC wins and RH litres are only a fallback —
// summing both doubled its burn (validated against actual ROB drop: median ratio 2.00 -> 1.00).
// ponytail: engine HOURS are deliberately not extracted — me_hours/aux_hours/pump_hours exist as
// columns but nothing reads them, and the hour notations are the unreliable part (Viana's
// "4x8 = 48" does not multiply out). Add when something actually reads them.
// The trap is tanks: "ME SVC TANK (L) = 770" is an engine-shaped line, so tank/ROB lines go first.
// CARGO PUMP FUEL USED is the crew restating, inside the discharge form, litres they also write in
// the FUEL CONSUMPTION section. Summing both is exactly the FS-2 doubling this file already fights
// (median ratio 2.00 -> 1.00, above). Under-counting burn raises a false "unexplained loss" that a
// human reviews; over-counting burn HIDES a real one. In a theft-detection ledger the false alarm is
// the safe failure, so this field is read for the dashboard and never summed into burn.
const BURN_SKIP=/CARGO\s*PUMP\s*FUEL|TANK|SVC|SOT|FOT|\bROB\b|GREASE|\bFW\b|\bL\.?O\.?\b|\bH\.?O\.?\b|\bG\.?O\.?\b|DRAFT|SOUNDING/i;
const isEngine=(s)=>/\bCPE|CPE#|A\.?\s?\/\s?E|\bAE\s?\d|M\s?\/\s?E|\bPME\b|\bSME\b|\bSMR\b/i.test(s);
export function findBurn(t){
  let fc=0,sawFC=false,rh=0,sawRH=false;
  for(const line of dezw(t).split("\n")){
    const s=line.trim();
    if(!s||BURN_SKIP.test(s)||!isEngine(s))continue;
    if(/L\s*\/\s*HR/i.test(s))continue;                                   // "AE2 FC: 6L/HR" is a rate, not a total
    let m;
    if((m=s.match(/\d+(?:\.\d+)?\s*[xX]\s*\d+(?:\.\d+)?\s*=\s*([\d,]+(?:\.\d+)?)/))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}continue;}
    if((m=s.match(/\d+(?:\.\d+)?\s*(?:RH|H|HRS?)\s*[-=]\s*([\d,]+(?:\.\d+)?)\s*L/i))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}continue;}
    if(/\bFC\b|FUEL\s*CONSUM/i.test(s)){if((m=s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L\b/i))){const l=num(m[1]);if(l!=null){fc+=l;sawFC=true;}}continue;}
    if(/RH\b|RUNNING\s*HOUR/i.test(s))continue;                           // hours only — no litres to take
    if((m=s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L(?:TRS?)?\b/i))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}}
  }
  const v=sawFC?fc:(sawRH?rh:null);
  return v==null?null:+v.toFixed(1);}
// ponytail: Balyena signs off "-Capt. Marcelino E. Jaluag" instead of a "Reported by:" field.
// Gindara and FS-2 carry no name anywhere — no parser can invent one, that needs a template change.
export function repByFree(t){const L=dezw(t).split("\n").map(x=>x.trim()).filter(Boolean);
  const m=(L[L.length-1]||"").match(/^[-–—]\s*([A-Za-z][A-Za-z.,'’\s]{2,39})$/);return m?m[1].trim():null;}
export function repBy(t){const m=t.match(/REPORTED\s*BY\s*[:=]\s*([^\n|]+)/i);if(!m)return repByFree(t);let s=m[1].replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");s=s.split(/\b(VESSEL|DATE|TIME|NOTED|CURRENT|ROB|VOY)\b/i)[0].trim().replace(/[.:\-]+$/,"").trim();return s.slice(0,40)||null;}
// ---- discharging report: the five points ops asked for ------------------------------------------
// No vessel sends these today, so these labels ARE the template the crew gets — parser and form are
// one spec. Kept as TEXT exactly as written: "4.5 BAR" and "350 M3/HR" carry units the crews are not
// consistent about, and a wrong unit guess silently corrupts a contract figure.
// ORDER MATTERS: SPARE is tested before PUMP…USED, or "SPARE PUMP & ENGINE LAST USED" — which
// contains both PUMP and USED — lands in dis_pump_used and the two fields swap.
export const DIS_FIELDS=[
  ["dis_spare_last",/\bSPARE\b/i],
  // BEFORE dis_pump_used, for the same reason SPARE is: "CARGO PUMP FUEL USED" contains both PUMP
  // and USED, so the looser rule would swallow it and the two fields would swap.
  ["dis_pump_fuel",/\bPUMP\b[^\n]*\bFUEL\b/i],
  ["dis_pump_used",/\bPUMP\b[^\n]*\bUSED\b/i],
  ["dis_rob_before",DIS_ROB_LINE], // same regex findRob uses to EXCLUDE the line — one definition, no drift
  ["dis_manifold",/\bMANIFOLD\b/i],
  ["dis_rate",/DISCHARG\w*\s*RATE/i],
];
export function discharge(t){
  const out={};
  for(const line of dezw(t).split("\n")){
    // Label must be the whole left side of one line: "[^\n]*" not "[\s\S]*" so an empty label can
    // never swallow the next line's answer into the wrong field.
    const m=line.match(/^\s*([^:=\n]{3,48}?)\s*[:=]\s*([^\n]*)$/);
    if(!m)continue;
    const lab=m[1],val=m[2].replace(/\s+/g," ").trim();
    if(!val)continue;                       // "MANIFOLD PRESSURE:" with nothing after it = not stated, stays NULL
    for(const [k,re] of DIS_FIELDS){
      if(out[k])continue;                   // first occurrence wins — a later restatement never overwrites
      if(re.test(lab)){out[k]=val.slice(0,120);break;}
    }
  }
  return out;
}
