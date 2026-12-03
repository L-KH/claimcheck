'use strict';
const element=id=>document.getElementById(id);
let shown, connected, pending, busy=false;
const tell=s=>{element('message').textContent=s;};
function controls(){
  element('refresh').disabled=busy||!!pending;element('connect').disabled=busy||!shown||!!pending;
  element('review').disabled=busy||!shown||!connected||!!pending;
}
async function api(route){
  const response=await fetch(route,{cache:'no-store'}),data=await response.json();
  if(!response.ok)throw new Error(data.error||'Cannot read the BSC quote.');
  return data;
}
async function refresh(){
  shown=await api('/quote');
  const q=shown;
  const rows=[['Merchant',q.merchant],['Order price',q.priceUSDT+' USDT'],['Signing wallet',q.from],
    ['Agent ID contract',q.agentID],['Payment token',q.asset],['Estimated fee',q.estimatedFeeBNB+' BNB'],
    ['Maximum fee at this price',q.maximumFeeBNB+' BNB'],['Gas estimate / limit',q.gasUnits+' / '+q.gasLimit],
    ['Gas price',q.gasPriceGwei+' gwei'],['Creation data hash',q.creationHash],['Mainnet block',String(q.block)],
    ['Quote time',new Date(q.quotedAt).toLocaleString()]];
  element('terms').replaceChildren(...rows.map(([label,value])=>{
    const item=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=label;dd.textContent=value;item.append(dt,dd);return item;
  }));
  controls();return q;
}
async function walletAccount(connect){
  const wallet=window.ethereum;
  if(!wallet)throw new Error('Open this local page in a browser with your intended signing wallet.');
  if(BigInt(await wallet.request({method:'eth_chainId'}))!==56n)throw new Error('Select BNB Smart Chain mainnet in your wallet.');
  const accounts=await wallet.request({method:connect?'eth_requestAccounts':'eth_accounts'});
  if(!accounts.some(a=>a.toLowerCase()===shown.from.toLowerCase()))throw new Error('Select the signing wallet shown in the quote.');
  return wallet;
}
async function run(action){
  if(busy)return;busy=true;controls();
  try{await action();}catch(e){tell(e.message||'Wallet action did not complete.');}
  finally{busy=false;controls();}
}
async function watch(hash){
  const link=element('tx');link.href='https://bscscan.com/tx/'+hash;link.hidden=false;
  const status=await api('/receipt/'+hash);
  if(status.state==='finalized'){
    pending=hash;
    localStorage.setItem('claimcheck-deploy/'+shown.from+'/'+shown.creationHash,hash);
    controls();tell('Finalized and checked. Claimcheck is deployed at '+status.address+'.');return;
  }
  tell('Submitted. Waiting for a finalized BSC receipt.');setTimeout(()=>watch(hash).catch(e=>tell(e.message)),3500);
}
element('refresh').onclick=()=>run(refresh);
element('connect').onclick=()=>run(async()=>{await walletAccount(true);connected=true;tell('Signing wallet matches the quote.');});
element('check').onclick=()=>run(async()=>{
  const hash=element('hash').value.trim();
  if(!/^0x[\da-f]{64}$/i.test(hash))throw new Error('Enter a 32-byte transaction hash.');
  await watch(hash);
});
element('review').onclick=()=>run(async()=>{
  const previous=shown, wallet=await walletAccount(false), next=await refresh();
  if(next.maximumFeeBNB!==previous.maximumFeeBNB || next.creationHash!==previous.creationHash ||
      next.gasPriceWei!==previous.gasPriceWei || next.gasLimit!==previous.gasLimit){
    tell('The gas quote changed. Review the updated maximum fee before opening the wallet.');return;
  }
  const key='claimcheck-deploy/'+next.from+'/'+next.creationHash;
  const existing=localStorage.getItem(key);
  if(existing){
    pending=existing;
    if(/^0x[\da-f]{64}$/i.test(existing))return watch(existing);
    tell('A deployment request was previously opened. Check your wallet activity before any further signing.');return;
  }
  localStorage.setItem(key,'requested');
  try{
    const hash=await wallet.request({method:'eth_sendTransaction',params:[next.transaction]});
    if(!/^0x[\da-f]{64}$/i.test(hash))throw new Error('Check your wallet activity for the deployment hash.');
    localStorage.setItem(key,hash);pending=hash;await watch(hash);
  }catch(e){
    if(e.code===4001)localStorage.removeItem(key);
    else pending=localStorage.getItem(key);
    throw e;
  }
});
run(async()=>{
  const q=await refresh(),saved=localStorage.getItem('claimcheck-deploy/'+q.from+'/'+q.creationHash);
  if(saved){pending=saved;if(/^0x[\da-f]{64}$/i.test(saved))await watch(saved);else tell('Check your wallet activity for the previous deployment request.');}
});
