/* Crave live platform (customer side): phone + OTP login, table booking on the floor map, event tickets,
   My Crave (points across all outlets, wallet, wallet QR, bookings). Talks to the crave-api function.
   Loads after os.js and replaces its demo routes for book, passes and rewards; adds login and me. */
(function(){
const API='https://djpzvyxzbvwxdfqybsrq.supabase.co/functions/v1/crave-api';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inr=n=>'₹'+Number(n||0).toLocaleString('en-IN');
const pad=n=>String(n).padStart(2,'0');
const today=()=>{const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`};
const fmtDate=s=>{if(!s)return'';const [y,m,d]=s.split('-').map(Number);const o={weekday:'short',day:'numeric',month:'short'};if(y!==new Date().getFullYear())o.year='numeric';return new Date(y,m-1,d).toLocaleDateString('en-IN',o)};
const when=s=>new Date(s).toLocaleString('en-IN',{day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
const foot=()=>window.CRAVE_FOOT||'';
const qr=(text,cell=4)=>{try{const q=qrcode(0,'M');q.addData(text);q.make();return q.createSvgTag({cellSize:cell,margin:1,scalable:true})}catch(e){return ''}};
const OUT={crave:'Crave','outlet-a':'Restaurant A','outlet-b':'Restaurant B'};

const store={get(k){try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}},set(k,v){try{v==null?localStorage.removeItem(k):localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
let SES=store.get('crave-session');
let CFG=null;
async function api(action,data={}){
  const h={'content-type':'application/json'};if(SES&&SES.token)h.authorization='Bearer '+SES.token;
  let r,j;
  try{r=await fetch(API,{method:'POST',headers:h,body:JSON.stringify({action,...data})});j=await r.json()}
  catch(e){return {ok:false,error:'Could not reach Crave. Check your internet and try again.'}}
  if(r.status===401&&SES&&!/staff/.test(j.error||'')){SES=null;store.set('crave-session',null)}
  return j;
}
const cfg=async()=>CFG||(CFG=await api('config'));
/* Razorpay: a paid action returns {pay}; open Checkout, then confirm on the server (signature checked there). */
let RZP=null;
const loadRzp=()=>RZP||(RZP=new Promise((ok,no)=>{const sc=document.createElement('script');sc.src='https://checkout.razorpay.com/v1/checkout.js';sc.onload=ok;sc.onerror=()=>{RZP=null;no()};document.head.appendChild(sc)}));
async function payApi(action,data={}){
  let j=await api(action,data);
  if(!j.ok&&j.need_email){const em=(prompt('Enter your email. Your ticket and receipt are sent there')||'').trim();if(!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(em))return {ok:false,error:'Enter a valid email to continue'};const u=await api('profile',{email:em});if(!u.ok)return u;j=await api(action,{...data,email:em})}
  if(!j.ok||!j.pay)return j;
  try{await loadRzp()}catch(e){return {ok:false,error:'Could not open the payment window. Check your internet and try again.'}}
  const p=j.pay;
  const r=await new Promise(done=>{const rz=new window.Razorpay({key:p.key,order_id:p.order_id,amount:p.amount,currency:'INR',name:'The Crave Restobar',description:p.label+(p.fee?` (incl. ₹${(p.fee/100).toFixed(2)} convenience fee)`:''),
    prefill:{name:p.name,email:p.email,contact:p.contact},readonly:{contact:!!p.contact,email:!!p.email},theme:{color:'#c9a65e'},
    handler:x=>done({ok:true,x}),modal:{ondismiss:()=>done({ok:false,error:'Payment cancelled. Nothing was charged.'}),confirm_close:true}});
    rz.on('payment.failed',f=>done({ok:false,error:'Payment failed: '+((f&&f.error&&f.error.description)||'please try again')+'. If money was taken, it is refunded automatically.'}));rz.open()});
  if(!r.ok)return r;
  return api('pay_verify',r.x);
}
const need=(next)=>{if(SES)return false;try{sessionStorage.setItem('crave-next',next)}catch(e){};location.hash='#login';return true};
const head=(kick,title,desc)=>`<div class="head"><p class="kick">${kick}</p><h1 class="t">${title}</h1><p class="d">${desc}</p><span class="demo" id="mode" hidden></span></div>`;
async function showMode(){const c=await cfg();const m=$('#mode');if(m&&c&&c.test_mode){m.hidden=false;m.textContent=!c.whatsapp?'Test mode · OTP shows on screen · WhatsApp goes live when Crave’s number is connected':'Test mode · payments simulated until Razorpay is connected'}}
const waNote=s=>s==='sent'?'✓ Sent to your WhatsApp from Crave’s number, with this QR.':s==='queued_not_connected'?'✓ Confirmed. The WhatsApp copy goes out once Crave’s WhatsApp number is connected.':'Confirmed. WhatsApp could not be delivered, so screenshot this QR.';
const ticket=(o,line)=>`<div class="ticket"><div class="qr">${qr('CRAVE|'+o.id+'|'+o.secret)}</div><div><h4>${esc(o.kind==='booking'?'Table '+o.table_no:o.event)}</h4><div class="code">${esc(o.id)}</div><p>${esc(o.name)} · ${esc(line)}</p><p>Show this QR at the entrance, or tell the host your code.</p></div></div>`;

/* ---------- bot check: small proof-of-work puzzle before an OTP is sent ---------- */
async function solvePow(){const ch=await api('otp_challenge');if(!ch.ok)return null;const enc=new TextEncoder(),bits=ch.bits||16;
  const ok=buf=>{const a=new Uint8Array(buf);let n=0;for(const x of a){if(x===0){n+=8;continue}n+=Math.clz32(x)-24;break}return n>=bits};
  const t0=Date.now();for(let i=0;Date.now()-t0<20000;i+=256){const batch=[];for(let k=0;k<256;k++)batch.push(crypto.subtle.digest('SHA-256',enc.encode(ch.c+':'+(i+k).toString(36))));
    const res=await Promise.all(batch);for(let k=0;k<256;k++)if(ok(res[k]))return {c:ch.c,sig:ch.sig,nonce:(i+k).toString(36)}}
  return null}

/* ---------- login ---------- */
const login=()=>`<section class="os"><div class="wrap" style="max-width:560px">${head('Welcome to Crave','Log in','Your phone number is your Crave account. Points from Crave and our partner restaurants, your wallet and every booking live here.')}
<div class="box"><form id="lg" novalidate><label class="lbl" for="lgp">Mobile number</label><div style="display:flex;gap:8px"><span style="display:flex;align-items:center;padding:0 12px;border:1px solid #3d342a;color:#a99f8e">+91</span><input id="lgp" inputmode="numeric" autocomplete="tel-national" maxlength="10" placeholder="98765 43210"></div><p class="sm" style="margin:6px 0 0;color:#a99f8e">Your booking QR and code come on WhatsApp to this number.</p>
<label class="lbl" for="lgm">Email (required)</label><input id="lgm" type="email" autocomplete="email" maxlength="120" required placeholder="Your login code is sent here">
<div id="lgo" hidden><label class="lbl" for="lgc" id="lgcl">Code sent to your email</label><input id="lgc" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code"><label class="lbl" for="lgn">Your name</label><input id="lgn" autocomplete="name" maxlength="40" placeholder="So we can greet you at the door"><label class="optin"><input type="checkbox" id="lgw" checked> Send me Crave Club updates and event offers on WhatsApp</label></div>
<input type="text" name="website" id="lghp" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0">
<p class="err" id="lge" role="alert"></p><button class="btn-g" id="lgb" style="width:100%">Email me a code</button></form></div></div></section>${foot()}`;
function mountLogin(){showMode();if(SES){location.hash='#me';return}
  let step=1;const f=$('#lg'),e=$('#lge'),b=$('#lgb');
  f.onsubmit=async ev=>{ev.preventDefault();e.textContent='';const phone=$('#lgp').value.replace(/\D/g,'');
    if(!/^[6-9]\d{9}$/.test(phone)){e.textContent='Enter your 10-digit mobile number';return}
    const lm=$('#lgm').value.trim();if(!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(lm)){e.textContent='Enter your email. Your login code is sent there';$('#lgm').focus();return}
    b.disabled=true;
    if(step===1){b.textContent='Checking you’re not a bot…';const pw=await solvePow();if(!pw){b.disabled=false;b.textContent='Email me a code';e.textContent='Could not run the security check. Refresh and try again.';return}
      b.textContent='Sending…';const j=await api('otp_send',{phone,email:lm,website:$('#lghp').value,...pw});b.disabled=false;
      if(!j.ok){b.textContent='Email me a code';e.textContent=j.error;return}
      step=2;$('#lgo').hidden=false;$('#lgp').readOnly=true;$('#lgm').readOnly=true;b.textContent='Log in';$('#lgc').focus();
      if(j.email)$('#lgcl').textContent=(j.on_file?'Code sent to the email on this account: ':'Code sent to ')+j.email;
      if(j.test_otp){e.style.color='#c9a65e';e.textContent='Test mode: your code is '+j.test_otp}}
    else{
      b.textContent='Checking…';const j=await api('otp_verify',{phone,code:$('#lgc').value.trim(),name:$('#lgn').value.trim(),email:lm,wa_optin:$('#lgw').checked});b.disabled=false;b.textContent='Log in';
      e.style.color='';if(!j.ok){e.textContent=j.error;return}
      SES={token:j.token,phone:j.phone,name:j.name};store.set('crave-session',SES);
      let n='#me';try{n=sessionStorage.getItem('crave-next')||'#me';sessionStorage.removeItem('crave-next')}catch(x){}
      location.hash=n}};
}

/* ---------- book a table (floor map) ---------- */
const book=()=>`<section class="os"><div class="wrap">${head('Save your spot','Book a table','Pick a night, a time and your exact table on the floor. You get your table number, a booking code and a QR on WhatsApp. The host scans it at the door.')}
<div class="grid2"><form class="box" id="bk" novalidate>
<div class="row2"><div><label class="lbl" for="bkd">Date</label><input type="date" id="bkd"></div><div><label class="lbl" for="bkg">Guests</label><input type="number" id="bkg" min="1" max="20" value="4" inputmode="numeric"></div></div>
<label class="lbl">Time</label><div class="chips" id="bks"></div>
<a class="f3d" id="bk3d" href="/nightmap.html"><img src="img/nightmap.jpg" alt="The Crave floor in 3D" loading="lazy" width="1100" height="700"><span class="f3t"><i>New</i><b>Walk the floor in 3D</b><em>See the DJ, bar and every table live, then pick yours</em></span><span class="f3a">⟶</span></a>
<label class="lbl">Choose your table</label><div class="floor" id="bkf"><p class="sm">Loading the floor…</p></div>
<div class="tlegend"><span><i class="lg-free"></i>Available</span><span><i class="lg-taken"></i>Booked</span><span><i class="lg-sel"></i>Your pick</span></div>
<div class="row2"><div><label class="lbl" for="bkn">Name on the booking</label><input id="bkn" autocomplete="name" maxlength="40"></div><div><label class="lbl" for="bke2">Email (required)</label><input id="bke2" type="email" autocomplete="email" maxlength="120" required placeholder="Your ticket and receipt come here"></div></div><label class="lbl" for="bkph">WhatsApp number for the QR (required)</label><input id="bkph" type="tel" inputmode="numeric" maxlength="14" value="${SES?SES.phone:''}" placeholder="10-digit WhatsApp number"><p class="sm" style="margin:4px 0 0;color:#a99f8e">The booking QR and unique code are sent here. Change it to send them to someone else.</p>
<p class="err" id="bke" role="alert"></p><button class="btn-g" id="bkb" style="width:100%">Confirm booking</button></form>
<div class="box" id="bkr"><h3>Your table</h3><p class="sm">Pick a table on the floor map. Minimum spend applies on dance-floor and VIP tables and is fully redeemable on food and drinks.</p><div class="sum" id="bksum"></div></div></div></div></section>${foot()}`;
function mountBook(){showMode();
  const st={date:today(),slot:'9 PM',table:null,tables:[]};const d=$('#bkd');d.min=today();d.value=st.date;
  if(SES&&SES.name)$('#bkn').value=SES.name;
  {const a=$('#bk3d');if(a)a.addEventListener('click',()=>{a.href='/nightmap.html?d='+encodeURIComponent(st.date||'')+'&s='+encodeURIComponent(st.slot||'')})}
  try{const p=JSON.parse(sessionStorage.getItem('crave-book')||'null');if(p){Object.assign(st,p);d.value=st.date;$('#bkg').value=p.guests||4;sessionStorage.removeItem('crave-book')}}catch(e){}
  const slotStart=(d,s)=>{const [y,m,dd]=d.split('-').map(Number);const [h,ap]=s.split(' ');let hr=+h%12+(ap==='PM'?12:0);const t=new Date(y,m-1,dd,hr);if(ap==='AM')t.setDate(t.getDate()+1);return t};
  const drawSlots=()=>cfg().then(c=>{const list=c.slots||['7 PM','8 PM','9 PM','10 PM','11 PM'];const past=s=>slotStart(st.date,s)<new Date();if(past(st.slot)){const nx=list.find(x=>!past(x));if(nx)st.slot=nx}
    $('#bks').innerHTML=list.map(s=>`<button type="button" class="chip" data-s="${s}" aria-pressed="${s===st.slot}" ${past(s)?'disabled':''}>${s}</button>`).join('')});
  drawSlots();
  const sum=()=>{const t=st.tables.find(x=>x.no===st.table);$('#bksum').innerHTML=`<div><span>Date</span><b>${fmtDate(st.date)}</b></div><div><span>Time</span><b>${st.slot}</b></div><div><span>Guests</span><b>${$('#bkg').value}</b></div>`+(t?`<div><span>Table</span><b>${t.no} · ${esc(t.area)}</b></div><div><span>Seats</span><b>${t.seats}</b></div>${st.ph?`<div><span>Price</span><b>${inr(st.ph)} per guest · unlimited food & drinks</b></div><div><span>Total</span><b>${inr(st.ph*(+$('#bkg').value||1))} + 2.5% fee</b></div>`:`<div><span>Minimum spend</span><b>${t.min_spend?inr(t.min_spend)+' (redeemable)':'None'}</b></div>`}`:'')+(st.ph?'<div><span>Note</span><b>Your table is held for the whole night</b></div>':'');const bb=$('#bkb');if(bb&&!bb.disabled)bb.textContent=st.ph&&t?`Pay ${inr(st.ph*(+$('#bkg').value||1))} & book`:'Confirm booking'};
  const load=async()=>{$('#bkf').innerHTML='<p class="sm">Loading the floor…</p>';const j=await api('tables',{date:st.date,slot:st.slot});
    if(!j.ok){$('#bkf').innerHTML=`<p class="err">${esc(j.error)}</p>`;return}
    st.tables=j.tables;st.ph=j.per_head||0;if(st.table&&j.tables.find(x=>x.no===st.table&&x.taken))st.table=null;
    const areas=[...new Set(j.tables.map(t=>t.area))];
    $('#bkf').innerHTML=`<div class="stage">DJ · Dance floor</div>`+areas.map(a=>`<div class="zone"><p>${esc(a)}</p><div class="tbls">${j.tables.filter(t=>t.area===a).map(t=>`<button type="button" class="tbl s${Math.min(t.seats,10)}" data-t="${t.no}" ${t.taken?'disabled':''} aria-pressed="${t.no===st.table}" aria-label="Table ${t.no}, ${t.seats} seats${t.taken?', booked':''}"><b>${t.no}</b><span>${t.seats} seats</span></button>`).join('')}</div></div>`).join('')+`<div class="stage bar">Bar</div>`;
    sum()};
  load();
  d.onchange=()=>{st.date=d.value||today();drawSlots().then(load)};
  $('#bkg').oninput=sum;
  $('#bk').onclick=e=>{const s=e.target.closest('[data-s]'),t=e.target.closest('[data-t]');
    if(s){st.slot=s.dataset.s;document.querySelectorAll('#bks .chip').forEach(c=>c.setAttribute('aria-pressed',c===s));load()}
    if(t&&!t.disabled){st.table=t.dataset.t;document.querySelectorAll('.tbl').forEach(c=>c.setAttribute('aria-pressed',c===t));sum()}};
  $('#bk').onsubmit=async ev=>{ev.preventDefault();const e=$('#bke');e.textContent='';
    const guests=+$('#bkg').value,name=$('#bkn').value.trim(),t=st.tables.find(x=>x.no===st.table);
    if(!t){e.textContent='Pick a table on the floor map';return}
    if(!(guests>=1)){e.textContent='How many guests?';return}
    if(guests>t.seats){e.textContent=`Table ${t.no} seats ${t.seats}. Pick a bigger table`;return}
    if(!name){e.textContent='Enter a name for the booking';return}
    const emOk=v=>/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(v);const em=$('#bke2').value.trim();if(!emOk(em)){e.textContent='Enter your email. Your ticket and receipt are sent there too';$('#bke2').focus();return}
    if(!SES){try{sessionStorage.setItem('crave-book',JSON.stringify({date:st.date,slot:st.slot,table:st.table,guests}))}catch(x){};need('#book');return}
    const b=$('#bkb');b.disabled=true;b.textContent=st.ph?'Opening payment…':'Booking…';
    if(st.date==='2026-12-31'){const c=await cfg();if(!c||!c.payments||!st.ph){const t=st.tables&&st.tables.find(x=>x.no===st.table);const msg=`Hi Crave! I'd like to book table ${st.table}${t?' ('+t.area+')':''} for New Year's Eve, ${guests} guest${guests>1?'s':''}. Name: ${name}.`;b.disabled=false;sum();location.href='https://wa.me/919885868129?text='+encodeURIComponent(msg);return}}
    const wp=$('#bkph').value.replace(/\D/g,'').slice(-10);if(!/^[6-9]\d{9}$/.test(wp)){b.disabled=false;$('#bke').textContent='Enter the 10-digit WhatsApp number for the QR';return}
    const j=await payApi('book',{date:st.date,slot:st.slot,guests,table_no:st.table,name,email:$('#bke2').value.trim(),wa_phone:wp});b.disabled=false;sum();
    if(!j.ok){e.textContent=/Could not book/.test(j.error||'')?'That time has passed or the table just went. Pick another time or table.':j.error;if(j.error&&/Please log in/.test(j.error))need('#book');else load();return}
    $('#bkr').innerHTML=`<h3>You're booked</h3><p class="sm">Hi ${esc(name)}, welcome to Crave. Table <b style="color:#ecd39b">${esc(j.order.table_no)}</b> is yours.</p>${ticket(j.order,`${fmtDate(j.order.event_date)} · ${j.order.slot} · ${guests} guests`)}<p class="sm" style="margin-top:12px;color:#cfe8d9">${waNote(j.whatsapp)}</p><a class="btn-o" href="#me" style="margin-top:12px">See it in My Crave</a>`;
    load();$('#bkr').scrollIntoView({behavior:'smooth',block:'start'})};
}

/* ---------- event tickets ---------- */
const passes=()=>`<section class="os"><div class="wrap">${head('Nights at Crave','Event tickets','Book your entry like a movie ticket. Pay, and your ticket QR with a code lands on WhatsApp. One QR covers your whole group.')}<p class="f3l"><a href="/nightmap.html">See the venue in 3D ⟶</a></p>
<div class="grid2"><div id="evl"><p class="sm">Loading events…</p></div><div class="box" id="evr"><h3>Your tickets</h3><p class="sm">Pick an event to continue.</p></div></div></div></section>${foot()}`;
function mountPasses(){showMode();let EV=[];
  const render=async()=>{const j=await api('events');if(!j.ok){$('#evl').innerHTML=`<p class="err">${esc(j.error)}</p>`;return}EV=j.events;
    const VIP=EV.some(e=>e.event_date==='2026-12-31')?`<div class="ev"><div class="dt"><b>31</b><span>Dec</span></div><div><h4>NYE 2027 · Inside VIP</h4><p>Thursday · 6 PM onwards · ${inr(4999)} per person · unlimited food & drinks · pick your exact table</p></div><button class="btn-o" data-vip="1">Pick your table</button></div>`:'';
    $('#evl').innerHTML=EV.length?'<div class="box">'+VIP+EV.map(e=>{const [y,m,d]=e.event_date.split('-').map(Number),dt=new Date(y,m-1,d);return `<div class="ev"><div class="dt"><b>${d}</b><span>${dt.toLocaleDateString('en-IN',{month:'short'})}</span></div><div><h4>${esc(e.title)}</h4><p>${dt.toLocaleDateString('en-IN',{weekday:'long'})} · ${esc(e.starts||'')} · ${e.price?inr(e.price)+' per person':'Free entry'} · ${e.left>0?e.left+' left':'Sold out'}</p></div><button class="btn-o" data-ev="${esc(e.id)}" ${e.left>0?'':'disabled'}>${e.left>0?'Get tickets':'Sold out'}</button></div>`}).join('')+'</div>':'<p class="sm">No upcoming events right now. Follow @_thecraverestobar_ for the next one.</p>'};
  render();
  $('#evl').onclick=e=>{if(e.target.closest('[data-vip]')){try{sessionStorage.setItem('crave-book',JSON.stringify({date:'2026-12-31',slot:'9 PM',guests:2}))}catch(x){}location.hash='#book';return}const b=e.target.closest('[data-ev]');if(!b)return;const ev=EV.find(x=>x.id===b.dataset.ev);
    $('#evr').innerHTML=`<h3>${esc(ev.title)}</h3><p class="sm">${fmtDate(ev.event_date)} · ${esc(ev.starts||'')}</p><form id="tk" novalidate><div class="row2"><div><label class="lbl" for="tkq">Tickets</label><input id="tkq" type="number" min="1" max="${Math.min(10,ev.left)}" value="2" inputmode="numeric"></div><div><label class="lbl" for="tkn">Name</label><input id="tkn" maxlength="40" autocomplete="name" value="${esc(SES&&SES.name||'')}"></div></div><label class="lbl" for="tke2">Email (required)</label><input id="tke2" type="email" autocomplete="email" maxlength="120" required placeholder="Your tickets and receipt come here"><label class="lbl" for="tkph">WhatsApp number for the QR (required)</label><input id="tkph" type="tel" inputmode="numeric" maxlength="14" value="${SES?SES.phone:''}" placeholder="10-digit WhatsApp number"><p class="sm" style="margin:4px 0 0;color:#a99f8e">The booking QR and unique code are sent here. Change it to send them to someone else.</p><div class="sum" id="tks" style="margin-top:14px"></div><p class="err" id="tke" role="alert"></p><button class="btn-g" id="tkb" style="width:100%">${ev.price?'Pay':'Confirm'}</button></form>`;
    const s=()=>{const q=+$('#tkq').value||0;$('#tks').innerHTML=`<div><span>${q} × ${ev.price?inr(ev.price):'Free'}</span><b>${inr(q*ev.price)}</b></div>`;$('#tkb').textContent=ev.price?'Pay '+inr(q*ev.price):'Confirm'};s();$('#tkq').oninput=s;
    $('#evr').scrollIntoView({behavior:'smooth',block:'start'});
    $('#tk').onsubmit=async x=>{x.preventDefault();const e2=$('#tke');e2.textContent='';const qty=+$('#tkq').value,name=$('#tkn').value.trim();
      if(!(qty>=1&&qty<=10)){e2.textContent='1–10 tickets per order';return}if(!name){e2.textContent='Enter your name';return}const emOk=v=>/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(v);if(!emOk($('#tke2').value.trim())){e2.textContent='Enter your email. Your tickets and receipt are sent there too';$('#tke2').focus();return}
      if(need('#passes'))return;
      const b2=$('#tkb');b2.disabled=true;b2.textContent=ev.price?'Processing payment…':'Confirming…';
      const wp=$('#tkph').value.replace(/\D/g,'').slice(-10);if(!/^[6-9]\d{9}$/.test(wp)){b2.disabled=false;$('#tke').textContent='Enter the 10-digit WhatsApp number for the QR';return}
      const j=await payApi('tickets',{event_id:ev.id,qty,name,email:$('#tke2').value.trim(),wa_phone:wp});b2.disabled=false;s();
      if(!j.ok){e2.textContent=j.error;return}
      $('#evr').innerHTML=`<h3>Confirmed</h3><p class="sm">Hi ${esc(name)}, your ${qty} ${qty>1?'passes':'pass'} for ${esc(ev.title)} are confirmed.${ev.price&&CFG&&!CFG.payments?' (Test mode: no money was taken.)':''}</p>${ticket(j.order,`${fmtDate(j.order.event_date)} · ${qty} ${qty>1?'people':'person'}`)}<p class="sm" style="margin-top:12px;color:#cfe8d9">${waNote(j.whatsapp)}</p><a class="btn-o" href="#me" style="margin-top:12px">See it in My Crave</a>`;render()}};
}

/* ---------- rewards explainer ---------- */
const rewards=()=>`<section class="os"><div class="wrap">${head('Crave points','Eat anywhere. Party at Crave.','Every bill at The Crave Restobar and our two partner restaurants earns Crave points on your phone number. Spend them at Crave.')}
<div class="grid3"><div class="box"><h3>Earn</h3><p class="sm">5 points for every ₹100 you spend at Crave, Restaurant A or Restaurant B (10 for Gold members, 15 for Black). Just give your mobile number at billing.</p></div>
<div class="box"><h3>Grow</h3><p class="sm">1 point = ₹1. Watch your balance build in My Crave, across all three places.</p></div>
<div class="box"><h3>Redeem</h3><p class="sm">Once you have 250 points or more, use them on your bill at The Crave Restobar.</p></div></div>
<div style="margin-top:26px;display:flex;gap:12px;flex-wrap:wrap"><a class="btn-g" href="#me">See my points</a><a class="btn-o" href="#book">Book a table</a></div></div></section>${foot()}`;

/* ---------- My Crave ---------- */
const me=()=>`<section class="os"><div class="wrap">${head('Your account','My Crave','Points, wallet and every booking in one place.')}<div id="mev"><p class="sm">Loading…</p></div></div></section>${foot()}`;
let wqTimer=null;
async function mountMe(){showMode();if(need('#me'))return;
  const j=await api('me');if(!j.ok){if(!SES){need('#me');return}$('#mev').innerHTML=`<p class="err">${esc(j.error)}</p>`;return}
  window.CRAVE_ME=j;
  const c=await cfg();const min=c.min_redeem||250,pct=Math.min(100,Math.round(j.points/min*100));
  const up=(j.orders||[]).filter(o=>o.event_date>=today()&&o.status!=='cancelled'),past=(j.orders||[]).filter(o=>!up.includes(o));
  $('#mev').innerHTML=`<div class="grid3">
   <div class="box"><p class="lbl" style="margin-top:0">Crave points</p><div class="bignum">${j.points}</div><div class="pbar"><i style="width:${pct}%"></i></div><p class="sm">${j.points>=min?'Ready to redeem at Crave. Tell the cashier your number.':`${min-j.points} more points to start redeeming (from ${min}).`}</p></div>
   <div class="box"><p class="lbl" style="margin-top:0">Crave wallet</p><div class="bignum">${inr(j.wallet)}</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn-g" id="wqb">Pay with wallet QR</button><button class="btn-o" id="wab">Add money</button></div><div id="wq"></div></div>
   <div class="box"><p class="lbl" style="margin-top:0">Signed in</p><h3>${esc(j.customer&&j.customer.name||'Crave guest')}</h3><p class="sm">+91 ${esc(SES.phone)}</p><button class="btn-o" id="lo" style="margin-top:12px">Log out</button></div></div>
  <h3 class="sub">Upcoming</h3>${up.length?`<div class="grid3" id="upl">${up.map(o=>`<div class="box">${o.passes&&o.passes.length?`<h4 style="margin:0 0 6px">${esc(o.event)}</h4><p class="sm">${o.qty} passes · each QR lets in 1 guest, once. Send each guest their own pass.</p>`+o.passes.map(p=>ticket({...o,id:p.id,secret:p.secret},`Guest ${p.n} of ${o.qty}${p.checked_in_at?' · ENTERED':''}`)).join(''):ticket(o,`${fmtDate(o.event_date)} · ${o.slot||''} · ${o.qty} ${o.kind==='booking'?'guests':'people'}`)}${o.status==='confirmed'&&(o.kind==='booking'||!o.total)?`<button class="btn-o" data-cancel="${esc(o.id)}" style="margin-top:12px">Cancel ${o.kind==='booking'?'booking':'tickets'}</button>`:o.status==='no_show'?'<p class="sm" style="margin-top:10px">Released: no-show after 30 min</p>':''}</div>`).join('')}</div>`:'<p class="sm">Nothing booked yet. <a href="#book" style="color:#e2c88f">Book a table</a> or <a href="#passes" style="color:#e2c88f">get event tickets</a>.</p>'}
  <h3 class="sub">Points history</h3>${(j.points_history||[]).length?`<table class="list"><tbody>${j.points_history.map(p=>`<tr><td>${when(p.created_at)}</td><td>${p.kind==='earn'?'Bill '+inr(p.bill_amount)+' at '+(OUT[p.outlet]||p.outlet):p.kind==='redeem'?'Redeemed at '+(OUT[p.outlet]||p.outlet):p.kind==='reverse'?'Reversed (bill refunded) at '+(OUT[p.outlet]||p.outlet):p.kind==='expire'?'Expired after 12 months inactive':'Adjustment'}</td><td style="text-align:right;color:${p.points>0?'#9fd8b5':'#e88c74'}">${p.points>0?'+':''}${p.points}</td></tr>`).join('')}</tbody></table>`:'<p class="sm">Give your number at billing in Crave, Restaurant A or Restaurant B to start earning.</p>'}
  <h3 class="sub">Wallet history</h3>${(j.wallet_history||[]).length?`<table class="list"><tbody>${j.wallet_history.map(w=>`<tr><td>${when(w.created_at)}</td><td>${w.kind==='topup'?'Added ('+esc(w.method)+')':'Paid at '+(OUT[w.outlet]||w.outlet)}${w.note?' · '+esc(w.note):''}</td><td style="text-align:right;color:${w.kind==='deduct'?'#e88c74':'#9fd8b5'}">${w.kind==='deduct'?'−':'+'}${inr(w.amount)}</td></tr>`).join('')}</tbody></table>`:'<p class="sm">No wallet activity yet.</p>'}
  ${past.length?`<h3 class="sub">Past</h3><table class="list"><tbody>${past.map(o=>`<tr><td>${fmtDate(o.event_date)}</td><td>${esc(o.kind==='booking'?'Table '+o.table_no:o.event)} · ${esc(o.id)}</td><td style="text-align:right">${o.checked_in_at?'Visited':'—'}</td></tr>`).join('')}</tbody></table>`:''}`;
  $('#lo').onclick=async()=>{await api('logout');SES=null;store.set('crave-session',null);location.hash='#home'};
  const ul=$('#upl');if(ul)ul.onclick=async e=>{const b=e.target.closest('[data-cancel]');if(!b)return;if(!confirm('Cancel this? It can’t be undone.'))return;b.disabled=true;const r=await api('cancel_order',{id:b.dataset.cancel});if(!r.ok){alert(r.error);b.disabled=false;return}window.OS.mount.me()};
  $('#wqb').onclick=async()=>{clearInterval(wqTimer);const w=$('#wq');w.innerHTML='<p class="sm">Creating your QR…</p>';const q=await api('wallet_qr');if(!q.ok){w.innerHTML=`<p class="err">${esc(q.error)}</p>`;return}
    let left=q.expires_in;w.innerHTML=`<div class="ticket" style="grid-template-columns:1fr;justify-items:center;text-align:center"><div class="qr">${qr(q.payload)}</div><p>Show this to the cashier. Balance ${inr(q.wallet)}</p><p id="wqt"></p></div>`;
    const tick=()=>{const t=$('#wqt');if(!t){clearInterval(wqTimer);return}t.textContent=left>0?`Valid for ${Math.floor(left/60)}:${pad(left%60)}`:'Expired. Tap “Pay with wallet QR” again';left--;if(left<-1)clearInterval(wqTimer)};tick();wqTimer=setInterval(tick,1000)};
  $('#wab').onclick=()=>{const w=$('#wq');w.innerHTML=`<form id="wa" novalidate style="margin-top:12px"><div class="chips">${[500,1000,2000,5000].map(a=>`<button type="button" class="chip" data-a="${a}">${inr(a)}</button>`).join('')}</div><input id="waa" type="number" min="100" max="50000" inputmode="numeric" placeholder="Amount" style="margin-top:10px"><p class="err" id="wae"></p><button class="btn-g" style="width:100%">Add money</button><p class="sm" style="margin-top:8px">${c.payments?'Pay securely with UPI, card or netbanking.':'Test mode: money is added without payment until Razorpay is connected.'}</p></form>`;
    $('#wa').onclick=e=>{const a=e.target.closest('[data-a]');if(a)$('#waa').value=a.dataset.a};
    $('#wa').onsubmit=async e=>{e.preventDefault();const r=await payApi('wallet_topup',{amount:+$('#waa').value});if(!r.ok){$('#wae').textContent=r.error;return}window.OS.mount.me()}};
}

const O=window.OS||{routes:{},mount:{}};
Object.assign(O.routes,{login,me,book,passes,rewards});
Object.assign(O.mount,{login:mountLogin,me:mountMe,book:mountBook,passes:mountPasses,rewards:()=>showMode()});
delete O.routes['crave-os'];delete O.mount['crave-os'];
window.OS=O;
window.CRAVE_SESSION=()=>SES;
window.CRAVE_LIB={api,payApi,cfg,need,esc,inr,fmtDate,when,qr,ticket,head,showMode,foot,today,pad,OUT,$};
})();
