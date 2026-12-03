import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { formatEther, keccak256 } from 'ethers';
import { buildDeployment } from '../scripts/deployment.mjs';
import { quoteDeployment } from '../scripts/deployment-quote.mjs';
import { checkDeployment } from '../scripts/release-check.mjs';
import { ROOT } from '../server/chain.mjs';
import { openFixture } from './bsc-fixture.mjs';

test('the unsigned mainnet review quotes, bounds, and verifies creation on a chain-56 fixture',async()=>{
  const parent=path.resolve(os.tmpdir()),temp=await fs.mkdtemp(path.join(parent,'claimcheck-release-'));
  let network,child;
  try{
    network=await openFixture(temp);
    const plan=await buildDeployment(network.merchant,'0.01');
    const quote=await quoteDeployment(plan,network.buyer,network.rpcUrl);
    assert.equal(quote.chainId,56);assert.equal(quote.transaction.value,'0x0');
    assert.ok(!('to' in quote.transaction));assert.equal(quote.creationHash,keccak256(plan.unsigned.data));
    assert.ok(BigInt(quote.gasLimit)>=BigInt(quote.gasUnits));
    assert.equal(quote.maximumFeeBNB,formatEther(BigInt(quote.gasLimit)*BigInt(quote.gasPriceWei)));
    child=spawn(process.execPath,['scripts/sign-local.mjs','--from',network.buyer,'--merchant',network.merchant,'--price','0.01','--port','0'],{
      cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...process.env,BSC_RPC_URL:network.rpcUrl,CLAIMCHECK_OPERATOR_DATA:path.join(temp,'release')},
    });
    const [out]=await once(child.stdout,'data',{signal:AbortSignal.timeout(7000)});
    const url=/http:\/\/127\.0\.0\.1:\d+/.exec(out.toString())?.[0];assert.ok(url);
    const page=await fetch(url);assert.equal(page.status,200);assert.match(await page.text(),/Review deployment in wallet/);
    assert.equal((await fetch(url+'/quote',{headers:{Origin:'https://elsewhere.example'}})).status,403);
    const local=await (await fetch(url+'/quote')).json();assert.deepEqual(local.transaction,quote.transaction);
    const tx=await network.buyerSigner.sendTransaction(quote.transaction);
    const mined=await tx.wait();
    const status=await checkDeployment(plan,network.buyer,tx.hash,network.rpcUrl);
    assert.equal(status.address,mined.contractAddress);assert.equal(status.state,'finalized');
    assert.equal(status.feeWei,(mined.gasUsed*mined.gasPrice).toString());
    await assert.rejects(checkDeployment(plan,network.merchant,tx.hash,network.rpcUrl),/differs/);
    await assert.rejects(checkDeployment(await buildDeployment(network.merchant,'0.02'),network.buyer,tx.hash,network.rpcUrl),/differs/);
    const seen=await (await fetch(url+'/receipt/'+tx.hash)).json();assert.equal(seen.address,status.address);
    assert.equal(JSON.parse(await fs.readFile(path.join(temp,'release',tx.hash+'.json'),'utf8')).address,status.address);
  }finally{
    if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    if(network)await network.close();
    if(path.dirname(path.resolve(temp))===parent&&path.basename(temp).startsWith('claimcheck-release-'))
      await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
