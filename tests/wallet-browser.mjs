import assert from 'node:assert/strict';
import { Interface } from 'ethers';
import { openFixture } from './bsc-fixture.mjs';
import { BSC_USDT } from '../server/chain.mjs';

export async function checkWalletBrowser(browser,stateDir) {
  const fixture=await openFixture(stateDir);
  const contexts=[];
  try {
    const {app,buyer,buyerSigner,merchant,ledger,token,price}=fixture;
    const replay=await browser.newContext({viewport:{width:390,height:844}});contexts.push(replay);
    const replayPage=await replay.newPage(), replayErrors=[], apiRequests=[];
    replayPage.on('pageerror',e=>replayErrors.push(e.message));
    await replayPage.addInitScript(()=>{
      Object.defineProperty(window,'ethereum',{get(){throw new Error('Replay accessed a wallet');}});
      window.addEventListener('eip6963:requestProvider',()=>{throw new Error('Replay requested a provider');});
    });
    await replayPage.route('**/api/**',route=>{apiRequests.push(route.request().url());return route.abort();});
    await replayPage.goto(app.url+'/try');
    await replayPage.getByRole('button',{name:'Recover sample response'}).click();
    await replayPage.getByRole('button',{name:'Recover again'}).click();
    assert.equal(await replayPage.locator('#sample-reads').innerText(),'2');
    assert.equal(await replayPage.locator('#sample-expected').getAttribute('title'),await replayPage.locator('#sample-actual').getAttribute('title'));
    assert.equal(JSON.parse(await replayPage.locator('#sample-body').innerText()).chainId,31337);
    assert.equal(await replayPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(replayErrors,[]);assert.deepEqual(apiRequests,[]);
    await replay.close();

    const external=await browser.newContext();contexts.push(external);
    const commandPage=await external.newPage();
    await commandPage.goto(app.url);
    assert.equal(await commandPage.getByRole('link',{name:/Test recovery without a wallet/}).getAttribute('href'),'/try');
    await commandPage.getByRole('button',{name:'Connect wallet'}).click();
    await commandPage.locator('#wallet-instruction').filter({hasText:'No browser wallet was detected'}).waitFor();
    await commandPage.locator('#agentic-option summary').click();
    await commandPage.locator('#agent-address').fill(buyer);
    await commandPage.locator('#use-address').click();
    await commandPage.getByRole('button',{name:/Prepare order/}).click();
    await commandPage.getByRole('button',{name:/Show agent previews/}).click();
    const commands=commandPage.locator('#tx-previews');
    await commands.waitFor({state:'visible'});
    assert.match(await commands.innerText(),/baw wallet settings --json/);
    assert.equal(((await commands.innerText()).match(/baw contract-call preview --binanceChainId 56/g)||[]).length,2);
    assert.ok((await commands.innerText()).includes(ledger));
    assert.ok((await commands.innerText()).includes(BSC_USDT));
    await commandPage.reload();
    await commandPage.locator('#external-txs').waitFor({state:'visible'});
    assert.equal(await token.balanceOf(merchant),0n);
    await external.close();

    const injected=await browser.newContext();contexts.push(injected);
    const page=await injected.newPage(), sent=[], requested=[], otherRequests=[];
    let walletChain='0x1', active=buyer;
    await page.exposeFunction('otherWalletRequest',method=>otherRequests.push(method));
    await page.exposeFunction('fixtureWalletRequest',async ({method,params})=>{
      requested.push(method);
      if(method==='eth_chainId')return walletChain;
      if(['eth_requestAccounts','eth_accounts'].includes(method))return [active];
      if(method==='eth_sendTransaction'){
        const tx=params[0];
        assert.deepEqual(Object.keys(tx).sort(),['chainId','data','from','to','value']);
        assert.equal(tx.from,buyer);assert.equal(tx.chainId,'0x38');assert.equal(tx.value,'0x0');
        assert.ok([BSC_USDT,ledger].includes(tx.to));
        sent.push(tx);
        const mined=await buyerSigner.sendTransaction(tx);
        await mined.wait();
        return mined.hash;
      }
      throw new Error('Unexpected fixture wallet method '+method);
    });
    await page.addInitScript(()=>{
      const denied=[4001,-32002];
      const meta={request:async query=>{
        if(query.method==='eth_requestAccounts'&&denied.length)throw Object.assign(new Error('Wallet declined'),{code:denied.shift()});
        return window.fixtureWalletRequest(query);
      }};
      const other={request:async query=>{await window.otherWalletRequest(query.method);throw new Error('Unselected wallet was called');}};
      window.ethereum=other;
      const wallets=[
        {info:{name:'Other wallet',uuid:'cafd9025-46fe-4a03-8a60-8a41f0afa9ec'},provider:other},
        {info:{name:'MetaMask',uuid:'661254d7-9266-4a1d-a129-2846816db40e'},provider:meta},
      ];
      window.addEventListener('eip6963:requestProvider',()=>{
        for(const detail of [...wallets,wallets[1]])window.dispatchEvent(new CustomEvent('eip6963:announceProvider',{detail}));
      });
    });
    await page.goto(app.url);
    await page.getByRole('button',{name:'Connect wallet'}).click();
    assert.equal(await page.locator('#wallet-list button').count(),2);
    assert.deepEqual(requested,[]);assert.deepEqual(otherRequests,[]);
    const pick=page.getByRole('button',{name:'MetaMask',exact:true});
    await pick.click();
    await page.locator('#wallet-status').filter({hasText:'Connection cancelled'}).waitFor();
    assert.equal(await page.locator('#primary').isDisabled(),true);
    await pick.click();
    await page.locator('#wallet-status').filter({hasText:'already open'}).waitFor();
    await pick.click();
    await page.getByRole('button',{name:'Connected · MetaMask'}).waitFor();
    assert.deepEqual(requested,['eth_requestAccounts']);assert.deepEqual(otherRequests,[]);
    await page.getByRole('button',{name:/Prepare order/}).click();
    await page.getByRole('button',{name:/Review payment/}).click();
    await page.locator('#feedback').filter({hasText:'Select BNB Smart Chain'}).waitFor();
    assert.equal(sent.length,0);
    walletChain='0x38';active=merchant;
    await page.getByRole('button',{name:/Review payment/}).click();
    await page.locator('#feedback').filter({hasText:'Reconnect the Agent ID wallet'}).waitFor();
    assert.equal(sent.length,0);active=buyer;
    await page.getByRole('button',{name:/Review payment/}).click();
    await page.getByRole('button',{name:/Check allowance/}).click();
    await page.getByRole('button',{name:/Confirm payment/}).click();
    await page.getByRole('button',{name:/Recover result/}).click();
    await page.locator('#receipt-state').filter({hasText:'Byte-for-byte match'}).waitFor();
    assert.equal(sent.length,2);
    const abi=new Interface(['function approve(address,uint256)','function settle(bytes32,bytes32,bytes32)']);
    const allowance=abi.decodeFunctionData('approve',sent[0].data);
    assert.equal(allowance[0],ledger);assert.equal(allowance[1],price);
    assert.equal(sent[1].to,ledger);assert.ok(abi.decodeFunctionData('settle',sent[1].data)[0]);
    assert.equal(await token.balanceOf(merchant),price);
    assert.match(await page.locator('#explorer-link').getAttribute('href'),/^https:\/\/bscscan\.com\/tx\/0x[\da-f]{64}$/i);
    await page.getByRole('button',{name:/Recover again/}).click();
    await page.locator('#r-reads').filter({hasText:'2'}).waitFor();
    assert.equal(sent.length,2);
    assert.equal(await token.balanceOf(merchant),price);
    assert.deepEqual(otherRequests,[]);
    await injected.close();

    const legacy=await browser.newContext();contexts.push(legacy);
    const legacyPage=await legacy.newPage();
    await legacyPage.addInitScript(account=>{
      window.ethereum={isMetaMask:true,request:async ({method})=>{
        if(method!=='eth_requestAccounts')throw new Error('Expected an account-only connection');
        return [account];
      }};
    },buyer);
    await legacyPage.goto(app.url);
    await legacyPage.getByRole('button',{name:'Connect wallet'}).click();
    await legacyPage.getByRole('button',{name:'MetaMask',exact:true}).click();
    await legacyPage.getByRole('button',{name:'Connected · MetaMask'}).waitFor();
    console.log('PASS · Wallet-free replay, explicit multi-wallet and legacy selection, cancellation, wrong network and account, exact test payment, and read-only recovery.');
  } finally {
    try{for(const ctx of contexts)await ctx.close();}finally{await fixture.close();}
  }
}
