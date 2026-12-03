---
name: claimcheck-recovery
description: Reserve an Agent ID gated API response, obtain a wallet preview, and recover the original bytes after an uncertain payment.
---

# Claimcheck agent integration

Use the service origin supplied by the operator. Use HTTPS for remote services. The bundled paid resource is `GET /block-brief`. Read `GET /api/config` for the current resource, chain, asset, fixed price in token base units, receipt contract and merchant. A request to the paid resource without an order returns HTTP 402 and the `claimcheck/v1` challenge. This version uses its own HTTP 402 protocol.

1. Generate an order ID and recovery key locally with 32 cryptographically random bytes each. Encode both as `0x` followed by 64 hex digits. Keep the same order ID throughout the logical purchase. Hash the raw key bytes with Ethereum Keccak-256.
2. Send `PUT /api/orders/{orderId}` with JSON `{"buyer":"<Agent ID holder>","claimHash":"<Keccak-256 of key>"}`. Repeating this PUT with the same terms returns the same quote. Save the private pass, deployment, and quoted `resultHash` before any payment. A new order ID means a separate purchase.
3. Independently check the chain, contract, token, merchant, amount, and the calldata from the quote. The approval targets the token with the receipt contract as spender and the exact fixed price. The settlement calls `settle(orderId,resultHash,claimHash)` on the receipt contract. On BSC the wallet making that call must hold the official Agent ID.
4. In an existing authorized Binance Agentic Wallet setup, inspect `baw wallet settings --json`. Preview each applicable call with `baw contract-call preview --binanceChainId 56 --from <holder> --to <target> --value 0 --inputData <calldata> --json`. Review the decoded effects, spender, amount, fees, risk and authority changes. Obtain separate user approval before each `baw contract-call execute --requestId <approved-preview-id> --json`. Keep pairing and wallet credentials on the wallet device. [Official contract-call guide](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/external-sign.md)
5. A timeout leaves the order open. Read `GET /api/orders/{orderId}/status` or `GET /api/orders/{orderId}/result` with `Authorization: Bearer <private key from this pass>`. This key is a randomly generated Claimcheck capability. A wallet key or seed phrase has no role here. HTTP 202 means to poll the same order. On BSC the service reads the finalized block. An unavailable RPC returns a retryable error. Neither state authorizes a fresh payment.
6. On success, compare the receipt identity and payment terms, hash the UTF-8 bytes of `receipt.resultBody` and check the saved `resultHash`. To receive the original response body directly, GET the paid resource with the same Authorization header and `X-Claimcheck-Order: <orderId>`. Its `X-Result-Hash` identifies the original bytes. To verify an exported receipt without a recovery pass, `POST /api/verify` with the receipt JSON. Exported receipts contain the paid result itself.

## Local exercise

Start the local server. From the project directory run the following commands. The first command writes a new private file before making a local fixture payment and intentionally loses the response. The second uses the same file from another process.

```sh
node scripts/agent.mjs demo drill.pass.json
node scripts/agent.mjs recover drill.pass.json
```

At an operator-supplied HTTPS origin, `node scripts/agent.mjs reserve order.pass.json <buyer-address> <origin>` prepares a quote and pass. `node scripts/agent.mjs recover order.pass.json <origin>` is read-only. The CLI keeps public JSON on stdout and progress on stderr. Store private passes with owner-only access.

Portable browser passes can be imported through **Receipts → Restore a pass**. The merchant retains the original bytes off-chain. The ledger holds the buyer, order and two commitments. Recovery requires both the capability and the merchant’s available durable store.
