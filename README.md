# @rocky-wallet/headless-provider

Non-custodial, zero-dependency Node.js (≥ 20) headless provider for **Rocky Wallet**.
Exposes the CIP-0103 `request({ method, params })` interface (`canton_signMessage`, `canton_ledgerApi`, `canton_prepareExecute`) so backend scripts can sign and submit Canton transactions (including Kairo `kairo-escrow-lite-v1` swaps) without a browser UI or manual pop-up confirmations.

## Security Model

- **100% Non-custodial:** Your Ed25519 private key stays inside your own server / KMS process and is never sent to Rocky Wallet servers.
- **Allowlisted execution:** `POST /v1/dapp/commands/prepare` enforces Rocky Wallet's pinned package/choice allowlist (which already includes `kairo-escrow-lite-v1` `TradeProposalFactory_CreateTradeProposalAndAllocate`, `TradeProposal_Withdraw`, and `Allocation_Withdraw`).

## Quick Start

```js
import { createHeadlessRockyWallet } from "@rocky-wallet/headless-provider";

const wallet = createHeadlessRockyWallet({
  // 32-byte Ed25519 seed (hex/base64), PKCS#8 PEM, or custom `signRaw` for AWS KMS/HSM
  privateKey: process.env.ROCKY_WALLET_PRIVATE_KEY,
  baseUrl: "https://api-extension.rocky.exchange",
});

// 1. Discover party & authenticate via Ed25519 challenge-response
const account = await wallet.getPrimaryAccount();

// 2. Local Ed25519 message signing
const sig = await wallet.request({
  method: "canton_signMessage",
  params: { message: "challenge-from-kairo" },
});

// 3. Query active contracts (allowlisted interfaces & templates)
const holdings = await wallet.request({
  method: "canton_ledgerApi",
  params: {
    interfaceId: "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
  },
});

// 4. Prepare -> sign preparedTransactionHash locally -> execute (no UI prompt)
const { commandId, updateId } = await wallet.request({
  method: "canton_prepareExecute",
  params: [{
    commands: [/* allowlisted ExerciseCommand(s) */],
    disclosedContracts: [/* disclosed contracts */],
  }],
});
```

## Supported Methods

| Method | Behavior |
|---|---|
| `canton_connect` / `connect` | Authenticates via `POST /v1/auth/import/challenge` + Ed25519 signature + `POST /v1/auth/import` |
| `canton_listAccounts` | Returns the primary `{ partyId, publicKey, primary: true }` |
| `canton_signMessage` | Signs UTF-8 message locally with Ed25519 (returns 64-byte hex or base64 signature) |
| `canton_ledgerApi` | Calls `GET /v1/dapp/active-contracts` for allowlisted interfaces/templates |
| `canton_prepareExecute` | Calls `POST /v1/dapp/commands/prepare`, signs `preparedTransactionHash` locally, submits via `POST /v1/dapp/commands/execute` |
| `canton_getCommandStatus` | Calls `GET /v1/dapp/commands/status?commandId=...` |

## Run Tests

```bash
npm test
```
