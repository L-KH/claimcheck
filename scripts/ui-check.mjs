import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { keccak256, toUtf8Bytes } from 'ethers';
import { startApp } from '../server/main.mjs';
import { ROOT } from '../server/chain.mjs';
import { checkWalletBrowser } from '../tests/wallet-browser.mjs';
import { checkOperatorBrowser } from '../tests/operator-browser.mjs';

const tempRoot=path.resolve(os.tmpdir());
const temp=await fs.mkdtemp(path.join(tempRoot,'claimcheck-browser-'));
const shots=path.join(ROOT,'test-results');
let app, browser;
async function download(page,button,file) {
  const downloadEvent=page.waitForEvent('download');
  await page.locator(button).click();
  await (await downloadEvent).saveAs(file);
}
async function textIs(page,selector,text) {
  await page.locator(selector).filter({hasText:text}).waitFor({state:'visible',timeout:12000});
  assert.equal(await page.locator(selector).innerText(),text);
}
try {
  await fs.mkdir(shots,{recursive:true});
  app=await startApp({mode:'demo',port:0,stateDir:temp});
  try {browser=await chromium.launch({headless:true});}
  catch(e) {
    if (!/executable doesn't exist/i.test(e.message)) throw e;
    browser=await chromium.launch({channel:'chrome',headless:true});
  }
  const a=await browser.newContext({viewport:{width:1400,height:1000},acceptDownloads:true});
  const page=await a.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app.url);
  await textIs(page,'#network-label','Local EVM');
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:path.join(shots,'recovery-lab.png')});
  const reserveFile=path.join(temp,'before-payment.pass.json');
  await download(page,'#reserve-pass',reserveFile);
  const pass=JSON.parse(await fs.readFile(reserveFile,'utf8'));
  assert.equal(pass.schema,'claimcheck/pass-v1');
  await textIs(page,'#receipt-state','Order reserved');
  const before=await app.chain.dollar.balanceOf(app.chain.config.merchant);
  await page.getByRole('button',{name:/Run payment/}).click();
  await page.getByRole('button',{name:/Recover result/}).waitFor();
  await textIs(page,'#r-payments','Unconfirmed');
  await page.getByRole('button',{name:'Check settlement',exact:true}).click();
  await textIs(page,'#receipt-state','On-chain settlement');
  await textIs(page,'#r-payments','1');
  await textIs(page,'#r-reads','0');
  await page.reload();
  await page.getByRole('button',{name:/Recover result/}).waitFor();
  const paidBlock=await app.chain.provider.getBlockNumber();
  const after=await app.chain.dollar.balanceOf(app.chain.config.merchant);
  assert.equal(after-before,BigInt(app.chain.config.price));

  const b=await browser.newContext({viewport:{width:1400,height:1000},acceptDownloads:true});
  const fresh=await b.newPage();
  fresh.on('pageerror',e=>errors.push(e.message));
  const writes=[];
  fresh.on('request',r=>{if(r.method()!=='GET')writes.push([r.method(),new URL(r.url()).pathname]);});
  await fresh.goto(app.url+'/#archive');
  await textIs(fresh,'#network-label','Local EVM');
  assert.match(await fresh.locator('#archive-list').innerText(),/No orders/);
  assert.equal(await fresh.evaluate(()=>Boolean(window.ethereum)),false);
  await fresh.locator('#restore-file').setInputFiles(reserveFile);
  await fresh.getByRole('button',{name:/Recover result/}).click();
  await textIs(fresh,'#receipt-state','Byte-for-byte match');
  await textIs(fresh,'#r-reads','1');await textIs(fresh,'#r-payments','1');
  const bytes=await fresh.locator('#result-bytes').textContent();
  assert.equal(keccak256(toUtf8Bytes(bytes)),pass.resultHash);
  assert.equal(await fresh.locator('#r-commit').getAttribute('title'),pass.resultHash);
  assert.equal(await fresh.locator('#r-received').getAttribute('title'),pass.resultHash);
  await fresh.getByRole('button',{name:/Recover again/}).click();
  await textIs(fresh,'#r-reads','2');
  assert.deepEqual(writes,[]);
  assert.equal(await app.chain.provider.getBlockNumber(),paidBlock);
  assert.equal(await app.chain.dollar.balanceOf(app.chain.config.merchant),after);
  await fresh.evaluate(()=>window.scrollTo(0,0));
  await fresh.screenshot({path:path.join(shots,'recovered-receipt.png')});
  const receiptFile=path.join(temp,'receipt.json');
  await download(fresh,'#export-result',receiptFile);
  const proof=JSON.parse(await fs.readFile(receiptFile,'utf8'));
  assert.equal(proof.resultBody,bytes);
  assert.ok(!JSON.stringify(proof).includes(pass.key));
  await fresh.getByRole('link',{name:'Verify',exact:true}).click();
  await fresh.locator('#proof-file').setInputFiles(receiptFile);
  await fresh.getByRole('button',{name:'Verify receipt'}).click();
  await fresh.locator('#proof-verdict.ok').waitFor();
  proof.resultBody+=' ';
  await fresh.locator('#proof').fill(JSON.stringify(proof));
  await fresh.getByRole('button',{name:'Verify receipt'}).click();
  await fresh.locator('#proof-verdict.bad').filter({hasText:'do not match'}).waitFor();
  await fresh.getByRole('link',{name:'Agent setup'}).click();
  await fresh.locator('#deployment').filter({hasText:'31337'}).waitFor({state:'visible'});
  assert.match(await fresh.locator('#deployment').innerText(),/31337/);
  const skill=await fresh.request.get(app.url+'/skill.md');
  assert.equal(skill.status(),200);assert.match(await skill.text(),/Bearer/);

  await page.getByRole('button',{name:/Recover result/}).click();
  await textIs(page,'#receipt-state','Byte-for-byte match');
  assert.equal(await page.locator('#result-bytes').textContent(),bytes);
  await page.getByRole('button',{name:'New order'}).click();
  await page.getByText('Deliver normally',{exact:true}).click();
  await page.getByRole('button',{name:/Run payment/}).click();
  await textIs(page,'#delivery-state','Delivered');
  await textIs(page,'#r-payments','1');await textIs(page,'#r-reads','0');

  await fresh.setViewportSize({width:390,height:844});
  await fresh.getByRole('link',{name:'Recovery lab'}).click();
  await textIs(fresh,'#receipt-state','Byte-for-byte match');
  await fresh.evaluate(()=>window.scrollTo(0,0));
  assert.ok(await fresh.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await fresh.screenshot({path:path.join(shots,'mobile-recovery.png'),fullPage:true});
  assert.deepEqual(errors,[]);
  await a.close();await b.close();
  await app.close();app=null;
  await checkWalletBrowser(browser,temp);
  await checkOperatorBrowser(browser,temp);
  console.log('PASS · actual socket loss, same order after refresh, private pass in a fresh browser, zero wallet or write requests during recovery, one token transfer, matching response bytes, valid and altered receipts, normal delivery, mobile layout.');
} finally {
  try { if(browser)await browser.close(); } finally {
    try { if(app)await app.close(); } finally {
      if(path.dirname(path.resolve(temp))===tempRoot&&path.basename(temp).startsWith('claimcheck-browser-'))
        await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:150});
    }
  }
}
