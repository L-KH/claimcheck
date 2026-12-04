// Prefer announced providers. The browser default can belong to a different extension.
const announced = new Map();
let watching = false;

export function discoverWallets(onChange) {
  if (!watching) {
    watching = true;
    window.addEventListener('eip6963:announceProvider', ({ detail }) => {
      const provider = detail?.provider;
      const name = detail?.info?.name;
      if (typeof provider?.request !== 'function' || typeof name !== 'string' || !name.trim() || announced.has(provider)) return;
      announced.set(provider, name.trim().slice(0, 64));
      onChange();
    });
  }
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

export function installedWallets() {
  if (announced.size) return Array.from(announced, ([provider, name]) => ({ provider, name }));
  const legacy = window.ethereum;
  const candidates = Array.isArray(legacy?.providers) && legacy.providers.length ? legacy.providers : [legacy];
  return [...new Set(candidates)].filter(provider => typeof provider?.request === 'function').map((provider, index) => {
    const name = provider.isPhantom ? 'Phantom' : provider.isMetaMask ? 'MetaMask' :
      candidates.length === 1 ? 'Browser wallet' : 'Browser wallet ' + (index + 1);
    return { provider, name };
  });
}
