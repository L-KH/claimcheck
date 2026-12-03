import fs from 'node:fs/promises';
import { getAddress, hexlify, keccak256, randomBytes } from 'ethers';
import { checkQuote, checkResult } from '../shared/protocol.mjs';

const [action, file, ...args] = process.argv.slice(2);
if (!['demo','reserve','recover'].includes(action) || !file || (action === 'reserve' && !args[0])) {
  throw new Error('Usage: agent.mjs demo <new-pass.json> [origin] | reserve <new-pass.json> <buyer> [origin] | recover <pass.json> [origin]');
}
const origin = new URL((action === 'reserve' ? args[1] : args[0]) ?? 'http://127.0.0.1:4317');
const local = ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
if ((!local && origin.protocol !== 'https:') || !['https:','http:'].includes(origin.protocol) || origin.username || origin.password)
  throw new Error('Choose the trusted HTTPS service or a loopback demo.');
const url = origin.origin;
async function request(path, method = 'GET', body, key) {
  const headers = {};
  if (key) headers.Authorization = 'Bearer '+key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url+path,{method, headers, body:body === undefined ? undefined : JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(30000)});
  const out = await res.json();
  if (!res.ok) throw new Error(out.error ?? 'Service returned HTTP '+res.status);
  return out;
}
const market = await request('/api/config');
let pass;
if (action === 'recover') {
  pass = JSON.parse(await fs.readFile(file,'utf8'));
  if (pass.schema !== 'claimcheck/pass-v1' || pass.chainId !== market.chainId || pass.registry !== market.registry ||
      (pass.origin && pass.origin !== url)) throw new Error('This pass belongs to another deployment.');
} else {
  if (action === 'demo' && (!local || market.mode !== 'demo' || market.chainId !== 31337)) throw new Error('Demo payment is confined to a local fixture.');
  const buyer = getAddress(action === 'demo' ? market.demoAgent : args[0]);
  const orderId = hexlify(randomBytes(32)), key = hexlify(randomBytes(32));
  const quote = await request('/api/orders/'+orderId,'PUT',{buyer,claimHash:keccak256(key)});
  checkQuote(quote,market,orderId,buyer,key);
  pass = {schema:'claimcheck/pass-v1',origin:url,chainId:market.chainId,registry:market.registry,orderId,buyer,key,resultHash:quote.resultHash};
  const handle = await fs.open(file,'wx',0o600);
  try { await handle.writeFile(JSON.stringify(pass,null,2));await handle.sync(); } finally { await handle.close(); }
  console.error('Private pass saved before payment. Order '+orderId);
  if (action === 'reserve') {
    console.log(JSON.stringify(quote,null,2));
    process.exitCode=0;
  } else {
    try {
      await request('/api/orders/'+orderId+'/demo-pay','POST',{dropResponse:true},key);
      throw new Error('Expected the demo connection to close after settlement.');
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      console.error('Payment response connection closed. Reading the same order.');
    }
  }
}
if (action !== 'reserve') {
  const value = await request('/api/orders/'+pass.orderId+'/result','GET',undefined,pass.key);
  if (value.state === 'waiting') {
    console.log(JSON.stringify(value,null,2));
  } else {
    const receipt=value.receipt;
    checkResult(receipt,market,pass.orderId,pass.buyer,pass.key,pass.resultHash);
    const checked=await request('/api/verify','POST',receipt);
    if (!checked.valid) throw new Error(checked.reason);
    console.error('Receipt verified against the ledger at paid block '+checked.paidBlock+'.');
    console.log(JSON.stringify(receipt,null,2));
  }
}
