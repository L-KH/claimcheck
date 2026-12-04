import { getAddress, hexlify, randomBytes, keccak256, formatUnits, toQuantity } from 'ethers';
import { checkQuote, checkResult } from '../shared/protocol.mjs';
import { discoverWallets, installedWallets } from './wallets.js';

const $ = id => document.getElementById(id);
const pages = ['lab','archive','verify','integration'];
const model = { market:null, buyer:null, wallet:null, external:false, order:null, busy:false };
const short = (s,n=6) => s ? s.slice(0,n+2) + '…' + s.slice(-4) : '—';
const stampTime = t => new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
const quantity = () => formatUnits(model.market.price,model.market.decimals) + ' ' + model.market.symbol;
let feedbackTimer;
function notify(text) {
  $('feedback').textContent = text; clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => { $('feedback').textContent=''; },7800);
}
function elem(tag,text,cls) { const e=document.createElement(tag); if(text!=null)e.textContent=text; if(cls)e.className=cls; return e; }
function marketKey() { return 'claimcheck/v1/' + model.market.chainId + '/' + model.market.registry.toLowerCase() + '/'; }
function listOrders() {
  const prefix=marketKey()+'order/';
  return Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(k=>{
    try {return JSON.parse(localStorage.getItem(k));} catch{return null;}
  }).filter(v=>v?.id && v?.key).sort((a,b)=>b.created-a.created);
}
function save() {
  if(!model.order)return;
  localStorage.setItem(marketKey()+'order/'+model.order.id,JSON.stringify(model.order));
  localStorage.setItem(marketKey()+'active',model.order.id);
}
function note(text) {
  if(!model.order)return;
  model.order.events.push({time:Date.now(),text});
  model.order.events=model.order.events.slice(-30);save();render();
}
async function api(path, {method='GET',body,key}={}) {
  const headers={}; if(body!==undefined)headers['Content-Type']='application/json'; if(key)headers.Authorization='Bearer '+key;
  const res=await fetch(path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(30000)});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error || 'Request failed ('+res.status+').');
  return data;
}
function orderPath(op='') {return '/api/orders/'+model.order.id+(op?'/'+op:'');}
async function reserve() {
  if(!model.order){
    if(!model.buyer)throw new Error('Choose an Agent ID wallet first.');
    const order={id:hexlify(randomBytes(32)),key:hexlify(randomBytes(32)),buyer:model.buyer,external:model.external,created:Date.now(),stage:'new',events:[],reads:0};
    model.order=order;
    try{save();}catch(e){model.order=null;throw new Error('Allow browser storage so the private pass can be saved before payment.');}
    note('Order ID and private recovery key saved on this browser.');
  }
  const o=model.order;
  if(!o.quote){
    const q=await api(orderPath(),{method:'PUT',body:{buyer:o.buyer,claimHash:keccak256(o.key)}});
    checkQuote(q,model.market,o.id,o.buyer,o.key);
    o.quote=q;o.stage='prepared';note('Agent ID checked. Original response committed.');
  }
  return o;
}
function acceptResult(r) {
  const o=model.order, p=r.receipt;
  checkResult(p,model.market,o.id,o.buyer,o.key,o.quote.resultHash);
  o.proof=p;o.chainStatus=r.state;o.paidBlock=r.paidBlock;o.txHash=r.txHash ?? o.txHash;o.stage='delivered';save();
}
async function simulate(){
  const o=await reserve();if(o.attempted)return recover();
  const drop=document.querySelector('input[name=fault]:checked').value==='drop';
  o.stage='submitted';o.attempted=true;note('Submitted exact local token allowance and settlement.');
  try{
    const r=await api(orderPath('demo-pay'),{method:'POST',body:{dropResponse:drop},key:o.key});
    acceptResult(r);note('Original API response delivered and its digest checked.');
  }catch(err){
    o.stage='uncertain';note('No verified response reached the client. Order and key retained.');
    if(!drop || !(err instanceof TypeError)) notify(err.message+' Check settlement before another action.');
  }
}
async function recover(){
  const o=await reserve();
  const result=await api(orderPath('result'),{key:o.key});
  if(result.state==='waiting'){o.chainStatus='waiting';note('No settlement in the confirmed chain view at block '+result.checkedBlock+'.');return;}
  acceptResult(result);o.reads++;note('Recovered the original bytes. No wallet transaction requested.');save();
}
async function inspect(){
  const o=await reserve();
  const s=await api(orderPath('status'),{key:o.key});
  o.chainStatus=s.state;o.paidBlock=s.paidBlock;o.txHash=s.txHash??o.txHash;
  if(s.state==='settled' && !o.proof)o.stage='uncertain';
  note(s.state==='settled'?'Ledger confirms settlement in block '+s.paidBlock+'.':'No confirmed settlement yet. Order preserved.');
}
async function selectBuyer(address,external){
  const wallet=await api('/api/wallet?address='+encodeURIComponent(getAddress(address)));
  if(!wallet.holder)throw new Error('This wallet does not hold an Agent ID.');
  if(model.order && model.order.buyer!==wallet.buyer)throw new Error('Open a new order before switching Agent ID wallets.');
  model.buyer=wallet.buyer;model.external=external;if(model.order){model.order.external=external;save();}render();
}
async function currentWallet(){
  const wallet=model.wallet?.provider;
  if(!wallet || model.wallet.account!==model.buyer)throw new Error('Choose Connect wallet and select the wallet that owns this order.');
  const network=await wallet.request({method:'eth_chainId'});
  if(BigInt(network)!==BigInt(model.market.chainId))throw new Error('Select BNB Smart Chain (chain 56) in '+model.wallet.name+' before reviewing payment.');
  return wallet;
}
function showWalletChoices(){
  const choices=installedWallets();
  const buttons=choices.map(choice=>{
    const button=elem('button',choice.name,'outline');
    button.type='button';
    button.onclick=()=>run(()=>connectWallet(choice));
    return button;
  });
  $('wallet-list').replaceChildren(...buttons);
  $('wallet-instruction').textContent=choices.length?'Choose the installed wallet whose address you want to share.':'No browser wallet was detected. You can test recovery without a wallet.';
}
async function connectWallet(choice){
  $('wallet-status').textContent='Waiting for '+choice.name+'…';
  try{
    const accounts=await choice.provider.request({method:'eth_requestAccounts'});
    if(!Array.isArray(accounts)||!accounts.length)throw new Error('The wallet did not share an address.');
    await selectBuyer(accounts[0],false);
    model.wallet={...choice,account:getAddress(accounts[0])};
    $('wallet-status').textContent='Agent ID confirmed for '+short(accounts[0])+'.';
    $('wallet-picker').hidden=true;
  }catch(error){
    const message=Number(error?.code)===4001?'Connection cancelled. No payment was requested.':
      Number(error?.code)===-32002?'A request is already open in '+choice.name+'.':error?.message||'The wallet connection could not be confirmed.';
    $('wallet-status').textContent=message;
  }
}
async function liveAction(){
  const o=await reserve();
  if(o.attempted || o.proof || o.chainStatus==='settled')return recover();
  checkQuote(o.quote,model.market,o.id,o.buyer,o.key);
  if(model.external){o.attempted=true;o.stage='external';$('external-txs').open=true;note('Transaction previews ready. Confirm each operation in the Binance App.');return;}
  const wallet=await currentWallet();
  const accounts=await wallet.request({method:'eth_accounts'});
  if(!accounts.some(a=>getAddress(a)===o.buyer))throw new Error('Reconnect the Agent ID wallet that owns this order.');
  const status=await api(orderPath('status'),{key:o.key});
  if(status.state==='settled')return recover();
  const send=({to,data,value})=>wallet.request({method:'eth_sendTransaction',params:[{
    chainId:toQuantity(model.market.chainId),from:o.buyer,to,data,value
  }]});
  const {allowance}=await api('/api/wallet?address='+o.buyer);
  if(BigInt(allowance)<BigInt(model.market.price)){
    if(o.approvalPending && o.approvalTx){
      const receipt=await wallet.request({method:'eth_getTransactionReceipt',params:[o.approvalTx]});
      if(receipt && BigInt(receipt.status)===0n){o.approvalPending=false;o.approvalTx=null;note('Token approval reverted. Review it again to authorize the exact amount.');}
      else note('Exact allowance is still pending. Recheck the same approval.');
      return;
    }
    o.approvalPending=true;save();
    try{o.approvalTx=await send(o.quote.approve);note('Exact token approval submitted. Click again to check allowance.');}
    catch(e){o.approvalPending=false;save();throw e;}
    return;
  }
  if(!o.reviewed){o.reviewed=true;note('Allowance confirmed. Review the merchant and price, then confirm payment.');return;}
  o.attempted=true;o.stage='submitted';note('Requesting wallet confirmation for this order.');
  try{o.txHash=await send(o.quote.settle);note('Settlement submitted. Use read-only recovery to check finality.');}
  catch(e){if(e.code===4001){o.attempted=false;o.stage='prepared';note('Wallet confirmation was declined.');}
    else{o.stage='uncertain';note('Wallet returned an uncertain outcome. This order was retained.');}throw e;}
}
function startNew(){
  model.order=null;localStorage.removeItem(marketKey()+'active');render();location.hash='lab';
}
async function reviewSame(){
  const o=model.order;
  const s=await api(orderPath('status'),{key:o.key});
  if(s.state==='settled')return recover();
  o.attempted=false;o.reviewed=false;o.stage='prepared';o.chainStatus=s.state;
  note('Reopened the same order. An earlier submission may still settle. Another submission can cost gas.');
}
function download(name,obj) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));
  const a=elem('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function exportPass() {
  const o=model.order;
  download('claimcheck-private-'+o.id.slice(2,10)+'.json',{schema:'claimcheck/pass-v1',chainId:model.market.chainId,registry:model.market.registry,orderId:o.id,buyer:o.buyer,resultHash:o.quote.resultHash,key:o.key});
  notify('Private pass saved. Anyone with this file can retrieve this result.');
}
async function restore(file){
  const p=await readFile(file);
  if(p.schema!=='claimcheck/pass-v1'||p.chainId!==model.market.chainId||p.registry!==model.market.registry||
    !/^0x[0-9a-f]{64}$/i.test(p.orderId)||!/^0x[0-9a-f]{64}$/i.test(p.key))throw new Error('Choose a private pass from this deployment.');
  const req=await api('/api/orders/'+p.orderId+'/status',{key:p.key});
  checkQuote(req.order,model.market,p.orderId,p.buyer,p.key);
  if(req.order.buyer!==p.buyer||req.order.claimHash!==keccak256(p.key)||(p.resultHash!==undefined&&p.resultHash!==req.order.resultHash))throw new Error('Pass identity or reserved digest does not match.');
  const existing=listOrders().find(o=>o.id===p.orderId);
  model.order=existing??{id:p.orderId,key:p.key,buyer:p.buyer,created:Date.parse(req.order.createdAt),events:[],reads:0};
  Object.assign(model.order,{quote:req.order,chainStatus:req.state,paidBlock:req.paidBlock,txHash:req.txHash??existing?.txHash,stage:existing?.proof?'delivered':'uncertain',attempted:true});
  model.buyer=p.buyer;model.external=model.order.external??false;note('Private recovery pass restored.');location.hash='lab';
}
async function readFile(file){
  if(!file||file.size>96*1024)throw new Error('Choose a JSON file below 96 KB.');
  return JSON.parse(await file.text());
}
async function run(fn){
  if(model.busy)return;
  model.busy=true;render();
  try{await fn();}catch(e){notify(e.message||'The operation could not be confirmed.');}
  finally{model.busy=false;render();}
}
function currentPage(){const id=location.hash.slice(1);return pages.includes(id)?id:'lab';}
function render(){
  const page=currentPage();
  for(const p of pages)$(p).hidden=p!==page;
  for(const a of document.querySelectorAll('nav a')){if(a.hash==='#'+page)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');}
  if(!model.market)return;
  const m=model.market, o=model.order, demo=m.mode==='demo', settled=!!o?.proof || o?.chainStatus==='settled';
  const attempted=!!o?.attempted;
  const state=o?.proof?'Delivered':settled?'Settled':attempted?'Check receipt':o?.quote?'Reserved':'Standby';
  $('network-label').textContent=demo?'Local EVM':'BSC mainnet';
  $('footer-network').textContent=(demo?'Local EVM':'BNB Smart Chain')+'  /  '+m.chainId;
  $('endpoint-name').textContent='GET '+m.resource;
  $('holder').textContent=demo?'Local Agent ID holder':model.buyer?'Agent ID holder':'Connect Agent ID';
  $('holder-detail').textContent=short(model.buyer);
  $('wallet-panel').hidden=demo;
  $('wallet-price').textContent=quantity();
  $('connect').disabled=model.busy;
  $('connect').textContent=model.wallet&&model.wallet.account===model.buyer&&!model.external?'Connected · '+model.wallet.name:'Connect wallet';
  $('connect').setAttribute('aria-expanded',String(!$('wallet-picker').hidden));
  $('use-address').disabled=model.busy;
  for(const button of $('wallet-list').children)button.disabled=model.busy;
  $('route-badge').textContent=state;
  $('order-state').textContent=o?.quote?'Reserved':'Ready';
  $('ledger-state').textContent=settled?'Confirmed':attempted?'Unconfirmed':'Waiting';
  $('delivery-state').textContent=o?.proof?(o.reads?'Recovered':'Delivered'):attempted?'Unconfirmed':'Waiting';
  $('node-order').className='node'+(o?.quote?' done':'');
  $('node-ledger').className='node'+(settled?' done':attempted?' warn':'');
  $('node-delivery').className='node'+(o?.proof?' done':attempted?' warn':'');
  $('action-title').textContent=o?.proof?'Response available':attempted?'Recover this order':demo?'Run a recovery drill':'Prepare a paid order';
  $('action-help').textContent=o?.proof?'The response matches the digest reserved before payment.':attempted?'Check the ledger and retrieve the original response using your saved pass.':demo?'Purchase '+m.service.toLowerCase()+' with local test tokens.':'Review the quote and confirm wallet actions on BSC.';
  $('price-label').textContent=quantity();
  $('fault-options').hidden=!demo||attempted;
  const primaryLabel=o?.proof?'Recover again':attempted?'Recover result':demo?'Run payment':!o?.quote?'Prepare order':model.external?'Show agent previews':o.reviewed?'Confirm payment':o.approvalPending?'Check allowance':'Review payment';
  $('primary').textContent=model.busy?'Working…':primaryLabel+'  →';$('primary').disabled=model.busy||!model.buyer;
  $('reserve-pass').hidden=!!o?.quote||!model.buyer;$('reserve-pass').disabled=model.busy;
  $('secondary').hidden=!attempted;$('secondary').disabled=model.busy;
  $('next-order').hidden=!o||(!o.proof&&(attempted||o.approvalPending));$('next-order').disabled=model.busy;
  $('review-same').hidden=!(attempted&&!settled&&o.chainStatus==='waiting');$('review-same').disabled=model.busy;
  $('external-txs').hidden=demo||!model.external||!o?.quote;
  if(!demo && model.external && o?.quote){
    const line=t=>'baw contract-call preview --binanceChainId 56 --from '+o.buyer+' --to '+t.to+' --value 0 --inputData '+t.data+' --json';
    $('tx-previews').textContent='baw wallet settings --json\n\n# 1. Approve exactly '+quantity()+' for '+m.registry+'\n'+line(o.quote.approve)+'\n\n# 2. Pay the merchant '+m.merchant+'\n'+line(o.quote.settle);
  }
  $('r-order').textContent=short(o?.id);$('r-chain').textContent=demo?'Local EVM · 31337':'BSC · 56';
  $('r-block').textContent=o?.paidBlock?'#'+o.paidBlock:'—';
  const explorer=$('explorer-link');explorer.hidden=demo||!settled;
  if(!explorer.hidden){
    const tx=typeof o.txHash==='string' && /^0x[\da-f]{64}$/i.test(o.txHash);
    explorer.href='https://bscscan.com/'+(tx?'tx/'+o.txHash:'block/'+o.paidBlock);
    explorer.textContent=tx?'View transaction on BscScan ↗':'View paid block on BscScan ↗';
  }
  $('receipt-state').textContent=o?.proof?'Byte-for-byte match':settled?'On-chain settlement':attempted?'Awaiting confirmation':o?.quote?'Order reserved':'Awaiting order';
  $('receipt-state').className='stamp'+(settled?' ok':'');
  $('r-amount').textContent=settled?quantity():attempted?'Unconfirmed':'0 '+m.symbol;
  $('r-payments').textContent=settled?'1':attempted?'Unconfirmed':o?.chainStatus==='waiting'?'0':'—';
  $('r-reads').textContent=o?String(o.reads??0):'—';$('fingerprints').hidden=!o?.quote;
  const recoveredDigest=o?.proof?keccak256(new TextEncoder().encode(o.proof.resultBody)):null;
  $('r-commit').textContent=short(o?.quote?.resultHash,9);$('r-commit').title=o?.quote?.resultHash??'';
  $('r-received').textContent=short(recoveredDigest,9);$('r-received').title=recoveredDigest??'';
  $('r-code').textContent=o?.id?'CC / '+o.id.slice(2,14).toUpperCase():'NO RECEIPT YET';
  if($('barcode').dataset.order!==(o?.id??'')){
    $('barcode').replaceChildren(...[...(o?.id.slice(2,42)??'')].map(x=>elem('i',null,'b'+(parseInt(x,16)%4))));
    $('barcode').dataset.order=o?.id??'';
  }
  $('save-pass').hidden=!o?.quote;$('result-panel').hidden=!o?.proof;
  if(o?.proof){$('result-panel').querySelector('h2').textContent=(o.reads?'Recovered ':'Delivered ')+m.service.toLowerCase();$('result-bytes').textContent=o.proof.resultBody;$('digest-detail').textContent='Keccak-256  '+o.proof.resultHash;}
  const events=o?.events??[];$('activity-count').textContent=events.length+' event'+(events.length===1?'':'s');
  const items=[...events].reverse().map(ev=>{const li=elem('li');li.append(elem('time',stampTime(ev.time)),document.createTextNode(ev.text));return li;});
  $('activity-list').replaceChildren(...(items.length?items:[elem('li','Your order activity will appear here.','empty')]));
  if(page==='archive'){
    const rows=listOrders().map(item=>{
      const row=elem('div',null,'archive-row'), info=elem('div');
      info.append(elem('strong',m.service+' · '+short(item.id)),elem('small',new Date(item.created).toLocaleString()+'  /  '+(item.proof?'Delivered':'Open order')));
      const b=elem('button','Open order','outline');b.disabled=model.busy;b.onclick=()=>{model.order=item;model.buyer=item.buyer;model.external=item.external??false;save();location.hash='lab';render();};row.append(info,b);return row;
    });$('archive-list').replaceChildren(...(rows.length?rows:[elem('p','No orders saved in this browser. Run a payment in the recovery lab or restore a private pass.')]));
  }
  if(page==='integration'){
    const rows=[['Network',demo?'Local EVM · 31337':'BSC mainnet · 56'],['Agent ID registry',m.agentIdContract],['Receipt contract',m.registry],['Merchant',m.merchant],['Payment token',m.token],['Order price',quantity()]];
    $('deployment').replaceChildren(...rows.map(([k,v])=>{const el=elem('div');el.append(elem('dt',k),elem('dd',v));return el;}));
  }
}
$('primary').onclick=()=>run(async()=>{
  if(model.order?.attempted||model.order?.proof)return recover();
  if(model.market.mode==='demo')return simulate();
  if(!model.order?.quote){await reserve();return;}
  return liveAction();
});
$('secondary').onclick=()=>run(inspect);$('review-same').onclick=()=>run(reviewSame);$('next-order').onclick=startNew;$('save-pass').onclick=exportPass;
$('reserve-pass').onclick=()=>run(async()=>{await reserve();exportPass();});
$('export-result').onclick=()=>download('claimcheck-receipt-'+model.order.id.slice(2,10)+'.json',model.order.proof);
$('connect').onclick=()=>{
  const picker=$('wallet-picker');
  picker.hidden=!picker.hidden;
  $('connect').setAttribute('aria-expanded',String(!picker.hidden));
  if(!picker.hidden){
    $('wallet-status').textContent='';
    discoverWallets(showWalletChoices);
    showWalletChoices();
  }
};
$('use-address').onclick=()=>run(async()=>{
  await selectBuyer($('agent-address').value.trim(),true);
  model.wallet=null;
  $('wallet-picker').hidden=true;
});
$('copy-previews').onclick=()=>run(async()=>{await navigator.clipboard.writeText($('tx-previews').textContent);notify('Transaction previews copied.');});
$('restore-file').onchange=e=>run(async()=>{try{await restore(e.target.files[0]);}finally{e.target.value='';}});
$('proof-file').onchange=e=>run(async()=>{try{$('proof').value=JSON.stringify(await readFile(e.target.files[0]),null,2);$('proof-verdict').textContent='';}finally{e.target.value='';}});
$('proof').oninput=()=>{$('proof-verdict').textContent='';};
$('verify-button').onclick=()=>run(async()=>{
  const el=$('proof-verdict');el.textContent='';el.className='';
  try{const verdict=await api('/api/verify',{method:'POST',body:JSON.parse($('proof').value)});el.className=verdict.valid?'ok':'bad';
    el.textContent=verdict.valid?'Verified. The response and payment match the ledger at block '+verdict.paidBlock+'.':verdict.reason;}
  catch(e){el.className='bad';el.textContent=e instanceof SyntaxError?'Enter a valid JSON receipt.':e.message;}
});
window.addEventListener('hashchange',render);
async function init(){
  render();
  try{model.market=await api('/api/config');model.buyer=model.market.demoAgent;
    const active=localStorage.getItem(marketKey()+'active');
    model.order=listOrders().find(o=>o.id===active)??null;
    if(model.order)model.buyer=model.order.buyer;
    model.external=model.order?.external??false;
    render();
  }catch(e){$('network-label').textContent='Unavailable';notify('Workspace unavailable. '+e.message);}
}
init();
