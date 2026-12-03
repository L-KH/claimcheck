import fs from 'node:fs/promises';
import path from 'node:path';
import ganache from 'ganache';
import { AbiCoder, Contract, JsonRpcProvider, keccak256, toBeHex } from 'ethers';
import { BSC_AGENT_ID, BSC_USDT, ROOT, deployLocal } from '../server/chain.mjs';
import { startApp } from '../server/main.mjs';

// A loopback chain for the production reader and wallet adapter. All token state is synthetic.
export async function openFixture(stateDir) {
  const rpc=ganache.server({logging:{quiet:true},chain:{chainId:56,networkId:56,hardfork:'shanghai'},wallet:{deterministic:true,totalAccounts:3}});
  let provider,app;
  async function close() {
    try{if(app)await app.close();}finally{provider?.destroy();await rpc.close();}
  }
  try {
    await rpc.listen(0,'127.0.0.1');
    const rpcUrl='http://127.0.0.1:'+rpc.address().port;
    provider=new JsonRpcProvider(rpcUrl,undefined,{cacheTimeout:-1,pollingInterval:60,batchMaxCount:1});
    const deployer=await provider.getSigner(0),buyerSigner=await provider.getSigner(1);
    const buyer=await buyerSigner.getAddress(),merchant=await (await provider.getSigner(2)).getAddress();
    const slot=keccak256(AbiCoder.defaultAbiCoder().encode(['address','uint256'],[buyer,0]));
    for(const [name,addr,balance] of [['LocalAgentID',BSC_AGENT_ID,1n],['LocalDollar',BSC_USDT,10n**22n]]) {
      const a=JSON.parse(await fs.readFile(path.join(ROOT,'build/contracts',name+'.json'),'utf8'));
      await provider.send('evm_setAccountCode',[addr,a.runtime]);
      await provider.send('evm_setAccountStorageAt',[addr,slot,toBeHex(balance,32)]);
    }
    const price=10n**16n;
    const ledger=await deployLocal('Claimcheck',deployer,[BSC_AGENT_ID,BSC_USDT,merchant,price]);
    app=await startApp({mode:'live',port:0,stateDir,contractAddress:ledger,rpcUrl});
    const token=new Contract(BSC_USDT,['function balanceOf(address) view returns(uint256)'],provider);
    return {app,buyer,buyerSigner,merchant,ledger,token,price,provider,rpcUrl,close};
  } catch(e) {await close();throw e;}
}
