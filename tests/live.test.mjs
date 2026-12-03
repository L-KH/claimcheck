import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { hexlify, keccak256, randomBytes, toUtf8Bytes } from 'ethers';
import { BSC_AGENT_ID } from '../server/chain.mjs';
import { checkQuote, checkResult } from '../shared/protocol.mjs';
import { openFixture } from './bsc-fixture.mjs';

test('live service recovers finalized settlement from a wallet using only its order ID and pass on a BSC fixture',async()=>{
  const parent=path.resolve(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'claimcheck-live-'));
  let fixture;
  try {
    fixture=await openFixture(dir);
    const {app,buyer,buyerSigner,merchant,token,price}=fixture;
    const m=await (await fetch(app.url+'/api/config')).json();
    assert.equal(m.mode,'live');assert.equal(m.chainId,56);assert.equal(m.agentIdContract,BSC_AGENT_ID);
    assert.equal(m.demoAgent,null);assert.equal(app.chain.signer,undefined);
    const id=hexlify(randomBytes(32)),key=hexlify(randomBytes(32)),headers={'Content-Type':'application/json'};
    const base=app.url+'/api/orders/'+id,readHeaders={Authorization:'Bearer '+key};
    const q=await (await fetch(base,{method:'PUT',headers,body:JSON.stringify({buyer,claimHash:keccak256(key)})})).json();
    checkQuote(q,m,id,buyer,key);
    assert.equal((await fetch(base+'/demo-pay',{method:'POST',headers,body:'{"dropResponse":false}'})).status,404);
    assert.equal((await fetch(base+'/result',{headers:readHeaders})).status,202);
    const initial=await token.balanceOf(merchant);
    await (await buyerSigner.sendTransaction(q.approve)).wait();
    const settledTx=await buyerSigner.sendTransaction(q.settle);
    await settledTx.wait();
    const confirmed=await (await fetch(base+'/result',{headers:readHeaders})).json();
    assert.equal(confirmed.state,'settled');assert.equal(confirmed.txHash,null);
    const status=await (await fetch(base+'/status',{headers:readHeaders})).json();
    assert.equal(status.txHash,settledTx.hash);
    checkResult(confirmed.receipt,m,id,buyer,key,q.resultHash);
    assert.equal(keccak256(toUtf8Bytes(confirmed.receipt.resultBody)),q.resultHash);
    assert.equal(await token.balanceOf(merchant)-initial,price);
    const paid=await app.chain.provider.getBlockNumber();
    await fetch(base+'/result',{headers:readHeaders});
    assert.equal(await app.chain.provider.getBlockNumber(),paid);
    const verdict=await (await fetch(app.url+'/api/verify',{method:'POST',headers,body:JSON.stringify(confirmed.receipt)})).json();
    assert.equal(verdict.valid,true);
    assert.throws(()=>checkQuote({...q,settle:q.approve},m,id,buyer,key));
    assert.throws(()=>checkResult({...confirmed.receipt,amount:'0'},m,id,buyer,key,q.resultHash));
  } finally {
    if(fixture)await fixture.close();
    if(path.dirname(path.resolve(dir))===parent&&path.basename(dir).startsWith('claimcheck-live-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
