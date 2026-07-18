// Parse fuel_msg_raw -> fuel_daily_log on NEW. Ports telegram-webhook/index.ts parser 1:1.
// Recovers the gap where raw messages arrived but never became report rows.
// Idempotent: skips a raw row that already has a daily_log (by raw_id), and skips
// (vessel_id, report_ts) duplicates so re-runs and the 6/24 backfill don't double up.
// DRY RUN by default. Pass --commit to actually insert. Supplies its own uuid so it
// works even before NEW's fuel_daily_log.id default is restored.
import { readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';

const envPath = new URL('../.env', import.meta.url);
const env = Object.fromEntries(readFileSync(envPath,'utf8').split('\n').filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(), l.slice(i+1).trim()];}));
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
function findRob(t){const robIdx=t.toUpperCase().lastIndexOf("ROB");const block=robIdx>=0?t.slice(robIdx):t;const NUM="(\\d[\\d,\\.\\s]*\\d|\\d)",UNIT="(KL|KLTRS?|L|LTRS?|LITERS?)";for(const[lab,ft]of[["F\\.?\\s*O\\.?","FO"],["FUEL\\s*OIL","FO"],["D\\.?\\s*O\\.?","DO"],["DIESEL\\s*OIL","DO"]]){const re=new RegExp(lab+"\\s*\\)?\\s*[:=\\s]*?"+NUM+"\\s*"+UNIT,"i");const m=block.match(re)||t.match(re);if(m){const v=num(m[1]);const unit=m[2].toUpperCase();if(v===null)continue;if(unit.startsWith("KL"))return{rob:v*1000,ft,flag:"kl_conv"};return{rob:v,ft,flag:null};}}return{rob:null,ft:null,flag:"no_rob"};}
function legStatus(t){const u=t.toUpperCase();if(/\bSAILING\b|AT\s+SEA|STEAMING|\bUNDERWAY\b|EN ?ROUTE|BOUND FOR|PROCEED/.test(u))return "sea";if(/SHIP\s?YARD|DRY\s?DOCK|DRYDOCK/.test(u))return "standby";if(/DISCHARG/.test(u))return "discharging";if(/\bLOADING\b|\bLOAD\b/.test(u))return "loading";if(/ANCHOR/.test(u))return "anchor";if(/DECK.*ENGINE.*WATCH|ENGINE.*WATCH|WATCH ?KEEPING|STAND ?BY/.test(u))return "standby";if(/BERTH|\bPORT\b|JETTY|TERMINAL|PIER|WHARF/.test(u))return "port";return null;}
const dezw=(s)=>(s||"").replace(/[‎‏‪-‮]/g,""); // Balyena's client injects LTR marks; they are not whitespace so trim() leaves them
// ponytail: Balyena writes no "LOCATION:" label, and has no stable layout either — 4+ shapes across 25
// messages (place above the date, below it, or after LAT). So do NOT guess by position: a positional
// rule picks "MANEUVERING FOR DEPARTURE" as a place, and a wrong location beats a blank one only for
// the person who wrote the rule. Whitelist instead — a line is a place only if it names one.
// Only reached when the labeled form is absent, so the other 9 vessels (loc ~100%) never touch this.
// Ceiling: a berth with none of these words stays unparsed — that is the template's job to fix, not
// another heuristic's. KEEP IN SYNC with telegram-webhook/index.ts.
const PLACEWORD=/\b(ANCHORAGE|SHIPYARD|DOCKYARD|DRY ?DOCK|BERTH|TERMINAL|JETTY|WHARF|PIER|PORT|HARBOU?R|BAY|ISLAND)\b/i;
function locFree(t){const L=dezw(t).split("\n").map(x=>x.trim()).filter(Boolean);
  for(let i=0;i<Math.min(L.length,8);i++){let s=L[i];
    if(!PLACEWORD.test(s))continue;
    if(parseDate(s))continue;                       // "JULY 16, 2026 / 0600H" is not a place
    if(/^(DEP|ARR)\.?\s*ROB|ROB\b/i.test(s))continue;
    s=s.replace(/^[^:]*\b(PORT OF ORIGIN|DESTINATION|LOCATION)\b\s*[:=]\s*/i,""); // keep the place, drop the label
    s=s.replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");
    if(s&&!PLACEWORD.test(s))continue;              // label stripped to nothing meaningful
    if(s)return s.slice(0,50);}
  return null;}
function loc(t){const m=t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i)||t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);if(!m)return locFree(t);let s=m[1].replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");s=s.split(/\b(DETAILED|STATUS|ACTIVITY|LAT|POSITION|DEP\.|ROB)\b/i)[0].trim();return s.slice(0,50)||null;}
function voy(t){const m=t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i);return m?m[1]:null;}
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
  console.log('parser selftest: OK'); process.exit(0);
}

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
