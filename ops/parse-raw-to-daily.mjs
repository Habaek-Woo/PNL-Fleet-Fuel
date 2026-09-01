// Parse fuel_msg_raw -> fuel_daily_log on NEW. Ports telegram-webhook/index.ts parser 1:1.
// Recovers the gap where raw messages arrived but never became report rows.
// Idempotent: skips a raw row that already has a daily_log (by raw_id), and skips
// (vessel_id, report_ts) duplicates so re-runs and the 6/24 backfill don't double up.
// DRY RUN by default. Pass --commit to actually insert. Supplies its own uuid so it
// works even before NEW's fuel_daily_log.id default is restored.
import { readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
// The parser is ONE definition, shared with the live webhook — this script exists to re-parse messages
// the same way the bot did, so a second copy here was the bug waiting to happen. See _shared/parser.js.
// The selftest below is still the parser's test suite; it just tests the shared module now.
import {
  VESSELS, resolveVessel, num, parseDate, parseTime, findRob, legStatus, loc, locFree, voy,
  discharge, disForm, ackText, findBurn, repBy, repByFree, looksLikeReport, dezw, reportDate,
  DIS_FIELDS, DIS_FORM, DIS_ROB_LINE, LOC_TAIL,
} from '../supabase/functions/_shared/parser.js';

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
  // The form's pump-fuel line restates litres the FC section already carries. Summing both doubles
  // burn, which HIDES a real loss instead of raising a false one. The FC section owns burn.
  A(findBurn('CARGO PUMP FUEL USED: CPE1 FC = 599 L\nAE2 FC= 375 L'),375);
  A(findBurn('PME FC =\nSME FC =\n(AE1 RH) ='),null);                                       // all blank -> null, not 0
  // ---- findRob: the DIS_ROB_LINE filter runs on EVERY report, not just discharge ones, so the
  // ordinary shapes must come back untouched. Without these, that guard could silently change the
  // bunker figure on all 25 vessels and nothing would have caught it.
  const R=(t,e)=>{const g=findRob(t);const got={rob:g.rob,ft:g.ft,flag:g.flag};if(JSON.stringify(got)!==JSON.stringify(e))throw new Error(`findRob FAIL got ${JSON.stringify(got)} want ${JSON.stringify(e)}`);};
  R('CURRENT ROB: 1200H\nFO: = 9,333L',{rob:9333,ft:'FO',flag:null});            // ordinary report, unchanged
  R('CURRENT ROB\nFO:  24,414 L\nDO: 1,200 L',{rob:24414,ft:'FO',flag:null});    // FO wins over DO
  R('CURRENT ROB\nF.O. 774 KL',{rob:774000,ft:'FO',flag:'kl_conv'});             // Phil Cebu's KL trap still converts
  // Gindara labels litres as KL ("ADO = 27,075 KL"). Trusting the label put 17-34 MILLION litre
  // rows in the ledger. Over 1,000,000 L after conversion the label is wrong, the figure was litres.
  R('ROB: 1200H\nADO =  27,075 KL',{rob:27075,ft:'DO',flag:'kl_mislabel'});
  R('CURRENT ROB\nF.O. 999 KL',{rob:999000,ft:'FO',flag:'kl_conv'});             // just under the ceiling: still converts
  R('random chatter, no figures at all',{rob:null,ft:null,flag:'no_rob'});
  // Cargo is the client's volume, not the vessel's bunkers ("yung Cargo Tank yung binabasa as ROB -
  // pero mali yun kasi yung cargo is kay client"). Both orders, because lastIndexOf("ROB") means
  // position decides which figure wins — the same trap the in-transit line had.
  R('CARGO TANK: FO 27,000 L\nCURRENT ROB\nFO: 4,863 L',{rob:4863,ft:'FO',flag:null});
  R('CURRENT ROB\nFO: 4,863 L\nCARGO TANK: FO 27,000 L',{rob:4863,ft:'FO',flag:null});
  R('C/TK: DO 5,000 L\nCURRENT ROB\nDO: 1,200 L',{rob:1200,ft:'DO',flag:null});
  // Cargo present and no bunker figure is no_rob: the crew gets told, instead of the ledger getting
  // the client's litres. This is the assertion that must never be "fixed" by returning 27,000.
  R('CARGO TANK: FO 27,000 L',{rob:null,ft:null,flag:'no_rob'});
  // the discharge form's own first line contains CARGO and must still leave the real ROB alone
  R('CARGO PUMP & ENGINE USED: CP#1 / A/E#2\nCURRENT ROB\nFO: 23,900 L',{rob:23900,ft:'FO',flag:null});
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
     '✅ Recorded — ROB 23,900 L. Discharging report complete — all 6 points received.');
  { const partial={dis_pump_used:'CP#1 / A/E#2',dis_rob_before:'FO 24,414 L'};
    const got=ackText('VESSEL NAME: PHIL CEBU\nCURRENT ROB\nFO: 23900 L','v',23900,partial,'discharging');
    if(!/missing 4 of 6/.test(got))throw new Error('ack must count the missing points: '+got);
    for(const l of ['CARGO PUMP FUEL USED','SPARE PUMP & ENGINE LAST USED','MANIFOLD PRESSURE','DISCHARGE RATE'])
      if(!got.includes(l))throw new Error(`ack must name the missing point "${l}": `+got);
    if(got.includes('CARGO PUMP & ENGINE USED'))throw new Error('ack must not list a point that WAS sent: '+got);
  }
  // The PH-day clamp. 0600H PH lands ~22:00Z the PRIOR day, so a UTC comparison called the crew's
  // own date "the future" and filed the daily report a day early (Viana's 13-Jul showed as 12-Jul).
  // Fixed here in July, still broken in the webhook until Aug 25 — because the clamp lived outside
  // the shared parser. It is in there now; this pins it for both callers.
  A(reportDate('2026-08-25','2026-08-24T22:00:00.000Z'),'2026-08-25'); // 0600H PH — the daily report
  A(reportDate('2026-07-13','2026-07-12T23:10:00.000Z'),'2026-07-13'); // the Viana bug
  A(reportDate('2026-08-30','2026-08-25T04:00:00.000Z'),'2026-08-25'); // genuinely future -> clamped
  A(reportDate('2026-08-20','2026-08-25T04:00:00.000Z'),'2026-08-20'); // a late backfill stays put
  A(reportDate(null,'2026-08-24T22:00:00.000Z'),'2026-08-25');         // no date stated -> the PH day it arrived
  A(reportDate(null,null),null);

  // The webhook-vs-parser drift guards that used to sit here are GONE, and their absence is the point:
  // both callers import _shared/parser.js, so there is no second copy left to drift. Comparing two
  // copies with regexes was the workaround; deleting one copy is the fix.
  //
  // What remains cannot be shared, so it still has to be checked. The five dis_* names are a contract
  // across three places: this parser writes them, the SQL creates the columns AND lists them in
  // vw_fuel_rows, and the dashboard reads them. Rename one and nothing errors anywhere — the column
  // just stays blank forever, which is exactly the failure nobody notices.
  {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(new URL('./discharge-report.sql', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
    const view = sql.slice(sql.indexOf('CREATE OR REPLACE VIEW'));
    for (const [k] of DIS_FIELDS) {
      if (!new RegExp('ADD COLUMN IF NOT EXISTS\\s+' + k + '\\b').test(sql)) throw new Error(`${k} has no column in discharge-report.sql`);
      if (!new RegExp('f\\.' + k + '\\b').test(view)) throw new Error(`${k} is missing from vw_fuel_rows — the dashboard would never see it`);
      if (!new RegExp('r\\.' + k + '\\b').test(app)) throw new Error(`${k} is never read in js/app.js — captured but never shown`);
    }

    // Sharing the module removed the drift, but it can be undone: paste a local copy back into the
    // webhook and everything still works, silently, until the two disagree again. So pin the sharing
    // itself — the webhook must IMPORT the parser and must not re-declare any of it.
    const wh = readFileSync(new URL('../supabase/functions/telegram-webhook/index.ts', import.meta.url), 'utf8');
    if (!/from\s*["']\.\.\/_shared\/parser\.js["']/.test(wh))
      throw new Error('telegram-webhook does not import _shared/parser.js — the parser has been copied back in');
    for (const decl of ['function findRob', 'function discharge', 'function ackText', 'function resolveVessel',
                        'function findBurn', 'function reportDate', 'DIS_FORM =', 'DIS_FIELDS =', 'DIS_FORM=', 'DIS_FIELDS='])
      if (wh.includes(decl)) throw new Error(`telegram-webhook re-declares "${decl}" — it must come from _shared/parser.js`);
    // The bug this guard exists for: the webhook compared the crew's PH date against msg_ts's UTC date.
    // Any hand-rolled slice of a UTC timestamp into a date is that bug coming back.
    if (/msgTs\s*\.?\s*slice\(0,\s*10\)/.test(wh))
      throw new Error('telegram-webhook slices msgTs into a date again — use reportDate() from _shared/parser.js');

    // The escapes in dezw() are load-bearing: written literally, those characters are invisible and a
    // paste that mangles one leaves a regex that silently stops stripping LTR marks. Balyena's reports
    // are the ones that break, and only its burn figures would be wrong. Keep them \u-escaped.
    const parserSrc = readFileSync(new URL('../supabase/functions/_shared/parser.js', import.meta.url), 'utf8');
    if (new RegExp('[\u200E\u200F\u202A-\u202E]').test(parserSrc))
      throw new Error('_shared/parser.js contains literal invisible Unicode — use \\u escapes instead');
  }
  console.log('parser selftest: OK (one shared parser, discharge contract, no literal invisibles)'); process.exit(0);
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
  const stated=parseDate(text); const tm=parseTime(text);
  const msgTs=m.msg_ts;
  const d=reportDate(stated,msgTs); // PH-day clamp + fallback — same call the webhook makes, see _shared/parser.js
  // crew writes Philippine local time (UTC+8) — "1230H" means 12:30 PH. Build the real instant
  // with the +08:00 offset so the dashboard shows 12:30 PM, not 8:30 PM (crew-clock-as-UTC bug).
  const inst = stated?new Date(`${d}T${tm?tm+':00':'00:00:00'}+08:00`) : (msgTs?new Date(msgTs):null);
  const reportTs = inst?inst.toISOString():msgTs;
  const reportKey = inst?+inst:(msgTs?+new Date(msgTs):0);
  const logDate = d;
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
  let conf=1.0; if(!stated)conf-=0.2; if(flag==='kl_conv')conf-=0.1;
  rows.push({id:randomUUID(),vessel_id:vessel,log_date:logDate,report_ts:reportTs,leg_status:legStatus(text),fuel_type:ft,rob,unit:"L",total_cons:findBurn(text),location:loc(text),voyage:voy(text),reported_by:repBy(text),raw_id:m.id,confidence:Math.max(conf,0),parsed_by:"bot"});
  haveVT.add(vessel+'|'+reportKey);
}

console.log(`raw processed since ${SINCE}: ${raw.length}`);
console.log(`  -> new report rows: ${rows.length}   date-corrections (existing rows): ${patches.length}`);
console.log(`  skipped: unchanged=${skipSame}  vt-dup=${skipDup}  no-vessel=${skipNoVessel}  no-rob=${skipNoRob}  mislinked-raw_id=${skipMislink}  slot-collisions=${collisions.length}`);
// A patch is a date move, a null-fill, or both — and only a date move can hit the unique index and
// reach the DELETE branch below. Say which, so a run is reviewable before --commit.
if(patches.length){const dt=patches.filter(p=>p.report_ts).length;
  console.log(`  corrections: date-move=${dt}  fill-only=${patches.length-dt}`);
  const dp=patches.find(p=>p.report_ts);
  if(dp)console.log('  sample date-move:', JSON.stringify(dp));
  const fp=patches.find(p=>!p.report_ts);
  if(fp)console.log('  sample fill:', JSON.stringify(fp));}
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
  // Record only what was actually handled. On the no-token path nobody saw these, so writing the
  // state would mark them "seen" and they would never alert once TG_BOT_TOKEN is finally added.
  if(!(fresh.length&&!TOKEN))try{writeFileSync(STATE,JSON.stringify([...new Set([...(seen||[]),...collisions.map(c=>c.raw)])]));}catch(e){console.error('collision state write failed',e.message);}
}
console.log(`\nDONE. ${done} inserted, ${fixed} corrected (date and/or location) in NEW. Undo inserts: delete where parsed_by='bot' and raw_id is not null.`);
