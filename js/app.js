/*! PNL Fleet Fuel — © 2026 John Renzo G. Dacer (IT, Phil National Lines Inc). All rights reserved.
    Proprietary. See LICENSE. Author: https://github.com/Habaek-Woo */
const peso=n=>'₱'+Math.round(n).toLocaleString('en-PH'),lit=n=>Math.round(n).toLocaleString('en-US');
function debounce(fn,ms){let t;return function(){clearTimeout(t);var a=arguments,c=this;t=setTimeout(function(){fn.apply(c,a);},ms);};}
function throttle(fn,ms){let last=0;return function(){var n=Date.now();if(n-last>=ms){last=n;fn.apply(this,arguments);}};}
if(window.Chart){Chart.defaults.animation=false; // ponytail: charts recreated on every render — animation was the main jank
  Chart.defaults.devicePixelRatio=Math.min(window.devicePixelRatio||1,1.5);} // cap canvas pixels — retina/phone/iPad rendered 4-9x the pixels (=lag) for no visible gain on bar/line charts
let ROWS=[],BAR,LINE,PW='',colorMode='mode',SOUND=[];
const SB_URL='https://strnxevodpylqjpbpwsw.supabase.co';
const SB_PUBKEY='sb_publishable_B9WXXUPqt9vYi1W5Qt57_w_Og23iJZx'; // publishable = safe in client
const API='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/fuel-data';
const PRICEAPI='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/fuel-prices';
const CHARTERAPI='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/charters';
var CHARTERS=[],EDITCH=null,ALLVESSELS=[],IS_ADMIN=false,OFFMAP={};
// --- Supabase session: the edge functions verify this JWT; admin comes from app_metadata server-side (no admin key in the client anymore) ---
function saveSession(d){sessionStorage.setItem('pnltoken',d.access_token||'');sessionStorage.setItem('pnlrefresh',d.refresh_token||'');sessionStorage.setItem('pnlexp',String(Date.now()+((d.expires_in||3600)*1000)));
  if(localStorage.getItem('pnlrefresh')!=null)localStorage.setItem('pnlrefresh',d.refresh_token||'');} // keep "stay logged in" copy current (refresh tokens rotate)
async function freshToken(){var t=sessionStorage.getItem('pnltoken'),exp=+(sessionStorage.getItem('pnlexp')||0),rf=sessionStorage.getItem('pnlrefresh')||localStorage.getItem('pnlrefresh');
  if(t&&Date.now()<exp-60000)return t;
  if(!rf)return t||'';
  try{var r=await fetch(SB_URL+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{apikey:SB_PUBKEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:rf})});var d=await r.json();
    if(r.ok&&d.access_token){saveSession(d);return d.access_token;}}catch(e){}
  return t||'';} // ponytail: concurrent refreshes can race; Supabase's reuse-interval absorbs it — serialize if it ever bites
async function authFetch(url,opts){opts=opts||{};var t=await freshToken();if(t)opts.headers=Object.assign({},opts.headers,{Authorization:'Bearer '+t});return fetch(url,opts);}
const GPSAPI='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/swift-processor'; // ponytail: tracksolid-gps deployed under auto-slug 'swift-processor' on new
var MAP=null,GPSLAYER=null,ROUTELAYER=null,GMARKERS={},TRACK=[],TRACKI=0,PLAYTIMER=null,PLAYMARK=null,TRAVELED=null;
function setMode(m){colorMode=m;drill();}
function loadPrices(){if(!IS_ADMIN)return;authFetch(PRICEAPI).then(function(r){return r.json();}).then(renderPrices).catch(function(){});}
function loadCharters(){return authFetch(CHARTERAPI+'?_='+Date.now(),{cache:'no-store'}).then(function(r){return r.json();}).then(renderCharters).catch(function(){});} // returns the promise so callers can render the Fleet AFTER CHARTERS refreshes (fleetCharterer/curCharter read the global) // no-store + cache-buster: charters GET had no cache-control, so post-edit refetch served a stale list (old last-edit/author)
var _charterFilter=''; // persists across re-renders so an edit doesn't lose the active vessel filter
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');} // HTML-escape user/bot text before it hits innerHTML (stored-XSS guard)
// Every "click to focus this vessel" control funnels through here. The name rides in an escaped data-v attribute and
// is read back with getAttribute — it never enters the onclick JS string, where an apostrophe broke the handler
// outright ("O'Brien") and a double quote could inject markup. 12 sites used to hand-roll this; now none do.
// opts.notab: stay on the current tab. opts.close: dismiss that modal first.
function vAttr(v,opts){opts=opts||{};return ' data-v="'+esc(v)+'"'+(opts.notab?' data-notab=""':'')+(opts.close?' data-close="'+esc(opts.close)+'"':'')+' onclick="goVessel(this)"';}
function goVessel(el){var c=el.getAttribute('data-close');if(c){if(window._ANOMC){try{window._ANOMC.destroy();}catch(e){}window._ANOMC=null;}var m=$(c);if(m)m.remove();}
  var v=el.getAttribute('data-v');if(v==null)return;var f=$('fVessel');if(!f)return;f.value=v;render();
  if(el.getAttribute('data-notab')===null&&window.showTab)showTab('vessel');}
var HIRELBL={on_hire:'On Hire',off_hire:'Off Hire',idle:'Idle',drydock:'Dry Dock'};
var ICON_EDIT='<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
var ICON_DEL='<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>'; // single source of the human hire labels (fleet pills + charter list)
function renderCharters(rows){var box=$('charterHist');if(!box)return;if(rows)CHARTERS=rows; // rows only on fresh fetch; filter-change re-render passes nothing
  if(!CHARTERS.length){box.innerHTML='<div class="note">No manual periods yet — status falls back to the location-based guess.</div>';return;}
  var lbl=HIRELBL;
  // Same order and casing as the VESSEL dropdown in the form above: both sit in this panel, and one
  // listing BARILES, BALYENA, MODESTO while the other listed Amelia, Balyena, Bariles read as two
  // different fleets. charterOrder() is the ops board order (fleet grouping), not A-Z.
  var vessels=charterOrder(Array.from(new Set(CHARTERS.map(function(c){return c.vessel;}))));
  if(_charterFilter&&vessels.indexOf(_charterFilter)<0)_charterFilter=''; // vessel gone → reset filter
  var rowsF=CHARTERS.filter(function(c){return !_charterFilter||c.vessel===_charterFilter;})
    .slice().sort(function(a,b){var ac=+new Date(a.created_at||a.start_date+'T00:00:00Z'),bc=+new Date(b.created_at||b.start_date+'T00:00:00Z');return (bc-ac)||((b.id||0)-(a.id||0));}); // newest submission on top; created_at is preserved on edit so editing never reorders a row
  var sel='<div style="margin-bottom:8px"><label class="hint" style="margin-right:6px">Filter vessel</label><select id="charterFilter" class="fin" onchange="_charterFilter=this.value;_pg.charter=1;renderCharters();"><option value="">All vessels</option>'+vessels.map(function(v){
    // value= is the canonical DB name, label is uppercased. An option with no value= falls back to its
    // TEXT, so uppercasing the label would make the value "BARILES", _charterFilter would never match
    // c.vessel, and the filter would silently return nothing. Same trap as ops/test-fillsel.mjs.
    return '<option value="'+esc(v)+'"'+(v===_charterFilter?' selected':'')+'>'+esc(v.toUpperCase())+'</option>';}).join('')+'</select></div>';
  var pg=pageWrap('charter',rowsF,15);
  var h=sel+'<table><thead><tr><th>Vessel</th><th>Status</th><th>Charter</th><th>Warranted speed</th>'+(IS_ADMIN?'<th>Charterer</th>':'')+'<th>Start</th><th>End</th><th>Note</th><th>Created</th><th>Last edit</th><th></th></tr></thead><tbody>';
  // Warranted speed is what the Speed performance panel judges against — show it here or it is
  // invisible without opening Edit on every row. "—" means that panel falls back to service speed.
  pg.rows.forEach(function(c){var spd=c.speed_kn!=null?(+c.speed_kn).toFixed(1)+' kn'+(c.speed_tol_kn!=null?' <span class="hint">±'+(+c.speed_tol_kn).toFixed(1)+'</span>':''):'<span class="hint">—</span>',when=c.updated_at,av=c.updated_avatar?'<img class="edit-av" src="'+c.updated_avatar+'" alt="">':(c.updated_by?'<span class="edit-av edit-av-i">'+initialsOf(c.updated_by)+'</span>':''),edit=when?'<div class="editcell">'+av+'<span class="hint">'+esc(c.updated_by||'—')+'<br>'+new Date(when).toLocaleString()+'</span></div>':'<span class="hint">—</span>';h+='<tr><td>'+esc(c.vessel)+'</td><td>'+(lbl[c.status]||c.status)+'</td><td>'+(c.charter_type||'—')+'</td><td>'+spd+'</td>'+(IS_ADMIN?'<td>'+(c.charterer?esc(c.charterer):'—')+'</td>':'')+'<td>'+c.start_date+'</td><td>'+(c.end_date||'ongoing')+'</td><td>'+esc(c.note||'—')+'</td><td class="hint">'+(c.created_at?new Date(c.created_at).toLocaleDateString():'—')+'</td><td>'+edit+'</td><td>'+(c.remarks?'<span title="'+String(c.remarks).replace(/</g,'&lt;').replace(/"/g,'&quot;')+'" onclick="showRemarks()" style="cursor:pointer;margin-right:8px" aria-label="View all remarks">📝</span>':'')+'<a class="rowbtn" href="#" onclick="editCharter('+c.id+');return false;">'+ICON_EDIT+'Edit</a><a class="rowbtn danger" href="#" onclick="delCharter('+c.id+');return false;">'+ICON_DEL+'Remove</a></td></tr>';});
  box.innerHTML=h+'</tbody></table>'+pg.nav;}
function showRemarks(){var esc=function(s){return String(s==null?'':s).replace(/</g,'&lt;');};
  var rows=(CHARTERS||[]).filter(function(c){return c.remarks;});
  var items=rows.length?rows.map(function(c){return '<div style="padding:11px 0;border-bottom:1px solid var(--border)"><div style="font-weight:600">'+esc(c.vessel)+' <span class="hint" style="font-weight:400">· '+(HIRELBL[c.status]||c.status)+' · '+esc(c.start_date)+'</span></div><div style="margin-top:4px;white-space:pre-wrap">'+esc(c.remarks)+'</div></div>';}).join(''):'<div class="hint" style="padding:8px 0">No remarks yet.</div>';
  var ov=document.createElement('div');ov.className='avwrap';ov.id='remModal';ov.onclick=function(e){if(e.target===ov)ov.remove();};
  ov.innerHTML='<div class="avcard"><div class="avhead"><div class="avtitle">📝 Charter remarks</div><button class="avx" onclick="document.getElementById(\'remModal\').remove()" aria-label="Close">×</button></div><div style="max-height:60vh;overflow:auto">'+items+'</div></div>';
  document.body.appendChild(ov);}
function submitCharter(){var v=$('cVessel').value,st=$('cStatus').value,ty=$('cType').value,s=$('cStart').value,e=$('cEnd').value,n=$('cNote').value,rm=($('cRemarks')?$('cRemarks').value:''),ch=($('cCharterer')?$('cCharterer').value:''),msg=$('cMsg');
  if(!v||!s){msg.style.color='#b42318';msg.textContent='Vessel and start date are required';return;}
  if(!isISODate(s)||(e&&!isISODate(e))){msg.style.color='#b42318';msg.textContent='Dates must be YYYY-MM-DD';return;}
  if(e&&e<s){msg.style.color='#b42318';msg.textContent='End date is before the start date';return;} // ISO dates compare correctly as strings
  msg.style.color='#6b7686';msg.textContent='Saving…';
  var body={vessel:v,status:st,charter_type:ty,start_date:s,end_date:e||null,charterer:ch,note:n,remarks:rm,
    speed_kn:($('cSpeed')?$('cSpeed').value:''),speed_tol_kn:($('cSpeedTol')?$('cSpeedTol').value:''), // blank/0 → null server-side; never judged against 0
    updated_by:(sessionStorage.getItem('pnlname')||sessionStorage.getItem('pnlrole')||'unknown'),updated_avatar:myAvatar()},method='POST';
  if(EDITCH){body.id=EDITCH;method='PATCH';}
  authFetch(CHARTERAPI,{method:method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
   .then(function(r){return r.json();}).then(function(d){if(d.error){msg.style.color='#b42318';msg.textContent=d.error;return;}msg.style.color='#1a7f43';msg.textContent='Saved ✓ updating dashboard…';cancelCharterEdit();loadCharters().then(load);rtPing();}).catch(function(){msg.style.color='#b42318';msg.textContent='Failed';});}
function editCharter(id){var c=CHARTERS.filter(function(x){return x.id===id;})[0];if(!c)return;EDITCH=id;$('cVessel').value=c.vessel;$('cStatus').value=c.status;$('cType').value=c.charter_type||'';setDate('cStart',c.start_date);setDate('cEnd',c.end_date);if($('cCharterer'))$('cCharterer').value=c.charterer||'';$('cNote').value=c.note||'';if($('cRemarks'))$('cRemarks').value=c.remarks||'';if($('cSpeed'))$('cSpeed').value=c.speed_kn!=null?c.speed_kn:'';if($('cSpeedTol'))$('cSpeedTol').value=c.speed_tol_kn!=null?c.speed_tol_kn:'';$('cBtn').textContent='Update period';$('cMsg').style.color='#6b7686';$('cMsg').textContent='Editing — change fields then Update';window.scrollTo({top:$('cVessel').getBoundingClientRect().top+window.scrollY-120,behavior:'smooth'});}
// .dp inputs are flatpickr-owned: writing .value alone leaves the calendar showing the old month, so route every programmatic write through here
function setDate(id,v){var el=$(id);if(!el)return;if(el._flatpickr)el._flatpickr.setDate(v||'',false);else el.value=v||'';}
// the date fields are type=text under flatpickr, so the browser no longer validates them. Real calendar date, not just the shape.
function isISODate(s){if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;var d=new Date(s+'T00:00:00Z');return !isNaN(d)&&d.toISOString().slice(0,10)===s;}
function cancelCharterEdit(){EDITCH=null;if($('cBtn'))$('cBtn').textContent='Add period';setDate('cStart','');setDate('cEnd','');if($('cCharterer'))$('cCharterer').value='';if($('cNote'))$('cNote').value='';if($('cRemarks'))$('cRemarks').value='';if($('cSpeed'))$('cSpeed').value='';if($('cSpeedTol'))$('cSpeedTol').value='';}
function delCharter(id){if(!id)return;authFetch(CHARTERAPI+'?id='+id,{method:'DELETE'}).then(function(){loadCharters().then(load);rtPing();});}
// Officer dropdown, shared by the Fix dialog and the anomaly Acknowledge row: assigned officers
// for this vessel (the usual one pre-selected) + Cadet/Admin. `lead` is the placeholder option label.
function offOpts(vessel,lead){
  var esc=function(s){return String(s==null?'':s).replace(/"/g,'&quot;');};
  var offs=Array.from(new Set(Object.values(OFFMAP||{}).filter(Boolean))).sort(),defOff=OFFMAP[vessel]||'';
  return '<option value="">'+esc(lead||'— who —')+'</option>'+offs.map(function(o){return '<option'+(o===defOff?' selected':'')+'>'+esc(o)+'</option>';}).join('')+'<option value="Cadet">Cadet</option><option value="Admin">Admin</option>';
}
function fixReport(id,rob){var r=ROWS.filter(function(x){return String(x.id)===String(id);})[0]||{rob:rob};
  var esc=function(s){return String(s==null?'':s).replace(/"/g,'&quot;');};
  // ported from boss updateJul4: attribute the correction to a named officer (assigned officers + Admin), not a generic role
  var offOpts='<option value="">— who is making this correction —</option>'+Array.from(new Set(Object.values(OFFMAP||{}).filter(Boolean))).sort().map(function(o){return '<option'+(o===(OFFMAP[r.vessel]||'')?' selected':'')+'>'+esc(o)+'</option>';}).join('')+'<option value="Cadet">Cadet</option><option value="Admin">Admin</option>';
  var ov=document.createElement('div');ov.id='fixModal';ov.style.cssText='position:fixed;inset:0;background:rgba(16,24,40,.55);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px';
  ov.onclick=function(e){if(e.target===ov)ov.remove();};
  ov.innerHTML='<div class="dlgcard">'+
    '<div class="dlghead"><div class="dlgtitle">Correct report — '+(r.vessel||'')+'</div><button class="dlgx" onclick="document.getElementById(\'fixModal\').remove()">×</button></div>'+
    '<div class="dlgsub">'+(r.report_ts?new Date(r.report_ts).toLocaleString():'')+'</div>'+
    '<label class="dlglbl">ROB (litres)</label><input id="fxRob" type="text" value="'+esc(r.rob)+'" class="dlgfld">'+
    '<label class="dlglbl">Location (as it should read)</label><input id="fxLoc" type="text" value="'+esc(r.location)+'" class="dlgfld">'+
    '<label class="dlglbl">Reported by</label><input id="fxBy" type="text" value="'+esc(r.reported_by)+'" class="dlgfld">'+
    '<label class="dlglbl">Voyage no.</label><input id="fxVoy" type="text" value="'+esc(r.voyage_no||r.voyage||'')+'" placeholder="e.g. 42" class="dlgfld">'+
    '<label class="dlglbl">Corrected by (officer) *</label><select id="fxOfficer" class="dlgfld">'+offOpts+'</select>'+
    '<div id="fxMsg" class="dlgmsg"></div>'+
    '<div class="lmacts"><button id="fxSave" class="lmbtn lmbtn-p" style="flex:1">Save correction</button><button class="lmbtn" onclick="document.getElementById(\'fixModal\').remove()">Cancel</button></div></div>';
  document.body.appendChild(ov);
  document.getElementById('fxSave').onclick=function(){
    var vv=String(document.getElementById('fxRob').value).replace(/[, ]/g,'');var m=document.getElementById('fxMsg');
    if(isNaN(+vv)||+vv<0){m.style.color='#b42318';m.textContent='Enter a valid ROB number';return;}
    var who=document.getElementById('fxOfficer').value;if(!who){m.style.color='#b42318';m.textContent='Select who is making this correction';return;}
    var body={set:'correct',id:id,rob:+vv,location:document.getElementById('fxLoc').value,reported_by:document.getElementById('fxBy').value,voyage:document.getElementById('fxVoy').value,by:who};
    m.style.color='#6b7686';m.textContent='Saving…';
    authFetch(CHARTERAPI,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d.error){m.style.color='#b42318';m.textContent=d.error;return;}ov.remove();load();}).catch(function(){m.style.color='#b42318';m.textContent='Failed';});
  };}
function highlightLog(id){if(window.showTab)showTab('log');setTimeout(function(){var tr=document.querySelector('#logTable tr[data-id="'+id+'"]');if(!tr)return;tr.scrollIntoView({behavior:'smooth',block:'center'});tr.classList.add('loghi');setTimeout(function(){tr.classList.remove('loghi');},3500);},160);}
function assignOfficer(){var v=$('oaVessel').value,o=$('oaName').value,m=$('oaMsg');if(!v){return;}m.style.color='#6b7686';m.textContent='Saving…';
  authFetch(CHARTERAPI,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({set:'officer',vessel:v,officer:o})}).then(function(r){return r.json();}).then(function(d){if(d.error){m.style.color='#b42318';m.textContent=d.error;return;}m.style.color='#1a7f43';m.textContent='Assigned ✓';$('oaName').value='';load();}).catch(function(){m.style.color='#b42318';m.textContent='Failed';});}
function avatarHue(s){var h=0;s=String(s||'');for(var i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))%360;return h;} // deterministic colour per name
function renderOfficerList(){var box=$('oaList');if(!box)return;var rows=ALLVESSELS.filter(function(v){return v.ops_officer;}).sort(function(a,b){return a.name.localeCompare(b.name);});
  if(!rows.length){box.innerHTML='<div class="hint">No officers assigned yet.</div>';return;}
  box.innerHTML='<div class="lux"><table><thead><tr><th>Vessel</th><th>Officer</th></tr></thead><tbody>'+rows.map(function(v){var o=v.ops_officer,h=avatarHue(o);
    return '<tr><td>'+esc(v.name)+'</td><td><span class="offcell"><span class="oav" style="background:linear-gradient(135deg,hsl('+h+',58%,52%),hsl('+((h+20)%360)+',56%,42%))">'+esc(initialsOf(o))+'</span>'+esc(o)+'</span></td></tr>';}).join('')+'</tbody></table></div>';}
function renderRepeatOffenders(rs){var box=$('repeatOff');if(!box)return;var ev=scanAnomalies(rs),g={}; // ported from boss updateJul1: group by vessel+flag type, show recurring flag + last seen
  ev.forEach(function(e){var k=e.v+'||'+e.t;if(!g[k])g[k]={v:e.v,t:e.t,n:0,last:0,s:e.s};g[k].n++;var ts=+new Date(e.ts);if(ts>g[k].last)g[k].last=ts;});
  var rows=Object.keys(g).map(function(k){return g[k];}).filter(function(x){return x.n>=2;}).sort(function(a,b){return b.last-a.last||b.n-a.n;});
  var maxN=rows.reduce(function(m,x){return x.n>m?x.n:m;},1),pg=pageWrap('repeat',rows,8);
  var timesCell=function(x){return '<div class="times-cell"><span class="pill '+(x.n>=4?'hot':'warn')+'">'+x.n+'×</span><span class="ar-bar" style="width:56px"><i style="width:'+Math.round(100*x.n/maxN)+'%"></i></span></div>';};
  box.innerHTML=rows.length?'<div class="lux"><table><thead><tr><th>Vessel</th><th>Recurring flag</th><th>Times</th><th>Last seen</th></tr></thead><tbody>'+pg.rows.map(function(x){return '<tr style="cursor:pointer"'+vAttr(x.v)+'><td>'+esc(x.v)+'</td><td>'+flagPill(x)+'</td><td>'+timesCell(x)+'</td><td>'+new Date(x.last).toLocaleDateString()+'</td></tr>';}).join('')+'</tbody></table></div>'+pg.nav:'<div class="hint">No repeat patterns — issues aren\'t recurring ✓</div>';}
function gpsDistBetween(v,t0,t1){var tr=GPSTRACK[v];if(!tr||tr.length<2)return null;var pts=tr.filter(function(p){return p.t>=t0&&p.t<=t1;});if(pts.length<2)return null;var m=0;for(var i=1;i<pts.length;i++)m+=hav(pts[i-1].lat,pts[i-1].lng,pts[i].lat,pts[i].lng);return m/1852;}
function renderFuelVoyage(rs){var box=$('fuelVoyage');if(!box)return; // ported: fuel per vessel per voyage + GPS distance + L/nm
  // ported from boss updateJul4: one-tap vessel focus chips above the chart
  var vq=$('voyQuick');if(vq){var vs=Array.from(new Set(ROWS.map(function(r){return r.vessel;}))).filter(Boolean).sort(),cur=fVessel.value;
    vq.innerHTML='<span class="hint" style="margin-right:2px">Vessel:</span><button class="seg'+(cur?'':' on')+'" onclick="fVessel.value=\'\';render();">All</button>'+vs.map(function(v){return '<button class="seg'+(v===cur?' on':'')+'"'+vAttr(v,{notab:1})+'><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:'+vesselColor(v)+';margin-right:6px;vertical-align:middle"></span>'+esc(v)+'</button>';}).join('');}
  var g={};rs.forEach(function(r){if(!r.voyage)return;(g[r.vessel+'|'+r.voyage]=g[r.vessel+'|'+r.voyage]||[]).push(r);});
  var rows=[];for(var k in g){var a=g[k].slice().sort(function(x,y){return new Date(x.report_ts)-new Date(y.report_ts);});var cons=0;for(var i=1;i<a.length;i++){var dr=a[i-1].rob-a[i].rob;if(dr>0)cons+=dr;}
    var dist=gpsDistBetween(a[0].vessel,+new Date(a[0].report_ts),+new Date(a[a.length-1].report_ts));
    rows.push({v:a[0].vessel,voy:a[0].voyage,cons:Math.round(cons),dist:dist,lpn:(dist&&cons)?+(cons/dist).toFixed(1):null});}
  rows=rows.filter(function(r){return r.cons>0;}).sort(function(a,b){return b.cons-a.cons;});
  box.innerHTML=rows.length?'<table><thead><tr><th>Vessel</th><th>Voyage</th><th>Fuel (L)</th><th>Distance (nm)</th><th>L/nm</th></tr></thead><tbody>'+rows.map(function(r){return '<tr'+vAttr(r.v,{notab:1})+'><td><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:'+vesselColor(r.v)+';margin-right:7px;vertical-align:middle"></span>'+esc(r.v)+'</td><td>'+esc(r.voy)+'</td><td>'+lit(r.cons)+'</td><td>'+(r.dist?Math.round(r.dist):'—')+'</td><td>'+(r.lpn!=null?r.lpn:'—')+'</td></tr>';}).join('')+'</tbody></table>':'<div class="hint">No voyage data (reports need a voyage number).</div>';
  var cv=$('voyBar');if(cv&&window.Chart){var _lim=window.matchMedia&&window.matchMedia('(max-width:640px)').matches?10:24; // 24 bars smear into an unreadable axis on a phone — show the top 10 voyages there
    var arr=rows.slice(0,_lim),oneV=(new Set(arr.map(function(x){return x.v;}))).size<=1; // ported: bar chart of top voyages by fuel
    var labels=arr.map(function(x){return oneV?('Voy '+x.voy):(x.v+' · '+x.voy);}),data=arr.map(function(x){return x.cons;});
    if(window.VOYBAR)window.VOYBAR.destroy();
    var vcol=arr.map(function(x){return vesselColor(x.v);});
    function _vg(ctx){var base=vcol[ctx.dataIndex]||'#0071e3',a=ctx.chart.chartArea;if(!a)return base;var g=ctx.chart.ctx.createLinearGradient(0,a.bottom,0,a.top);g.addColorStop(0,base);g.addColorStop(1,shade(base,34));return g;}
    try{window.VOYBAR=new Chart(cv,{type:'bar',data:{labels:labels,datasets:[{label:'Fuel used (L)',data:data,backgroundColor:_vg,hoverBackgroundColor:function(ctx){return shade(vcol[ctx.dataIndex]||'#0071e3',-14);},borderRadius:7,borderSkipped:false,maxBarThickness:34}]},options:{responsive:true,maintainAspectRatio:false,layout:{padding:{top:20}},onClick:function(e,els){if(els.length){var xx=arr[els[0].index];if(xx){fVessel.value=xx.v;setTimeout(render,0);}}},plugins:{legend:{display:false},tooltip:{padding:10,displayColors:false,callbacks:{title:function(items){return arr[items[0].dataIndex].v;},label:function(c){var xx=arr[c.dataIndex];return ' '+lit(c.parsed.y)+' L'+(xx&&xx.voy?'  ·  Voy '+xx.voy:'');}}}},scales:{y:{border:{display:false},grid:{color:'rgba(120,130,150,.12)'},ticks:{callback:function(v){return (v/1000)+'k';},font:{size:11}}},x:{border:{display:false},grid:{display:false},ticks:{maxRotation:60,autoSkip:false,font:{size:10}}}}},plugins:[_barShadow,_barLabels(data)]});}catch(e){}}}
function renderCompliance(rs){var box=$('compliance');if(!box)return;var g=byVessel(rs),now=Date.now(),H=36e5,rows=[]; // ported from boss updateJul1: hours-since-last + usual gap + status
  for(var v in g){var a=g[v];if(!a.length)continue;var last=a[a.length-1];var hrs=(now-+new Date(last.report_ts))/H;
    var gaps=[];for(var i=1;i<a.length;i++){var d=(new Date(a[i].report_ts)-new Date(a[i-1].report_ts))/H;if(d>0&&d<72)gaps.push(d);}gaps.sort(function(x,y){return x-y;});var med=gaps.length?gaps[Math.floor(gaps.length/2)]:null;
    rows.push({v:v,hrs:hrs,med:med,last:last.report_ts,off:OFFMAP[v]||'—'});}
  rows.sort(function(a,b){return b.hrs-a.hrs;});
  if(!rows.length){box.innerHTML='<div class="hint">No data.</div>';return;}var pg={rows:rows,nav:''}; // ponytail: no pagination — small list, show all
  box.innerHTML='<table><thead><tr><th>Vessel</th><th>Officer</th><th>Last report</th><th>Since</th><th>Usual gap</th><th>Status</th></tr></thead><tbody>'+pg.rows.map(function(r){return '<tr style="cursor:pointer"'+vAttr(r.v)+'><td>'+esc(r.v)+'</td><td>'+esc(r.off)+'</td><td>'+new Date(r.last).toLocaleString()+'</td><td>'+Math.round(r.hrs)+'h ago</td><td>'+(r.med!=null?'~'+Math.round(r.med)+'h':'—')+'</td><td>'+compStat(r.hrs,r.med)+'</td></tr>';}).join('')+'</tbody></table>'+pg.nav;}
// Late/Silent are now relative to how often THIS vessel normally reports — a 4h-cadence vessel silent for 20h was "On Track" under the old flat 14/24/48h.
// base is clamped so a chatty vessel doesn't flag after 3h and a weekly one doesn't stay green for a week; the absolute floors keep the fleet-wide meaning (>48h silent is red no matter the cadence).
function compBands(med){var base=Math.min(24,Math.max(4,med||12));
  return {base:base,late:Math.max(1.5*base,12),silent:Math.max(3*base,24),crit:Math.max(6*base,48)};}
function compStat(h,med){var b=compBands(med),t=' title="usual gap ~'+Math.round(b.base)+'h · late >'+Math.round(b.late)+'h · silent >'+Math.round(b.silent)+'h"';
  return h>b.crit?'<span class="pill hot"'+t+'>Silent '+Math.round(h)+'h</span>':h>b.silent?'<span class="pill mid"'+t+'>Silent '+Math.round(h)+'h</span>':h>b.late?'<span class="pill warn"'+t+'>Late '+Math.round(h)+'h</span>':'<span class="pill ok"'+t+'>On Track</span>';}
function renderAnomTrend(rs){var box=$('anomTrend');if(!box)return;var ev=scanAnomalies(rs),now=Date.now(),D=864e5,by={}; // ported from boss updateJul1: 7d/30d + 30-day heatmap + trend
  ev.forEach(function(e){var v=e.v;if(!by[v])by[v]={d7:0,d30:0,prev7:0,days:{}};var age=(now-+new Date(e.ts))/D;if(age<=7)by[v].d7++;if(age<=30)by[v].d30++;if(age>7&&age<=14)by[v].prev7++;var dk=Math.floor(age);if(dk>=0&&dk<=29)by[v].days[dk]=(by[v].days[dk]||0)+1;});
  var vs=Array.from(new Set(rs.map(function(r){return r.vessel;})));
  var rows=vs.map(function(v){var b=by[v]||{d7:0,d30:0,prev7:0,days:{}};return {v:v,off:OFFMAP[v]||'—',d7:b.d7,d30:b.d30,trend:b.d7-b.prev7,days:b.days};}).sort(function(a,b){return b.d7-a.d7||b.d30-a.d30;});
  var strip=function(days){var s='';for(var i=29;i>=0;i--){var c=days[i]||0,lv=c===0?0:c===1?1:c<=2?2:3;s+='<i class="hc hc'+lv+'" title="'+c+' flag(s)"></i>';}return s;}; // theme-aware cells: empty recedes, warm ramp for severity
  var row=function(x){var ar=x.trend<0?'<span class="tchip down">▼ Improving</span>':x.trend>0?'<span class="tchip up">▲ Worsening</span>':'<span class="tchip flat">— Flat</span>';return '<tr style="cursor:pointer"'+vAttr(x.v)+'><td>'+esc(x.v)+'</td><td>'+esc(x.off)+'</td><td style="white-space:nowrap">'+strip(x.days)+'</td><td style="text-align:center"><b>'+x.d7+'</b></td><td style="text-align:center">'+x.d30+'</td><td>'+ar+'</td></tr>';};
  box.innerHTML='<table><thead><tr><th>Vessel</th><th>Officer</th><th>Last 30 days (older → newer)</th><th>7d</th><th>30d</th><th>Trend</th></tr></thead><tbody>'+rows.map(row).join('')+'</tbody></table>';}
function renderFleetHealth(rs){var box=$('fleetHealth');if(!box)return;var ev=scanAnomalies(rs),now=Date.now(),D=864e5; // ported from boss updateJul1: open flags now vs last week + % handled
  var corr={};rs.forEach(function(r){if(r.id!=null)corr[String(r.id)]=!!r.corrected_by;});
  var openNow=0,handled=0,tot=ev.length,wk=0,prev=0;
  ev.forEach(function(e){var c=corr[String(e.id)];if(c)handled++;else openNow++;var age=(now-+new Date(e.ts))/D;if(age<=7)wk++;else if(age<=14)prev++;});
  var pct=tot?Math.round(100*handled/tot):0;var dlt=wk-prev,arrow=dlt<0?'<span style="color:#1a7f43">▼ '+(-dlt)+' fewer</span>':dlt>0?'<span style="color:#b42318">▲ '+dlt+' more</span>':'<span class="hint">flat</span>';
  var card=function(lbl,val,sub){return '<div class="card" style="flex:1;min-width:150px"><div style="font-size:10.5px;font-weight:600;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)">'+lbl+'</div><div style="font-size:30px;font-weight:700;letter-spacing:-.02em;margin-top:6px;font-variant-numeric:tabular-nums">'+val+'</div><div style="font-size:12px;margin-top:4px">'+(sub||'')+'</div></div>';};
  box.innerHTML='<div style="display:flex;gap:16px;flex-wrap:wrap">'+card('Open flags now',openNow,openNow===0?'<span style="color:#1a7f43">all handled ✓</span>':'<span style="color:#b42318">need action</span>')+card('Flags this week',wk,arrow+' vs last week')+card('% handled',pct+'%',handled+' of '+tot+' flags')+'</div>';}
function renderOfficer(rs,S){var box=$('offScore');if(!box)return;var ev=scanAnomalies(rs),by={}; // ported from boss updateJul1: open flags + avg response; ungated so KPI tab shows it
  function rec(o){o=o||'Unassigned';return by[o]||(by[o]={v:{},anom:0,open:0,respSum:0,respN:0,idleW:0,cons:0,off:0});}
  var rowById={};rs.forEach(function(r){if(r.id!=null)rowById[String(r.id)]=r;});
  S.forEach(function(x){var d=rec(OFFMAP[x.vessel]);d.v[x.vessel]=1;d.idleW+=x.consumed*x.idlePct/100;d.cons+=x.consumed;d.off+=x.offhire;});
  ev.forEach(function(e){var d=rec(OFFMAP[e.v]);d.anom++;var rr=rowById[String(e.id)];if(rr&&rr.corrected_by&&rr.corrected_at&&rr.created_at){var hrs=(new Date(rr.corrected_at)-new Date(rr.created_at))/36e5;if(hrs>=0&&hrs<1440){d.respSum+=hrs;d.respN++;}}else d.open++;});
  var rows=Object.keys(by).map(function(o){var d=by[o];return {o:o,n:Object.keys(d.v).length,a:d.anom,open:d.open,resp:d.respN?d.respSum/d.respN:null,i:d.cons?Math.round(100*d.idleW/d.cons):0,off:d.off};});
  rows.sort(function(a,b){return b.open-a.open||b.a-a.a;});
  var light=function(n){var c=n===0?'#1a7f43':n<=2?'#b54708':'#b42318';return '<span class="scoredot" style="background:'+c+'"></span><span style="color:'+c+';font-weight:600">'+n+'</span>';};
  var fmtH=function(h){return h==null?'—':h<48?Math.round(h)+'h':(h/24).toFixed(1)+'d';};
  box.innerHTML=rows.length?'<div class="lux"><table><thead><tr><th>Officer</th><th>Vessels</th><th>Open flags (need action)</th><th>Avg response</th><th>Total flags</th><th>Idle burn</th><th>Off-hire burn</th></tr></thead><tbody>'+rows.map(function(r){return '<tr><td>'+esc(r.o)+'</td><td>'+r.n+'</td><td>'+light(r.open)+'</td><td>'+fmtH(r.resp)+'</td><td>'+r.a+'</td><td style="color:'+idleColor({idlePct:r.i})+';font-weight:600">'+r.i+'%</td><td>'+lit(r.off)+' L</td></tr>';}).join('')+'</tbody></table></div>':'<div class="hint">No data.</div>';}
// Field names as ops says them, and how each value should read in the before→after cell.
var EDITLBL={rob:'ROB',location:'Location',reported_by:'Reported by',voyage:'Voyage',handled_note:'Note'};
// A blank before-value must read "(empty)", not "—", or it looks like the field is unknown rather
// than deliberately filled in. Numbers go through lit() so 24414 reads 24,414 like everywhere else.
function editVal(field,v){
  if(v===null||v===undefined||v==='')return '(empty)';
  if(field==='rob'){var n=Number(v);return isNaN(n)?String(v):lit(n)+' L';}
  return String(v);
}
// One line per changed field: "ROB  24,414 L → 24,441 L". Returns [] when nothing changed, so a
// malformed entry renders as nothing rather than an empty box with a stray arrow.
function editLines(changes){
  if(!changes||typeof changes!=='object')return [];
  return Object.keys(changes).map(function(k){
    var c=changes[k]||{};
    return {field:EDITLBL[k]||k,from:editVal(k,c.from),to:editVal(k,c.to)};
  });
}
var EDITS=[];
function loadEdits(){
  if(!IS_ADMIN)return Promise.resolve();
  return authFetch(CHARTERAPI+'?edits=1').then(function(r){return r.ok?r.json():[];})
    .then(function(d){EDITS=Array.isArray(d)?d:[];}).catch(function(){EDITS=[];});
}
function renderEditMonitor(){if(!IS_ADMIN)return;var box=$('editMonitor');if(!box)return;
  if(!EDITS.length){box.innerHTML='<div class="hint">No corrections recorded yet. Edits made from “Fix this report” appear here with their before and after values.</div>';return;}
  box.innerHTML='<div class="lux"><table><thead><tr><th>Vessel</th><th>Signed in as</th><th>Attributed to</th><th>When</th><th>What changed</th></tr></thead><tbody>'+
    EDITS.map(function(e){
      var act=e.actor_email||'—',att=e.attributed_to||'',h=avatarHue(att||act);
      // The account that made the edit is the fact; the officer named in the dialog is a claim.
      // Showing them side by side is the point — a mismatch is exactly what an audit is for.
      var mismatch=att&&act!=='—'&&act.toLowerCase().indexOf(String(att).toLowerCase().split(' ')[0].toLowerCase())<0;
      var lines=editLines(e.changes).map(function(l){
        return '<div class="edchg"><span class="edf">'+esc(l.field)+'</span><span class="edfrom">'+esc(l.from)+'</span><span class="edarr">→</span><span class="edto">'+esc(l.to)+'</span></div>';
      }).join('')||'<span class="hint">—</span>';
      return '<tr'+vAttr(e.vessel||'',{notab:1})+'><td>'+esc(e.vessel||'—')+'</td>'
        +'<td><span class="offcell"><span class="oav" style="background:linear-gradient(135deg,hsl('+h+',58%,52%),hsl('+((h+20)%360)+',56%,42%))">'+esc(initialsOf(att||act))+'</span>'+esc(act)+'</span>'+(e.actor_role?' <span class="hint">'+esc(e.actor_role)+'</span>':'')+'</td>'
        +'<td>'+(att?esc(att)+(mismatch?' <span class="edwarn" title="The officer named in the dialog does not match the signed-in account. Not necessarily wrong — shared machines are common — but it is worth knowing.">≠</span>':''):'<span class="hint">—</span>')+'</td>'
        +'<td>'+(e.edited_at?new Date(e.edited_at).toLocaleString():'—')+'</td>'
        +'<td>'+lines+'</td></tr>';
    }).join('')+'</tbody></table></div>';}
function toggleTheme(){setTheme(document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark');}
function setTheme(t){document.documentElement.setAttribute('data-theme',t);try{localStorage.setItem('pnltheme',t);}catch(e){}syncThemeSeg();
  _vcMap=null;
  // Charts hold baked-in hex, so they need a repaint on the flip. ponytail: keep that full render() OFF
  // the critical path — running it synchronously here blocked the View-Transition snapshot and stuttered
  // the wipe (the "heavy" feel). requestIdleCallback repaints once the flip settles, so the toggle is instant.
  // Upgrade path: drive chart colors from CSS vars and this repaint-on-flip disappears entirely.
  (window.requestIdleCallback||function(f){return setTimeout(f,200);})(function(){try{if(typeof ROWS!=='undefined'&&ROWS.length)render();}catch(e){}},{timeout:1500});} // icon swap handled by CSS [data-theme]
function syncThemeSeg(){var cur=document.documentElement.getAttribute('data-theme')==='dark'?'dark':'light';document.querySelectorAll('.sbtheme .thopt').forEach(function(b){b.classList.toggle('on',b.dataset.th===cur);});}
function enableDrag(){var panels=[].slice.call(document.querySelectorAll('#app .panel'));if(!panels.length)return;var app=panels[0].parentNode;
  panels.forEach(function(p){if(!p.dataset.k){var h=p.querySelector('h2');p.dataset.k=((h?h.textContent.trim().slice(0,32):'p'+Math.random())).replace(/[^A-Za-z0-9]+/g,'_');}});
  try{var ord=JSON.parse(localStorage.getItem('panelOrder')||'[]');ord.forEach(function(k){var el=app.querySelector('.panel[data-k="'+k+'"]');if(el)app.appendChild(el);});}catch(e){}
  panels.forEach(function(p){var h=p.querySelector('h2');if(h){h.style.cursor='move';h.title='Drag to rearrange';h.onmousedown=function(){p.setAttribute('draggable','true');};}
    p.onmouseup=function(){p.removeAttribute('draggable');};
    p.ondragstart=function(e){if(p.getAttribute('draggable')!=='true'){e.preventDefault();return;}p.classList.add('dragging');e.dataTransfer.effectAllowed='move';try{e.dataTransfer.setData('text','x');}catch(_){}};
    p.ondragend=function(){p.classList.remove('dragging');p.removeAttribute('draggable');var ks=[].slice.call(app.children).filter(function(x){return x.classList&&x.classList.contains('panel');}).map(function(x){return x.dataset.k;});try{localStorage.setItem('panelOrder',JSON.stringify(ks));}catch(_){}};});
  app.addEventListener('dragover',function(e){var dr=app.querySelector('.panel.dragging');if(!dr)return;e.preventDefault();var els=[].slice.call(app.querySelectorAll('.panel:not(.dragging)')),after=null,closest=-Infinity;els.forEach(function(el){var b=el.getBoundingClientRect(),off=e.clientY-b.top-b.height/2;if(off<0&&off>closest){closest=off;after=el;}});if(after==null)app.appendChild(dr);else app.insertBefore(dr,after);});}
function buildCockpit(){var first=document.querySelector('#app .panel');if(!first||document.getElementById('cockpitTabs'))return;var app=first.parentNode;
  function tabOf(t){t=(t||'').toLowerCase();
    if(t.indexOf('needs attention')>=0)return 'always';
    if(t.indexOf('charter / hire')>=0||t.indexOf('price book')>=0)return 'admin';
    if(t.indexOf('rob trend')>=0||t.indexOf('sounding')>=0||t.indexOf('gantt')>=0||t.indexOf('hire timeline')>=0||t.indexOf('off-hire')>=0||t.indexOf('no charter')>=0)return 'vessel';
    return 'overview';}
  [].slice.call(app.querySelectorAll('.panel')).forEach(function(p){if(p.dataset.tab)return;var h=p.querySelector('h2');p.dataset.tab=tabOf(h?h.textContent:'');});
  var mapEl=document.getElementById('map'),fleetEl=document.getElementById('tFleet');
  var mapPanel=mapEl?mapEl.closest('.panel'):null,fleetPanel=fleetEl?fleetEl.closest('.panel'):null;
  if(mapPanel&&fleetPanel){mapPanel.id='mapPanel';fleetPanel.id='fleetPanel';
    mapPanel.dataset.tab='mapall'; // shows on BOTH overview (bottom, under Today's brief) and its own Map tab — see showTab
    var row=document.createElement('div');row.id='ovRow';row.className='ovrow';
    fleetPanel.parentNode.insertBefore(row,fleetPanel);row.appendChild(fleetPanel);
    var mh=mapPanel.querySelector('h2');if(mh){var b=document.createElement('button');b.className='seg';b.style.cssText='margin-left:auto';b.textContent='⤢ Expand';b.onclick=function(e){e.stopPropagation();mapPanel.classList.toggle('mapPanelBig');b.textContent=mapPanel.classList.contains('mapPanelBig')?'× Close':'⤢ Expand';setTimeout(function(){try{MAP.invalidateSize();}catch(_){}},80);};mh.appendChild(b);}}
  var tabs=[['overview','overview-icon','Overview'],['map','map-icon','Map'],['vessel','ship-icon','Vessel'],['voyage','fuel-icon','Voyages'],['kpi','kpi-icon','KPI'],['analytics','analytics-icon','Analytics'],['log','log-icon','Log'],['admin','admin-icon','Admin']];
  var nav=document.createElement('div');nav.id='cockpitTabs';
  // perf: static 2KB transparent PNG posters as tab icons (was 9.2MB of gifs on every load). The animated gif is fetched only on hover — mobile/tablet never download it.
  nav.innerHTML='<button class="sbtoggle" onclick="toggleSidebar()" aria-label="Collapse sidebar" title="Collapse">‹</button>'+
    '<div class="sbtheme"><button class="thopt" data-th="light" onclick="setTheme(\'light\')"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/></svg>Light</button><button class="thopt" data-th="dark" onclick="setTheme(\'dark\')"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/></svg>Dark</button></div>'+
    tabs.map(function(t){return '<button class="ctab" data-t="'+t[0]+'" onclick="showTab(\''+t[0]+'\')" title="'+t[2]+'"><span class="ti"><img src="asset/'+t[1]+'.png" alt="" width="20" height="20"></span><span class="tl">'+t[2]+'</span></button>';}).join('');
  try{if(localStorage.getItem('sbcol'))document.body.classList.add('sbcol');}catch(e){}
  // updates + log out live in the sidebar foot (desktop rail). on mobile the foot is hidden in the 3-tab dock and revealed inside the "More" sheet.
  // minimap: fleet preview shown only in the collapsed rail (CSS-gated). click → expand + open Map tab.
  var mini=document.createElement('div');mini.id='miniMap';mini.title='Open map';
  mini.onclick=function(){document.body.classList.remove('sbcol');try{localStorage.setItem('sbcol','');}catch(e){}var b=document.querySelector('#cockpitTabs .ctab[data-t="map"]');if(b)b.click();}; // click the tab button so it routes per role (showTab / showCadetTab)
  nav.appendChild(mini);
  var foot=document.createElement('div');foot.className='sbfoot';
  [document.querySelector('#app h1 button[onclick*="openUpdates"]'),document.querySelector('#app h1 button[onclick*="logout"]')].forEach(function(n){if(n)foot.appendChild(n);});
  nav.appendChild(foot);syncThemeSeg();
  var anchor=document.getElementById('ovRow')||fleetPanel||first;anchor.parentNode.insertBefore(nav,anchor);
  function ordP(p){if(p.id==='ovRow')return 1;var h2=p.querySelector('h2'),h=(h2?h2.textContent:'').toLowerCase();
    if(p.classList.contains('attn')&&h.indexOf('needs attention')>=0)return 0;
    if(h.indexOf('anomaly watch')>=0)return 0.5;
    if(p.querySelector('#drillTitle'))return 21;
    if(h.indexOf('record actual sounding')>=0)return 22;
    if(h.indexOf('off-hire / drydock burn')>=0)return 23;
    if(h.indexOf('hire timeline')>=0)return 24;
    if(h.indexOf('— fleet')>=0)return 25;
    if(h.indexOf('fuel consumed per vessel')>=0)return 10;
    if(h.indexOf('rob & endurance')>=0)return 11;
    if(h.indexOf('cost & idle')>=0)return 12;
    if(h.indexOf('burn rate')>=0)return 13;
    if(h.indexOf('report log')>=0)return 30;
    if(h.indexOf('charter / hire')>=0)return 40;
    if(h.indexOf('fuel price book')>=0)return 41;
    return 15;}
  var items=[].slice.call(app.children).filter(function(x){return (x.classList&&x.classList.contains('panel'))||x.id==='ovRow';});
  items.sort(function(a,b){return ordP(a)-ordP(b);});items.forEach(function(x){app.appendChild(x);});
  var eb=document.getElementById('errbox');if(eb)app.appendChild(eb);
  if(items[0])app.insertBefore(nav,items[0]);
  showTab('overview');enablePanelDrag();renderMiniMap();}
// tab icons are static 2KB transparent PNG posters (dark theme inverts via CSS). ponytail: dropped the 9.3MB animated gifs + hover swap — dead weight on every Netlify deploy for a barely-visible desktop-only effect.
function toggleSidebar(){var c=document.body.classList.toggle('sbcol');try{localStorage.setItem('sbcol',c?'1':'');}catch(e){}setTimeout(function(){try{if(MAP)MAP.invalidateSize();if(c)renderMiniMap();}catch(_){}},220);}
function showTab(name){document.body.classList.remove('navopen');if(sessionStorage.getItem('pnlrole')==='cadet'){cadetMode();return;}window._tab=name;
  var ts=document.querySelectorAll('#cockpitTabs .ctab');for(var i=0;i<ts.length;i++)ts[i].classList.toggle('on',ts[i].dataset.t===name);
  var ps=document.querySelectorAll('#app .panel');for(var j=0;j<ps.length;j++){var p=ps[j];p.style.display=(p.dataset.tab===name||(p.dataset.tab==='always'&&(name==='overview'||name==='vessel'))||(p.dataset.tab==='mapall'&&(name==='overview'||name==='map')))?'':'none';}
  var ov=document.getElementById('ovRow');if(ov)ov.style.display=(name==='overview')?'flex':'none';try{window.scrollTo(0,0);}catch(e){}
  setTimeout(function(){try{if(name==='overview'){if(BAR)BAR.resize();if(MAP){MAP.invalidateSize();if(window._gps)renderMap(window._gps,true);}}if(name==='map'){if(MAP){MAP.invalidateSize();if(window._gps)renderMap(window._gps,true);}}if(name==='vessel'){if(LINE)LINE.resize();if(window.BAR2)window.BAR2.resize();renderGantt();}}catch(e){}},70);}
function enablePanelDrag(){var first=document.querySelector('#app .panel');if(!first)return;var app=first.parentNode;
  function kids(){return [].slice.call(app.children).filter(function(x){return x.classList&&x.classList.contains('panel');});}
  kids().forEach(function(p){if(!p.dataset.k){var h=p.querySelector('h2');p.dataset.k=((h?h.textContent.trim().slice(0,32):'p'+Math.random())).replace(/[^A-Za-z0-9]+/g,'_');}});
  try{var ord=JSON.parse(localStorage.getItem('panelOrder2')||'[]');ord.forEach(function(k){var el=app.querySelector(':scope > .panel[data-k="'+k+'"]');if(el)app.appendChild(el);});}catch(e){}
  kids().forEach(function(p){var h=p.querySelector('h2');if(h){h.style.cursor='move';h.title='Drag to rearrange';h.onmousedown=function(){p.setAttribute('draggable','true');};}
    p.onmouseup=function(){p.removeAttribute('draggable');};
    p.ondragstart=function(e){if(p.getAttribute('draggable')!=='true'){e.preventDefault();return;}p.classList.add('dragging');try{e.dataTransfer.setData('text','x');}catch(_){}};
    p.ondragend=function(){p.classList.remove('dragging');p.removeAttribute('draggable');try{localStorage.setItem('panelOrder2',JSON.stringify(kids().map(function(x){return x.dataset.k;})));}catch(_){}};});
  if(!app._dw){app._dw=true;app.addEventListener('dragover',function(e){var dr=app.querySelector(':scope > .panel.dragging');if(!dr)return;e.preventDefault();var els=kids().filter(function(x){return x!==dr&&x.style.display!=='none';}),after=null,closest=-Infinity;els.forEach(function(el){var b=el.getBoundingClientRect(),off=e.clientY-b.top-b.height/2;if(off<0&&off>closest){closest=off;after=el;}});if(after==null)app.appendChild(dr);else app.insertBefore(dr,after);});}}
function renderPrices(rows){var box=$('priceHist');if(!box)return;if(!rows||!rows.length){box.innerHTML='<div class="note">No price points yet.</div>';return;}
  var h='<table><thead><tr><th>Fuel</th><th>Price/L</th><th>Effective from</th><th>Source</th><th></th></tr></thead><tbody>';
  rows.forEach(function(p){h+='<tr><td>'+p.fuel_type+'</td><td>₱'+(+p.price).toLocaleString('en-PH',{minimumFractionDigits:2})+'</td><td>'+p.effective_from+'</td><td>'+(p.source||'—')+(p.note?' · '+p.note:'')+'</td><td>'+(p.source==='baseline'?'':'<a href="#" data-id="'+p.id+'" onclick="delPrice(this.getAttribute(\'data-id\'));return false;" style="color:#b42318">remove</a>')+'</td></tr>';});
  box.innerHTML=h+'</tbody></table>';}
function submitPrice(){var ft=$('pFuel').value,price=$('pPrice').value,from=$('pFrom').value,src=$('pSrc').value,msg=$('pMsg');
  if(!price||!from){msg.style.color='#b42318';msg.textContent='Price and effective date are required';return;}
  if(!isISODate(from)){msg.style.color='#b42318';msg.textContent='Effective date must be YYYY-MM-DD';return;}
  if(!(+price>0)){msg.style.color='#b42318';msg.textContent='Price must be a positive number';return;} // a stray "-" or "abc" silently became NaN/negative and skewed every cost figure
  msg.style.color='#6b7686';msg.textContent='Saving…';
  authFetch(PRICEAPI,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fuel_type:ft,price:+price,effective_from:from,source:src||'manual'})})
   .then(function(r){return r.json();}).then(function(d){if(d.error){msg.style.color='#b42318';msg.textContent=d.error;return;}msg.style.color='#1a7f43';msg.textContent='Added ✓ recalculating costs…';$('pPrice').value='';$('pSrc').value='';loadPrices();load();}).catch(function(){msg.style.color='#b42318';msg.textContent='Failed';});}
function delPrice(id){if(!id)return;authFetch(PRICEAPI+'?id='+encodeURIComponent(id),{method:'DELETE'}).then(function(){loadPrices();load();});}
// Refresh = "show me everything, now". Clicking a Fleet/chart row sets the global Vessel filter, so without this
// the button re-fetches and still paints one vessel. The realtime auto-reload deliberately does NOT clear (you'd
// lose your place mid-look) — that split is the whole point of fillSel keeping the pick.
function refresh(){const b=$('refreshBtn');if(b){b.textContent='Refreshing…';b.disabled=true;}
  if($('fVessel'))$('fVessel').value='';if($('fCompany'))$('fCompany').value='';_pg={};
  Promise.resolve(load()).finally(function(){if(b){b.textContent='↻ Refresh';b.disabled=false;}});}
function submitSounding(){var v=$('sVessel').value,when=$('sWhen').value,rob=$('sRob').value,by=$('sBy').value,fuel=$('sFuel').value,msg=$('sMsg');
  if(!v||!when||!rob){msg.style.color='#b42318';msg.textContent='Vessel, date and ROB are required';return;}
  msg.style.color='#6b7686';msg.textContent='Saving…';
  authFetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({vessel:v,sounded_at:new Date(when).toISOString(),fuel_type:fuel,sounded_rob:+rob,sounded_by:by||null})})
  .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});})
  .then(function(res){if(res.ok){msg.style.color='#1a7f43';msg.textContent='✓ Sounding logged';$('sRob').value='';$('sBy').value='';loadSoundings().then(function(){if(fVessel.value)drill();});}else{msg.style.color='#b42318';msg.textContent='Error: '+((res.j&&res.j.error)||'failed');}})
  .catch(function(e){msg.style.color='#b42318';msg.textContent='Error: '+e.message;});}
function loadSoundings(){return authFetch(API+'?soundings=1').then(function(r){return r.json();}).then(function(d){SOUND=Array.isArray(d)?d:[];}).catch(function(){SOUND=[];});}
// ponytail: removed a duplicate logout() that was shadowed by the real one near the bottom of the file
var SVG_EYESLASH='<svg class="ic" viewBox="0 0 640 640"><path d="M73 39.1C63.6 29.7 48.4 29.7 39.1 39.1C29.8 48.5 29.7 63.7 39 73.1L567 601.1C576.4 610.5 591.6 610.5 600.9 601.1C610.2 591.7 610.3 576.5 600.9 567.2L504.5 470.8C507.2 468.4 509.9 466 512.5 463.6C559.3 420.1 590.6 368.2 605.5 332.5C608.8 324.6 608.8 315.8 605.5 307.9C590.6 272.2 559.3 220.2 512.5 176.8C465.4 133.1 400.7 96.2 319.9 96.2C263.1 96.2 214.3 114.4 173.9 140.4L73 39.1zM208.9 175.1C241 156.2 278.1 144 320 144C385.2 144 438.8 173.6 479.9 211.7C518.4 247.4 545 290 558.5 320C544.9 350 518.3 392.5 479.9 428.3C476.8 431.1 473.7 433.9 470.5 436.7L425.8 392C439.8 371.5 448 346.7 448 320C448 249.3 390.7 192 320 192C293.3 192 268.5 200.2 248 214.2L208.9 175.1zM390.9 357.1L282.9 249.1C294 243.3 306.6 240 320 240C364.2 240 400 275.8 400 320C400 333.4 396.7 346 390.9 357.1zM135.4 237.2L101.4 203.2C68.8 240 46.4 279 34.5 307.7C31.2 315.6 31.2 324.4 34.5 332.3C49.4 368 80.7 420 127.5 463.4C174.6 507.1 239.3 544 320.1 544C357.4 544 391.3 536.1 421.6 523.4L384.2 486C364.2 492.4 342.8 496 320 496C254.8 496 201.2 466.4 160.1 428.3C121.6 392.6 95 350 81.5 320C91.9 296.9 110.1 266.4 135.5 237.2z"/></svg>';
var SVG_EYE='<svg class="ic" viewBox="0 0 640 640"><path d="M320 144C254.8 144 201.2 173.6 160.1 211.7C121.6 247.5 95 290 81.4 320C95 350 121.6 392.5 160.1 428.3C201.2 466.4 254.8 496 320 496C385.2 496 438.8 466.4 479.9 428.3C518.4 392.5 545 350 558.6 320C545 290 518.4 247.5 479.9 211.7C438.8 173.6 385.2 144 320 144zM127.4 176.6C174.5 132.8 239.2 96 320 96C400.8 96 465.5 132.8 512.6 176.6C559.4 220.1 590.7 272 605.6 307.7C608.9 315.6 608.9 324.4 605.6 332.3C590.7 368 559.4 420 512.6 463.4C465.5 507.1 400.8 544 320 544C239.2 544 174.5 507.2 127.4 463.4C80.6 419.9 49.3 368 34.4 332.3C31.1 324.4 31.1 315.6 34.4 307.7C49.3 272 80.6 220 127.4 176.6zM320 400C364.2 400 400 364.2 400 320C400 290.4 383.9 264.5 360 250.7C358.6 310.4 310.4 358.6 250.7 360C264.5 383.9 290.4 400 320 400z"/></svg>';
function togglePw(){var pw=$('pw'),b=$('pwEye'),show=pw.type==='password';pw.type=show?'text':'password';b.innerHTML=show?SVG_EYESLASH:SVG_EYE;b.setAttribute('aria-label',show?'Hide password':'Show password');pw.focus();}
function togglePwIn(btn){var inp=btn.parentNode.querySelector('input'),show=inp.type==='password';inp.type=show?'text':'password';btn.innerHTML=show?SVG_EYESLASH:SVG_EYE;btn.setAttribute('aria-label',show?'Hide password':'Show password');inp.focus();}
// ponytail: removed the local "change password" modal — it mutated the dead shared gate password. Password changes now go through Supabase (forgotPw email reset).
function pwStrength(pw){var s=0;if(pw.length>=8)s++;if(/[a-z]/.test(pw)&&/[A-Z]/.test(pw))s++;if(/\d/.test(pw))s++;if(/[^A-Za-z0-9]/.test(pw))s++;
  return {score:s,label:pw?['Very weak','Weak','Fair','Good','Strong'][s]:'',color:['#b42318','#b42318','#b25e09','#1a7f43','#1a7f43'][s]};}
function caStrength(){var pw=$('caPass').value,r=pwStrength(pw),bar=$('caBar'),lab=$('caBarLab');
  bar.style.width=(r.score*25)+'%';bar.style.background=r.color;lab.textContent=r.label;lab.style.color=r.color;
  var reqs=[['At least 8 characters',pw.length>=8],['Upper & lower case letters',/[a-z]/.test(pw)&&/[A-Z]/.test(pw)],['A number (0-9)',/\d/.test(pw)],['A special character (!@#$…)',/[^A-Za-z0-9]/.test(pw)]];
  var box=$('caReqs');if(box)box.innerHTML=reqs.map(function(x){return '<li style="color:'+(x[1]?'#1a7f43':'var(--muted)')+';list-style:none">'+(x[1]?'✓':'○')+' '+x[0]+'</li>';}).join('');
  caMatch();}
function caMatch(){var c=$('caConf'),m=$('caMatchMsg');if(!c||!m)return;if(!c.value){m.textContent='';return;}var ok=$('caPass').value===c.value;m.textContent=ok?'Passwords match ✓':'Passwords do not match';m.style.color=ok?'#1a7f43':'#b42318';}
function openCreateAccount(){
  if(document.getElementById('caModal'))return;
  var ov=document.createElement('div');ov.id='caModal';
  ov.style.cssText='position:fixed;inset:0;background:rgba(16,24,40,.55);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px';
  ov.onclick=function(e){if(e.target===ov)ov.remove();};
  var fld='display:block;width:100%;box-sizing:border-box;padding:9px 44px 9px 11px;border:1px solid var(--border2);border-radius:8px;font-size:14px;margin-top:4px;background:var(--surface);color:var(--text)';
  var lbl='font-size:12px;color:var(--muted);font-weight:600;margin-top:12px;display:block';
  var eye='position:absolute;right:0;bottom:0;height:38px;width:40px;border:0;background:none;cursor:pointer;padding:0;color:var(--muted);display:flex;align-items:center;justify-content:center';
  var pfld='display:block;width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border2);border-radius:8px;font-size:14px;margin-top:4px;background:var(--surface);color:var(--text)';
  ov.innerHTML='<div style="background:var(--surface);color:var(--text);border-radius:14px;max-width:400px;width:100%;padding:20px 22px;box-shadow:0 20px 60px rgba(0,0,0,.3)">'+
    '<div style="display:flex;justify-content:space-between;align-items:center"><div style="font-size:17px;font-weight:700">Create account</div><button onclick="document.getElementById(\'caModal\').remove()" style="border:0;background:var(--bg);color:var(--text);border-radius:8px;width:30px;height:30px;font-size:18px;cursor:pointer">×</button></div>'+
    '<div style="display:flex;gap:8px"><div style="flex:1"><label style="'+lbl+'">First name</label><input id="caFirst" type="text" autocomplete="given-name" style="'+pfld+'"></div><div style="flex:1"><label style="'+lbl+'">Last name</label><input id="caLast" type="text" autocomplete="family-name" style="'+pfld+'"></div></div>'+
    '<label style="'+lbl+'">Role</label><select id="caRole" style="'+pfld+'"><option value="ops">Operations</option><option value="admin">Admin</option></select>'+
    '<label style="'+lbl+'">Email</label><input id="caEmail" type="email" autocomplete="email" inputmode="email" style="'+pfld+'">'+
    '<label style="'+lbl+'">Password</label><div style="position:relative"><input id="caPass" type="password" autocomplete="new-password" oninput="caStrength()" style="'+fld+'"><button type="button" onclick="togglePwIn(this)" aria-label="Show password" style="'+eye+'">'+SVG_EYE+'</button></div>'+
    '<div style="height:6px;border-radius:4px;background:var(--border);margin-top:8px;overflow:hidden"><div id="caBar" style="height:100%;width:0;background:#b42318;transition:width .2s,background .2s"></div></div><div id="caBarLab" style="font-size:11px;margin-top:3px;min-height:13px"></div>'+
    '<ul id="caReqs" style="margin:6px 0 0;padding:0;font-size:11px;line-height:1.7"></ul>'+
    '<label style="'+lbl+'">Confirm password</label><div style="position:relative"><input id="caConf" type="password" autocomplete="new-password" oninput="caMatch()" style="'+fld+'"><button type="button" onclick="togglePwIn(this)" aria-label="Show password" style="'+eye+'">'+SVG_EYE+'</button></div>'+
    '<div id="caMatchMsg" style="font-size:11px;margin-top:3px;min-height:13px"></div>'+
    '<div id="caMsg" style="font-size:12px;margin-top:10px;min-height:14px;color:#b42318"></div>'+
    '<button id="caBtn" onclick="createAccount()" style="background:var(--accent);color:var(--accent-fg);border:0;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;width:100%;margin-top:6px">Create account</button>'+
    '<div class="hint" style="margin-top:8px">A confirmation link is emailed — click it to activate.</div>'+
    '<div class="hint" style="margin-top:10px;text-align:center">Already registered? <a href="#" onclick="document.getElementById(\'caModal\').remove();forgotPw();return false;" style="cursor:pointer">Forgot password</a> · <a href="#" onclick="document.getElementById(\'caModal\').remove();resendConfirm();return false;" style="cursor:pointer">Resend confirmation</a></div></div>';
  document.body.appendChild(ov);caStrength();
}
function createAccount(){
  var first=$('caFirst').value.trim(),last=$('caLast').value.trim(),role=$('caRole').value,email=$('caEmail').value.trim(),pw=$('caPass').value,cf=$('caConf').value,m=$('caMsg'),b=$('caBtn');
  if(!first||!last){m.textContent='Enter your first and last name';return;}
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){m.textContent='Enter a valid email';return;}
  if(pwStrength(pw).score<2){m.textContent='Password too weak — use 8+ chars with upper/lower, a number or symbol';return;}
  if(pw!==cf){m.textContent='Passwords do not match';return;}
  m.style.color='var(--muted)';m.textContent='Creating…';b.disabled=true; // ponytail: server-side bcrypt + rate-limit handled by Supabase Auth; client cooldown only
  // ponytail: role goes into user_metadata = USER-EDITABLE, a hint only. Real admin authz must set app_metadata server-side, not this field.
  fetch(SB_URL+'/auth/v1/signup',{method:'POST',headers:{apikey:SB_PUBKEY,'Content-Type':'application/json'},body:JSON.stringify({email:email,password:pw,data:{first_name:first,last_name:last,full_name:first+' '+last,role:role}})})
   .then(function(r){return r.json().then(function(d){return {ok:r.ok,status:r.status,d:d};});})
   .then(function(res){
     if(!res.ok){m.style.color='#b42318';m.textContent=(res.status===429?'Too many attempts — wait a minute':(res.d.msg||res.d.error_description||res.d.error||'Sign-up failed'));setTimeout(function(){b.disabled=false;},3000);return;}
     var mo=document.getElementById('caModal');if(mo)mo.remove();else authMode(false); // ponytail: signup lives in the sliding auth panel now; caModal only exists in the legacy popup
     m.textContent='';window.alert('Account created. Check '+email+' for the confirmation link, then log in.');b.disabled=false;
   }).catch(function(){m.style.color='#b42318';m.textContent='Network error';b.disabled=false;});
}
// ponytail: native <dialog> — free backdrop, ESC-close and focus trap, no modal library
function authEmailAction(path,extra,okMsg,q,title,sub,cta){
  var d=$('pwDlg'),f=$('pwDlgForm'),i=$('pwDlgEmail'),e=$('pwDlgErr'),b=$('pwDlgGo'),ok=$('pwDlgOk');
  $('pwDlgH').textContent=title;$('pwDlgSub').textContent=sub;b.textContent=cta;
  e.textContent='';ok.hidden=true;f.hidden=false;i.value=($('signinEmail')||{}).value||'';
  f.onsubmit=function(){
    var email=i.value.trim();e.textContent='';
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){e.textContent='Enter a valid email address.';i.focus();return false;}
    b.disabled=true;b.textContent='Sending…';
    fetch(SB_URL+'/auth/v1/'+path+(q||''),{method:'POST',headers:{apikey:SB_PUBKEY,'Content-Type':'application/json'},body:JSON.stringify(Object.assign({email:email},extra))})
     .then(function(){$('pwDlgOkMsg').textContent=okMsg;f.hidden=true;ok.hidden=false;})
     .catch(function(){e.textContent='Network error — try again.';})
     .then(function(){b.disabled=false;b.textContent=cta;});
    return false;
  };
  d.showModal();i.focus();i.select();
}
// redirect_to brings the reset link back to this app so the recovery handler (near boot) can set the new password.
function forgotPw(){authEmailAction('recover',{},'If that email has an account, a reset link is on the way (check spam).','?redirect_to='+encodeURIComponent(location.origin+location.pathname),'Reset your password','Enter your account email and we’ll send a secure reset link.','Send reset link');}
function resendConfirm(){authEmailAction('resend',{type:'signup'},'Confirmation link resent — check inbox & spam.','','Resend confirmation','Enter your account email and we’ll send the confirmation link again.','Resend link');}
function gateReset(){var b=$('gateBtn');if(b){b.disabled=false;b.textContent='Open dashboard';}}
// ponytail: removed cadetToggle/cadetSignIn — charterers now use the same email Sign In (role comes from their account); the shared PNLFLCcadet default password is gone.
function cadetMode(){if(sessionStorage.getItem('pnlrole')!=='cadet')return; // ported from boss updateJul1: charterer sees only charter-update panels
  document.body.classList.add('cadet'); // ponytail: drops the dock-reserved bottom gap (cadet has no dock)
  var hide=function(el){if(el)el.style.display='none';};hide($('cards'));hide($('mapPanel'));buildCadetNav();
  var f=document.querySelector('#app .filters');if(f)f.style.display='none';
  var ov=$('ovRow');if(ov)ov.style.display='';
  [].forEach.call(document.querySelectorAll('#app .panel'),function(p){if(!p.classList.contains('cadetok'))p.style.display='none';});showCadetTab(window._ctab||'fleet');
  var foot=document.querySelector('#app footer');if(foot&&!$('cadetTag')){var tag=document.createElement('span');tag.id='cadetTag';tag.style.cssText='font-size:12px;font-weight:600;color:#6d28d9;background:#ede9fe;padding:3px 10px;border-radius:8px';tag.textContent='Cadet — charter updates only';foot.insertBefore(tag,foot.firstChild);foot.style.cssText+=';display:flex;justify-content:space-between;align-items:center;text-align:left;gap:12px;flex-wrap:wrap';}}
var _cadetNav=false,CADET_PANELS=null;
// cadet gets the same sidebar chrome (theme seg / profile / updates / collapse), but the tab set = the 4 cadet sections. reuse the nav built by buildCockpit; just swap the .ctab buttons.
function buildCadetNav(){
  var pOf=function(id){var e=$(id);return e?e.closest('.panel'):null;};
  CADET_PANELS={fleet:$('ovRow')||pOf('tFleet'),map:$('mapPanel'),log:pOf('logTable'),compliance:pOf('compliance'),charter:pOf('cVessel')};
  if(_cadetNav)return;var nav=$('cockpitTabs');if(!nav)return;
  [].forEach.call(nav.querySelectorAll('.ctab'),function(b){b.remove();});
  var ct=[['fleet','ship-icon','Fleet'],['map','map-icon','Map'],['log','log-icon','Report log'],['compliance','kpi-icon','Compliance'],['charter','admin-icon','Charter']];
  var html=ct.map(function(t){return '<button class="ctab primary" data-t="'+t[0]+'" onclick="showCadetTab(\''+t[0]+'\')" title="'+t[2]+'"><span class="ti"><img src="asset/'+t[1]+'.png" alt="" width="20" height="20"></span><span class="tl">'+t[2]+'</span></button>';}).join('');
  var foot=nav.querySelector('.sbfoot');if(foot)foot.insertAdjacentHTML('beforebegin',html);else nav.insertAdjacentHTML('beforeend',html);
  _cadetNav=true;
}
function showCadetTab(key){document.body.classList.remove('navopen');window._ctab=key;var P=CADET_PANELS||{};
  Object.keys(P).forEach(function(k){if(P[k])P[k].style.display=(k===key)?'':'none';});
  var ts=document.querySelectorAll('#cockpitTabs .ctab');for(var i=0;i<ts.length;i++)ts[i].classList.toggle('on',ts[i].dataset.t===key);
  if(key==='map')setTimeout(function(){try{if(MAP){MAP.invalidateSize();if(window._gps)renderMap(window._gps,true);}}catch(e){}},70);}
// mobile-only premium account drawer (tap badge). reuses openUpdates()/logout() — no node moving, desktop rail keeps its own.
function mNav(t){var b=document.querySelector('#cockpitTabs .ctab[data-t="'+t+'"]');if(b)b.click();closeMobileMenu();} // reuse the dock button's showTab/showCadetTab handler
function mDrawerHTML(){var role=sessionStorage.getItem('pnlrole')||'ops',name=(sessionStorage.getItem('pnlname')||'').replace(/</g,'&lt;');
  var lbl=({ops:'Operations',admin:'Admin',cadet:'Cadet'})[role]||role,av=myAvatar();
  var avI=av?'<img src="'+av+'" alt="">':'<span>'+initialsOf(name)+'</span>';
  var items=[].slice.call(document.querySelectorAll('#cockpitTabs .ctab')).map(function(b){var t=b.dataset.t,tl=b.querySelector('.tl'),label=tl?tl.textContent:t,img=b.querySelector('.ti img'),icon=img?'<img src="'+img.src+'" alt="">':'';
    return '<button class="mdrawer-nav'+(b.classList.contains('on')?' on':'')+'" onclick="mNav(\''+t+'\')"><span class="mnav-ic">'+icon+'</span>'+label+'</button>';}).join('');
  return '<div class="mdrawer-scrim" onclick="closeMobileMenu()"></div>'+
    '<aside class="mdrawer-panel" role="dialog" aria-label="Menu">'+
      '<div class="mdrawer-head"><div class="mdrawer-prof"><span class="mdrawer-av">'+avI+'</span><div><div class="mdrawer-name">'+(name||'PNL user')+'</div><span class="mdrawer-role">'+lbl+'</span></div></div><button class="mdrawer-x" onclick="closeMobileMenu()" aria-label="Close">×</button></div>'+
      '<nav class="mdrawer-list">'+items+'</nav>'+
      '<div class="mdrawer-actions"><button class="mdrawer-primary" onclick="logout()">Log out</button><button class="mdrawer-link" onclick="closeMobileMenu();openUpdates()"><img src="asset/update.png" alt="" style="width:16px;height:16px;vertical-align:-3px;margin-right:6px;filter:invert(1)">What’s new</button></div>'+
    '</aside>';}
function openMobileMenu(){var d=document.getElementById('mDrawer');if(!d){d=document.createElement('div');d.id='mDrawer';document.body.appendChild(d);}d.innerHTML=mDrawerHTML();requestAnimationFrame(function(){document.body.classList.add('mdrawer-open');});}
function closeMobileMenu(){document.body.classList.remove('mdrawer-open');}
function enter(){ // real Supabase email login for everyone; role/name come from the account
  var email=($('signinEmail')?$('signinEmail').value.trim():''),pw=$('pw').value,g=$('gerr');
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){g.textContent='Enter a valid email';return;}
  if(!pw){g.textContent='Enter your password';return;}
  var b=$('gateBtn');if(b){b.disabled=true;b.textContent='Signing in…';}
  fetch(SB_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:SB_PUBKEY,'Content-Type':'application/json'},body:JSON.stringify({email:email,password:pw})})
   .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
   .then(function(res){
     if(!res.ok){g.textContent=(res.d.error_description||res.d.msg||'Wrong email or password')+(/not confirmed/i.test(res.d.error_description||'')?' — confirm your email first':'');gateReset();return;}
     var u=res.d.user||{},meta=u.user_metadata||{},app=u.app_metadata||{};
     // ponytail: admin comes ONLY from app_metadata (server-set, users can't edit it). user_metadata.role is self-set at signup,
     // so it's trusted only for the non-privileged ops/charterer views — a self-claimed "admin" there is ignored (downgraded to ops).
     var srole=meta.role||'ops',role=app.role==='admin'?'admin':(srole==='admin'?'ops':srole);
     var name=meta.full_name||((meta.first_name||'')+' '+(meta.last_name||'')).trim()||email.split('@')[0];
     PW='PNLfuel2026'; // last holdout: the GPS function (swift-processor) lives outside this repo and still checks pw=. Move it to verifyUser, then delete PW.
     sessionStorage.setItem('pnlrole',role);sessionStorage.setItem('pnlname',name);
     if(meta.avatar)localStorage.setItem('pnlavatar',meta.avatar);else localStorage.removeItem('pnlavatar'); // hydrate profile photo from account (cross-device)
     if($('remember')&&$('remember').checked){localStorage.setItem('pnlrole',role);localStorage.setItem('pnlname',name);localStorage.setItem('pnlrefresh',res.d.refresh_token||'');}
     else{localStorage.removeItem('pnlrole');localStorage.removeItem('pnlname');localStorage.removeItem('pnlrefresh');}
     saveSession(res.d); // after the remember decision so the localStorage copy stays in sync
     showLoader(true);load();
   }).catch(function(){g.textContent='Network error';gateReset();});}
function myAvatar(){return localStorage.getItem('pnlavatar')||'';}
function initialsOf(name){return ((name||'').match(/\b[A-Za-z]/g)||['P']).slice(0,2).join('').toUpperCase();}
function renderUserBadge(){var el=$('userBadge');if(!el)return;
  var role=sessionStorage.getItem('pnlrole')||'ops',name=sessionStorage.getItem('pnlname')||'';
  var lbl=({ops:'Operations',admin:'Admin',cadet:'Cadet'})[role]||role;
  el.onclick=function(){if(window.matchMedia&&matchMedia('(max-width:680px)').matches)openMobileMenu();}; // mobile: tap badge → account drawer
  var esc=name.replace(/</g,'&lt;'),av=myAvatar();
  var avInner=av?'<img class="ub-av" src="'+av+'" alt="">':'<span class="ub-av">'+initialsOf(name)+'</span>';
  el.innerHTML='<button class="ub-avbtn" onclick="event.stopPropagation();openAvatarUpload()" title="Change photo" aria-label="Change profile photo">'+avInner+'</button>'+(name?'<b>'+esc+'</b>':'')+'<span class="ub-role">'+lbl+'</span>';}
// cover-crop to a 128px square JPEG data URL (few KB) — small enough for user_metadata + a denormalized copy per charter edit
function resizeAvatar(file,cb){var img=new Image();img.onload=function(){var s=128,c=document.createElement('canvas');c.width=c.height=s;var x=c.getContext('2d');var m=Math.min(img.width,img.height);x.drawImage(img,(img.width-m)/2,(img.height-m)/2,m,m,0,0,s,s);cb(c.toDataURL('image/jpeg',0.82));};img.onerror=function(){cb(null);};var fr=new FileReader();fr.onload=function(){img.src=fr.result;};fr.onerror=function(){cb(null);};fr.readAsDataURL(file);}
function saveAvatar(dataUrl){localStorage.setItem('pnlavatar',dataUrl);renderUserBadge();
  // persist to Supabase user_metadata so it follows the account to other devices. best-effort — local copy already shows.
  authFetch(SB_URL+'/auth/v1/user',{method:'PUT',headers:{apikey:SB_PUBKEY,'Content-Type':'application/json'},body:JSON.stringify({data:{avatar:dataUrl}})}).catch(function(){});}
function openAvatarUpload(){if($('avModal'))return;var cur=myAvatar(),name=sessionStorage.getItem('pnlname')||'';
  var ov=document.createElement('div');ov.id='avModal';ov.className='avwrap';
  ov.innerHTML='<div class="avcard"><div class="avhead"><div class="avtitle">Profile photo</div><button class="avx" onclick="document.getElementById(\'avModal\').remove()" aria-label="Close">×</button></div>'+
    '<div class="avdrop" id="avDrop"><div class="avprev" id="avPrev">'+(cur?'<img src="'+cur+'" alt="">':'<span>'+initialsOf(name)+'</span>')+'</div>'+
    '<div class="avhint">Drag a photo here, or <label class="avpick">browse<input id="avFile" type="file" accept="image/*" hidden></label></div>'+
    '<div class="avnote">Square crop · saved to your account</div></div>'+
    '<div id="avMsg" class="avmsg"></div>'+
    '<div class="avactions"><button class="avbtn ghost" onclick="document.getElementById(\'avModal\').remove()">Cancel</button><button class="avbtn primary" id="avSave" disabled>Save photo</button></div></div>';
  document.body.appendChild(ov);
  ov.onclick=function(e){if(e.target===ov)ov.remove();};
  var pending=null,msg=function(t){$('avMsg').textContent=t||'';};
  function handle(f){if(!f){return;}if(!/^image\//.test(f.type)){msg('Please pick an image file');return;}if(f.size>8e6){msg('Image too large (max 8 MB)');return;}msg('');resizeAvatar(f,function(d){if(!d){msg('Could not read that image');return;}pending=d;$('avPrev').innerHTML='<img src="'+d+'" alt="">';$('avSave').disabled=false;});}
  $('avFile').onchange=function(e){handle(e.target.files[0]);};
  var drop=$('avDrop');
  drop.ondragover=function(e){e.preventDefault();drop.classList.add('over');};
  drop.ondragleave=function(){drop.classList.remove('over');};
  drop.ondrop=function(e){e.preventDefault();drop.classList.remove('over');handle(e.dataTransfer.files&&e.dataTransfer.files[0]);};
  $('avSave').onclick=function(){if(!pending)return;saveAvatar(pending);ov.remove();};}
// changelog. roles: which views an entry is relevant to ('all' = everyone). admin sees every entry regardless.
// t: entry type — 'new' (added/feature), 'fix' (bug fix), 'up' (improved/polish). Rendered as a coloured badge.
var UPDATES=[
  {date:'2026-08-10',t:'new',title:'The bot now answers the vessel back',roles:['all'],note:'Until now the bot read every message in silence. A report it could not understand was simply dropped — no vessel name it recognised, or no fuel figure it could read — and the crew had no way of knowing, because silence looked exactly like success. That is how about twenty reports were lost before anyone noticed.<br><br>The bot now replies to each report in the group, as a reply to that message. A report that lands gets “<b>Recorded — ROB 23,900 L</b>”, so the crew can see their figure was read and read correctly. A report that does not land is told why, in the words the crew needs: which vessel it is, or the fuel line it could not find. It only answers messages that are trying to be a report — ordinary conversation in the group is ignored.<br><br>There is also a <b>/discharge</b> command. Send it in the group and the bot replies with the blank discharging form to copy, and a filled-in example underneath. When a discharging report arrives with some of the five points missing, the reply names exactly which ones and asks for those lines back. That is the part that reduces errors — a form nobody checks just produces neatly formatted wrong answers.'},
  {date:'2026-08-10',t:'fix',title:'Vessel position no longer runs into the location',roles:['all'],note:'Some reports write the place and the position on the same line — “NAVOTAS ANCHORAGE, LAT. 14°38.505N LONG. 120°56.424E”. Reports that use a “Location:” label already had the position trimmed off, but the ones that do not use a label kept the whole string, so a few rows in the Report log showed the coordinates jammed into the Location column and stood three lines tall. Both styles are now trimmed the same way. Only the display value changes; no report and no figure was altered.'},
  {date:'2026-08-10',t:'new',title:'Discharging reports — the five points are now captured',roles:['all'],note:'Ops asked that discharging operations be reported, not just fuel. The system now reads five points out of a vessel’s message and keeps them against that report: the cargo pump and engine used, the spare pump and engine with when they were last used, the in-transit figures before discharging started, the manifold pressure, and the discharge rate. They appear as a <b>Discharging</b> section when you open a report, and only on reports that actually carry them — an ordinary daily report shows nothing extra rather than five dashes.<br><br>The figures are stored exactly as the crew wrote them, units and all. “4.5 BAR” and “350 M3/HR” are kept as written rather than converted to a bare number, because crews are not consistent about units and a wrong guess would quietly corrupt a figure that is a contract matter. A point the crew left blank is recorded as not stated, so an unanswered question stays visibly unanswered instead of looking like it was answered with nothing.<br><br>No vessel is sending these yet — the labels the system reads are the template the crews will be given, so the form they fill in and the thing that reads it are the same specification. Getting that template into every vessel’s Telegram group, with the bot confirming or rejecting each submission, is the next piece of work.'},
  {date:'2026-08-10',t:'new',title:'Speed performance — is the vessel making the speed it should?',roles:['all'],note:'The dashboard has only ever watched fuel. It now watches the speed obligation too. A new panel under Voyages shows, per vessel, the average speed actually made <b>while underway</b> against the figure that vessel is held to, with the difference and a plain verdict. Worst shortfall is listed first, so the vessel costing money is at the top.<br><br>The panel is careful about <b>which</b> figure it judges against, because the two mean very different things. Where a warranted speed has been entered on the charter period covering those legs — the figure from the Fixture Note — the target is tagged <b>FN</b> and a shortfall reads “Below contract”. Where no fixture figure exists, it falls back to the vessel’s own service speed, tags the target <b>service</b>, and a shortfall reads “Below service speed” — a slower passage, not a breach of anything. The panel tells you underneath how many vessels are being judged on service speed only, so you know where the fixture figures are still missing.<br><br>Two things make the measurement itself trustworthy: only stretches where two consecutive reports both say the vessel was at sea are counted, so hours at berth or anchor can never drag the average down and make a vessel look slow when it was not; and the distance comes from the GPS track the system already records, so the crew is never asked to report speed and there is no new field for them to mistype. A vessel with no figure of either kind still shows its actual speed but is never judged, and one with no GPS cover for those legs reads “—” rather than being counted as zero. Warranted speed and its allowance are entered per charter period in <b>Charter / hire status</b>.'},
  {date:'2026-08-10',t:'up',title:'Charter vessel list now follows the ops board order',roles:['all'],note:'The vessel dropdown in Charter / hire status used to be in alphabetical order, so vessels that sit together on the ops board — the Phil boats, the deck barges — were scattered down the list and you had to hunt for the one you wanted. It now runs in the same order the board does: Bariles, Balyena, Modesto, then the P. boats, the barges, the Phil fleet, and so on. The names are also shown in capitals so they read at a glance. Only the dropdown changed — nothing about how a charter status is saved or displayed anywhere else is different, and a vessel added later that isn’t in the order list still appears, at the end.'},
  {date:'2026-08-10',t:'up',title:'New sign-in screen',roles:['all'],note:'The sign-in and create-account screens have been redesigned. Switching between Sign In and Sign Up is no longer a plain slide — the blue panel squashes and rounds into a soft shape as it crosses, then settles, and the fields behind it fade in one after another. The rest is comfort: bigger heading with a line telling you where you are, taller and easier-to-hit boxes for email and password, a clearer button, and a soft moving glow behind the card. Everything is skipped automatically if your device is set to reduce motion, and the phone layout still stacks the panel above the form as before.'},
  {date:'2026-07-22',t:'up',title:'Removed the Fuel cost card and the Fuel price book panel',roles:['admin'],note:'The “Fuel cost” peso card in the top summary row and the whole “Fuel price book” editor panel have been taken off the dashboard for now. Cost figures elsewhere still price each litre by the date it was burned using the prices already on record — the pricing engine is untouched, only the on-screen price editor and the total-cost card are gone.'},
  {date:'2026-07-22',t:'up',title:'Removed the Off-hire burn summary card',roles:['admin'],note:'The red “Off-hire burn” peso card in the top summary row has been taken off — it’s not a figure the team needs front-and-centre right now. The full Off-hire / drydock burn breakdown table further down the dashboard is unchanged.'},
  {date:'2026-07-20',t:'up',title:'Report log search now looks inside the original message',roles:['all'],note:'The search box in the Report log used to match only the columns you can see — vessel, location, who reported, status, fuel and source. It now also searches the crew’s original Telegram message, plus the voyage number, the sender and any note left on a correction. So you can search for a term like EOSP, a port the system never managed to pull out into the Location column, or a name mentioned in the narrative, and still find the report. Searching stays instant; nothing is sent to the server.'},
  {date:'2026-07-20',t:'new',title:'Mark an anomaly “reviewed” without changing anything',roles:['all'],note:'Until now the only way to clear a flagged report off the open list was to Fix it, which forced you to change the ROB — so a flag you had checked and found perfectly correct (rang the vessel, looked at the GPS, the figure is right) stayed showing as “Open” forever, and dragged down the officer’s open-flag count. The anomaly box now has a “Mark reviewed” line: type the reason, pick who checked it, and it records that the flag was handled without touching a single figure. The report then reads as Handled, the officer scorecard counts it, and the reason is written to the same audit trail as a real correction — so “who cleared this and why” is on the record even when no number changed.'},
  {date:'2026-07-20',t:'new',title:'Audit trail — every correction is now recorded, with its before value',roles:['admin'],note:'Until now a corrected report only kept the last edit: the previous ROB was overwritten, a second correction erased the first, and the name against it was whatever was typed in the box — anyone signed in could put anyone’s name there. Since this system is used to judge whether fuel went missing, that record is evidence, so it now has to be solid. Every correction writes a permanent entry recording what changed from what to what, the account that was actually signed in (taken from the login, so it cannot be typed in or faked), and separately the officer chosen in the dialog. The Edit monitor shows all of it, and marks the row when the signed-in account and the named officer do not match — not an accusation, since shared machines are normal, just something worth seeing. Entries can never be edited or deleted, only added.'},
  {date:'2026-07-20',t:'up',title:'Crew message now shows a finished example to copy',roles:['all'],note:'The message for the crew used to say things like “please put this label on the line”, which is only clear if you already know the format. It now shows the actual finished lines, built from that vessel’s own figures, between two dividers so the crew can copy them straight across — for example “CURRENT ROB” on one line with “FO:  2,806 L” underneath. It spells out that CURRENT ROB is a heading with the litres on the line below, since that is the one place the same-line rule does not apply and it caused most of the confusion. When the report was flagged for a reason the crew cannot fix by reformatting, the note quotes what the office system actually said and asks them to confirm the fuel figure and what the vessel was doing.'},
  {date:'2026-07-20',t:'new',title:'Flagged reports now explain themselves, with a message for the crew',roles:['all'],note:'The ⚠ beside a vessel in the Report log told you something was wrong but never what. Opening that report now starts with a “Why this report is flagged” panel: each reason in plain words — no location, a figure the AI thinks is wrong, a status that contradicts the message, a low-confidence read, or fields that could not be read — and the AI’s own reading of the message in its own words, with its confidence. Underneath is a ready-made message for the crew that names the exact labels they should type, such as “DATE:” and “CURRENT ROB / FO:”, with a Copy button so you can paste it straight into the vessel’s Telegram group without retyping anything. Reports that are not flagged show no panel.'},
  {date:'2026-07-20',t:'fix',title:'Format check stopped crying wolf on blank optional lines',roles:['all'],note:'The first version highlighted every label that had nothing after it. On a normal arrival report that meant Speed, rpm, Co, DTG and ETA all lit up amber — a vessel in port has none of those, so the blanks were correct and six warnings appeared for nothing. It also flagged a second blank “Date:” further down while the Date chip said the date was read fine, which was simply contradictory. A blank line is now highlighted only when it maps to a field the dashboard needs and that field genuinely came back empty. Lines with numbers in the label, like “AE1 RH:”, are recognised the same as any other, so the marking is consistent.'},
  {date:'2026-07-20',t:'up',title:'Original message is now a proper card, with a Copy button',roles:['all'],note:'The crew’s message sits in a framed card with a title bar showing who sent it, how many lines it has and how many fields were read, plus a Copy button that puts the original text on your clipboard — handy for pasting back into Telegram when you need to query a report. Line numbers now have a gutter rule, the section headings carry small icons, and the panels fade in one after another when the page opens. A line missing its value pulses twice to catch your eye, then settles. All motion is skipped if your system is set to reduce motion.'},
  {date:'2026-07-20',t:'up',title:'Report detail reads like a report, not a list',roles:['all'],note:'The extracted data used to be one flat list of thirteen rows where the ROB reading looked exactly as important as “Source: bot”. It now opens with the three figures you actually came for — ROB, location and status — as cards across the top, with the hire status tucked under the status card. Everything else is grouped under Vessel, Report, Cost and System headings, so you can find a field without reading all thirteen. Nothing was removed; timestamps and money now line up in a column instead of jittering.'},
  {date:'2026-07-20',t:'fix',title:'Pop-up windows stayed white in dark mode',roles:['all'],note:'The report detail page, the “Correct report” box and the anomaly box were built with fixed light colours, so they stayed white and glaring even with dark mode on. All three now follow the theme. The original Telegram message keeps its dark background in both themes on purpose — it is a verbatim copy of what the crew sent, not part of the dashboard.'},
  {date:'2026-07-20',t:'new',title:'Report detail now checks the message format',roles:['all'],note:'Opening a report with “view” now shows a format review above the original Telegram message. A row of chips says, field by field, whether the crew sent it properly: green means the label was there and the value was read, amber means the value was recovered by a fallback because the standard label was missing, red means nothing could be read at all. A summary line spells out what went wrong, and any label sent with no value after it — “DATE:” followed by nothing — is highlighted directly on that line in the message, with line numbers so you can point the crew at it. The message itself is unchanged; this only marks it up.'},
  {date:'2026-07-20',t:'new',title:'Export any table to Excel, CSV or PDF',roles:['all'],note:'Every panel that shows a table now has Excel, CSV and PDF buttons in its heading. All three export exactly what is on screen, so whatever Company, Vessel, Period and Fuel filters you have set are already applied. Excel gives a proper .xlsx workbook: titled header band, frozen headers, filter dropdowns, banded rows and sized columns — and figures come through as real numbers, money and dates, so you can sum and sort them straight away instead of retyping. CSV is the plain version. PDF opens your browser’s print dialog with just that one table on the page, where you choose “Save as PDF”. Nothing is sent anywhere; every file is built inside your browser.'},
  {date:'2026-07-20',t:'up',title:'“Forgot password” now opens a proper dialog',roles:['all'],note:'Asking for a password-reset link used to pop up the browser’s plain grey prompt box. It now opens a styled dialog that matches the sign-in screen, pre-fills whatever email you already typed, shows validation and network errors inline instead of in an alert, and closes with Esc or the × button. Same change applies to resending a confirmation link.'},
  {date:'2026-07-18',t:'new',title:'Reports that need a second look are flagged',roles:['all'],note:'The Report log now marks any report that is missing its location or that the AI reader judged odd (a possible data error, a status that doesn’t match the report, or low confidence) with a ⚠ badge, shows a “N need review” count, and has a “⚠ Needs review” filter to list just those. It never changes any figure — it only surfaces what a person should check. The AI part fills in as the reader catches up on older reports.'},
  {date:'2026-07-18',t:'new',title:'Rejected reports now raise an alarm',roles:['all'],note:'When a crew copy-pastes a previous report and forgets to update the TIME, the second report claims the same slot and used to be discarded silently — about 20 reports were lost this way. The pipeline now spots a rejected report whose figures differ from the one already stored and pushes a Telegram notice to the ops group naming the vessel and the time slot, so someone can ask the crew to resend with the correct TIME.'},
  {date:'2026-07-18',t:'fix',title:'“Unexplained loss” works again on live reports',roles:['all'],note:'The crews write their engine fuel consumption in every report, but the reader only ever took the ROB figure — so “Unexplained loss” and “Boilerplate reporting” had no burn figure to compare against and quietly showed nothing for every report since the bot took over. Consumption is now read from all report styles and filled in on past reports too. Flagged gaps still need checking by eye: a report filed under the wrong time can look like a loss when it is not.'},
  {date:'2026-07-18',t:'fix',title:'Fuel burned no longer inflated by a units mix-up',roles:['all'],note:'Phil Cebu’s crew wrote its fuel as “774 KL” where the same report’s tank soundings show 774 litres, so the reader stored 774,000 L. The drop back to 774 was then counted as 773,226 L of fuel burned — over half the fleet’s reported total, and most of the off-hire cost. Those 5 reports are corrected, and a step this extreme (a 100× collapse in one report) is now flagged in Anomaly watch as a unit error instead of being counted as fuel burned or cost.'},
  {date:'2026-07-18',t:'fix',title:'Balyena’s location now read from its reports',roles:['all'],note:'Balyena writes its reports without a “Location:” label and changes the layout often, so most of its reports landed with no location and Fleet status showed nothing. The reader now recognises the place by name (anchorage, shipyard, berth and so on) wherever it appears in the report, and past reports have been backfilled.'},
  {date:'2026-07-18',t:'fix',title:'Reports dated from the header, not the “ARRIVED” line',roles:['all'],note:'A report whose header date is written without a space — “17JULY 2026” — could be filed under a date taken from elsewhere in the message (e.g. an “ARRIVED: 15 June 2026” line), so today’s report showed up a month back and Fleet status kept showing the older one as latest. The date is now read from the header in every case.'},
  {date:'2026-07-18',t:'fix',title:'Footer no longer floats into the middle of the page',roles:['all'],note:'The “PNL Fleet Fuel” footer could land mid-page with a large blank gap above it, pushing panels like Fleet status below it. The footer is now pinned to the bottom no matter how the panels are sorted or rearranged.'},
  {date:'2026-07-16',t:'up',title:'Clearer, more accessible dashboard',roles:['all'],note:'Three polish passes: (1) panels with nothing to show now say “No data for this view yet” instead of leaving a blank gap, and a failed refresh shows a Retry banner in place instead of bouncing you to the login screen; (2) keyboard users get a visible focus outline when tabbing through buttons, links and rows, and low-contrast secondary text + the amber flag pill were darkened to meet WCAG AA; (3) confirmed wide tables scroll sideways cleanly on phones rather than squashing.'},
  {date:'2026-07-16',t:'up',title:'Smooth Light/Dark switch',roles:['all'],note:'Flipping between Light and Dark now plays a soft circular wipe instead of a hard flash — easier on the eyes, and now snappy: the chart recolouring was moved off the switch itself so the toggle responds instantly instead of feeling heavy. On browsers that don’t support the effect it simply switches instantly, and it’s automatically skipped if you’ve set “reduce motion” on your device.'},
  {date:'2026-07-16',t:'fix',title:'Report time reads the header TIME field reliably',roles:['all'],note:'A report’s time is now read straight from the “TIME =” line, whether the crew writes it as “0600H”, “0600”, “06:00” or “0600HRS”. Before, the time had to end in “H” or it silently fell back to 12:00 noon, and in a report with no header time the reader could pick up a stray time from another line (e.g. the “CURRENT ROB: 1200H” line). Times are anchored to the TIME field now.'},
  {date:'2026-07-15',t:'up',title:'Security hardening',roles:['all'],note:'Pentest pass: the Telegram bot’s webhook secret now lives only in server secrets (no longer written in the code), and the site sends clickjacking + HTTPS-enforcement headers. No change to how anything looks or works.'},
  {date:'2026-07-15',t:'new',title:'Filter the report log by source',roles:['all'],note:'Added a “Source” dropdown beside the report-log search — narrow to just bot, backfill or manual reports. It works together with the search box and the top filters.'},
  {date:'2026-07-15',t:'up',title:'Tidier Live GPS map header',roles:['all'],note:'The “10 trackers · updated …” status now sits in a clean pill beside the map title instead of trailing off as loose text, and the “no report coords” legend key uses a crisp icon.'},
  {date:'2026-07-15',t:'up',title:'Teach-the-AI & Edit monitor restyled',roles:['admin'],note:'The rulebook is now a clean set of cards with a premium input box that finally looks right in dark mode, and the Edit monitor sits in the framed style with a colour-coded initials badge for whoever made each correction. New AI and record icons on the two headings.'},
  {date:'2026-07-15',t:'up',title:'ROB trend key-points + cleaner sounding form',roles:['all'],note:'Selecting a vessel’s ROB trend now shows a quick strip of the numbers that matter — current fuel, average daily burn, days of fuel left (colour-graded), and the single biggest drop, which is also ringed on the chart so it jumps out. The Record actual sounding form sits in a clean grouped card with its own icon; the ROB trend heading gets a ship icon.'},
  {date:'2026-07-15',t:'up',title:'More panel icons',roles:['all'],note:'Swapped the remaining emoji headings for crisp icons: a fuel icon on “Fuel consumed per vessel — fleet”, a timeline icon on the Hire timeline (Gantt), and the warning icon on “Off-hire / drydock burn”.'},
  {date:'2026-07-15',t:'up',title:'Officer assignment, restyled',roles:['admin'],note:'The Operations officer assignment list now sits in the premium framed style with a colour-coded initials badge for each officer (same officer, same colour), sorted by vessel. New officer icon on the heading.'},
  {date:'2026-07-15',t:'up',title:'Cost & idle burn, redesigned',roles:['all'],note:'The Cost & idle burn table now sorts cheapest-first, sits in the same premium framed style as ROB & endurance, carries the fuel icon, and shows Idle % as a colour-coded bar (with the standby L/hr underneath when it’s a waste signal) so the heavy idlers stand out.'},
  {date:'2026-07-15',t:'up',title:'Today’s brief, redesigned',roles:['all'],note:'Today’s brief is no longer a plain bullet list — each item is now a clean card with a colour-coded category tag (AI flag · Low fuel · High burn) and a severity stripe down the side, so the most urgent items read at a glance. New report icon on the heading.'},
  {date:'2026-07-15',t:'up',title:'ROB & endurance, redesigned',roles:['all'],note:'The ROB & endurance table now has a premium framed look, a new ship icon, and “Days left” is shown as a colour-coded bar — short and red means call now, long and green means plenty. The burn-rate columns now show how many times over the engine’s expected rate a vessel is running (e.g. “2.3×”), so waste jumps out. Fuel consumed per vessel got the fuel icon too.'},
  {date:'2026-07-15',t:'up',title:'Premium Action queue + map legend icons',roles:['all'],note:'The “Call now / Review / Watch” tags in the Action queue are redesigned — clean tinted capsules with a severity dot, and “Call now” gently pulses so the urgent one stands out. The Live GPS map legend and the Action queue heading now use the crisp check and warning icons instead of emoji.'},
  {date:'2026-07-15',t:'fix',title:'Off-hire cost now priced by date',roles:['admin'],note:'The Off-hire burn peso figure and the Idle cost column now value each litre at the fuel price in effect on the day it was burned — the same date-accurate method the total Fuel cost already uses. Before, off-hire fuel was valued at the vessel’s blended average price, which drifted when the bunker price changed mid-period.'},
  {date:'2026-07-15',t:'up',title:'Overview shows the map + roomier spacing',roles:['all'],note:'The Overview now ends with the Live GPS map, sitting below Today’s brief so you get the full picture in one place (it also still has its own Map tab). Fixed the cramped gap under the Fleet status table.'},
  {date:'2026-07-15',t:'new',title:'Map tab in the sidebar',roles:['all'],note:'The Live GPS map now has its own “Map” tab in the sidebar, so you can jump straight to your vessels on the map. It fills the width on desktop and stacks cleanly on phones. When the sidebar is collapsed, a small live fleet minimap appears at the bottom of the rail — click it to jump to the full map.'},
  {date:'2026-07-15',t:'fix',title:'Forgot password now works end to end',roles:['all'],note:'“Forgot password?” sends a reset email; clicking the link now brings you back into the app and lets you set a new password (before, the link had nowhere to land so the reset never finished). For security, passwords are never shown or stored in readable form — a reset is the only way to recover access.'},
  {date:'2026-07-15',t:'up',title:'Live-updating GPS map',roles:['all'],note:'Vessel positions now refresh on their own about every minute, so the map and minimap stay current without a manual refresh. Your selected vessel and zoom stay put while the ships move — it no longer snaps back to the whole fleet on each update.'},
  {date:'2026-07-13',t:'new',title:'Live clock in the header',roles:['all'],note:'The dashboard header now shows a live clock with the day and date, sitting beside your name. It uses a 12-hour format (AM/PM) and always reads Philippine time no matter where you open it from.'},
  {date:'2026-07-13',t:'fix',title:'Report times now show correct Philippine time',roles:['all'],note:'Report times were showing 8 hours ahead — a “1230H” report appeared as 8:30 PM instead of 12:30 PM (the vessel’s Philippine local time was being treated as UTC). Times are now stored and shown correctly in PH time; the date was already correct. Existing reports were re-aligned in one pass.'},
  {date:'2026-07-13',t:'fix',title:'Report count stays put — duplicate reports removed',roles:['all'],note:'The total report count jumped around each time you pressed Refresh (e.g. 1,523 then 1,386) and Fleet status kept reshuffling, because some reports had been saved more than once. Removed the duplicates (now exactly one row per vessel per report time) so the numbers are stable and accurate, and added a safeguard so a report can’t be double-saved again.'},
  {date:'2026-07-13',t:'fix',title:'Report dates read the vessel’s own header date',roles:['all'],note:'Some reports (e.g. Viana) showed on the wrong day — a report headed “13 July” could appear as the 12th, so a vessel looked like it hadn’t reported yet today. Two causes fixed: the date reader now understands dates written with no space (“13JULY”) and takes the report’s header date instead of a stray date further down the message; and reports sent in the early morning (Philippine time) are no longer bumped back a day. Existing reports were re-dated to match.'},
  {date:'2026-07-13',t:'new',title:'Alarm when reports stop arriving',roles:['all'],note:'If the whole fleet goes silent for more than 18 hours — a sign the data pipeline has broken — the dashboard now shows a loud red warning at the top and turns the status dot red, instead of quietly showing an old date. This is what would have caught the recent 19-day gap on day one.'},
  {date:'2026-07-13',t:'fix',title:'Missing reports from Jun 24 onward restored',roles:['all'],note:'Reports were still arriving from the vessels but a broken step meant they never turned into dashboard entries, so the fleet looked frozen at 24 June. The ~19-day backlog (465 reports across 10 vessels, through 12 July) has been recovered and now shows in Fleet status, the report log and all charts.'},
  {date:'2026-07-13',t:'fix',title:'Fuel-per-vessel chart readable on phones',roles:['admin','ops'],note:'On phones the vessel names under the “Fuel consumed per vessel” chart ran together into one unreadable smear. The chart now flips to horizontal bars on phones — one vessel per row with its name and figure alongside (top 10 by burn) — so every entry is legible. Desktop keeps the vertical bars.'},
  {date:'2026-07-13',t:'fix',title:'Report log count reads correctly for one report',roles:['all'],note:'The report-log counter said “1 reports” — it now reads “1 report”.'},
  {date:'2026-07-11',t:'fix',title:'Hire timeline shows bars on mobile',roles:['admin','ops'],note:'On phones the hire timeline listed every vessel but the coloured bars had collapsed to nothing, so the rows looked empty. The bars now show at full height on mobile.'},
  {date:'2026-07-11',t:'fix',title:'Anomaly pop-up no longer leaks / errors',roles:['admin','ops'],note:'Opening and closing the anomaly detail pop-up a few times left its mini-chart running in the background each time, which eventually threw script errors as you moved the mouse. The chart is now properly cleaned up whenever the pop-up closes, and clicking a chart bar to focus a vessel no longer risks the same kind of error.'},
  {date:'2026-07-11',t:'fix',title:'Fuel per voyage readable on phones',roles:['admin','ops'],note:'On phones the fuel-per-voyage chart crammed 24 bars into a narrow screen, smearing the labels together. It now shows the top 10 voyages on mobile so each bar and label is legible; the full set still shows on larger screens.'},
  {date:'2026-07-11',t:'fix',title:'Date pickers no longer error on mobile',roles:['cadet','ops','admin'],note:'On phones the calendar fields threw a script error because the mobile date picker has no pop-up calendar to attach the Clear button to. Fixed — the fields now open the phone’s native date picker cleanly.'},
  {date:'2026-07-11',t:'up',title:'Hire timeline: table view + better on mobile',roles:['admin','ops'],note:'The hire timeline has a new “Table view” button that lists every on-hire / off-hire / drydock / idle stretch with dates, length in days and report count — click a row to drill into that vessel. On phones the timeline now stacks each vessel’s name above its own full-width bar instead of cramming into a narrow column.'},
  {date:'2026-07-11',t:'up',title:'Clearer fleet fuel & hire timeline charts',roles:['admin','ops'],note:'The fleet fuel bars use stronger, easier-to-read colours in dark mode, and any vessel with high idle burn is now spotlighted with a ⚠ marker and outline — not colour alone — so problem vessels stand out even at a glance or for colour-blind readers. The hire timeline now labels the ⚠ idle state in its legend and highlights idle stretches so money-burning idle time is easy to spot.'},
  {date:'2026-07-11',t:'fix',title:'Anomaly detail no longer overlaps on phones',roles:['admin','ops'],note:'On mobile the long detail text spilled out of its column and printed on top of the vessel, location and status columns, making the row unreadable. The detail now wraps inside its own column so the table scrolls cleanly with nothing overlapping.'},
  {date:'2026-07-11',t:'fix',title:'Tidier stats grid on every screen',roles:['all'],note:'The summary stat tiles used one oversized first tile, which left a lone tile stranded in a half-empty row on phones and mid-size screens. All tiles are now equal-sized and reflow into clean, even rows at any width.'},
  {date:'2026-07-11',t:'fix',title:'Tidier anomaly detail text',roles:['admin','ops'],note:'The detail column was justified, which stretched short lines into big uneven gaps between words. It now reads as clean, natural left-aligned text.'},
  {date:'2026-07-11',t:'up',title:'Refined flag badges',roles:['admin','ops'],note:'The recurring-flag and anomaly badges get a subtler, more premium finish — a soft highlight and a gently glowing status dot in each flag’s own colour. Critical (severity-3) flags now carry a stronger red glow so the most urgent ones stand out at a glance.'},
  {date:'2026-07-11',t:'up',title:'Polished fleet health tiles',roles:['admin','ops'],note:'The fleet health panel gets its own icon and cleaner, more refined stat tiles — bigger numbers, quieter labels, and a subtle lift on hover.'},
  {date:'2026-07-11',t:'up',title:'Cleaner repeat offenders list',roles:['admin','ops'],note:'The repeat offenders watch-list gets its own icon and the same refined, minimal table style, and now sorts by Last seen so the most recent recurring flags sit at the top. Each “times” count draws a little bar so the worst-repeating vessels jump out, and the list is now paged so it never runs long.'},
  {date:'2026-07-11',t:'up',title:'Cleaner operations officer scorecard',roles:['admin','ops'],note:'The scorecard gets its own icon and a more refined, minimal table style, with the open-flags status shown as a small clean dot instead of an emoji. Idle burn % is now colour-coded — blue when healthy, amber past 45%, red past 65% — so a heavy idler stands out at a glance.'},
  {date:'2026-07-11',t:'fix',title:'Hover highlights show in light mode',roles:['all'],note:'In light mode, hovering a table row, a summary card, or a map legend key gave almost no feedback — hard to tell what you were pointing at. They now get a clear blue highlight, matching dark mode.'},
  {date:'2026-07-11',t:'up',title:'Cleaner sign-in screen',roles:['all'],note:'The PNL logo on the welcome panel drops its white box and sits straight on the blue, and the light/dark button now moves out of the way of the “Create Account” heading on the sign-up view.'},
  {date:'2026-07-11',t:'up',title:'Livelier loading screen',roles:['all'],note:'The startup ship now draws itself in, rides a set of flowing waves with smoke curling from its funnel, and the company name shimmers — a warmer few seconds while the dashboard loads.'},
  {date:'2026-07-11',t:'fix',title:'Charterer always shows after saving',roles:['admin'],note:'A charterer whose name matched the period’s note was hidden as “—” in the charter table, even though it saved. It now shows whenever set.'},
  {date:'2026-07-10',t:'up',title:'Latest bot report shows live timing',roles:['all'],note:'The “Received … ago” on the latest-report strip now counts up on its own instead of freezing at whatever it said when the page loaded.'},
  {date:'2026-07-10',t:'up',title:'Reports appear the moment they arrive',roles:['all'],note:'New reports used to wait up to five minutes to cross from the old system into this one. They now copy across the instant they land, and a nightly audit compares the two systems row by row so nothing can quietly go missing.'},
  {date:'2026-07-10',t:'fix',title:'Shared password removed',roles:['all'],note:'The dashboard used to accept an old shared password in the web address — anyone who had that link could read the whole fleet, and a second password unlocked admin prices. Both are gone. Your own account login is now the only way in, and admin is decided by your account, not by a link.'},
  {date:'2026-07-10',t:'fix',title:'Report log really is newest first',roles:['all'],note:'The log was ordered by when a report landed in the system, not by the report time shown in the “When” column — so backfilled reports appeared out of place. It now sorts on the date you see.'},
  {date:'2026-07-10',t:'fix',title:'Vessel names with punctuation',roles:['all'],note:'A vessel named with an apostrophe (say “O’Brien”) used to break every click-to-open row in its table. Names are now handled safely everywhere they appear.'},
  {date:'2026-07-10',t:'fix',title:'Date fields reject bad dates',roles:['cadet','ops','admin'],note:'A charter or price date that isn’t a real calendar date (or an end date before the start) is now caught before saving. If the calendar ever fails to load, the fields fall back to your phone or browser’s own date picker instead of a plain text box.'},
  {date:'2026-07-10',t:'fix',title:'Edits on the old system now carry over',roles:['admin'],note:'The catch-up sync from the old site had stopped part-way through, so changes made there never reached this dashboard. Fixed and re-run.'},
  {date:'2026-07-10',t:'up',title:'Needs attention, redesigned',roles:['all'],note:'Each line now shows the vessel, a bar sized against the worst case in that group, and the figure itself. Click any line to drill into that vessel. New icon on the heading.'},
  {date:'2026-07-10',t:'up',title:'Compliance follows each vessel’s own rhythm',roles:['all'],note:'“Late” and “Silent” are now measured against how often that vessel usually reports, not one fixed 14/24/48-hour rule. A vessel that reports every 4 hours is flagged after 12h of quiet; a slower one isn’t nagged. Hover the status to see its bands.'},
  {date:'2026-07-10',t:'fix',title:'Filters survive a live refresh',roles:['all'],note:'When new data arrives on its own, the Vessel and Company pickers stay on your selection instead of snapping back to “All”. The ↻ Refresh button still clears them and shows the whole fleet.'},
  {date:'2026-07-10',t:'fix',title:'Report log “no matches”',roles:['all'],note:'Searching the report log for something that isn’t there now says so, instead of showing an empty table.'},
  {date:'2026-07-10',t:'fix',title:'Readable anomaly heatmap in light mode',roles:['all'],note:'The 30-day strip in the Vessel anomaly tracker was washed out on white — the cells are now slightly larger, outlined and use a darker warm ramp, so a flag is easy to spot.'},
  {date:'2026-07-10',t:'up',title:'Fuel price book icon',roles:['admin'],note:'Swapped the emoji in the Fuel price book heading for the same crisp fuel icon.'},
  {date:'2026-07-10',t:'new',title:'Premium calendar picker',roles:['cadet','ops','admin'],note:'Picking a charter start/end date (or a fuel price date) now opens a calendar that matches the dashboard in light and dark, with a Clear button. Phones still get the familiar native picker.'},
  {date:'2026-07-10',t:'up',title:'Charts that suit dark mode',roles:['all'],note:'The per-voyage vessel colours and the fuel bars now switch to a softer palette on dark, so the charts no longer look muddy. Flipping the theme repaints them straight away.'},
  {date:'2026-07-10',t:'up',title:'Fuel per voyage icon',roles:['all'],note:'Swapped the emoji in the Fuel per voyage heading for a crisp icon.'},
  {date:'2026-07-09',t:'up',title:'Clearer anomaly tracker',roles:['all'],note:'The 30-day mini-heatmap now reads clearly in dark mode (empty days recede, real flags pop on a warm scale), and Trend is a premium “Improving / Worsening / Flat” chip. New icon.'},
  {date:'2026-07-09',t:'up',title:'Anomaly watch polish',roles:['all'],note:'New icon, page-through the list, justified detail text, green “Open” status, and refined flag tags that look clean in light and dark.'},
  {date:'2026-07-09',t:'up',title:'Clearer compliance status',roles:['all'],note:'Reporting compliance now reads “On Track”, “Late” (amber, 14–24h), “Silent” orange (24–48h) and “Silent” red (over 48h). New compliance + charter icons; fixed the report-log icon colours in dark mode.'},
  {date:'2026-07-09',t:'new',title:'Search the report log',roles:['all'],note:'Added a search box to the report log — filter by vessel, location or who reported it. Also swapped the header emoji for a crisp icon.'},
  {date:'2026-07-09',t:'up',title:'Smoother, more premium motion',roles:['all'],note:'The sidebar tabs and overview cards now glide in on load, and the sidebar Updates / Log out buttons are cleaner and aligned.'},
  {date:'2026-07-09',t:'up',title:'Nicer date fields',roles:['cadet','ops','admin'],note:'The charter start/end date fields got a premium look — rounded, a cleaner calendar button, and a clear focus highlight.'},
  {date:'2026-07-09',t:'fix',title:'Charter form keeps your vessel',roles:['cadet','ops','admin'],note:'After adding a period the vessel picker stays on the same vessel instead of snapping back to the first one.'},
  {date:'2026-07-09',t:'up',title:'Richer dark mode',roles:['all'],note:'Dark mode got deeper, subtly tinted backgrounds, softer muted colours, white-based text that blends with the tint, and clearer hover/focus states so buttons and rows no longer disappear.'},
  {date:'2026-07-09',t:'up',title:'Premium Live GPS map',roles:['all'],note:'Refreshed the Live GPS map — a satellite icon, a clean control bar, a chip legend, roomier spacing and a softer framed map. Fixed the vessel dropdown overflowing the panel on narrow screens.'},
  {date:'2026-07-09',t:'fix',title:'“Last update” no longer cut off',roles:['all'],note:'Tightened the Fleet status columns so Voyage and Last update always stay visible next to the map.'},
  {date:'2026-07-09',t:'up',title:'Ship icons',roles:['all'],note:'Fleet status and the GPS “list of vessels” now use a crisp ship icon instead of an emoji.'},
  {date:'2026-07-09',t:'up',title:'Tidier Fleet status',roles:['all'],note:'Long locations and charterer names no longer wrap into ragged multi-line rows in Fleet status — each sits on one clean line; hover to read the full text.'},
  {date:'2026-07-09',t:'fix',title:'Charterer shows in Fleet',roles:['cadet','ops','admin'],note:'A charterer you enter on a charter period now appears in Fleet status right away — it used to lag until the next refresh.'},
  {date:'2026-07-09',t:'fix',title:'Charter “Created” date restored',roles:['cadet','ops','admin'],note:'Older charter rows that were missing a Created date now show one.'},
  {date:'2026-07-09',t:'up',title:'Premium report-bot badge',roles:['all'],note:'The “latest report via bot” banner now uses a crisp report icon in a premium badge instead of an emoji.'},
  {date:'2026-07-09',t:'up',title:'Pick any update date',roles:['all'],note:'What’s new now has a date dropdown to jump straight to any day’s changes.'},
  {date:'2026-07-07',t:'fix',title:'Security hardening',roles:['all'],note:'Any text you type (notes, remarks, names, locations) is now safely displayed everywhere — closed a script-injection hole in the tables.'},
  {date:'2026-07-07',t:'up',title:'Snappier dashboard',roles:['all'],note:'Fleet status no longer re-crunches the whole fleet per row — quicker renders.'},
  {date:'2026-07-07',t:'up',title:'Premium fuel charts',roles:['all'],note:'The fuel charts got gradient bars, clear value labels and click-to-focus. On the per-voyage chart each vessel now has its own colour (matched on the chips + table) so it’s easy to read.'},
  {date:'2026-07-07',t:'up',title:'Polished hire timeline',roles:['all'],note:'The Gantt hire timeline now has rounded bars, subtle depth and cleaner date labels.'},
  {date:'2026-07-07',t:'up',title:'Off-hire burn table',roles:['all'],note:'Sorted smallest-first and given a cleaner premium look.'},
  {date:'2026-07-07',t:'new',title:'Charter table upgrades',roles:['ops','admin','cadet'],note:'Added a Created date, premium Edit/Remove buttons, and a 📝 you can click to read every remark.'},
  {date:'2026-07-07',t:'fix',title:'Voyage shows right away',roles:['ops','admin'],note:'A voyage number you set now appears in Fleet status immediately.'},
  {date:'2026-07-07',t:'fix',title:'Fleet & bot times match',roles:['all'],note:'Fleet status “last update” now uses the same clock as the “latest report via bot” banner.'},
  {date:'2026-07-07',t:'up',title:'Cleaner, more premium look',roles:['all'],note:'Refreshed the whole dashboard — calmer colours, rounded cards, a single blue accent and subtle motion.'},
  {date:'2026-07-07',t:'new',title:'Charterer hidden from non-admins',roles:['admin'],note:'The charterer/client name in the charter table now shows only to admins.'},
  {date:'2026-07-07',t:'new',title:'Charter remarks (internal)',roles:['ops','admin','cadet'],note:'New private Remarks field on a charter period — for internal notes. Shows a 📝 on the row (hover to read); never printed in the table.'},
  {date:'2026-07-07',t:'fix',title:'Charter “Last edit”',roles:['ops','admin','cadet'],note:'Editing a charter now shows today’s date and your name right away (it was serving a cached old value).'},
  {date:'2026-07-07',t:'fix',title:'Report log going blank',roles:['all'],note:'The report log no longer turns blank while scrolling.'},
  {date:'2026-07-07',t:'up',title:'Clearer status names',roles:['all'],note:'Hire statuses now read “On Hire”, “Off Hire”, “Idle” and “Dry Dock”.'},
  {date:'2026-07-07',t:'new',title:'Mobile navigation',roles:['all'],note:'On phones the menu is now a clean slide-in drawer with your profile, updates and log out; tap your badge or the ☰ button.'},
  {date:'2026-07-06',t:'new',title:'Profile, theme & log out in the sidebar',roles:['all'],note:'Your photo + name, the light/dark switch, Updates and Log out now sit together at the bottom of the sidebar. Cadet view gets the same sidebar too.'},
  {date:'2026-07-06',t:'fix',title:'Cut-off name',roles:['all'],note:'Your name now shows in full next to your photo — it was being clipped to just the initials.'},
  {date:'2026-07-06',t:'new',title:'Side navigation',roles:['all'],note:'On desktop the section tabs now sit in a left sidebar for quicker jumping between views; on phone they stay along the top.'},
  {date:'2026-07-06',t:'up',title:'Smoother performance',roles:['all'],note:'Hover tooltips and scrolling are rate-limited so the dashboard stays smooth even with a large fleet.'},
  {date:'2026-07-06',t:'fix',title:'Dark mode fixes',roles:['all'],note:'Report details are now readable in dark mode (the values used to wash out), and the “Back to log” button is clearly visible.'},
  {date:'2026-07-06',t:'up',title:'Frosted loading screen',roles:['all'],note:'The startup screen now uses a glass look that matches your light or dark theme.'},
  {date:'2026-07-06',t:'fix',title:'Cleaner “Last edit”',roles:['cadet','ops','admin'],note:'Charter rows only show an editor once they’ve actually been edited — no more misleading dates on untouched rows.'},
  {date:'2026-07-06',t:'new',title:'Cadet corrections',roles:['ops','admin'],note:'“Corrected by” now includes Cadet, so cadet corrections are attributed correctly.'},
  {date:'2026-07-06',t:'fix',title:'Voyage no. sticks',roles:['ops','admin'],note:'Adding a voyage number to a corrected report no longer disappears after a refresh.'},
  {date:'2026-07-04',t:'new',title:'Live updates',roles:['all'],note:'The dashboard now refreshes the instant a new report arrives — no waiting, no manual refresh.'},
  {date:'2026-07-04',t:'fix',title:'More accurate data',roles:['all'],note:'Removed duplicate reports and de-spiked the ROB trend so charts and totals reflect the true numbers.'},
  {date:'2026-07-04',t:'up',title:'Charter list improved',roles:['cadet','ops','admin'],note:'Newest entry shows on top, editing no longer reorders a row, and Notes stay out of Fleet status (separate Charterer and Note boxes). New entries no longer go missing after a refresh.'},
  {date:'2026-07-04',t:'up',title:'Fleet status shows all vessels',roles:['all'],note:'Removed paging on Fleet status — every vessel is visible at once.'},
  {date:'2026-07-04',t:'up',title:'Even lighter & faster',roles:['all'],note:'Trimmed heavy icon files — the app loads quicker and updates deploy faster.'},
  {date:'2026-07-04',t:'fix',title:'Sticky tooltip',roles:['all'],note:'The hire-timeline hover tooltip no longer stays stuck on screen after you move away or click a bar.'},
  {date:'2026-07-03',t:'up',title:'Much faster on every device',roles:['all'],note:'Tab icons are now tiny — the app loads far lighter on phone, tablet and PC (no more lag).'},
  {date:'2026-07-03',t:'fix',title:'Blank tab icons',roles:['all'],note:'Overview and Vessel tabs were missing their icons — restored.'},
  {date:'2026-07-03',t:'up',title:'Cleaner tables on mobile',roles:['all'],note:'No more grey highlight box when tapping a table header or row.'},
  {date:'2026-07-03',t:'up',title:'5 rows per page',roles:['all'],note:'Fleet status and Reporting compliance now page 5 at a time.'},
  {date:'2026-07-03',t:'new',title:'Profile photos',roles:['all'],note:'Tap your badge to upload a photo — it shows on your account and beside your charter edits.'},
  {date:'2026-07-03',t:'new',title:'Charter “Last edit”',roles:['cadet','ops','admin'],note:'Every charter row now shows who last edited it, with their photo, date and time.'},
  {date:'2026-07-03',t:'fix',title:'Deleted charters stay deleted',roles:['cadet'],note:'Removing a charter/status no longer comes back after a data sync.'},
  {date:'2026-07-03',t:'new',title:'Voyage on report correction',roles:['ops','admin'],note:'When correcting a report you can now set the voyage number — it appears in Fleet status.'},
  {date:'2026-07-03',t:'new',title:'Costs are admin-only',roles:['admin'],note:'Peso prices and values are hidden from operations and cadet views (server + screen).'},
  {date:'2026-07-02',t:'up',title:'Fresh look',roles:['all'],note:'Animated tab icons, new dashboard font, and loading skeletons.'}
];
var UPTYPE={new:'New',fix:'Fixed',up:'Improved'};
function visibleUpdates(){var role=sessionStorage.getItem('pnlrole')||'ops';
  if(role==='admin')return UPDATES; // admin sees everything
  return UPDATES.filter(function(u){return u.roles.indexOf('all')>=0||u.roles.indexOf(role)>=0;});}
function openUpdates(){if($('upModal'))return;var list=visibleUpdates(),role=sessionStorage.getItem('pnlrole')||'ops';
  var rlbl={cadet:'Cadet',ops:'Operations',admin:'Admin'}[role]||role;
  var items=list.length?list.map(function(u){var tags=u.roles.indexOf('all')>=0?'<span class="uptag all">Everyone</span>':u.roles.map(function(r){return '<span class="uptag">'+({cadet:'Cadet',ops:'Ops',admin:'Admin'}[r]||r)+'</span>';}).join('');
    return '<div class="upitem" data-d="'+u.date+'"><div class="uptop"><span class="uptitle"><span class="uptype '+(u.t||'up')+'">'+(UPTYPE[u.t]||'Improved')+'</span>'+u.title+'</span><span class="update">'+new Date(u.date).toLocaleDateString([],{month:'short',day:'numeric',year:'numeric'})+'</span></div><div class="upnote">'+u.note+'</div><div class="uptags">'+(role==='admin'?tags:'')+'</div></div>';}).join(''):'<div class="hint" style="padding:8px 0">No updates for your view yet.</div>';
  // date filter dropdown — native select of every update day, lets employees jump to what changed on a given day
  var dates=list.map(function(u){return u.date;}).filter(function(d,i,a){return a.indexOf(d)===i;});
  var chips='<div class="upchips" style="margin-bottom:12px"><select class="premsel" onchange="upFilter(this.value)"><option value="">All dates</option>'+dates.map(function(d){return '<option value="'+d+'">'+new Date(d).toLocaleDateString([],{month:'short',day:'numeric',year:'numeric'})+'</option>';}).join('')+'</select></div>';
  var ov=document.createElement('div');ov.id='upModal';ov.className='avwrap';
  ov.innerHTML='<div class="avcard upcard"><div class="avhead"><div class="avtitle"><img src="asset/update.png" class="upd-ico" style="width:18px;height:18px;vertical-align:-3px;margin-right:6px">What’s new <span class="uphdr">— '+rlbl+' view</span></div><button class="avx" onclick="document.getElementById(\'upModal\').remove()" aria-label="Close">×</button></div>'+chips+'<div class="uplist">'+items+'</div></div>';
  document.body.appendChild(ov);ov.onclick=function(e){if(e.target===ov)ov.remove();};}
function upFilter(d){var m=document.getElementById('upModal');if(!m)return;m.querySelectorAll('.upitem').forEach(function(it){it.style.display=(!d||it.dataset.d===d)?'':'none';});}
// ponytail: removed Face ID (bio*) — it cached the old shared password in localStorage to replay it; incompatible with per-user email auth. Re-add later against Supabase refresh tokens if wanted.
try{localStorage.removeItem('bioCred');localStorage.removeItem('bioPw');localStorage.removeItem('pnlpass');localStorage.removeItem('pnladminpass');localStorage.removeItem('pnlcadetpass');}catch(e){} // scrub old stored passwords
function $(id){return document.getElementById(id);}
function showLoader(on){var l=$('loader');if(l)l.style.display=on?'flex':'none';}
// pill pagination — one helper for every long table. _pg holds the current page per table key.
var _pg={};
function pageWrap(key,arr,per){per=per||20;var pages=Math.max(1,Math.ceil(arr.length/per));var n=Math.min(_pg[key]||1,pages);_pg[key]=n;return {rows:arr.slice((n-1)*per,n*per),nav:pgNav(key,n,pages,arr.length)};}
function pgNav(key,n,pages,total){if(pages<=1)return '';var nums=[],add=function(p){if(p>=1&&p<=pages&&nums.indexOf(p)<0)nums.push(p);};
  add(1);add(2);add(n-1);add(n);add(n+1);add(pages-1);add(pages);nums.sort(function(a,b){return a-b;});
  var s='<div class="pgbar"><button class="pgpill" '+(n<=1?'disabled':'onclick="goPage(\''+key+'\','+(n-1)+')"')+'>‹</button>',last=0;
  nums.forEach(function(p){if(last&&p-last>1)s+='<span class="pgdots">…</span>';s+='<button class="pgpill'+(p===n?' on':'')+'" onclick="goPage(\''+key+'\','+p+')">'+p+'</button>';last=p;});
  return s+'<button class="pgpill" '+(n>=pages?'disabled':'onclick="goPage(\''+key+'\','+(n+1)+')"')+'>›</button><span class="pghint">'+total+' total</span></div>';}
function goPage(key,n){_pg[key]=n;var f={charter:renderCharters,log:renderLog,compliance:function(){renderCompliance(filtered());},fleet:renderFleet,anom:function(){renderAnom(filtered());},repeat:function(){renderRepeatOffenders(filtered());}};if(f[key])f[key]();}
function filtered(){const co=fCompany.value,ve=fVessel.value,pd=+fPeriod.value,fu=fFuel.value;let cut=0;
  if(pd){const m=Math.max(...ROWS.map(r=>+new Date(r.report_ts)));cut=m-pd*864e5;}
  return ROWS.filter(r=>(!co||r.company===co)&&(!ve||r.vessel===ve)&&(!fu||r.fuel_type===fu)&&(!pd||+new Date(r.report_ts)>=cut));}
var _bvMemo={rs:null,m:null}; // ponytail: render() fans out to ~6 callers that each re-grouped+sorted the whole fleet; same filtered() array per render → memo by reference
function byVessel(rs){if(_bvMemo.rs===rs)return _bvMemo.m;const m={};rs.forEach(r=>{(m[r.vessel]=m[r.vessel]||[]).push(r);});for(const k in m)m[k].sort((a,b)=>(new Date(a.report_ts)-new Date(b.report_ts))||(new Date(a.created_at||0)-new Date(b.created_at||0)));_bvMemo.rs=rs;_bvMemo.m=m;return m;}
function normLoc(s){return (s||'').toUpperCase().replace(/[^A-Z0-9]/g,'');}
function locTokens(s){return (s||'').toUpperCase().replace(/[^A-Z0-9 ]/g,' ').split(/\s+/).filter(function(w){return w.length>=4&&['ANCHORAGE','BERTH','PORT','AREA','SHIPSIDE','TERMINAL','JETTY','PIER','WHARF','SHIPYARD','VICINITY','ISLAND','ISLANDS','POINT','BOUND','UNDERWAY'].indexOf(w)<0;});}
function tokSame(a,b){if(a===b)return true;if(Math.abs(a.length-b.length)>1)return false;var m=a.length,n=b.length,i=0,j=0,diff=0;while(i<m&&j<n){if(a[i]===b[j]){i++;j++;}else{diff++;if(diff>1)return false;if(m>n)i++;else if(n>m)j++;else{i++;j++;}}}return (diff+(m-i)+(n-j))<=1;}
function locMoved(a,b){var re=/\b(TO|BOUND|UNDERWAY|PROCEED|SAILING|EN ?ROUTE|STEAMING|APPROACH)\b/i;if(re.test(a||'')||re.test(b||''))return true;var ta=locTokens(a),tb=locTokens(b);if(!ta.length||!tb.length)return false;for(var i=0;i<ta.length;i++)for(var j=0;j<tb.length;j++)if(tokSame(ta[i],tb[j]))return false;return true;}
function isUnderway(s){return /\b\d+(\.\d+)?\s*(n\.?\s?m\.?|nm|nautical|naut\.?|miles?)\b/i.test(s||'')||/\b\d{1,3}\s*[°º]\s*\d/.test(s||'');}
function isSailing(prev,cur,leg){return leg==='sea'||isUnderway(cur)||isUnderway(prev)||locMoved(prev,cur);}
function deOutlier(a){if(!a||a.length<3)return a||[];var out=[a[0]];for(var i=1;i<a.length-1;i++){var p=a[i-1].rob,c=a[i].rob,n=a[i+1].rob;var blip=Math.abs(p-n)<0.25*Math.max(p,n,1);var lo=(p-c>2000)&&(n-c>2000);var hi=(c-p>2000)&&(c-n>2000);if(blip&&(lo||hi))continue;out.push(a[i]);}out.push(a[a.length-1]);return out;}
// A >100x collapse of a five-figure ROB between two reports is a KL/L unit typo, never fuel burned.
// Phil Cebu wrote "(F.O.) = 774 KL" for 774 L; the KL->L convert stored 774,000, and the step down to
// 774 booked 773,226 L of phantom burn — 58% of the whole fleet's total, ~PHP 58M of phantom cost.
// Neither existing guard caught it: 'Impossible burn' needs engine specs (maxBurnLph=0 without them) and
// 'Likely typo' needs the ROB to recover next report — this was a permanent level shift.
// ponytail: ratio + absolute floor, not ratio alone — a small tank legitimately drains 100 L -> 1 L.
// Knobs: raise UNIT_MIN if a real vessel ever burns >99% of a five-figure ROB between two reports.
var UNIT_X=100,UNIT_MIN=10000;
function unitError(prev,cur){return prev>0&&cur>0&&prev>=UNIT_X*cur&&(prev-cur)>UNIT_MIN;}
function stats(rs){const g=byVessel(rs),out=[];for(const v in g){const rr=g[v];let consumed=0,cost=0,idle=0,idleH=0,moveH=0,idleL=0,moveL=0,offhire=0,offhireIdle=0,offhireSail=0,offhireCost=0,offhireIdleCost=0;
  const price=+rr[0].price||0,company=rr[0].company;const byf={};rr.forEach(r=>{(byf[r.fuel_type]=byf[r.fuel_type]||[]).push(r);});
  for(const f in byf){const a=deOutlier(byf[f]);for(let i=1;i<a.length;i++){const dr=a[i-1].rob-a[i].rob;if(dr>0&&!unitError(a[i-1].rob,a[i].rob)){const stepCost=dr*(+a[i].price||price);consumed+=dr;cost+=stepCost;var _off=(a[i].hire_status==='off_hire'||a[i].hire_status==='drydock');if(_off){offhire+=dr;offhireCost+=stepCost;}var _ai=a[i].ai_status;const idm=_ai?!(_ai==='sailing'||_ai==='maneuvering'||_ai==='loading'||_ai==='discharging'):!isSailing(a[i-1].location,a[i].location,a[i].leg_status);if(idm)idle+=dr;if(_off){if(idm){offhireIdle+=dr;offhireIdleCost+=stepCost;}else offhireSail+=dr;}
    const h=(new Date(a[i].report_ts)-new Date(a[i-1].report_ts))/36e5;if(h>0&&h<48){if(idm){idleH+=h;idleL+=dr;}else{moveH+=h;moveL+=dr;}}}}}
  const last=rr[rr.length-1],days=(new Date(last.report_ts)-new Date(rr[0].report_ts))/864e5||1,perDay=consumed/days,endur=perDay>0?last.rob/perDay:null;
  const tc=rr.filter(r=>r.total_cons!=null).map(r=>r.total_cons),cnt={};tc.forEach(x=>cnt[x]=(cnt[x]||0)+1);const top=tc.length?Math.max(...Object.values(cnt)):0;const boiler=tc.length>=5?Math.round(100*top/tc.length):null;
  let loss=0;for(const f in byf){const a=deOutlier(byf[f]);for(let i=1;i<a.length;i++){const dr=a[i-1].rob-a[i].rob;if(dr>0&&!unitError(a[i-1].rob,a[i].rob)&&a[i].total_cons!=null&&dr-a[i].total_cons>80)loss+=dr-a[i].total_cons;}}
  out.push({vessel:v,company,consumed,idlePct:consumed?Math.round(100*idle/consumed):0,cost,lastRob:last.rob,perDay,endur,idleLph:idleH?+(idleL/idleH).toFixed(1):null,moveLph:moveH?+(moveL/moveH).toFixed(1):null,boiler,loss,offhire,offhireIdle,offhireSail,offhireCost,offhireIdleCost});}
  return out.sort((a,b)=>b.cost-a.cost);}
function tbl(head,data,S){let h='<table><thead><tr>'+head.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>';
  data.forEach((row,i)=>{h+='<tr'+vAttr(S[i].vessel,{notab:1})+'>'+row.map(c=>'<td>'+c+'</td>').join('')+'</tr>';});return h+'</tbody></table>';}
var GPSTRACK={};
function gpsKnAt(vessel,tsMs){var tr=GPSTRACK[vessel];if(!tr||tr.length<2)return null;var before=null,after=null;for(var i=0;i<tr.length;i++){if(tr[i].t<=tsMs)before=tr[i];else{after=tr[i];break;}}if(!before||!after)return null;if(tsMs-before.t>5400000||after.t-tsMs>5400000)return null;var m=hav(before.lat,before.lng,after.lat,after.lng),hrs=(after.t-before.t)/3600000;if(hrs<=0)return null;return (m/1852)/hrs;}
function scanGpsMismatch(rs){var ev=[],g=byVessel(rs);for(var v in g){if(!GPSTRACK[v]||GPSTRACK[v].length<2)continue;var a=g[v];for(var i=0;i<a.length;i++){var r=a[i],kn=gpsKnAt(v,+new Date(r.report_ts));if(kn==null)continue;var sea=r.leg_status==='sea';if(!sea&&kn>=2.5){ev.push({v:v,ts:r.report_ts,t:'Report ≠ GPS',d:'Reported "'+(r.leg_status||'idle')+'" but GPS shows '+kn.toFixed(1)+' kn — vessel was moving',s:3,loc:r.location,id:r.id,rob:r.rob,prob:(a[i-1]?a[i-1].rob:null),lph:null,hrs:null,gps:+kn.toFixed(1)});}else if(sea&&kn<0.6){ev.push({v:v,ts:r.report_ts,t:'Report ≠ GPS',d:'Reported sailing but GPS stationary ('+kn.toFixed(1)+' kn) — verify status/position',s:2,loc:r.location,id:r.id,rob:r.rob,prob:(a[i-1]?a[i-1].rob:null),lph:null,hrs:null,gps:+kn.toFixed(1)});}}}return ev;}
async function loadGpsTracks(){try{
  var pos=(window._gps&&window._gps.positions)?window._gps:await fetch(GPSAPI+'?pw='+encodeURIComponent(PW)).then(function(r){return r.json();}); // ponytail: reuse loadGPS's positions when ready, else fetch — avoids a duplicate positions call
  if(!pos||!pos.positions)return;var vnames=Array.from(new Set(ROWS.map(function(r){return r.vessel;})));
  var jobs=[]; // ponytail: fetch all vessel routes in parallel; was sequential await (N vessels × ~1s each). Ceiling: N concurrent calls to the GPS proxy — chunk if TrackSolid rate-limits.
  pos.positions.forEach(function(d){if(!d.imei||!d.name)return;var dn=normName(d.name),match=null;for(var vn of vnames){var nv=normName(vn);if(nv&&dn&&(dn.indexOf(nv)>=0||nv.indexOf(dn)>=0)){match=vn;break;}}if(!match)return;
    jobs.push(fetch(GPSAPI+'?pw='+encodeURIComponent(PW)+'&route='+encodeURIComponent(d.imei)+'&days=45').then(function(r){return r.json();}).then(function(tr){if(tr&&tr.track){GPSTRACK[match]=tr.track.map(function(p){return {t:new Date(String(p.gps_time).replace(' ','T')+'Z').getTime(),lat:+p.lat,lng:+p.lng};}).filter(function(p){return p.t&&!isNaN(p.lat)&&!isNaN(p.lng);}).sort(function(a,b){return a.t-b.t;});}}).catch(function(){}));});
  await Promise.all(jobs);
  if(Object.keys(GPSTRACK).length&&window.render)render();}catch(e){}}
var VSPEC={};
function maxBurnLph(v){var s=VSPEC[v];if(!s)return 0;return (+s.me||0)+(+s.aux_sea||0)+(+s.pump||0);}
function expStandbyLph(v){var s=VSPEC[v];if(!s||s.aux_port==null)return null;return +s.aux_port||0;}
function expSailLph(v){var s=VSPEC[v];if(!s)return null;return (+s.me||0)+(+s.aux_sea||0);}
// ---- Speed vs the figure the vessel is held to ------------------------------------------------
// Underway average only: a pair of consecutive reports counts only when BOTH are "sea", so berth,
// anchor and drydock time never dilute the figure. Distance comes from the GPS track already loaded
// for the map, so the crew is never asked to report speed — no new field for them to mistype.
// MAXGAP drops pairs straddling a reporting hole — 3 days between two "sea" reports is not one leg.
//
// TWO DIFFERENT YARDSTICKS, and the wording must follow which one was used:
//   fn      — speed_kn warranted in the Fixture Note for the charter period covering the leg.
//             Falling short of THIS is a contract matter, so the verdict says "Below contract".
//   service — vessels.speed, the hull's own service speed. Three flat tiers across the fleet, the
//             same whoever charters it. Falling short is a slow vessel, NOT a breach, so the verdict
//             says "Below service speed". Never call this one a contract shortfall.
// ponytail: one yardstick per vessel per window, resolved at the LAST underway leg counted. A window
// spanning two charters with different warranties reports the later one — split per period when a
// vessel actually changes fixture mid-window often enough to matter.
var SPEED_TOL=0.5,SPEED_MAXGAP_H=36,SPEED_MINHRS=3;
function reqSpeed(v){var s=VSPEC[v];return s&&s.speed!=null&&+s.speed>0?+s.speed:null;}
// FN figure for the period covering `onDate`, else the vessel's service speed, else nothing.
function speedTarget(v,onDate){
  var c=onDate?curCharter(v,onDate):null,fn=c&&+c.speed_kn>0?+c.speed_kn:null;
  if(fn!=null)return {req:fn,tol:(c.speed_tol_kn!=null&&+c.speed_tol_kn>0)?+c.speed_tol_kn:SPEED_TOL,src:'fn',ch:c};
  var sv=reqSpeed(v);
  return sv!=null?{req:sv,tol:SPEED_TOL,src:'service',ch:null}:{req:null,tol:SPEED_TOL,src:null,ch:null};
}
function speedRows(rs){
  var g={};rs.forEach(function(r){if(r.vessel)(g[r.vessel]=g[r.vessel]||[]).push(r);});
  var out=[];
  for(var v in g){
    var a=g[v].slice().sort(function(x,y){return new Date(x.report_ts)-new Date(y.report_ts);});
    var nm=0,hrs=0,gaps=0,lastLeg=null;
    for(var i=1;i<a.length;i++){
      if(a[i-1].leg_status!=='sea'||a[i].leg_status!=='sea')continue;
      var t0=+new Date(a[i-1].report_ts),t1=+new Date(a[i].report_ts),h=(t1-t0)/3600000;
      if(!(h>0)||h>SPEED_MAXGAP_H)continue;
      lastLeg=a[i].report_ts; // latest underway leg seen, judged or not — picks the yardstick below
      var d=gpsDistBetween(v,t0,t1);
      if(d==null){gaps++;continue;} // underway, but no GPS cover for that stretch
      nm+=d;hrs+=h;
    }
    if(!hrs&&!gaps)continue; // never underway in this window — nothing to judge
    var tg=speedTarget(v,lastLeg?String(lastLeg).slice(0,10):null),act=hrs>=SPEED_MINHRS?nm/hrs:null;
    out.push({v:v,req:tg.req,tol:tg.tol,src:tg.src,act:act,nm:nm,hrs:hrs,gaps:gaps,
      diff:(tg.req!=null&&act!=null)?act-tg.req:null});
  }
  // worst shortfall first — the vessel costing money is the one to call. Unjudgeable rows sink.
  return out.sort(function(x,y){return (x.diff==null?1e9:x.diff)-(y.diff==null?1e9:y.diff);});
}
function speedState(r){if(r.req==null||r.act==null)return null;
  var tol=r.tol||SPEED_TOL;
  if(r.act>=r.req-tol)return 'ok';
  return r.act>=r.req-2*tol?'warn':'hot';}
function speedWhy(r,st){
  if(st){var fn=r.src==='fn';
    return {ok:fn?'Meets contract':'Meets service speed',warn:'Marginal',
            hot:fn?'Below contract':'Below service speed'}[st];}
  if(r.req==null)return 'No speed on record';
  return r.gaps?'No GPS cover for these legs':'Too little underway time';
}
// The basis has to be visible: "Below contract" and "Below service speed" carry very different weight.
function speedBasis(r){
  if(r.src==='fn')return ' <span class="exptag">FN</span>';
  return r.src==='service'?' <span class="exptag">service</span>':'';
}
function renderSpeed(rs){var box=$('spdPerf');if(!box)return;
  var rows=speedRows(rs);
  if(!rows.length){box.innerHTML='<div class="hint">No underway legs in this window — a vessel needs two consecutive reports both marked at sea.</div>';return;}
  var noReq=rows.filter(function(r){return r.req==null;}).length;
  var body=rows.map(function(r){
    var st=speedState(r),num=function(x,d){return x==null?'<span class="hint">—</span>':x.toFixed(d);};
    var diff=r.diff==null?'<span class="hint">—</span>':'<span class="pill '+st+'">'+(r.diff>=0?'+':'')+r.diff.toFixed(1)+'</span>';
    return '<tr'+vAttr(r.v,{notab:1})+'><td><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:'+vesselColor(r.v)+';margin-right:7px;vertical-align:middle"></span>'+esc(r.v)+'</td>'+
      '<td>'+num(r.req,1)+speedBasis(r)+'</td><td>'+(r.act==null?'<span class="hint">—</span>':'<b>'+r.act.toFixed(1)+'</b>')+'</td><td>'+diff+'</td>'+
      '<td>'+Math.round(r.hrs)+'</td><td>'+(r.nm?Math.round(r.nm):'<span class="hint">—</span>')+'</td>'+
      '<td>'+speedWhy(r,st)+'</td></tr>';
  }).join('');
  var noFn=rows.filter(function(r){return r.src==='service';}).length;
  box.innerHTML='<div class="lux"><table><thead><tr><th>Vessel</th><th>Target (kn)</th><th>Actual avg (kn)</th><th>Difference</th><th>Underway (h)</th><th>Distance (nm)</th><th>Verdict</th></tr></thead><tbody>'+body+'</tbody></table></div>'+
    (noFn?'<div class="hint" style="margin-top:9px"><b>'+noFn+'</b> vessel'+(noFn>1?'s are':' is')+' judged against <b>service speed</b>, not a fixture — no warranted speed is recorded on the charter period covering those legs, so a shortfall there is a slow passage, not a contract breach. Add the FN figure in <b>Charter / hire status</b> to judge it as a contract.</div>':'')+
    (noReq?'<div class="hint" style="margin-top:6px">'+noReq+' vessel'+(noReq>1?'s have':' has')+' no speed on record at all — neither a fixture figure nor a service speed.</div>':'');
}
function refTag(actual,exp){if(exp==null)return '';var over=actual!=null&&exp>0&&actual>exp*1.6;var mult=over?' · '+(actual/exp).toFixed(1)+'×':'';return ' <span class="exptag'+(over?' over':'')+'">exp ~'+exp+mult+'</span>';} // over-expected shows the multiple → the waste reads at a glance
// Days-left endurance meter: bar length ∝ days (capped 30d), colour by urgency. Data speaks — short red bar = call now.
function endurMeter(d){if(d==null)return '<span class="hint">—</span>';var cls=d<7?'e-lo':d<14?'e-mid':'e-hi',pct=Math.max(5,Math.min(100,Math.round(d/30*100)));
  return '<div class="emeter '+cls+'"><span class="em-val">'+d.toFixed(1)+'<em>d</em></span><span class="em-track"><i style="width:'+pct+'%"></i></span></div>';}
// Idle-% meter: reuses .emeter but colour is inverted (high idle = bad = red). Shows the L/hr standby rate below when it's a waste signal.
function idleMeter(x){var p=x.idlePct||0,c=idlePillClass(x),cls=c==='hot'?'e-lo':c==='warn'?'e-mid':'e-hi';
  var sub=x.idleLph!=null&&x.idleLph>=100?'<span class="em-sub">'+lit(x.idleLph)+' L/hr</span>':'';
  return '<div class="emeter '+cls+'"><span class="em-val">'+p+'<em>%</em></span>'+sub+'<span class="em-track"><i style="width:'+Math.min(100,p)+'%"></i></span></div>';}
var _scanMemo={rs:null,ev:null}; // ponytail: render() fans out to 6 panels that each rescanned the whole fleet; same filtered() array per render → memo by reference
function scanAnomalies(rs){if(_scanMemo.rs===rs)return _scanMemo.ev;var g=byVessel(rs),ev=[];
  for(var v in g){var rr=g[v],byf={};rr.forEach(function(r){(byf[r.fuel_type]=byf[r.fuel_type]||[]).push(r);});
    var sail=[];for(var f in byf){var a=byf[f];for(var i=1;i<a.length;i++){var h=(new Date(a[i].report_ts)-new Date(a[i-1].report_ts))/36e5,dr=a[i-1].rob-a[i].rob;if(h>0&&h<48&&a[i].leg_status==='sea'&&dr>0)sail.push(dr/h);}}
    sail.sort(function(x,y){return x-y;});var med=sail.length?sail[Math.floor(sail.length/2)]:0;
    for(var f2 in byf){var a2=byf[f2];for(var j=1;j<a2.length;j++){var p=a2[j-1],c=a2[j],h2=(new Date(c.report_ts)-new Date(p.report_ts))/36e5;if(h2<=0||h2>48)continue;var dr2=p.rob-c.rob,standby=c.leg_status!=='sea',perH=dr2/h2,nx=a2[j+1];
      if(unitError(p.rob,c.rob)){ev.push({v:v,ts:c.report_ts,t:'Unit error',d:lit(p.rob)+' L → '+lit(c.rob)+' L in one report — a '+Math.round(p.rob/c.rob)+'× collapse is a KL/L mix-up, not fuel burned. Not counted in burn or cost; fix the entry at source.',s:3,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:null,hrs:Math.round(h2*10)/10});continue;}
      var _ceil=maxBurnLph(v);if(_ceil>0&&dr2>2000&&perH>_ceil*3){var _rec=nx&&nx.rob>c.rob+0.5*dr2&&nx.rob>0.7*p.rob;if(_rec){ev.push({v:v,ts:c.report_ts,t:'Likely typo',d:lit(dr2)+' L drop = '+Math.round(perH)+' L/hr, physically impossible (max ~'+Math.round(_ceil)+' L/hr) and recovered next report — keying error, fix it',s:2,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:Math.round(perH),hrs:Math.round(h2*10)/10});continue;}ev.push({v:v,ts:c.report_ts,t:'Impossible burn',d:Math.round(perH)+' L/hr exceeds this vessel’s max possible ~'+Math.round(_ceil)+' L/hr — data error or unlogged tank transfer, not real consumption',s:3,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:Math.round(perH),hrs:Math.round(h2*10)/10});continue;}
      if(dr2>2000&&nx&&nx.rob>c.rob+0.5*dr2&&nx.rob>0.7*p.rob){ev.push({v:v,ts:c.report_ts,t:'Likely typo',d:lit(dr2)+' L dip that recovered next report — verify & fix the entry',s:2,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:(dr2>0?Math.round(dr2/h2):null),hrs:Math.round(h2*10)/10});continue;}
      if(dr2<-1000){ev.push({v:v,ts:c.report_ts,t:'ROB jumped up',d:'+'+lit(-dr2)+' L — confirm bunkering, else wrong entry',s:2,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:(dr2>0?Math.round(dr2/h2):null),hrs:Math.round(h2*10)/10});continue;}
      if(dr2<=0)continue;
      if(c.total_cons!=null&&dr2-c.total_cons>200)ev.push({v:v,ts:c.report_ts,t:'Unexplained loss',d:lit(Math.round(dr2-c.total_cons))+' L gone beyond reported burn',s:3,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:(dr2>0?Math.round(dr2/h2):null),hrs:Math.round(h2*10)/10});
      if(standby&&dr2>1500&&c.ai_me_justified!==true)ev.push({v:v,ts:c.report_ts,t:'High burn at standby',d:lit(dr2)+' L drop while '+(c.leg_status||'idle')+' — main engine should be off',s:3,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:(dr2>0?Math.round(dr2/h2):null),hrs:Math.round(h2*10)/10});
      if(!standby&&med>0&&perH>med*2&&dr2>800)ev.push({v:v,ts:c.report_ts,t:'Excess burn at sea',d:Math.round(perH)+' L/hr vs ~'+Math.round(med)+' L/hr normal — possible loss en route',s:3,loc:c.location,id:c.id,rob:c.rob,prob:p.rob,lph:(dr2>0?Math.round(dr2/h2):null),hrs:Math.round(h2*10)/10});
    }}}
  ev=ev.concat(scanGpsMismatch(rs)).concat(scanAiConcerns(rs));
  ev.sort(function(a,b){return new Date(b.ts)-new Date(a.ts);});_scanMemo.rs=rs;_scanMemo.ev=ev;return ev;}
function scanAiConcerns(rs){var ev=[],g=byVessel(rs),M={me_idle_waste:['Main engine while idle',3],status_mismatch:['Status mismatch (AI)',2],possible_transfer:['Possible transfer',3]};
  for(var v in g){var a=g[v];for(var i=0;i<a.length;i++){var r=a[i],cc=r.ai_concern;if(!cc||cc==='none'||cc==='data_error'||cc==='high_burn')continue;var m=M[cc];if(!m)continue;ev.push({v:v,ts:r.report_ts,t:m[0],d:(r.ai_summary||cc)+(r.ai_confidence!=null?' (AI '+Math.round(r.ai_confidence*100)+'%)':''),s:m[1],loc:r.location,id:r.id,rob:r.rob,prob:(a[i-1]?a[i-1].rob:null),lph:null,hrs:null,ai:1});}}return ev;}
// bar colours are the severity ramp (hot/warn/ok), not the vessel palette — same theme treatment: muted on dark so they don't glare
// Needs-attention rows: vessel, a bar scaled inside its own group (worst = full), then the number.
// w is the magnitude used for the bar; n is the already-formatted figure. Click drills into the vessel, like every other table.
function attnList(id,items){var box=$(id);if(!box)return;
  if(!items.length){box.innerHTML='<li class="attn-none">Nothing flagged</li>';return;}
  var max=Math.max.apply(null,items.map(function(i){return i.w;}))||1;
  box.innerHTML=items.map(function(i){var pct=Math.max(6,Math.round(100*i.w/max)); // 6% floor so the smallest bar is still a mark, not a dot
    return '<li><button class="attn-row"'+vAttr(i.v)+'>'+
      '<span class="ar-v">'+esc(i.v)+'</span>'+
      '<span class="ar-bar"><i style="width:'+pct+'%"></i></span>'+
      '<span class="ar-n">'+i.n+'<small>'+i.u+'</small>'+(i.sub?'<em>'+i.sub+'</em>':'')+'</span></button></li>';}).join('');}
function idleColor(x){var d=document.documentElement.getAttribute('data-theme')==='dark',hot=d?'#f4515b':'#d92d20',warn=d?'#f0a92c':'#e8a33b',ok=d?'#5b93d6':'#0071e3'; // dark hot/warn were washed-out pink/tan — bumped so danger/caution actually read on the dark surface
  return (x.idlePct>=65||(x.idleLph!=null&&x.idleLph>=100))?hot:(x.idlePct>=45?warn:ok);}
function idlePillClass(x){return (x.idlePct>=65||(x.idleLph!=null&&x.idleLph>=100))?'hot':(x.idlePct>=45?'warn':'ok');}
var ANOMEV=[];
function flagPill(e){var cls=e.t==='Report ≠ GPS'?'indigo':e.t==='Impossible burn'?'slate':e.ai?'teal':(e.s===3?'red':e.s===2?'amber':'green');return '<span class="fpill '+cls+'">'+e.t+'</span>';} // premium theme-aware pill; was hardcoded light hex that looked messy on dark
function renderBrief(S,rs){var box=$('aiBrief');if(!box)return;var now=Date.now();
  var recent=rs.filter(function(r){return r.ai_concern&&r.ai_concern!=='none'&&r.ai_concern!=='data_error'&&(now-+new Date(r.report_ts))<6*864e5;}).sort(function(a,b){return new Date(b.report_ts)-new Date(a.report_ts);});
  var seen={},items=[],nAi=0,lbl={me_idle_waste:'main engine running while idle (should be on aux)',status_mismatch:'reported status doesn’t match what it was actually doing',possible_transfer:'possible fuel transfer out of the tank',high_burn:'burning more than expected'};
  recent.forEach(function(r){var k=r.vessel+'|'+r.ai_concern;if(seen[k]||nAi>=7)return;seen[k]=1;nAi++;items.push({v:r.vessel,msg:r.ai_summary||lbl[r.ai_concern]||r.ai_concern,tag:'AI flag',cls:'red',s:3});});
  S.filter(function(x){return x.endur!=null&&x.endur<7;}).sort(function(a,b){return a.endur-b.endur;}).forEach(function(x){items.push({v:x.vessel,msg:'~'+x.endur.toFixed(1)+' days of fuel left — plan bunkering',tag:'Low fuel',cls:'amber',s:2});});
  S.filter(function(x){return x.idleLph!=null&&x.idleLph>=100;}).forEach(function(x){items.push({v:x.vessel,msg:'high standby burn ('+lit(x.idleLph)+' L/hr while idle) — check engine use',tag:'High burn',cls:'red',s:3});});
  var tot=rs.length,cov=rs.filter(function(r){return r.ai_status;}).length;if($('briefCover'))$('briefCover').textContent=tot?('· '+Math.round(100*cov/tot)+'% AI-verified'):'';
  box.innerHTML=items.length?('<div class="aibrief-head"><span class="cnt">'+items.length+'</span><span class="cnt-lbl">item'+(items.length>1?'s':'')+' need attention</span></div><div class="aibrief">'+items.map(function(i){return '<div class="brow s'+i.s+'"><span class="btag '+i.cls+'">'+i.tag+'</span><div class="brow-txt"><b>'+esc(i.v)+'</b> — '+esc(i.msg)+'</div></div>';}).join('')+'</div>'):'<div class="aibrief-clean">Nothing flagged right now — fleet looks clean ✓</div>';}
function renderAnom(rs){var box=$('anom');if(!box)return;var ev=scanAnomalies(rs),sc={3:'hot',2:'warn',1:'ok'};ANOMEV=ev;
  if(!ev.length){box.innerHTML='<div class="hint">No anomalies in this view ✓</div>';return;}
  var corr={};rs.forEach(function(r){if(r.id!=null)corr[String(r.id)]={by:r.corrected_by,at:r.corrected_at,note:r.handled_note};}); // ported from boss updateJul1: Status (Handled/Open) column
  var stat=function(e){var c=corr[String(e.id)];if(c&&c.by){var tip=(c.by||'')+(c.at?' · '+new Date(c.at).toLocaleString():'')+(c.note?' — '+c.note:'');return '<span class="pill done" style="white-space:nowrap" title="'+String(tip).replace(/"/g,'&quot;')+'">✓ Handled</span>';}return '<span class="pill ok" style="white-space:nowrap">● Open</span>';}; // Open = green (live), Handled = muted (resolved)
  var per=12,pg=pageWrap('anom',ev,per),start=((_pg.anom||1)-1)*per;
  box.innerHTML='<table><thead><tr><th>When</th><th>Vessel</th><th>Officer</th><th>Flag</th><th>Detail</th><th>L/hr</th><th>Where</th><th>Status</th></tr></thead><tbody>'+pg.rows.map(function(e,ix){var gi=start+ix;return '<tr style="cursor:pointer" onclick="anomDetail('+gi+')"><td>'+new Date(e.ts).toLocaleString()+'</td><td>'+esc(e.v)+'</td><td>'+esc(OFFMAP[e.v]||'—')+'</td><td>'+flagPill(e)+'</td><td class="anom-detail">'+esc(e.d)+'</td><td>'+(e.lph!=null?'<b>'+lit(e.lph)+'</b>'+(e.hrs?'<span class="hint"> /'+e.hrs+'h</span>':''):'—')+'</td><td>'+esc(e.loc||'—')+'</td><td>'+stat(e)+'</td></tr>';}).join('')+'</tbody></table>'+pg.nav;}
var ANOMACT={'Likely typo':'A dip that recovered next report = almost certainly a keying error, not lost fuel. Open the report, hit Fix, and correct the ROB. No theft investigation needed.','ROB jumped up':'Fuel went UP. If a bunkering/refuel happened here, confirm the delivery receipt matches the litres added. If no bunkering was scheduled, it is a wrong entry — Fix it.','Unexplained loss':'More fuel disappeared than the vessel reported burning. This is the theft/leak signal. Cross-check against GPS (was it moving?), ask the vessel for the bunker log, and confirm no transfer happened. If it stays unexplained and the new level becomes the baseline, treat as pilferage.','High burn at standby':'Heavy fuel drop while at port/anchor — main engine should be off. Either the report mislabels the status (it was actually sailing), or fuel left the tank while idle. Check GPS for movement; if truly idle, call the vessel.','Excess burn at sea':'Burn rate is more than double this vessel’s normal. Possible dumping en route (barrels over the side) or a gauge/entry error. Check the GPS track for unusual stops and compare with the next 2 reports.','Main engine while idle':'The AI read the report and judged the main engine was running while the vessel was anchored or alongside with no maneuvering reason — it should have been on the auxiliary engine to conserve fuel. Confirm with the vessel and instruct aux-only at standby.','Status mismatch (AI)':'The AI’s reading of the full message disagrees with the simple status label — e.g. the report says port but the narrative shows sailing/maneuvering. Open the full report; the AI summary explains what it actually saw.','Possible transfer':'The AI flagged a likely fuel transfer out of the tank (to another vessel or an unlogged movement) rather than consumption. Cross-check the bunker/transfer log and demand a physical sounding.','Impossible burn':'The drop is faster than this vessel could physically burn even with main engine, generators and cargo pump all running at once. So it is NOT real consumption — it is either a keying error in the ROB, or fuel was physically moved out of the tank (transfer to another vessel, unlogged bunker, or theft). Check the original message; if the next report does not return to the trend line, treat it as a tank event and demand a physical sounding.','Report ≠ GPS':'The crew’s reported status does not match the GPS track. If GPS shows the vessel moving while the report says idle/port/anchor, it was actually sailing — correct the status (any idle-burn flag from this report is false) and note the discrepancy to the officer. If GPS shows it stationary while reported sailing, verify the position; persistent mismatches mean the reports can’t be trusted for this vessel.'};
function closeAnom(){if(window._ANOMC){try{window._ANOMC.destroy();}catch(e){}window._ANOMC=null;} // destroy the chart, not just the modal: a removed canvas with a live chart leaks event listeners that crash on the next mousemove
  var m=document.getElementById('anomModal');if(m)m.remove();}
// "This flag is handled but nothing was miskeyed" — e.g. checked GPS / called the vessel and the
// figure is genuinely right. Records who + why WITHOUT changing a number, so the flag stops reading
// as open. Routes through set:'correct' (note only, no rob) so Status, fleet health, the officer
// scorecard and the audit trail all update through the one path they already use.
// ponytail: the correct handler already writes handled_note + corrected_by; a note-only payload is
// the whole feature. No new endpoint, no new column.
function ackPayload(id,by,reason){return {set:'correct',id:id,by:by,note:(reason||'').trim()||'Reviewed — no data change'};}
function ackBlock(id,cur){
  var esc=function(s){return String(s==null?'':s).replace(/</g,'&lt;').replace(/"/g,'&quot;');};
  if(cur&&cur.corrected_by){
    return '<div class="ackdone">✓ Reviewed by <b>'+esc(cur.corrected_by)+'</b>'
      +(cur.corrected_at?' on '+new Date(cur.corrected_at).toLocaleString():'')
      +(cur.handled_note?' — “'+esc(cur.handled_note)+'”':'')+'</div>';
  }
  return '<div class="ackrow">'
    +'<div class="ackrow-h">Checked it and the figure is correct? Mark it reviewed — this records why, without changing anything.</div>'
    +'<div class="ackrow-in"><input id="ackReason" type="text" class="dlgfld" placeholder="Reason, e.g. confirmed with vessel by radio, ROB is correct" style="margin:0;flex:1">'
    +'<select id="ackBy" class="dlgfld" style="margin:0;width:auto">'+offOpts(cur&&cur.vessel,'— who —')+'</select>'
    +'<button class="lmbtn" onclick="ackReport(\''+id+'\')">Mark reviewed</button></div>'
    +'<div id="ackMsg" class="dlgmsg"></div></div>';
}
function ackReport(id){
  var reason=(document.getElementById('ackReason')||{}).value,by=(document.getElementById('ackBy')||{}).value,m=document.getElementById('ackMsg');
  if(!by){if(m){m.style.color='#b42318';m.textContent='Pick who is marking this reviewed.';}return;}
  if(m){m.style.color='var(--muted)';m.textContent='Saving…';}
  authFetch(CHARTERAPI,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(ackPayload(id,by,reason))})
    .then(function(r){return r.json();}).then(function(d){if(d&&d.error){if(m){m.style.color='#b42318';m.textContent=d.error;}return;}closeAnom();load();})
    .catch(function(){if(m){m.style.color='#b42318';m.textContent='Failed — try again.';}});
}
function anomDetail(ix){var e=ANOMEV[ix];if(!e)return;closeAnom();var doing={sea:'Sailing',anchor:'At anchor',port:'In port',loading:'Loading',discharging:'Discharging',standby:'Standby'};
  var ser=ROWS.filter(function(r){return r.vessel===e.v;}).sort(function(a,b){return new Date(a.report_ts)-new Date(b.report_ts);});
  var ci=-1;for(var i=0;i<ser.length;i++){if(String(ser[i].id)===String(e.id)){ci=i;break;}}
  if(ci<0){for(var k=0;k<ser.length;k++){if(+new Date(ser[k].report_ts)===+new Date(e.ts)){ci=k;break;}}}
  var lo=Math.max(0,ci-5),hi=Math.min(ser.length-1,ci+5),win=ser.slice(lo,hi+1),hit=ci-lo;
  var labels=win.map(function(r){return new Date(r.report_ts).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});});
  var data=win.map(function(r){return r.rob;});
  var pcol=win.map(function(r,i){return i===hit?'#b42318':'#0071e3';}),prad=win.map(function(r,i){return i===hit?6:3;});
  var sc={3:'hot',2:'warn',1:'ok'};
  var cur=win[hit]||{},prev=win[hit-1]||{};
  var rowsHtml='';function add(k,val){if(val===undefined||val===null||val==='')return;rowsHtml+='<tr><td class="lmk lmk-tight">'+k+'</td><td class="lmv lmv-tight">'+val+'</td></tr>';}
  add('Vessel',e.v);add('Officer',OFFMAP[e.v]||'—');add('When',new Date(e.ts).toLocaleString());
  add('Where',e.loc||'—');add('Status',doing[cur.leg_status]||cur.leg_status||'—');
  add('ROB before',prev.rob!=null?lit(prev.rob)+' L':'—');add('ROB at flag',cur.rob!=null?lit(cur.rob)+' L':'—');
  if(prev.rob!=null&&cur.rob!=null)add('Change',(cur.rob-prev.rob>=0?'+':'')+lit(cur.rob-prev.rob)+' L');
  if(e.lph!=null)add('Consumption rate','<b style="color:#b42318">'+lit(e.lph)+' L/hr</b> — '+lit(Math.round((prev.rob!=null?prev.rob:e.prob)-(cur.rob!=null?cur.rob:e.rob)))+' L over '+(e.hrs||'?')+' h');
  if(e.gps!=null)add('GPS speed','<b style="color:'+(e.gps>=2.5?'#b42318':'#1a7f43')+'">'+e.gps.toFixed(1)+' kn</b> at this report — GPS says '+(e.gps>=2.5?'MOVING':'stationary')+', report says '+(doing[cur.leg_status]||cur.leg_status||'—'));
  if(cur.ai_status)add('AI status','<b>'+cur.ai_status+'</b>'+(cur.ai_me_running!=null?' · main engine '+(cur.ai_me_running?(cur.ai_me_justified?'running (justified)':'<span style="color:#b42318">running, NOT justified</span>'):'off'):''));
  if(cur.ai_summary)add('AI read','<i style="color:#0e7490">“'+cur.ai_summary+'”</i>'+(cur.ai_confidence!=null?' <span class="hint">('+Math.round(cur.ai_confidence*100)+'% confidence)</span>':''));
  add('Reported by',cur.reported_by);
  var ov=document.createElement('div');ov.id='anomModal';ov.style.cssText='position:fixed;inset:0;background:rgba(16,24,40,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  ov.onclick=function( e2){if(e2.target===ov){closeAnom();}};
  ov.innerHTML='<div class="dlgcard dlgcard-wide">'+
    '<div class="dlghead dlghead-top"><div>'+flagPill(e)+' <span class="dlgtitle" style="margin-left:6px">'+e.v+'</span><div class="dlgsub" style="margin-top:4px">'+e.d+'</div></div><button class="dlgx" onclick="closeAnom()">×</button></div>'+
    '<div style="height:220px;margin:12px 0"><canvas id="anomChart"></canvas></div>'+
    '<table class="lmtable" style="border:0;background:none"><tbody>'+rowsHtml+'</tbody></table>'+
    '<div class="dlgnext"><div class="dlgnext-h">WHAT TO DO NEXT</div><div class="dlgnext-b">'+(ANOMACT[e.t]||'Investigate this report against GPS and the vessel log.')+'</div></div>'+
    ackBlock(cur.id||e.id,cur)+
    '<div class="lmacts"><button class="lmbtn lmbtn-p" onclick="closeAnom();fixReport(\''+(cur.id||e.id)+'\','+(cur.rob!=null?cur.rob:0)+')">Fix this entry</button>'+
    '<button class="lmbtn" onclick="closeAnom();viewLog(\''+(cur.id||e.id)+'\')">View full report</button>'+
    '<button class="lmbtn"'+vAttr(e.v,{close:'anomModal'})+'>Open vessel trend</button></div></div>';
  document.body.appendChild(ov);
  try{window._ANOMC=new Chart(document.getElementById('anomChart').getContext('2d'),{type:'line',data:{labels:labels,datasets:[{data:data,borderColor:'#94a3b8',borderWidth:2,pointBackgroundColor:pcol,pointBorderColor:pcol,pointRadius:prad,pointHoverRadius:8,pointHitRadius:30,tension:.25,fill:false}]},options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},hover:{mode:'index',intersect:false},plugins:{legend:{display:false},tooltip:{mode:'index',intersect:false,callbacks:{label:function(c){return lit(c.parsed.y)+' L';},afterLabel:function(c){var w=win[c.dataIndex];return w&&w.location?'📍 '+w.location:'';}}}},scales:{y:{ticks:{callback:function(v){return (v/1000)+'k';}}},x:{ticks:{maxRotation:0,autoSkip:true,maxTicksLimit:6,font:{size:10}}}}}});}catch(err){}}
function renderActionQueue(rs,S){var box=$('actionQ');if(!box)return;var ev=scanAnomalies(rs),now=Date.now(); // ported from boss updateJul1
  var recent=ev.filter(function(e){return (now-+new Date(e.ts))<4*864e5;}).sort(function(a,b){return (b.s-a.s)||(new Date(b.ts)-new Date(a.ts));});
  var seen={},items=[];recent.forEach(function(e){if(seen[e.v])return;seen[e.v]=1;items.push(e);});
  S.filter(function(x){return x.endur!=null&&x.endur<7;}).sort(function(a,b){return a.endur-b.endur;}).forEach(function(x){if(seen[x.vessel])return;seen[x.vessel]=1;items.push({v:x.vessel,t:'Low endurance',d:'~'+x.endur.toFixed(1)+' days of fuel left — plan bunkering',s:2,ts:new Date().toISOString(),id:null});});
  if(!items.length){box.innerHTML='<div class="hint">All clear — nothing needs a call right now ✓</div>';return;}
  var lbl={3:'Call now',2:'Review',1:'Watch'};
  box.innerHTML='<table><tbody>'+items.map(function(e){var s=lbl[e.s]?e.s:1;return '<tr style="cursor:pointer"'+vAttr(e.v)+'><td style="width:108px;vertical-align:top;padding-top:11px"><span class="pqp p'+s+'">'+lbl[s]+'</span></td><td><b style="font-size:15px">'+esc(e.v)+'</b> <span class="hint">· '+esc(OFFMAP[e.v]||'no officer')+'</span><br><span style="font-size:13px">'+flagPill(e)+' '+e.d+'</span></td></tr>';}).join('')+'</tbody></table>';}
function render(){const rs=filtered(),S=stats(rs);const totL=S.reduce((s,x)=>s+x.consumed,0);
  const idlePct=totL?Math.round(100*S.reduce((s,x)=>s+x.consumed*x.idlePct/100,0)/totL):0,lowEnd=S.filter(x=>x.endur!=null&&x.endur<7);
  var flags=S.filter(x=>(x.boiler!=null&&x.boiler>40)||x.loss>1000).length;
  var _kc=[['Fuel burned',lit(totL)+' L',''],['Idle burn',idlePct+'%',idlePct>=60?'hot':''],['Low-endurance',lowEnd.length,lowEnd.length?'hot':''],['Flags',flags,flags?'hot':'']];
  cards.innerHTML=_kc.map(c=>'<div class="card"><div class="lab">'+c[0]+'</div><div class="val '+c[2]+'">'+c[1]+'</div></div>').join('');
  renderActionQueue(rs,S);renderAnom(rs);renderRepeatOffenders(rs);renderFuelVoyage(rs);renderSpeed(rs);renderCompliance(rs);renderAnomTrend(rs);renderFleetHealth(rs);renderOfficer(rs,S);renderEditMonitor();renderBrief(S,rs);
  attnList('a-boiler',S.filter(x=>x.boiler!=null&&x.boiler>40).sort((a,b)=>b.boiler-a.boiler).map(x=>({v:x.vessel,w:x.boiler,n:x.boiler,u:'%'})));
  attnList('a-loss',S.filter(x=>x.loss>1000).sort((a,b)=>b.loss-a.loss).slice(0,5).map(x=>({v:x.vessel,w:x.loss,n:lit(x.loss),u:'L'})));
  attnList('a-end',lowEnd.slice().sort((a,b)=>a.endur-b.endur).map(x=>({v:x.vessel,w:1/Math.max(x.endur,.1),n:x.endur.toFixed(1),u:'d'}))); // w inverted: fewer days left = longer bar
  attnList('a-off',S.filter(x=>x.offhireIdle>500).sort((a,b)=>b.offhireIdle-a.offhireIdle).map(x=>({v:x.vessel,w:x.offhireIdle,n:lit(x.offhireIdle),u:'L',sub:x.offhireSail>500?'+'+lit(x.offhireSail)+' sailing':''})));
  if(BAR)BAR.destroy();BAR=fuelBar(bar,S,function(v){fVessel.value=v;render();});
  if($('bar2')){if(window.BAR2)window.BAR2.destroy();window.BAR2=fuelBar($('bar2'),S,function(v){fVessel.value=v;setTimeout(function(){render();if(window.showTab)showTab('vessel');},0);});} // defer: render() destroys this very chart — doing it synchronously inside the click leaves Chart.js dispatching on a dead chart. v resolved from the chart's own data (mobile re-sorts/slices, so outer-index would mis-map)
  tEnd.innerHTML='<div class="lux">'+tbl(['Vessel','Latest ROB (L)','Avg/day (L)','L/hr at standby','L/hr sailing','Days left'],S.map(x=>[esc(x.vessel),lit(x.lastRob),lit(x.perDay),x.idleLph==null?'—':'<span class="pill '+(x.idleLph>=100?'hot':x.idleLph>=60?'warn':'ok')+'">'+x.idleLph+'</span>'+refTag(x.idleLph,expStandbyLph(x.vessel)),x.moveLph==null?'—':x.moveLph+refTag(x.moveLph,expSailLph(x.vessel)),endurMeter(x.endur)]),S)+'</div>';
  const Sa=S.slice().sort((a,b)=>a.cost-b.cost); // ascending: cheapest first (user request); slice so the source S (sorted by cost desc) is untouched
  tCost.innerHTML='<div class="lux">'+tbl(IS_ADMIN?['Vessel','Co','Consumed (L)','Cost','Idle %']:['Vessel','Co','Consumed (L)','Idle %'],Sa.map(x=>IS_ADMIN?[esc(x.vessel),x.company,lit(x.consumed),peso(x.cost),idleMeter(x)]:[esc(x.vessel),x.company,lit(x.consumed),idleMeter(x)]),Sa)+'</div>';  const off=S.filter(x=>x.offhire>0).sort((a,b)=>a.offhire-b.offhire); // ascending: smallest off-hire burn first
  tOff.innerHTML=off.length?'<div class="lux">'+tbl(IS_ADMIN?['Vessel','Off-hire total (L)','Idle burn (L)','Sailing (L)','Idle cost','% of its fuel']:['Vessel','Off-hire total (L)','Idle burn (L)','Sailing (L)','% of its fuel'],off.map(x=>{var _p='<span class="pill '+(x.consumed&&x.offhire/x.consumed>0.5?'hot':'warn')+'">'+(x.consumed?Math.round(100*x.offhire/x.consumed):0)+'%</span>';var _idle=x.offhireIdle>500?'<b style="color:#b42318">'+lit(x.offhireIdle)+'</b>':lit(x.offhireIdle);return IS_ADMIN?[esc(x.vessel),lit(x.offhire),_idle,lit(x.offhireSail),peso(x.offhireIdleCost),_p]:[esc(x.vessel),lit(x.offhire),_idle,lit(x.offhireSail),_p];}),off)+'</div>':'<div class="hint">No off-hire burn in this view.</div>';
  renderFleet();renderGantt();renderLog();drill();}
var _logSearch='',_logSource='';
// Data-quality flags on a report the crew already sent — surfaces what needs a human look without
// touching the numbers. Deterministic (no location) + the AI's own verdict (ai_concern/ai_confidence,
// already computed by interpret-report). ponytail: deliberately NOT flagging missing reporter/voyage —
// Gindara & FS-2 never send a reporter and Bariles often blanks voyage, so a blanket check is pure noise
// for those vessels; that is a per-vessel template issue, not a per-report anomaly. no-ROB messages never
// became rows (webhook drops them), so they surface via the Telegram collision alarm, not here.
function reportFlags(r){var f=[];
  if(!r.location)f.push('no location');
  if(r.ai_concern==='data_error')f.push('AI: possible data error');
  else if(r.ai_concern==='status_mismatch')f.push('AI: status ≠ report');
  if(r.ai_confidence!=null&&r.ai_confidence<0.5)f.push('AI unsure ('+Math.round(r.ai_confidence*100)+'%)');
  return f;}
var REVIEW='__review__';
function renderLog(){var box=$('logTable');if(!box)return;var all=filtered().slice().sort(function(a,b){var c=new Date(b.report_ts)-new Date(a.report_ts);return c||(new Date(b.created_at||0)-new Date(a.created_at||0));}); // sort on report_ts — the column the table shows; created_at only breaks ties // ponytail: paginated now (25/page), so no DOM-cost cap needed — only a page renders at a time
  var reviewN=all.filter(function(r){return reportFlags(r).length;}).length;
  var sel=$('logSource'); // Source filter — distinct parsed_by; rebuilt only when the set changes (data.sig guard) so keystrokes don't churn it
  if(sel){var srcs=Array.from(new Set(all.map(function(r){return r.parsed_by;}).filter(Boolean))).sort(),sig=srcs.join('|')+'|rev'+reviewN;
    if(sel.dataset.sig!==sig){sel.dataset.sig=sig;sel.innerHTML='<option value="">All sources</option>'+(reviewN?'<option value="'+REVIEW+'">⚠ Needs review ('+reviewN+')</option>':'')+srcs.map(function(s){return '<option value="'+esc(s)+'">'+esc(s)+'</option>';}).join('');sel.value=_logSource;}}
  if(_logSource===REVIEW)all=all.filter(function(r){return reportFlags(r).length;});
  else if(_logSource)all=all.filter(function(r){return r.parsed_by===_logSource;});
  var q=(_logSearch||'').trim().toLowerCase();
  // Free-text filter. Now includes the crew's original message, so "EOSP", a port the parser never
  // extracted, or a name mentioned in the narrative are all findable — that is what people actually
  // search for, and the columns alone could not answer it.
  // ponytail: pure client-side scan over the loaded rows. Fine at this volume (measured well under a
  // frame on ~1300 reports); it rides on raw_text already being in vw_fuel_rows.
  // CEILING: raw_text is slated to be dropped from that view for egress. When that happens this loses
  // message search — move it to a Postgres full-text index on fuel_msg_raw behind the edge function.
  if(q)all=all.filter(function(r){return [r.vessel,r.location,r.reported_by,r.leg_status,r.hire_status,r.fuel_type,r.parsed_by,r.voyage,r.voyage_no,r.handled_note,r.raw_sender,r.raw_text].some(function(f){return String(f||'').toLowerCase().indexOf(q)>=0;});});
  if($('logCount'))$('logCount').textContent=all.length+(all.length===1?' report':' reports')+(reviewN&&_logSource!==REVIEW?' · '+reviewN+' need review':'');
  if(!all.length){box.innerHTML='<div class="hint">'+(q?'No reports match “'+esc(_logSearch.trim())+'”.':'No reports in this view.')+'</div>';return;} // was rendering a bare header row with nothing under it
  var pg=pageWrap('log',all,25);
  var doing={sea:'Sailing',anchor:'At anchor',port:'In port',loading:'Loading',discharging:'Discharging',standby:'Standby'};
  var h='<table><thead><tr><th>When</th><th>Vessel</th><th>Location</th><th>Doing</th><th>Hire</th><th>Fuel</th><th>ROB (L)</th><th>Reported by</th><th>Src</th><th>View</th><th>Fix</th></tr></thead><tbody>';
  pg.rows.forEach(function(r){var _fl=reportFlags(r),_flb=_fl.length?' <span class="pill hot" title="'+esc(_fl.join(' · '))+'">⚠</span>':'';h+='<tr data-id="'+esc(r.id)+'" style="cursor:pointer"'+vAttr(r.vessel)+'><td>'+new Date(r.report_ts).toLocaleString()+'</td><td>'+esc(r.vessel)+_flb+'</td><td>'+esc(r.location||'—')+'</td><td>'+(doing[r.leg_status]||r.leg_status||'—')+'</td><td>'+(r.hire_status||'—')+'</td><td>'+(r.fuel_type||'—')+'</td><td>'+lit(r.rob)+'</td><td>'+esc(r.reported_by||'—')+'</td><td>'+(r.parsed_by||'—')+'</td><td><a href="#" onclick="event.stopPropagation();viewLog(\''+r.id+'\');return false;" style="color:#0071e3;font-weight:600">view</a></td><td><a href="#" onclick="event.stopPropagation();fixReport(\''+r.id+'\','+r.rob+');return false;" style="color:#0071e3;font-weight:600">fix</a></td></tr>';});
  box.innerHTML=h+'</tbody></table>'+pg.nav;}
// Section icons. Inline SVG keyed by section title — no icon library for four glyphs, and
// currentColor means they follow the theme without a dark-mode variant each.
var _ico=function(d){return '<svg class="dsecico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>';};
var SECICO={
  Vessel:_ico('<path d="M3 16h18l-2 5H5z"/><path d="M6 16V9h12v7"/><path d="M12 9V4"/>'),
  Report:_ico('<path d="M7 3h7l4 4v14H7z"/><path d="M10 12h6M10 16h6"/>'),
  Discharging:_ico('<path d="M4 7h9a4 4 0 014 4v3"/><path d="M17 14l-2-2m2 2l2-2"/><path d="M4 4v6"/>'),
  Cost:_ico('<path d="M12 3v18"/><path d="M8 7h5a3 3 0 010 6H8"/>'),
  System:_ico('<rect x="4" y="5" width="16" height="6" rx="1.5"/><rect x="4" y="13" width="16" height="6" rx="1.5"/><path d="M7.5 8h.01M7.5 16h.01"/>')
};
// Copy an element's text to the clipboard. Used for the raw message and for the crew note —
// the whole point of both is pasting into Telegram, so one function serves both.
function copyEl(btn,id){
  var el=document.getElementById(id);if(!el)return;
  var lines=el.querySelectorAll('.rvtxt');
  var txt=lines.length?[].map.call(lines,function(t){return t.textContent.replace(/no value$/,'');}).join('\n'):el.textContent;
  var was=btn.textContent;
  var done=function(ok){btn.textContent=ok?'Copied':'Copy failed';setTimeout(function(){btn.textContent=was;},1600);};
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(txt).then(function(){done(true);},function(){done(false);});
  else done(false);
}
// Why the ⚠ badge is on this report, in words an ops officer can act on.
// reportFlags() decides the badge; this only explains the same verdict, so the two can't disagree.
function flagReasons(r,review){
  var out=[];
  if(!r.location)out.push({t:'No location',d:'The message has no readable location line, so this report can’t be placed on the map or checked against GPS.'});
  if(r.ai_concern==='data_error')out.push({t:'A figure looks wrong',d:'Reading the whole message, the AI judged one of the numbers inconsistent with the rest of the report.'});
  else if(r.ai_concern==='status_mismatch'){
    // Only claim a status-vs-status disagreement when the two actually differ. They often match,
    // and the mismatch is elsewhere in the narrative — saying "says standby, reads as standby" is nonsense.
    var differs=r.ai_status&&r.leg_status&&String(r.ai_status).toLowerCase()!==String(r.leg_status).toLowerCase();
    out.push({t:'Status doesn’t match the message',d:differs
      ? 'The status on the report says “'+esc(r.leg_status)+'”, but the message reads as “'+esc(r.ai_status)+'”. One of the two is wrong.'
      : 'Something in the message contradicts the status as filed — see the AI’s reading below and compare it against what the crew wrote.'});
  }
  if(r.ai_confidence!=null&&r.ai_confidence<0.5)out.push({t:'Low confidence read ('+Math.round(r.ai_confidence*100)+'%)',d:'The layout of this message is far enough from the standard format that the AI wasn’t sure it read it correctly. Usually means labels are missing or renamed.'});
  var missing=review.filter(function(f){return f.state==='missing';}),loose=review.filter(function(f){return f.state==='loose';});
  if(missing.length)out.push({t:missing.length+' field'+(missing.length>1?'s':'')+' could not be read',d:missing.map(function(f){return f.name;}).join(', ')+' — nothing was stored for '+(missing.length>1?'these':'this')+'.'});
  if(loose.length)out.push({t:loose.length+' field'+(loose.length>1?'s':'')+' had no standard label',d:loose.map(function(f){return f.name;}).join(', ')+' — recovered by a fallback this time, which is not guaranteed to work next time.'});
  return out;
}
// A message the officer pastes straight into the vessel's Telegram group.
// Written for a reader who is not comfortable with computers: short sentences, no jargon, and a
// finished example to copy rather than an instruction to follow. Sections are shouty caps because
// that is how these reports are already written on the bridge.
function crewNote(r,review){
  var head=(r.vessel||'VESSEL')+' — report '+egDate(r)+' '+egTime(r);
  var wrong=[],examples=[];
  review.forEach(function(f){
    var spec=RAWSPEC.filter(function(s){return s.id===f.id;})[0];
    if(!spec||f.state==='ok')return;
    wrong.push((wrong.length+1)+'. '+spec.name+' — '+(f.state==='missing'
      ? 'we could not find this line at all, so nothing was recorded.'
      : 'the line was there but without its label, so the computer had to guess.'));
    examples.push(spec.eg(r));
  });
  var out=head+'\n';
  if(wrong.length){
    out+='\nWHAT WAS WRONG\n'+wrong.join('\n')
      +'\n\nPLEASE WRITE IT LIKE THIS NEXT TIME.\nCopy these lines exactly:\n\n'
      +'------------------------------\n'+examples.join('\n')+'\n------------------------------\n'
      +'\nPLEASE REMEMBER\n'
      +'- Write the value on the SAME line as its label.\n'
      // The ROB block is the one deliberate exception, and it's in nearly every note. Saying
      // "same line" without this reads as a contradiction against the example right above it.
      +(examples.some(function(e){return e.indexOf('CURRENT ROB')===0;})
        ?'- "CURRENT ROB" is a heading on its own line. Put "FO:" and the litres on the line under it, exactly as shown above.\n':'')
      +'- Do not change the spelling of the labels.\n'
      +'- If a figure is zero, write 0. Do not leave it blank.\n';
  }
  // Non-format flags: the crew can't fix a label, but they can confirm the figure. Quote the
  // system's own words so the officer doesn't have to explain the anomaly from memory.
  if(r.ai_concern&&r.ai_concern!=='none'){
    out+='\nPLEASE CHECK AND CONFIRM\n'
      +'The office system marked this report for checking.\n'
      +(r.ai_summary?'It says: "'+r.ai_summary+'"\n':'')
      +'Please confirm the fuel figure (ROB) and what the vessel was doing at this time.\n';
  }
  if(!wrong.length&&!r.ai_concern)out+='\nThis report was marked for checking. Please confirm the fuel figure (ROB) and what the vessel was doing at this time.\n';
  return out+'\nThank you.';
}
// Which labels the crew is supposed to send, and which dashboard field each one feeds.
// `got` reads the value the parser already extracted — this never re-parses, so the review
// can't disagree with what the dashboard actually stored.
// ponytail: labels only, no positional rules. Vessels legitimately reorder these lines
// (see ops/parse-raw-to-daily.mjs) and a position check would flag every Balyena report.
// `lbl` is the exact label to quote back to the crew — the crew note is only useful if it names
// the literal text they should type, not our internal field name.
// `eg(r)` returns a worked example using this vessel's own figures. Crews who aren't comfortable
// with computers copy a sample far more reliably than they follow a written instruction, so the
// note shows the finished line rather than describing it.
var RAWSPEC=[
  {id:'vessel',name:'Vessel name',lbl:'VESSEL NAME:',re:/(VESSEL\s*NAME|^\s*M[\/. ]?(V|T|TKR)\b)/im,
    got:function(r){return r.vessel;},eg:function(r){return 'VESSEL NAME:  '+(r.vessel||'AMELIA').toUpperCase();}},
  {id:'date',name:'Date',lbl:'DATE:',re:/^\s*DATE\s*[:=]/im,
    got:function(r){return r.report_ts;},eg:function(r){return 'DATE:  '+egDate(r);}},
  {id:'time',name:'Time',lbl:'TIME:',re:/^\s*TIME\s*[:=]/im,
    got:function(r){return r.report_ts;},eg:function(r){return 'TIME:  '+egTime(r);}},
  {id:'voy',name:'Voyage no.',lbl:'VOY. NO.:',re:/VOY/i,
    got:function(r){return r.voyage_no||r.voyage;},eg:function(r){return 'VOY. NO.:  '+(r.voyage_no||r.voyage||'101');}},
  {id:'loc',name:'Current location',lbl:'CURRENT LOCATION:',re:/(CURRENT\s*)?LOCATION\s*[:=]/i,
    got:function(r){return r.location;},eg:function(r){return 'CURRENT LOCATION:  '+(r.location||'MPI CEBU');}},
  {id:'rob',name:'Current ROB',lbl:'CURRENT ROB',re:/(CURRENT\s*ROB|^\s*FO\s*[:=])/im,
    got:function(r){return r.rob;},eg:function(r){return 'CURRENT ROB\nFO:  '+(r.rob!=null?lit(r.rob):'24,414')+' L';}},
  {id:'by',name:'Reported by',lbl:'REPORTED BY:',re:/REPORTED\s*BY/i,
    got:function(r){return r.reported_by;},eg:function(r){return 'REPORTED BY:  '+(r.reported_by||'C/O J. SANTOS');}}
];
// Example date/time in the exact shape the parser is happiest with, taken from this report.
function egDate(r){
  var d=r.report_ts?new Date(r.report_ts):new Date();
  var M=['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
  return d.getDate()+' '+M[d.getMonth()]+' '+d.getFullYear();
}
function egTime(r){
  var d=r.report_ts?new Date(r.report_ts):new Date();
  return ('0'+d.getHours()).slice(-2)+('0'+d.getMinutes()).slice(-2)+'H';
}
// Three states, and they mean different things to whoever is fixing the report:
//   ok      — label present, value extracted. Nothing to do.
//   loose   — value extracted, but the standard label is missing; a fallback rescued it.
//             Worth telling the crew, because the fallback is not guaranteed to hold next time.
//   missing — nothing extracted. This one actually costs data.
function rawReview(raw,r){
  return RAWSPEC.map(function(s){
    var v=s.got(r),has=v!==null&&v!==undefined&&v!=='';
    return {id:s.id,name:s.name,state:has?(s.re.test(raw)?'ok':'loose'):'missing'};
  });
}
// A label with nothing after it, and nothing on the next line either — "DATE:" then blank.
// Structural test only; whether that blank actually matters is decided by emptyLabelHurts.
function isEmptyLabel(line,next){
  if(!/^\s*[A-Za-z][A-Za-z0-9 .\/()]{1,28}\s*[:=]\s*$/.test(line))return false;
  return !next||!next.trim()||/^\s*[A-Za-z][A-Za-z0-9 .\/()]{1,28}\s*[:=]/.test(next);
}
// A blank label is only worth flagging when it cost us a field.
// A vessel in port has no Speed, rpm, Co, DTG or ETA — those blanks are correct, and highlighting
// six of them per report is how people learn to ignore the highlight. Likewise a second empty
// "Date:" further down is harmless when the header DATE gave us the timestamp.
// So: flag a blank label only if it maps to an expected field AND that field came back missing.
function emptyLabelHurts(line,review){
  for(var i=0;i<RAWSPEC.length;i++){
    if(RAWSPEC[i].re.test(line)){
      var f=review.filter(function(x){return x.id===RAWSPEC[i].id;})[0];
      return f&&f.state==='missing'?RAWSPEC[i].name:null;
    }
  }
  return null; // not a field we need — optional narrative line, leave it alone
}
function viewLog(id){var r=ROWS.filter(function(x){return String(x.id)===String(id);})[0];if(!r){alert('Report not found');return;}
  var doing={sea:'Sailing',anchor:'At anchor',port:'In port',loading:'Loading',discharging:'Discharging',standby:'Standby'};
  var esc=function(s){return String(s==null?'':s).replace(/</g,'&lt;');};
  // The flat 13-row ledger gave ROB the same weight as "Source: bot". Lead with the three figures
  // anyone opens this page for, then group the rest by what it answers.
  // ponytail: reuses the existing dstat() cards from the vessel drill-down — same component, no new one.
  var statsHtml=dstat('ROB',r.rob!=null?lit(r.rob)+'<em> L</em>':'—')
    +dstat('Location',esc(r.location||'—'),'dstat-txt')
    +dstat('Status',esc(doing[r.leg_status]||r.leg_status||'—'),'dstat-txt',HIRELBL[r.hire_status]||r.hire_status||'');
  var secs='';
  function sec(title,rows){var body=rows.filter(Boolean).join('');if(body)secs+='<div class="dsec"><div class="dsech">'+(SECICO[title]||'')+title+'</div><div class="dsecb">'+body+'</div></div>';}
  function row(k,val,cls){if(val===undefined||val===null||val==='')return '';
    return '<div class="drow"><span class="drk">'+k+'</span><span class="drv'+(cls?' '+cls:'')+'">'+esc(val)+'</span></div>';}
  sec('Vessel',[row('Vessel',r.vessel),row('Company',r.company),row('Voyage',r.voyage_no||r.voyage,'num')]);
  sec('Report',[row('Report time',new Date(r.report_ts).toLocaleString(),'num'),row('Reported by',r.reported_by)]);
  // The five discharging points. sec() drops the whole block when every row is empty, so a report
  // that is not a discharge report shows nothing rather than five dashes.
  sec('Discharging',[row('Cargo pump & engine used',r.dis_pump_used),row('Spare, last used',r.dis_spare_last),
    row('ROB before discharging',r.dis_rob_before,'num'),row('Manifold pressure',r.dis_manifold,'num'),row('Discharge rate',r.dis_rate,'num')]);
  if(IS_ADMIN)sec('Cost',[row('Price / litre',r.price?peso(r.price):'','num'),row('Fuel value',r.price&&r.rob?peso(r.price*r.rob):'','num strong')]);
  sec('System',[row('Logged into system',r.created_at?new Date(r.created_at).toLocaleString():'','num'),
    row('Source',r.parsed_by==='telegram_bot'?'Telegram bot (live)':(r.parsed_by||'—')),
    r.corrected_by?row('Corrected by',r.corrected_by+(r.corrected_at?' on '+new Date(r.corrected_at).toLocaleString():''),'hi'):'']);
  // Sections get their own wrapper so nth-child can stagger them; they share .lmbody with other
  // divs, and nth-of-type counts by tag name, so every delay resolved to 0 without this.
  var rowsHtml='<div class="dstats lmstats">'+statsHtml+'</div><div class="dsecs">'+secs+'</div>';
  var raw=r.raw_text||'';
  var review=rawReview(raw,r); // needed by the flag panel too, so compute it before the raw block
  var rawBlock='';
  if(raw){
    var lines=raw.replace(/\r/g,'').split('\n');
    var bad=review.filter(function(f){return f.state==='missing';}),loose=review.filter(function(f){return f.state==='loose';});
    var chips=review.map(function(f){
      var ic=f.state==='ok'?'✓':(f.state==='loose'?'~':'✗');
      return '<span class="rvchip rv-'+f.state+'" title="'+(f.state==='ok'?'Label present and value read':f.state==='loose'?'Value was read, but the standard label is missing from the message':'Nothing could be read for this field')+'">'+ic+' '+esc(f.name)+'</span>';
    }).join('');
    // Empty labels are counted here so the summary can never say "Format OK" while a line is flagged.
    // Which line numbers to highlight, and what each blank actually costs.
    var hurt={},empties=[];
    lines.forEach(function(ln,i){
      if(!isEmptyLabel(ln,lines[i+1]))return;
      var name=emptyLabelHurts(ln,review);
      if(name){hurt[i]=true;empties.push(ln.trim().replace(/\s*[:=]\s*$/,''));}
    });
    var summary=(bad.length||loose.length||empties.length)
      ? '<div class="rvsum '+(bad.length?'rvsum-bad':'rvsum-warn')+'">'
        +(bad.length?'<b>'+bad.length+' field'+(bad.length>1?'s':'')+' could not be read:</b> '+bad.map(function(f){return esc(f.name);}).join(', ')+'. ':'')
        +(loose.length?'<b>'+loose.length+' field'+(loose.length>1?'s':'')+' sent without the standard label:</b> '+loose.map(function(f){return esc(f.name);}).join(', ')+' — read by a fallback, so ask the crew to use the label. ':'')
        +(empties.length?'<b>'+empties.length+' label'+(empties.length>1?'s':'')+' sent with no value:</b> '+empties.map(esc).join(', ')+' — highlighted below.':'')
        +'</div>'
      : '<div class="rvsum rvsum-ok"><b>Format OK</b> — every expected field was labelled and read.</div>';
    var body=lines.map(function(ln,i){
      var empty=hurt[i];
      return '<div class="rvline'+(empty?' rvline-empty':'')+'">'
        +'<span class="rvno">'+(i+1)+'</span>'
        +'<span class="rvtxt">'+esc(ln)+(empty?'<span class="rvflag">no value</span>':'')+'</span></div>';
    }).join('');
    // The message is now a framed card: title bar with sender, line count and a copy button,
    // then the verbatim text. Previously a bare dark <div> that floated with no edges.
    var okCount=review.filter(function(f){return f.state==='ok';}).length;
    rawBlock='<div class="rvcard">'
      +'<div class="rvbar">'
        +'<span class="rvdot"></span>'
        +'<span class="rvbar-t">'+(r.raw_sender?esc(r.raw_sender):'Telegram message')+'</span>'
        +'<span class="rvbar-m">'+lines.length+' lines · '+okCount+'/'+review.length+' fields</span>'
        +'<button type="button" class="rvcopy" onclick="copyEl(this,\'rvRaw\')">Copy</button>'
      +'</div>'
      +'<div class="rvchips">'+chips+'</div>'+summary
      +'<div class="rvraw" id="rvRaw">'+body+'</div>'
      +'</div>';
  }
  else rawBlock='<div class="rvnone">The original message text isn’t stored for this report — it was imported in bulk from your earlier Telegram export, so only the extracted fields were kept. Every <b>new</b> report the bot receives from now on stores its full message, which will show here.</div>';
  // The ⚠ in the log tells you something is wrong but not what. This panel answers that, and
  // hands over a message the officer can send the crew without retyping anything.
  var whyBlock='';
  if(reportFlags(r).length){
    var reasons=flagReasons(r,review);
    whyBlock='<div class="whycard">'
      +'<div class="whyh"><span class="whyico">⚠</span>Why this report is flagged</div>'
      +'<ul class="whylist">'+reasons.map(function(x){return '<li><b>'+x.t+'</b><span>'+x.d+'</span></li>';}).join('')+'</ul>'
      +(r.ai_summary?'<div class="whyai"><span class="whyai-l">AI read of the message</span>“'+esc(r.ai_summary)+'”'+(r.ai_confidence!=null?' <span class="whyai-c">'+Math.round(r.ai_confidence*100)+'% confidence</span>':'')+'</div>':'')
      +'<div class="whyfixh">Message for the crew<button type="button" class="whycopy" onclick="copyEl(this,\'crewMsg\')">Copy message</button></div>'
      +'<pre class="whymsg" id="crewMsg">'+esc(crewNote(r,review))+'</pre>'
      +'</div>';
  }
  // ponytail: classes, not inline colours — the app has a theme toggle and inline hex ignores it.
  var ov=document.createElement('div');ov.id='logModal';ov.className='logmodal';
  ov.innerHTML='<div class="lmbar"><button class="lmback" onclick="document.getElementById(\'logModal\').remove()">← Back to log</button><div class="lmtitle">'+esc(r.vessel)+' — report detail</div></div>'+
    '<div class="lmbody">'+
    whyBlock+
    '<div class="lmh">ORIGINAL TELEGRAM MESSAGE</div>'+rawBlock+
    '<div class="lmh lmh-2">DATA EXTRACTED FROM THIS MESSAGE</div>'+rowsHtml+
    '<div class="lmacts"><button class="lmbtn lmbtn-p" onclick="document.getElementById(\'logModal\').remove();fixReport(\''+r.id+'\','+(r.rob!=null?r.rob:0)+')">Fix this report</button><button class="lmbtn"'+vAttr(r.vessel,{close:'logModal'})+'>Open vessel trend</button></div></div>';
  document.body.appendChild(ov);window.scrollTo(0,0);}
function dstat(label,val,cls,sub){return '<div class="dstat'+(cls?' '+cls:'')+'"><div class="dl">'+label+'</div><div class="dv">'+val+'</div>'+(sub?'<div class="ds">'+sub+'</div>':'')+'</div>';}
function drill(){const v=fVessel.value;if(!v){drillTitle.textContent='Vessel ROB trend';drillNote.textContent='Select a vessel to see its tank level over time.';if(LINE){LINE.destroy();LINE=null;}if($('sndhist'))$('sndhist').innerHTML='';if($('drillStats'))$('drillStats').innerHTML='';return;}
  const rr=deOutlier(filtered().filter(r=>r.vessel===v).sort((a,b)=>(new Date(a.report_ts)-new Date(b.report_ts))||(new Date(a.created_at||0)-new Date(b.created_at||0))));drillTitle.textContent=v+' — ROB trend';
  if($('bMode'))$('bMode').className='seg'+(colorMode==='mode'?' on':'');if($('bHire'))$('bHire').className='seg'+(colorMode==='hire'?' on':'');
  const col=i=>{const r=rr[i];if(colorMode==='hire')return (r.hire_status==='off_hire'||r.hire_status==='drydock')?'#b42318':'#0071e3';var mv=r.ai_status?(r.ai_status==='sailing'||r.ai_status==='maneuvering'):(i>0&&isSailing(rr[i-1].location,r.location,r.leg_status));return mv?'#1a7f43':'#e8a33b';};
  drillNote.textContent=colorMode==='hire'?'Red = off-hire / drydock (no charter). A drop while red = fuel burned with no client.':'Green = sailing (at sea). Amber = at port / anchor (standby). A drop while amber = fuel burned sitting still.';
  // Key points at a glance — current level, burn rate, endurance (colour-graded), and the single biggest drop (also ringed on the chart).
  var _last=rr[rr.length-1],_cur=_last?+_last.rob:0,_cons=0,_mx=0,_mi=-1;
  for(var _k=1;_k<rr.length;_k++){var _d=rr[_k-1].rob-rr[_k].rob;if(_d>0){_cons+=_d;if(_d>_mx){_mx=_d;_mi=_k;}}}
  var _days=(rr.length>1?(new Date(_last.report_ts)-new Date(rr[0].report_ts))/864e5:0)||1,_pd=_cons/_days,_en=_pd>0?_cur/_pd:null;
  var _enCls=_en==null?'':(_en<7?'lo':_en<14?'mid':'hi'),_mxDate=_mi>=0?new Date(rr[_mi].report_ts).toLocaleDateString('en-US',{month:'short',day:'numeric'}):'';
  if($('drillStats'))$('drillStats').innerHTML=
    dstat('Current ROB',lit(_cur)+'<em> L</em>','','')+
    dstat('Avg burn / day',lit(Math.round(_pd))+'<em> L</em>','','')+
    dstat('Days left',_en==null?'—':_en.toFixed(1)+'<em> d</em>',_enCls,(_en!=null&&_en<7?'plan bunkering':''))+
    dstat('Biggest drop',_mx?lit(Math.round(_mx))+'<em> L</em>':'—','lo',_mxDate);
  const fmt=function(ts){var d=new Date(ts);return d.toLocaleDateString('en-US',{month:'short',day:'numeric'})+' '+String(d.getHours()).padStart(2,'0')+':00';};
  if(LINE)LINE.destroy();LINE=new Chart(line,{type:'line',data:{labels:rr.map(r=>fmt(r.report_ts)),datasets:[{label:'ROB',data:rr.map(r=>r.rob),borderColor:'#0071e3',backgroundColor:'rgba(59,125,232,.08)',fill:true,pointRadius:rr.map((r,i)=>i===_mi?5.5:2),pointBackgroundColor:rr.map((r,i)=>col(i)),pointBorderColor:rr.map((r,i)=>i===_mi?(document.documentElement.getAttribute('data-theme')==='dark'?'#fff':'#101828'):'transparent'),pointBorderWidth:rr.map((r,i)=>i===_mi?2:0),segment:{borderColor:ctx=>col(ctx.p1DataIndex)},tension:.2}]},options:{responsive:true,maintainAspectRatio:false,onClick:(e,els)=>{if(els.length){var _r=rr[els[0].index];if(_r&&_r.id)highlightLog(_r.id);}},interaction:{mode:'index',intersect:false},hover:{mode:'index',intersect:false},plugins:{legend:{display:false},zoom:{pan:{enabled:true,mode:'x'},zoom:{wheel:{enabled:true},pinch:{enabled:true},drag:{enabled:true,modifierKey:'shift',backgroundColor:'rgba(59,125,232,.15)'},mode:'x'}},tooltip:{callbacks:{title:items=>items[0].label,afterBody:items=>{const i=items[0].dataIndex,r=rr[i],prev=i>0?rr[i-1].rob:null,burn=(prev!=null&&prev>r.rob)?Math.round(prev-r.rob):0;const out=['Voyage: '+(r.voyage||'—')+(r.charter_type?'  ('+r.charter_type+')':''),'Location: '+esc(r.location||'—'),'Mode: '+(r.leg_status||'—')+'  |  '+(r.hire_status||'—')];if(burn){out.push('Burned since last: '+burn.toLocaleString()+' L');var _h=i>0?(new Date(r.report_ts)-new Date(rr[i-1].report_ts))/36e5:0;if(_h>0){var _mv=isSailing(rr[i-1].location,r.location,r.leg_status);out.push('Consumption: '+Math.round(burn/_h).toLocaleString()+' L/hr  ('+(_mv?'sailing':'standby')+', over '+(Math.round(_h*10)/10)+' h)');}}return out;}}}},scales:{y:{ticks:{callback:v=>v.toLocaleString()}},x:{ticks:{autoSkip:true,maxTicksLimit:8,maxRotation:0,minRotation:0,font:{size:10}}}}}});
  renderSoundings(v);}
function renderSoundings(v){var box=$('sndhist');if(!box)return;
  var sv=SOUND.filter(function(s){return s.vessel===v;}).sort(function(a,b){return new Date(b.sounded_at)-new Date(a.sounded_at);});
  var hdr='<h2 style="font-size:13px;margin:0 0 6px">Physical sounding history — '+esc(v)+'</h2>';
  if(sv.length){var last=sv[0],days=Math.round((Date.now()-new Date(last.sounded_at).getTime())/864e5),ov=days>30;
    hdr+='<div style="font-size:12px;margin-bottom:8px">Last sounding: <b>'+new Date(last.sounded_at).toLocaleDateString()+'</b> ('+days+'d ago) <span class="pill '+(ov?'hot':'ok')+'">'+(ov?'OVERDUE (>30d)':'on track')+'</span></div>';
  }else{hdr+='<div style="font-size:12px;margin-bottom:8px"><span class="pill hot">No physical sounding yet — overdue</span></div>';box.innerHTML=hdr;return;}
  var h=hdr+'<table><thead><tr><th>Sounded</th><th>Actual ROB</th><th>Reported ROB</th><th>Variance</th><th>By</th></tr></thead><tbody>';
  sv.forEach(function(s){var varc=s.variance_l==null?0:+s.variance_l,cls=Math.abs(varc)>500?'hot':Math.abs(varc)>200?'warn':'ok';
    h+='<tr><td>'+new Date(s.sounded_at).toLocaleString()+'</td><td>'+lit(s.sounded_rob)+' L</td><td>'+(s.reported_rob==null?'—':lit(s.reported_rob)+' L')+'</td><td><span class="pill '+cls+'">'+(varc>0?'+':'')+lit(varc)+' L</span></td><td>'+esc(s.sounded_by||'—')+'</td></tr>';});
  box.innerHTML=h+'</tbody></table>';}
function agoTxt(ts){var ms=Date.now()-new Date(ts);if(ms<0)ms=0;var h=ms/36e5;if(h<1)return Math.max(1,Math.round(ms/6e4))+'m ago';if(h<48)return Math.round(h)+'h ago';return Math.round(h/24)+'d ago';} // ported from boss updateJul1
// PH (UTC+8) calendar date. Plain new Date().toISOString() gives the UTC date, which is a day BEHIND
// PH for the first 8h of every PH day (00:00–08:00 PH = still yesterday in UTC) — so a charter starting
// today read as not-yet-active and one that ended yesterday read as still-active every PH morning. Same
// +8 idiom the parser uses to date reports. PH has no DST, so the fixed offset is exact.
function phToday(){return new Date(Date.now()+8*36e5).toISOString().slice(0,10);}
// onDate (YYYY-MM-DD) asks "which period covered this day"; omit it for today.
function curCharter(v,onDate){var t=onDate||phToday(),best=null,bt=-1;CHARTERS.forEach(function(c){if(c.vessel!==v)return;if(c.start_date>t)return;if(c.end_date&&c.end_date<t)return;var k=+new Date(c.updated_at||c.created_at||c.start_date+'T00:00:00Z');if(!best||k>bt){best=c;bt=k;}});return best;} // pick the most-recently-edited active period (was latest start_date, so a just-set charterer on a same-start period never surfaced)
function fleetHire(r){var cc=curCharter(r.vessel);return cc?cc.status:r.hire_status;}
function fleetCharterer(r){var cc=curCharter(r.vessel);return cc?(cc.charterer||null):r.charterer;} // note no longer leaks into Fleet status — charterer only
function latestVoyage(a){if(a)for(var i=a.length-1;i>=0;i--){if(a[i].voyage!=null&&a[i].voyage!=='')return a[i].voyage;}return null;} // vessel's most-recent non-empty voyage; caller passes the already-grouped array (was re-grouping the whole fleet per row)
function renderFleet(){var g=byVessel(filtered()),fc=fCompany.value,fv=fVessel.value;
  var list=(ALLVESSELS&&ALLVESSELS.length)?ALLVESSELS:Object.keys(g).map(function(n){return {name:n};});
  var doing={sea:'Sailing',anchor:'At anchor',port:'In port',loading:'Loading',discharging:'Discharging',standby:'Standby'};
  var withData=[],noData=[];
  list.forEach(function(vv){var name=vv.name;if(fv&&name!==fv)return;if(fc&&vv.company&&vv.company!==fc)return;
    var a=g[name];if(a&&a.length)withData.push(a[a.length-1]);else noData.push(vv);});
  withData.sort(function(a,b){return new Date(b.created_at||b.report_ts)-new Date(a.created_at||a.report_ts);}); // received clock, matches the "latest via bot" banner
  noData.sort(function(a,b){return a.name<b.name?-1:1;});
  var pg={rows:withData,nav:''}; // ponytail: no pagination — only ~10 vessels, show them all
  if(window.matchMedia&&matchMedia('(max-width:680px)').matches){var hm='';
    pg.rows.forEach(function(r){var hs=fleetHire(r),hc=(hs==='off_hire'||hs==='idle')?'warn':hs==='drydock'?'hot':'ok',mv=r.leg_status==='sea',voy=latestVoyage(g[r.vessel]);
      hm+='<div class="fcard"'+vAttr(r.vessel)+'><div class="fc-top"><span class="fc-v">'+esc(r.vessel)+'</span><span class="pill '+hc+'">'+(HIRELBL[hs]||hs||'—')+'</span></div><div class="fc-sub">'+(mv?'<b>':'')+(doing[r.leg_status]||r.leg_status||'—')+(mv?'</b>':'')+' · '+esc(r.location||'—')+'</div><div class="fc-meta">'+(fleetCharterer(r)?'👤 '+esc(fleetCharterer(r))+' · ':'')+(voy?'Voy '+voy+' · ':'')+'updated '+agoTxt(r.created_at||r.report_ts)+'</div></div>';});
    hm+=pg.nav;
    if(noData.length)hm+='<div class="fc-meta" style="margin-top:8px;line-height:1.8"><b>No data yet:</b> '+noData.map(function(v){return v.name;}).join(', ')+'</div>';
    $('tFleet').innerHTML=hm;return;}
  var h='<table><thead><tr><th>Vessel</th><th>Doing</th><th>Location</th><th>Hire</th><th>Charterer</th><th>Voy</th><th>Last update</th></tr></thead><tbody>';
  pg.rows.forEach(function(r){var hs=fleetHire(r),hc=(hs==='off_hire'||hs==='idle')?'warn':hs==='drydock'?'hot':'ok',mv=r.leg_status==='sea',voy=latestVoyage(g[r.vessel]);
    h+='<tr style="cursor:pointer"'+vAttr(r.vessel)+'><td>'+esc(r.vessel)+'</td><td>'+(mv?'<b>':'')+(doing[r.leg_status]||r.leg_status||'—')+(mv?'</b>':'')+'</td><td title="'+esc(r.location||'')+'">'+esc(r.location||'—')+'</td><td><span class="pill '+hc+'">'+(HIRELBL[hs]||hs||'—')+'</span></td><td title="'+esc(fleetCharterer(r)||'')+'">'+esc(fleetCharterer(r)||'—')+'</td><td>'+(voy||'—')+'</td><td title="'+new Date(r.created_at||r.report_ts).toLocaleString()+'">'+agoTxt(r.created_at||r.report_ts)+'</td></tr>';});
  if(noData.length)h+='<tr><td colspan="7" style="text-align:left;color:#98a2b3;font-size:12px;padding:8px 0">'+noData.length+' vessel'+(noData.length>1?'s':'')+' not yet reporting (hidden until first report)</td></tr>';
  $('tFleet').innerHTML=h+'</tbody></table>'+pg.nav;}
var GSEG=[],_ganttView='chart';
function toggleGanttView(){_ganttView=_ganttView==='chart'?'table':'chart';var b=$('ganttViewBtn');if(b)b.textContent=_ganttView==='chart'?'Table view':'Chart view';renderGantt();}
function ganttTable(perV,D,color){var rows=[];perV.forEach(function(pv){pv.segs.forEach(function(s){rows.push({v:pv.v,st:s.st,start:s.start,end:s.end,n:s.rows.length});});});
  if(!rows.length)return '<div class="hint">No data.</div>';
  rows.sort(function(a,b){return a.v<b.v?-1:a.v>b.v?1:a.start-b.start;});
  var days=function(ms){return Math.max(1,Math.round(ms/864e5));};
  return '<div class="lux"><table><thead><tr><th>Vessel</th><th>Status</th><th>From</th><th>To</th><th>Days</th><th>Reports</th></tr></thead><tbody>'+rows.map(function(r){var lbl=HIRELBL[r.st]||r.st.replace('_','-'),dot='<span class="gdot" style="margin:0 7px 0 0;background:'+(color[r.st]||'#c7cdd6')+'"></span>';return '<tr style="cursor:pointer"'+vAttr(r.v)+'><td>'+esc(r.v)+'</td><td style="white-space:nowrap">'+dot+(r.st==='idle'?'⚠️ ':'')+lbl+'</td><td>'+D(r.start)+'</td><td>'+D(r.end)+'</td><td>'+days(r.end-r.start)+'</td><td>'+r.n+'</td></tr>';}).join('')+'</tbody></table></div>';}
function shade(hex,amt){var c=String(hex).replace('#','');if(c.length===3)c=c[0]+c[0]+c[1]+c[1]+c[2]+c[2];var n=parseInt(c,16),r=Math.max(0,Math.min(255,(n>>16)+amt)),g=Math.max(0,Math.min(255,((n>>8)&255)+amt)),b=Math.max(0,Math.min(255,(n&255)+amt));return 'rgb('+r+','+g+','+b+')';}
var VPAL_L=['#0071e3','#1a7f43','#e8a33b','#b4468f','#0ca5b0','#d0453b','#6d5ae0','#c9821f','#2bb673','#3a7bd5','#e0629b','#7a8ca0','#8e44ad','#00a3a3','#e2711d','#4b6584']; // 16 distinct premium hues
var VPAL_D=['#5aa9f0','#5cc08a','#e6c273','#d18cbd','#5fc3cc','#e08a80','#9a90ee','#dda765','#6fd0a1','#7fa8e6','#e795b9','#a2aebd','#b78ad4','#5fc0c0','#e6a06d','#8395ac']; // same hues, lifted/desaturated so they read clean on the dark bg
function VPAL(){return document.documentElement.getAttribute('data-theme')==='dark'?VPAL_D:VPAL_L;}
var _vcMap=null;
function vesselColor(v){var src=(ALLVESSELS&&ALLVESSELS.length)?ALLVESSELS.map(function(x){return x.name;}):Array.from(new Set((typeof ROWS!=='undefined'?ROWS:[]).map(function(r){return r.vessel;})));src=src.filter(Boolean);
  var P=VPAL(),dk=(P===VPAL_D);
  if(!_vcMap||_vcMap._n!==src.length||_vcMap._d!==dk){_vcMap={_n:src.length,_d:dk};src.slice().sort().forEach(function(n,i){_vcMap[n]=P[i%P.length];});} // index-based → unique per vessel (no hash collisions) for the ~fleet size
  if(_vcMap[v])return _vcMap[v];var s=0,x=String(v||'');for(var j=0;j<x.length;j++)s=(s*31+x.charCodeAt(j))>>>0;return P[s%P.length];} // fallback for a vessel not in the fleet list
var _barShadow={id:'barShadow',beforeDatasetDraw:function(c){c.ctx.save();c.ctx.shadowColor='rgba(16,24,40,.25)';c.ctx.shadowBlur=12;c.ctx.shadowOffsetY=5;},afterDatasetDraw:function(c){c.ctx.restore();}}; // soft depth under bars (premium feel, no data-distorting 3D)
function _barLabels(vals,mob){return {id:'barLabels',afterDatasetsDraw:function(c){var ctx=c.ctx,m=c.getDatasetMeta(0);ctx.save();ctx.font='600 11px Inter,sans-serif';ctx.fillStyle=(getComputedStyle(document.documentElement).getPropertyValue('--muted')||'#6e6e73').trim();m.data.forEach(function(bar,i){var v=vals[i];if(v==null)return;var t=v>=1000?Math.round(v/1000)+'k':v;if(mob){ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillText(t,bar.x+6,bar.y);}else{ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillText(t,bar.x,bar.y-7);}});ctx.restore();}};}
function fuelBar(cv,S,onClick){
  // mobile: vertical bars smear 10+ vessel names no matter the rotation. Flip to horizontal
  // (one vessel per row, names left-aligned + readable) and cap to top-10 so rows fit the short box.
  var mob=window.matchMedia('(max-width:640px)').matches;
  if(mob)S=S.slice().sort(function(a,b){return b.consumed-a.consumed;}).slice(0,10);
  var vals=S.map(function(x){return x.consumed;}),cols=S.map(function(x){return idleColor(x);}),alert=S.map(function(x){return idlePillClass(x)==='hot';}); // hot = anomaly (idle ≥65% or >100 L/hr at anchor)
  function grad(ctx){var base=cols[ctx.dataIndex]||'#0071e3',a=ctx.chart.chartArea;if(!a)return base;var g=mob?ctx.chart.ctx.createLinearGradient(a.left,0,a.right,0):ctx.chart.ctx.createLinearGradient(0,a.bottom,0,a.top);g.addColorStop(0,base);g.addColorStop(1,shade(base,34));return g;}
  // spotlight: ⚠ on anomaly bars — the red fill alone isn't enough (color-blind unsafe, and it's the story of the chart). desktop=above bar, mobile=right of the value label.
  var _spot={id:'fuelSpot',afterDatasetsDraw:function(c){var ctx=c.ctx,m=c.getDatasetMeta(0);ctx.save();ctx.font='13px sans-serif';m.data.forEach(function(bar,i){if(alert[i]&&vals[i]>0){if(mob){ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillText('⚠️',bar.x+30,bar.y);}else{ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillText('⚠️',bar.x,bar.y-22);}}});ctx.restore();}};
  var valAxis={border:{display:false},grid:{color:'rgba(120,130,150,.12)'},ticks:{callback:function(v){return v.toLocaleString();},font:{size:11}}};
  var catAxis={border:{display:false},grid:{display:false},ticks:{font:{size:11},autoSkip:false,maxRotation:0,minRotation:0}};
  return new Chart(cv,{type:'bar',data:{labels:S.map(function(x){return x.vessel;}),datasets:[{data:vals,backgroundColor:grad,hoverBackgroundColor:function(ctx){return shade(cols[ctx.dataIndex]||'#0071e3',-14);},borderColor:function(ctx){return alert[ctx.dataIndex]?shade(cols[ctx.dataIndex]||'#d92d20',-22):'transparent';},borderWidth:function(ctx){return alert[ctx.dataIndex]?2:0;},borderRadius:8,borderSkipped:false,maxBarThickness:mob?18:54}]},options:{indexAxis:mob?'y':'x',responsive:true,maintainAspectRatio:false,layout:{padding:mob?{right:46,left:6}:{top:38}},plugins:{legend:{display:false},tooltip:{padding:10,displayColors:false,callbacks:{label:function(i){return ' '+i.raw.toLocaleString()+' L';},afterLabel:function(i){return alert[i.dataIndex]?'⚠️ high idle burn':'';}}}},scales:mob?{x:{border:{display:false},grid:{display:false},ticks:{display:false}},y:catAxis}:{y:valAxis,x:catAxis},onClick:function(e,el){if(el.length&&onClick)onClick(S[el[0].index].vessel);}},plugins:[_barShadow,_barLabels(vals,mob),_spot]});}
function renderGantt(){var all=filtered();if(!all.length){$('gantt').innerHTML='';GSEG=[];return;}
  var g=byVessel(all),t0=Math.min.apply(null,all.map(function(r){return +new Date(r.report_ts);})),t1=Math.max.apply(null,all.map(function(r){return +new Date(r.report_ts);})),span=(t1-t0)||1;
  var color={on_hire:'#1a7f43',off_hire:'#e8a33b',drydock:'#9aa3af',idle:'#cf5c36'},names=Object.keys(g).sort();GSEG=[];
  var D=function(ms){return new Date(ms).toLocaleDateString([],{month:'short',day:'numeric'});};
  // segments per vessel — shared by the chart and the table view
  var perV=names.map(function(v){var a=g[v],segs=[],cur=null;
    a.forEach(function(r){var st=r.hire_status||'unknown',ts=+new Date(r.report_ts);if(!cur||cur.st!==st){cur={st:st,start:ts,end:ts,rows:[r]};segs.push(cur);}else{cur.end=ts;cur.rows.push(r);}});
    if(segs.length)segs[segs.length-1].end=t1;
    return {v:v,segs:segs};});
  if(_ganttView==='table'){$('gantt').innerHTML=ganttTable(perV,D,color);return;}
  var ticks=6,axis='',grid='';for(var i=0;i<=ticks;i++){var pct=100*i/ticks,tms=t0+span*i/ticks;
    axis+='<span style="position:absolute;left:'+pct+'%;transform:translateX(-50%);font-size:10px;color:var(--muted);white-space:nowrap">'+D(tms)+'</span>';
    grid+='<div style="position:absolute;left:'+pct+'%;top:0;bottom:0;width:1px;background:var(--border)"></div>';}
  var rows='';
  perV.forEach(function(pv){var v=pv.v,bar='';pv.segs.forEach(function(s){var w=100*(s.end-s.start)/span;if(w<0.3)return;var si=GSEG.length;GSEG.push({v:v,s:s});bar+='<div class="gseg'+(s.st==='idle'?' gseg-alert':'')+'" data-si="'+si+'" data-v="'+esc(v)+'" style="width:'+w+'%;background-color:'+(color[s.st]||'#c7cdd6')+'"></div>';});
    rows+='<div class="grow"><span class="glabel">'+esc(v)+'</span><div class="gbar">'+bar+'</div></div>';});
  $('gantt').innerHTML='<div class="gaxis">'+axis+'</div><div style="position:relative"><div class="ggrid">'+grid+'</div>'+rows+'</div>';
  wireGantt();}
function wireGantt(){var tip=$('gtip');if(!tip){tip=document.createElement('div');tip.id='gtip';tip.style.cssText='position:fixed;z-index:9999;display:none;background:#10151f;color:#fff;padding:9px 11px;border-radius:8px;font-size:11px;line-height:1.55;max-width:300px;box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:none';document.body.appendChild(tip);}
  tip.style.display='none'; // re-render safety: a hovered bar can be destroyed before its mouseleave fires, orphaning the tip open
  if(!window._gtipGuard){window._gtipGuard=true; // root-cause guard: hide whenever pointer isn't over a gantt bar (covers orphaned element, fast exit, click→render)
    document.addEventListener('mouseover',function(e){if(tip.style.display!=='none'&&!(e.target.closest&&e.target.closest('.gseg')))tip.style.display='none';});
    window.addEventListener('scroll',function(){tip.style.display='none';},{passive:true});}
  var D=function(ms){return new Date(ms).toLocaleDateString([],{month:'short',day:'numeric'});};
  var DT=function(ms){return new Date(ms).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});};
  var doing={sea:'Sailing',anchor:'At anchor',port:'In port',loading:'Loading',discharging:'Discharging',standby:'Standby'};
  Array.prototype.forEach.call(document.querySelectorAll('#gantt .gseg'),function(el){
    el.style.cursor='pointer';
    el.onclick=function(){tip.style.display='none';var vv=el.getAttribute('data-v');if(vv){fVessel.value=vv;render();if(window.showTab)showTab('vessel');var dt=$('drillTitle');if(dt)dt.scrollIntoView({behavior:'smooth',block:'center'});}};
    el.onmouseenter=function(){var d=GSEG[+el.getAttribute('data-si')];if(!d)return;var s=d.s,locs=[],voys=[];
      s.rows.forEach(function(r){if(r.location&&locs.indexOf(r.location)<0)locs.push(r.location);if(r.voyage&&voys.indexOf(r.voyage)<0)voys.push(r.voyage);});
      var rep=s.rows.slice(-6).map(function(r){return '&nbsp;&nbsp;'+DT(r.report_ts)+' — '+(doing[r.leg_status]||r.leg_status||'?')+(r.location?' @ '+r.location:'');}).join('<br>');
      tip.innerHTML='<b>'+d.v+' — '+s.st.toUpperCase().replace('_','-')+'</b><br>'+D(s.start)+' → '+D(s.end)+' · '+s.rows.length+' report(s)'+(voys.length?'<br>Voyage: '+voys.join(', '):'')+(locs.length?'<br>Location: '+locs.slice(0,4).join(' | '):'')+'<br><span style="opacity:.55">Recent reports (verify):</span><br>'+rep;
      tip.style.display='block';};
    el.onmousemove=throttle(function(e){tip.style.left=Math.min(e.clientX+14,window.innerWidth-310)+'px';tip.style.top=(e.clientY+14)+'px';},24); // ~40fps, was per-pixel layout thrash
    el.onmouseleave=function(){tip.style.display='none';};});}
const DATA_API='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/fuel-portal'; // ponytail: read side on NEW; other consts still old until their functions deploy on new
const INTERPRETAPI='https://strnxevodpylqjpbpwsw.supabase.co/functions/v1/interpret-report';
function loadRules(){if(!$('ruleList'))return;authFetch(INTERPRETAPI+'?rules=1').then(function(r){return r.json();}).then(function(rs){if(!Array.isArray(rs))return;
  $('ruleList').innerHTML='<div class="rulebook-head">Current rulebook <b>('+rs.length+')</b> — read on every interpretation</div><div class="rulebook">'+rs.map(function(x){return '<div class="rulerow"><span class="rule-b"></span><span class="rule-t">'+esc(x.rule)+'</span><a href="#" class="rule-x" onclick="delRule(\''+x.id+'\');return false;">Remove</a></div>';}).join('')+'</div>';}).catch(function(){});}
function teachRule(){var el=$('ruleInput');if(!el)return;var t=el.value.trim();if(!t){return;}var m=$('ruleMsg');m.style.color='#6b7686';m.textContent='Saving…';authFetch(INTERPRETAPI,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({addRule:t})}).then(function(r){return r.json();}).then(function(){el.value='';m.style.color='#1a7f43';m.textContent='Added ✓ — every new report now follows this';loadRules();}).catch(function(){m.style.color='#b42318';m.textContent='Failed';});}
function delRule(id){authFetch(INTERPRETAPI+'?ruleId='+encodeURIComponent(id),{method:'DELETE'}).then(function(){loadRules();});}
// every select is rebuilt on each load(), and load() also runs on the realtime ping — so a filter the user set would silently snap back mid-look.
// keep the current pick if it still exists; fall back to "All" where there is one, else the first option.
function fillSel(id,opts,allLabel){var el=$(id);if(!el)return;var prev=el.value;
  // value= is explicit on purpose. An <option> without it falls back to its TEXT as its value, so
  // relabelling one (cVessel uppercases its labels) silently changes every option's value with it —
  // editCharter's prefill stops matching, submitCharter posts "AMELIA", and the vessel lookup 400s.
  el.innerHTML=(allLabel?'<option value="">'+allLabel+'</option>':'')+opts.map(function(o){return '<option value="'+esc(o)+'">'+esc(o)+'</option>';}).join('');
  if(prev&&opts.indexOf(prev)>=0)el.value=prev;else if(allLabel)el.value='';}
// Charter dropdown follows the ops board order (fleet grouping), not A-Z. Names must match ops/parse-raw-to-daily.mjs VESSELS.
// ponytail: exact-string match — a renamed/new vessel silently sorts to the end (alphabetically) rather than breaking. Fix the list if that happens.
var CHARTER_ORDER=['Bariles','Balyena','Modesto','Phil Cebu','Phil Mindanao','Kanduli','Tamban','Phil Bataan','Phil Bohol','Phil Laguna','Phil Leyte','Phil Samar','Phil Tarlac','IloIlo','Phil Bicol','FS-2','Espada','Gindara','Viana','Amelia','Ramona','Rosalinda','Phil Laoag','Dangit','Buaya'];
function charterOrder(names){var rank=function(n){var i=CHARTER_ORDER.indexOf(n);return i<0?CHARTER_ORDER.length:i;};
  return names.slice().sort(function(a,b){return rank(a)-rank(b)||a.localeCompare(b);});}
async function load(){try{const res=await authFetch(DATA_API+'?_='+Date.now(),{cache:'no-store'}); // JWT decides admin server-side; no-store+buster so a just-saved voyage/correction isn't hidden by a cached GET
  if(res.status===401){showLoader(false);gateReset();$('gerr').textContent='Wrong password';return;}
  const data=await res.json();var _role=sessionStorage.getItem('pnlrole')||'ops';IS_ADMIN=(_role==='admin'); // ponytail: admin gated client-side now; backend price>0 no longer required to enter
  document.body.classList.toggle('ops',!IS_ADMIN);$('gate').style.display='none';$('app').style.display='flex';renderUserBadge();
  var _eb=$('errbox');if(_eb){_eb.className='';_eb.innerHTML='';} // clear any prior refresh-error banner
  ROWS=data.map(x=>({...x,rob:+x.rob,total_cons:x.total_cons==null?null:+x.total_cons,price:+x.price}));
  // precision: drop exact-duplicate reports (backfill produced x2 identical rows) that skewed report counts + the ROB trend
  // when two rows share vessel|ts|fuel|rob, keep the one carrying a correction/voyage — else a correction hides behind its untouched twin after refresh. position = first-seen.
  var _score=function(r){return (r.corrected_by?2:0)+((r.voyage!=null&&r.voyage!=='')?1:0);};
  var _idx={},_keep=[];ROWS.forEach(function(r){var k=r.vessel+'|'+r.report_ts+'|'+r.fuel_type+'|'+r.rob;if(_idx[k]===undefined){_idx[k]=_keep.length;_keep.push(r);}else if(_score(r)>_score(_keep[_idx[k]]))_keep[_idx[k]]=r;});ROWS=_keep;
  try{var vm=await authFetch(CHARTERAPI+'?vessels=1').then(r=>r.json());ALLVESSELS=Array.isArray(vm)?vm:[];}catch(e){ALLVESSELS=[];}
  if(!ALLVESSELS.length)ALLVESSELS=[...new Set(ROWS.map(r=>r.vessel))].map(n=>({name:n,company:(ROWS.find(r=>r.vessel===n)||{}).company}));
  const cos=[...new Set(ALLVESSELS.map(v=>v.company).filter(Boolean))].sort(),ves=ALLVESSELS.map(v=>v.name).slice().sort();
  fillSel('fCompany',cos,'All');fillSel('fVessel',ves,'All');fillSel('sVessel',ves);fillSel('cVessel',charterOrder(ves));[].forEach.call($('cVessel').options,function(o){o.textContent=o.value.toUpperCase();}); // label only — option.value stays the canonical DB namefillSel('oaVessel',ves);
  OFFMAP={};ALLVESSELS.forEach(function(v){if(v.ops_officer)OFFMAP[v.name]=v.ops_officer;});renderOfficerList();
  VSPEC={};ALLVESSELS.forEach(function(v){if(v.me!=null||v.aux_sea!=null||v.pump!=null||v.speed!=null)VSPEC[v.name]={me:v.me,aux_sea:v.aux_sea,aux_port:v.aux_port,pump:v.pump,speed:v.speed};});
  const fr=Math.max(...ROWS.map(r=>+new Date(r.created_at||r.report_ts)));window._maxSeen=fr;
  // pipeline-down alarm: whole fleet silent this long = something upstream broke (parser/task/bot/sync). 18h clears a quiet night without false alarms. ponytail: tune STALE_H to real fleet cadence.
  var STALE_H=18,staleH=(Date.now()-fr)/3.6e6;dot.className='dot '+(staleH>STALE_H?'off':'on');
  var sb=$('staleBanner');if(sb){if(staleH>STALE_H){sb.style.display='block';sb.textContent='⚠ No new reports fleet-wide in '+Math.round(staleH)+'h — the data pipeline may be down. Newest report: '+new Date(fr).toLocaleString();}else sb.style.display='none';}
  fresh.textContent='Last received: '+new Date(fr).toLocaleString()+' · '+ROWS.length+' reports · refreshed '+new Date().toLocaleTimeString();
  const botR=ROWS.filter(r=>r.parsed_by==='bot');
  if(botR.length){const lb=botR.slice().sort((a,b)=>new Date(b.created_at||b.report_ts)-new Date(a.created_at||a.report_ts))[0];
    const bb=$('botbanner'),when=new Date(lb.created_at||lb.report_ts);window._botTs=+when; // botAgo() reticks the span below off this
    bb.innerHTML='<img class="ico" src="asset/report-bot.png" alt=""><b>Latest report via bot:</b> '+esc(lb.vessel)+' — '+esc(lb.location||'location n/a')+' · '+esc(lb.leg_status||'—')+' / '+esc(lb.hire_status||'—')+' · ROB '+lit(lb.rob)+' L<br><span class="t">Received <span id="botAgo">'+agoTxt(when)+'</span>  ·  '+when.toLocaleString()+'</span>'; // vessel/location/status come straight from the bot — escape before innerHTML
    bb.style.display='block';bb.style.cursor='pointer';bb.title='View all logs';bb.onclick=function(){if(window.showTab)showTab('log');};
    if(window._lastBot&&window._lastBot!==(lb.created_at||lb.report_ts)){bb.classList.add('fresh');setTimeout(function(){bb.classList.remove('fresh');},3000);}
    window._lastBot=lb.created_at||lb.report_ts;}
  await loadSoundings();render();showLoader(false);loadGPS();loadGpsTracks();loadPrices();loadCharters().then(function(){if(ROWS.length)renderSpeed(filtered());}); /* charters land after the first paint, so the speed panel would otherwise sit on service speed all session — repaint just that panel once the fixtures are in */ if(IS_ADMIN){loadRules();loadEdits().then(renderEditMonitor);} /* ponytail: audit trail is its own table, so it loads after the first paint. Block comment, not // — this line packs many statements. */ if(!window._cockpit){window._cockpit=true;setTimeout(function(){buildCockpit();cadetMode();initMotion();},350);}else cadetMode();initRealtime();}catch(e){showLoader(false);
  // A transient fetch failure during a refresh shouldn't dump the user back to the login screen (reads as a
  // surprise logout). If the app is already open, show an in-app retry banner; only gate on genuine first-load failure.
  if($('app')&&$('app').style.display!=='none'){var eb=$('errbox');if(eb){eb.className='err';eb.style.margin='12px 0';eb.innerHTML='Couldn’t refresh data: '+esc(e.message||String(e))+' <button class="seg" onclick="var b=this.closest(&quot;.err&quot;);if(b)b.innerHTML=&quot;Retrying…&quot;;load()" style="margin-left:8px">Retry</button>';}}
  else{gateReset();$('gerr').textContent='Error: '+(e.message||e);}}}
function hav(a,b,c,d){var R=6371000,p=Math.PI/180,x=(c-a)*p,y=(d-b)*p,A=Math.sin(x/2)*Math.sin(x/2)+Math.cos(a*p)*Math.cos(c*p)*Math.sin(y/2)*Math.sin(y/2);return 2*R*Math.asin(Math.sqrt(A));}
function normName(s){return (s||'').toUpperCase().replace(/\b(MV|M\/V|MT|M\/T|FB|MB|LCT|PHIL|PHILIPPINE|PHILIPPINES)\b/g,'').replace(/[^A-Z0-9]/g,'');}
function repGeo(){var g={};ROWS.forEach(function(r){if(r.rep_lat==null||r.rep_lng==null)return;var k=r.vessel,t=+new Date(r.report_ts);if(!g[k]||t>g[k].t)g[k]={lat:+r.rep_lat,lng:+r.rep_lng,t:t,loc:r.location};});return g;}
function matchRep(name,RG){var n=normName(name);if(!n)return null;for(var v in RG){var vn=normName(v);if(vn&&(n.indexOf(vn)>=0||vn.indexOf(n)>=0))return {v:v,g:RG[v]};}return null;}
function initMap(){if(MAP)return;MAP=L.map('map',{scrollWheelZoom:true}).setView([12.6,122.5],5);L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© OpenStreetMap'}).addTo(MAP);GPSLAYER=L.layerGroup().addTo(MAP);ROUTELAYER=L.layerGroup().addTo(MAP);}
function loadGPS(){if(!sessionStorage.getItem('pnlrole')||document.hidden)return;try{initMap();}catch(e){return;}fetch(GPSAPI+'?pw='+encodeURIComponent(PW)).then(function(r){return r.json();}).then(function(d){window._gps=d;renderMap(d);renderMiniMap();}).catch(function(){$('gpsMeta').textContent='GPS feed unavailable';});}
// ponytail: a 2nd Leaflet map is heavier than an SVG dot-plot, but it's ~12 lines vs hand-rolling a projection. Non-interactive + collapsed-rail-only, so the cost is a handful of cached tiles. Swap for a static canvas if the rail ever feels sluggish.
var MINIMAP=null,MINILAYER=null;
function renderMiniMap(){var el=document.getElementById('miniMap');if(!el||!el.offsetParent||typeof L==='undefined')return; // offsetParent null = hidden (rail expanded) → skip
  if(!MINIMAP){MINIMAP=L.map(el,{zoomControl:false,attributionControl:false,dragging:false,scrollWheelZoom:false,doubleClickZoom:false,boxZoom:false,keyboard:false,tap:false});L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18}).addTo(MINIMAP);MINILAYER=L.layerGroup().addTo(MINIMAP);}
  MINIMAP.invalidateSize();MINILAYER.clearLayers();
  var ps=(window._gps&&window._gps.positions)||[],pts=[];
  ps.forEach(function(p){if(isNaN(p.lat)||isNaN(p.lng))return;pts.push([p.lat,p.lng]);L.circleMarker([p.lat,p.lng],{radius:3,color:'#fff',weight:1,fillColor:'#0071e3',fillOpacity:1}).addTo(MINILAYER);});
  if(pts.length===1)MINIMAP.setView(pts[0],7);else if(pts.length>1)MINIMAP.fitBounds(pts,{padding:[8,8]});else MINIMAP.setView([12.6,122.5],4);}
function focusVessel(imei){if(!imei){var all=Object.keys(GMARKERS).map(function(k){return GMARKERS[k].getLatLng();});if(MAP&&all.length)MAP.fitBounds(all,{padding:[40,40]});return;}var m=GMARKERS[imei];if(m){MAP.setView(m.getLatLng(),12,{animate:true});m.openPopup();}}
function renderMap(d,fit){if(!MAP)return;GPSLAYER.clearLayers();GMARKERS={};var ps=(d&&d.positions)||[],now=Date.now(),pts=[],rows='',RG=repGeo(),rad=+($('gpsRad')?$('gpsRad').value:2),opts='<option value="">All vessels</option>';
  if(!ps.length){$('gpsMeta').textContent='no trackers reporting yet';$('gpsList').textContent='';return;}
  ps.forEach(function(p){if(isNaN(p.lat)||isNaN(p.lng))return;
    var fix=p.gps_time?new Date(p.gps_time.replace(' ','T')+'Z'):null,ageH=fix?Math.round((now-fix.getTime())/3600000):null,stale=ageH!=null&&ageH>12,moving=p.speed>0.5,col=stale?'#e8a33b':(moving?'#1a7f43':'#0071e3');
    var mr=matchRep(p.name,RG),sym='○',symTxt='no report coords to compare';
    if(mr){var dist=hav(p.lat,p.lng,mr.g.lat,mr.g.lng)/1852,repAgeH=(now-mr.g.t)/3600000;
      if(repAgeH>72){sym='⏸';symTxt='last report >3 days old ('+dist.toFixed(1)+' NM)';}
      else if(dist<=rad){sym='✅';symTxt='verified — '+dist.toFixed(1)+' NM from report';}
      else if(dist<=2*rad){sym='⚠️';symTxt='watch — '+dist.toFixed(1)+' NM from report';}
      else{sym='❌';symTxt='MISMATCH — '+dist.toFixed(1)+' NM from report';}
      var rm=L.marker([mr.g.lat,mr.g.lng],{icon:L.divIcon({className:'',html:'<div class="repmk"></div>',iconSize:[0,0]})});rm.bindPopup('Crew-reported position<br><b>'+mr.v+'</b><br>'+(mr.g.loc||'')+'<br>'+new Date(mr.g.t).toLocaleString());rm.addTo(GPSLAYER);
      L.polyline([[p.lat,p.lng],[mr.g.lat,mr.g.lng]],{color:(sym==='❌'?'#c0392b':sym==='⚠️'?'#e8a33b':'#9aa3af'),weight:2,dashArray:'5,5'}).addTo(GPSLAYER);}
    var rot=moving&&p.direction!=null?p.direction:0,glyph=moving?'<span style="transform:rotate('+(45+rot)+'deg)">➤</span>':'<span>⛴</span>';
    var html='<div class="shipmk"><div class="shiphd" style="background:'+col+'">'+glyph+'</div><div class="shiplbl">'+p.name+' '+sym+'</div></div>';
    var mk=L.marker([p.lat,p.lng],{icon:L.divIcon({className:'shipdiv',html:html,iconSize:[0,0],iconAnchor:[0,0]})});
    mk.bindPopup('<b>'+p.name+'</b> '+sym+'<br>'+p.lat.toFixed(5)+', '+p.lng.toFixed(5)+'<br>Status: '+(moving?'<b>moving '+p.speed+' kn</b>':'stopped')+'<br>Last fix: '+(p.gps_time||'—')+(ageH!=null?' ('+ageH+'h ago)':'')+'<br>Battery: '+(p.battery_pct!=null?p.battery_pct+'%':'—')+' · Sats: '+(p.gps_signal!=null?p.gps_signal:'—')+'<br>Accuracy vs report: <b>'+symTxt+'</b><br><a href="#" onclick="loadRoute(\''+p.imei+'\');return false;">▸ Show route</a>');
    mk.addTo(GPSLAYER);GMARKERS[p.imei]=mk;pts.push([p.lat,p.lng]);
    opts+='<option value="'+p.imei+'">'+p.name+' '+sym+' — '+(moving?p.speed+' kn':'stopped')+'</option>';});
  if($('gpsFind')){var _sel=$('gpsFind').value;$('gpsFind').innerHTML=opts;if(_sel)$('gpsFind').value=_sel;} // keep the user's vessel pick across live refreshes
  if(fit||!window._gpsFit){if(pts.length===1)MAP.setView(pts[0],11);else if(pts.length>1)MAP.fitBounds(pts,{padding:[40,40]});window._gpsFit=true;} // auto-frame once (or when forced on tab-open); live polls keep the current view
  $('gpsMeta').textContent=''+ps.length+' tracker'+(ps.length>1?'s':'')+' · updated '+new Date().toLocaleTimeString();
  $('gpsList').innerHTML='<span class="hint">Pick a vessel from <b>List of vessels</b> to zoom to it · <b>All vessels</b> fits the whole fleet.</span>';}
function loadRoute(imei){if(!ROUTELAYER)return;playStop();ROUTELAYER.clearLayers();TRACK=[];var days=+($('gpsDays')?$('gpsDays').value:3);$('gpsMeta').textContent='loading route…';
  fetch(GPSAPI+'?pw='+encodeURIComponent(PW)+'&route='+encodeURIComponent(imei)+'&days='+days).then(function(r){return r.json();}).then(function(d){
    TRACK=(d&&d.track)||[];if(!TRACK.length){$('gpsMeta').textContent='no route data for that window';$('playbar').style.display='none';return;}
    var line=TRACK.map(function(t){return [t.lat,t.lng];});
    L.polyline(line,{color:'#9ab8e0',weight:3,opacity:.55}).addTo(ROUTELAYER);
    TRAVELED=L.polyline([],{color:'#0071e3',weight:4,opacity:.95}).addTo(ROUTELAYER);
    L.circleMarker(line[0],{radius:6,color:'#fff',fillColor:'#1a7f43',fillOpacity:1,weight:2}).bindPopup('Start: '+(TRACK[0].gps_time||'')).addTo(ROUTELAYER);
    L.circleMarker(line[line.length-1],{radius:6,color:'#fff',fillColor:'#c0392b',fillOpacity:1,weight:2}).bindPopup('End: '+(TRACK[TRACK.length-1].gps_time||'')).addTo(ROUTELAYER);
    PLAYMARK=L.marker(line[0],{icon:L.divIcon({className:'shipdiv',html:'<div class="shipmk"><div class="shiphd" style="background:#0071e3"><span>⛴</span></div></div>',iconSize:[0,0],iconAnchor:[0,0]})}).addTo(ROUTELAYER);
    var dist=0;for(var i=1;i<TRACK.length;i++)dist+=hav(TRACK[i-1].lat,TRACK[i-1].lng,TRACK[i].lat,TRACK[i].lng);dist=dist/1852;
    var dt0=TRACK[0].gps_time,dt1=TRACK[TRACK.length-1].gps_time,dur=0;try{dur=(new Date(dt1.replace(' ','T')+'Z')-new Date(dt0.replace(' ','T')+'Z'))/3600000;}catch(e){}
    $('playSummary').innerHTML='<b>'+dist.toFixed(1)+' nmi</b> · '+TRACK.length+' fixes'+(dur>0?' · '+dur.toFixed(0)+'h':'')+' · '+dt0+' → '+dt1;
    $('playSlider').max=TRACK.length-1;$('playSlider').value=0;$('playbar').style.display='block';
    MAP.fitBounds(line,{padding:[40,40]});playSeek(0);
    $('gpsMeta').textContent='route loaded ('+days+'d) · press ▶ to replay';
  }).catch(function(){$('gpsMeta').textContent='route unavailable';});}
function playSeek(i){if(!TRACK.length)return;TRACKI=i;var t=TRACK[i];if(PLAYMARK)PLAYMARK.setLatLng([t.lat,t.lng]);
  if(TRAVELED)TRAVELED.setLatLngs(TRACK.slice(0,i+1).map(function(x){return [x.lat,x.lng];}));
  var spd=t.speed;if((spd==null||isNaN(spd))&&i>0){var p=TRACK[i-1],dt=0;try{dt=(new Date(t.gps_time.replace(' ','T')+'Z')-new Date(p.gps_time.replace(' ','T')+'Z'))/3600000;}catch(e){}if(dt>0)spd=hav(p.lat,p.lng,t.lat,t.lng)/1852/dt;}
  $('playRead').innerHTML=(t.gps_time||'')+'  ·  '+t.lat.toFixed(4)+', '+t.lng.toFixed(4)+'  ·  '+(spd!=null&&!isNaN(spd)?spd.toFixed(1)+' kn':'—');
  var sl=$('playSlider');if(sl)sl.value=i;}
function playToggle(){if(PLAYTIMER){playStop();return;}if(!TRACK.length)return;if(TRACKI>=TRACK.length-1)TRACKI=0;$('playBtn').textContent='⏸ Pause';
  var iv=+($('playSpeed')?$('playSpeed').value:300);PLAYTIMER=setInterval(function(){if(TRACKI>=TRACK.length-1){playStop();return;}playSeek(TRACKI+1);},iv);}
function playStop(){if(PLAYTIMER){clearInterval(PLAYTIMER);PLAYTIMER=null;}var b=$('playBtn');if(b)b.textContent='▶ Play';}
function toggleExpand(){var b=$('lineBox');if(!b)return;b.classList.toggle('big');if(LINE)setTimeout(function(){LINE.resize();},60);}
var _drender=debounce(function(){if(ROWS.length)render();},120); // ponytail: 1 delegated+debounced listener; was 4 dup listeners firing heavy render()
document.addEventListener('change',function(ev){if(['fCompany','fVessel','fPeriod','fFuel'].indexOf(ev.target.id)>=0){_pg={};_drender();}}); // reset table pages on filter change
// Password recovery: the reset email link lands back here with #access_token=…&type=recovery.
// Supabase never stores a readable password — this lets the user SET a new one. ponytail: prompt-based (rare flow); swap for an inline gate form if the UX matters.
(function(){try{var h=location.hash||'';if(h.indexOf('type=recovery')<0||h.indexOf('access_token=')<0)return;
  var tok=(h.match(/access_token=([^&]+)/)||[])[1];if(!tok)return;
  history.replaceState(null,'',location.pathname+location.search); // strip the token from the address bar
  var pw=window.prompt('Set a new password (8+ chars, mix letters and a number):');if(pw==null)return;
  if(pwStrength(pw).score<2){window.alert('Password too weak — use 8+ chars with upper/lower and a number or symbol.');return;}
  if(window.prompt('Re-type the new password to confirm:')!==pw){window.alert('Passwords did not match — click the reset link again.');return;}
  fetch(SB_URL+'/auth/v1/user',{method:'PUT',headers:{apikey:SB_PUBKEY,Authorization:'Bearer '+tok,'Content-Type':'application/json'},body:JSON.stringify({password:pw})})
   .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
   .then(function(res){window.alert(res.ok?'Password updated — sign in with your new password.':('Could not update: '+((res.d&&(res.d.msg||res.d.error_description||res.d.error))||'the link may have expired — request a new reset.')));})
   .catch(function(){window.alert('Network error — try the reset link again.');});
}catch(e){}})();
var _sr=sessionStorage.getItem('pnlrole')||localStorage.getItem('pnlrole'); // localStorage = "stay logged in"
if(_sr){if(!sessionStorage.getItem('pnlrole')){sessionStorage.setItem('pnlrole',_sr);sessionStorage.setItem('pnlname',localStorage.getItem('pnlname')||'');}PW='PNLfuel2026';showLoader(true);load();} // token restored via localStorage pnlrefresh in freshToken()
function logout(){try{sessionStorage.clear();localStorage.removeItem('pnlrole');localStorage.removeItem('pnlname');localStorage.removeItem('pnlrefresh');}catch(e){}location.reload();}
var _idle;function resetIdle(){clearTimeout(_idle);_idle=setTimeout(logout,3600000);}
// header live clock — always Philippine time (Asia/Manila) regardless of the viewer's browser TZ
var _clkT=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true});
var _clkD=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',weekday:'long',day:'numeric',month:'long',year:'numeric'});
function tickClock(){var t=$('ncTime');if(!t)return;var n=new Date();t.textContent=_clkT.format(n);var d=$('ncDate');if(d)d.textContent=_clkD.format(n);}
tickClock();setInterval(tickClock,1000);
['click','keydown','touchstart','pointerdown'].forEach(function(ev){window.addEventListener(ev,resetIdle,{passive:true});});
window.addEventListener('scroll',throttle(resetIdle,1000),{passive:true});resetIdle(); // ponytail: throttle scroll, fires per-pixel otherwise
var _rz;window.addEventListener('resize',function(){clearTimeout(_rz);_rz=setTimeout(function(){if(ROWS.length)renderFleet();},250);});
async function poll(){try{if(!sessionStorage.getItem('pnlrole'))return;var ap=document.getElementById('app');if(!ap||ap.style.display==='none')return;
  var d=await authFetch(DATA_API+'?_='+Date.now(),{cache:'no-store'}).then(function(r){return r.json();});
  if(!Array.isArray(d)||!d.length)return;
  var mx=Math.max.apply(null,d.map(function(x){return +new Date(x.created_at||x.report_ts);}));
  if(window._maxSeen&&mx>window._maxSeen){load();}window._maxSeen=Math.max(window._maxSeen||0,mx);}catch(e){}}
// "Received 4 min ago" is a clock, not a snapshot. It used to be baked in at load() and sat there lying until the
// next report arrived. Reticked on the poll timer that already exists — no second interval.
function botAgo(){var el=$('botAgo');if(el&&window._botTs)el.textContent=agoTxt(window._botTs);}
setInterval(function(){botAgo();poll();loadGPS();},60000); // ponytail: 60s poll — fuel-report fallback + live GPS refresh. TrackSolid is pull-only REST; tighten this interval for a more "live" map, or add a separate faster GPS timer if 60s feels slow. True push needs the out-of-repo swift-processor function to subscribe to TrackSolid and write fixes to a table we listen on.
// Realtime "instant" refresh: the webhook broadcasts a content-free 'new report' ping (no row data → no price leak);
// on it we re-fetch through the secure fuel-portal (which strips price for non-admins). Debounced so a backfill burst = one reload.
var _rt=null;
function initRealtime(){if(_rt||!window.supabase)return;
  try{var sb=window.supabase.createClient(SB_URL,SB_PUBKEY);
    var refetch=debounce(function(){var ap=document.getElementById('app');if(ap&&ap.style.display!=='none'&&sessionStorage.getItem('pnlrole'))load();},1200);
    _rt=sb.channel('reports').on('broadcast',{event:'new'},refetch).subscribe();
  }catch(e){_rt=null;}}
// tell every other open session to re-fetch after a charter change (reports already ping via the webhook). self:false → sender doesn't reload twice.
function rtPing(){try{if(_rt)_rt.send({type:'broadcast',event:'new'});}catch(e){}}
// premium entrance: GSAP core only (no scroll hijack). reduced-motion respected; clearProps means nothing can stay stuck even if a hidden-tab element fires.
function initMotion(){if(window._motion||!window.gsap)return;window._motion=true;
  try{if(window.matchMedia&&matchMedia('(prefers-reduced-motion:reduce)').matches)return;
    var g=window.gsap;g.defaults({ease:'power3.out'});
    g.from('#cockpitTabs .ctab',{opacity:0,x:-12,duration:.5,stagger:.05,clearProps:'all'});
    g.from('.cards .card',{opacity:0,y:16,duration:.55,stagger:.06,delay:.05,clearProps:'all'}); // overview cards fade-up (always visible on the default tab)
  }catch(e){}}
// Sign In <-> Sign Up. CSS does the slide; .morphing runs the blob squash on the blue panel while it crosses.
function authMode(signup){var a=document.getElementById('auth');if(!a)return;
  a.classList.toggle('signup-mode',!!signup);
  var form=a.querySelector(signup?'.auth-signup form':'.auth-signin form');
  if(matchMedia('(prefers-reduced-motion:reduce)').matches){if(form)form.querySelector('input,select').focus();return;}
  a.classList.add('morphing');clearTimeout(authMode._t);
  authMode._t=setTimeout(function(){a.classList.remove('morphing');if(form)form.querySelector('input,select').focus();},740);
  // fields ride in behind the panel — overwrite so rapid toggling can't strand one at opacity 0
  if(window.gsap&&form)gsap.from(form.children,{opacity:0,y:14,duration:.42,stagger:.045,delay:.26,ease:'power3.out',overwrite:true,clearProps:'all'});
}

// ---- Export: reads the table already on screen, so it exports exactly what you filtered to.
// ponytail: no jsPDF — PDF is the browser's own print-to-PDF. CSV is hand-rolled (5 lines).
// .xlsx uses ExcelJS because styled OOXML means hand-writing a ZIP container + CRC32 + 6 XML parts;
// that is a 3am bug farm, and SheetJS's free build cannot style cells at all. Loaded on first click only.
// A cell is UI-only when everything in it sits inside a link/button — the "view"/"fix" columns.
// Exporting those gives a spreadsheet full of the word "fix", so drop the whole column.
function isActionCell(c){
  if(!c.querySelector)return false; // plain object in tests
  var a=c.querySelector('a,button');
  return !!a && (c.textContent||'').trim()===(a.textContent||'').trim();
}
function dataCols(t){
  var body=[].filter.call(t.rows,function(r,i){return i>0;});
  var n=t.rows[0]?t.rows[0].cells.length:0,keep=[];
  for(var i=0;i<n;i++){
    // Blank cells don't vote — the price-book "remove" column is empty on baseline rows.
    var col=body.map(function(r){return r.cells[i];})
      .filter(function(c){return c&&(c.textContent||'').trim();});
    if(!col.length||!col.every(isActionCell))keep.push(i); // header-only tables keep everything
  }
  return keep;
}
// Rows as plain text, action columns already dropped. Both CSV and xlsx go through this.
function tableMatrix(t){
  var keep=dataCols(t);
  return [].map.call(t.rows,function(r){
    return keep.map(function(i){
      var c=r.cells[i];
      return c?(c.textContent||'').replace(/\s+/g,' ').trim():'';
    });
  });
}
function tableCsv(t){
  return tableMatrix(t).map(function(r){
    return r.map(function(s){return '"'+s.replace(/"/g,'""')+'"';}).join(',');
  }).join('\r\n');
}
function expName(panel,ext){
  var h=panel.querySelector('h2'),name='export';
  if(h){h=h.cloneNode(true);h.querySelectorAll('.expwrap,.note').forEach(function(w){w.remove();});name=h.textContent;} // buttons and the sub-note live in the h2 — keep both out of the filename
  return name.replace(/[^\w ]+/g,'').trim().replace(/\s+/g,'-').toLowerCase().slice(0,60)
    +'-'+new Date().toISOString().slice(0,10)+'.'+ext;
}
function exportCsv(panel){
  var t=panel.querySelector('table');if(!t)return;
  var url=URL.createObjectURL(new Blob(['﻿'+tableCsv(t)],{type:'text/csv;charset=utf-8'})); // BOM so Excel reads ₱/° as UTF-8
  var a=document.createElement('a');a.href=url;a.download=expName(panel,'csv');a.click();
  setTimeout(function(){URL.revokeObjectURL(url);},1000);
}
// Excel should get numbers and dates as numbers and dates, not text — otherwise nobody can sum a column.
// Strips ₱ , % and thousands separators; leaves anything ambiguous (IDs, "19,850 L", codes) as text.
function cellValue(s){
  s=(s||'').replace(/\s+/g,' ').trim();
  if(!s||s==='—'||s==='-')return null;
  var n=s.replace(/[₱$,\s]/g,'');
  if(/^-?\d+(\.\d+)?%$/.test(n))return {v:parseFloat(n)/100,fmt:'0.0%'};
  if(/^-?\d+(\.\d+)?$/.test(n)&&!/^0\d/.test(n)) // leading zero => an ID, keep it text
    return {v:parseFloat(n),fmt:/[₱$]/.test(s)?'#,##0.00':(n.indexOf('.')>-1?'#,##0.00':'#,##0')};
  // Two shapes only, both anchored: ISO, and what toLocaleString() emits (every table here renders that).
  // Anchored so a vessel name or a code can never be fed to Date.parse and come back as a bogus date.
  var iso=/^(\d{4}-\d{2}-\d{2})([ T](\d{2}:\d{2})(:\d{2})?)?$/.exec(s);
  if(iso){var di=new Date(s.replace(' ','T'));if(!isNaN(di))return {v:di,fmt:iso[3]?'yyyy-mm-dd hh:mm':'yyyy-mm-dd'};}
  var loc=/^(\d{1,2}\/\d{1,2}\/\d{4})(,?\s+(\d{1,2}:\d{2})(:\d{2})?(\s*[AaPp]\.?[Mm]\.?)?)?$/.exec(s);
  if(loc){var dl=new Date(s.replace(',',''));if(!isNaN(dl))return {v:dl,fmt:loc[3]?'yyyy-mm-dd hh:mm':'yyyy-mm-dd'};}
  return {v:s,fmt:null};
}
// ExcelJS converts a Date to an Excel serial via UTC, but an .xlsx serial has no timezone — it is
// wall-clock. Without this shift a 06:45 Manila report writes as 22:45 the previous day (UTC+8).
// ponytail: shift at the write boundary only; cellValue keeps returning the true Date.
function xlDate(d){return new Date(d.getTime()-d.getTimezoneOffset()*60000);}
var _xlsxLoading=null;
function loadExcelJs(){
  if(window.ExcelJS)return Promise.resolve(window.ExcelJS);
  if(_xlsxLoading)return _xlsxLoading;
  _xlsxLoading=new Promise(function(res,rej){
    var s=document.createElement('script');
    s.src='https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
    s.onload=function(){window.ExcelJS?res(window.ExcelJS):rej(new Error('ExcelJS missing'));};
    s.onerror=function(){_xlsxLoading=null;rej(new Error('offline'));};
    document.head.appendChild(s);
  });
  return _xlsxLoading;
}
function exportXlsx(panel,btn){
  var t=panel.querySelector('table');if(!t)return;
  var label=btn?btn.textContent:'';if(btn){btn.disabled=true;btn.textContent='…';}
  return loadExcelJs().then(function(ExcelJS){
    var wb=new ExcelJS.Workbook();wb.creator='PNL Fleet Fuel';wb.created=new Date();
    var title=expName(panel,'').replace(/-\d{4}-\d{2}-\d{2}\.$/,'').replace(/-/g,' ')
      .replace(/\b\w/g,function(m){return m.toUpperCase();});
    var ws=wb.addWorksheet(title.slice(0,28)||'Export',{views:[{state:'frozen',ySplit:2,showGridLines:false}],pageSetup:{orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0}});

    var rows=tableMatrix(t);
    var head=rows.shift()||[];
    // ponytail: first row is the header. Every table here is built by tbl()/innerHTML with a real <thead>, so this holds.

    ws.mergeCells(1,1,1,Math.max(head.length,1));
    var band=ws.getCell(1,1);
    band.value=title+'  —  '+new Date().toLocaleString();
    band.font={bold:true,size:13,color:{argb:'FFFFFFFF'}};
    band.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF0F172A'}};
    band.alignment={vertical:'middle',horizontal:'left',indent:1};
    ws.getRow(1).height=26;

    ws.addRow(head).eachCell(function(c){
      c.font={bold:true,color:{argb:'FFFFFFFF'}};
      c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1E3A8A'}};
      c.alignment={vertical:'middle',horizontal:'center',wrapText:true};
      c.border={bottom:{style:'thin',color:{argb:'FF0F172A'}}};
    });
    ws.getRow(2).height=20;

    rows.forEach(function(r,i){
      var row=ws.addRow(r.map(function(x){var p=cellValue(x);if(!p)return null;return p.v instanceof Date?xlDate(p.v):p.v;}));
      row.eachCell({includeEmpty:true},function(c,n){
        var p=cellValue(r[n-1]);
        if(p&&p.fmt)c.numFmt=p.fmt;
        // Dates are objects, not numbers — they were falling through to left. Excel right-aligns both.
        var num=typeof c.value==='number'||c.value instanceof Date;
        // indent 1 keeps a right-aligned value off the next column's text ("06:00Gindara")
        c.alignment={vertical:'middle',horizontal:num?'right':'left',indent:1,wrapText:false};
        c.border={bottom:{style:'hair',color:{argb:'FFD8DEE9'}}};
        if(i%2)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF6F8FB'}}; // banded rows
      });
    });

    // Width from the longest cell in each column, clamped so one long note can't blow out the sheet.
    ws.columns.forEach(function(col,i){
      var w=String(head[i]||'').length+4; // +4 so the autofilter arrow can't clip the header text
      rows.forEach(function(r){w=Math.max(w,String(r[i]==null?'':r[i]).length);});
      col.width=Math.min(Math.max(w+3,12),42);
    });
    if(head.length)ws.autoFilter={from:{row:2,column:1},to:{row:2,column:head.length}};

    return wb.xlsx.writeBuffer().then(function(buf){
      var url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      var a=document.createElement('a');a.href=url;a.download=expName(panel,'xlsx');a.click();
      setTimeout(function(){URL.revokeObjectURL(url);},1000);
    });
  }).catch(function(){
    window.alert('Could not load the Excel builder (you may be offline). Falling back to CSV — it opens in Excel too.');
    exportCsv(panel);
  }).then(function(){if(btn){btn.disabled=false;btn.textContent=label;}});
}
function exportPdf(panel){
  document.querySelectorAll('.printing').forEach(function(el){el.classList.remove('printing');});
  panel.classList.add('printing');
  window.print(); // print CSS hides everything else; user picks "Save as PDF"
  setTimeout(function(){panel.classList.remove('printing');},500);
}
// One delegated listener for every panel, now and after any re-render.
document.addEventListener('click',function(ev){
  var b=ev.target.closest&&ev.target.closest('.expbtn');if(!b)return;
  var panel=b.closest('.panel');if(!panel)return;
  if(b.dataset.k==='xlsx')exportXlsx(panel,b);
  else if(b.dataset.k==='pdf')exportPdf(panel);
  else exportCsv(panel);
});
// Buttons are injected once; CSS :has(table) hides them on panels that have no table yet.
try{document.querySelectorAll('#app .panel > h2').forEach(function(h){
  if(h.querySelector('.expbtn'))return;
  h.insertAdjacentHTML('beforeend','<span class="expwrap"><button type="button" class="expbtn expbtn-primary" data-k="xlsx" title="Download this table as a formatted Excel workbook">Excel</button><button type="button" class="expbtn" data-k="csv" title="Download this table as plain CSV">CSV</button><button type="button" class="expbtn" data-k="pdf" title="Print or save this table as PDF">PDF</button></span>');
});}catch(e){}
try{document.querySelectorAll('.pweye').forEach(function(b){b.innerHTML=SVG_EYE;});if(window.caStrength)caStrength();}catch(e){} // init eye icons + signup strength meter
// premium calendar popup. dateFormat Y-m-d keeps input.value identical to the old <input type=date>, so every read/write site stays as-is.
// If the CDN is blocked or we're offline, .dp is a bare type=text box — free-text where a date belongs. Fall back to the
// native picker instead, which is what these fields were before flatpickr.
try{if(window.flatpickr)flatpickr('.dp',{dateFormat:'Y-m-d',disableMobile:false, // mobile falls back to the OS wheel — better than a 300px grid on a phone
  onReady:function(sel,str,fp){if(!fp.calendarContainer)return; // mobile uses the native OS picker — no calendar to add a Clear button to
    var b=document.createElement('button');b.type='button';b.className='fp-clear';b.textContent='Clear';b.onclick=function(){fp.clear();fp.close();};fp.calendarContainer.appendChild(b);}});
  else document.querySelectorAll('.dp').forEach(function(el){el.type='date';el.classList.remove('dp');});}catch(e){}
