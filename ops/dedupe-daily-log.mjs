// One-off cleanup: kill duplicate fuel_daily_log rows so the table is one row per
// (vessel_id, report_ts) — the real report identity. Dupes came from manual parser runs
// racing the 5-min task (read-check-then-insert, no DB constraint), plus the original
// bulk backfill importing some rows twice.
//
// Strategy (deterministic, no keeper-guessing):
//   1. delete every parsed_by='bot' row — they are fully regenerable from fuel_msg_raw.
//   2. dedupe the remaining parsed_by='backfill' rows to one per (vessel, report_ts).
// Then re-run ops/parse-raw-to-daily.mjs --commit to rebuild the bot rows cleanly with the
// CURRENT parser (correct KL->L ROB, correct dates), one per slot (its haveVT dedup).
//
// DRY RUN unless --commit.
import { readFileSync } from 'fs';
const env = Object.fromEntries(readFileSync(new URL('../.env',import.meta.url),'utf8').split('\n').filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(), l.slice(i+1).trim()];}));
const U=env.SUPABASE_URL,K=env.SUPABASE_SECRET_KEY,H={apikey:K,Authorization:`Bearer ${K}`};
const COMMIT=process.argv.includes('--commit');
const getAll=async q=>{let out=[],from=0;for(;;){const r=await fetch(`${U}/rest/v1/${q}`,{headers:{...H,Range:`${from}-${from+999}`}});const j=await r.json();if(!Array.isArray(j)||!j.length)break;out=out.concat(j);if(j.length<1000)break;from+=1000;}return out;};

const dl=await getAll('fuel_daily_log?select=id,vessel_id,report_ts,parsed_by');
const bot=dl.filter(r=>r.parsed_by==='bot');
const backfill=dl.filter(r=>r.parsed_by!=='bot');
// backfill dupes to drop (keep lowest id per group)
const g={}; for(const r of backfill){const k=r.vessel_id+'|'+r.report_ts;(g[k]=g[k]||[]).push(r);}
let bfDrop=[]; for(const k in g){const a=g[k].sort((x,y)=>String(x.id).localeCompare(String(y.id)));bfDrop.push(...a.slice(1));}
console.log(`total ${dl.length}  | bot ${bot.length} (delete+regenerate)  | backfill ${backfill.length} -> keep ${backfill.length-bfDrop.length}, drop ${bfDrop.length} dupes`);

if(!COMMIT){console.log('\nDRY RUN. Re-run with --commit, then: node ops/parse-raw-to-daily.mjs --commit');process.exit(0);}
// 1. delete all bot
let r=await fetch(`${U}/rest/v1/fuel_daily_log?parsed_by=eq.bot`,{method:'DELETE',headers:{...H,Prefer:'return=minimal'}});
if(!r.ok){console.error('bot delete failed',r.status,await r.text());process.exit(1);}
console.log(`deleted ${bot.length} bot rows`);
// 2. delete backfill dupes
let done=0;
for(let i=0;i<bfDrop.length;i+=100){
  const ids=bfDrop.slice(i,i+100).map(x=>x.id);
  const d=await fetch(`${U}/rest/v1/fuel_daily_log?id=in.(${ids.join(',')})`,{method:'DELETE',headers:{...H,Prefer:'return=minimal'}});
  if(!d.ok){console.error('backfill dupe delete failed',d.status,await d.text());process.exit(1);}
  done+=ids.length;
}
console.log(`deleted ${done} backfill dupes`);
console.log('\nNOW RUN: node ops/parse-raw-to-daily.mjs --commit   (rebuilds bot rows, one per slot)');
