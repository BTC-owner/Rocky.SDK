import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";

import {
  createHeadlessRockyWallet,
  loadEd25519KeyPair,
  ROCKY_ED25519_PREFIX,
} from "../src/index.js";

function generateTestKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  const seedHex = pkcs8.subarray(pkcs8.length - 32).toString("hex");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pubHex = spki.subarray(spki.length - 32).toString("hex");
  return { privateKey, publicKey, seedHex, pubHex, pem: privateKey.export({ format: "pem", type: "pkcs8" }) };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("loadEd25519KeyPair accepts hex seed, base64 seed, PEM, and KeyObject", () => {
  const kp = generateTestKeyPair();
  const fromHex = loadEd25519KeyPair(kp.seedHex);
  const fromB64 = loadEd25519KeyPair(Buffer.from(kp.seedHex, "hex").toString("base64"));
  const fromPem = loadEd25519KeyPair(kp.pem);
  const fromObj = loadEd25519KeyPair(kp.privateKey);

  assert.equal(fromHex.publicKeyHex, kp.pubHex);
  assert.equal(fromB64.publicKeyHex, kp.pubHex);
  assert.equal(fromPem.publicKeyHex, kp.pubHex);
  assert.equal(fromObj.publicKeyHex, kp.pubHex);
  assert.equal(fromHex.rockyPublicKey, `${ROCKY_ED25519_PREFIX}${kp.pubHex}`);
});

test("headless auth, canton_signMessage, canton_ledgerApi, and canton_prepareExecute work end-to-end", async () => {
  const kp = generateTestKeyPair();
  const partyId = `rockywallet-kairo-mm::1220${kp.pubHex.slice(0, 64)}`;
  const preparedHashBytes = crypto.randomBytes(32);
  const preparedHashB64 = preparedHashBytes.toString("base64");
  const challengeMessage = "Rocky Wallet import challenge\nnonce=abc123";
  const calls = [];

  const mockFetch = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: parsedUrl.pathname + parsedUrl.search, headers: init.headers, body });

    if (parsedUrl.pathname === "/v1/auth/import/challenge") {
      assert.equal(body.public_key, `${ROCKY_ED25519_PREFIX}${kp.pubHex}`);
      return jsonResponse(201, {
        challengeToken: "chal-token-1",
        message: challengeMessage,
        partyId,
        rockyAlias: "rockywallet-kairo-mm",
      });
    }

    if (parsedUrl.pathname === "/v1/auth/import") {
      assert.equal(body.challenge_token, "chal-token-1");
      assert.ok(body.signature.startsWith(ROCKY_ED25519_PREFIX));
      const sigBytes = Buffer.from(body.signature.slice(ROCKY_ED25519_PREFIX.length), "hex");
      const ok = crypto.verify(null, Buffer.from(challengeMessage, "utf8"), kp.publicKey, sigBytes);
      assert.equal(ok, true, "challenge signature must verify with Ed25519 public key");
      return jsonResponse(200, {
        status: "imported",
        sessionToken: "sess-token-1",
        wallet: { partyId, rockyAlias: "rockywallet-kairo-mm" },
      });
    }

    if (parsedUrl.pathname === "/v1/dapp/active-contracts") {
      assert.equal(init.headers.authorization, "Bearer sess-token-1");
      assert.equal(
        parsedUrl.searchParams.get("interfaceId"),
        "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
      );
      return jsonResponse(200, {
        contracts: [{ contractId: "00holding1", payload: { amount: "10.0" } }],
        nextPageToken: null,
      });
    }

    if (parsedUrl.pathname === "/v1/dapp/commands/prepare") {
      assert.equal(init.headers.authorization, "Bearer sess-token-1");
      assert.equal(body.commands.length, 1);
      return jsonResponse(200, {
        commandId: body.commandId,
        preparedTransaction: "CgN0eA==",
        preparedTransactionHash: preparedHashB64,
        hashingSchemeVersion: "HASHING_SCHEME_VERSION_V2",
      });
    }

    if (parsedUrl.pathname === "/v1/dapp/commands/execute") {
      assert.equal(init.headers.authorization, "Bearer sess-token-1");
      assert.equal(body.preparedTransactionHash, preparedHashB64);
      assert.equal(body.signedTxHash, body.signature);
      const sigBytes = Buffer.from(body.signedTxHash, "hex");
      assert.equal(sigBytes.length, 64);
      const ok = crypto.verify(null, preparedHashBytes, kp.publicKey, sigBytes);
      assert.equal(ok, true, "preparedTransactionHash signature must verify with Ed25519 public key");
      return jsonResponse(200, {
        commandId: body.commandId,
        updateId: "1220update-kairo-swap-1",
      });
    }

    return jsonResponse(404, { error: `unexpected path ${parsedUrl.pathname}` });
  };

  const wallet = createHeadlessRockyWallet({
    privateKey: kp.seedHex,
    baseUrl: "https://api-extension.rocky.exchange",
    fetchImpl: mockFetch,
  });

  // 1. canton_signMessage (pure local Ed25519)
  const msgSigHex = await wallet.request({
    method: "canton_signMessage",
    params: { message: "Login to Kairo nonce=42" },
  });
  assert.equal(
    crypto.verify(null, Buffer.from("Login to Kairo nonce=42", "utf8"), kp.publicKey, Buffer.from(msgSigHex, "hex")),
    true,
  );

  // 2. canton_ledgerApi (CIP-0103 active-contracts body shape)
  const acs = await wallet.request({
    method: "canton_ledgerApi",
    params: {
      requestMethod: "POST",
      resource: "/v2/state/active-contracts",
      body: JSON.stringify({
        eventFormat: {
          filtersByParty: {
            [partyId]: {
              cumulative: [{
                identifierFilter: {
                  InterfaceFilter: {
                    value: {
                      interfaceId: "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
                    },
                  },
                },
              }],
            },
          },
        },
      }),
    },
  });
  assert.equal(acs.contracts.length, 1);
  assert.equal(acs.contracts[0].contractId, "00holding1");

  // 3. canton_prepareExecute (Kairo TradeProposalFactory_CreateTradeProposalAndAllocate)
  const result = await wallet.request({
    method: "canton_prepareExecute",
    params: [{
      commandId: "kairo-swap-001",
      commands: [{
        ExerciseCommand: {
          templateId: "b040704b08b4b978ef0eccf64cde519e78719b7d831eeed1989f96051360851a:Kairo.Escrow.TradeProposalFactory:TradeProposalFactory",
          contractId: "00factory1",
          choice: "TradeProposalFactory_CreateTradeProposalAndAllocate",
          choiceArgument: { trader: partyId },
        },
      }],
      disclosedContracts: [],
    }],
  });

  assert.deepEqual(result, {
    commandId: "kairo-swap-001",
    updateId: "1220update-kairo-swap-1",
    status: "confirmed",
  });
  assert.equal(calls.filter((c) => c.path === "/v1/auth/import").length, 1);
});

test("re-authenticates automatically when session token expires with 401", async () => {
  const kp = generateTestKeyPair();
  const partyId = `rockywallet-kairo-mm::1220${kp.pubHex.slice(0, 64)}`;
  let authCount = 0;
  let acsAttempts = 0;

  const mockFetch = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    if (parsedUrl.pathname === "/v1/auth/import/challenge") {
      return jsonResponse(201, { challengeToken: `chal-${authCount}`, message: "msg", partyId });
    }
    if (parsedUrl.pathname === "/v1/auth/import") {
      authCount += 1;
      return jsonResponse(200, { sessionToken: `tok-${authCount}`, wallet: { partyId } });
    }
    if (parsedUrl.pathname === "/v1/dapp/active-contracts") {
      acsAttempts += 1;
      if (acsAttempts === 1) return jsonResponse(401, { error: "session expired" });
      assert.equal(init.headers.authorization, "Bearer tok-2");
      return jsonResponse(200, { contracts: [], nextPageToken: null });
    }
    return jsonResponse(404, { error: "not found" });
  };

  const wallet = createHeadlessRockyWallet({ privateKey: kp.pem, fetchImpl: mockFetch });
  const res = await wallet.ledgerApi({
    interfaceId: "#splice-api-token-holding-v1:Splice.Api.Token.HoldingV1:Holding",
  });
  assert.deepEqual(res.contracts, []);
  assert.equal(authCount, 2);
  assert.equal(acsAttempts, 2);
});
