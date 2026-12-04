import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as hold } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startApp } from '../server/main.mjs';
import { ROOT } from '../server/chain.mjs';

const tempRoot=path.resolve(os.tmpdir());
const temp=await fs.mkdtemp(path.join(tempRoot,'claimcheck-film-'));
const output=path.join(ROOT,'demo','claimcheck-demo.mp4');
const size={width:1440,height:960};
let app,browser;
async function caption(page,label,message) {
  // Recording subtitles on the isolated test page. Product state comes from the real server.
  await page.evaluate(({label,message})=>{
    let bar=document.getElementById('recording-caption');
    if(!bar){
      bar=document.createElement('div');bar.id='recording-caption';
      Object.assign(bar.style,{position:'fixed',bottom:'16px',left:'50%',transform:'translateX(-50%)',zIndex:'80',
        width:'max-content',maxWidth:'93vw',padding:'12px 26px',borderRadius:'12px',background:'#10281ff5',
        color:'#fff',boxShadow:'0 5px 25px #0002',textAlign:'center',pointerEvents:'none',fontSize:'19px',fontWeight:'500'});
      const labelEl=document.createElement('div');
      Object.assign(labelEl.style,{fontFamily:'IBM Plex Mono,monospace',fontSize:'11px',letterSpacing:'.12em',color:'#c3f2ab',marginBottom:'3px'});
      bar.append(labelEl,document.createElement('div'));document.body.appendChild(bar);
    }
    bar.children[0].textContent=label;bar.children[1].textContent=message;
  },{label,message});
}
async function context(){
  const ctx=await browser.newContext({viewport:size,recordVideo:{dir:temp,size},acceptDownloads:true});
  const page=await ctx.newPage();
  return {ctx,page,video:page.video()};
}
async function savePart(client,file){
  await client.ctx.close();
  await client.video.saveAs(path.join(temp,file));
}
try {
  await fs.mkdir(path.dirname(output),{recursive:true});
  app=await startApp({mode:'demo',port:0,stateDir:temp});
  try{browser=await chromium.launch({headless:true});}
  catch(e){if(!/executable doesn't exist/i.test(e.message))throw e;browser=await chromium.launch({channel:'chrome',headless:true});}
  const a=await context(), p=a.page;
  await p.goto(app.url);
  await p.locator('#network-label').filter({hasText:'Local EVM'}).waitFor();
  await p.evaluate(()=>document.fonts.ready);
  await caption(p,'BROWSER A  /  LOCAL EVM','What happens when an agent pays and the API response gets lost?');
  await hold(2600);
  const pass=path.join(temp,'film.pass.json');
  const downloading=p.waitForEvent('download');
  await p.locator('#reserve-pass').click();await (await downloading).saveAs(pass);
  await caption(p,'BROWSER A  /  BEFORE PAYMENT','Save a private pass. The receipt already contains the original response digest.');
  await hold(3300);
  await p.locator('#primary').click();
  await p.getByRole('button',{name:/Recover result/}).waitFor();
  await caption(p,'BROWSER A  /  CONNECTION LOST','The merchant closed the connection after settlement. The agent received no result.');
  await hold(3500);
  await p.locator('#secondary').click();
  await p.locator('#receipt-state').filter({hasText:'On-chain settlement'}).waitFor();
  await caption(p,'BROWSER A  /  LEDGER CHECK','The ledger confirms one payment of 0.01 test tokens.');
  await hold(3200);
  await savePart(a,'a.webm');

  const b=await context(), q=b.page;
  await q.goto(app.url+'/#archive');await q.locator('#archive-list').filter({hasText:'No orders saved'}).waitFor();
  await caption(q,'BROWSER B  /  FRESH PROFILE','This browser has no wallet connection or order history. It only has the saved pass.');
  await hold(3200);
  await q.locator('#restore-file').setInputFiles(pass);
  await q.getByRole('button',{name:/Recover result/}).waitFor();
  await caption(q,'BROWSER B  /  SAME ORDER','Restoring the pass finds the original paid order.');
  await hold(2300);
  await q.locator('#primary').click();
  await q.locator('#receipt-state').filter({hasText:'Byte-for-byte match'}).waitFor();
  await caption(q,'BROWSER B  /  VERIFIED RESPONSE','The recovered bytes match the digest saved before payment.');
  await hold(4200);
  await q.locator('#primary').click();
  await q.locator('#r-reads').filter({hasText:'2'}).waitFor();
  await caption(q,'BROWSER B  /  RETRY','Two recovery reads. One on-chain payment.');
  await hold(3800);
  const receiptFile=path.join(temp,'public-receipt.json');
  const receiptDownload=q.waitForEvent('download');
  await q.locator('#export-result').click();await (await receiptDownload).saveAs(receiptFile);
  await q.getByRole('link',{name:'Verify',exact:true}).click();
  await q.locator('#proof-file').setInputFiles(receiptFile);
  await q.locator('#verify-button').click();await q.locator('#proof-verdict.ok').waitFor();
  await caption(q,'RECEIPT VERIFICATION','A third party can check the exported result against the ledger.');
  await hold(3400);
  const altered=JSON.parse(await fs.readFile(receiptFile,'utf8'));altered.resultBody+=' ';
  await q.locator('#proof').fill(JSON.stringify(altered,null,2));await q.locator('#verify-button').click();
  await q.locator('#proof-verdict.bad').waitFor();
  await caption(q,'RECEIPT VERIFICATION','Changing one byte breaks the match.');
  await hold(3100);
  await savePart(b,'b.webm');
  await fs.writeFile(path.join(temp,'frames.ffconcat'),"ffconcat version 1.0\nfile 'a.webm'\nfile 'b.webm'\n");
  await promisify(execFile)(process.env.FFMPEG_PATH||'ffmpeg',['-y','-hide_banner','-loglevel','error','-f','concat','-safe','1',
    '-i','frames.ffconcat','-an','-c:v','libx264','-preset','veryfast','-crf','20','-vf','scale=1440:960',
    '-pix_fmt','yuv420p','-movflags','+faststart',output],{cwd:temp,timeout:150000});
  await fs.copyFile(receiptFile, path.join(ROOT, 'demo', 'recovery-receipt.json'));
  console.log('Recorded two isolated browsers and verified the receipt. '+output);
} finally {
  try{if(browser)await browser.close();}finally{
    try{if(app)await app.close();}finally{
      if(path.dirname(path.resolve(temp))===tempRoot&&path.basename(temp).startsWith('claimcheck-film-'))
        await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:150});
    }
  }
}
