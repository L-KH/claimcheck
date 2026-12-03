import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { AbiCoder, ContractFactory, getAddress, parseUnits, ZeroAddress } from 'ethers';
import { BSC_AGENT_ID, BSC_USDT, ROOT } from '../server/chain.mjs';

export async function buildDeployment(recipient, price) {
  if (!recipient || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(price ?? ''))
    throw new Error('Supply --merchant <recipient address> and --price <positive USDT amount>.');
  const merchant = getAddress(recipient);
  const units = parseUnits(price,18);
  if (merchant === ZeroAddress || units <= 0n) throw new Error('Choose a nonzero recipient and price.');
  const a = JSON.parse(await fs.readFile(path.join(ROOT,'build/contracts/Claimcheck.json'),'utf8'));
  const args = [BSC_AGENT_ID,BSC_USDT,merchant,units];
  const unsigned = await new ContractFactory(a.abi,a.bytecode).getDeployTransaction(...args);
  return {
    chainId:56, compiler:a.compiler, contract:'contracts/Claimcheck.sol:Claimcheck',
    merchant, usdtPrice:price, agentID:BSC_AGENT_ID, token:BSC_USDT,
    constructorArguments:AbiCoder.defaultAbiCoder().encode(['address','address','address','uint256'],args),
    verificationInput:'build/contracts/standard-input.json',
    unsigned:{chainId:56,to:null,value:'0x0',data:unsigned.data},
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options:{merchant:{type:'string'},price:{type:'string'}} });
  console.log(JSON.stringify(await buildDeployment(values.merchant,values.price),null,2));
}
