import fs from 'node:fs/promises';
import path from 'node:path';
import { getAddress, Interface, isHexString, keccak256, parseUnits } from 'ethers';
import { ROOT } from '../server/chain.mjs';
import { rpc } from './deployment-quote.mjs';

export async function checkDeployment(plan,from,hash,url) {
  if (!isHexString(hash,32)) throw new Error('Expected a public deployment transaction hash.');
  if (BigInt(await rpc(url,'eth_chainId',[])) !== 56n) throw new Error('Expected BSC mainnet.');
  const [tx,receipt,finalized]=await Promise.all([
    rpc(url,'eth_getTransactionByHash',[hash]),rpc(url,'eth_getTransactionReceipt',[hash]),
    rpc(url,'eth_getBlockByNumber',['finalized',false]),
  ]);
  if (tx && (tx.to !== null || getAddress(tx.from) !== getAddress(from) || BigInt(tx.value)!==0n ||
      keccak256(tx.input)!==keccak256(plan.unsigned.data))) throw new Error('The transaction differs from the approved creation data or signer.');
  if (receipt && BigInt(receipt.status)!==1n) throw new Error('The deployment reverted.');
  if (!tx || !receipt || !finalized || BigInt(receipt.blockNumber)>BigInt(finalized.number))
    return {state:'pending',transactionHash:hash};
  const address=getAddress(receipt.contractAddress);
  const [block,raw,artifact]=await Promise.all([
    rpc(url,'eth_getBlockByNumber',[receipt.blockNumber,false]),rpc(url,'eth_getCode',[address,finalized.number]),
    fs.readFile(path.join(ROOT,'build/contracts/Claimcheck.json'),'utf8').then(JSON.parse),
  ]);
  if (block?.hash!==receipt.blockHash) throw new Error('The receipt is outside the canonical chain.');
  const normalized=[...raw.slice(2).toLowerCase()];
  for (const {start,length} of artifact.immutables) normalized.fill('0',start*2,(start+length)*2);
  if (normalized.join('')!==artifact.runtime.slice(2).toLowerCase()) throw new Error('Deployed runtime differs from the compiled contract.');
  const abi=new Interface(artifact.abi);
  async function read(name) {
    const result=await rpc(url,'eth_call',[{to:address,data:abi.encodeFunctionData(name)},finalized.number]);
    return abi.decodeFunctionResult(name,result)[0];
  }
  const [merchant,token,agentID,price]=await Promise.all(['merchant','token','agentID','price'].map(read));
  if (merchant!==plan.merchant || token!==plan.token || agentID!==plan.agentID || price!==parseUnits(plan.usdtPrice,18))
    throw new Error('Deployed immutable parameters differ from the signed release.');
  return {state:'finalized',chainId:56,address,transactionHash:tx.hash,from:getAddress(tx.from),merchant,
    agentID,token,priceUSDT:plan.usdtPrice,paidGasUnits:BigInt(receipt.gasUsed).toString(),
    feeWei:(BigInt(receipt.gasUsed)*BigInt(receipt.effectiveGasPrice??tx.gasPrice)).toString(),
    block:Number(BigInt(receipt.blockNumber)),codeHash:keccak256(raw)};
}
