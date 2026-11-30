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
const v29DebtTotal = () => V29.debts.reduce((n,d)=>n+v29Num(d.currentBalance),0);
const v29Assets = () => v29TotalAvailable()+v29Jar()+ACCOUNTS.reduce((n,a)=>n+v29Num(a.balance),0);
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
    (V29.security.credentialId?'<span class="tag ok">Configured</span>':'<button class="btn sec" onclick="v29SetupBiometric()">Set up device authentication</button>')+
    '</div>';
}
