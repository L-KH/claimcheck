# Claimcheck

An agent pays for an API call. The payment settles, but the connection drops before the answer arrives. Claimcheck lets the caller retrieve the original bytes using a saved private pass. Every retry checks the same paid order. A second browser can recover the response with no wallet connected.

[Test recovery without a wallet](https://claimcheck.169-58-115-240.sslip.io/try) or [watch the 34-second recording](./demo/claimcheck-demo.mp4). The interactive test replays a settled local-chain order and recomputes the original response hash in your browser. It uses no funds and makes no wallet requests.

## BNB Smart Chain mainnet pilot

A tester reported a MetaMask phishing warning when connecting to the public pilot. If your wallet shows that warning, cancel the connection. [MetaMask domain review](https://github.com/MetaMask/eth-phishing-detect/issues/319744)

An Agent ID holder can buy a block brief for **0.01 USDT** plus BNB network fees. **Connect wallet** opens a list of installed wallets. Choosing one requests its public address for the BSC Agent ID check. Token approval and payment each require a separate user action on BSC. The Agentic Wallet address option prepares Binance App previews. Save the private recovery pass before paying. If the response is lost, use the same pass to recover the original brief. [Open the live pilot](https://claimcheck.169-58-115-240.sslip.io/)

To try recovery in a fresh browser, open the pilot, choose **Receipts → Restore a pass**, import your saved file and choose **Recover result**. You can report which step worked or share your public settlement transaction hash. Keep the pass private because it grants access to the paid result.

The Claimcheck contract is `0xe6Fe910c98CF77fc64C0BF3B638A10fe15bf0798` on chain 56. BscScan verified the published Solidity source as an exact match. [Verified contract](https://bscscan.com/address/0xe6Fe910c98CF77fc64C0BF3B638A10fe15bf0798#code) · [Deployment transaction](https://bscscan.com/tx/0xf63dd5d0c0506500f9f2ca2f5d145a2e3150089bff51c5d56a29446ba3667658)

**Contract permissions.** The contract has zero administrative roles. The price, merchant, payment token and Agent ID registry are fixed at deployment. Its sole state-changing function, `settle`, checks the calling wallet's Agent ID and transfers the fixed price directly from that buyer to the merchant. The merchant runs the API and stores the original response bytes.

## Run locally

Use Node.js 20.18 or newer and npm. On Windows, double-click **Start Claimcheck.cmd**. It opens the local workbench and reuses an existing instance. For a terminal launch, run these commands in this directory.

```sh
npm ci
npm start
```

Open [the recovery lab](http://127.0.0.1:4317/). The default binds to loopback and deploys a local Agent ID fixture, test token and the real Claimcheck contract to a persistent EVM, chain ID 31337. The demonstration price is 0.01 tUSD. No account or real funds are required.

## The 45-second demo

1. Leave **Drop response** selected. Choose **Save pass before paying**. The receipt shows the digest reserved before any payment.
2. Click **Run payment**, then **Check settlement**. The server closes the HTTP connection after the ERC-20 transfer settles. The receipt shows one on-chain payment even though the caller has no API response.
3. In a second browser profile or private window, open the same local address. Under **Receipts**, choose **Restore a pass** and load the downloaded private file. Click **Recover result**. The two digests match and the original block brief appears. Click **Recover again**. The read count rises and the payment count stays at one.
4. **Download receipt**, then open **Verify**. Verification checks the received bytes and the on-chain commitments using the configured RPC. Change a character inside `resultBody` and verify again to see the mismatch. A shared receipt contains the paid content. A private pass grants access to it.

## For a pilot team

Claimcheck exposes one fixed-price, read-only JSON offer per deployment. The included offer snapshots an actual block. A merchant can supply its own renderer when starting the service. Persist the same database and keep the offer name and path stable across restarts.

```js
import { startApp } from './server/main.mjs';

await startApp({
  offer: {
    name: 'Agent quote',
    path: '/agent-quote',
    async render({ orderId, buyer, block, network }) {
      // Return the exact JSON text from your own read-only quote service.
      return JSON.stringify({ orderId, buyer, chainId: network.chainId, height: block.number });
    },
  },
});
```

A reservation freezes at most 16 KiB of UTF-8 JSON before charging. Recovery serves that text even if the merchant's latest price, block or API answer changes. A renderer should tolerate being invoked again after a crash before the first successful reservation. Perform no transfers, trading or other side effects inside the renderer. The merchant computes a response before payment and should budget reservation capacity accordingly. The server is single-process with one durable LevelDB writer per deployment.

A CLI agent can experience the dropped connection and reuse its saved pass. The file name must be new for the first command.

```sh
node scripts/agent.mjs demo drill.pass.json
node scripts/agent.mjs recover drill.pass.json
```

The same CLI can reserve an order for a real Agent ID holder and later recover using the existing pass. The reserve command outputs independently checked, unsigned calldata. The wallet operator reviews and confirms the transaction separately. See the [agent integration guide](./skill.md).

## What the ledger proves

The receipt contract fixes a merchant, a token, an Agent ID registry and a price at deployment. It checks the calling wallet's Agent ID balance and records the response commitment and capability commitment before transferring the exact token amount. A failed transfer reverts the entire transaction. A successful settlement key is `(chain, receipt contract, buyer, orderId)`. Reusing that key cannot collect a second token payment. A deliberately resubmitted transaction can still cost gas. A fresh order ID, a different wallet or a payment outside Claimcheck is a different purchase.

The recovery pass contains a random 256-bit bearer secret. Only its Keccak-256 commitment reaches the chain. Anyone who obtains a pass can read that order. Preserve both the pass and the merchant's response store. A digest alone cannot reconstruct lost content, guarantee merchant uptime or prove that the API's information is correct. The verifier can check an exported receipt against the ledger without looking the order up in the merchant database.

## BSC release

The real network adapter expects BNB Smart Chain mainnet, chain ID 56, the official Agent ID at `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` and BSC USDT at `0x55d398326f99059ff775485246999027b3197955`. The following command generates unsigned contract-creation data and verifier arguments for your chosen merchant and price.

```sh
npm run deployment -- --merchant <your-merchant-address> --price 0.01
```

The command works offline. Review the immutable recipient and price before deploying from your own wallet. Verify the production contract on BscScan with `build/contracts/standard-input.json`, the constructor arguments printed by the command, Solidity 0.8.28, optimizer 200 and Shanghai EVM. The deployment contract is `contracts/Claimcheck.sol:Claimcheck`.

For a current BSC fee quote, use the public address of the intended signer. The local review page checks the address and chain again, displays the estimated fee and a maximum based on a 20% gas-limit cushion, and opens the wallet only when its operator clicks the review button. Its HTTP server binds to loopback. The public merchant application has no deployment endpoint.

```sh
node scripts/deployment-quote.mjs --merchant <recipient> --from <signer> --price 0.01
node scripts/sign-local.mjs --merchant <recipient> --from <signer> --price 0.01
```

After signing, the operator can check the finalized transaction against the expected signer, exact creation bytecode, runtime and four immutable values. Use the resulting parameters and standard JSON input in the BscScan form. For automated submission with an operator-provided `ETHERSCAN_API_KEY`, append `--submit`. The script then checks the source and compiler returned by the explorer. [BscScan source verification](https://bscscan.com/verifyContract) · [Verification API](https://docs.etherscan.io/api-reference/endpoint/verifysourcecode)

```sh
node scripts/verify-bsc.mjs --merchant <recipient> --from <signer> --price 0.01 --tx <deployment-hash>
```

For live service, set `CLAIMCHECK_MODE=live`, `CLAIMCHECK_ADDRESS`, `BSC_RPC_URL` and a persistent `CLAIMCHECK_DATA` directory, then start the server. Put the operator-managed HTTPS reverse proxy on the same origin and preserve the original Host header. The RPC must support the `finalized` tag. Startup checks the network, deployed runtime bytecode, identity registry and settlement token. The server has read-only RPC access. Live payments come from an Agent ID holder's wallet via reviewed Agentic Wallet previews or an injected wallet.

The included systemd unit runs the service as an isolated user and keeps its LevelDB in `/var/lib/claimcheck`. The nginx template expects a dedicated hostname, a TLS certificate named `claimcheck`, and the release at `/opt/claimcheck/current`. While the mainnet service is offline, the public root shows the recorded demo and payment endpoints return HTTP 503.

The hackathon counts distinct Agent ID addresses interacting on mainnet. Public source, a working deployment, BscScan verification and genuine participation belong in the submission evidence. [Official hackathon rules](https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf)

## Verification

```sh
npm test
npx playwright-core install chromium
npm run test:ui
```

The integration suite checks an actual local ERC-20 transfer, a deliberately lost response, five concurrent recoveries, duplicate settlement, invalid receipts, restarts, a custom merchant offer, a second CLI process and reproducible BscScan compiler input. A separate chain-56 fixture exercises finalized reads with the live service adapter. It also checks the recovery of a missing transaction hash from the indexed settlement event in the paid block.

The browser suite uses independent Chromium profiles, checks zero write requests during recovery, exercises both delivery modes, and checks the mobile layout. It also exercises the injected-wallet flow and Agentic Wallet preview generation using local fixtures. UI screenshots are written under `test-results/`. A locally installed Chrome also works when bundled Chromium is unavailable. To record a new demo with the same UI, run `npm run demo:record` with Chromium and FFmpeg installed. Set `FFMPEG_PATH` when FFmpeg is outside your executable search path.

Released under the [MIT license](./LICENSE).
