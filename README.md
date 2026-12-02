<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo-light.svg" />
    <img alt="Rocky Wallet" src="./assets/logo-light.svg" width="220" />
  </picture>

  <h1>Rocky Wallet Headless Provider</h1>
  <p>
    <strong>Production-grade, non-custodial, zero-dependency CIP-0103 headless wallet SDK for Canton Network</strong>
  </p>

  <p>
    <a href="https://github.com/BTC-owner/Rocky.SDK/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20.0.0-339933?logo=node.js&logoColor=white" alt="Node.js >= 20" />
    <img src="https://img.shields.io/badge/Dependencies-0-brightgreen" alt="Zero Dependencies" />
    <img src="https://img.shields.io/badge/Protocol-CIP--0103-orange" alt="CIP-0103" />
    <img src="https://img.shields.io/badge/Network-Canton%20Mainnet-111827" alt="Canton Mainnet" />
    <img src="https://img.shields.io/badge/TypeScript-Included-3178C6?logo=typescript&logoColor=white" alt="TypeScript Ready" />
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> •
    <a href="#architecture--security-model">Architecture</a> •
    <a href="#api-reference">API Reference</a> •
    <a href="#aws-kms--hsm-integration">KMS / HSM</a> •
    <a href="#allowlisted-contracts">Allowlist</a> •
    <a href="#license">License</a>
  </p>
</div>

---

## Overview

`@rocky-wallet/headless-provider` enables server-side scripts, trading bots, and institutional backend services to interact with Canton dApps (such as **Kairo** and **Rocky Exchange**) **without a browser UI or manual per-transaction pop-up confirmations**.

It exposes the standard CIP-0103 `request({ method, params })` interface—specifically `canton_signMessage`, `canton_ledgerApi`, and `canton_prepareExecute`—while keeping **100% of cryptographic signing local** inside your own process, AWS KMS, or HSM.

### Key Features

- **100% Non-Custodial:** Ed25519 private keys never leave your runtime environment. Only public keys and raw signatures are transmitted.
- **Zero Runtime Dependencies:** Built strictly on Node.js built-in `node:crypto` and `fetch` (Node.js `>= 20`), minimizing supply-chain attack surface.
- **Drop-In CIP-0103 Interface:** Supports `canton_connect`, `canton_listAccounts`, `canton_signMessage`, `canton_ledgerApi`, `canton_prepareExecute`, and `canton_getCommandStatus`.
- **Automatic Session Management:** Authenticates via Ed25519 challenge-response (`POST /v1/auth/import/challenge` → `POST /v1/auth/import`) and transparently re-authenticates on HTTP `401`.
- **KMS / HSM Ready:** Accepts raw 32-byte seeds (hex/base64), PKCS#8 PEM, Node `KeyObject`, or an async `signRaw(bytes)` callback for AWS KMS / GCP KMS / hardware modules.
- **Fail-Closed Allowlist:** Backed by Rocky Wallet's pinned package-ID and choice allowlist (including `kairo-escrow-lite-v1` and `rocky-spot-order`).

---

## Architecture & Security Model

```mermaid
sequenceDiagram
    autonumber
    participant Script as Your Headless Script / KMS
    participant SDK as @rocky-wallet/headless-provider
    participant API as Rocky Wallet Backend<br/>(api-extension.rocky.exchange)
    participant Canton as Canton Mainnet Ledger

    Note over Script,SDK: Private key stays strictly local

    SDK->>API: POST /v1/auth/import/challenge (public_key)
    API-->>SDK: challengeToken + message
    SDK->>Script: Ed25519 sign(message)
    SDK->>API: POST /v1/auth/import (challenge_token, signature)
    API-->>SDK: Bearer sessionToken + partyId

    Script->>SDK: request({ method: "canton_prepareExecute", params })
    SDK->>API: POST /v1/dapp/commands/prepare (allowlisted ExerciseCommands)
    API->>Canton: /v2/interactive-submission/prepare
    Canton-->>API: preparedTransaction + preparedTransactionHash
    API-->>SDK: commandId + preparedTransaction + preparedTransactionHash

    SDK->>Script: Ed25519 sign(base64Decode(preparedTransactionHash))
    SDK->>API: POST /v1/dapp/commands/execute (commandId, signedTxHash)
    API->>Canton: /v2/interactive-submission/executeAndWaitForTransaction
    Canton-->>API: updateId (confirmed)
    API-->>SDK: { commandId, updateId }
    SDK-->>Script: { commandId, updateId, status: "confirmed" }
```

---

## Prerequisites

- **Node.js `>= 20.0.0`** (ESM + native `fetch` + native Ed25519 `node:crypto`)
- An onboarded **Rocky Wallet** Canton party and its corresponding **Ed25519 private key** (or KMS key)

---

## Installation

Install directly from GitHub:

```bash
npm install github:BTC-owner/Rocky.SDK
```

Or clone the repository:

```bash
git clone https://github.com/BTC-owner/Rocky.SDK.git
cd Rocky.SDK
npm test
```

---

## Quick Start

```js
import { createHeadlessRockyWallet } from "@rocky-wallet/headless-provider";

const wallet = createHeadlessRockyWallet({
  // Accepts 32-byte Ed25519 seed (hex or base64), 64-byte keypair, PKCS#8 PEM, or KeyObject
  privateKey: process.env.ROCKY_WALLET_PRIVATE_KEY,
  baseUrl: "https://api-extension.rocky.exchange",
});

// 1. Authenticate headlessly & discover your Canton partyId
const account = await wallet.getPrimaryAccount();
console.log("Party ID:", account.partyId);

// 2. Sign a login/auth challenge locally (`canton_signMessage`)
const signature = await wallet.request({
  method: "canton_signMessage",
  params: { message: "Sign in to Kairo" },
});

// 3. Query active token holdings (`canton_ledgerApi`)
const holdings = await wallet.request({
  method: "canton_ledgerApi",
  params: {
    interfaceId: "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
  },
});

// 4. Prepare, sign locally, and submit a transaction (`canton_prepareExecute`)
const { commandId, updateId } = await wallet.request({
  method: "canton_prepareExecute",
  params: [
    {
      commands: [
        {
          ExerciseCommand: {
            templateId:
              "b040704b08b4b978ef0eccf64cde519e78719b7d831eeed1989f96051360851a:Kairo.Escrow.TradeProposalFactory:TradeProposalFactory",
            contractId: "<factoryContractId>",
            choice: "TradeProposalFactory_CreateTradeProposalAndAllocate",
            choiceArgument: {
              /* Kairo swap arguments */
            },
          },
        },
      ],
      disclosedContracts: [
        /* disclosed contracts from dApp & token registry */
      ],
    },
  ],
});

console.log("Confirmed on Canton:", { commandId, updateId });
```

See a complete runnable script in [`examples/kairo-swap.mjs`](./examples/kairo-swap.mjs).

---

## AWS KMS / HSM Integration

For institutional setups where private keys reside in **AWS KMS** (`ECC_NIST_EDWARDS25519` / `ED25519_SHA_512`) or an on-prem HSM, pass `publicKeyHex` and an async `signRaw` callback instead of `privateKey`:

```js
import { KMSClient, SignCommand } from "@aws-sdk/client-kms";
import { createHeadlessRockyWallet } from "@rocky-wallet/headless-provider";

const kms = new KMSClient({ region: "ap-northeast-1" });

const wallet = createHeadlessRockyWallet({
  publicKeyHex: process.env.WALLET_PUBLIC_KEY_HEX, // 64 hex chars
  signRaw: async (bytes) => {
    const out = await kms.send(
      new SignCommand({
        KeyId: process.env.CANTON_KMS_KEY_ARN,
        Message: bytes,
        MessageType: "RAW",
        SigningAlgorithm: "ED25519_SHA_512",
      }),
    );
    return Buffer.from(out.Signature);
  },
});
```

---

## Configuration Options

`createHeadlessRockyWallet(options)` accepts the following options:

| Option | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `privateKey` | `string \| Buffer \| KeyObject` | Yes* | — | Ed25519 private key: 32-byte seed (hex/base64), 64-byte keypair, PKCS#8 PEM, or `KeyObject`. (*Omit if using `signRaw`.) |
| `signRaw` | `(bytes: Buffer) => Promise<Buffer>` | Yes* | — | Custom async raw Ed25519 signer for KMS/HSM. Must be paired with `publicKeyHex`. |
| `publicKeyHex` | `string` | Conditional | — | 64-char hex raw Ed25519 public key (required when using `signRaw`). |
| `baseUrl` | `string` | No | `https://api-extension.rocky.exchange` | Rocky Wallet backend API base URL. |
| `partyId` | `string` | No | Auto-discovered | Canton party ID. Auto-discovered from public key fingerprint if omitted. |
| `rockyAlias` | `string` | No | Auto-discovered | Rocky Wallet alias (only needed when binding a brand-new external party). |
| `sessionToken` | `string` | No | — | Optional pre-existing Bearer session token (disables auto-login). |
| `chainId` | `string` | No | `canton:production` | CAIP-2 chain identifier. |
| `messageSignatureEncoding` | `"hex" \| "base64"` | No | `"hex"` | Output encoding for `canton_signMessage`. |
| `fetchImpl` | `typeof fetch` | No | `globalThis.fetch` | Custom `fetch` implementation (e.g. proxy or test mock). |

---

## API Reference

### `wallet.request({ method, params, chainId })`

| Method | Aliases | Parameters | Returns |
| --- | --- | --- | --- |
| `canton_connect` | `connect`, `status` | — | `{ isConnected, chainId, partyId, publicKey }` |
| `canton_listAccounts` | `listAccounts` | — | `[{ partyId, primary: true, publicKey, signingProviderId }]` |
| `canton_signMessage` | `signMessage` | `{ message: string }` or `string` | 64-byte Ed25519 signature (`hex` or `base64`) |
| `canton_ledgerApi` | `ledgerApi` | `{ interfaceId \| templateId, limit?, pageToken? }` or CIP-0103 `{ requestMethod, resource, body }` | `{ contracts, nextPageToken }` (plus `response` JSON string when called with `resource`) |
| `canton_prepareExecute` | `prepareExecute` | `{ commands, disclosedContracts?, commandId?, synchronizerId?, packageIdSelectionPreference? }` | `{ commandId, updateId, status: "confirmed" }` |
| `canton_getCommandStatus` | `getCommandStatus` | `{ commandId }` or `string` | `{ commandId, status, updateId }` |

### Direct Helper Methods

- `wallet.authenticate()` — Explicitly run Ed25519 challenge-response authentication.
- `wallet.getPrimaryAccount()` — Returns `{ partyId, publicKey, rockyPublicKey }`.
- `wallet.signMessage(message)` — Direct wrapper for `canton_signMessage`.
- `wallet.ledgerApi(params)` — Direct wrapper for `canton_ledgerApi`.
- `wallet.prepareExecute(params)` — Direct wrapper for `canton_prepareExecute`.
- `wallet.getCommandStatus(commandId)` — Poll backend status for a submitted `commandId`.

---

## Allowlisted Contracts

Rocky Wallet enforces a strict, package-ID-pinned allowlist on `GET /v1/dapp/active-contracts` and `POST /v1/dapp/commands/prepare`:

### Allowlisted Choices (`canton_prepareExecute`)

| Integration | Package / Template | Choice |
| --- | --- | --- |
| **Kairo** | `b040704b...51a:Kairo.Escrow.TradeProposalFactory:TradeProposalFactory` | `TradeProposalFactory_CreateTradeProposalAndAllocate` |
| **Kairo** | `b040704b...51a:Kairo.Escrow.TradeProposal:TradeProposal` | `TradeProposal_Withdraw` |
| **CIP-0056** | `#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation` | `Allocation_Withdraw` |
| **Rocky Exchange** | `8b183a09...6a8:Rocky.SpotOrder:SpotOrderFactory` | `Factory_Place` |
| **Rocky Exchange** | `8b183a09...6a8:Rocky.SpotOrder:SpotOrder` | `Order_Cancel` |
| **Rocky Exchange** | `d1e6880c...1de:RockyCluster:MemberAuthProposal` | `MemberAuthProposal_Accept` |

### Allowlisted ACS Queries (`canton_ledgerApi`)

- **Interfaces:** `#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding`, `#splice-api-token-allocation-v1:Splice.Api.Token.AllocationV1:Allocation`
- **Templates:** `DvpLegAllocation`, `LockedAmulet`, `AmuletAllocation`, Kairo `TradeProposal`, Kairo `TradeProposalFactory`, Rocky `MemberAuthProposal`

> Need an additional audited package ID or choice allowlisted? Open an issue or contact the Rocky engineering team with the DAR / package hash.

---

## Error Handling & Idempotency

- **Session Expiry (`401`):** Automatically cleared and re-authenticated once per request when using `privateKey` or `signRaw`.
- **Command Deduplication:** Pass an explicit `commandId` in `canton_prepareExecute` to track status via `canton_getCommandStatus(commandId)`. Prepared transactions are bound server-side to `(walletId, commandId, preparedTransactionHash)` and expire automatically if unused.
- **HTTP Errors:** Rejected promises throw an `Error` enriched with `err.status` (HTTP status code) and `err.body` (parsed JSON response).

---

## Development & Testing

```bash
npm test
```

The unit test suite ([`test/headless.test.js`](./test/headless.test.js)) uses Node's built-in test runner (`node --test`) and verifies:
- Ed25519 key parsing across hex seed, base64 seed, PKCS#8 PEM, and `KeyObject`
- Real Ed25519 cryptographic signature verification for challenge auth, `canton_signMessage`, and `canton_prepareExecute`
- CIP-0103 `canton_ledgerApi` filter extraction and `401` automatic session renewal

---

## Security Policy

- **Never commit private keys, seeds, or PEM files** to source control. Load secrets exclusively from environment variables or a managed KMS/HSM.
- To report a security vulnerability, please contact the Rocky security team directly instead of opening a public issue.

---

## License

This project is licensed under the [Apache License 2.0](./LICENSE).
