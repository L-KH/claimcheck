import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatEther, formatUnits, getAddress, keccak256, toQuantity, ZeroAddress } from 'ethers';
import { buildDeployment } from './deployment.mjs';

export const defaultRPC = 'https://bsc-dataseed.bnbchain.org';
export async function rpc(url,method,params) {
  const result = await fetch(url,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(15000),
  });
  if (!result.ok) throw new Error('BSC RPC returned HTTP '+result.status+'.');
  const data = await result.json();
  if (data.error) throw new Error('BSC RPC '+method+' failed: '+data.error.message);
  if (!Object.hasOwn(data,'result')) throw new Error('BSC RPC returned an invalid response.');
  return data.result;
}

export async function quoteDeployment(plan,sender,url=defaultRPC) {
  const from = getAddress(sender);
  if (from === ZeroAddress) throw new Error('Choose the public address of the deployment signer.');
  if (BigInt(await rpc(url,'eth_chainId',[])) !== 56n) throw new Error('The RPC must serve BSC mainnet.');
  const head = await rpc(url,'eth_getBlockByNumber',['latest',false]);
  if (!head?.number || !head.hash) throw new Error('BSC mainnet block unavailable.');
  const call = {from,data:plan.unsigned.data,value:'0x0'};
  const [estimated,gasPrice] = await Promise.all([
    rpc(url,'eth_estimateGas',[call,head.number]),rpc(url,'eth_gasPrice',[]),
  ]);
  const units = BigInt(estimated), rate = BigInt(gasPrice);
  if (units <= 0n || rate <= 0n) throw new Error('The RPC returned a zero fee estimate.');
  const gas = (units * 120n + 99n) / 100n;
  return {
    quotedAt:new Date().toISOString(),block:Number(BigInt(head.number)),blockHash:head.hash,
    chainId:56,from,merchant:plan.merchant,priceUSDT:plan.usdtPrice,asset:plan.token,
    agentID:plan.agentID,creationHash:keccak256(plan.unsigned.data),gasUnits:units.toString(),
    gasPriceWei:rate.toString(),gasPriceGwei:formatUnits(rate,9),gasLimit:gas.toString(),
    estimatedFeeBNB:formatEther(units*rate),maximumFeeBNB:formatEther(gas*rate),
    transaction:{...call,chainId:'0x38',gas:toQuantity(gas),gasPrice:toQuantity(rate)},
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const {values} = parseArgs({options:{merchant:{type:'string'},from:{type:'string'},price:{type:'string'}}});
  if (!values.from) throw new Error('Supply --from <deployment signer public address>.');
  const plan=await buildDeployment(values.merchant,values.price);
  const quote=await quoteDeployment(plan,values.from,process.env.BSC_RPC_URL || defaultRPC);
  const {transaction,...display}=quote;
  console.log(JSON.stringify(display,null,2));
}
