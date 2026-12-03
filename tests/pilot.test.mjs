import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AbiCoder, hexlify, keccak256, randomBytes, toUtf8Bytes } from 'ethers';
import { startApp } from '../server/main.mjs';
import { ROOT, BSC_AGENT_ID, BSC_USDT } from '../server/chain.mjs';
import solc from 'solc';
const exec=promisify(execFile);

test('pilot merchant, command-line agent and stable bytes across clients',async()=>{
  const parent=path.resolve(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'claimcheck-pilot-'));
  let app, builds=0;
  const original='{"temperature": 19.75, "unit": "C"}\n';
  const offer={name:'Weather reading',path:'/weather',render:async()=>{builds++;return original;}};
  const run=(...args)=>exec(process.execPath,['scripts/agent.mjs',...args],{cwd:ROOT});
  try {
    app=await startApp({mode:'demo',port:0,stateDir:dir,offer});
    const d=await fetch(app.url+'/weather');assert.equal(d.status,402);assert.equal((await d.json()).service,offer.name);
    const file=path.join(dir,'read.pass.json');
    const demo=await run('demo',file,app.url);
    const p=JSON.parse(await fs.readFile(file,'utf8')),receipt=JSON.parse(demo.stdout);
    assert.equal(receipt.resultBody,original);assert.equal(receipt.resultHash,keccak256(toUtf8Bytes(original)));
    assert.equal(receipt.resultHash,p.resultHash);assert.ok(!demo.stdout.includes(p.key));
    const again=await run('recover',file,app.url);assert.deepEqual(JSON.parse(again.stdout),receipt);
    const raw=await fetch(app.url+'/weather',{headers:{Authorization:'Bearer '+p.key,'X-Claimcheck-Order':p.orderId}});
    assert.equal(await raw.text(),original);assert.equal(builds,1);
    const other=path.join(dir,'reserve.pass.json');
    const reserve=await run('reserve',other,app.chain.config.demoAgent,app.url);
    const q=JSON.parse(reserve.stdout);assert.equal(q.service,offer.name);
    const waiting=await run('recover',other,app.url);assert.equal(JSON.parse(waiting.stdout).state,'waiting');
    const invalid=await fetch(app.url+'/api/orders/'+hexlify(randomBytes(32)),{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({buyer:app.chain.config.demoAgent,claimHash:'x'})});assert.equal(invalid.status,400);
    await app.close();app=null;
    await assert.rejects(startApp({mode:'demo',stateDir:dir,port:0}),/different offer/);
  } finally {
    if(app)await app.close();
    if(path.dirname(path.resolve(dir))===parent&&path.basename(dir).startsWith('claimcheck-pilot-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
});

test('unsigned BSC deployment and standalone BscScan input recreate the built bytecode',async()=>{
  const merchant='0x1111111111111111111111111111111111111111';
  const {stdout}=await exec(process.execPath,['scripts/deployment.mjs','--merchant',merchant,'--price','0.01'],{cwd:ROOT});
  const plan=JSON.parse(stdout);
  assert.equal(plan.chainId,56);assert.equal(plan.unsigned.to,null);assert.equal(plan.unsigned.value,'0x0');
  const args=AbiCoder.defaultAbiCoder().decode(['address','address','address','uint256'],plan.constructorArguments);
  assert.equal(args[0],BSC_AGENT_ID);assert.equal(args[1],BSC_USDT);assert.equal(args[2],merchant);assert.equal(args[3],10n**16n);
  const input=await fs.readFile(path.join(ROOT,plan.verificationInput),'utf8');
  const compiled=JSON.parse(solc.compile(input)).contracts['contracts/Claimcheck.sol'].Claimcheck;
  const bytecode='0x'+compiled.evm.bytecode.object;
  assert.equal(plan.unsigned.data,bytecode+plan.constructorArguments.slice(2));
  await assert.rejects(exec(process.execPath,['scripts/deployment.mjs','--merchant',merchant,'--price','0'],{cwd:ROOT}));
});
