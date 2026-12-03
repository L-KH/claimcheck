import { Interface, isHexString, keccak256, toUtf8Bytes } from 'ethers';

const token = new Interface(['function approve(address,uint256)']);
const ledger = new Interface(['function settle(bytes32,bytes32,bytes32)']);

export function checkQuote(q, market, orderId, buyer, key) {
  const claimHash = keccak256(key);
  if (!q || !isHexString(q.resultHash,32) || q.id !== orderId || q.buyer !== buyer ||
      q.claimHash !== claimHash || q.chainId !== market.chainId || q.registry !== market.registry ||
      q.merchant !== market.merchant || q.token !== market.token || q.amount !== market.price ||
      q.approve?.to !== market.token || q.approve?.value !== '0x0' ||
      q.approve?.data !== token.encodeFunctionData('approve',[market.registry,market.price]) ||
      q.settle?.to !== market.registry || q.settle?.value !== '0x0' ||
      q.settle?.data !== ledger.encodeFunctionData('settle',[orderId,q.resultHash,claimHash]))
    throw new Error('Order terms or transaction data disagree with this deployment.');
}

export function checkResult(p, market, orderId, buyer, key, reservedHash) {
  if (!p || p.schema !== 'claimcheck/v1' || p.agent !== buyer || p.orderId !== orderId ||
      p.chainId !== market.chainId || p.registry !== market.registry || p.claimHash !== keccak256(key) ||
      (reservedHash !== undefined && p.resultHash !== reservedHash) || p.amount !== market.price ||
      p.token !== market.token || p.merchant !== market.merchant || typeof p.resultBody !== 'string' ||
      keccak256(toUtf8Bytes(p.resultBody)) !== p.resultHash)
    throw new Error('The recovered response or payment terms do not match this order.');
}
