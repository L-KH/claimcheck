export const blockBrief = {
  name: 'Block brief',
  path: '/block-brief',
  async render({ block, network }) {
    return JSON.stringify({
      product: 'Block brief', network: network.mode === 'demo' ? 'Local EVM' : 'BNB Smart Chain',
      chainId: network.chainId, height: block.number, hash: block.hash, parentHash: block.parentHash,
      timestamp: new Date(block.timestamp * 1000).toISOString(), gasUsed: block.gasUsed.toString(),
      gasLimit: block.gasLimit.toString(), utilizationBps: Number(block.gasUsed * 10000n / block.gasLimit),
    }, null, 2);
  },
};

export function validateOffer(offer) {
  if (!offer || typeof offer.name !== 'string' || !offer.name.trim() || offer.name.length > 60 ||
      !/^\/[a-z][a-z0-9-]{0,63}$/.test(offer.path) || ['/api','/assets'].includes(offer.path) ||
      typeof offer.render !== 'function') throw new Error('The offer needs a name, a single resource path, and a render function.');
  return offer;
}
