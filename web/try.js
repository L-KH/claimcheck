import { formatUnits, keccak256, toUtf8Bytes } from 'ethers';
import receipt from '../demo/recovery-receipt.json';

const el = id => document.getElementById(id);
function showHash(id, hash) {
  el(id).textContent = hash.slice(0, 10) + '…' + hash.slice(-6);
  el(id).title = hash;
}

el('sample-block').textContent = 'Block ' + receipt.paidBlock;
el('sample-amount').textContent = formatUnits(receipt.amount, 18) + ' tUSD';
showHash('sample-expected', receipt.resultHash);
let reads = 0;
el('sample-recover').onclick = () => {
  const hash = keccak256(toUtf8Bytes(receipt.resultBody));
  showHash('sample-actual', hash);
  if (hash !== receipt.resultHash) {
    el('sample-verdict').className = 'bad';
    el('sample-verdict').textContent = 'The sample response failed its integrity check.';
    return;
  }
  el('sample-reads').textContent = String(++reads);
  el('sample-body').textContent = receipt.resultBody;
  el('sample-body').hidden = false;
  el('sample-verdict').textContent = 'Hash verified. Original response recovered. This visit has ' + reads + (reads === 1 ? ' recovery read.' : ' recovery reads.');
  el('sample-recover').textContent = 'Recover again';
};
