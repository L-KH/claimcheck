import assert from 'node:assert/strict';
import { Interface } from 'ethers';
import { openFixture } from './bsc-fixture.mjs';
import { BSC_USDT } from '../server/chain.mjs';

export async function checkWalletBrowser(browser,stateDir) {
  const fixture=await openFixture(stateDir);
  const contexts=[];
  try {
    const {app,buyer,buyerSigner,merchant,ledger,token,price}=fixture;
    const external=await browser.newContext();contexts.push(external);
    const commandPage=await external.newPage();
    await commandPage.goto(app.url);await commandPage.locator('#agent-address').fill(buyer);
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

    const injected=await browser.newContext();contexts.push(injected);
    const page=await injected.newPage(), sent=[];
    await page.exposeFunction('fixtureWalletRequest',async ({method,params})=>{
      if(method==='eth_chainId')return '0x38';
      if(['eth_requestAccounts','eth_accounts'].includes(method))return [buyer];
      if(method==='eth_sendTransaction'){
        const tx=params[0];
        assert.equal(tx.from,buyer);assert.equal(tx.chainId,'0x38');assert.equal(tx.value,'0x0');
        assert.ok([BSC_USDT,ledger].includes(tx.to));
        sent.push(tx);
        const mined=await buyerSigner.sendTransaction(tx);
        await mined.wait();
        return mined.hash;
      }
      throw new Error('Unexpected fixture wallet method '+method);
    });
    await page.addInitScript(()=>{window.ethereum={request:query=>window.fixtureWalletRequest(query)};});
    await page.goto(app.url);
    await page.getByRole('button',{name:'Connect wallet'}).click();
    await page.getByRole('button',{name:/Prepare order/}).click();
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
    console.log('PASS · Agentic Wallet previews and injected-wallet confirmation tested against an isolated chain-56 fixture, including exact allowance, optional explorer evidence, and transaction-free recovery.');
  } finally {
    try{for(const ctx of contexts)await ctx.close();}finally{await fixture.close();}
  }
}
