/* Crave OS — clickable demo. Payments run through a demo checkout (no money moves); live Razorpay and WhatsApp
   Business API plug in on Crave's own accounts. State is kept in this browser only (localStorage). */
(function(){
const CRAVE_WA='919676966574';
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inr=n=>'₹'+Number(n).toLocaleString('en-IN');
const pad=n=>String(n).padStart(2,'0');
const today=()=>{const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`};
const fmtDate=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d).toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short'})};
const dow=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d).getDay()};
const code=p=>p+'-'+Math.random().toString(36).slice(2,6).toUpperCase()+Math.floor(10+Math.random()*89);
const stamp=()=>{const d=new Date();return d.toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit'})};
const foot=()=>window.CRAVE_FOOT||'';
const qr=(text,cell=4)=>{try{const q=qrcode(0,'M');q.addData(text);q.make();return q.createSvgTag({cellSize:cell,margin:1,scalable:true})}catch(e){return '<span style="font-size:11px;color:#333">QR</span>'}};

/* ---------- state (this browser only) ---------- */
const KEY='craveos-v1';
const seed=()=>({points:1240,bookings:[
  {id:'TB-K7Q281',name:'Ravi K.',phone:'98xxxxxx21',date:today(),time:'8:30 PM',guests:6,area:'Terrace',occ:'Birthday',status:'Confirmed',sample:1},
  {id:'TB-M2D944',name:'Sneha P.',phone:'99xxxxxx08',date:today(),time:'9:00 PM',guests:2,area:'Indoor',occ:'Date night',status:'Confirmed',sample:1},
  {id:'TB-A9L503',name:'Kiran & friends',phone:'70xxxxxx56',date:today(),time:'10:00 PM',guests:10,area:'Bar counter',occ:'Night out',status:'Waitlist',sample:1}],
 passes:[{id:'PS-W4T612',event:'Love Vibes Night',name:'Divya R.',qty:3,total:0,status:'Valid',sample:1},{id:'PS-N8B377',event:"New Year's Eve 2027",name:'Arjun M.',qty:2,total:4998,status:'Valid',sample:1}],
 members:[{id:'CM-G5R190',tier:'Gold',name:'Prasad V.',sample:1}],checkins:[],claimed:[],redeemed:[],
 autos:{confirm:true,remind:true,review:true,birthday:true,broadcast:false,winback:true}});
let S;try{S=JSON.parse(localStorage.getItem(KEY))||seed()}catch(e){S=seed()}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}};

/* ---------- catalogue (sample figures for Crave to confirm) ---------- */
const EVENTS=[
 {id:'love-vibes',date:'2026-12-09',title:'Love Vibes Night',note:'DJ night · free shots for ladies 7–10 PM',types:[['Ladies entry',0],['Stag (₹999 redeemable)',999],['Couple (₹1,499 redeemable)',1499]]},
 {id:'ladies-night',date:'2026-12-11',title:'Ladies Night · Tolly Bolly',note:'Tollywood & Bollywood on the decks, 8–10 PM',types:[['Ladies entry',0],['Stag (₹999 redeemable)',999],['Couple (₹1,499 redeemable)',1499]]},
 {id:'tolly-bolly',date:'2026-12-12',title:'Tolly · Bolly DJ Night',note:'Guest DJ, theme night',types:[['Stag (₹1,000 redeemable)',1000],['Couple (₹1,500 redeemable)',1500],['Table for 6 + bottle',12000]]},
 {id:'nye',date:'2026-12-31',title:"New Year's Eve 2027",note:'Countdown party · early-bird pricing',types:[['Early bird stag',2499],['Early bird couple',3999],['VIP table for 8',35000]]}
];
const TIERS=[
 {k:'Circle',price:0,hi:0,perks:['Earn 5% back as Crave points','Birthday shot for the table','Member-only event alerts on WhatsApp']},
 {k:'Gold',price:4999,hi:1,perks:['No cover charge, any night','Priority entry on event nights','10% back as Crave points','Partner coupons across Vizag']},
 {k:'Black',price:14999,hi:0,perks:['Everything in Gold, for you +3','Reserved table on Fri & Sat','15% back as Crave points','NYE early access + 1 free pass']}
];
const PARTNERS=[
 {n:'Coastline Café',area:'Beach Road',off:'15% off the bill',cd:'CRV-CC15'},
 {n:'Spice Route Kitchen',area:'MVP Colony',off:'Free dessert with mains',cd:'CRV-SRK'},
 {n:'Harbour Grill',area:'Siripuram',off:'₹300 off on ₹1,500',cd:'CRV-HG300'},
 {n:'Bay Bakery',area:'Rushikonda',off:'Buy 1 get 1 coffee',cd:'CRV-BB2'}
];
const REWARDS=[['Round of shots for the table',300],['Signature cocktail on the house',450],['Free entry on any event night',800],['Starter platter',600]];
const SLOTS=['7:00 PM','7:30 PM','8:00 PM','8:30 PM','9:00 PM','9:30 PM','10:00 PM','10:30 PM','11:00 PM'];
const coverFor=(date,time)=>{const w=dow(date),late=SLOTS.indexOf(time)>=2;return (w===5||w===6)&&late?1000:0};

/* ---------- demo checkout ---------- */
function pay(amount,label,ok){
  let el=$('#pay');if(!el){el=document.createElement('div');el.id='pay';el.className='pay';document.body.appendChild(el)}
  el.innerHTML=`<div class="sheet" role="dialog" aria-label="Checkout"><div class="top"><div><b>The Crave Restobar</b><div style="font-size:13px;color:#6d6252">${esc(label)}</div></div><button class="x" data-x aria-label="Close">✕</button></div>
   <div class="amt" style="margin-top:14px">${inr(amount)}</div>
   <div class="m">${['UPI (GPay, PhonePe, Paytm)','Debit / credit card','Netbanking'].map((m,i)=>`<button data-m="${i}" aria-pressed="${i===0}">${m}</button>`).join('')}</div>
   <button class="go" data-go>Pay ${inr(amount)}</button>
   <p class="nt">Demo checkout: no payment is taken. When Crave goes live, this step opens Razorpay on Crave's own account (UPI, cards, netbanking).</p></div>`;
  el.classList.add('on');
  el.onclick=e=>{const t=e.target;
    if(t.dataset.x!==undefined||t===el){el.classList.remove('on')}
    if(t.dataset.m!==undefined){el.querySelectorAll('[data-m]').forEach(b=>b.setAttribute('aria-pressed',b===t))}
    if(t.dataset.go!==undefined){t.disabled=true;t.textContent='Processing…';setTimeout(()=>{el.classList.remove('on');ok()},1100)}};
}
const NOTIFY='https://rcnvbrpoheefipuaxlmx.supabase.co/functions/v1/crave-notify';
async function notify(o,el){
  if(el)el.innerHTML='<p class="sm" style="margin-top:10px">Sending your QR on WhatsApp…</p>';
  let msg;
  try{const r=await fetch(NOTIFY,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(o)});const j=await r.json();
    msg=j.whatsapp==='sent'?`✓ QR sent to your WhatsApp (+91 ${o.phone.slice(0,2)}xxxxxx${o.phone.slice(-2)}) from Crave's number.`:j.whatsapp==='queued_not_connected'?'✓ Saved. Your WhatsApp QR goes out as soon as Crave\'s WhatsApp number is connected.':j.ok?'Saved. WhatsApp delivery failed; the Crave team will send your QR manually.':(j.error||'Could not save, please call 96769 66574.');}
  catch(e){msg='Preview mode: on the live site this QR and message are sent automatically to the customer\'s WhatsApp from Crave\'s number.'}
  if(el)el.innerHTML=`<p class="sm" style="margin-top:10px;color:#cfe8d9">${esc(msg)}</p>`;
}
const waLink=msg=>`https://wa.me/${CRAVE_WA}?text=${encodeURIComponent(msg)}`;
const bubble=(who,msg)=>`<div class="wa"><div class="who">WhatsApp · ${esc(who)}</div><div class="bub">${esc(msg)}<small>${stamp()} ✓✓</small></div></div>`;
const head=(kick,title,desc)=>`<div class="head"><p class="kick">${kick}</p><h1 class="t">${title}</h1><p class="d">${desc}</p><span class="demo">Clickable demo · live payments & WhatsApp connect on Crave's accounts</span></div>`;

/* ---------- pages ---------- */
const book=()=>`<section class="os"><div class="wrap">${head('Save your spot','Book a table','Pick a night, a time and where you want to sit. You get a confirmation with a QR code on WhatsApp, and the host scans it at the door.')}
<div class="grid2"><form class="box" id="bk" novalidate>
 <label class="lbl" for="bdate">Date</label><input id="bdate" type="date" min="${today()}" value="${today()}">
 <span class="lbl">Time</span><div class="chips" id="bslots"></div>
 <div class="row2"><div><label class="lbl" for="bg">Guests</label><select id="bg">${Array.from({length:20},(_,i)=>`<option${i===3?' selected':''}>${i+1}</option>`).join('')}</select></div>
 <div><label class="lbl" for="bocc">Occasion</label><select id="bocc"><option>Night out</option><option>Birthday</option><option>Date night</option><option>Office party</option><option>Anniversary</option></select></div></div>
 <span class="lbl">Seating</span><div class="chips" id="barea">${['Indoor','Terrace','Bar counter','Private lounge'].map((a,i)=>`<button type="button" class="chip" data-a="${a}" aria-pressed="${i===0}">${a}</button>`).join('')}</div>
 <div class="row2"><div><label class="lbl" for="bn">Name</label><input id="bn" autocomplete="name" placeholder="Your name"></div><div><label class="lbl" for="bp">WhatsApp number</label><input id="bp" inputmode="numeric" autocomplete="tel" placeholder="10-digit mobile"></div></div>
 <label class="lbl" for="bnote">Requests</label><textarea id="bnote" rows="2" placeholder="Cake, decor, high chair…"></textarea>
</form>
<div class="box" id="bsum"></div></div>
<p class="note" style="margin-top:16px">Time slots, seating areas and cover charges are sample settings for Crave to confirm.</p></div></section>${foot()}`;

const passes=()=>`<section class="os"><div class="wrap">${head('Nights at Crave','Passes & events','Buy entry passes for event nights. Each order comes with one QR pass for the whole group, checked in at the door in a second.')}
<div class="grid2"><div class="box" id="evlist">${EVENTS.map((e,i)=>`<div class="ev" data-e="${e.id}" aria-current="${i===0}"><div class="dt"><b>${Number(e.date.slice(8))}</b><span>${new Date(e.date+'T00:00').toLocaleDateString('en-IN',{month:'short'})}</span></div><div><h4>${e.title}</h4><p>${fmtDate(e.date)} · ${e.note}</p></div><button class="btn-o" data-pick="${e.id}">Select</button></div>`).join('')}</div>
<div class="box" id="evbuy"></div></div>
<p class="note" style="margin-top:16px">Events come from Crave's recent Instagram nights; pass prices are sample figures for Crave to set.</p></div></section>${foot()}`;

const membership=()=>`<section class="os"><div class="wrap">${head('Crave Circle','Membership & cover charges','Cover charges on busy nights are fully redeemable on food and drinks. Members skip them altogether.')}
<div class="box" style="margin-bottom:22px"><h3>Cover charges</h3><p class="sm">Paid at the door or with your booking, and adjusted against your bill.</p><div class="scroll-x"><table class="cover"><thead><tr><th>Night</th><th>Stag</th><th>Couple</th><th>Ladies</th><th>Members</th></tr></thead><tbody>
 <tr><td>Sun – Thu</td><td>No cover</td><td>No cover</td><td>No cover</td><td>No cover</td></tr>
 <tr><td>Fri & Sat, after 8 PM</td><td>₹1,000</td><td>₹1,500</td><td>Free</td><td>Waived</td></tr>
 <tr><td>Event nights</td><td>From ₹999</td><td>From ₹1,499</td><td>Varies</td><td>Waived (Gold+)</td></tr></tbody></table></div></div>
<div class="grid3">${TIERS.map(t=>`<div class="tier${t.hi?' hi':''}"><h3 style="font-family:Gloock,serif;font-weight:400;font-size:28px;text-transform:uppercase;margin:0;color:#ecd39b">Crave ${t.k}</h3><div class="pr">${t.price?inr(t.price):'Free'}</div><div class="sm">${t.price?'per year':'forever'}</div><ul>${t.perks.map(p=>`<li>${p}</li>`).join('')}</ul><button class="btn-g" data-join="${t.k}">${t.price?'Join '+t.k:'Join free'}</button></div>`).join('')}</div>
<div id="mjoin"></div>
<p class="note" style="margin-top:16px">Tier prices, perks and cover charges are sample figures for Crave to confirm.</p></div></section>${foot()}`;

const rewards=()=>{const tierNext=3000,p=S.points;return `<section class="os"><div class="wrap">${head('Crave Circle','Rewards & coupons','Every booking, pass and bill earns Crave points. Spend them at the bar, or use member coupons at partner restaurants across Vizag.')}
<div class="grid2"><div class="box"><span class="lbl" style="margin-top:0">Your points (demo member)</span><div class="pts" id="ptsv">${p.toLocaleString('en-IN')}</div><div class="bar"><i style="width:${Math.min(100,p/tierNext*100)}%"></i></div><div class="sm">${p>=tierNext?'Gold unlocked':`${(tierNext-p).toLocaleString('en-IN')} points to a free Gold upgrade`}</div>
 <span class="lbl">How you earn</span><div class="sum"><div>Every ₹100 on your bill<b>5 pts</b></div><div>Booking a table online<b>50 pts</b></div><div>Each event pass<b>100 pts</b></div><div>Google review after your visit<b>100 pts</b></div><div>Friend joins with your code<b>250 pts</b></div></div></div>
<div class="box"><h3>Spend points</h3><div id="rwl">${REWARDS.map(([n,c])=>`<div class="qty"><div>${n}<div class="sm">${c} points</div></div><button class="btn-o" data-redeem="${c}" data-n="${esc(n)}"${p<c?' disabled style="opacity:.4"':''}>Redeem</button></div>`).join('')}</div><div id="rwout"></div></div></div>
<h2 class="t" style="font-size:clamp(28px,3vw,42px);margin:44px 0 16px;color:#ecd39b">Partner coupons</h2>
<div class="grid3">${PARTNERS.map(x=>`<div class="coupon"><div><h4>${x.n}</h4><p>${x.area} · ${x.off}</p></div><button class="btn-o" data-claim="${x.cd}" data-n="${esc(x.n)}">${S.claimed.includes(x.cd)?'View':'Claim'}</button></div>`).join('')}</div><div id="cpout"></div>
<p class="note" style="margin-top:16px">Partner names, offers and point values are samples; replace with partners Crave signs up.</p></div></section>${foot()}`};

const reviews=()=>{const rv=location.href.split('#')[0]+'#reviews',g='https://www.google.com/maps/search/?api=1&query=The+Crave+Restobar+Sagar+Nagar+Visakhapatnam';return `<section class="os"><div class="wrap">${head('Loved your night?','Google reviews','Reviews keep Crave at the top of Google Maps for "pubs near me". It takes a minute.')}
<div class="grid2"><div class="box"><h3>Review us on Google</h3><p class="sm">Opens Crave's Google listing so you can leave stars and a few words. Reviewers earn 100 Crave points.</p><a class="btn-g" href="${g}">Write a Google review</a>
 <span class="lbl">Live rating</span><p class="sm">Crave's live Google rating and latest reviews show here once the site is connected to Crave's Google Business Profile.</p>
 <span class="lbl">Talk to the manager</span><p class="sm">Something not right? Tell us directly and the manager replies on WhatsApp.</p>
 <textarea id="fb" rows="3" placeholder="What happened?"></textarea><button class="btn-o" style="margin-top:12px" id="fbs">Send to the manager</button><div id="fbo"></div></div>
<div class="box"><h3>Table QR</h3><p class="sm">Printed on every table card. Guests scan to review, see tonight's events or book their next visit.</p><div class="ticket" style="grid-template-columns:1fr;justify-items:center;text-align:center"><div class="qr" style="width:190px;height:190px">${qr(rv)}</div><h4>Scan · Rate · Return</h4><p>The Crave Restobar, Sagar Nagar</p></div></div></div></div></section>${foot()}`};

const osdash=()=>`<section class="os"><div class="wrap">${head('Staff view','Crave OS','Tonight at a glance: bookings, passes, members, door check-in, WhatsApp automations and table QR codes.')}
<div class="tabs" id="otabs">${[['ov','Overview'],['bk','Bookings'],['in','Door check-in'],['wa','WhatsApp automation'],['qr','Table QR codes']].map(([k,n],i)=>`<button class="chip" data-tab="${k}" aria-pressed="${i===0}">${n}</button>`).join('')}</div><div id="opane"></div>
<p class="note" style="margin-top:16px">Entries marked "sample" are demo data; everything you book, buy or join on this site is added here, in this browser only.</p></div></section>${foot()}`;

/* ---------- page logic ---------- */
function mountBook(){
  let slot='8:30 PM',area='Indoor';const full=['9:30 PM'];
  const slotsEl=$('#bslots');const drawSlots=()=>{slotsEl.innerHTML=SLOTS.map(t=>`<button type="button" class="chip" data-s="${t}" aria-pressed="${t===slot}"${full.includes(t)?' disabled title="Fully booked"':''}>${t}</button>`).join('')};drawSlots();
  const sum=()=>{const d=$('#bdate').value||today(),g=+$('#bg').value,c=coverFor(d,slot);
    $('#bsum').innerHTML=`<h3>Your booking</h3><div class="sum"><div>Date<b>${fmtDate(d)}</b></div><div>Time<b>${slot}</b></div><div>Guests<b>${g}</b></div><div>Seating<b>${esc(area)}</b></div><div>Cover charge<b>${c?inr(c)+' × '+g+' (redeemable)':'None'}</b></div></div>
    ${c?`<p class="sm" style="margin-top:12px">Pay the cover now and walk straight in, or pay at the door. Crave Gold members pay no cover.</p>`:''}
    <button class="btn-g" id="bgo" style="width:100%">${c?'Pay cover & confirm · '+inr(c*g):'Confirm booking'}</button>${c?'<button class="btn-o" id="bgo2" style="width:100%;margin-top:10px">Confirm, pay at the door</button>':''}<div class="err" id="berr"></div><div id="bout"></div>`;
    const go=prepay=>{const n=$('#bn').value.trim(),p=$('#bp').value.replace(/\D/g,'');
      if(!n){$('#berr').textContent='Add your name.';$('#bn').focus();return}
      if(p.length!==10){$('#berr').textContent='Add a 10-digit WhatsApp number.';$('#bp').focus();return}
      $('#berr').textContent='';
      const done=()=>{const b={id:code('TB'),name:n,phone:p,date:d,time:slot,guests:g,area,occ:$('#bocc').value,note:$('#bnote').value.trim(),status:'Confirmed',paid:prepay?c*g:0};S.bookings.unshift(b);S.points+=50;save();
        const msg=`Hi ${n}, your table at The Crave Restobar is confirmed.\n${fmtDate(d)}, ${slot} · ${g} guests · ${area}\nBooking ID: ${b.id}\nShow the QR at the door. Opp. Radisson Blu, Sagar Nagar.`;
        $('#bout').innerHTML=`<div class="ticket"><div class="qr">${qr('CRAVE|'+b.id)}</div><div><h4>Table confirmed</h4><div class="code">${b.id}</div><p>${fmtDate(d)} · ${slot}</p><p>${g} guests · ${esc(area)}${b.paid?' · cover paid '+inr(b.paid):''}</p></div></div>${bubble('to +91 '+p.slice(0,2)+'xxxxxx'+p.slice(-2),msg)}<div id="bwa"></div><a class="btn-o" style="margin-top:12px" href="${waLink(`Table booking request\nName: ${n}\nDate: ${fmtDate(d)}\nTime: ${slot}\nGuests: ${g}\nSeating: ${area}\nOccasion: ${$('#bocc').value}\nID: ${b.id}`)}" target="_blank" rel="noopener">Also send to Crave on WhatsApp</a><p class="sm" style="margin-top:10px">+50 Crave points added.</p>`;notify({id:b.id,kind:'booking',name:n,phone:p,date:d,slot,qty:g,total:b.paid,details:{area,occ:b.occ,note:b.note}},$('#bwa'))};
      prepay&&c?pay(c*g,`Cover charge · ${g} guests · ${fmtDate(d)}`,done):done()};
    $('#bgo').onclick=()=>go(!!c);const b2=$('#bgo2');if(b2)b2.onclick=()=>go(false)};
  slotsEl.onclick=e=>{const s=e.target.dataset.s;if(s){slot=s;drawSlots();sum()}};
  $('#barea').onclick=e=>{const a=e.target.dataset.a;if(a){area=a;$('#barea').querySelectorAll('.chip').forEach(c=>c.setAttribute('aria-pressed',c.dataset.a===a));sum()}};
  ['bdate','bg'].forEach(id=>$('#'+id).addEventListener('change',sum));sum();
}
function mountPasses(){
  let ev=EVENTS[0];let q={};
  const draw=()=>{const tot=ev.types.reduce((s,[n,pr],i)=>s+(q[i]||0)*pr,0),cnt=Object.values(q).reduce((a,b)=>a+b,0);
    $('#evbuy').innerHTML=`<h3>${ev.title}</h3><p class="sm">${fmtDate(ev.date)} · ${ev.note}</p>${ev.types.map(([n,pr],i)=>`<div class="qty"><div>${n}<div class="sm">${pr?inr(pr):'Free'}</div></div><div class="st"><button data-d="${i}" aria-label="Fewer">−</button><output>${q[i]||0}</output><button data-u="${i}" aria-label="More">+</button></div></div>`).join('')}
    <div class="sum" style="margin-top:10px"><div>Passes<b>${cnt}</b></div><div>Total<b>${inr(tot)}</b></div></div>
    <div class="row2"><div><label class="lbl" for="pn">Name</label><input id="pn" placeholder="Your name"></div><div><label class="lbl" for="pp">WhatsApp number</label><input id="pp" inputmode="numeric" placeholder="10-digit mobile"></div></div>
    <button class="btn-g" id="pgo" style="width:100%"${cnt?'':' disabled'}>${tot?'Pay '+inr(tot):'Get free passes'}</button><div class="err" id="perr"></div><div id="pout"></div>`;
    $('#pgo').onclick=()=>{const n=$('#pn').value.trim(),p=$('#pp').value.replace(/\D/g,'');
      if(!n){$('#perr').textContent='Add your name.';return}if(p.length!==10){$('#perr').textContent='Add a 10-digit WhatsApp number.';return}
      const done=()=>{const o={id:code('PS'),event:ev.title,date:ev.date,name:n,qty:cnt,total:tot,status:'Valid'};S.passes.unshift(o);S.points+=100*cnt;save();q={};draw();
        $('#pout').innerHTML=`<div class="ticket"><div class="qr">${qr('CRAVE|'+o.id)}</div><div><h4>${esc(ev.title)}</h4><div class="code">${o.id}</div><p>${fmtDate(ev.date)} · ${cnt} ${cnt>1?'passes':'pass'}</p><p>${esc(n)}${tot?' · paid '+inr(tot):''}</p></div></div>${bubble('to +91 '+p.slice(0,2)+'xxxxxx'+p.slice(-2),`Hi ${n}, your ${cnt} ${cnt>1?'passes':'pass'} for ${ev.title} (${fmtDate(ev.date)}) are confirmed.\nPass ID: ${o.id}\nShow this QR at the door. See you on the dance floor!`)}<div id="pwa"></div><p class="sm" style="margin-top:10px">+${100*cnt} Crave points added.</p>`;notify({id:o.id,kind:'pass',name:n,phone:p,event:ev.title,date:ev.date,qty:cnt,total:tot},$('#pwa'))};
      tot?pay(tot,`${ev.title} · ${cnt} passes`,done):done()};
  };
  $('#evbuy').onclick=e=>{const d=e.target.dataset.d,u=e.target.dataset.u;if(u!==undefined){q[u]=(q[u]||0)+1;draw()}if(d!==undefined&&q[d]){q[d]--;draw()}};
  $('#evlist').onclick=e=>{const id=e.target.dataset.pick||e.target.closest('.ev')?.dataset.e;if(!id)return;ev=EVENTS.find(x=>x.id===id);q={};document.querySelectorAll('.ev').forEach(r=>r.setAttribute('aria-current',r.dataset.e===id));draw()};
  draw();
}
function mountMembership(){
  document.querySelector('.os').onclick=e=>{const t=e.target.dataset.join;if(!t)return;const T=TIERS.find(x=>x.k===t);
    $('#mjoin').innerHTML=`<div class="box" style="margin-top:22px"><h3>Join Crave ${T.k}</h3><div class="row2"><div><label class="lbl" for="mn">Name</label><input id="mn" placeholder="Your name"></div><div><label class="lbl" for="mp">WhatsApp number</label><input id="mp" inputmode="numeric" placeholder="10-digit mobile"></div></div><button class="btn-g" id="mgo">${T.price?'Pay '+inr(T.price)+' & join':'Join free'}</button><div class="err" id="merr"></div><div id="mout"></div></div>`;
    $('#mjoin').scrollIntoView({behavior:'smooth',block:'start'});
    $('#mgo').onclick=()=>{const n=$('#mn').value.trim(),p=$('#mp').value.replace(/\D/g,'');if(!n){$('#merr').textContent='Add your name.';return}if(p.length!==10){$('#merr').textContent='Add a 10-digit WhatsApp number.';return}
      const done=()=>{const m={id:code('CM'),tier:T.k,name:n};S.members.unshift(m);save();
        $('#mout').innerHTML=`<div class="card-m"><img src="img/logo.webp" alt=""><div class="tn">${T.k}</div><div class="qr">${qr('CRAVE|'+m.id)}</div><div class="nm">${esc(n)}</div><div class="id">${m.id} · VALID 12 MONTHS</div></div>${bubble('to +91 '+p.slice(0,2)+'xxxxxx'+p.slice(-2),`Welcome to Crave ${T.k}, ${n}! Your member card is ready.\nMember ID: ${m.id}\nShow the QR at the door${T.price?' and skip the cover charge':''}.`)}<div id="mwa"></div>`;notify({id:m.id,kind:'membership',name:n,phone:p,event:T.k,total:T.price},$('#mwa'))};
      T.price?pay(T.price,`Crave ${T.k} membership · 12 months`,done):done()}};
}
function mountRewards(){
  document.querySelector('.os').onclick=e=>{const r=e.target.dataset.redeem,c=e.target.dataset.claim;
    if(r){const cost=+r;if(S.points<cost)return;S.points-=cost;const id=code('RW');S.redeemed.unshift({id,n:e.target.dataset.n});save();
      $('#ptsv').textContent=S.points.toLocaleString('en-IN');$('#rwout').innerHTML=`<div class="ticket"><div class="qr">${qr('CRAVE|'+id)}</div><div><h4>${esc(e.target.dataset.n)}</h4><div class="code">${id}</div><p>Show this to your server tonight.</p></div></div>`;
      document.querySelectorAll('[data-redeem]').forEach(b=>{const no=S.points<+b.dataset.redeem;b.disabled=no;b.style.opacity=no?.4:1})}
    if(c){if(!S.claimed.includes(c)){S.claimed.push(c);save();e.target.textContent='View'}
      $('#cpout').innerHTML=`<div class="ticket" style="margin-top:16px"><div class="qr">${qr('CRAVE-PARTNER|'+c)}</div><div><h4>${esc(e.target.dataset.n)}</h4><div class="code">${c}</div><p>Show at billing. One use per visit · Crave Circle members.</p></div></div>`;$('#cpout').scrollIntoView({behavior:'smooth',block:'nearest'})}};
}
function mountReviews(){
  $('#fbs').onclick=()=>{const t=$('#fb').value.trim();if(!t){$('#fbo').innerHTML='<div class="err">Write a line first.</div>';return}
    $('#fbo').innerHTML=bubble('to the Crave manager',`Guest feedback: ${t}`)+`<a class="btn-o" style="margin-top:10px" href="${waLink('Feedback for the Crave manager: '+t)}" target="_blank" rel="noopener">Send it on WhatsApp now</a>`;$('#fb').value=''};
}
function mountDash(){
  const AUTOS=[['confirm','Booking & pass confirmation','Instantly, with the QR code','Hi {name}, your table at The Crave Restobar is confirmed for Sat, 12 Dec, 9:00 PM. Booking ID TB-8KQ2. Show the QR at the door.'],
   ['remind','Reminder before the visit','3 hours before the booking','Hi {name}, see you at Crave tonight at 9:00 PM! Running late? Reply here and we\'ll hold your table.'],
   ['review','Google review request','Next morning, after check-in','Thanks for partying with us last night, {name}! Got a minute for a Google review? You\'ll earn 100 Crave points: {link}'],
   ['birthday','Birthday offer','7 days before their birthday','Happy birthday week, {name}! Book a table at Crave this week and the shots are on us.'],
   ['broadcast','Event broadcast','When a new event is published','Love Vibes Night is back this Wednesday! Free shots for ladies 7–10 PM. Grab passes: {link}'],
   ['winback','Win-back','No visit for 45 days','We miss you at Crave, {name}! Here\'s 200 bonus points for your next visit. Code: CRV-BACK']];
  const pane=k=>{const P=$('#opane');const td=S.bookings.filter(b=>b.date===today());
    if(k==='ov'){const rev=S.passes.reduce((s,p)=>s+(p.total||0),0)+S.bookings.reduce((s,b)=>s+(b.paid||0),0);
      P.innerHTML=`<div class="kpi"><div><b>${td.length}</b><span>Bookings tonight</span></div><div><b>${td.reduce((s,b)=>s+b.guests,0)}</b><span>Guests expected</span></div><div><b>${S.passes.reduce((s,p)=>s+p.qty,0)}</b><span>Passes sold</span></div><div><b>${inr(rev)}</b><span>Prepaid online</span></div><div><b>${S.members.length}</b><span>Members</span></div><div><b>${S.checkins.length}</b><span>Checked in</span></div></div>
      <div class="grid2"><div class="box"><h3>Tonight's bookings</h3>${table(td.slice(0,6))}</div><div class="box"><h3>Google reviews</h3><p class="sm">Live rating and new reviews appear here once Crave's Google Business Profile is connected. Review requests go out on WhatsApp every morning (see automations).</p><span class="lbl">Review link QR</span><div style="width:140px;height:140px;background:#fff;padding:6px">${qr(location.href.split('#')[0]+'#reviews')}</div></div></div>`}
    if(k==='bk')P.innerHTML=`<div class="box">${table(S.bookings)}</div>`;
    if(k==='in'){P.innerHTML=`<div class="grid2"><div class="box"><h3>Door check-in</h3><p class="sm">Scan a guest's QR with the door phone, or type the code from their pass, booking or member card.</p><label class="lbl" for="ci">Code</label><input id="ci" placeholder="e.g. ${esc((S.passes[0]||{}).id||'PS-XXXX00')}" autocapitalize="characters"><button class="btn-g" id="cig">Check in</button><div id="cio"></div></div><div class="box"><h3>Checked in tonight</h3><div id="cil">${S.checkins.length?S.checkins.map(c=>`<div class="qty"><div>${esc(c.who)}<div class="sm">${esc(c.id)} · ${esc(c.what)}</div></div><span class="sm">${esc(c.at)}</span></div>`).join(''):'<p class="sm">No one yet.</p>'}</div></div></div>`;
      $('#cig').onclick=()=>{const v=$('#ci').value.trim().toUpperCase();const hit=S.passes.find(x=>x.id===v)||S.bookings.find(x=>x.id===v)||S.members.find(x=>x.id===v);
        if(!hit){$('#cio').innerHTML='<div class="err">No pass, booking or member with that code.</div>';return}
        if(S.checkins.some(c=>c.id===v)){$('#cio').innerHTML='<div class="err">Already checked in.</div>';return}
        const what=hit.event?`${hit.event} · ${hit.qty} pax`:hit.tier?`Crave ${hit.tier} member`:`Table · ${hit.guests} guests`;S.checkins.unshift({id:v,who:hit.name,what,at:stamp()});save();
        $('#cio').innerHTML=`<p style="color:#8fd0a8;margin-top:14px">✓ ${esc(hit.name)} checked in · ${esc(what)}</p>`;$('#ci').value='';setTimeout(()=>pane('in'),900)}}
    if(k==='wa'){P.innerHTML=`<div class="grid2"><div class="box"><h3>Automations</h3><p class="sm">Runs on Crave's WhatsApp Business number once connected. Toggle what goes out.</p>${AUTOS.map(([id,n,w])=>`<div class="auto"><div><h4>${n}</h4><p>${w}</p></div><button class="sw" role="switch" data-au="${id}" aria-checked="${S.autos[id]}" aria-label="${n}"></button></div>`).join('')}</div><div class="box"><h3>Message previews</h3>${AUTOS.filter(a=>S.autos[a[0]]).map(([id,n,,m])=>bubble(n,m.replace('{name}','Sneha').replace('{link}','crave.link/r'))).join('')||'<p class="sm">All automations are off.</p>'}<a class="btn-o" style="margin-top:14px" href="${waLink('Testing Crave OS WhatsApp automation')}" target="_blank" rel="noopener">Send a test to Crave's WhatsApp</a></div></div>`;
      P.querySelectorAll('[data-au]').forEach(b=>b.onclick=()=>{S.autos[b.dataset.au]=!S.autos[b.dataset.au];save();pane('wa')})}
    if(k==='qr'){const base=location.href.split('#')[0];P.innerHTML=`<div class="box"><h3>Table QR codes</h3><p class="sm">One per table. Guests scan to review, book again or see events. Print and place in table tents.</p><div class="grid3" style="margin-top:16px">${Array.from({length:12},(_,i)=>`<div class="ticket" style="grid-template-columns:1fr;justify-items:center;text-align:center;margin:0"><div class="qr" style="width:120px;height:120px">${qr(base+'#reviews',3)}</div><h4>Table ${i+1}</h4><p>Scan · Rate · Return</p></div>`).join('')}</div></div>`}
  };
  const table=rows=>rows.length?`<div class="scroll-x"><table class="list"><thead><tr><th>ID</th><th>Guest</th><th>When</th><th>Pax</th><th>Seating</th><th>Status</th></tr></thead><tbody>${rows.map(b=>`<tr><td>${esc(b.id)}</td><td>${esc(b.name)}${b.sample?' <span class="sm">(sample)</span>':''}</td><td style="white-space:nowrap">${fmtDate(b.date)}, ${esc(b.time)}</td><td>${b.guests}</td><td>${esc(b.area)}</td><td class="${b.status==='Confirmed'?'ok':'wt'}">${esc(b.status)}</td></tr>`).join('')}</tbody></table></div>`:'<p class="sm">No bookings yet.</p>';
  $('#otabs').onclick=e=>{const t=e.target.dataset.tab;if(!t)return;$('#otabs').querySelectorAll('.chip').forEach(c=>c.setAttribute('aria-pressed',c.dataset.tab===t));pane(t)};
  pane('ov');
}
window.OS={routes:{book,passes,membership,rewards,reviews,'crave-os':osdash},mount:{book:mountBook,passes:mountPasses,membership:mountMembership,rewards:mountRewards,reviews:mountReviews,'crave-os':mountDash}};
})();
