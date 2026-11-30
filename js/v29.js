/* Expense Vault v29 major upgrade layer. Additive only; v28 core/data stores remain intact. */


/* ---------- v29 state + additive metadata ---------- */
const V29 = {
  ready:false,
  debts:[], goals:[], recurring:[], watchlists:[], merchantRules:[],
  prefs:{dashboardRange:'6m', hideAmounts:false},
  security:{pinEnabled:false,pinHash:'',salt:'',credentialId:''},
  importPreview:null, undo:null, suppressUndo:false
};
const V29_KEYS = {
  debts:'v29-debts', goals:'v29-goals', recurring:'v29-recurring',
  watchlists:'v29-watchlists', merchantRules:'v29-merchant-rules',
  prefs:'v29-prefs', security:'v29-security'
};
async function v29LoadMeta(){
  V29.debts = await DB.getMeta(V29_KEYS.debts, []);
  V29.goals = await DB.getMeta(V29_KEYS.goals, []);
  V29.recurring = await DB.getMeta(V29_KEYS.recurring, []);
  V29.watchlists = await DB.getMeta(V29_KEYS.watchlists, []);
  V29.merchantRules = await DB.getMeta(V29_KEYS.merchantRules, []);
  V29.prefs = {...V29.prefs, ...(await DB.getMeta(V29_KEYS.prefs, {}))};
  V29.security = {...V29.security, ...(await DB.getMeta(V29_KEYS.security, {}))};
}
async function v29Save(key, value){
  await saveMeta(V29_KEYS[key] || key, value);
  if (key in V29) V29[key] = structuredClone(value);
}
const v29Num = v => Number.isFinite(Number(v)) ? Number(v) : 0;
const v29Pct = (a,b) => b > 0 ? Math.max(0, Math.min(100, a/b*100)) : 0;
const v29MonthKeys = (count=6, end=TODAY.slice(0,7)) => {
  const out=[]; let k=end;
  for(let i=0;i<count;i++){ out.unshift(k); k=shiftMonthKey(k,-1); }
  return out;
};
const v29FundKeys = ['card','cash','revolut'];
const v29TotalAvailable = () => v29FundKeys.reduce((n,f)=>n+fundBalance(f),0);
const v29Jar = () => savingsBalance();
const v29DebtEUR = d => v29Num(d.currentBalance) * ((!d.currency || d.currency==='EUR') ? 1 : (v29Num(d.rateToEUR)||0));
const v29DebtTotal = () => V29.debts.reduce((n,d)=>n+v29DebtEUR(d),0);
const v29ManualAssets = () => ACCOUNTS.filter(a=>a.includeNetWorth===true).reduce((n,a)=>n+v29Num(a.balance),0);
const v29Assets = () => v29TotalAvailable()+v29Jar()+v29ManualAssets();
const v29NetWorth = () => v29Assets()-v29DebtTotal();
const v29NormMerchant = s => String(s||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
const v29Currency = t => t?.originalCurrency || PROFILE.currency || 'EUR';
const v29OrigLabel = t => t?.originalCurrency && t.originalCurrency !== (PROFILE.currency||'EUR') && t.originalAmount
  ? Number(t.originalAmount).toLocaleString('en-GB',{maximumFractionDigits:2})+' '+t.originalCurrency : '';

async function v29LearnMerchant(t){
  if (!t || t.type !== 'expense' || !t.merchant || !t.category) return;
  const key=v29NormMerchant(t.merchant); if(key.length<3) return;
  const next=V29.merchantRules.filter(r=>r.key!==key);
  next.push({key,merchant:t.merchant,category:t.category,subcategory:t.subcategory||'',payment:t.payment||'',fund:t.fund||fundOf(t),updatedAt:new Date().toISOString()});
  V29.merchantRules=next.slice(-250);
  await v29Save('merchantRules',V29.merchantRules);
}
function v29MerchantRule(merchant){
  const key=v29NormMerchant(merchant);
  if(!key) return null;
  let exact=V29.merchantRules.find(r=>r.key===key); if(exact) return exact;
  let best=null,score=0;
  for(const r of V29.merchantRules){
    if(key.includes(r.key)||r.key.includes(key)){const s=Math.min(key.length,r.key.length)/Math.max(key.length,r.key.length);if(s>score){score=s;best=r;}}
  }
  return score>=.72?best:null;
}

/* ---------- undo protection ---------- */
const V29_STORE_SAVE = store.save.bind(store);
const V29_STORE_REMOVE = store.remove.bind(store);
store.save = async function(t){
  const before = store.get(t.id) ? structuredClone(store.get(t.id)) : null;
  const cur = document.getElementById('v29currency');
  const oa = document.getElementById('v29origamount');
  const fx = document.getElementById('v29fx');
  if ((t.type==='expense'||t.type==='income') && cur){
    const currency=cur.value||'EUR';
    const originalAmount=parseFloat(oa?.value);
    const exchangeRate=parseFloat(fx?.value);
    t.originalCurrency=currency;
    if(Number.isFinite(originalAmount)&&originalAmount>0) t.originalAmount=originalAmount; else delete t.originalAmount;
    if(Number.isFinite(exchangeRate)&&exchangeRate>0) t.exchangeRate=exchangeRate; else delete t.exchangeRate;
  }
  await V29_STORE_SAVE(t);
  if(before && !V29.suppressUndo) v29SetUndo({kind:'edit',before});
  if(t.type==='expense') v29LearnMerchant(t).catch(()=>{});
};
store.remove = async function(id){
  const before=store.get(id)?structuredClone(store.get(id)):null;
  const receipt=before?.receiptId && RECEIPTS.get(before.receiptId) ? structuredClone(RECEIPTS.get(before.receiptId)) : null;
  await V29_STORE_REMOVE(id);
  if(before && !V29.suppressUndo) v29SetUndo({kind:'delete',before,receipt});
};
function v29SetUndo(action){
  V29.undo=action;
  let el=document.getElementById('v29-undo');
  if(!el){el=document.createElement('div');el.id='v29-undo';document.body.appendChild(el);}
  el.innerHTML='<span>'+ (action.kind==='delete'?'Transaction deleted':'Changes saved') +'</span><button onclick="v29Undo()">Undo</button>';
  el.classList.add('show');
  clearTimeout(v29SetUndo.timer);
  v29SetUndo.timer=setTimeout(()=>{el?.classList.remove('show');V29.undo=null;},8000);
}
async function v29Undo(){
  const u=V29.undo; if(!u) return;
  V29.suppressUndo=true;
  try{
    if(u.receipt) await DB.put('receipts',u.receipt);
    await V29_STORE_SAVE(u.before);
    await reloadData();
    V29.undo=null;
    document.getElementById('v29-undo')?.classList.remove('show');
    render();
  } finally {V29.suppressUndo=false;}
}

/* ---------- multi-currency form augmentation ---------- */
const V29_TX_FORM = txForm;
const V29_INCOME_FORM = incomeForm;
txForm = function(id,d){
  V29_TX_FORM(id,d);
  if(id && ['income','savings','transfer'].includes(store.get(id)?.type)) return;
  const t=id?store.get(id):(d||{});
  v29InjectCurrencyFields(t,'fn');
};
incomeForm = function(id,d){
  V29_INCOME_FORM(id,d);
  const t=id?store.get(id):(d||{});
  v29InjectCurrencyFields(t,'inotes');
};
function v29InjectCurrencyFields(t,beforeId){
  const anchor=document.querySelector('label[for="'+beforeId+'"]');
  if(!anchor||document.getElementById('v29currency')) return;
  const base=PROFILE.currency||'EUR', cur=t?.originalCurrency||base;
  const box=document.createElement('div'); box.className='v29-currency-box';
  box.innerHTML='<div class="grid2"><div><label for="v29currency">Original currency</label><select id="v29currency">'+
    ['EUR','THB','GBP','USD','AUD','CHF'].map(x=>'<option value="'+x+'" '+(cur===x?'selected':'')+'>'+x+'</option>').join('')+
    '</select></div><div><label for="v29origamount">Original amount</label><input id="v29origamount" type="number" step="0.01" inputmode="decimal" value="'+esc(t?.originalAmount??'')+'" placeholder="Optional"></div></div>'+
    '<label for="v29fx">Exchange rate to '+esc(base)+' (optional)</label><input id="v29fx" type="number" step="0.000001" inputmode="decimal" value="'+esc(t?.exchangeRate??'')+'" placeholder="e.g. 0.0263">';
  anchor.before(box);
}

/* ---------- learned receipt categorisation ---------- */
const V29_PARSE_RECEIPT = parseReceipt;
parseReceipt = function(text){
  const r=V29_PARSE_RECEIPT(text);
  const rule=v29MerchantRule(r.merchant);
  if(rule){
    r.category=rule.category||r.category;
    r.subcategory=rule.subcategory||r.subcategory;
    r.payment=rule.payment||r.payment;
    r.fund=rule.fund||r.fund;
  }
  return r;
};

/* ---------- PIN + device authentication ---------- */
const v29B64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const v29Unb64 = s => Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function v29HashPin(pin,salt){
  const data=new TextEncoder().encode(String(salt)+':'+String(pin));
  const hash=await crypto.subtle.digest('SHA-256',data); return v29B64(hash);
}
function v29Random(n=24){const a=new Uint8Array(n);crypto.getRandomValues(a);return v29B64(a);}
async function v29SetPin(){
  const p=document.getElementById('v29pin1')?.value||'', q=document.getElementById('v29pin2')?.value||'';
  if(!/^\d{4,8}$/.test(p)||p!==q){document.getElementById('v29secerr').textContent='Use matching 4–8 digit PINs.';return;}
  const salt=v29Random(16), pinHash=await v29HashPin(p,salt);
  V29.security={...V29.security,pinEnabled:true,salt,pinHash};
  await v29Save('security',V29.security); closeSheet(); v29ShowLock();
}
async function v29DisablePin(){
  if(!confirm('Disable the Expense Vault PIN lock?')) return;
  V29.security={...V29.security,pinEnabled:false,pinHash:'',salt:''};
  await v29Save('security',V29.security); closeSheet(); render();
}
async function v29UnlockPin(){
  const p=document.getElementById('v29lockpin')?.value||'';
  const h=await v29HashPin(p,V29.security.salt||'');
  if(h!==V29.security.pinHash){const e=document.getElementById('v29lockerr');if(e)e.textContent='Incorrect PIN.';return;}
  v29HideLock();
}
function v29ShowLock(){
  if(!V29.security.pinEnabled && !V29.security.credentialId) return;
  let el=document.getElementById('v29-lock');
  if(!el){el=document.createElement('div');el.id='v29-lock';document.body.appendChild(el);}
  el.innerHTML='<div class="v29-lock-card"><div class="v29-lock-orb">◈</div><h1>Expense Vault</h1><p>Your finances are locked.</p>'+
    (V29.security.pinEnabled?'<input id="v29lockpin" type="password" inputmode="numeric" maxlength="8" placeholder="PIN"><button class="btn" onclick="v29UnlockPin()">Unlock</button>':'')+
    (V29.security.credentialId?'<button class="btn sec" onclick="v29UnlockBiometric()">Use device authentication</button>':'')+
    '<p id="v29lockerr" class="up"></p></div>';
  el.classList.add('show');
}
function v29HideLock(){document.getElementById('v29-lock')?.classList.remove('show');}
async function v29SetupBiometric(){
  if(!window.PublicKeyCredential||!navigator.credentials){toast('Device authentication is not supported by this browser.');return;}
  try{
    const challenge=crypto.getRandomValues(new Uint8Array(32)), userId=crypto.getRandomValues(new Uint8Array(16));
    const cred=await navigator.credentials.create({publicKey:{
      challenge,rp:{name:'Expense Vault'},user:{id:userId,name:'local-expense-vault',displayName:'Expense Vault'},
      pubKeyCredParams:[{type:'public-key',alg:-7},{type:'public-key',alg:-257}],
      authenticatorSelection:{authenticatorAttachment:'platform',userVerification:'required',residentKey:'preferred'},
      timeout:60000,attestation:'none'
    }});
    V29.security={...V29.security,credentialId:v29B64(cred.rawId)};
    await v29Save('security',V29.security); toast('Device authentication enabled.');
  }catch(e){toast('Device authentication was not enabled: '+(e.message||'cancelled'));}
}
async function v29DisableBiometric(){
  if(!confirm('Disable device authentication for Expense Vault?')) return;
  V29.security={...V29.security,credentialId:''}; await v29Save('security',V29.security); closeSheet(); render();
}
async function v29UnlockBiometric(){
  try{
    const assertion=await navigator.credentials.get({publicKey:{
      challenge:crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials:[{type:'public-key',id:v29Unb64(V29.security.credentialId)}],
      userVerification:'required',timeout:60000
    }});
    if(assertion) v29HideLock();
  }catch(e){const x=document.getElementById('v29lockerr');if(x)x.textContent='Device authentication failed or was cancelled.';}
}
function securityV29(){
  return back('Security')+
    '<div class="card"><h2>App lock</h2><p class="mut">Protect Expense Vault when it opens on this device.</p>'+
    (V29.security.pinEnabled
      ? '<div class="row sp"><span>PIN lock</span><span class="tag ok">Enabled</span></div><button class="btn del" style="margin-top:12px" onclick="v29DisablePin()">Disable PIN</button>'
      : '<label for="v29pin1">New PIN</label><input id="v29pin1" type="password" inputmode="numeric" maxlength="8"><label for="v29pin2">Confirm PIN</label><input id="v29pin2" type="password" inputmode="numeric" maxlength="8"><p id="v29secerr" class="up"></p><button class="btn" onclick="v29SetPin()">Enable PIN</button>')+
    '</div><div class="card"><h2>Device authentication</h2><p class="mut">Uses your phone or computer platform authenticator when supported.</p>'+
    (V29.security.credentialId?'<div class="row sp"><span class="tag ok">Configured</span><button class="detail-link" onclick="v29DisableBiometric()">Disable</button></div>':'<button class="btn sec" onclick="v29SetupBiometric()">Set up device authentication</button>')+
    '</div>';
}


/* ---------- modern interactive charts ---------- */
function v29RangeMonths(){
  return V29.prefs.dashboardRange==='3m'?3:V29.prefs.dashboardRange==='12m'?12:6;
}
async function v29SetDashboardRange(v){
  V29.prefs.dashboardRange=v; await v29Save('prefs',V29.prefs); render();
}
function v29SeriesChart(values,labels,opts={}){
  const w=560,h=170,pad=24,max=Math.max(1,...values.map(v=>Math.max(0,v))),min=Math.min(0,...values);
  const span=Math.max(1,max-min), n=Math.max(1,values.length-1);
  const pts=values.map((v,i)=>({x:pad+(w-pad*2)*(i/n||0),y:pad+(h-pad*2)*(1-(v-min)/span),v,label:labels[i]}));
  const path=pts.map((p,i)=>(i?'L':'M')+p.x.toFixed(1)+' '+p.y.toFixed(1)).join(' ');
  const area=pts.length?path+' L '+pts[pts.length-1].x+' '+(h-pad)+' L '+pts[0].x+' '+(h-pad)+' Z':'';
  const gid='g'+Math.random().toString(36).slice(2,7);
  const action=opts.action||'';
  return '<div class="v29-chart '+(opts.className||'')+'"><svg viewBox="0 0 '+w+' '+h+'" preserveAspectRatio="none" role="img" aria-label="'+esc(opts.label||'Financial trend')+'">'+
    '<defs><linearGradient id="'+gid+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="'+(opts.color||'var(--acc)')+'" stop-opacity=".35"/><stop offset="100%" stop-color="'+(opts.color||'var(--acc)')+'" stop-opacity="0"/></linearGradient></defs>'+
    '<path d="'+area+'" fill="url(#'+gid+')" class="v29-area"/><path d="'+path+'" fill="none" stroke="'+(opts.color||'var(--acc)')+'" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" class="v29-line"/>'+
    pts.map((p,i)=>'<g class="v29-point" '+(action?'onclick="'+action.replaceAll('{i}',i).replaceAll('{label}',String(p.label).replace(/'/g,"\\'"))+'"':'')+'><circle cx="'+p.x+'" cy="'+p.y+'" r="7"/><title>'+esc(String(p.label))+' · '+eur(p.v)+'</title></g>').join('')+
    '</svg><div class="v29-chart-labels">'+labels.map((l,i)=>'<span class="'+(i===0||i===labels.length-1||labels.length<=6?'show':'')+'">'+esc(String(l))+'</span>').join('')+'</div></div>';
}
function v29StackedMonthChart(keys){
  const max=Math.max(1,...keys.map(k=>Math.max(incomeSum(inMonth(k)),expenseSum(inMonth(k)))));
  return '<div class="v29-stacked-chart">'+keys.map(k=>{
    const inc=incomeSum(inMonth(k)),out=expenseSum(inMonth(k)),net=inc-out;
    return '<button onclick="drillMonth(\'all\',\''+k+'\',\''+jsarg(monthName(k))+'\')" class="v29-stack-col"><div class="v29-stack-bars"><i class="income" style="height:'+(inc/max*100)+'%"></i><i class="expense" style="height:'+(out/max*100)+'%"></i></div><b class="'+(net>=0?'income-amt':'up')+'">'+(net>=0?'+':'')+eur(net)+'</b><span>'+esc(monthName(k).slice(0,3))+'</span></button>';
  }).join('')+'</div>';
}
function v29Ring(value,label,sub,color='var(--acc)'){
  const p=Math.max(0,Math.min(100,value));
  return '<div class="v29-ring-wrap"><div class="v29-ring" style="--p:'+p+';--ring:'+color+'"><div><b>'+Math.round(p)+'%</b><span>'+esc(label)+'</span></div></div><small>'+esc(sub||'')+'</small></div>';
}
function v29Heatmap(key){
  const dim=daysInMonthKey(key), first=new Date(+key.slice(0,4),+key.slice(5)-1,1).getDay();
  const vals=Array.from({length:dim},(_,i)=>expenseSum(TX.filter(t=>t.date===key+'-'+String(i+1).padStart(2,'0'))));
  const max=Math.max(1,...vals), blanks=Array.from({length:first},()=>'<span class="v29-heat blank"></span>').join('');
  return '<div class="v29-weekheads">'+['S','M','T','W','T','F','S'].map(x=>'<span>'+x+'</span>').join('')+'</div><div class="v29-heatmap">'+blanks+
    vals.map((v,i)=>{const a=v/max;return '<button class="v29-heat" style="--heat:'+a+'" onclick="drillPeriod(\'expense\',\''+key+'-'+String(i+1).padStart(2,'0')+'\',\''+key+'-'+String(i+1).padStart(2,'0')+'\',\'Expenses · '+(i+1)+' '+jsarg(monthName(key))+'\')" title="'+eur(v)+'"><span>'+(i+1)+'</span><b>'+ (v?eur(v):'') +'</b></button>';}).join('')+
    '</div>';
}
function v29Sankey(key){
  const l=expenses(inMonth(key)), total=expenseSum(l), cats=byCat(l).slice(0,5);
  if(!total) return '<p class="mut">No spending flow to display yet.</p>';
  const w=560,h=Math.max(230,70+cats.length*42), income=incomeSum(inMonth(key)), leftY=h/2;
  let cy=30;
  const paths=cats.map(([name,v],i)=>{
    const y=cy+18; cy+=42;
    const sw=Math.max(3,Math.min(28,v/total*42));
    return '<path d="M 115 '+leftY+' C 245 '+leftY+', 250 '+y+', 390 '+y+'" stroke="'+cat(name).color+'" stroke-width="'+sw+'" fill="none" opacity=".58"/>'+
      '<g onclick="drillCategory(\''+jsarg(name)+'\',\''+key+'\')" class="v29-flow-node"><rect x="390" y="'+(y-14)+'" width="145" height="28" rx="10" fill="'+cat(name).color+'22" stroke="'+cat(name).color+'"/><text x="400" y="'+(y+4)+'">'+esc(name)+' · '+eur(v)+'</text></g>';
  }).join('');
  return '<div class="v29-sankey"><svg viewBox="0 0 '+w+' '+h+'"><rect x="20" y="'+(leftY-28)+'" width="95" height="56" rx="16" class="v29-flow-source"/><text x="34" y="'+(leftY-4)+'">Income</text><text x="34" y="'+(leftY+16)+'">'+eur(income)+'</text>'+
    '<path d="M 115 '+leftY+' C 175 '+leftY+', 205 '+leftY+', 250 '+leftY+'" stroke="var(--ok)" stroke-width="22" opacity=".22" fill="none"/>'+
    paths+'</svg></div>';
}

/* ---------- pace, forecast and insight engine ---------- */
function v29HistoricalSameDay(day,months=3){
  const vals=[];
  for(let o=-1;o>=-months;o--){
    const k=monthKey(o), d=Math.min(day,daysInMonthKey(k));
    vals.push(expenseSum(expenses(inMonth(k)).filter(t=>+t.date.slice(8)<=d)));
  }
  return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:0;
}
function v29Pace(){
  const k=TODAY.slice(0,7), day=+TODAY.slice(8), dim=daysInMonthKey(k), spent=expenseSum(inMonth(k));
  const budget=v29Num(SETTINGS.monthlyBudget);
  const target=budget>0?budget*(day/dim):v29HistoricalSameDay(day,3);
  const ratio=target>0?spent/target:1;
  const status=ratio>1.12?'Fast':ratio<.88?'Slow':'On pace';
  const color=ratio>1.12?'var(--bad)':ratio<.88?'var(--ok)':'var(--warn)';
  return {spent,target,ratio,status,color,percent:Math.min(140,ratio*100),idealPct:day/dim*100};
}
function v29Projection(){
  const k=TODAY.slice(0,7), day=Math.max(1,+TODAY.slice(8)), dim=daysInMonthKey(k), spent=expenseSum(inMonth(k));
  const runRate=spent/day*dim;
  const hist=v29MonthKeys(3,shiftMonthKey(k,-1)).map(x=>expenseSum(inMonth(x)));
  const histAvg=hist.length?hist.reduce((a,b)=>a+b,0)/hist.length:runRate;
  const projected=day<5?histAvg*.7+runRate*.3:runRate*.65+histAvg*.35;
  const optimistic=Math.max(spent,projected*.9), high=projected*1.12;
  return {projected,optimistic,high,runRate,histAvg};
}
function v29RecurringNextDate(r,from=TODAY){
  if(!r.active) return null;
  let d=r.nextDate||r.startDate||from;
  if(d>=from) return d;
  let x=D(d), guard=0;
  while(ds(x)<from && guard++<500){
    if(r.frequency==='weekly') x.setDate(x.getDate()+7);
    else if(r.frequency==='yearly') x.setFullYear(x.getFullYear()+1);
    else x.setMonth(x.getMonth()+1);
  }
  return ds(x);
}
function v29Upcoming(days=31){
  const to=add(TODAY,days);
  return V29.recurring.map(r=>({...r,_next:v29RecurringNextDate(r)})).filter(r=>r._next&&r._next>=TODAY&&r._next<=to).sort((a,b)=>a._next.localeCompare(b._next));
}
function v29Insights(){
  const k=TODAY.slice(0,7), pk=shiftMonthKey(k,-1), day=+TODAY.slice(8);
  const cur=expenses(inMonth(k)), prev=expenses(inMonth(pk)).filter(t=>+t.date.slice(8)<=Math.min(day,daysInMonthKey(pk)));
  const curMap=Object.fromEntries(byCat(cur)), prevMap=Object.fromEntries(byCat(prev));
  const names=[...new Set([...Object.keys(curMap),...Object.keys(prevMap)])];
  const changes=names.map(n=>({name:n,now:curMap[n]||0,prev:prevMap[n]||0,diff:(curMap[n]||0)-(prevMap[n]||0)})).sort((a,b)=>Math.abs(b.diff)-Math.abs(a.diff));
  const out=expenseSum(cur), inc=incomeSum(inMonth(k)), jar=savingsBalance(inMonth(k)), proj=v29Projection();
  const list=[];
  if(changes[0]&&Math.abs(changes[0].diff)>=10) list.push({icon:changes[0].diff>0?'↗':'↘',title:changes[0].name+(changes[0].diff>0?' increased':' decreased'),text:eur(Math.abs(changes[0].diff))+' vs the same point last month',tone:changes[0].diff>0?'bad':'good'});
  if(inc>0) list.push({icon:'◔',title:'Savings rate',text:Math.max(-999,(inc-out)/inc*100).toFixed(1)+'% of this month’s income remains after spending',tone:inc>=out?'good':'bad'});
  list.push({icon:'◎',title:'Month-end projection',text:'Expected spending '+eur(proj.projected)+' at the current/historical pace',tone:'neutral'});
  if(jar) list.push({icon:'🪙',title:'Savings Jar',text:(jar>=0?'+':'')+eur(jar)+' net change this month',tone:'good'});
  return list.slice(0,4);
}
function v29WatchSummary(w){
  const k=TODAY.slice(0,7), l=expenses(inMonth(k));
  const match=t=>w.mode==='merchant'?String(t.merchant||'').toLowerCase().includes(String(w.value||'').toLowerCase()):t.category===w.value;
  const spent=sum(l.filter(match));
  const hist=v29MonthKeys(3,shiftMonthKey(k,-1)).map(m=>sum(expenses(inMonth(m)).filter(match)));
  const avg=hist.length?hist.reduce((a,b)=>a+b,0)/hist.length:0;
  const day=Math.max(1,+TODAY.slice(8)), projected=spent/day*daysInMonthKey(k);
  return {spent,avg,projected,target:v29Num(w.target)};
}

/* ---------- account-specific dashboards ---------- */
function v29BalanceHistory(fund,months=8){
  return v29MonthKeys(months).map(k=>{
    const end=k+'-'+String(daysInMonthKey(k)).padStart(2,'0');
    return {key:k,value:fundBalance(fund,TX.filter(t=>t.date<=end))};
  });
}
const V29_FUND_ACTIVITY = fundActivity;
fundActivity = function(fund){
  const l=TX.filter(t=>t.type==='transfer'?(t.fromFund===fund||t.toFund===fund):fundOf(t)===fund).sort((a,b)=>b.date.localeCompare(a.date)||String(b.time||'').localeCompare(String(a.time||'')));
  const bal=fundBalance(fund), month=inMonth(TODAY.slice(0,7));
  const inc=incomeSum(month.filter(t=>t.type!=='transfer'&&fundOf(t)===fund));
  const out=expenseSum(month.filter(t=>t.type!=='transfer'&&fundOf(t)===fund));
  const tin=sum(month.filter(t=>t.type==='transfer'&&t.toFund===fund)), tout=sum(month.filter(t=>t.type==='transfer'&&t.fromFund===fund));
  const h=v29BalanceHistory(fund,8);
  sheet('<div class="v29-account-head"><div class="v29-account-icon">'+(fund==='cash'?'💶':fund==='revolut'?'💠':'💳')+'</div><div><h2>'+esc(fundLabel(fund))+'</h2><span class="mut">Account dashboard</span></div></div>'+
    '<div class="v29-balance-hero"><span>Current balance</span><div class="big">'+eur(bal)+'</div><div class="v29-mini-kpis"><b>+'+eur(inc+tin)+' in</b><b>-'+eur(out+tout)+' out</b></div></div>'+
    '<div class="card"><div class="row sp"><h2>Balance history</h2><span class="mut">8 months</span></div>'+v29SeriesChart(h.map(x=>x.value),h.map(x=>monthName(x.key).slice(0,3)),{label:fundLabel(fund)+' balance'})+'</div>'+
    '<div class="grid2"><div class="card stat"><span class="mut">Income this month</span><b class="income-amt">'+eur(inc)+'</b></div><div class="card stat"><span class="mut">Spending this month</span><b>'+eur(out)+'</b></div><div class="card stat"><span class="mut">Transfers in</span><b>'+eur(tin)+'</b></div><div class="card stat"><span class="mut">Transfers out</span><b>'+eur(tout)+'</b></div></div>'+
    '<div class="card"><div class="row sp"><h2>Recent activity</h2><span class="mut">'+l.length+' entries</span></div>'+l.slice(0,12).map(txRow).join('')+'</div>',true);
};

/* ---------- Dashboard V2 ---------- */
home = function(){
  const k=monthKey(S.mo), current=S.mo===0, l=inMonth(k), out=expenseSum(l), inc=incomeSum(l), net=inc-out;
  if(!current) return v29PastMonthHome(k,l,inc,out,net);
  const card=fundBalance('card'),cash=fundBalance('cash'),revolut=fundBalance('revolut'),jar=v29Jar(),total=v29TotalAvailable();
  const pace=v29Pace(), proj=v29Projection(), upcoming=v29Upcoming(31), upcomingOut=sum(upcoming.filter(r=>r.type!=='income'));
  const safe=Math.max(0,total-upcomingOut), keys=v29MonthKeys(v29RangeMonths()), insights=v29Insights();
  const rangeVals=keys.map(x=>expenseSum(inMonth(x)));
  const debt=v29DebtTotal(), goalCount=V29.goals.length;
  const nw=v29NetWorth();
  const watch=V29.watchlists.slice(0,2).map(w=>({w,s:v29WatchSummary(w)}));
  return '<div class="v29-orb v29-orb-a"></div><div class="v29-orb v29-orb-b"></div>'+
    '<div class="v29-topbar"><div><span class="v29-eyebrow">'+esc(monthName(k))+'</span><h1>Financial Command</h1></div><button class="v29-search" onclick="gsearch()">⌕</button></div>'+
    '<section class="v29-hero3d"><div class="v29-hero-glow"></div><div class="row sp"><span>Total available</span><span class="v29-live-dot">LIVE</span></div><div class="v29-total">'+eur(total)+'</div>'+
      '<div class="v29-account-strip"><button onclick="fundActivity(\'card\')"><span>💳 Bank</span><b>'+eur(card)+'</b></button><button onclick="fundActivity(\'cash\')"><span>💶 Cash</span><b>'+eur(cash)+'</b></button><button onclick="fundActivity(\'revolut\')"><span>💠 Revolut</span><b>'+eur(revolut)+'</b></button><button onclick="savingsJarView()"><span>🪙 Jar</span><b>'+eur(jar)+'</b></button></div>'+
      '<div class="v29-hero-bottom"><button onclick="monthOverview(\''+k+'\')"><span>Month net</span><b class="'+(net>=0?'good':'bad')+'">'+(net>=0?'+':'')+eur(net)+'</b></button><button onclick="networthV29()"><span>Net worth</span><b>'+eur(nw)+'</b></button><button onclick="recurringV29()"><span>Upcoming</span><b>'+eur(upcomingOut)+'</b></button></div></section>'+
    '<div class="v29-command-grid"><div class="v29-glass-card"><div class="row sp"><div><span class="mut">Safe to spend</span><h2>'+eur(safe)+'</h2></div>'+v29Ring(pace.idealPct,'month elapsed',pace.status,pace.color)+'</div><p class="mut">Available funds minus scheduled expenses in the next 31 days.</p></div>'+
      '<button class="v29-glass-card v29-pace-card" onclick="v29PaceDetail()"><div class="row sp"><div><span class="mut">Spending pace</span><h2>'+pace.status+'</h2></div><span class="v29-status-dot" style="background:'+pace.color+'"></span></div><div class="v29-pace-track"><i style="width:'+Math.min(100,pace.ratio*100)+'%;background:'+pace.color+'"></i><em style="left:'+Math.min(100,pace.idealPct)+'%"></em></div><div class="row sp mut"><span>'+eur(pace.spent)+' spent</span><span>Target '+eur(pace.target)+'</span></div></button></div>'+
    '<div class="card v29-chart-card"><div class="row sp"><div><span class="mut">Spending trajectory</span><h2>'+v29RangeMonths()+' month trend</h2></div><div class="v29-segment">'+['3m','6m','12m'].map(x=>'<button class="'+(V29.prefs.dashboardRange===x?'on':'')+'" onclick="v29SetDashboardRange(\''+x+'\')">'+x.toUpperCase()+'</button>').join('')+'</div></div>'+
      v29SeriesChart(rangeVals,keys.map(x=>monthName(x).slice(0,3)),{label:'Monthly spending',action:"v29DrillRangeMonth('{i}')"})+
      '<div class="row sp v29-projection"><span>Projected month end</span><b>'+eur(proj.projected)+'</b></div><div class="v29-scenarios"><span>Low '+eur(proj.optimistic)+'</span><span>Expected '+eur(proj.projected)+'</span><span>High '+eur(proj.high)+'</span></div></div>'+
    '<div class="card"><div class="row sp"><div><span class="mut">Cash flow</span><h2>Where your money flows</h2></div><button class="detail-link" onclick="go(\'analytics\')">Analytics ›</button></div>'+v29Sankey(k)+'</div>'+
    '<div class="card"><div class="row sp"><div><span class="mut">Spending heatmap</span><h2>'+esc(monthName(k))+'</h2></div><button class="detail-link" onclick="dailySpendingBreakdown(\''+k+'\')">Days ›</button></div>'+v29Heatmap(k)+'</div>'+
    '<div class="v29-insight-grid">'+insights.map(x=>'<div class="v29-insight '+x.tone+'"><span>'+x.icon+'</span><div><b>'+esc(x.title)+'</b><p>'+esc(x.text)+'</p></div></div>').join('')+'</div>'+
    (debt>0||goalCount?'<div class="grid2 v29-progress-grid">'+(debt>0?'<button class="card tap-card" onclick="go(\'debts\')"><span class="mut">Debt remaining</span><b class="up">'+eur(debt)+'</b><span class="tap-more">Debt centre ›</span></button>':'')+(goalCount?'<button class="card tap-card" onclick="go(\'goals\')"><span class="mut">Savings goals</span><b>'+goalCount+'</b><span class="tap-more">Track progress ›</span></button>':'')+'</div>':'')+
    (watch.length?'<div class="card"><div class="row sp"><h2>Watchlists</h2><button class="detail-link" onclick="go(\'watchlists\')">All ›</button></div>'+watch.map(({w,s})=>'<button class="v29-watch-mini" onclick="go(\'watchlists\')"><div><b>'+esc(w.name)+'</b><span>'+esc(w.mode==='merchant'?w.value:w.value)+'</span></div><div><b>'+eur(s.spent)+'</b><small>Projected '+eur(s.projected)+'</small></div></button>').join('')+'</div>':'')+
    (upcoming.length?'<div class="card"><div class="row sp"><h2>Upcoming</h2><button class="detail-link" onclick="go(\'recurring\')">Manage ›</button></div>'+upcoming.slice(0,4).map(r=>'<button class="v29-upcoming" onclick="go(\'recurring\')"><span class="v29-date-chip">'+new Date(r._next+'T12:00:00').getDate()+'</span><div class="grow"><b>'+esc(r.name)+'</b><span class="mut">'+fd(r._next)+' · '+esc(r.frequency||'monthly')+'</span></div><b class="'+(r.type==='income'?'income-amt':'')+'">'+(r.type==='income'?'+':'-')+eur(r.amount)+'</b></button>').join('')+'</div>':'')+
    '<div class="v29-month-strip">'+v29StackedMonthChart(v29MonthKeys(6))+'</div>';
};
function v29PastMonthHome(k,l,inc,out,net){
  return '<div class="month"><button onclick="S.mo--;render()">‹</button><h1>'+esc(monthName(k))+'</h1><button '+(S.mo>=0?'disabled':'')+' onclick="S.mo++;render()">›</button></div>'+
    '<div class="v29-hero3d compact"><span>Monthly result</span><div class="v29-total '+(net>=0?'good':'bad')+'">'+(net>=0?'+':'')+eur(net)+'</div><div class="v29-hero-bottom"><button onclick="drillMonth(\'income\',\''+k+'\',\'Income\')"><span>Income</span><b>'+eur(inc)+'</b></button><button onclick="drillMonth(\'expense\',\''+k+'\',\'Expenses\')"><span>Expenses</span><b>'+eur(out)+'</b></button><button onclick="monthOverview(\''+k+'\')"><span>Activity</span><b>'+l.length+'</b></button></div></div>'+
    '<div class="card"><h2>Daily spending</h2>'+v29Heatmap(k)+'</div><div class="card"><h2>Cash flow</h2>'+v29Sankey(k)+'</div>';
}
function v29DrillRangeMonth(i){
  const keys=v29MonthKeys(v29RangeMonths()), k=keys[Number(i)]; if(k) drillMonth('expense',k,'Spending · '+monthName(k));
}
function v29PaceDetail(){
  const p=v29Pace(), proj=v29Projection(), day=+TODAY.slice(8), k=TODAY.slice(0,7);
  const rows=Array.from({length:day},(_,i)=>{
    const d=k+'-'+String(i+1).padStart(2,'0'), actual=expenseSum(TX.filter(t=>t.date===d));
    const hist=v29HistoricalSameDay(i+1,3)-v29HistoricalSameDay(i,3);
    return '<div class="row sp detail-row"><span>'+fd(d)+'</span><span>Actual '+eur(actual)+' · Typical '+eur(Math.max(0,hist))+'</span></div>';
  }).join('');
  sheet('<h2>Spending pace</h2><div class="card"><div class="row sp"><span>Status</span><b style="color:'+p.color+'">'+p.status+'</b></div><div class="row sp detail-row"><span>Spent</span><b>'+eur(p.spent)+'</b></div><div class="row sp detail-row"><span>Expected by today</span><b>'+eur(p.target)+'</b></div><div class="row sp detail-row"><span>Projected month end</span><b>'+eur(proj.projected)+'</b></div></div><div class="card"><h2>Day-by-day</h2>'+rows+'</div>',true);
}


/* ---------- Net Worth ---------- */
function v29DebtBalanceAt(d,date){
  const futureReductions=expenses(TX).filter(t=>t.debtId===d.id&&t.date>date).reduce((n,t)=>n+v29Num(t.originalAmount||0),0);
  return Math.min(v29Num(d.originalBalance)||Infinity,v29Num(d.currentBalance)+futureReductions);
}
function v29DebtEURAt(d,date){return v29DebtBalanceAt(d,date)*((!d.currency||d.currency==='EUR')?1:(v29Num(d.rateToEUR)||0));}
function v29NetWorthHistory(months=8){
  return v29MonthKeys(months).map(k=>{
    const end=k+'-'+String(daysInMonthKey(k)).padStart(2,'0');
    const hist=TX.filter(t=>t.date<=end);
    const assets=v29FundKeys.reduce((n,f)=>n+fundBalance(f,hist),0)+savingsBalance(hist);
    const debt=V29.debts.reduce((n,d)=>n+v29DebtEURAt(d,end),0);
    return {key:k,value:assets-debt};
  });
}
function networthV29(){
  const bank=fundBalance('card'),cash=fundBalance('cash'),rev=fundBalance('revolut'),jar=v29Jar();
  const manual=v29ManualAssets(), assets=bank+cash+rev+jar+manual, liabilities=v29DebtTotal(), net=assets-liabilities;
  const h=v29NetWorthHistory(8);
  return back('Net Worth')+
    '<div class="v29-hero3d compact"><span>Net worth</span><div class="v29-total '+(net>=0?'good':'bad')+'">'+eur(net)+'</div><div class="v29-hero-bottom"><button><span>Assets</span><b>'+eur(assets)+'</b></button><button><span>Liabilities</span><b>'+eur(liabilities)+'</b></button><button><span>Debt ratio</span><b>'+(assets?Math.round(liabilities/assets*100):0)+'%</b></button></div></div>'+
    '<div class="card"><h2>Net worth trend</h2>'+v29SeriesChart(h.map(x=>x.value),h.map(x=>monthName(x.key).slice(0,3)),{label:'Net worth'})+'</div>'+
    '<div class="grid2"><button class="card tap-card" onclick="fundActivity(\'card\')"><span class="mut">Bank / Card</span><b>'+eur(bank)+'</b></button><button class="card tap-card" onclick="fundActivity(\'cash\')"><span class="mut">Cash</span><b>'+eur(cash)+'</b></button><button class="card tap-card" onclick="fundActivity(\'revolut\')"><span class="mut">Revolut</span><b>'+eur(rev)+'</b></button><button class="card tap-card" onclick="savingsJarView()"><span class="mut">Savings Jar</span><b>'+eur(jar)+'</b></button></div>'+
    (manual?'<div class="card"><div class="row sp"><h2>Manual assets</h2><b>'+eur(manual)+'</b></div><p class="mut">Balances from Accounts & Cash snapshots.</p></div>':'')+
    '<button class="card funds-card" onclick="go(\'debts\')"><div><span class="mut">Tracked debt</span><b class="up">'+eur(liabilities)+'</b></div><span class="tap-more">Debt Centre ›</span></button>';
}

/* ---------- Debt Centre ---------- */
function v29DebtProgress(d){
  const orig=Math.max(v29Num(d.originalBalance),v29Num(d.currentBalance)), cur=v29Num(d.currentBalance);
  return orig>0?Math.max(0,Math.min(100,(orig-cur)/orig*100)):0;
}
function v29DebtMonths(d){
  const bal=v29Num(d.currentBalance), p=v29Num(d.monthlyPayment);
  if(!(bal>0&&p>0)) return null;
  const r=v29Num(d.interestRate)/1200;
  if(r<=0) return Math.ceil(bal/p);
  if(p<=bal*r) return null;
  return Math.ceil(-Math.log(1-r*bal/p)/Math.log(1+r));
}
function v29DebtPayoffLabel(d){
  const m=v29DebtMonths(d); if(m===null) return 'No payoff estimate';
  const dt=new Date();dt.setMonth(dt.getMonth()+m);
  return dt.toLocaleDateString('en-GB',{month:'short',year:'numeric'});
}
function debtsV29(){
  const total=v29DebtTotal();
  const cards=V29.debts.map((d,i)=>{
    const p=v29DebtProgress(d),cur=v29Num(d.currentBalance),orig=v29Num(d.originalBalance);
    return '<div class="card v29-debt-card"><div class="row sp"><div><span class="mut">'+esc(d.currency||'EUR')+'</span><h2>'+esc(d.name)+'</h2></div><button class="icon-btn category-edit" onclick="v29DebtForm('+i+')">✎</button></div>'+
      '<div class="row sp"><div><span class="mut">Remaining</span><div class="detail-total up">'+Number(cur).toLocaleString('en-GB',{maximumFractionDigits:2})+' '+esc(d.currency||'EUR')+'</div></div><div class="v29-debt-ring">'+v29Ring(p,'repaid',v29DebtPayoffLabel(d),'var(--bad)')+'</div></div>'+
      '<div class="bar" style="margin-top:12px"><i style="width:'+p+'%;background:var(--ok)"></i></div><div class="row sp mut" style="margin-top:6px"><span>Original '+Number(orig).toLocaleString('en-GB',{maximumFractionDigits:2})+'</span><span>'+p.toFixed(1)+'% repaid</span></div>'+
      '<div class="btns"><button class="btn sec" onclick="v29DebtPayment('+i+')">Record payment</button><button class="btn ghost" onclick="v29DebtDetail('+i+')">Details</button></div></div>';
  }).join('');
  return back('Debt Centre')+
    '<div class="v29-hero3d compact"><span>Total debt</span><div class="v29-total up">'+eur(total)+'</div><div class="v29-hero-bottom"><button><span>Debts</span><b>'+V29.debts.length+'</b></button><button><span>Paid this month</span><b>'+eur(sum(expenses(inMonth(TODAY.slice(0,7))).filter(t=>t.category==='Loans, Debt & Credit')))+'</b></button><button><span>Net worth</span><b>'+eur(v29NetWorth())+'</b></button></div></div>'+
    (cards||empty('💳','No debts tracked','Add Thailand debt, vehicle finance, credit or loans here.'))+
    '<button class="btn" onclick="v29DebtForm(-1)">Add debt</button>';
}
function v29DebtForm(i){
  const d=V29.debts[i]||{id:uid('debt'),name:'',currency:'EUR',originalBalance:'',currentBalance:'',rateToEUR:1,interestRate:0,monthlyPayment:'',dueDay:'',notes:''};
  sheet('<h2>'+(i<0?'Add debt':'Edit debt')+'</h2><label for="vdn">Name</label><input id="vdn" value="'+esc(d.name||'')+'" placeholder="e.g. Thailand debt">'+
    '<div class="grid2"><div><label for="vdc">Currency</label><select id="vdc" onchange="v29DebtCurrencyChanged()">'+['EUR','THB','GBP','USD','AUD'].map(x=>'<option '+(d.currency===x?'selected':'')+'>'+x+'</option>').join('')+'</select></div><div><label for="vdr">Rate to EUR</label><input id="vdr" type="number" step="0.000001" value="'+esc(d.rateToEUR??1)+'"></div></div>'+
    '<div class="grid2"><div><label for="vdo">Original balance</label><input id="vdo" type="number" step="0.01" value="'+esc(d.originalBalance??'')+'"></div><div><label for="vdcur">Current balance</label><input id="vdcur" type="number" step="0.01" value="'+esc(d.currentBalance??'')+'"></div></div>'+
    '<div class="grid2"><div><label for="vdi">Interest % p.a.</label><input id="vdi" type="number" step="0.01" value="'+esc(d.interestRate??0)+'"></div><div><label for="vdm">Planned monthly payment</label><input id="vdm" type="number" step="0.01" value="'+esc(d.monthlyPayment??'')+'"></div></div>'+
    '<label for="vddue">Due day (optional)</label><input id="vddue" type="number" min="1" max="31" value="'+esc(d.dueDay??'')+'"><label for="vdnotes">Notes</label><textarea id="vdnotes">'+esc(d.notes||'')+'</textarea><p id="vderr" class="up"></p><div class="btns">'+(i>=0?'<button class="btn del" onclick="v29DeleteDebt('+i+')">Delete</button>':'')+'<button class="btn" onclick="v29SaveDebt('+i+')">Save</button></div>');
}
function v29DebtCurrencyChanged(){const cur=$('#vdc')?.value,rate=$('#vdr');if(!rate)return;if(cur==='EUR')rate.value='1';else if(rate.value==='1')rate.value='';}
async function v29SaveDebt(i){
  const name=$('#vdn').value.trim(), orig=parseFloat($('#vdo').value), cur=parseFloat($('#vdcur').value), currency=$('#vdc').value, rawRate=parseFloat($('#vdr').value);
  if(!name||!Number.isFinite(orig)||!Number.isFinite(cur)){ $('#vderr').textContent='Enter a name, original balance and current balance.'; return; }
  if(currency!=='EUR'&&!(rawRate>0)){ $('#vderr').textContent='Enter the conversion rate: EUR value of 1 '+currency+'.'; return; }
  const old=i>=0?V29.debts[i]:null;
  const d={id:old?.id||uid('debt'),name,currency,rateToEUR:currency==='EUR'?1:rawRate,originalBalance:orig,currentBalance:cur,interestRate:parseFloat($('#vdi').value)||0,monthlyPayment:parseFloat($('#vdm').value)||0,dueDay:parseInt($('#vddue').value)||null,notes:$('#vdnotes').value.trim(),created:old?.created||new Date().toISOString(),modified:new Date().toISOString()};
  if(i>=0)V29.debts[i]=d;else V29.debts.push(d);
  await v29Save('debts',V29.debts); closeSheet(); render();
}
async function v29DeleteDebt(i){if(!confirm('Delete this debt tracker? Existing expense transactions will remain.'))return;V29.debts.splice(i,1);await v29Save('debts',V29.debts);closeSheet();render();}
function v29DebtDetail(i){
  const d=V29.debts[i];if(!d)return;
  const p=v29DebtProgress(d), m=v29DebtMonths(d);
  const related=expenses(TX).filter(t=>t.debtId===d.id||String(t.merchant||'').toLowerCase()===String(d.name).toLowerCase());
  sheet('<h2>'+esc(d.name)+'</h2><div class="card"><div class="row sp detail-row"><span>Current balance</span><b>'+Number(d.currentBalance).toLocaleString('en-GB')+' '+esc(d.currency)+'</b></div><div class="row sp detail-row"><span>EUR equivalent</span><b>'+eur(v29DebtEUR(d))+'</b></div><div class="row sp detail-row"><span>Interest</span><b>'+v29Num(d.interestRate).toFixed(2)+'%</b></div><div class="row sp detail-row"><span>Planned payment</span><b>'+Number(d.monthlyPayment||0).toLocaleString('en-GB')+' '+esc(d.currency)+'</b></div><div class="row sp detail-row"><span>Estimated payoff</span><b>'+(m===null?'—':v29DebtPayoffLabel(d))+'</b></div><div class="row sp detail-row"><span>Progress</span><b>'+p.toFixed(1)+'%</b></div></div><div class="card"><h2>Linked payments</h2>'+(related.slice().reverse().map(txRow).join('')||'<p class="mut">No linked payments yet.</p>')+'</div>',true);
}
function v29DebtPayment(i){
  const d=V29.debts[i];if(!d)return;
  sheet('<h2>Record debt payment</h2><div class="card"><b>'+esc(d.name)+'</b><div class="mut">Remaining '+Number(d.currentBalance).toLocaleString('en-GB')+' '+esc(d.currency)+'</div></div><label for="vdpay">Amount paid (EUR)</label><input id="vdpay" class="amt-in" type="number" step="0.01"><label for="vdred">Debt reduction ('+esc(d.currency)+')</label><input id="vdred" type="number" step="0.01" placeholder="How much the debt balance reduces"><label for="vdpfund">Paid from</label><select id="vdpfund"><option value="card">Bank / Card</option><option value="revolut">Revolut</option><option value="cash">Cash</option></select><label for="vdpdate">Date</label><input id="vdpdate" type="date" value="'+TODAY+'"><label for="vdpnote">Notes</label><textarea id="vdpnote"></textarea><p id="vdperr" class="up"></p><button class="btn" onclick="v29SaveDebtPayment('+i+')">Save payment</button>');
}
async function v29SaveDebtPayment(i){
  const d=V29.debts[i], amount=parseFloat($('#vdpay').value), reduction=parseFloat($('#vdred').value);
  if(!(amount>0)||!(reduction>0)){ $('#vdperr').textContent='Enter the EUR payment and debt reduction.'; return; }
  if(reduction>v29Num(d.currentBalance)+.001){$('#vdperr').textContent='Debt reduction exceeds the remaining balance.';return;}
  const fund=$('#vdpfund').value, now=new Date().toISOString();
  const t={id:uid('e'),type:'expense',date:$('#vdpdate').value||TODAY,time:new Date().toTimeString().slice(0,5),merchant:d.name,amount,receiptTotal:amount,taxTotal:0,personalTax:0,taxRates:[],receiptSubtotal:amount,subtotal:amount,category:'Loans, Debt & Credit',subcategory:'Debt repayment',payment:fund==='revolut'?'Revolut':fund==='cash'?'Cash':'Bank Transfer',fund,notes:$('#vdpnote').value.trim(),receiptId:null,ocrText:'',debtId:d.id,originalCurrency:d.currency,originalAmount:reduction,exchangeRate:d.currency==='EUR'?1:amount/reduction,created:now,modified:now};
  await store.save(t);
  d.currentBalance=Math.max(0,v29Num(d.currentBalance)-reduction);d.modified=now;await v29Save('debts',V29.debts);closeSheet();render();
}

/* ---------- Savings Goals ---------- */
function v29GoalCurrent(g){return g.linked==='jar'?v29Jar():v29Num(g.current);}
function goalsV29(){
  const rows=V29.goals.map((g,i)=>{const cur=v29GoalCurrent(g),target=v29Num(g.target),p=v29Pct(cur,target),left=Math.max(0,target-cur);return '<div class="card v29-goal-card"><div class="row sp"><div><span class="v29-goal-emoji">'+esc(g.emoji||'🎯')+'</span><b>'+esc(g.name)+'</b></div><button class="icon-btn category-edit" onclick="v29GoalForm('+i+')">✎</button></div><div class="row sp" style="margin-top:12px"><div><span class="mut">Saved</span><div class="detail-total">'+eur(cur)+'</div></div>'+v29Ring(p,'complete',g.targetDate?new Date(g.targetDate+'T12:00:00').toLocaleDateString('en-GB',{month:'short',year:'numeric'}):'','var(--ok)')+'</div><div class="bar"><i style="width:'+p+'%;background:var(--ok)"></i></div><div class="row sp mut" style="margin-top:7px"><span>'+eur(left)+' remaining</span><span>'+esc(g.linked==='jar'?'Linked to Savings Jar':'Manual progress')+'</span></div>'+(g.linked!=='jar'?'<button class="btn sec" style="margin-top:12px" onclick="v29GoalContribute('+i+')">Update progress</button>':'')+'</div>';}).join('');
  return back('Savings Goals')+(rows||empty('🎯','No savings goals','Create a goal for an emergency fund, holiday, purchase or project.'))+'<button class="btn" onclick="v29GoalForm(-1)">New goal</button>';
}
function v29GoalForm(i){
  const g=V29.goals[i]||{id:uid('goal'),name:'',emoji:'🎯',target:'',current:0,targetDate:'',linked:'manual',notes:''};
  sheet('<h2>'+(i<0?'New savings goal':'Edit savings goal')+'</h2><div class="grid2"><div><label for="vge">Icon</label><input id="vge" value="'+esc(g.emoji||'🎯')+'"></div><div><label for="vgn">Name</label><input id="vgn" value="'+esc(g.name||'')+'"></div></div><label for="vgt">Target amount</label><input id="vgt" type="number" step="0.01" value="'+esc(g.target??'')+'"><label for="vgd">Target date</label><input id="vgd" type="date" value="'+esc(g.targetDate||'')+'"><label for="vgl">Progress source</label><select id="vgl"><option value="manual" '+(g.linked!=='jar'?'selected':'')+'>Manual goal balance</option><option value="jar" '+(g.linked==='jar'?'selected':'')+'>Link to Savings Jar</option></select><label for="vgc">Current saved (manual)</label><input id="vgc" type="number" step="0.01" value="'+esc(g.current??0)+'"><label for="vgnote">Notes</label><textarea id="vgnote">'+esc(g.notes||'')+'</textarea><p id="vgerr" class="up"></p><div class="btns">'+(i>=0?'<button class="btn del" onclick="v29DeleteGoal('+i+')">Delete</button>':'')+'<button class="btn" onclick="v29SaveGoal('+i+')">Save</button></div>');
}
async function v29SaveGoal(i){
  const name=$('#vgn').value.trim(),target=parseFloat($('#vgt').value);if(!name||!(target>0)){ $('#vgerr').textContent='Enter a name and target.';return;}
  const old=i>=0?V29.goals[i]:null,g={id:old?.id||uid('goal'),name,emoji:$('#vge').value.trim()||'🎯',target,current:Math.max(0,parseFloat($('#vgc').value)||0),targetDate:$('#vgd').value,linked:$('#vgl').value,notes:$('#vgnote').value.trim(),created:old?.created||new Date().toISOString(),modified:new Date().toISOString()};
  if(i>=0)V29.goals[i]=g;else V29.goals.push(g);await v29Save('goals',V29.goals);closeSheet();render();
}
async function v29DeleteGoal(i){if(!confirm('Delete this savings goal?'))return;V29.goals.splice(i,1);await v29Save('goals',V29.goals);closeSheet();render();}
function v29GoalContribute(i){const g=V29.goals[i];sheet('<h2>Update '+esc(g.name)+'</h2><label for="vgadd">Add to goal progress</label><input id="vgadd" class="amt-in" type="number" step="0.01"><p class="mut">This updates goal tracking only; it does not move cash between accounts.</p><button class="btn" onclick="v29ApplyGoalContribution('+i+')">Update</button>');}
async function v29ApplyGoalContribution(i){const v=parseFloat($('#vgadd').value);if(!(v>0))return;V29.goals[i].current=v29Num(V29.goals[i].current)+v;V29.goals[i].modified=new Date().toISOString();await v29Save('goals',V29.goals);closeSheet();render();}

/* ---------- Recurring bills and income ---------- */
function recurringV29(){
  const up=v29Upcoming(90);
  const rows=V29.recurring.map((r,i)=>{const next=v29RecurringNextDate(r);return '<div class="card v29-rec-card"><div class="row sp"><div><span class="tag '+(r.type==='income'?'ok':'wn')+'">'+esc(r.type||'expense')+'</span><h2>'+esc(r.name)+'</h2></div><button class="icon-btn category-edit" onclick="v29RecurringForm('+i+')">✎</button></div><div class="row sp"><div><span class="mut">Next</span><b>'+ (next?fd(next):'Paused') +'</b></div><div class="v29-rec-amt '+(r.type==='income'?'income-amt':'')+'">'+(r.type==='income'?'+':'-')+eur(r.amount)+'</div></div><div class="mut">'+esc(r.frequency||'monthly')+' · '+esc(fundLabel(r.fund||'card'))+'</div></div>';}).join('');
  return back('Recurring Bills & Income')+'<div class="card"><div class="row sp"><div><span class="mut">Next 30 days</span><div class="detail-total">'+eur(sum(up.filter(x=>x.type!=='income'&&x._next<=add(TODAY,30))))+'</div></div><div><span class="mut">Expected income</span><div class="detail-total income-amt">'+eur(sum(up.filter(x=>x.type==='income'&&x._next<=add(TODAY,30))))+'</div></div></div></div>'+ (rows||empty('⟳','No recurring items','Add regular bills, subscriptions, salary or other expected income.'))+'<button class="btn" onclick="v29RecurringForm(-1)">Add recurring item</button>';
}
function v29RecurringForm(i){
  const r=V29.recurring[i]||{id:uid('rec'),name:'',type:'expense',amount:'',category:'Subscriptions',fund:'card',frequency:'monthly',nextDate:TODAY,active:true,notes:''};
  sheet('<h2>'+(i<0?'Add recurring item':'Edit recurring item')+'</h2><label for="vrn">Name</label><input id="vrn" value="'+esc(r.name||'')+'" placeholder="e.g. Phone, Salary, Netflix"><div class="grid2"><div><label for="vrt">Type</label><select id="vrt"><option value="expense" '+(r.type!=='income'?'selected':'')+'>Expense</option><option value="income" '+(r.type==='income'?'selected':'')+'>Income</option></select></div><div><label for="vra">Amount</label><input id="vra" type="number" step="0.01" value="'+esc(r.amount??'')+'"></div></div><div class="grid2"><div><label for="vrf">Frequency</label><select id="vrf">'+['weekly','monthly','yearly'].map(x=>'<option '+(r.frequency===x?'selected':'')+'>'+x+'</option>').join('')+'</select></div><div><label for="vrdate">Next date</label><input id="vrdate" type="date" value="'+esc(r.nextDate||TODAY)+'"></div></div><label for="vrcat">Category</label><select id="vrcat">'+CATS.map(x=>'<option '+(r.category===x.name?'selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select><label for="vrfund">Account</label><select id="vrfund">'+v29FundKeys.map(x=>'<option value="'+x+'" '+(r.fund===x?'selected':'')+'>'+fundLabel(x)+'</option>').join('')+'</select><label class="check"><input id="vractive" type="checkbox" '+(r.active!==false?'checked':'')+'> Active</label><label for="vrnote">Notes</label><textarea id="vrnote">'+esc(r.notes||'')+'</textarea><p id="vrerr" class="up"></p><div class="btns">'+(i>=0?'<button class="btn del" onclick="v29DeleteRecurring('+i+')">Delete</button>':'')+'<button class="btn" onclick="v29SaveRecurring('+i+')">Save</button></div>');
}
async function v29SaveRecurring(i){
  const name=$('#vrn').value.trim(),amount=parseFloat($('#vra').value);if(!name||!(amount>0)){ $('#vrerr').textContent='Enter a name and amount.';return;}
  const old=i>=0?V29.recurring[i]:null,r={id:old?.id||uid('rec'),name,type:$('#vrt').value,amount,frequency:$('#vrf').value,nextDate:$('#vrdate').value||TODAY,category:$('#vrcat').value,fund:$('#vrfund').value,active:$('#vractive').checked,notes:$('#vrnote').value.trim(),created:old?.created||new Date().toISOString(),modified:new Date().toISOString()};
  if(i>=0)V29.recurring[i]=r;else V29.recurring.push(r);await v29Save('recurring',V29.recurring);closeSheet();render();
}
async function v29DeleteRecurring(i){if(!confirm('Delete this recurring item?'))return;V29.recurring.splice(i,1);await v29Save('recurring',V29.recurring);closeSheet();render();}

/* ---------- Watchlists ---------- */
function watchlistsV29(){
  const rows=V29.watchlists.map((w,i)=>{const s=v29WatchSummary(w),p=s.target?v29Pct(s.spent,s.target):0;return '<div class="card v29-watch-card"><div class="row sp"><div><span class="mut">'+esc(w.mode==='merchant'?'Merchant':'Category')+'</span><h2>'+esc(w.name)+'</h2></div><button class="icon-btn category-edit" onclick="v29WatchForm('+i+')">✎</button></div><div class="row sp"><div><span class="mut">This month</span><div class="detail-total">'+eur(s.spent)+'</div></div><div><span class="mut">Projected</span><b>'+eur(s.projected)+'</b></div></div>'+(s.target?'<div class="bar" style="margin-top:12px"><i style="width:'+Math.min(100,p)+'%;background:'+(p>100?'var(--bad)':'var(--acc)')+'"></i></div><div class="row sp mut" style="margin-top:6px"><span>Target '+eur(s.target)+'</span><span>'+Math.round(p)+'%</span></div>':'')+'<div class="row sp mut" style="margin-top:8px"><span>3-month average</span><b>'+eur(s.avg)+'</b></div><button class="detail-link" onclick="v29WatchDetail('+i+')">View monthly trend ›</button></div>';}).join('');
  return back('Watchlists')+(rows||empty('◉','No watchlists','Track a category or merchant you want to monitor closely.'))+'<button class="btn" onclick="v29WatchForm(-1)">Create watchlist</button>';
}
function v29WatchForm(i){
  const w=V29.watchlists[i]||{id:uid('watch'),name:'',mode:'category',value:'Groceries',target:''};
  sheet('<h2>'+(i<0?'Create watchlist':'Edit watchlist')+'</h2><label for="vwn">Name</label><input id="vwn" value="'+esc(w.name||'')+'"><label for="vwm">Track by</label><select id="vwm" onchange="v29WatchModeChanged()"><option value="category" '+(w.mode!=='merchant'?'selected':'')+'>Category</option><option value="merchant" '+(w.mode==='merchant'?'selected':'')+'>Merchant / Payee</option></select><div id="vwvalue"></div><label for="vwt">Monthly target (optional)</label><input id="vwt" type="number" step="0.01" value="'+esc(w.target??'')+'"><p id="vwerr" class="up"></p><div class="btns">'+(i>=0?'<button class="btn del" onclick="v29DeleteWatch('+i+')">Delete</button>':'')+'<button class="btn" onclick="v29SaveWatch('+i+')">Save</button></div>');
  window._v29WatchEdit={i,value:w.value};v29WatchModeChanged(w.value);
}
function v29WatchModeChanged(value){
  const mode=$('#vwm')?.value||'category', el=$('#vwvalue');if(!el)return;
  if(mode==='category')el.innerHTML='<label for="vwv">Category</label><select id="vwv">'+CATS.map(c=>'<option '+((value||window._v29WatchEdit?.value)===c.name?'selected':'')+'>'+esc(c.name)+'</option>').join('')+'</select>';
  else {const merchants=[...new Set(expenses(TX).map(t=>t.merchant).filter(Boolean))].sort();el.innerHTML='<label for="vwv">Merchant</label><input id="vwv" list="vwmList" value="'+esc(value||window._v29WatchEdit?.value||'')+'"><datalist id="vwmList">'+merchants.map(x=>'<option value="'+esc(x)+'">').join('')+'</datalist>';}
}
async function v29SaveWatch(i){
  const name=$('#vwn').value.trim(),value=$('#vwv').value.trim();if(!name||!value){$('#vwerr').textContent='Enter a name and value to track.';return;}
  const old=i>=0?V29.watchlists[i]:null,w={id:old?.id||uid('watch'),name,mode:$('#vwm').value,value,target:parseFloat($('#vwt').value)||0,created:old?.created||new Date().toISOString(),modified:new Date().toISOString()};
  if(i>=0)V29.watchlists[i]=w;else V29.watchlists.push(w);await v29Save('watchlists',V29.watchlists);closeSheet();render();
}
async function v29DeleteWatch(i){if(!confirm('Delete this watchlist?'))return;V29.watchlists.splice(i,1);await v29Save('watchlists',V29.watchlists);closeSheet();render();}
function v29WatchDetail(i){
  const w=V29.watchlists[i];if(!w)return;const keys=v29MonthKeys(12),match=t=>w.mode==='merchant'?String(t.merchant||'').toLowerCase().includes(String(w.value).toLowerCase()):t.category===w.value,vals=keys.map(k=>sum(expenses(inMonth(k)).filter(match))),avg=vals.slice(0,-1).length?sum(vals.slice(0,-1).map(v=>({amount:v})))/vals.slice(0,-1).length:0;
  sheet('<h2>'+esc(w.name)+'</h2><div class="card"><span class="mut">'+esc(w.mode)+' · '+esc(w.value)+'</span>'+v29SeriesChart(vals,keys.map(k=>monthName(k).slice(0,3)),{label:w.name})+'<div class="row sp"><span>Historical average</span><b>'+eur(avg)+'</b></div></div><div class="card"><h2>Current month transactions</h2>'+expenses(inMonth(TODAY.slice(0,7))).filter(match).map(txRow).join('')+'</div>',true);
}


/* ---------- statement imports: Bank + Revolut ---------- */
function importsV29(){
  return back('Statement Import')+
    '<div class="v29-import-hero"><span class="v29-eyebrow">LOCAL IMPORT</span><h2>Bring statements into Expense Vault</h2><p>Files are parsed on this device. Nothing is imported until you review the preview.</p></div>'+
    '<button class="choice" onclick="v29ChooseImport(\'bank\')"><span class="ico">🏦</span><span><b>Bank statement</b><br><span class="mut">CSV, XLS or XLSX · income/expense auto-detection</span></span></button>'+
    '<button class="choice" onclick="v29ChooseImport(\'revolut\')"><span class="ico">💠</span><span><b>Revolut statement</b><br><span class="mut">Recognises top-ups, transfers, card payments and cash withdrawals</span></span></button>'+
    '<div class="card"><h2>Import safety</h2><p class="mut">Likely duplicates are excluded automatically. Non-EUR rows require a conversion rate before import. Imported rows remain editable like any other transaction.</p></div>';
}
function v29ChooseImport(kind){
  const i=document.createElement('input');i.type='file';i.accept='.csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  i.onchange=()=>i.files?.[0]&&v29ReadImport(i.files[0],kind);i.click();
}
async function v29ReadImport(file,kind){
  try{
    sheet('<div style="text-align:center;padding:30px"><div class="spin"></div><h2>Reading statement…</h2><p class="mut">'+esc(file.name)+'</p></div>');
    let rows=[];
    if(/\.csv$/i.test(file.name)||file.type.includes('csv')||file.type.startsWith('text/')){
      rows=v29ParseCSV(await file.text());
    }else{
      await loadScript('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js','XLSX');
      const buf=await file.arrayBuffer(),wb=XLSX.read(buf,{type:'array',cellDates:false});
      rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{defval:'',raw:false});
    }
    if(!rows.length) throw new Error('No rows were found.');
    const preview=v29NormalizeImport(rows,kind);
    preview.fileName=file.name; V29.importPreview=preview; v29ImportPreview();
  }catch(e){toast('Import could not be read: '+(e.message||e));}
}
function v29ParseCSV(text){
  const rows=[];let row=[],cell='',q=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i],n=text[i+1];
    if(ch==='"'&&q&&n==='"'){cell+='"';i++;continue;}
    if(ch==='"'){q=!q;continue;}
    if(ch===','&&!q){row.push(cell);cell='';continue;}
    if((ch==='\n'||ch==='\r')&&!q){
      if(ch==='\r'&&n==='\n')i++;
      row.push(cell);cell='';
      if(row.some(x=>String(x).trim()!==''))rows.push(row);row=[];
      continue;
    }
    cell+=ch;
  }
  if(cell||row.length){row.push(cell);rows.push(row);}
  if(rows.length<2)return [];
  const headers=rows[0].map((x,i)=>String(x||('Column '+(i+1))).trim());
  return rows.slice(1).map(r=>Object.fromEntries(headers.map((h,i)=>[h,r[i]??''])));
}
const v29HeaderKey=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
function v29PickField(obj,names){
  const map=Object.fromEntries(Object.keys(obj).map(k=>[v29HeaderKey(k),k]));
  for(const n of names){const k=map[v29HeaderKey(n)];if(k!==undefined)return obj[k];}
  return '';
}
function v29ParseSigned(v){
  let s=String(v??'').trim().replace(/\s/g,'').replace(/[€£$฿]/g,'');
  if(!s)return NaN;
  if(s.includes(',')&&s.includes('.'))s=s.lastIndexOf(',')>s.lastIndexOf('.')?s.replace(/\./g,'').replace(',','.'):s.replace(/,/g,'');
  else s=s.replace(',','.');
  return Number(s);
}
function v29ImportDate(v){
  const s=String(v||'').trim(); if(!s)return '';
  let m=s.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);if(m)return safeDate(+m[1],+m[2],+m[3]);
  m=s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/);if(m)return safeDate(+((m[3].length===2?'20':'')+m[3]),+m[2],+m[1]);
  const d=new Date(s);return Number.isNaN(d.getTime())?'':localDateISO(d);
}
function v29ImportKey(x){
  return [x.date,String(x.description||'').toLowerCase().replace(/\s+/g,' '),Number(x.signed||0).toFixed(2),x.currency||'EUR',x.fund||''].join('|');
}
function v29ExistingImportKeys(){
  const set=new Set();
  for(const t of TX){
    const signed=t.type==='income'?v29Num(t.originalAmount||t.amount):t.type==='expense'?-v29Num(t.originalAmount||t.amount):0;
    set.add([t.date,String(t.merchant||'').toLowerCase().replace(/\s+/g,' '),signed.toFixed(2),t.originalCurrency||'EUR',fundOf(t)].join('|'));
  }
  return set;
}
function v29NormalizeImport(rows,kind){
  const out=[],currencies=new Set(),existing=v29ExistingImportKeys();
  for(const r of rows){
    let date,desc,signed,currency,typeRaw='',fee=0;
    if(kind==='revolut'){
      date=v29ImportDate(v29PickField(r,['Completed Date','Completed','Started Date','Date']));
      desc=String(v29PickField(r,['Description','Merchant','Recipient','Beneficiary'])||'Revolut transaction').trim();
      signed=v29ParseSigned(v29PickField(r,['Amount','Amount (EUR)','Value']));
      fee=Math.abs(v29ParseSigned(v29PickField(r,['Fee','Fees']))||0);
      currency=String(v29PickField(r,['Currency','Base currency'])||'EUR').trim().toUpperCase();
      typeRaw=String(v29PickField(r,['Type','Transaction Type','Product'])||'').trim();
    }else{
      date=v29ImportDate(v29PickField(r,['Date','Transaction Date','Booking Date','Value Date','Fecha']));
      desc=String(v29PickField(r,['Description','Merchant','Payee','Concept','Details','Memo','Concepto'])||'Bank transaction').trim();
      const amount=v29ParseSigned(v29PickField(r,['Amount','Transaction Amount','Importe','Value']));
      const debit=v29ParseSigned(v29PickField(r,['Debit','Withdrawal','Cargo']));
      const credit=v29ParseSigned(v29PickField(r,['Credit','Deposit','Abono']));
      signed=Number.isFinite(amount)?amount:Number.isFinite(debit)&&debit!==0?-Math.abs(debit):Number.isFinite(credit)?Math.abs(credit):NaN;
      currency=String(v29PickField(r,['Currency','Moneda'])||'EUR').trim().toUpperCase();
      typeRaw=String(v29PickField(r,['Type','Transaction Type','Tipo'])||'').trim();
    }
    if(!date||!Number.isFinite(signed)||signed===0)continue;
    const fund=kind==='revolut'?'revolut':'card', x={date,description:desc,signed,currency,typeRaw,fee,fund,kind};
    x.duplicate=existing.has(v29ImportKey(x));currencies.add(currency);out.push(x);
  }
  return {kind,rows:out,currencies:[...currencies],rates:Object.fromEntries([...currencies].map(c=>[c,c==='EUR'?1:'']))};
}
function v29ClassifyImported(x){
  const tr=String(x.typeRaw||'').toUpperCase(),d=String(x.description||'').toLowerCase(),a=x.signed;
  if(x.kind==='revolut'){
    if(/CASH.?WITHDRAW|ATM/.test(tr))return {type:'transfer',fromFund:'revolut',toFund:'cash',category:'Transfer'};
    if(/TOP.?UP|TOPUP/.test(tr)&&a>0)return {type:'transfer',fromFund:'card',toFund:'revolut',category:'Transfer'};
    if(/REFUND|REVERSAL|CASHBACK/.test(tr)&&a>0)return {type:'income',fund:'revolut',category:'Refund'};
    if(a>0&&/BANK.?TRANSFER|TRANSFER/.test(tr))return {type:'transfer',fromFund:'card',toFund:'revolut',category:'Transfer'};
    if(a<0)return {type:'expense',fund:'revolut',category:/thai|thailand|debt|loan/.test(d)?'Loans, Debt & Credit':categorizeReceipt(x.description,d)};
    return {type:'income',fund:'revolut',category:'Other Income'};
  }
  return a<0?{type:'expense',fund:x.fund,category:categorizeReceipt(x.description,d)}:{type:'income',fund:x.fund,category:'Other Income'};
}
function v29ImportPreview(){
  const p=V29.importPreview;if(!p)return;
  const nonEuro=p.currencies.filter(c=>c!=='EUR'), dup=p.rows.filter(x=>x.duplicate).length, ready=p.rows.filter(x=>!x.duplicate).length;
  const rates=nonEuro.length?'<div class="card"><h2>Currency conversion</h2><p class="mut">Enter how many EUR equal 1 unit of each currency.</p>'+nonEuro.map(c=>'<label for="v29rate_'+c+'">'+esc(c)+' → EUR</label><input id="v29rate_'+c+'" type="number" step="0.000001" value="'+esc(p.rates[c]||'')+'" onchange="V29.importPreview.rates[\''+c+'\']=this.value">').join('')+'</div>':'';
  const account=p.kind==='bank'?'<label for="v29importfund">Import into account</label><select id="v29importfund" onchange="V29.importPreview.rows.forEach(x=>x.fund=this.value)"><option value="card">Bank / Card</option><option value="revolut">Revolut</option><option value="cash">Cash</option></select>':'';
  sheet('<h2>'+esc(p.kind==='revolut'?'Revolut':'Bank')+' import preview</h2><div class="card"><b>'+esc(p.fileName||'Statement')+'</b><div class="mut">'+p.rows.length+' rows · '+ready+' ready · '+dup+' likely duplicates excluded</div>'+account+'</div>'+rates+
    '<div class="card v29-import-list">'+p.rows.slice(0,30).map(x=>{const cl=v29ClassifyImported(x);return '<div class="v29-import-row '+(x.duplicate?'dup':'')+'"><div class="grow"><b>'+esc(x.description)+'</b><span>'+fd(x.date)+' · '+esc(cl.type)+' · '+esc(x.currency)+'</span></div><b class="'+(x.signed>0?'income-amt':'')+'">'+(x.signed>0?'+':'')+Number(x.signed).toLocaleString('en-GB',{maximumFractionDigits:2})+'</b>'+(x.duplicate?'<em>duplicate</em>':'')+'</div>';}).join('')+'</div><p id="v29imperr" class="up"></p><button class="btn" onclick="v29CommitImport()">Import '+ready+' transactions</button>',true);
}
async function v29CommitImport(){
  const p=V29.importPreview;if(!p)return;
  for(const cur of p.currencies.filter(c=>c!=='EUR')){
    const el=document.getElementById('v29rate_'+cur),rate=parseFloat(el?.value||p.rates[cur]);if(!(rate>0)){document.getElementById('v29imperr').textContent='Enter a valid '+cur+' to EUR conversion rate.';return;}p.rates[cur]=rate;
  }
  const rows=p.rows.filter(x=>!x.duplicate);if(!rows.length){toast('Nothing new to import.');return;}
  if(p.kind==='bank'){const fund=document.getElementById('v29importfund')?.value||'card';rows.forEach(x=>x.fund=fund);}
  V29.suppressUndo=true;let count=0;
  try{
    for(const x of rows){
      const cl=v29ClassifyImported(x),rate=x.currency==='EUR'?1:v29Num(p.rates[x.currency]),eurAmount=Math.abs(x.signed)*rate,now=new Date().toISOString();
      let t;
      if(cl.type==='transfer'){
        t={id:uid('t'),type:'transfer',fromFund:cl.fromFund,toFund:cl.toFund,date:x.date,time:'',merchant:'Imported transfer',amount:eurAmount,category:'Transfer',subcategory:fundLabel(cl.fromFund)+' → '+fundLabel(cl.toFund),payment:'Transfer',fund:cl.fromFund,notes:'Imported from '+p.fileName,receiptId:null,ocrText:'',originalCurrency:x.currency,originalAmount:Math.abs(x.signed),exchangeRate:rate,importSource:p.kind,created:now,modified:now};
      }else if(cl.type==='expense'){
        t={id:uid('e'),type:'expense',date:x.date,time:'',merchant:x.description,amount:eurAmount,receiptTotal:eurAmount,taxTotal:0,personalTax:0,taxRates:[],receiptSubtotal:eurAmount,subtotal:eurAmount,category:cl.category||'Other',subcategory:'Imported statement',payment:cl.fund==='revolut'?'Revolut':'Bank Transfer',fund:cl.fund,notes:(x.fee?'Statement fee '+x.fee+' '+x.currency+'. ':'')+'Imported from '+p.fileName,receiptId:null,ocrText:'',originalCurrency:x.currency,originalAmount:Math.abs(x.signed),exchangeRate:rate,importSource:p.kind,created:now,modified:now};
      }else{
        t={id:uid('i'),type:'income',date:x.date,time:'',merchant:x.description,amount:eurAmount,category:cl.category||'Other Income',subcategory:'',payment:cl.fund==='revolut'?'Revolut':'Bank Transfer',fund:cl.fund,notes:'Imported from '+p.fileName,receiptId:null,ocrText:'',originalCurrency:x.currency,originalAmount:Math.abs(x.signed),exchangeRate:rate,importSource:p.kind,created:now,modified:now};
      }
      await V29_STORE_SAVE(t);count++;
    }
    await reloadData();V29.importPreview=null;closeSheet();render();toast(count+' statement transactions imported.');
  }finally{V29.suppressUndo=false;}
}


/* ---------- enhanced transaction detail for multi-currency ---------- */
const V29_TX_DETAIL = txDetail;
txDetail = function(id){
  V29_TX_DETAIL(id);
  const t=store.get(id); if(!t) return;
  const orig=v29OrigLabel(t);
  if(!orig) return;
  const pane=document.querySelector('#sheet .pane');if(!pane)return;
  const card=document.createElement('div');card.className='card v29-fx-detail';
  card.innerHTML='<div class="row sp"><span class="mut">Original amount</span><b>'+esc(orig)+'</b></div>'+
    (t.exchangeRate?'<div class="row sp detail-row"><span class="mut">Stored FX rate</span><b>'+Number(t.exchangeRate).toLocaleString('en-GB',{maximumFractionDigits:6})+'</b></div>':'');
  const btns=pane.querySelector('.btns');if(btns)btns.before(card);else pane.appendChild(card);
};

/* ---------- Month-end financial report ---------- */
function v29ReportMonthKey(){return S.per==='month'?monthKey(Math.min(0,Number(S.amo||0))):TODAY.slice(0,7);}
function reportV29(){
  const k=v29ReportMonthKey(),l=inMonth(k),ex=expenses(l),inc=incomes(l),out=expenseSum(l),income=incomeSum(l),net=income-out;
  const pk=shiftMonthKey(k,-1),prevOut=expenseSum(inMonth(pk)),prevInc=incomeSum(inMonth(pk));
  const top=byCat(ex).slice(0,6),largest=ex.slice().sort((a,b)=>b.amount-a.amount)[0],jar=savingsBalance(l);
  const debtPaid=sum(ex.filter(t=>t.category==='Loans, Debt & Credit'));
  const savingRate=income>0?(net/income*100):0;
  const accountBalances=v29FundKeys.map(f=>({f,v:fundBalance(f)}));
  const insights=v29ReportInsights(k);
  return back('Month-end Report')+
    '<div class="v29-report-cover"><span class="v29-eyebrow">MONTH-END REVIEW</span><h1>'+esc(monthName(k))+'</h1><p>Income, spending, savings, debt and account position in one report.</p></div>'+
    '<div class="grid2"><div class="card stat"><span class="mut">Income</span><b class="income-amt">'+eur(income)+'</b><small>'+v29ChangeText(income,prevInc)+'</small></div><div class="card stat"><span class="mut">Expenses</span><b>'+eur(out)+'</b><small>'+v29ChangeText(out,prevOut)+'</small></div><div class="card stat"><span class="mut">Net result</span><b class="'+(net>=0?'income-amt':'up')+'">'+(net>=0?'+':'')+eur(net)+'</b></div><div class="card stat"><span class="mut">Savings rate</span><b>'+savingRate.toFixed(1)+'%</b></div></div>'+
    '<div class="card"><h2>Income vs spending</h2>'+v29StackedMonthChart(v29MonthKeys(6,k))+'</div>'+
    '<div class="card"><div class="row sp"><h2>Category breakdown</h2><button class="detail-link" onclick="categoryBreakdown(\''+k+'\')">Transactions ›</button></div>'+ (top.length?v29Treemap(top,k):'<p class="mut">No spending.</p>')+'</div>'+
    '<div class="grid2"><div class="card stat"><span class="mut">Debt paid</span><b>'+eur(debtPaid)+'</b></div><div class="card stat"><span class="mut">Savings Jar change</span><b class="'+(jar>=0?'income-amt':'up')+'">'+(jar>=0?'+':'')+eur(jar)+'</b></div><div class="card stat"><span class="mut">Largest expense</span><b>'+(largest?eur(largest.amount):'—')+'</b></div><div class="card stat"><span class="mut">Transactions</span><b>'+l.length+'</b></div></div>'+
    '<div class="card"><h2>Current account position</h2>'+accountBalances.map(x=>'<button class="row sp v29-report-account" onclick="fundActivity(\''+x.f+'\')"><span>'+esc(fundLabel(x.f))+'</span><b>'+eur(x.v)+'</b></button>').join('')+'<div class="row sp v29-report-account"><span>Savings Jar</span><b>'+eur(v29Jar())+'</b></div><div class="row sp v29-report-account"><span>Tracked debt</span><b class="up">'+eur(v29DebtTotal())+'</b></div><div class="row sp v29-report-account"><span>Net worth</span><b>'+eur(v29NetWorth())+'</b></div></div>'+
    '<div class="card"><h2>What changed?</h2>'+insights.map(x=>'<div class="v29-report-insight"><span>'+x.icon+'</span><div><b>'+esc(x.title)+'</b><p>'+esc(x.text)+'</p></div></div>').join('')+'</div>'+
    '<div class="btns"><button class="btn" onclick="v29ExportReportMonth(\''+k+'\')">Export report</button><button class="btn sec" onclick="go(\'analytics\')">Open Analytics</button></div>';
}
function v29ChangeText(now,prev){if(!(prev>0))return 'No prior comparison';const p=(now-prev)/prev*100;return (p>=0?'↑ ':'↓ ')+Math.abs(p).toFixed(1)+'% vs previous month';}
function v29ReportInsights(k){
  const pk=shiftMonthKey(k,-1),cur=Object.fromEntries(byCat(expenses(inMonth(k)))),prev=Object.fromEntries(byCat(expenses(inMonth(pk))));
  const names=[...new Set([...Object.keys(cur),...Object.keys(prev)])];
  const change=names.map(n=>({n,d:(cur[n]||0)-(prev[n]||0)})).sort((a,b)=>Math.abs(b.d)-Math.abs(a.d)).slice(0,3);
  const out=change.map(x=>({icon:x.d>=0?'↗':'↘',title:x.n,text:(x.d>=0?'+':'-')+eur(Math.abs(x.d))+' compared with '+monthName(pk)}));
  const debt=sum(expenses(inMonth(k)).filter(t=>t.category==='Loans, Debt & Credit'));if(debt)out.push({icon:'◫',title:'Debt repayment',text:eur(debt)+' paid toward debt during the month'});
  return out.length?out:[{icon:'◎',title:'Stable month',text:'More history will make month-to-month insights richer.'}];
}
function v29Treemap(entries,key){
  const total=entries.reduce((a,[,v])=>a+v,0)||1;
  return '<div class="v29-treemap">'+entries.map(([n,v],i)=>'<button style="--w:'+Math.max(28,v/total*100)+';--c:'+cat(n).color+'" onclick="drillCategory(\''+jsarg(n)+'\',\''+key+'\')"><span>'+cat(n).icon+' '+esc(n)+'</span><b>'+eur(v)+'</b><small>'+(v/total*100).toFixed(0)+'%</small></button>').join('')+'</div>';
}
function v29ExportReportMonth(key){
  S.per='month';S.amo=monthOffsetForKey(key);analysisExportMenu();
}

/* ---------- enhanced Analytics layer ---------- */
const V29_ANALYTICS_BASE = analytics;
analytics = function(){
  const base=V29_ANALYTICS_BASE(), key=S.per==='month'?monthKey(Math.min(0,Number(S.amo||0))):TODAY.slice(0,7);
  const keys=v29MonthKeys(6,key),income=keys.map(k=>incomeSum(inMonth(k))),spend=keys.map(k=>expenseSum(inMonth(k))),net=keys.map((k,i)=>income[i]-spend[i]);
  const top='<div class="v29-analytics-visual"><div class="row sp"><div><span class="v29-eyebrow">INTERACTIVE VIEW</span><h2>Financial trajectory</h2></div><button class="v29-report-button" onclick="go(\'report\')">Month-end report</button></div>'+
    '<div class="v29-chart-tabs"><span class="income-dot"></span> Income <span class="expense-dot"></span> Spending</div>'+
    '<div class="v29-dual-chart">'+v29SeriesChart(income,keys.map(k=>monthName(k).slice(0,3)),{label:'Income trend',color:'var(--ok)',action:"v29AnalyticsDrill('{i}','income')"})+
    v29SeriesChart(spend,keys.map(k=>monthName(k).slice(0,3)),{label:'Spending trend',color:'var(--bad)',action:"v29AnalyticsDrill('{i}','expense')"})+'</div>'+
    '<div class="v29-net-strip">'+keys.map((k,i)=>'<button onclick="drillMonth(\'all\',\''+k+'\',\''+jsarg(monthName(k))+'\')"><span>'+monthName(k).slice(0,3)+'</span><b class="'+(net[i]>=0?'income-amt':'up')+'">'+(net[i]>=0?'+':'')+eur(net[i])+'</b></button>').join('')+'</div>'+
    '<div class="card"><h2>Selected month heatmap</h2>'+v29Heatmap(key)+'</div></div>';
  return top+'<div class="v29-legacy-analytics">'+base+'</div>';
};
function v29AnalyticsDrill(i,type){
  const key=S.per==='month'?monthKey(Math.min(0,Number(S.amo||0))):TODAY.slice(0,7),keys=v29MonthKeys(6,key),k=keys[Number(i)];if(k)drillMonth(type,k,(type==='income'?'Income':'Spending')+' · '+monthName(k));
}


/* ---------- v29 navigation + settings integration ---------- */
const V29_MORE_BASE = more;
more = function(){
  const planning=[
    ['networth','◈','Net Worth'],
    ['debts','◫','Debt Centre'],
    ['goals','◎','Savings Goals'],
    ['recurring','⟳','Bills & Recurring'],
    ['watchlists','◉','Watchlists'],
    ['imports','⇩','Statement Import'],
    ['report','▥','Month-end Report']
  ];
  const manage=[
    ['budgets','🎯','Budgets'],['receipts','🧾','Receipts'],['cats','🏷️','Categories'],
    ['backup','💾','Export & Backup'],['settings','⚙️','Settings'],['profile','👤','Profile']
  ];
  return '<div class="v29-topbar"><div><span class="v29-eyebrow">TOOLS & PLANNING</span><h1>More</h1></div></div>'+
    (deferredInstallPrompt?'<button class="btn install-btn" onclick="installApp()">Install Expense Vault</button>':'')+
    '<div class="v29-more-section"><h2>Financial planning</h2><div class="v29-more-grid">'+planning.map(([k,i,n])=>'<button onclick="go(\''+k+'\')"><span>'+i+'</span><b>'+n+'</b><small>Open ›</small></button>').join('')+'</div></div>'+
    '<div class="card"><h2>Manage app</h2>'+manage.map(([k,i,n])=>'<button class="item" onclick="go(\''+k+'\')"><span class="ico" style="background:var(--acc2)">'+i+'</span><b class="grow">'+n+'</b>›</button>').join('')+'</div>';
};
const V29_SETTINGS_BASE = settings;
settings = function(){
  return V29_SETTINGS_BASE()+
    '<div class="card"><h2>Security</h2><button class="item" onclick="go(\'security\')"><span class="ico" style="background:var(--acc2)">🔐</span><div class="grow"><b>App lock</b><div class="mut">'+(V29.security.pinEnabled||V29.security.credentialId?'Protection configured':'Set PIN or device authentication')+'</div></div>›</button></div>'+
    '<div class="card"><h2>Advanced finance</h2><button class="item" onclick="go(\'imports\')"><b class="grow">Statement import</b>›</button><button class="item" onclick="go(\'networth\')"><b class="grow">Net worth & accounts</b>›</button><button class="item" onclick="go(\'debts\')"><b class="grow">Debt tracking</b>›</button><p class="mut">Multi-currency fields are available inside income and expense forms. EUR remains the reporting/base currency.</p></div>';
};

const V29_SUBS = new Set([...SUBS,'networth','debts','goals','recurring','watchlists','imports','report','security']);
render = function(){
  const theme=S.theme==='system'?(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):S.theme;
  document.documentElement.dataset.theme=theme;
  document.documentElement.dataset.v29='true';
  const on=V29_SUBS.has(S.v)?'more':S.v;
  const viewFn={
    home,tx:txView,analytics,more,accounts,budgets,receipts,cats,backup,settings,profile,
    networth:networthV29,debts:debtsV29,goals:goalsV29,recurring:recurringV29,
    watchlists:watchlistsV29,imports:importsV29,report:reportV29,security:securityV29
  }[S.v]||home;
  $('#app').innerHTML='<main id="main">'+viewFn()+'</main><nav aria-label="Main">'+NAV.map(([k,i,l])=>k==='add'
    ?'<button class="fab" aria-label="Add transaction" onclick="addChoose()">'+i+'</button>'
    :'<button class="'+(on===k?'on':'')+'" aria-current="'+(on===k?'page':'false')+'" onclick="go(\''+k+'\')"><span aria-hidden="true">'+i+'</span>'+l+'</button>').join('')+'</nav>';
};

async function v29Init(){
  try{
    await DB.open();
    await reloadData();
    await v29LoadMeta();
    V29.ready=true;
    render();
    if(V29.security.pinEnabled||V29.security.credentialId) v29ShowLock();
  }catch(e){
    console.error('v29 initialization failed',e);
  }
}
setTimeout(v29Init,0);
