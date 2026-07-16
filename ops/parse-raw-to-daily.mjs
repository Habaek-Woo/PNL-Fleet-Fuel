// Parse fuel_msg_raw -> fuel_daily_log on NEW. Ports telegram-webhook/index.ts parser 1:1.
// Recovers the gap where raw messages arrived but never became report rows.
// Idempotent: skips a raw row that already has a daily_log (by raw_id), and skips
// (vessel_id, report_ts) duplicates so re-runs and the 6/24 backfill don't double up.
// DRY RUN by default. Pass --commit to actually insert. Supplies its own uuid so it
// works even before NEW's fuel_daily_log.id default is restored.
import { readFileSync } from 'fs';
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
function loc(t){const m=t.match(/CURRENT\s*LOCATION\s*[:=]\s*([^\n|]+)/i)||t.match(/\bLOCATION\s*[:=]\s*([^\n|]+)/i);if(!m)return null;let s=m[1].replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");s=s.split(/\b(DETAILED|STATUS|ACTIVITY|LAT|POSITION|DEP\.|ROB)\b/i)[0].trim();return s.slice(0,50)||null;}
function voy(t){const m=t.match(/VOY[^\d\n]{0,30}(\d{1,5})/i);return m?m[1]:null;}
function repBy(t){const m=t.match(/REPORTED\s*BY\s*[:=]\s*([^\n|]+)/i);if(!m)return null;let s=m[1].replace(/\s+/g," ").trim().replace(/^[.:\-]+|[.:\-]+$/g,"");s=s.split(/\b(VESSEL|DATE|TIME|NOTED|CURRENT|ROB|VOY)\b/i)[0].trim().replace(/[.:\-]+$/,"").trim();return s.slice(0,40)||null;}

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
  console.log('parseDate selftest: OK'); process.exit(0);
}

const raw = await getAll(`fuel_msg_raw?processed=is.true&msg_ts=gt.${SINCE}&select=id,sender,raw_text,msg_ts&order=msg_ts.asc`);
// existing daily_log keys to dedup against
const dl = await getAll(`fuel_daily_log?select=id,raw_id,vessel_id,report_ts`);
const dlByRaw = new Map(dl.filter(x=>x.raw_id!=null).map(x=>[x.raw_id,{id:x.id,ms:+new Date(x.report_ts)}]));
const haveVT = new Set(dl.map(x=>x.vessel_id+'|'+ +new Date(x.report_ts))); // key on the instant, not the string form (PostgREST returns +00:00, we emit Z)

let rows=[], patches=[], skipDup=0, skipSame=0, skipNoVessel=0, skipNoRob=0;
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
  const existing = dlByRaw.get(m.id);
  if(existing){ if(existing.ms!==reportKey)patches.push({id:existing.id,report_ts:reportTs,log_date:logDate}); else skipSame++; continue; }
  if(haveVT.has(vessel+'|'+reportKey)){skipDup++;continue;}
  let conf=1.0; if(!d)conf-=0.2; if(flag==='kl_conv')conf-=0.1;
  rows.push({id:randomUUID(),vessel_id:vessel,log_date:logDate,report_ts:reportTs,leg_status:legStatus(text),fuel_type:ft,rob,unit:"L",location:loc(text),voyage:voy(text),reported_by:repBy(text),raw_id:m.id,confidence:Math.max(conf,0),parsed_by:"bot"});
  haveVT.add(vessel+'|'+reportKey);
}

console.log(`raw processed since ${SINCE}: ${raw.length}`);
console.log(`  -> new report rows: ${rows.length}   date-corrections (existing rows): ${patches.length}`);
console.log(`  skipped: unchanged=${skipSame}  vt-dup=${skipDup}  no-vessel=${skipNoVessel}  no-rob=${skipNoRob}`);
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
  const r=await fetch(`${U}/rest/v1/fuel_daily_log?id=eq.${p.id}`,{method:'PATCH',headers:{...H,Prefer:'return=minimal'},body:JSON.stringify({report_ts:p.report_ts,log_date:p.log_date})});
  if(!r.ok){const t=await r.text();
    if(/23505|duplicate key/i.test(t)){ // the corrected slot already holds the right row -> p.id is a stale orphan, drop it (index-safe, never crashes the task)
      await fetch(`${U}/rest/v1/fuel_daily_log?id=eq.${p.id}`,{method:'DELETE',headers:{...H,Prefer:'return=minimal'}});
    } else {console.error('PATCH FAILED id',p.id,r.status,t);process.exit(1);}
  }
  fixed++;
}
console.log(`\nDONE. ${done} inserted, ${fixed} date-corrected in NEW. Undo inserts: delete where parsed_by='bot' and raw_id is not null.`);
