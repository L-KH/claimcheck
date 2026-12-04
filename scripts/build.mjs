import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const sources = {};
for (const name of ['contracts/Claimcheck.sol', 'contracts/local/Fixtures.sol']) {
  sources[name] = { content: await fs.readFile(path.join(root, name), 'utf8') };
}
const settings = {
  evmVersion: 'shanghai',
  optimizer: { enabled: true, runs: 200 },
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'] } },
};
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })));
for (const message of output.errors ?? []) {
  if (message.severity === 'error') throw new Error(message.formattedMessage);
}
await fs.mkdir(path.join(root, 'build/contracts'), { recursive: true });
for (const contracts of Object.values(output.contracts)) {
  for (const [name, artifact] of Object.entries(contracts)) {
    if (!artifact.evm.bytecode.object) continue;
    await fs.writeFile(path.join(root, 'build/contracts', name + '.json'), JSON.stringify({
      contractName: name, compiler: solc.version(), abi: artifact.abi,
      bytecode: '0x' + artifact.evm.bytecode.object,
      runtime: '0x' + artifact.evm.deployedBytecode.object,
      immutables: Object.values(artifact.evm.deployedBytecode.immutableReferences).flat(),
    }, null, 2));
  }
}
await fs.writeFile(path.join(root, 'build/contracts/standard-input.json'),
  JSON.stringify({ language: 'Solidity', sources: { 'contracts/Claimcheck.sol': sources['contracts/Claimcheck.sol'] }, settings }, null, 2));
await build({
  absWorkingDir: root, entryPoints: ['web/app.js','web/try.js','web/style.css'], bundle: true, minify: true,
  format: 'esm', target: 'es2022', outdir: 'build/site', loader: { '.woff2': 'file', '.woff': 'file' },
  assetNames: 'assets/[name]-[hash]', logLevel: 'warning',
});
for (const page of ['index.html', 'try.html']) {
  await fs.copyFile(path.join(root, 'web', page), path.join(root, 'build/site', page));
}
console.log('Built Claimcheck, local fixtures, BscScan compiler input, and web app.');
