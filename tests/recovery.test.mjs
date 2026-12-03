import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, hexlify, keccak256, toUtf8Bytes } from 'ethers';
import { startApp } from '../server/main.mjs';

const hash = () => hexlify(randomBytes(32));
async function temporary(t) {
  const root = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(root,'claimcheck-test-'));
  t.after(async () => {
    if (path.dirname(path.resolve(dir)) === root && path.basename(dir).startsWith('claimcheck-test-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  });
  return dir;
}

test('real EVM settlement and read-only HTTP recovery',async t => {
  const dir = await temporary(t);
  let app = await startApp({port:0,mode:'demo',stateDir:dir});
  try {
    const m=app.chain.config, id=hash(), key=hash(), claimHash=keccak256(key);
    const url='/api/orders/'+id;
    const headers={'Content-Type':'application/json'};
    const input={buyer:m.demoAgent,claimHash};
    const read=(p,k=key)=>fetch(app.url+p,{headers:{Authorization:'Bearer '+k}});
    const put=(p,body)=>fetch(app.url+p,{method:'PUT',headers,body:JSON.stringify(body)});
    const pay=(drop)=>fetch(app.url+url+'/demo-pay',{method:'POST',headers:{...headers,Authorization:'Bearer '+key},body:JSON.stringify({dropResponse:drop})});
    const verify=async proof=>(await fetch(app.url+'/api/verify',{method:'POST',headers,body:JSON.stringify(proof)})).json();
    let quote, proof, paidBlock;
    await t.test('402 discovery, holder gate and idempotent reservation',async()=>{
      const discover=await fetch(app.url+'/block-brief');assert.equal(discover.status,402);assert.equal((await discover.json()).amount,m.price);
      const nonholder=await (await app.chain.provider.getSigner(0)).getAddress();
      assert.equal((await put('/api/orders/'+hash(),{buyer:nonholder,claimHash})).status,403);
      const q=await put(url,input);assert.equal(q.status,200);quote=await q.json();
      const again=await put(url,input);assert.deepEqual(await again.json(),quote);
      assert.equal((await put(url,{...input,claimHash:hash()})).status,409);
      assert.equal((await read(url+'/result')).status,202);
      assert.equal((await read(url+'/result',hash())).status,403);
      assert.equal((await fetch(app.url+url+'/result')).status,401);
      assert.ok(!('resultBody' in quote));
    });
    await t.test('unfunded allowance and missing Agent ID leave zero settled receipts',async()=>{
      const ledger=app.chain.registry;
      await assert.rejects(ledger.connect(app.chain.signer).settle(id,quote.resultHash,claimHash));
      assert.equal((await ledger.receipts(m.demoAgent,id)).paidBlock,0n);
      const outsider=await app.chain.provider.getSigner(0);
      await assert.rejects(ledger.connect(outsider).settle(id,quote.resultHash,claimHash));
      assert.equal((await ledger.receipts(await outsider.getAddress(),id)).paidBlock,0n);
    });
    await t.test('a dropped response follows a confirmed real transfer',async()=>{
      const balance=await app.chain.dollar.balanceOf(m.merchant);
      await assert.rejects(pay(true),/fetch|socket|closed/i);
      const rs=await read(url+'/status');assert.equal(rs.status,200);const status=await rs.json();
      assert.equal(status.state,'settled');assert.ok(status.paidBlock>0);paidBlock=status.paidBlock;
      const tx=await app.chain.provider.getTransactionReceipt(status.txHash);assert.equal(tx.status,1);
      assert.equal(await app.chain.dollar.balanceOf(m.merchant)-balance,BigInt(m.price));
      const log=tx.logs.map(l=>{try{return app.chain.dollar.interface.parseLog(l);}catch{return null;}}).find(l=>l?.name==='Transfer');
      assert.equal(log.args.from,m.demoAgent);assert.equal(log.args.to,m.merchant);assert.equal(log.args.value,BigInt(m.price));
    });
    await t.test('concurrent recovery, a repeated submission and direct duplicate settle cannot collect twice',async()=>{
      const before=await app.chain.provider.getBlockNumber(),balance=await app.chain.dollar.balanceOf(m.merchant);
      const results=await Promise.all(Array.from({length:5},async()=>{const r=await read(url+'/result');assert.equal(r.status,200);return (await r.json()).receipt;}));
      proof=results[0];for(const p of results)assert.deepEqual(p,proof);
      assert.equal(keccak256(toUtf8Bytes(proof.resultBody)),quote.resultHash);
      assert.equal(proof.paidBlock,paidBlock);assert.ok(!JSON.stringify(proof).includes(key));
      const raw=await fetch(app.url+'/block-brief',{headers:{Authorization:'Bearer '+key,'X-Claimcheck-Order':id}});
      assert.equal(raw.status,200);assert.equal(raw.headers.get('x-result-hash'),quote.resultHash);assert.equal(await raw.text(),proof.resultBody);
      assert.equal(await app.chain.provider.getBlockNumber(),before);
      const replay=await pay(false);assert.deepEqual((await replay.json()).receipt,proof);
      await assert.rejects(app.chain.registry.connect(app.chain.signer).settle(id,hash(),hash()));
      assert.equal(await app.chain.dollar.balanceOf(m.merchant),balance);
      assert.equal((await app.chain.registry.queryFilter(app.chain.registry.filters.Settled(m.demoAgent,id))).length,1);
    });
    await t.test('public proof checks bytes, scope, commitments, payment terms and block',async()=>{
      assert.equal((await verify(proof)).valid,true);
      for(const change of [{resultBody:proof.resultBody+' '},{resultHash:hash()},{orderId:hash()},{claimHash:hash()},
        {amount:'0'},{chainId:56},{registry:m.merchant},{agent:m.merchant},{paidBlock:paidBlock+1},{token:m.agentIdContract},{merchant:m.demoAgent}])
        assert.equal((await verify({...proof,...change})).valid,false);
      const bogus={...proof,resultBody:'new content',resultHash:keccak256(toUtf8Bytes('new content'))};
      assert.equal((await verify(bogus)).valid,false);
    });
    await t.test('reopening both databases recovers an identical result from another client',async()=>{
      await app.close();app=null;
      app=await startApp({port:0,mode:'demo',stateDir:dir});
      assert.equal(app.chain.config.registry,m.registry);
      const r=await read(url+'/result');assert.equal(r.status,200);assert.deepEqual((await r.json()).receipt,proof);
      assert.equal((await verify(proof)).valid,true);
    });
  } finally { if(app)await app.close(); }
});

test('live mode refuses a non-BSC RPC before offering payments',async t=>{
  const dir=await temporary(t);
  const rpc=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);const q=JSON.parse(Buffer.concat(chunks));
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:q.id,result:'0x7a69'}));
  });
  await new Promise(resolve=>rpc.listen(0,'127.0.0.1',resolve));
  try { await assert.rejects(startApp({mode:'live',stateDir:dir,port:0,contractAddress:'0x1111111111111111111111111111111111111111',
    rpcUrl:'http://127.0.0.1:'+rpc.address().port}),/chain ID 56/); }
  finally { await new Promise(resolve=>rpc.close(resolve)); }
});
