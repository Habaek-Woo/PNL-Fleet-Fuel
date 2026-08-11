// Parse fuel_msg_raw -> fuel_daily_log on NEW. Ports telegram-webhook/index.ts parser 1:1.
// Recovers the gap where raw messages arrived but never became report rows.
// Idempotent: skips a raw row that already has a daily_log (by raw_id), and skips
// (vessel_id, report_ts) duplicates so re-runs and the 6/24 backfill don't double up.
// DRY RUN by default. Pass --commit to actually insert. Supplies its own uuid so it
// works even before NEW's fuel_daily_log.id default is restored.
import { readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';

const envPath = new URL('../.env', import.meta.url);
// .env is gitignored, so it is absent in CI and on a fresh clone. --selftest needs no credentials and
// exits before any network call, so a missing file must not crash at import — the live run below
// checks U/K itself and says what is missing. Read at module scope, so this ran before every branch.
let env = {};
try { env = Object.fromEntries(readFileSync(envPath,'utf8').split('\n').filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(), l.slice(i+1).trim()];})); }
catch { /* no .env — fine for --selftest, fatal for the live run (guarded below) */ }
const U=env.SUPABASE_URL, K=env.SUPABASE_SECRET_KEY;
const H={apikey:K,Authorization:`Bearer ${K}`,'Content-Type':'application/json'};
const COMMIT = process.argv.includes('--commit');
const SINCE = '2026-06-24'; // only the gap; NEW already has <=6/24 from the one-time backfill

// ---- parser ported verbatim from telegram-webhook/index.ts ----
const VESSELS = [["Amelia","12ec4a84-8621-43e7-9b40-24f0a9c4e47f"],["Balyena","2d1b080d-ef33-4140-8b06-28c3d18dca2d"],["Bariles","fad04c83-2b64-45bf-85f3-c4fc72149bba"],["Buaya","0dba5ff2-5f92-41ea-93eb-ec16ce069fca"],["Dangit","49cfa78b-c2cc-45bf-a954-f290f3daf506"],["Espada","879eb14b-5885-4b96-b924-edd35699dc63"],["FS-2","b355675d-2fbd-439c-b905-d8ef1bc2d34f"],["Gindara","928cbab1-bb54-4d23-a34c-acc10bf5dfc8"],["IloIlo","0df05c15-8050-4ca7-87ce-5f6d2c791eb7"],["Kanduli","557327de-4ec2-42b9-ae65-eb9196bcab1d"],["Modesto","dcec3b53-e087-4f16-a5b4-8a5eca31c436"],["Phil Bataan","9b0cc9f4-447d-4922-b377-12c59a375f39"],["Phil Bicol","2053770b-e68d-4c6d-bd7d-bd125a4b9297"],["Phil Bohol","1ff88791-6e68-4858-a2d0-fd68badf2d8b"],["Phil Cebu","a460033e-8dbd-4beb-a626-faa5ebf4c5af"],["Phil Laguna","5f0905e5-8b16-4f49-9dff-841f439c905f"],["Phil Laoag","277022c3-9916-41a1-b9b7-c11feab5a9c2"],["Phil Leyte","98662498-6f0b-4c53-9034-9882777b8d9f"],["Phil Mindanao","b7d36042-d9b5-4d86-8b89-0f0ffe7afb4b"],["Phil Samar","f8181c0e-584d-4ece-abff-0fcf5a5a7435"],["Phil Tarlac","f92a3817-032f-4862-a6a8-4f3e45a47d7f"],["Ramona","86fb745f-9a15-40f0-8a96-4efbc2ae3116"],["Rosalinda","054bd8a7-c975-4e94-9854-3e4fefab7677"],["Tamban","49bf9183-b544-4553-8317-6f5108f14903"],["Viana","1b45e305-b706-4330-8762-df5223cc39c5"]];
const MONTHS={JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12};
const Kn=s=>s.toUpperCase().replace(/[^A-Z0-9]/g,"");
const VKEYS=VESSELS.map(([n,id])=>[Kn(n),id]).sort((a,b)=>b[0].length-a[0].length);
function tryK(s){const u=Kn(s||"");for(const[k,id]of VKEYS)if(u.includes(k))return id;return null;}
function resolveVessel(t,sender){const m=t.match(/(?:VESSEL|VSL)\s*NAME\s*[:=]\s*([^\n]+)/i);let id=m?tryK(m[1]):null;if(!id&&sender)id=tryK(sender);if(!id){const lines=t.split("\n").map(x=>x.trim()).filter(Boolean);id=tryK((lines[0]||"")+" "+(lines[1]||""));}if(!id)id=tryK(t);return id;}
function num(s){if(!s)return null;const v=parseFloat(s.replace(/[ ,]/g,""));return isNaN(v)?null:v;}
function parseDate(t){let m=t.match(/(\d{1,2})\s*[-\s]?\s*([A-Za-z]{3,9})\s*[-\s]?\s*(\d{4})/);if(m){const mm=MONTHS[m[2].slice(0,3).toUpperCase()];if(mm)return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[1]).padStart(2,"0")}`;}m=t.match(/([A-Za-z]{3,9})\s+(\d{1,2})[, ]+(\d{4})/);if(m){const mm=MONTHS[m[1].slice(0,3).toUpperCase()];if(mm)return `${m[3]}-${String(mm).padStart(2,"0")}-${String(+m[2]).padStart(2,"0")}`;}return null;}
function parseTime(t){const field=t.match(/\bTIME\b\s*[:=]\s*(\d{1,2}[:.]?\d{2})\s*(?:H|HRS?)?/i);const raw=field?field[1]:(t.match(/\b(\d{3,4})\s*H\b/i)||[])[1];if(!raw)return null;const h=raw.replace(/[:.]/g,"").padStart(4,"0");let hh=+h.slice(0,2);const mn=+h.slice(2);if(hh===24)hh=0;return hh<24&&mn<60?`${String(hh).padStart(2,"0")}:${String(mn).padStart(2,"0")}`:null;}
// "ROB BEFORE DISCHARGING: FO 24,414 L" is the CARGO in-transit figure, not the vessel's bunkers —
// but it contains "ROB" and a litre figure, so lastIndexOf("ROB") below would grab it whenever the
// discharge block sits after CURRENT ROB, and store the wrong fuel number. Same class as BURN_SKIP.
// KEEP IN SYNC with supabase/functions/telegram-webhook/index.ts.
const DIS_ROB_LINE=/IN[\s-]?TRANSIT|BEFORE\s+DISCHARG/i;
function findRob(t){t=t.split("\n").filter(l=>!DIS_ROB_LINE.test(l)).join("\n");const robIdx=t.toUpperCase().lastIndexOf("ROB");const block=robIdx>=0?t.slice(robIdx):t;const NUM="(\\d[\\d,\\.\\s]*\\d|\\d)",UNIT="(KL|KLTRS?|L|LTRS?|LITERS?)";for(const[lab,ft]of[["F\\.?\\s*O\\.?","FO"],["FUEL\\s*OIL","FO"],["D\\.?\\s*O\\.?","DO"],["DIESEL\\s*OIL","DO"]]){const re=new RegExp(lab+"\\s*\\)?\\s*[:=\\s]*?"+NUM+"\\s*"+UNIT,"i");const m=block.match(re)||t.match(re);if(m){const v=num(m[1]);const unit=m[2].toUpperCase();if(v===null)continue;if(unit.startsWith("KL"))return{rob:v*1000,ft,flag:"kl_conv"};return{rob:v,ft,flag:null};}}return{rob:null,ft:null,flag:"no_rob"};}
function legStatus(t){const u=t.toUpperCase();if(/\bSAILING\b|AT\s+SEA|STEAMING|\bUNDERWAY\b|EN ?ROUTE|BOUND FOR|PROCEED/.test(u))return "sea";if(/SHIP\s?YARD|DRY\s?DOCK|DRYDOCK/.test(u))return "standby";if(/DISCHARG/.test(u))return "discharging";if(/\bLOADING\b|\bLOAD\b/.test(u))return "loading";if(/ANCHOR/.test(u))return "anchor";if(/DECK.*ENGINE.*WATCH|ENGINE.*WATCH|WATCH ?KEEPING|STAND ?BY/.test(u))return "standby";if(/BERTH|\bPORT\b|JETTY|TERMINAL|PIER|WHARF/.test(u))return "port";return null;}
const dezw=(s)=>(s||"").replace(/[\u200E\u200F\u202A-\u202E]/g,""); // Balyena's client injects LTR marks; they are not whitespace so trim() leaves them
// ponytail: Balyena writes no "LOCATION:" label, and has no stable layout either — 4+ shapes across 25
// messages (place above the date, below it, or after LAT). So do NOT guess by position: a positional
// rule picks "MANEUVERING FOR DEPARTURE" as a place, and a wrong location beats a blank one only for
// the person who wrote the rule. Whitelist instead — a line is a place only if it names one.
// Only reached when the labeled form is absent, so the other 9 vessels (loc ~100%) never touch this.
// Ceiling: a berth with none of these words stays unparsed — that is the template's job to fix, not
// another heuristic's. KEEP IN SYNC with telegram-webhook/index.ts.
const PLACEWORD=/\b(ANCHORAGE|SHIPYARD|DOCKYARD|DRY ?DOCK|BERTH|TERMINAL|JETTY|WHARF|PIER|PORT|HARBOU?R|BAY|ISLAND)\b/i;
// A place line often carries the position right after it: "NAVOTAS ANCHORAGE, LAT. 14°38.505N LONG.
// 120°56.424E". loc() trimmed that tail but locFree() did not, so Balyena's one-line form stored the
// whole string and the Report log row grew three lines tall. The asymmetry WAS the bug — one
// definition now, used by both paths. KEEP IN SYNC with telegram-webhook/index.ts.
const LOC_TAIL=/\b(DETAILED|STATUS|ACTIVITY|LAT(?:ITUDE)?|LONG(?:ITUDE)?|POSITION|DEP\.|ROB)\b/i;
const locTail=(s)=>s.split(LOC_TAIL)[0].replace(/\s+/g," ").trim().replace(/^[.,:\-]+|[.,:\-]+$/g,"");
function locFree(t){const L=dezw(t).split("\n").map(x=>x.trim()).filter(Boolean);
  for(let i=0;i<Math.min(L.length,8);i++){let s=L[i];
    if(!PLACEWORD.test(s))continue;
    if(parseDate(s))continue;                       // "JULY 16, 2026 / 0600H" is not a place
    if(/^(DEP|ARR)\.?\s*ROB|ROB\b/i.test(s))continue;
    s=s.replace(/^[^:]*\b(PORT OF ORIGIN|DESTINATION|LOCATION)\b\s*[:=]\s*/i,""); // keep the place, drop the label
    s=locTail(s);                                   // drop any LAT/LONG/position tail on the same line
    if(s&&!PLACEWORD.test(s))continue;              // label stripped to nothing meaningful
    if(s)return s.slice(0,50);}
  return null;}
function loc(t){const m=t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i)||t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);if(!m)return locFree(t);const s=locTail(m[1]);return s.slice(0,50)||null;}
function voy(t){const m=t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i);return m?m[1]:null;}
// ---- Phase 4: the form, and the bot answering back ----------------------------------------------
// ONE table drives three things that must never disagree: the blank form /discharge hands out, the
// worked example under it, and the "what's missing" list in the acknowledgement. The selftest
// re-parses this table through discharge(), so a label the parser can no longer read fails the
// build instead of the vessel. KEEP IN SYNC with telegram-webhook/index.ts.
const DIS_FORM=[
  ["CARGO PUMP & ENGINE USED","dis_pump_used","CP#1 / A/E#2"],
  ["SPARE PUMP & ENGINE LAST USED","dis_spare_last","CP#2 / A/E#1 - 05 AUG 2026"],
  ["ROB BEFORE DISCHARGING","dis_rob_before","FO 24,414 L"],
  ["MANIFOLD PRESSURE","dis_manifold","4.5 BAR"],
  ["DISCHARGE RATE","dis_rate","350 M3/HR"],
];
const disForm=(filled)=>"DISCHARGING REPORT\n"+DIS_FORM.map(([lab,,eg])=>lab+": "+(filled?eg:"")).join("\n");
// resolveVessel() falls back to the sender's Telegram display name, so gating on that would make the
// bot reply to every chat message from anyone whose name contains a vessel name. Gate on the text.
const looksLikeReport=(t)=>/\bROB\b/i.test(t)||/(?:VESSEL|VSL)\s*NAME\s*[:=]/i.test(t);
// What to say back, or null to stay quiet. Pure — no I/O — so the selftest can pin every branch.
function ackText(t,vessel,rob,dis,leg){
  if(!looksLikeReport(t))return null;                       // ordinary group chatter — say nothing
  if(!vessel)return "⚠ Not recorded — could not tell which vessel this is. Add a line: VESSEL NAME: <name>";
  if(rob===null)return "⚠ Not recorded — could not read the fuel figure. Use: CURRENT ROB then FO: 24,414 L on the next line";
  const done="✅ Recorded"+(rob!=null?" — ROB "+rob.toLocaleString("en-US")+" L":"");
  if(leg!=="discharging")return done;
  const missing=DIS_FORM.filter(([,key])=>!dis[key]).map(([lab])=>lab);
  if(!missing.length)return done+". Discharging report complete — all 5 points received.";
  return done+".\n⚠ Discharging report missing "+missing.length+" of 5:\n"+
    missing.map((l)=>"  "+l+":").join("\n")+"\nReply with those lines to complete it.";
}
// ---- reported burn (total_cons) ---------------------------------------------------------------
// Feeds "Unexplained loss" (ROB drop - reported burn > 80 L = fuel gone beyond what was burned).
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
const BURN_SKIP=/TANK|SVC|SOT|FOT|\bROB\b|GREASE|\bFW\b|\bL\.?O\.?\b|\bH\.?O\.?\b|\bG\.?O\.?\b|DRAFT|SOUNDING/i;
const isEngine=(s)=>/\bCPE|CPE#|A\.?\s?\/\s?E|\bAE\s?\d|M\s?\/\s?E|\bPME\b|\bSME\b|\bSMR\b/i.test(s);
function findBurn(t){
  let fc=0,sawFC=false,rh=0,sawRH=false;
  for(const line of dezw(t).split("\n")){
    const s=line.trim();
    if(!s||BURN_SKIP.test(s)||!isEngine(s))continue;
    if(/L\s*\/\s*HR/i.test(s))continue;                                   // "AE2 FC: 6L/HR" is a rate, not a total
    let m;
    if((m=s.match(/\d+(?:\.\d+)?\s*[xX]\s*\d+(?:\.\d+)?\s*=\s*([\d,]+(?:\.\d+)?)/))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}continue;}
    if((m=s.match(/\d+(?:\.\d+)?\s*(?:H|HRS?)\s*[-=]\s*([\d,]+(?:\.\d+)?)\s*L/i))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}continue;}
    if(/\bFC\b|FUEL\s*CONSUM/i.test(s)){if((m=s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L\b/i))){const l=num(m[1]);if(l!=null){fc+=l;sawFC=true;}}continue;}
    if(/RH\b|RUNNING\s*HOUR/i.test(s))continue;                           // hours only — no litres to take
    if((m=s.match(/[:=]\s*([\d,]+(?:\.\d+)?)\s*L(?:TRS?)?\b/i))){const l=num(m[1]);if(l!=null){rh+=l;sawRH=true;}}
  }
  const v=sawFC?fc:(sawRH?rh:null);
  return v==null?null:+v.toFixed(1);}
// ponytail: Balyena signs off "-Capt. Marcelino E. Jaluag" instead of a "Reported by:" field.
// Gindara and FS-2 carry no name anywhere — no parser can invent one, that needs a template change.
function repByFree(t){const L=dezw(t).split("\n").map(x=>x.trim()).filter(Boolean);
  const m=(L[L.length-1]||"").match(/^[-–—]\s*([A-Za-z][A-Za-z.,'’\s]{2,39})$/);return m?m[1].trim():null;}
function repBy(t){const m=t.match(/REPORTED\s*BY\s*[:=]\s*([^\n|]+)/i);if(!m)return repByFree(t);let s=m[1].replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");s=s.split(/\b(VESSEL|DATE|TIME|NOTED|CURRENT|ROB|VOY)\b/i)[0].trim().replace(/[.:\-]+$/,"").trim();return s.slice(0,40)||null;}
// ---- discharging report: the five points ops asked for ------------------------------------------
// No vessel sends these today, so these labels ARE the template the crew gets — parser and form are
// one spec. Kept as TEXT exactly as written: "4.5 BAR" and "350 M3/HR" carry units the crews are not
// consistent about, and a wrong unit guess silently corrupts a contract figure.
// ORDER MATTERS: SPARE is tested before PUMP…USED, or "SPARE PUMP & ENGINE LAST USED" — which
// contains both PUMP and USED — lands in dis_pump_used and the two fields swap.
// KEEP IN SYNC with supabase/functions/telegram-webhook/index.ts. This copy holds the selftest.
const DIS_FIELDS=[
  ["dis_spare_last",/\bSPARE\b/i],
  ["dis_pump_used",/\bPUMP\b[^\n]*\bUSED\b/i],
  ["dis_rob_before",DIS_ROB_LINE], // same regex findRob uses to EXCLUDE the line — one definition, no drift
  ["dis_manifold",/\bMANIFOLD\b/i],
  ["dis_rate",/DISCHARG\w*\s*RATE/i],
];
function discharge(t){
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

async function getAll(q){ // page through PostgREST 1000 cap
  let out=[],from=0;for(;;){const r=await fetch(`${U}/rest/v1/${q}`,{headers:{...H,Range:`${from}-${from+999}`}});const j=await r.json();if(!Array.isArray(j)||!j.length)break;out=out.concat(j);if(j.length<1000)break;from+=1000;}return out;}

if(process.argv.includes('--selftest')){ // date parsing is the fragile bit — glued "13JULY" vs stray body dates
  const A=(g,e)=>{if(g!==e)throw new Error(`parseDate FAIL got ${g} want ${e}`);};
  A(parseDate('13JULY 2026'),'2026-07-13');            // glued day+month (the Viana bug)
  A(parseDate('06July 2026/ Monday'),'2026-07-06');
  A(parseDate('12 July 2026'),'2026-07-12');
  A(parseDate('M.V VIANA\n0600 H\n13JULY 2026\nVOYAGE 101\n12 July 2026 refilled fresh water'),'2026-07-13'); // header date wins over later body date
  A(parseDate('6X200 = 0000 ltrs'),null);              // not a date
  A(parseDate('refilled fresh water 21 tons'),null);
  // Balyena's label-less format: location is the bare line(s) under the date, name is the sign-off
  const BAL='Status Report\nMT Balyena \nJULY 17, 2026\nNavotas Anchorage\n\n\nA. DECK DEPARTMENT\n 1. finish transfer\n\n-Capt. Marcelino E. Jaluag';
  A(loc(BAL),'Navotas Anchorage');
  A(repBy(BAL),'Capt. Marcelino E. Jaluag');
  // Balyena's other real layouts — place above the date, below it, and after a LAT line
  A(loc('0600H\nM/Tkr BALYENA\nLOKANIN ANCHORAGE\nJULY 15, 2026'),'LOKANIN ANCHORAGE');
  A(loc('0600H\nM/Tkr BALYENA\nJULY 06, 2026\nSEAFRONT SHIPYARD'),'SEAFRONT SHIPYARD');
  A(loc('JULY 16, 2026 / 0600H\nM/TKR BALYENA\nNAVOTAS ANCHORAGE\nLAT: 14°28.182\'N'),'NAVOTAS ANCHORAGE');
  A(loc('JULY 15, 2026\n\nMANEUVERING FOR DEPARTURE\nPORT OF ORIGIN: LUCANIN ANCHORAGE'),'LUCANIN ANCHORAGE'); // never "MANEUVERING FOR DEPARTURE"
  // Balyena also writes the position on the SAME line as the place — locFree used to keep the whole
  // string, which is what made the Report log row three lines tall.
  A(loc('0600H\nM/TKR BALYENA\nNAVOTAS ANCHORAGE, LAT. 14°38.505N LONG. 120°56.424E\nAUGUST 08, 2026'),'NAVOTAS ANCHORAGE');
  A(loc('M/TKR BALYENA\nLUCANIN ANCHORAGE LATITUDE 14°28.1N'),'LUCANIN ANCHORAGE');
  A(loc('CURRENT LOCATION: MPI CEBU, LAT 10°18.0N'),'MPI CEBU');                     // labeled path trims the same tail
  A(loc('CURRENT LOCATION =  R@LT Shipyard \nDETAILED ACTIVITY ='),'R@LT Shipyard'); // labeled form still wins
  A(loc('Vsl name: MODESTO\nCurrent location:Recodo anch\n\nDetailed activity:'),'Recodo anch');
  A(repBy('CURRENT LOCATION = x\nReported by: Capt. V. TUGNAO'),'Capt. V. TUGNAO');
  A(loc('random chatter with no report shape'),null);
  A(repBy('end of operation 2332H.ooeration will resume tomorrow'),null); // chatter must not become a name
  A(repByFree('STBD SIDE FOT (L) = 1,067L\nAE SERVICE TANK (L) = 801'),null); // FS-2 tail is data, not a sign-off
  // findBurn — every notation is a real line lifted from that vessel's messages
  A(findBurn('FUEL CONSUMPTION\n(AE1 FC)=\n(AE2 FC)= 96 L\n(CPE1 FC) ='),96);              // Espada
  A(findBurn('AE1  FC=26L\nAE2  FC=L\nCPE1 FC=50L'),76);                                    // Phil Mindanao, sums engines
  A(findBurn('Engine running Hours\nAE2 RH: 6H=108L\nFuel consumption:\nAE2 FC: 6L/HR'),108); // Modesto: FC is a RATE -> use RH litres
  A(findBurn('AE2 RUNNING HOURS (AE2 RH) = 6HRS - 138L\nAE2 FUEL CONSUMPTION (AE2 FC)= 138L'),138); // FS-2: same litres twice -> NOT 276
  A(findBurn('M/E:1: 4X200 = 000 ltrs\nA/E#3: 4x8  =  48 ltrs'),48);                        // Viana
  A(findBurn('‎A/E#1: 4x30=120\n‎A/E#2: 2x30=60'),180);                           // Balyena (LTR marks)
  A(findBurn('M/E :  0 L\nE.A/E#4: 12 x 15= 180 L'),180);                                   // Gindara
  A(findBurn('ME SERVICE TANK (L) = 770\nAE SERVICE TANK (L) = 730'),null);                 // tanks are NOT engine burn
  A(findBurn('CURRENT ROB: 1200H\nFO: = 9,333L'),null);                                     // the ROB line is not burn
  A(findBurn('PME FC =\nSME FC =\n(AE1 RH) ='),null);                                       // all blank -> null, not 0
  // ---- findRob: the DIS_ROB_LINE filter runs on EVERY report, not just discharge ones, so the
  // ordinary shapes must come back untouched. Without these, that guard could silently change the
  // bunker figure on all 25 vessels and nothing would have caught it.
  const R=(t,e)=>{const g=findRob(t);const got={rob:g.rob,ft:g.ft,flag:g.flag};if(JSON.stringify(got)!==JSON.stringify(e))throw new Error(`findRob FAIL got ${JSON.stringify(got)} want ${JSON.stringify(e)}`);};
  R('CURRENT ROB: 1200H\nFO: = 9,333L',{rob:9333,ft:'FO',flag:null});            // ordinary report, unchanged
  R('CURRENT ROB\nFO:  24,414 L\nDO: 1,200 L',{rob:24414,ft:'FO',flag:null});    // FO wins over DO
  R('CURRENT ROB\nF.O. 774 KL',{rob:774000,ft:'FO',flag:'kl_conv'});             // Phil Cebu's KL trap still converts
  R('random chatter, no figures at all',{rob:null,ft:null,flag:'no_rob'});
  // the discharge case: the cargo in-transit line must NOT become the vessel's bunkers
  R('ROB BEFORE DISCHARGING: FO 24,414 L\nCURRENT ROB\nFO: 23900 L',{rob:23900,ft:'FO',flag:null});
  // ...and it is still excluded when it sits AFTER the real ROB (lastIndexOf would have grabbed it)
  R('CURRENT ROB\nFO: 23900 L\nROB BEFORE DISCHARGING: FO 24,414 L',{rob:23900,ft:'FO',flag:null});
  // a narrative "in transit" line carrying no figure must not eat the ROB either
  R('VESSEL IN TRANSIT TO LIMAY\nCURRENT ROB\nFO: 9,333L',{rob:9333,ft:'FO',flag:null});
  // ---- discharge(): the five points. No vessel sends these yet, so the template below IS the spec.
  const D=(t,k,e)=>{const g=discharge(t)[k];if(g!==e)throw new Error(`discharge.${k} FAIL got ${JSON.stringify(g)} want ${JSON.stringify(e)}`);};
  const DIS='M/T PHIL CEBU\nDATE: 10 AUG 2026\nTIME: 1400H\nCURRENT LOCATION: PETRON LIMAY\n'+
    'DISCHARGING REPORT\nCARGO PUMP & ENGINE USED: CP#1 / A/E#2\nSPARE PUMP & ENGINE LAST USED: CP#2 / A/E#1 - 05 AUG 2026\n'+
    'ROB BEFORE DISCHARGING: FO 24,414 L\nMANIFOLD PRESSURE: 4.5 BAR\nDISCHARGE RATE: 350 M3/HR\n'+
    'CURRENT ROB\nFO: 23,900 L\nREPORTED BY: C/O J. SANTOS';
  D(DIS,'dis_pump_used','CP#1 / A/E#2');
  D(DIS,'dis_spare_last','CP#2 / A/E#1 - 05 AUG 2026');   // must NOT land in dis_pump_used
  D(DIS,'dis_rob_before','FO 24,414 L');                  // the "FO: 23,900 L" ROB line must not win it
  D(DIS,'dis_manifold','4.5 BAR');
  D(DIS,'dis_rate','350 M3/HR');                          // must NOT land in dis_rob_before
  // an ordinary report invents nothing
  A(Object.keys(discharge('VESSEL NAME: AMELIA\nCURRENT ROB\nFO: 9,333L\nREPORTED BY: C/O SANTOS')).length,0);
  // a label with nothing after it is "not stated", and must not swallow the next line's answer
  D('MANIFOLD PRESSURE:\nDISCHARGE RATE: 350 M3/HR','dis_manifold',undefined);
  D('MANIFOLD PRESSURE:\nDISCHARGE RATE: 350 M3/HR','dis_rate','350 M3/HR');
  // "=" instead of ":", and the shorter wordings crews actually type
  D('PUMP USED = CP#2\nINTRANSIT FIGURES = 1,250 M3\nDISCHARGING RATE = 300 M3/HR','dis_pump_used','CP#2');
  D('PUMP USED = CP#2\nINTRANSIT FIGURES = 1,250 M3\nDISCHARGING RATE = 300 M3/HR','dis_rob_before','1,250 M3');
  D('PUMP USED = CP#2\nINTRANSIT FIGURES = 1,250 M3\nDISCHARGING RATE = 300 M3/HR','dis_rate','300 M3/HR');
  D('SPARE PUMP LAST USED: CP#1','dis_spare_last','CP#1');
  A(discharge('SPARE PUMP LAST USED: CP#1').dis_pump_used,undefined); // the swap this guards against
  // first statement wins — a restatement further down never overwrites
  D('MANIFOLD PRESSURE: 4.5 BAR\nMANIFOLD PRESSURE: 9.9 BAR','dis_manifold','4.5 BAR');
  // The in-transit line must never be mistaken for the vessel's bunkers, in EITHER order. Before this
  // guard, putting the discharge block after CURRENT ROB stored 24,414 as the ROB instead of 23,900.
  {
    const DIS='CARGO PUMP & ENGINE USED: CP#1 / A/E#2\nROB BEFORE DISCHARGING: FO 24,414 L\nMANIFOLD PRESSURE: 4.5 BAR';
    const CUR='CURRENT ROB\nFO: 23,900 L';
    A(findRob(DIS+'\n'+CUR).rob,23900);   // block first  — the template's own order
    A(findRob(CUR+'\n'+DIS).rob,23900);   // block second — the order that used to corrupt the figure
    A(findRob('CURRENT ROB\nFO: 9,333L').rob,9333);            // ordinary report untouched
    A(discharge(DIS).dis_rob_before,'FO 24,414 L');            // still captured as its own field
  }
  // ---- Phase 4: the form the crew is handed must parse with the parser that reads it back.
  // This is the whole point of one table: if a label here drifts from what discharge() recognises,
  // crews fill the form correctly and the fields still land empty. That fails here instead.
  for(const [lab,key,eg] of DIS_FORM){
    const got=discharge(lab+": "+eg)[key];
    if(got!==eg)throw new Error(`DIS_FORM label "${lab}" does not parse into ${key}: got ${JSON.stringify(got)}`);
  }
  { const all=discharge(disForm(true));                       // the whole worked example in one go
    for(const [lab,key,eg] of DIS_FORM) if(all[key]!==eg) throw new Error(`worked example failed for ${key} (${lab})`);
    A(Object.keys(discharge(disForm(false))).length,0);       // the BLANK form must capture nothing
  }
  // ---- ackText: every branch. Silence on chatter is as important as the warnings.
  const AK=(lab,got,want)=>{if(got!==want)throw new Error(`ack ${lab} FAIL\n got: ${JSON.stringify(got)}\nwant: ${JSON.stringify(want)}`);};
  const FULL=Object.fromEntries(DIS_FORM.map(([,k,eg])=>[k,eg]));
  AK('chatter stays silent',ackText('ok noted thanks boss, will do later',null,null,{},null),null);
  AK('chatter naming a vessel stays silent',ackText('BALYENA crew going ashore now',
      '2d1b080d-ef33-4140-8b06-28c3d18dca2d',null,{},null),null);   // vessel resolves, but no ROB/label -> not a report
  AK('unknown vessel is told so',ackText('CURRENT ROB\nFO: 900 L',null,900,{},null),
     '⚠ Not recorded — could not tell which vessel this is. Add a line: VESSEL NAME: <name>');
  AK('unreadable ROB is told so',ackText('VESSEL NAME: AMELIA\nno figures here',
      '12ec4a84-8621-43e7-9b40-24f0a9c4e47f',null,{},null),
     '⚠ Not recorded — could not read the fuel figure. Use: CURRENT ROB then FO: 24,414 L on the next line');
  AK('plain report acknowledged',ackText('VESSEL NAME: AMELIA\nCURRENT ROB\nFO: 9,333 L','v',9333,{},'anchor'),
     '✅ Recorded — ROB 9,333 L');
  AK('complete discharge report',ackText('VESSEL NAME: PHIL CEBU\nCURRENT ROB\nFO: 23900 L','v',23900,FULL,'discharging'),
     '✅ Recorded — ROB 23,900 L. Discharging report complete — all 5 points received.');
  { const partial={dis_pump_used:'CP#1 / A/E#2',dis_rob_before:'FO 24,414 L'};
    const got=ackText('VESSEL NAME: PHIL CEBU\nCURRENT ROB\nFO: 23900 L','v',23900,partial,'discharging');
    if(!/missing 3 of 5/.test(got))throw new Error('ack must count the missing points: '+got);
    for(const l of ['SPARE PUMP & ENGINE LAST USED','MANIFOLD PRESSURE','DISCHARGE RATE'])
      if(!got.includes(l))throw new Error(`ack must name the missing point "${l}": `+got);
    if(got.includes('CARGO PUMP & ENGINE USED'))throw new Error('ack must not list a point that WAS sent: '+got);
  }
  // The webhook carries its own copy of DIS_FIELDS (edge functions can't import from ops/). "KEEP IN
  // SYNC" in a comment is a wish; this makes it fail loudly. Drift here means live reports and
  // re-parsed reports disagree about which field is which — silent, and only visible months later.
  {
    const { readFileSync } = await import('node:fs');
    const wh = readFileSync(new URL('../supabase/functions/telegram-webhook/index.ts', import.meta.url), 'utf8');
    const me = readFileSync(new URL(import.meta.url), 'utf8');
    const body = (s) => { const m = s.match(/DIS_FIELDS[^=]*=\s*\[([\s\S]*?)\];/); if (!m) throw new Error('DIS_FIELDS not found — renamed?'); return m[1].replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ''); };
    if (body(wh) !== body(me)) throw new Error('DIS_FIELDS drifted between telegram-webhook and parse-raw-to-daily:\n  webhook: ' + body(wh) + '\n  parser:  ' + body(me));
    // DIS_ROB_LINE guards the ROB figure itself — drift here silently stores a cargo number as bunkers.
    const robLine = (s) => { const m = s.match(/DIS_ROB_LINE\s*=\s*(\/[^\n]*?\/i)/); if (!m) throw new Error('DIS_ROB_LINE not found — renamed?'); return m[1]; };
    if (robLine(wh) !== robLine(me)) throw new Error('DIS_ROB_LINE drifted:\n  webhook: ' + robLine(wh) + '\n  parser:  ' + robLine(me));
    // LOC_TAIL decides where a location string stops — drift stores a lat/long tail as the place.
    const locT = (s) => { const m = s.match(/LOC_TAIL\s*=\s*(\/[^\n]*?\/i)/); if (!m) throw new Error('LOC_TAIL not found — renamed?'); return m[1]; };
    if (locT(wh) !== locT(me)) throw new Error('LOC_TAIL drifted:\n  webhook: ' + locT(wh) + '\n  parser:  ' + locT(me));
    // DIS_FORM is the form the CREW is handed. If the deployed webhook hands out different labels
    // from the ones tested above, crews fill it in correctly and the columns still land empty.
    const form = (s) => { const m = s.match(/DIS_FORM[^=]*=\s*\[([\s\S]*?)\];/); if (!m) throw new Error('DIS_FORM not found — renamed?'); return m[1].replace(/\s+/g, ''); };
    if (form(wh) !== form(me)) throw new Error('DIS_FORM drifted:\n  webhook: ' + form(wh) + '\n  parser:  ' + form(me));
    // ackText is what the vessel actually reads. Drift = the two copies tell crews different things.
    // Compare the BODY only — the signatures legitimately differ (TS is typed, the port is not).
    const ack = (s) => { const m = s.match(/function ackText\([^)]*\)[^{]*\{([\s\S]*?)\n\}/); if (!m) throw new Error('ackText not found — renamed?'); return m[1].replace(/\s+/g, ''); };
    if (ack(wh) !== ack(me)) throw new Error('ackText drifted between webhook and parser');

    // The five names are a contract across four places: this parser writes them, the webhook writes
    // them, the SQL creates the columns AND lists them in vw_fuel_rows, and the dashboard reads them.
    // Rename one and nothing errors — the column just stays blank forever. So check all four.
    const sql = readFileSync(new URL('./discharge-report.sql', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
    const view = sql.slice(sql.indexOf('CREATE OR REPLACE VIEW'));
    for (const [k] of DIS_FIELDS) {
      if (!new RegExp('ADD COLUMN IF NOT EXISTS\\s+' + k + '\\b').test(sql)) throw new Error(`${k} has no column in discharge-report.sql`);
      if (!new RegExp('f\\.' + k + '\\b').test(view)) throw new Error(`${k} is missing from vw_fuel_rows — the dashboard would never see it`);
      if (!new RegExp('r\\.' + k + '\\b').test(app)) throw new Error(`${k} is never read in js/app.js — captured but never shown`);
    }
  }
  console.log('parser selftest: OK (incl. discharge + webhook sync)'); process.exit(0);
}

// Past the selftest, so credentials are required. Named plainly — without this the first fetch goes to
// "undefined/rest/v1/..." and the failure looks like a network problem instead of a missing .env.
if(!U||!K) throw new Error('SUPABASE_URL / SUPABASE_SECRET_KEY missing from .env — this script needs credentials (--selftest does not).');
const raw = await getAll(`fuel_msg_raw?processed=is.true&msg_ts=gt.${SINCE}&select=id,sender,raw_text,msg_ts&order=msg_ts.asc`);
// existing daily_log keys to dedup against
const dl = await getAll(`fuel_daily_log?select=id,raw_id,vessel_id,report_ts,location,total_cons,rob`);
const dlByRaw = new Map(dl.filter(x=>x.raw_id!=null).map(x=>[x.raw_id,{id:x.id,ms:+new Date(x.report_ts),loc:x.location,cons:x.total_cons,vid:x.vessel_id}]));
const haveVT = new Set(dl.map(x=>x.vessel_id+'|'+ +new Date(x.report_ts))); // key on the instant, not the string form (PostgREST returns +00:00, we emit Z)
// slot -> stored ROB, to tell a harmless resend from a REJECTED DIFFERENT report (safe as a plain Map:
// the (vessel_id,report_ts) unique index guarantees one row per slot)
const vtRob = new Map(dl.map(x=>[x.vessel_id+'|'+ +new Date(x.report_ts), x.rob]));

let rows=[], patches=[], collisions=[], skipDup=0, skipSame=0, skipNoVessel=0, skipNoRob=0, skipMislink=0;
for(const m of raw){
  const text=m.raw_text||"";
  const vessel=resolveVessel(text,m.sender);
  if(!vessel){if(!dlByRaw.has(m.id))skipNoVessel++;continue;}
  const {rob,ft,flag}=findRob(text);
  if(rob===null){if(!dlByRaw.has(m.id))skipNoRob++;continue;}
  let d=parseDate(text); const tm=parseTime(text);
  const msgTs=m.msg_ts;
  // PH time (UTC+8): a 0600H report lands ~23:00Z the PRIOR day. Comparing the report's local
  // date against the message's UTC date wrongly flagged early-morning reports as "future" and
  // bumped them back a day (Viana's 13-Jul report showed as 12-Jul). Compare against PH date.
  if(d&&msgTs){const phDate=new Date(new Date(msgTs).getTime()+8*3600e3).toISOString().slice(0,10);if(d>phDate)d=phDate;}
  // crew writes Philippine local time (UTC+8) — "1230H" means 12:30 PH. Build the real instant
  // with the +08:00 offset so the dashboard shows 12:30 PM, not 8:30 PM (crew-clock-as-UTC bug).
  const inst = (d&&tm)?new Date(`${d}T${tm}:00+08:00`) : (d?new Date(`${d}T00:00:00+08:00`) : (msgTs?new Date(msgTs):null));
  const reportTs = inst?inst.toISOString():msgTs;
  const reportKey = inst?+inst:(msgTs?+new Date(msgTs):0);
  const logDate = d??msgTs?.slice(0,10);
  let existing = dlByRaw.get(m.id);
  // self-heal an existing row two ways: the date changed (the PH-time fix), or the parser can now read
  // a field it previously left empty (Balyena's label-less location). ponytail: FILL nulls only, never
  // overwrite — a value already there may be a human correction, and this task must not undo one.
  // A handful of rows carry a raw_id belonging to ANOTHER vessel's message (bulk-insert off-by-one:
  // raws 565-567 are shared by two rows each, and Map keeps only the last, so which row a raw_id
  // resolves to is arbitrary). Never self-heal a row from a message that is not its own: patching
  // Viana's row off FS-2's report moves its report_ts onto FS-2's slot, and the 23505 branch below
  // would then DELETE the live row. Treat a cross-vessel link as "no link" and let the (vessel,ts)
  // dedup below decide — the row already exists, so it is a skip, not an insert.
  if(existing&&existing.vid!==vessel){skipMislink++;existing=undefined;}
  if(existing){
    const _loc=loc(text), _cons=findBurn(text);
    const dateChanged=existing.ms!==reportKey, locFill=existing.loc==null&&_loc!=null, consFill=existing.cons==null&&_cons!=null;
    if(dateChanged||locFill||consFill){const p={id:existing.id};
      if(dateChanged){p.report_ts=reportTs;p.log_date=logDate;}
      if(locFill)p.location=_loc;
      if(consFill)p.total_cons=_cons;
      patches.push(p);}
    else skipSame++;
    continue; }
  if(haveVT.has(vessel+'|'+reportKey)){
    // Crews copy-paste the previous report and forget to update TIME, so a genuinely NEW report claims an
    // occupied slot and is dropped by the unique index — silently, ~20 reports lost before this existed
    // (Espada raw676/677: same "0600H", AE2 hours 6H vs 12H — six hours apart). Same ROB = harmless resend;
    // different ROB = a real report being discarded -> alert the ops group after the write phase.
    const prior=vtRob.get(vessel+'|'+reportKey);
    if(prior!=null&&rob!=null&&Math.abs(prior-rob)>0.5)collisions.push({raw:m.id,vessel,ts:reportTs,kept:prior,rejected:rob});
    skipDup++;continue;}
  let conf=1.0; if(!d)conf-=0.2; if(flag==='kl_conv')conf-=0.1;
  rows.push({id:randomUUID(),vessel_id:vessel,log_date:logDate,report_ts:reportTs,leg_status:legStatus(text),fuel_type:ft,rob,unit:"L",total_cons:findBurn(text),location:loc(text),voyage:voy(text),reported_by:repBy(text),raw_id:m.id,confidence:Math.max(conf,0),parsed_by:"bot"});
  haveVT.add(vessel+'|'+reportKey);
}

console.log(`raw processed since ${SINCE}: ${raw.length}`);
console.log(`  -> new report rows: ${rows.length}   date-corrections (existing rows): ${patches.length}`);
console.log(`  skipped: unchanged=${skipSame}  vt-dup=${skipDup}  no-vessel=${skipNoVessel}  no-rob=${skipNoRob}  mislinked-raw_id=${skipMislink}  slot-collisions=${collisions.length}`);
if(patches.length)console.log('  sample correction:', JSON.stringify(patches[0]));
const byV={}; rows.forEach(r=>{const n=VESSELS.find(v=>v[1]===r.vessel_id)?.[0]||r.vessel_id;byV[n]=(byV[n]||0)+1;});
console.log('  by vessel:', JSON.stringify(byV));
if(rows.length){console.log('  newest report_ts:', rows[rows.length-1].report_ts);console.log('  sample:', JSON.stringify(rows[rows.length-1]));}

if(!COMMIT){console.log('\nDRY RUN — nothing written. Re-run with --commit to insert.');process.exit(0);}
// upsert in batches of 200, keyed on (vessel_id,report_ts) so a concurrent run or re-parse
// can never duplicate a report — it updates in place. Falls back to plain insert if the
// unique index isn't there yet (ops/fix-id-defaults.sql), so this is safe to run either way.
let done=0;
for(let i=0;i<rows.length;i+=200){
  const batch=rows.slice(i,i+200);
  let r=await fetch(`${U}/rest/v1/fuel_daily_log?on_conflict=vessel_id,report_ts`,{method:'POST',headers:{...H,Prefer:'return=minimal,resolution=merge-duplicates'},body:JSON.stringify(batch)});
  if(!r.ok){const t=await r.text();
    if(/on_conflict|no unique|exclusion constraint|42P10/i.test(t)){ // index not created yet → plain insert
      r=await fetch(`${U}/rest/v1/fuel_daily_log`,{method:'POST',headers:{...H,Prefer:'return=minimal'},body:JSON.stringify(batch)});
      if(!r.ok){console.error('BATCH FAILED at',i,r.status,await r.text());process.exit(1);}
    } else {console.error('BATCH FAILED at',i,r.status,t);process.exit(1);}
  }
  done+=batch.length;console.log(`upserted ${done}/${rows.length}`);
}
// self-heal: correct report_ts/log_date on existing rows whose date changed (e.g. the PH-time fix)
let fixed=0;
for(const p of patches){
  const {id:_pid,...body}=p; // send only the fields that actually changed (date, location, or both)
  const r=await fetch(`${U}/rest/v1/fuel_daily_log?id=eq.${_pid}`,{method:'PATCH',headers:{...H,Prefer:'return=minimal'},body:JSON.stringify(body)});
  if(!r.ok){const t=await r.text();
    // Only a report_ts move can hit the (vessel_id,report_ts) index, and only then does "the right row
    // already occupies that slot -> this one is a stale orphan" hold. A location-only patch cannot
    // collide, so never let it reach a DELETE: that would drop a live row on an unrelated error.
    if(/23505|duplicate key/i.test(t)&&body.report_ts){
      await fetch(`${U}/rest/v1/fuel_daily_log?id=eq.${_pid}`,{method:'DELETE',headers:{...H,Prefer:'return=minimal'}});
    } else {console.error('PATCH FAILED id',_pid,r.status,t);process.exit(1);}
  }
  fixed++;
}
// ---- rejected-report alarm --------------------------------------------------------------------
// A discarded report never becomes a row, so the dashboard is structurally blind to it — the alert
// has to come from here. Same contract as ops/stale-alert.mjs: TG_BOT_TOKEN in .env or clean no-op,
// same ops chat, alert once per raw id (state file). First run BASELINES the historical collisions
// without sending — otherwise it would spam the group with ~20 messages about weeks-old reports.
// No process.exit after the send: on Windows it trips a libuv assertion while undici's socket drains.
if(COMMIT&&collisions.length){
  const STATE=new URL('./.collision-alert-state.json',import.meta.url);
  let seen=null; try{seen=JSON.parse(readFileSync(STATE,'utf8'));}catch{/* first run */}
  const fresh=seen?collisions.filter(c=>!seen.includes(c.raw)):[];
  const TOKEN=env.TG_BOT_TOKEN, CHAT=env.TG_ALERT_CHAT||'-5238067032';
  const vname=(id)=>VESSELS.find(v=>v[1]===id)?.[0]||id;
  if(!seen){console.log(`collision alarm: baselined ${collisions.length} historical collision(s), none sent`);}
  else if(fresh.length&&!TOKEN){console.log(`collision alarm: ${fresh.length} new, NO TG_BOT_TOKEN in .env — cannot push (add it to activate)`);}
  else if(fresh.length){
    const lines=fresh.map(c=>`• ${vname(c.vessel)} — report at ${new Date(c.ts).toLocaleString('en-PH',{timeZone:'Asia/Manila'})} PH rejected: slot already holds ROB ${c.kept} L, new message says ${c.rejected} L (msg #${c.raw})`);
    const text=`⚠ PNL Fuel bot: ${fresh.length} report(s) DISCARDED — same vessel+date+TIME as an earlier report but different figures. Crew likely copy-pasted the previous report without updating TIME. Ask them to resend with the correct TIME:\n`+lines.join('\n');
    const send=await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:CHAT,text})});
    if(send.ok)console.log(`collision alarm: sent ${fresh.length} rejection notice(s)`);
    else console.error('collision alarm: telegram send failed',send.status,await send.text());
  }
  try{writeFileSync(STATE,JSON.stringify([...new Set([...(seen||[]),...collisions.map(c=>c.raw)])]));}catch(e){console.error('collision state write failed',e.message);}
}
console.log(`\nDONE. ${done} inserted, ${fixed} corrected (date and/or location) in NEW. Undo inserts: delete where parsed_by='bot' and raw_id is not null.`);
