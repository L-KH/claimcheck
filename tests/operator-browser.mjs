import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { formatEther, formatUnits, toQuantity } from 'ethers';
import { ROOT } from '../server/chain.mjs';
import { buildDeployment } from '../scripts/deployment.mjs';
import { openFixture } from './bsc-fixture.mjs';

export async function checkOperatorBrowser(browser,stateDir) {
  const network=await openFixture(path.join(stateDir,'operator-wallet'));
  let child,context;
  try{
    const plan=await buildDeployment(network.merchant,'0.01');
    child=spawn(process.execPath,['scripts/sign-local.mjs','--from',network.buyer,'--merchant',network.merchant,'--price','0.01','--port','0'],{
      cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...process.env,BSC_RPC_URL:network.rpcUrl,CLAIMCHECK_OPERATOR_DATA:path.join(stateDir,'operator-receipts')},
    });
    const [out]=await once(child.stdout,'data',{signal:AbortSignal.timeout(7000)});
    const url=/http:\/\/127\.0\.0\.1:\d+/.exec(out.toString())?.[0];assert.ok(url);
    context=await browser.newContext();
    const page=await context.newPage();
    let sends=0,priceChanged=false;
    await page.route(url+'/quote',async route=>{
      const response=await route.fetch();
      if(!priceChanged)return route.fulfill({response});
      const q=await response.json(),rate=BigInt(q.gasPriceWei)+1n;
      q.gasPriceWei=rate.toString();q.gasPriceGwei=formatUnits(rate,9);
      q.estimatedFeeBNB=formatEther(BigInt(q.gasUnits)*rate);q.maximumFeeBNB=formatEther(BigInt(q.gasLimit)*rate);
      q.transaction.gasPrice=toQuantity(rate);
      await route.fulfill({response,json:q});
    });
    await page.exposeFunction('fixtureDeployRequest',async ({method,params})=>{
      if(method==='eth_chainId')return '0x38';
      if(method==='eth_accounts'||method==='eth_requestAccounts')return [network.buyer];
      assert.equal(method,'eth_sendTransaction');
      const tx=params[0];assert.equal(tx.from,network.buyer);assert.equal(tx.chainId,'0x38');
      assert.equal(tx.value,'0x0');assert.ok(!tx.to);assert.equal(tx.data,plan.unsigned.data);
      sends++;
      const pending=await network.buyerSigner.sendTransaction(tx);
      await pending.wait();
      return pending.hash;
    });
    await page.addInitScript(()=>{window.ethereum={request:q=>window.fixtureDeployRequest(q)};});
    await page.goto(url);
    await page.locator('#terms').filter({hasText:network.merchant}).waitFor();
    assert.equal(await page.locator('#review').isDisabled(),true);
    await page.locator('#refresh').click();await page.locator('#connect').click();
    await page.locator('#message').filter({hasText:'matches the quote'}).waitFor();
    assert.equal(sends,0);
    priceChanged=true;
    await page.locator('#review').click();
    await page.locator('#message').filter({hasText:'gas quote changed'}).waitFor();
    assert.equal(sends,0);
    await page.locator('#review').click();
    await page.locator('#message').filter({hasText:'Finalized and checked'}).waitFor();
    assert.equal(sends,1);
    await page.reload();
    await page.locator('#message').filter({hasText:'Finalized and checked'}).waitFor();
    assert.ok(await page.locator('#review').isDisabled());assert.equal(sends,1);
    console.log('PASS · local signing UI displayed the fee, paused on a changed quote, produced one fixture creation only after an explicit click, and recovered the finalized receipt after reload.');
  }finally{
    if(context)await context.close();
    if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
    await network.close();
  }
}
