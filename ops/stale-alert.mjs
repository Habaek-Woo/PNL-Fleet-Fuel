// Active pipeline-down alarm. Runs on the 5-min PNL-fuel-sync task (3rd action).
// If the whole fleet has been silent > STALE_H, pushes a Telegram message to the ops
// group so someone is told even if nobody has the dashboard open — the thing that
// would have caught the Jun24->Jul12 gap on day one.
//
// SETUP: add ONE line to .env  ->  TG_BOT_TOKEN=<the bot token from BotFather>
// (chat id defaults to the ops group already known from the webhook). No token =
// clean no-op, so it is safe to schedule before the token exists.
//
// Debounced via a state file: re-sends at most every RESEND_H while still stale, and
// resets silently once reports resume. Always exits 0 (alerter, not a gate).
import { readFileSync, writeFileSync, existsSync } from 'fs';

const STALE_H = +(process.env.STALE_H||18), RESEND_H = +(process.env.RESEND_H||6); // knobs: tune STALE_H to real fleet cadence
const envPath = new URL('../.env', import.meta.url);
const env = Object.fromEntries(readFileSync(envPath,'utf8').split('\n').filter(l=>l.includes('=')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(), l.slice(i+1).trim()];}));
const U=env.SUPABASE_URL, K=env.SUPABASE_SECRET_KEY;
const TOKEN=env.TG_BOT_TOKEN, CHAT=env.TG_ALERT_CHAT||'-5238067032';
const STATE = new URL('./.stale-alert-state.json', import.meta.url);

function loadState(){ try{ return JSON.parse(readFileSync(STATE,'utf8')); }catch{ return {}; } }
function saveState(s){ try{ writeFileSync(STATE, JSON.stringify(s)); }catch(e){ console.error('state write failed', e.message); } }

// no process.exit() anywhere: on Windows it trips a libuv assertion while undici's
// keep-alive socket is still open. Return from main() and let node drain naturally.
async function main(){
  const r = await fetch(`${U}/rest/v1/fuel_daily_log?select=report_ts&order=report_ts.desc&limit=1`,{headers:{apikey:K,Authorization:`Bearer ${K}`}});
  if(!r.ok){ console.error('query failed', r.status); return; }
  const rows = await r.json();
  const newest = rows[0] ? +new Date(rows[0].report_ts) : 0;
  const ageH = (Date.now()-newest)/3.6e6;
  const st = loadState();

  if(ageH <= STALE_H){
    if(st.lastSentTs){ saveState({}); console.log(`fresh (${ageH.toFixed(1)}h) — alarm cleared`); }
    else console.log(`fresh (${ageH.toFixed(1)}h)`);
    return;
  }
  const sinceLast = st.lastSentTs ? (Date.now()-st.lastSentTs)/3.6e6 : Infinity;
  if(sinceLast < RESEND_H){ console.log(`stale ${ageH.toFixed(1)}h — already alerted ${sinceLast.toFixed(1)}h ago, debounced`); return; }
  if(!TOKEN){ console.log(`stale ${ageH.toFixed(1)}h — NO TG_BOT_TOKEN in .env, cannot push (add it to activate)`); return; }

  const text = `⚠ PNL Fuel Dashboard: no new reports fleet-wide in ${Math.round(ageH)}h.\nNewest report: ${new Date(newest).toLocaleString()}.\nThe data pipeline may be down — check the PNL-fuel-sync task / bot.`;
  const send = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:CHAT,text})});
  if(send.ok){ saveState({lastSentTs:Date.now()}); console.log(`ALERT SENT (stale ${ageH.toFixed(1)}h)`); }
  else console.error('telegram send failed', send.status, await send.text());
}
await main();
