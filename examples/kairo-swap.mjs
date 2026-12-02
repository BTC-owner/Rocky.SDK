import { createHeadlessRockyWallet } from "../src/index.js";

/**
 * Minimal headless example for running Kairo swaps without a browser UI.
 *
 * Usage:
 *   ROCKY_WALLET_PRIVATE_KEY=<64-char-hex-seed-or-pkcs8-pem> \
 *   node examples/kairo-swap.mjs
 */
const privateKey = process.env.ROCKY_WALLET_PRIVATE_KEY;
if (!privateKey) {
  console.error("Set ROCKY_WALLET_PRIVATE_KEY (32-byte Ed25519 seed hex/base64 or PKCS#8 PEM)");
  process.exit(1);
}

const wallet = createHeadlessRockyWallet({
  privateKey,
  baseUrl: process.env.ROCKY_WALLET_API_URL || "https://api-extension.rocky.exchange",
});

// 1. Authenticate headlessly (Ed25519 challenge-response; private key stays local)
const account = await wallet.getPrimaryAccount();
console.log("Connected party:", account.partyId);

// 2. Sign login/auth message locally (`canton_signMessage`)
const signature = await wallet.request({
  method: "canton_signMessage",
  params: { message: `Kairo headless auth ${Date.now()}` },
});
console.log("Signed message (hex):", signature.slice(0, 24) + "...");

// 3. Query active token holdings (`canton_ledgerApi`)
const holdings = await wallet.request({
  method: "canton_ledgerApi",
  params: {
    interfaceId: "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
  },
});
console.log("Active holdings count:", holdings.contracts?.length ?? 0);

// 4. Submit an allowlisted command (`canton_prepareExecute`) without UI confirmation:
// const result = await wallet.request({
//   method: "canton_prepareExecute",
//   params: [{
//     commands: [{
//       ExerciseCommand: {
//         templateId: "b040704b08b4b978ef0eccf64cde519e78719b7d831eeed1989f96051360851a:Kairo.Escrow.TradeProposalFactory:TradeProposalFactory",
//         contractId: "<factoryCid>",
//         choice: "TradeProposalFactory_CreateTradeProposalAndAllocate",
//         choiceArgument: { /* Kairo swap arguments */ },
//       },
//     }],
//     disclosedContracts: [/* disclosed contracts from Kairo + registry */],
//   }],
// });
// console.log("Submitted updateId:", result.updateId);
