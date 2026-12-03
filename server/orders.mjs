import { getAddress, isAddress, isHexString, keccak256, toUtf8Bytes, ZeroHash } from 'ethers';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const reject = (code, text) => { throw new HttpError(code, text); };
const bytes32 = x => typeof x === 'string' && isHexString(x,32) && x !== ZeroHash;
const addr = x => typeof x === 'string' && isAddress(x);

function serial() {
  const tails = new Map();
  return async (key, run) => {
    const current = (tails.get(key) ?? Promise.resolve()).then(run);
    const tail = current.catch(() => {});
    tails.set(key, tail);
    try { return await current; }
    finally { if (tails.get(key) === tail) tails.delete(key); }
  };
}

export function makeOrders(db, chain, offer) {
  const { config } = chain;
  const locked = serial();
  const orderKey = id => 'order!' + id.toLowerCase();
  const publicOrder = ({ id, buyer, claimHash, resultHash, createdAt }) => ({
    id, buyer, claimHash, resultHash, createdAt, service: offer.name, chainId: config.chainId,
    registry:config.registry, token:config.token, merchant:config.merchant, amount:config.price,
    approve: { to:config.token, data:chain.dollar.interface.encodeFunctionData('approve',[config.registry, config.price]), value:'0x0' },
    settle: { to:config.registry, data:chain.registry.interface.encodeFunctionData('settle',[id,resultHash,claimHash]), value:'0x0' },
  });
  async function create(id, input) {
    if (!bytes32(id) || !addr(input.buyer) || !bytes32(input.claimHash)) reject(400,'Use a valid Agent ID holder address, order ID, and claim commitment.');
    id = id.toLowerCase();
    const buyer = getAddress(input.buyer), claimHash = input.claimHash.toLowerCase();
    return locked(orderKey(id), async () => {
      const existing = await db.get(orderKey(id));
      if (existing) {
        if (existing.buyer !== buyer || existing.claimHash !== claimHash) reject(409,'This order ID already has different terms.');
        return publicOrder(existing);
      }
      if (await chain.identity.balanceOf(buyer) === 0n) reject(403,'This wallet does not hold an Agent ID in this network.');
      const block = await chain.confirmedBlock();
      const resultBody = await offer.render({ orderId:id, buyer, block, network:config });
      if (typeof resultBody !== 'string' || Buffer.byteLength(resultBody,'utf8') > 16384)
        reject(502,'The merchant must supply a JSON response of at most 16 KiB.');
      try { JSON.parse(resultBody); } catch { reject(502,'The merchant returned an invalid JSON response.'); }
      const record = { id, buyer, claimHash, resultBody, resultHash:keccak256(toUtf8Bytes(resultBody)), createdAt:new Date().toISOString() };
      await db.put(orderKey(id),record,{ sync:true });
      return publicOrder(record);
    });
  }
  async function authorized(id, key) {
    if (!bytes32(key)) reject(401,'A recovery key is required.');
    const record = await db.get(orderKey(id));
    if (!record || record.claimHash !== keccak256(key)) reject(403,'This recovery key does not open that order.');
    return record;
  }
  async function status(record, locateTransaction = false) {
    const onchain = await chain.read(record.buyer,record.id);
    if (!onchain.paidBlock) return { state:'waiting', checkedBlock:onchain.checkedBlock };
    if (onchain.resultHash !== record.resultHash || onchain.claimHash !== record.claimHash)
      reject(409,'The on-chain commitments differ from this order. Keep the order and review its terms.');
    let txHash = record.txHash ?? null;
    if (!txHash && locateTransaction) {
      try { txHash = await chain.findSettlementTx(record,onchain.paidBlock); }
      catch { /* A provider may lack event logs. The finalized receipt still verifies. */ }
    }
    return { state:'settled', paidBlock:onchain.paidBlock, checkedBlock:onchain.checkedBlock, txHash };
  }
  function bundle(record, settled) {
    if (keccak256(toUtf8Bytes(record.resultBody)) !== record.resultHash) reject(500,'Stored response failed its integrity check.');
    return { schema:'claimcheck/v1', chainId:config.chainId, registry:config.registry, agent:record.buyer, orderId:record.id,
      merchant:config.merchant, token:config.token, amount:config.price, paidBlock:settled.paidBlock,
      claimHash:record.claimHash, resultHash:record.resultHash, resultBody:record.resultBody };
  }
  async function recover(id, key) {
    const record = await authorized(id,key);
    const settled = await status(record);
    if (settled.state === 'waiting') return { state:'waiting', checkedBlock:settled.checkedBlock };
    return { ...settled, receipt:bundle(record,settled) };
  }
  async function demoPay(id, key) {
    if (config.mode !== 'demo') reject(404,'Unknown route.');
    // All demo orders share one fixture wallet and its exact-amount allowance.
    return locked('local-wallet',async () => {
      const record = await authorized(id,key);
      if (record.buyer !== config.demoAgent) reject(403,'The demo can use only its local fixture wallet.');
      const seen = await status(record);
      if (seen.state === 'waiting') {
        const exact = BigInt(config.price);
        const spender = chain.dollar.connect(chain.signer);
        if (await chain.dollar.allowance(record.buyer,config.registry) !== exact)
          await (await spender.approve(config.registry, exact)).wait();
        const settlement = await chain.registry.connect(chain.signer).settle(id,record.resultHash,record.claimHash);
        await settlement.wait();
        record.txHash = settlement.hash;
        await db.put(orderKey(id),record,{ sync:true });
      }
      return recover(id,key);
    });
  }
  async function verify(receipt) {
    const invalid = reason => ({ valid:false, reason });
    if (!receipt || receipt.schema !== 'claimcheck/v1' || receipt.chainId !== config.chainId ||
        !addr(receipt.registry) || getAddress(receipt.registry) !== config.registry)
      return invalid('This receipt belongs to a different chain or registry.');
    if (!addr(receipt.agent) || !bytes32(receipt.orderId) || !bytes32(receipt.resultHash) ||
        !bytes32(receipt.claimHash) || typeof receipt.resultBody !== 'string') return invalid('Receipt fields are incomplete.');
    if (receipt.merchant !== config.merchant || receipt.token !== config.token || receipt.amount !== config.price)
      return invalid('Merchant, payment asset, or amount differs from the deployed contract.');
    if (keccak256(toUtf8Bytes(receipt.resultBody)) !== receipt.resultHash)
      return invalid('The response bytes do not match the receipt digest.');
    const raw = await chain.read(receipt.agent,receipt.orderId);
    if (!raw.paidBlock || raw.paidBlock !== receipt.paidBlock || raw.claimHash !== receipt.claimHash || raw.resultHash !== receipt.resultHash)
      return invalid('The finalized ledger does not contain these commitments.');
    return { valid:true, paidBlock:raw.paidBlock, checkedBlock:raw.checkedBlock, resultHash:raw.resultHash };
  }
  return { create, authorized, publicOrder, status, recover, demoPay, verify };
}
