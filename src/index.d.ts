import type { KeyObject } from "node:crypto";

export const DEFAULT_WALLET_API_BASE_URL: string;
export const ROCKY_ED25519_PREFIX: string;
export const ROCKY_CANTON_CHAIN_ID: string;

export interface HeadlessRockyWalletOptions {
  /** Ed25519 private key: 32-byte seed (hex/base64/Buffer), 64-byte keypair, PKCS#8 PEM, or KeyObject. */
  privateKey?: string | Buffer | KeyObject;
  /** Optional custom raw Ed25519 signer (e.g. AWS KMS / HSM). Must be paired with `publicKeyHex`. */
  signRaw?: (bytes: Buffer) => Promise<Buffer | Uint8Array> | Buffer | Uint8Array;
  /** 64-char hex raw Ed25519 public key (required only when using `signRaw`). */
  publicKeyHex?: string;
  /** Optional Canton partyId (auto-discovered from public key if omitted). */
  partyId?: string;
  /** Optional Rocky alias (required only when onboarding a brand-new partyId). */
  rockyAlias?: string;
  /** Optional pre-existing Bearer session token. */
  sessionToken?: string;
  /** Rocky Wallet API base URL (default: https://api-extension.rocky.exchange). */
  baseUrl?: string;
  /** CAIP-2 chainId (default: canton:production). */
  chainId?: string;
  /** Encoding for `canton_signMessage` output (default: "hex"). */
  messageSignatureEncoding?: "hex" | "base64";
  /** Custom fetch implementation (defaults to globalThis.fetch). */
  fetchImpl?: typeof fetch;
}

export interface PrepareExecuteParams {
  commands: unknown[];
  disclosedContracts?: unknown[];
  commandId?: string;
  synchronizerId?: string;
  packageIdSelectionPreference?: string[];
  verboseHashing?: boolean;
}

export interface PrepareExecuteResult {
  commandId: string;
  updateId: string | null;
  status: "confirmed";
}

export interface HeadlessRockyWallet {
  request(args: { method: string; params?: unknown; chainId?: string }): Promise<unknown>;
  authenticate(): Promise<{ partyId: string; rockyAlias: string; publicKey: string }>;
  getPrimaryAccount(): Promise<{ partyId: string; publicKey: string; rockyPublicKey: string }>;
  signMessage(message: string): Promise<string>;
  ledgerApi(params: Record<string, unknown>): Promise<unknown>;
  prepareExecute(params: PrepareExecuteParams): Promise<PrepareExecuteResult>;
  getCommandStatus(commandId: string): Promise<{ commandId: string; status: string; updateId: string | null }>;
  readonly publicKeyHex: string;
  readonly rockyPublicKey: string;
}

export function createHeadlessRockyWallet(options: HeadlessRockyWalletOptions): HeadlessRockyWallet;
