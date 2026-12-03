import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT } from '../server/chain.mjs';
import { buildDeployment } from './deployment.mjs';
import { defaultRPC } from './deployment-quote.mjs';
import { checkDeployment } from './release-check.mjs';

const {values}=parseArgs({options:{
  merchant:{type:'string'},from:{type:'string'},price:{type:'string'},tx:{type:'string'},submit:{type:'boolean'},
}});
const plan=await buildDeployment(values.merchant,values.price);
const onchain=await checkDeployment(plan,values.from,values.tx,process.env.BSC_RPC_URL||defaultRPC);
if(onchain.state!=='finalized')throw new Error('Wait for the BSC deployment transaction to finalize, then run the same check.');
const compiler='v'+plan.compiler.split('.Emscripten')[0];
const source=await fs.readFile(path.join(ROOT,plan.verificationInput),'utf8');
const parameters={
  contractaddress:onchain.address,codeformat:'solidity-standard-json-input',contractname:plan.contract,
  compilerversion:compiler,optimizationUsed:'1',runs:'200',evmVersion:'shanghai',licenseType:'3',
  constructorArguments:plan.constructorArguments.slice(2),
};
const record={deployment:onchain,compiler,sourceInput:plan.verificationInput,parameters,
  explorer:'https://bscscan.com/address/'+onchain.address+'#code'};
console.log(JSON.stringify(record,null,2));
if(values.submit) {
  const key=process.env.ETHERSCAN_API_KEY;
  if(!key)throw new Error('Provide ETHERSCAN_API_KEY in the local environment for API submission, or upload the standard compiler input using the BscScan verification form.');
  const url=new URL('https://api.etherscan.io/v2/api');
  url.searchParams.set('chainid','56');url.searchParams.set('apikey',key);
  async function get(action,fields) {
    const endpoint=new URL(url);
    for(const [k,v] of Object.entries({module:'contract',action,...fields}))endpoint.searchParams.set(k,v);
    const response=await fetch(endpoint,{signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error('Explorer returned HTTP '+response.status+'.');
    return response.json();
  }
  const response=await fetch(url,{method:'POST',body:new URLSearchParams({
    module:'contract',action:'verifysourcecode',...parameters,sourceCode:source,
  }),signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw new Error('Explorer returned HTTP '+response.status+'.');
  const first=await response.json();
  if(first.status==='1'){
    let complete=false;
    for(let attempt=0;attempt<30;attempt++){
      await delay(3000);
      const poll=await get('checkverifystatus',{guid:first.result});
      if(poll.status==='1'){complete=true;break;}
      if(!/pending|queue|in progress/i.test(String(poll.result)))throw new Error('Explorer verification failed: '+poll.result);
    }
    if(!complete)throw new Error('Explorer still processing. Verification reference '+first.result);
  }else if(!/already verified/i.test(String(first.result)))throw new Error('Explorer rejected the source: '+first.result);
  const check=await get('getsourcecode',{address:onchain.address});
  const item=check.result?.[0];
  if(check.status!=='1'||item?.ContractName!=='Claimcheck'||!item.SourceCode||
     item.CompilerVersion!==compiler)throw new Error('BscScan has yet to return the expected verified Claimcheck source.');
  console.log('BscScan source verified at '+record.explorer);
}
