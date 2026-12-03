import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT } from '../server/chain.mjs';
const address='http://127.0.0.1:4317';
async function running() {
  let res;
  try {res=await fetch(address+'/api/config',{signal:AbortSignal.timeout(1000)});}
  catch {return false;}
  const m=await res.json().catch(()=>null);
  if(!m || m.mode!=='demo' || m.chainId!==31337 || !m.agentIdContract || !m.registry)
    throw new Error('Port 4317 is already serving another application.');
  return true;
}
if(!await running()){
  const state=path.join(ROOT,'.state');
  fs.mkdirSync(state,{recursive:true});
  const log=fs.openSync(path.join(state,'launcher.log'),'a');
  try {
    const child=spawn(process.execPath,['server/main.mjs'],{cwd:ROOT,env:{...process.env,CLAIMCHECK_MODE:'demo',PORT:'4317'},
      detached:true,windowsHide:true,stdio:['ignore',log,log]});
    child.unref();
  } finally {fs.closeSync(log);}
  let ready=false;
  for(let step=0;step<40&&!ready;step++){await delay(350);ready=await running();}
  if(!ready)throw new Error('The local demo did not start. Inspect .state/launcher.log.');
}
console.log('Claimcheck is running at '+address);
