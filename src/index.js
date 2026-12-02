import crypto from "node:crypto";

export const DEFAULT_WALLET_API_BASE_URL = "https://api-extension.rocky.exchange";
export const ROCKY_ED25519_PREFIX = "rocky-wallet:ed25519:";
export const ROCKY_CANTON_CHAIN_ID = "canton:production";

// ASN.1 DER prefixes for raw 32-byte Ed25519 private/public keys.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Loads an Ed25519 private key from a PEM string, raw 32-byte seed (hex/base64/Buffer),
 * 64-byte keypair (first 32 bytes = seed), or Node.js KeyObject.
 */
export function loadEd25519KeyPair(privateKeyInput) {
  if (!privateKeyInput) {
    throw new Error("privateKey is required (32-byte seed hex/base64, PKCS#8 PEM, or KeyObject)");
  }

  let privateKey;
  if (privateKeyInput instanceof crypto.KeyObject) {
    privateKey = privateKeyInput;
  } else if (typeof privateKeyInput === "string" && privateKeyInput.includes("BEGIN PRIVATE KEY")) {
    privateKey = crypto.createPrivateKey(privateKeyInput);
  } else {
    const raw = Buffer.isBuffer(privateKeyInput)
      ? privateKeyInput
      : decodeSeedBytes(String(privateKeyInput).trim());
    const seed = raw.length === 64 ? raw.subarray(0, 32) : raw;
    if (seed.length !== 32) {
      throw new Error(`Expected 32-byte Ed25519 seed (or 64-byte keypair), got ${raw.length} bytes`);
    }
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
    privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  }

  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error(`Expected ed25519 private key, got ${privateKey.asymmetricKeyType}`);
  }

  const publicKey = crypto.createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = spki.subarray(spki.length - 32);
  if (rawPublicKey.length !== 32) {
    throw new Error("Failed to extract 32-byte raw Ed25519 public key");
  }

  return {
    privateKey,
    publicKey,
    rawPublicKey,
    publicKeyHex: rawPublicKey.toString("hex"),
    rockyPublicKey: `${ROCKY_ED25519_PREFIX}${rawPublicKey.toString("hex")}`,
    sign(bytes) {
      return crypto.sign(null, Buffer.from(bytes), privateKey);
    },
  };
}

function decodeSeedBytes(input) {
  const cleaned = input.startsWith("0x") ? input.slice(2) : input;
  if (/^[0-9a-fA-F]{64}$/u.test(cleaned) || /^[0-9a-fA-F]{128}$/u.test(cleaned)) {
    return Buffer.from(cleaned, "hex");
  }
  return Buffer.from(input, "base64");
}

/**
 * Creates a non-custodial headless Rocky Wallet provider compatible with CIP-0103
 * (`canton_signMessage`, `canton_ledgerApi`, `canton_prepareExecute`).
 *
 * Private keys never leave the caller's process. Either pass `privateKey` (local Ed25519)
 * or pass `publicKeyHex` + `signRaw(bytes)` (for AWS KMS / HSM).
 */
export function createHeadlessRockyWallet(options = {}) {
  const baseUrl = String(options.baseUrl || DEFAULT_WALLET_API_BASE_URL).replace(/\/+$/u, "");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is unavailable; provide Node >= 20 or pass options.fetchImpl");
  }

  const chainId = String(options.chainId || ROCKY_CANTON_CHAIN_ID);
  const origin = String(options.origin || "https://headless.rocky.exchange");
  const messageSignatureEncoding = options.messageSignatureEncoding || "hex";
  if (messageSignatureEncoding !== "hex" && messageSignatureEncoding !== "base64") {
    throw new Error("messageSignatureEncoding must be 'hex' or 'base64'");
  }

  let signer;
  if (typeof options.signRaw === "function") {
    const pubHex = String(options.publicKeyHex || "").trim().replace(/^0x/u, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/u.test(pubHex)) {
      throw new Error("publicKeyHex (64 hex chars) is required when using custom signRaw");
    }
    signer = {
      publicKeyHex: pubHex,
      rockyPublicKey: `${ROCKY_ED25519_PREFIX}${pubHex}`,
      sign: async (bytes) => Buffer.from(await options.signRaw(Buffer.from(bytes))),
    };
  } else {
    signer = loadEd25519KeyPair(options.privateKey);
  }

  let partyId = options.partyId ? String(options.partyId).trim() : "";
  let rockyAlias = options.rockyAlias ? String(options.rockyAlias).trim() : "";
  let sessionToken = options.sessionToken ? String(options.sessionToken).trim() : "";
  let loginInFlight = null;

  async function httpJson(method, path, { body, auth = true, retryAuth = true } = {}) {
    if (auth && !sessionToken) {
      await authenticate();
    }
    const headers = {
      accept: "application/json",
    };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (auth) {
      headers.authorization = `Bearer ${sessionToken}`;
    }

    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (res.status === 401 && auth && retryAuth && !options.sessionToken) {
      sessionToken = "";
      await authenticate();
      return httpJson(method, path, { body, auth, retryAuth: false });
    }

    const text = await res.text();
    let parsed = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }
    if (!res.ok) {
      const msg = parsed?.error || parsed?.message || text || `HTTP ${res.status}`;
      const err = new Error(`Rocky Wallet API ${method} ${path} failed (${res.status}): ${msg}`);
      err.status = res.status;
      err.body = parsed;
      throw err;
    }
    return parsed;
  }

  /**
   * Authenticates headlessly against Rocky Wallet backend via Ed25519 challenge-response
   * (`POST /v1/auth/import/challenge` -> local Ed25519 sign -> `POST /v1/auth/import`).
   */
  async function authenticate() {
    if (loginInFlight) return loginInFlight;
    loginInFlight = (async () => {
      const challengePayload = {
        public_key: signer.rockyPublicKey,
        origin,
      };
      if (partyId) challengePayload.party_id = partyId;
      if (rockyAlias) challengePayload.rocky_alias = rockyAlias;

      const challenge = await httpJson("POST", "/v1/auth/import/challenge", {
        body: challengePayload,
        auth: false,
      });

      const challengeToken = challenge.challengeToken || challenge.challenge_token;
      const message = challenge.message;
      if (!challengeToken || !message) {
        throw new Error("Wallet import challenge response is missing challengeToken or message");
      }

      const sigBytes = Buffer.from(await signer.sign(Buffer.from(message, "utf8")));
      if (sigBytes.length !== 64) {
        throw new Error(`Expected 64-byte Ed25519 signature, got ${sigBytes.length} bytes`);
      }

      const imported = await httpJson("POST", "/v1/auth/import", {
        body: {
          challenge_token: challengeToken,
          signature: `${ROCKY_ED25519_PREFIX}${sigBytes.toString("hex")}`,
        },
        auth: false,
      });

      sessionToken = imported.sessionToken || imported.access_token || "";
      if (!sessionToken) {
        throw new Error("Wallet auth response did not return a sessionToken");
      }
      partyId = imported.wallet?.partyId || imported.wallet?.party_id || challenge.partyId || partyId;
      rockyAlias = imported.wallet?.rockyAlias || imported.wallet?.rocky_alias || challenge.rockyAlias || rockyAlias;
      return {
        partyId,
        rockyAlias,
        publicKey: signer.publicKeyHex,
      };
    })();

    try {
      return await loginInFlight;
    } finally {
      loginInFlight = null;
    }
  }

  async function ensureConnected() {
    if (!sessionToken || !partyId) {
      await authenticate();
    }
    return {
      isConnected: true,
      chainId,
      partyId,
      publicKey: signer.publicKeyHex,
    };
  }

  async function signMessage(params) {
    const rawParam = Array.isArray(params) ? params[0] : params;
    const message = typeof rawParam === "string" ? rawParam : rawParam?.message;
    if (typeof message !== "string") {
      throw new Error("canton_signMessage requires a string message");
    }
    const sigBytes = Buffer.from(await signer.sign(Buffer.from(message, "utf8")));
    if (sigBytes.length !== 64) {
      throw new Error(`Expected 64-byte Ed25519 signature, got ${sigBytes.length} bytes`);
    }
    return sigBytes.toString(messageSignatureEncoding);
  }

  async function ledgerApi(params) {
    await ensureConnected();
    const req = Array.isArray(params) ? params[0] : params;
    if (!req || typeof req !== "object") {
      throw new Error("canton_ledgerApi requires a request object");
    }

    // Direct active-contracts query params OR CIP-0103 `{ requestMethod, resource, body }`.
    const query = extractActiveContractsQuery(req);
    const qs = new URLSearchParams();
    if (query.templateId) qs.set("templateId", query.templateId);
    if (query.interfaceId) qs.set("interfaceId", query.interfaceId);
    if (query.limit !== undefined) qs.set("limit", String(query.limit));
    if (query.pageToken) qs.set("pageToken", query.pageToken);

    const result = await httpJson("GET", `/v1/dapp/active-contracts?${qs.toString()}`);
    // Match CIP-0103 ledgerApi shape when called with `resource`, or return raw `{ contracts, nextPageToken }`.
    if (req.resource) {
      return {
        response: JSON.stringify(result.contracts ?? []),
        contracts: result.contracts ?? [],
        nextPageToken: result.nextPageToken ?? null,
      };
    }
    return result;
  }

  async function prepareExecute(params) {
    await ensureConnected();
    const tx = Array.isArray(params) ? params[0] : params;
    if (!tx || typeof tx !== "object" || !Array.isArray(tx.commands) || tx.commands.length === 0) {
      throw new Error("canton_prepareExecute requires { commands: [...] }");
    }

    const commandId = String(tx.commandId || tx.command_id || `rocky-headless-${crypto.randomUUID()}`).trim();
    const prepared = await httpJson("POST", "/v1/dapp/commands/prepare", {
      body: {
        commands: tx.commands,
        disclosedContracts: tx.disclosedContracts ?? tx.disclosed_contracts ?? [],
        commandId,
        ...(tx.synchronizerId ? { synchronizerId: tx.synchronizerId } : {}),
        ...(tx.packageIdSelectionPreference ? { packageIdSelectionPreference: tx.packageIdSelectionPreference } : {}),
        ...(tx.verboseHashing ? { verboseHashing: true } : {}),
      },
    });

    const preparedTransaction = prepared.preparedTransaction || prepared.prepared_transaction;
    const preparedTransactionHash = prepared.preparedTransactionHash || prepared.prepared_transaction_hash;
    const hashingSchemeVersion = prepared.hashingSchemeVersion || prepared.hashing_scheme_version;
    const resolvedCommandId = prepared.commandId || prepared.command_id || commandId;

    if (!preparedTransaction || !preparedTransactionHash || !hashingSchemeVersion) {
      throw new Error("Wallet prepare response is missing preparedTransaction, hash, or hashingSchemeVersion");
    }

    const hashBytes = Buffer.from(preparedTransactionHash, "base64");
    const sigBytes = Buffer.from(await signer.sign(hashBytes));
    if (sigBytes.length !== 64) {
      throw new Error(`Expected 64-byte Ed25519 signature, got ${sigBytes.length} bytes`);
    }
    const signatureHex = sigBytes.toString("hex");

    const executed = await httpJson("POST", "/v1/dapp/commands/execute", {
      body: {
        commandId: resolvedCommandId,
        preparedTransaction,
        preparedTransactionHash,
        hashingSchemeVersion,
        signedTxHash: signatureHex,
        signature: signatureHex,
      },
    });

    return {
      commandId: executed.commandId || executed.command_id || resolvedCommandId,
      updateId: executed.updateId || executed.update_id || null,
      status: "confirmed",
    };
  }

  async function getCommandStatus(commandId) {
    await ensureConnected();
    const id = String(commandId || "").trim();
    if (!id) throw new Error("commandId is required");
    return httpJson("GET", `/v1/dapp/commands/status?commandId=${encodeURIComponent(id)}`);
  }

  async function request({ method, params } = {}) {
    switch (method) {
      case "connect":
      case "canton_connect":
      case "status":
        return ensureConnected();
      case "listAccounts":
      case "canton_listAccounts": {
        const info = await ensureConnected();
        return [{
          partyId: info.partyId,
          primary: true,
          publicKey: info.publicKey,
          signingProviderId: "rocky-headless",
        }];
      }
      case "signMessage":
      case "canton_signMessage":
        return signMessage(params);
      case "ledgerApi":
      case "canton_ledgerApi":
        return ledgerApi(params);
      case "prepareExecute":
      case "canton_prepareExecute":
        return prepareExecute(params);
      case "getCommandStatus":
      case "canton_getCommandStatus": {
        const arg = Array.isArray(params) ? params[0] : params;
        return getCommandStatus(typeof arg === "string" ? arg : arg?.commandId);
      }
      default:
        throw new Error(`Unsupported headless Rocky Wallet method: ${String(method)}`);
    }
  }

  return {
    request,
    authenticate,
    getPrimaryAccount: async () => {
      const info = await ensureConnected();
      return {
        partyId: info.partyId,
        publicKey: info.publicKey,
        rockyPublicKey: signer.rockyPublicKey,
      };
    },
    signMessage: (message) => signMessage({ message }),
    ledgerApi,
    prepareExecute,
    getCommandStatus,
    publicKeyHex: signer.publicKeyHex,
    rockyPublicKey: signer.rockyPublicKey,
  };
}

function extractActiveContractsQuery(req) {
  if (req.templateId || req.interfaceId || req.template_id || req.interface_id) {
    return {
      templateId: req.templateId || req.template_id,
      interfaceId: req.interfaceId || req.interface_id,
      limit: req.limit,
      pageToken: req.pageToken || req.page_token,
    };
  }

  const resource = String(req.resource || "");
  if (!resource.includes("active-contracts")) {
    throw new Error(`Unsupported canton_ledgerApi resource: ${resource || "(empty)"}`);
  }

  // Parse query params from resource URL if provided (e.g. /v1/dapp/active-contracts?templateId=...)
  const queryIndex = resource.indexOf("?");
  if (queryIndex >= 0) {
    const sp = new URLSearchParams(resource.slice(queryIndex + 1));
    const templateId = sp.get("templateId") || sp.get("template_id") || undefined;
    const interfaceId = sp.get("interfaceId") || sp.get("interface_id") || undefined;
    if (templateId || interfaceId) {
      return {
        templateId,
        interfaceId,
        limit: sp.get("limit") ? Number(sp.get("limit")) : undefined,
        pageToken: sp.get("pageToken") || sp.get("page_token") || undefined,
      };
    }
  }

  // Parse JSON Ledger API v2 `/v2/state/active-contracts` body shape.
  const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
  const filtersByParty = body?.eventFormat?.filtersByParty || body?.filter?.filtersByParty || {};
  for (const partyFilter of Object.values(filtersByParty)) {
    const cumulative = Array.isArray(partyFilter?.cumulative) ? partyFilter.cumulative : [];
    for (const entry of cumulative) {
      const idFilter = entry?.identifierFilter || {};
      const tpl = idFilter?.TemplateFilter?.value?.templateId;
      const iface = idFilter?.InterfaceFilter?.value?.interfaceId;
      if (tpl || iface) {
        return {
          templateId: tpl,
          interfaceId: iface,
          limit: body.limit ?? body.pageSize,
          pageToken: body.pageToken,
        };
      }
    }
  }

  throw new Error("Could not extract templateId or interfaceId from canton_ledgerApi request");
}
