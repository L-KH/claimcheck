import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserProvider, Contract, ContractFactory, JsonRpcProvider, getAddress, parseUnits, toQuantity } from 'ethers';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const BSC_AGENT_ID = getAddress('0x60b9262456de011f7d15a54cdd8c48baaa8b022f');
export const BSC_USDT = getAddress('0x55d398326f99059ff775485246999027b3197955');
const erc20 = [
  'function balanceOf(address) view returns(uint256)', 'function decimals() view returns(uint8)',
  'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
];
const artifact = async name => JSON.parse(await fs.readFile(path.join(ROOT, 'build/contracts', name + '.json'),'utf8'));
export async function deployLocal(name, signer, args) {
  const a = await artifact(name);
  const c = await new ContractFactory(a.abi, a.bytecode, signer).deploy(...args);
  await c.waitForDeployment();
  return c.target;
}

export async function openChain({ mode, stateDir, rpcUrl, contractAddress }, db) {
  let engine, signer, agent, addresses, provider;
  try {
    if (mode === 'demo') {
      const { default: ganache } = await import('ganache');
      engine = ganache.provider({
        logging: { quiet: true }, database: { dbPath: path.join(stateDir, 'evm') },
        chain: { chainId: 31337, networkId: 31337, hardfork: 'shanghai' },
        wallet: { deterministic: true, totalAccounts: 3 }, miner: { instamine: 'eager' },
      });
      provider = new BrowserProvider(engine, undefined, { cacheTimeout: -1, pollingInterval: 70 });
      const deployer = await provider.getSigner(0);
      signer = await provider.getSigner(1);
      agent = await signer.getAddress();
      addresses = await db.get('market');
      if (!addresses) {
        const merchant = await (await provider.getSigner(2)).getAddress();
        const id = await deployLocal('LocalAgentID', deployer, [agent]);
        const token = await deployLocal('LocalDollar', deployer, [agent]);
        const registry = await deployLocal('Claimcheck', deployer, [id, token, merchant, parseUnits('0.01',18)]);
        addresses = { registry };
        await db.put('market', addresses);
      }
    } else {
      if (mode !== 'live' || !rpcUrl || !contractAddress) throw new Error('Live mode requires BSC_RPC_URL and CLAIMCHECK_ADDRESS.');
      provider = new JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1, batchMaxCount: 1 });
      if ((await provider.getNetwork()).chainId !== 56n) throw new Error('Expected BSC mainnet, chain ID 56.');
      addresses = { registry: getAddress(contractAddress) };
    }
    const compiled = await artifact('Claimcheck');
    const deployed = (await provider.getCode(addresses.registry)).slice(2).toLowerCase();
    const actual = [...deployed];
    for (const { start, length } of compiled.immutables) actual.fill('0',start * 2,(start + length) * 2);
    if (actual.join('') !== compiled.runtime.slice(2).toLowerCase()) throw new Error('Registry runtime does not match this build of Claimcheck.');
    const registry = new Contract(addresses.registry, compiled.abi, provider);
    const [id, token, merchant, price] = await Promise.all([registry.agentID(), registry.token(), registry.merchant(), registry.price()]);
    if (mode === 'live' && (id !== BSC_AGENT_ID || token !== BSC_USDT)) throw new Error('Live registry must use the official BSC Agent ID and configured BSC USDT.');
    const dollar = new Contract(token, erc20, provider);
    const identity = new Contract(id, ['function balanceOf(address) view returns(uint256)'],provider);
    const decimals = Number(await dollar.decimals());
    const config = { mode, chainId: mode === 'demo' ? 31337 : 56, registry: registry.target, agentIdContract: id, token, merchant,
      price: price.toString(), decimals, symbol: mode === 'demo' ? 'tUSD' : 'USDT', demoAgent: agent ?? null };
    async function confirmedBlock() {
      const block = await provider.getBlock(mode === 'demo' ? 'latest' : 'finalized');
      if (!block || !block.hash) throw new Error('A confirmed chain head is unavailable.');
      return block;
    }
    await confirmedBlock();
    return {
      config, provider, registry, dollar, identity, signer, confirmedBlock,
      async read(buyer, orderId) {
        const head = await confirmedBlock();
        const r = await registry.receipts(buyer, orderId, { blockTag: toQuantity(head.number) });
        return { resultHash:r.resultHash, claimHash:r.claimHash, paidBlock:Number(r.paidBlock), checkedBlock:head.number };
      },
      async findSettlementTx(record, blockNumber) {
        const filter = registry.filters.Settled(record.buyer,record.id);
        const events = await registry.queryFilter(filter,blockNumber,blockNumber);
        return events.find(e => e.args?.resultHash === record.resultHash && e.args?.claimHash === record.claimHash)?.transactionHash ?? null;
      },
      async close() { provider.destroy(); if (engine) await engine.disconnect(); },
    };
  } catch (err) {
    provider?.destroy();
    if (engine) await engine.disconnect();
    throw err;
  }
}
