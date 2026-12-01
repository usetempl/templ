import { cryptoEvmChainIds, isCryptoEvmNetwork, type CryptoEvmNetwork } from "@templ/chat/crypto-lookup-networks";
import { isSolanaSignature } from "@templ/chat/diagnosis/subject";
import { isSolanaAddress } from "@templ/chat/solana";
import { readCapped } from "./bounded-read";

/** Every request a public crypto lookup sends goes through this file: one of
 * the fixed providers below, one fixed route or read-only method, and the
 * one validated ID or address. Nothing here signs, sends or simulates a
 * transaction, and nothing from the case, the prompt or the visitor's
 * request (headers, links) is sent. */

export type CryptoChain = "bitcoin" | CryptoEvmNetwork | "solana";

/** Fixed public routes. EVM transaction providers are independently operated;
 * each EVM history index is a single source on its named network. */
export const CRYPTO_PROVIDERS = Object.freeze({
  "mempool.space": {
    chain: "bitcoin",
    api: "esplora",
    base: "https://mempool.space/api",
  },
  "blockstream.info": {
    chain: "bitcoin",
    api: "esplora",
    base: "https://blockstream.info/api",
  },
  publicnode: {
    chain: "ethereum",
    api: "rpc",
    base: "https://ethereum-rpc.publicnode.com",
  },
  drpc: { chain: "ethereum", api: "rpc", base: "https://eth.drpc.org" },
  "alchemy-ethereum": { chain: "ethereum", api: "rpc", base: "https://eth-mainnet.g.alchemy.com/public" },
  blockscout: {
    chain: "ethereum",
    api: "blockscout",
    base: "https://eth.blockscout.com/api/v2",
  },
  "publicnode-base": { chain: "base", api: "rpc", base: "https://base-rpc.publicnode.com" },
  "drpc-base": { chain: "base", api: "rpc", base: "https://base.drpc.org" },
  "arbitrum-rpc": { chain: "arbitrum", api: "rpc", base: "https://arb1.arbitrum.io/rpc" },
  "drpc-arbitrum": { chain: "arbitrum", api: "rpc", base: "https://arbitrum.drpc.org" },
  "op-mainnet-rpc": { chain: "op-mainnet", api: "rpc", base: "https://mainnet.optimism.io" },
  "drpc-op-mainnet": { chain: "op-mainnet", api: "rpc", base: "https://optimism.drpc.org" },
  "blockscout-op-mainnet": { chain: "op-mainnet", api: "blockscout", base: "https://explorer.optimism.io/api/v2" },
  "sqd-base": { chain: "base", api: "sqd", base: "https://portal.sqd.dev/datasets/base-mainnet" },
  "sqd-arbitrum": { chain: "arbitrum", api: "sqd", base: "https://portal.sqd.dev/datasets/arbitrum-one" },
  "solana-foundation": {
    chain: "solana",
    api: "rpc",
    base: "https://api.mainnet-beta.solana.com",
  },
  "publicnode-solana": {
    chain: "solana",
    api: "rpc",
    base: "https://solana-rpc.publicnode.com",
  },
  "helius-solana": {
    chain: "solana",
    api: "rpc",
    base: "https://mainnet.helius-rpc.com",
  },
} as const);
export type CryptoProviderId = keyof typeof CRYPTO_PROVIDERS;
export type EsploraProvider = "mempool.space" | "blockstream.info";
type Registry = typeof CRYPTO_PROVIDERS;
export type EthereumRpcProvider = { [K in CryptoProviderId]: Registry[K] extends { chain: CryptoEvmNetwork; api: "rpc" } ? K : never }[CryptoProviderId];
type BlockscoutProvider = "blockscout" | "blockscout-op-mainnet";
export type SqdProvider = "sqd-base" | "sqd-arbitrum";
export type SolanaRpcProvider = "solana-foundation" | "publicnode-solana" | "helius-solana";

export const SOLANA_MAINNET_GENESIS =
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/** The newest Solana transaction version the parser reads: legacy, v0 and v1. */
export const SOLANA_MAX_TX_VERSION = 1;
const REQUEST_TIMEOUT_MS = 4_000;
const DEFAULT_DEADLINE_MS = 8_000;
const MAX_DEADLINE_MS = 10_000;
/** A 429 without Retry-After, or a JSON-RPC rate-limit error, waits this long. */
const DEFAULT_COOLDOWN_SECONDS = 60;
const IDENTITY_TTL_MS = 10 * 60_000;
/** The most items any lookup returns. */
export const MAX_ITEMS = 10;

const TXID = /^[0-9a-f]{64}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;
// The bitcoin module checks the checksum; this keeps any other text out of a path.
const BTC_ADDRESS = /^(?:[13][1-9A-HJ-NP-Za-km-z]{25,34}|bc1[02-9ac-hj-np-z]{11,71})$/;

/** A programming error: the read layer asked for something it must never
 * send. Tests pin every refusal. */
export class CryptoEgressRefused extends Error {
  constructor(detail: string) {
    super(`crypto-egress-refused: ${detail}`);
    this.name = "CryptoEgressRefused";
  }
}

export type CryptoFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Retry-After memory and checked network identities, by provider. One
 * default instance lives per isolate; a caller may pass a durable one. */
export type CryptoProviderState = {
  /** Epoch ms before which a provider gets no request. */
  cooldownUntil: Map<CryptoProviderId, number>;
  /** Epoch ms until which a provider's chain ID or genesis stays checked. */
  identityUntil: Map<CryptoProviderId, number>;
};
export const createCryptoProviderState = (): CryptoProviderState => ({
  cooldownUntil: new Map(),
  identityUntil: new Map(),
});
const isolateState = createCryptoProviderState();

export type CryptoChainReadDeps = {
  fetch?: CryptoFetch;
  solanaArchiveKey?: string;
  ethereumReceiptFallback?: boolean;
  now?: () => number;
  /** The whole lookup, in ms: default 8000, at most 10000. Each request also
   * stops after 4000 ms. */
  deadlineMs?: number;
  state?: CryptoProviderState;
};

export type CryptoSourceOutcome =
  | "answered"
  | "not-found"
  | "no-mined-receipt"
  | "rate-limited"
  | "cooling-down"
  | "timeout"
  | "too-large"
  | "http-error"
  | "rpc-error"
  | "invalid-response"
  | "wrong-network"
  | "skipped";
export const isCryptoTransportFailure = (outcome: CryptoSourceOutcome) =>
  ["http-error", "rpc-error", "rate-limited", "cooling-down", "timeout", "skipped"].includes(outcome);

export type Failure =
  | { outcome: "rate-limited" | "cooling-down"; retryAfterSeconds: number }
  | {
      outcome: Exclude<
        CryptoSourceOutcome,
        "answered" | "not-found" | "rate-limited" | "cooling-down"
      >;
    };
export type CryptoSourceReport = {
  provider: CryptoProviderId;
  outcome: CryptoSourceOutcome;
  /** Seconds until Templ may ask this provider again. */
  retryAfterSeconds?: number;
  /** Requests that left Templ for this provider in this lookup. */
  requests: number;
};

export type ReadContext = {
  readonly fetch: CryptoFetch;
  readonly solanaArchiveKey?: string;
  readonly now: () => number;
  readonly deadlineAt: number;
  readonly state: CryptoProviderState;
  readonly tallies: Map<CryptoProviderId, { requests: number; failure: Failure | null }>;
  historyPages: HistoryPageBoundary[];
  nextId: number;
};

export function readContext(deps: CryptoChainReadDeps = {}): ReadContext {
  const now = deps.now ?? (() => Date.now());
  const requested = deps.deadlineMs;
  const span =
    typeof requested === "number" && Number.isFinite(requested)
      ? Math.min(MAX_DEADLINE_MS, Math.max(1, Math.floor(requested)))
      : DEFAULT_DEADLINE_MS;
  return {
    fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
    solanaArchiveKey: typeof deps.solanaArchiveKey === "string" && /^[A-Za-z0-9_-]{8,256}$/.test(deps.solanaArchiveKey)
      ? deps.solanaArchiveKey : undefined,
    now,
    deadlineAt: now() + span,
    state: deps.state ?? isolateState,
    tallies: new Map(),
    historyPages: [],
    nextId: 1,
  };
}

export const checkedAt = (ctx: ReadContext) =>
  new Date(ctx.now()).toISOString().replace(/\.\d{3}Z$/, "Z");

function tally(ctx: ReadContext, provider: CryptoProviderId) {
  let entry = ctx.tallies.get(provider);
  if (!entry) {
    entry = { requests: 0, failure: null };
    ctx.tallies.set(provider, entry);
  }
  return entry;
}

/** Records a provider's failure for this lookup. A provider that failed once
 * receives no further requests in the same lookup. */
export function fail(
  ctx: ReadContext,
  provider: CryptoProviderId,
  failure: Failure,
): { ok: false; failure: Failure } {
  const entry = tally(ctx, provider);
  return { ok: false, failure: (entry.failure ??= failure) };
}

function coolDown(ctx: ReadContext, provider: CryptoProviderId, seconds: number) {
  const until = ctx.now() + seconds * 1000;
  const current = ctx.state.cooldownUntil.get(provider) ?? 0;
  if (until > current) ctx.state.cooldownUntil.set(provider, until);
}

/** Seconds from a Retry-After value (delta seconds or an HTTP date). */
export function retryAfterSeconds(value: string | null, now: number) {
  if (value === null) return null;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Number(text);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : null;
}

type Sent = { ok: true; status: 200 | 404; text: string } | { ok: false; failure: Failure };

async function send(
  ctx: ReadContext,
  provider: CryptoProviderId,
  url: string,
  body: string | null,
  maxBytes: number,
  notFound: boolean,
  deadlineAt = ctx.deadlineAt,
): Promise<Sent> {
  const entry = tally(ctx, provider);
  if (entry.failure) return { ok: false, failure: entry.failure };
  const now = ctx.now();
  const until = ctx.state.cooldownUntil.get(provider) ?? 0;
  if (until > now)
    return fail(ctx, provider, {
      outcome: "cooling-down",
      retryAfterSeconds: Math.ceil((until - now) / 1000),
    });
  const remaining = Math.min(ctx.deadlineAt, deadlineAt) - now;
  if (remaining <= 0) return fail(ctx, provider, { outcome: "skipped" });
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.min(REQUEST_TIMEOUT_MS, remaining),
  );
  entry.requests += 1;
  try {
    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method: body === null ? "GET" : "POST",
        headers:
          body === null
            ? { accept: "application/json" }
            : { accept: "application/json", "content-type": "application/json" },
        ...(body === null ? {} : { body }),
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return fail(ctx, provider, {
        outcome: controller.signal.aborted ? "timeout" : "http-error",
      });
    }
    if (response.status === 429 || response.status === 503 || (response.status === 529 && CRYPTO_PROVIDERS[provider].api === "sqd")) {
      await response.body?.cancel().catch(() => {});
      const seconds =
        retryAfterSeconds(response.headers.get("retry-after"), ctx.now()) ??
        (response.status === 503 ? null : DEFAULT_COOLDOWN_SECONDS);
      if (seconds === null) return fail(ctx, provider, { outcome: "http-error" });
      coolDown(ctx, provider, seconds);
      return fail(ctx, provider, {
        outcome: "rate-limited",
        retryAfterSeconds: seconds,
      });
    }
    // Redirects are never followed: the next hop is not a reviewed provider.
    if (response.status !== 200 && !(notFound && response.status === 404)) {
      await response.body?.cancel().catch(() => {});
      return fail(ctx, provider, { outcome: "http-error" });
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await readCapped(response, maxBytes);
    } catch {
      return fail(ctx, provider, {
        outcome: controller.signal.aborted ? "timeout" : "http-error",
      });
    }
    if (!bytes) return fail(ctx, provider, { outcome: "too-large" });
    try {
      return {
        ok: true,
        status: response.status as 200 | 404,
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
      };
    } catch {
      return fail(ctx, provider, { outcome: "invalid-response" });
    }
  } finally {
    clearTimeout(timer);
  }
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export type EsploraRequest =
  | { route: "tx"; txid: string }
  | { route: "tip-height" }
  | { route: "address-txs"; address: string };
/** Response caps: a single transaction, the tip, and an address page of up
 * to 50 unconfirmed plus 25 confirmed transactions. */
const ESPLORA_MAX_BYTES = { tx: 1_000_000, "tip-height": 64, "address-txs": 2_000_000 };

/** One Esplora GET. `found` is false only for a transaction the provider does
 * not know (404). */
export async function esplora(
  ctx: ReadContext,
  provider: EsploraProvider,
  request: EsploraRequest,
): Promise<{ ok: true; found: boolean; body: unknown } | { ok: false; failure: Failure }> {
  const { base, api } = CRYPTO_PROVIDERS[provider];
  if (api !== "esplora") throw new CryptoEgressRefused("provider");
  let path: string;
  if (request.route === "tx" && TXID.test(request.txid)) path = `/tx/${request.txid}`;
  else if (request.route === "tip-height") path = "/blocks/tip/height";
  else if (request.route === "address-txs" && BTC_ADDRESS.test(request.address))
    path = `/address/${request.address}/txs`;
  else throw new CryptoEgressRefused(request.route);
  const reply = await send(
    ctx,
    provider,
    base + path,
    null,
    ESPLORA_MAX_BYTES[request.route],
    request.route === "tx",
  );
  if (!reply.ok) return reply;
  if (reply.status === 404) return { ok: true, found: false, body: null };
  if (request.route === "tip-height") {
    const text = reply.text.trim();
    return /^\d{1,9}$/.test(text)
      ? { ok: true, found: true, body: Number(text) }
      : fail(ctx, provider, { outcome: "invalid-response" });
  }
  const body = parseJson(reply.text);
  return body === undefined
    ? fail(ctx, provider, { outcome: "invalid-response" })
    : { ok: true, found: true, body };
}

/** One Blockscout page of an address's transactions or token transfers, the
 * first page only. `found` is false when Blockscout has never seen the
 * address (404). */
export async function blockscout(
  ctx: ReadContext,
  provider: BlockscoutProvider,
  route: "transactions" | "token-transfers",
  address: string,
): Promise<{ ok: true; found: boolean; body: unknown } | { ok: false; failure: Failure }> {
  if (!EVM_ADDRESS.test(address) || (route !== "transactions" && route !== "token-transfers"))
    throw new CryptoEgressRefused("blockscout");
  if (CRYPTO_PROVIDERS[provider]?.api !== "blockscout") throw new CryptoEgressRefused("provider");
  if (provider === "blockscout-op-mainnet") {
    const failure = await checkIdentity(ctx, provider);
    if (failure) return { ok: false, failure };
  }
  const url = `${CRYPTO_PROVIDERS[provider].base}/addresses/${address}/${route}`;
  const reply = await send(ctx, provider, url, null, 1_000_000, true);
  if (!reply.ok) return reply;
  if (reply.status === 404) return { ok: true, found: false, body: null };
  const body = parseJson(reply.text);
  return body === undefined
    ? fail(ctx, provider, { outcome: "invalid-response" })
    : { ok: true, found: true, body };
}

const SQD_IDENTITY_RPC = { "sqd-base": "publicnode-base", "sqd-arbitrum": "arbitrum-rpc" } as const;

async function sqdHead(ctx: ReadContext, provider: SqdProvider, route: "/finalized-head" | "/head") {
  const reply = await send(ctx, provider, CRYPTO_PROVIDERS[provider].base + route, null, 1_000, false);
  if (!reply.ok) return reply;
  const head = parseJson(reply.text);
  if (!isRecord(head) || typeof head.number !== "number" || !Number.isSafeInteger(head.number) ||
      head.number < 0 || typeof head.hash !== "string" || !HASH.test(head.hash))
    return fail(ctx, provider, { outcome: "invalid-response" });
  return { ok: true as const, number: head.number, hash: head.hash };
}

export async function sqdHistory(ctx: ReadContext, provider: SqdProvider, address: string): Promise<
  | { ok: true; fromBlock: number; toBlock: number; blocks: Record<string, unknown>[] }
  | { ok: false; failure: Failure }
> {
  if (!Object.hasOwn(SQD_IDENTITY_RPC, provider) || !EVM_ADDRESS.test(address))
    throw new CryptoEgressRefused("sqd");
  const base = CRYPTO_PROVIDERS[provider].base;
  const stream = (query: object, cap: number) =>
    send(ctx, provider, base + "/stream", JSON.stringify({ type: "evm", ...query }), cap, false);
  if ((ctx.state.identityUntil.get(provider) ?? 0) <= ctx.now()) {
    const peer = SQD_IDENTITY_RPC[provider];
    const [finalized, identity] = await Promise.all([sqdHead(ctx, provider, "/finalized-head"), checkIdentity(ctx, peer)]);
    if (!finalized.ok) return finalized;
    if (identity) return fail(ctx, provider, { outcome: identity.outcome === "wrong-network" ? "wrong-network" : "skipped" });
    const block = await rpc(ctx, peer, { method: "eth_getBlockByHash", hash: finalized.hash });
    if (!block.ok) return fail(ctx, provider, { outcome: "skipped" });
    if (!isRecord(block.result) || block.result.hash !== finalized.hash ||
        block.result.number !== "0x" + finalized.number.toString(16))
      return fail(ctx, provider, { outcome: "wrong-network" });
    ctx.state.identityUntil.set(provider, ctx.now() + IDENTITY_TTL_MS);
  }
  const tip = await sqdHead(ctx, provider, "/head");
  if (!tip.ok) return tip;
  const fromBlock = Math.max(0, tip.number - 4095);
  const padded = "0x" + address.slice(2).padStart(64, "0");
  const transfer = ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"];
  const blocks: Record<string, unknown>[] = [];
  let cursor = fromBlock;
  for (let page = 0; page < 4; page++) {
    const reply = await stream({
      fromBlock: cursor, toBlock: tip.number,
      fields: {
        block: { number: true, hash: true, timestamp: true },
        transaction: { transactionIndex: true, hash: true, from: true, to: true, input: true, value: true, status: true, gasUsed: true, effectiveGasPrice: true },
        log: { transactionHash: true, logIndex: true, address: true, topics: true, data: true },
      },
      transactions: [{ from: [address] }, { to: [address] }],
      logs: [{ topic0: transfer, topic1: [padded] }, { topic0: transfer, topic2: [padded] }],
    }, 1_000_000);
    if (!reply.ok) return reply;
    // A 200 stream may stop at a shard boundary. Only accept a window that
    // reaches the exact observed head, including its hash.
    const lines = reply.text.trim().split("\n");
    let next = cursor;
    for (const line of lines) {
      const block = parseJson(line);
      if (!isRecord(block) || !isRecord(block.header)) return fail(ctx, provider, { outcome: "invalid-response" });
      const n = block.header.number;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < next || n > tip.number ||
          (n === tip.number && block.header.hash !== tip.hash)) return fail(ctx, provider, { outcome: "invalid-response" });
      blocks.push(block);
      next = n + 1;
    }
    if (next > tip.number) return { ok: true, fromBlock, toBlock: tip.number, blocks };
    cursor = next;
  }
  return fail(ctx, provider, { outcome: "skipped" });
}

/** The read-only methods a lookup may send, with the only values each may
 * carry. Parameters are built here, never passed through. */
export type RpcCall =
  | { method: "eth_chainId" }
  | { method: "eth_blockNumber" }
  | { method: "eth_getBlockByNumber"; height: number }
  | { method: "getGenesisHash" }
  | {
      method:
        | "eth_getTransactionByHash"
        | "eth_getTransactionReceipt"
        | "eth_getBlockByHash";
      hash: string;
    }
  | { method: "getSignatureStatuses" | "getTransaction"; signature: string }
  | { method: "getSignaturesForAddress"; address: string; limit: number };
export const ETHEREUM_METHODS = Object.freeze([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
] as const);
const SOLANA_TRANSACTION_METHODS = [
  "getGenesisHash",
  "getSignatureStatuses",
  "getTransaction",
] as const;
export const SOLANA_METHODS = Object.freeze([
  ...SOLANA_TRANSACTION_METHODS,
  "getSignaturesForAddress",
] as const);
const RPC_MAX_BYTES: Record<RpcCall["method"], number> = {
  eth_chainId: 1_000,
  eth_blockNumber: 1_000,
  getGenesisHash: 1_000,
  // Calldata is at most 128 KB, twice that in hex.
  eth_getTransactionByHash: 400_000,
  eth_getTransactionReceipt: 1_000_000,
  // Transaction hashes only, never full transactions.
  eth_getBlockByHash: 250_000,
  eth_getBlockByNumber: 250_000,
  getSignatureStatuses: 10_000,
  getTransaction: 1_000_000,
  getSignaturesForAddress: 200_000,
};

function rpcParams(chain: CryptoChain, call: RpcCall): unknown[] {
  const ethereum = (ETHEREUM_METHODS as readonly string[]).includes(call.method);
  const solana = (SOLANA_METHODS as readonly string[]).includes(call.method);
  if ((isCryptoEvmNetwork(chain) && !ethereum) || (chain === "solana" && !solana))
    throw new CryptoEgressRefused(call.method);
  switch (call.method) {
    case "eth_chainId":
    case "eth_blockNumber":
    case "getGenesisHash":
      return [];
    case "eth_getBlockByNumber":
      if (!Number.isSafeInteger(call.height) || call.height < 0) throw new CryptoEgressRefused("height");
      return ["0x" + call.height.toString(16), false];
    case "eth_getTransactionByHash":
    case "eth_getTransactionReceipt":
    case "eth_getBlockByHash":
      if (!HASH.test(call.hash)) throw new CryptoEgressRefused("hash");
      return call.method === "eth_getBlockByHash" ? [call.hash, false] : [call.hash];
    case "getSignatureStatuses":
      if (!isSolanaSignature(call.signature)) throw new CryptoEgressRefused("signature");
      return [[call.signature], { searchTransactionHistory: true }];
    case "getTransaction":
      if (!isSolanaSignature(call.signature)) throw new CryptoEgressRefused("signature");
      // A lower cap makes the provider refuse newer confirmed transactions outright.
      return [
        call.signature,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: SOLANA_MAX_TX_VERSION, commitment: "confirmed" },
      ];
    case "getSignaturesForAddress":
      if (
        !isSolanaAddress(call.address) ||
        !Number.isSafeInteger(call.limit) ||
        call.limit < 1 ||
        call.limit > MAX_ITEMS
      )
        throw new CryptoEgressRefused("address");
      return [call.address, { limit: call.limit, commitment: "confirmed" }];
  }
}

/** EIP-1474 "limit exceeded" and the HTTP code some providers put in the body. */
const RATE_LIMIT_CODES = new Set([-32005, 429]);

/** One JSON-RPC call. The answer must echo this request's id. */
export async function rpc(
  ctx: ReadContext,
  provider: EthereumRpcProvider | SolanaRpcProvider,
  call: RpcCall,
  deadlineAt = ctx.deadlineAt,
): Promise<{ ok: true; result: unknown } | { ok: false; failure: Failure }> {
  const { base, api, chain } = CRYPTO_PROVIDERS[provider];
  if (api !== "rpc") throw new CryptoEgressRefused("provider");
  if ((call.method === "eth_getBlockByNumber" && provider !== "alchemy-ethereum") ||
      (call.method === "eth_getBlockByHash" && provider === "alchemy-ethereum"))
    throw new CryptoEgressRefused("block method");
  const params = rpcParams(chain, call);
  let url: string = base;
  if (provider === "helius-solana") {
    if (!ctx.solanaArchiveKey || !(SOLANA_TRANSACTION_METHODS as readonly string[]).includes(call.method))
      throw new CryptoEgressRefused("archive scope");
    url = base + "/?api-key=" + ctx.solanaArchiveKey;
  }
  const id = ctx.nextId++;
  const reply = await send(
    ctx,
    provider,
    url,
    JSON.stringify({ jsonrpc: "2.0", id, method: call.method, params }),
    RPC_MAX_BYTES[call.method],
    false,
    deadlineAt,
  );
  if (!reply.ok) return reply;
  const body = parseJson(reply.text);
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (body as { jsonrpc?: unknown }).jsonrpc !== "2.0" ||
    (body as { id?: unknown }).id !== id
  )
    return fail(ctx, provider, { outcome: "invalid-response" });
  const { error } = body as { error?: unknown };
  if (error !== undefined && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number" && RATE_LIMIT_CODES.has(code)) {
      coolDown(ctx, provider, DEFAULT_COOLDOWN_SECONDS);
      return fail(ctx, provider, {
        outcome: "rate-limited",
        retryAfterSeconds: DEFAULT_COOLDOWN_SECONDS,
      });
    }
    return fail(ctx, provider, { outcome: "rpc-error" });
  }
  if (!Object.hasOwn(body, "result"))
    return fail(ctx, provider, { outcome: "invalid-response" });
  return { ok: true, result: (body as { result: unknown }).result };
}

/** Pin each EVM endpoint to its expected chain ID and each Solana endpoint to its mainnet genesis. */
export async function checkIdentity(
  ctx: ReadContext,
  provider: EthereumRpcProvider | SolanaRpcProvider | "blockscout-op-mainnet",
): Promise<Failure | null> {
  if ((ctx.state.identityUntil.get(provider) ?? 0) > ctx.now()) return null;
  if (provider === "blockscout-op-mainnet") {
    const reply = await send(ctx, provider, CRYPTO_PROVIDERS[provider].base + "/blocks/0", null, 16_384, false);
    if (!reply.ok) return reply.failure;
    const block = parseJson(reply.text);
    if (!isRecord(block) || block.height !== 0 ||
        block.hash !== "0x7ca38a1916c42007829c55e69d3e9a73265554b586a499015373241b8a3fa48b")
      return fail(ctx, provider, { outcome: "wrong-network" }).failure;
    ctx.state.identityUntil.set(provider, ctx.now() + IDENTITY_TTL_MS);
    return null;
  }
  const chain = CRYPTO_PROVIDERS[provider].chain;
  const ethereum = isCryptoEvmNetwork(chain);
  const reply = await rpc(ctx, provider, {
    method: ethereum ? "eth_chainId" : "getGenesisHash",
  });
  if (!reply.ok) return reply.failure;
  if (reply.result !== (ethereum ? "0x" + cryptoEvmChainIds[chain].toString(16) : SOLANA_MAINNET_GENESIS))
    return fail(ctx, provider, { outcome: "wrong-network" }).failure;
  ctx.state.identityUntil.set(provider, ctx.now() + IDENTITY_TTL_MS);
  return null;
}

export type RankedCryptoTransaction = { id: string; height: number; state?: "succeeded" | "failed" };

type HistoryPageBoundary = {
  ordered: boolean;
  highest: number | null;
  highestId: string | null;
  last: number | null;
  more: boolean;
};

export function recordHistoryPage(ctx: ReadContext, rows: readonly { id: string; height: number | null }[], more: boolean) {
  const highest = rows[0]?.height ?? null;
  let highestId: string | null = rows[0]?.id ?? null;
  let previous = Infinity;
  let ordered = true;
  for (const { id, height } of rows) {
    if (!id || height === null || !Number.isSafeInteger(height) || height < 0 || height > previous) {
      ordered = false;
      break;
    }
    if (height === highest && id !== highestId) highestId = null;
    previous = height;
  }
  ctx.historyPages.push({ ordered, highest, highestId, last: rows.at(-1)?.height ?? null, more });
}

export function pagesConfirmNewest(ctx: ReadContext, newest: RankedCryptoTransaction): boolean {
  return ctx.historyPages.length > 0 && ctx.historyPages.every(({ ordered, highest, highestId, last, more }) =>
    ordered && (!more || (last !== null && last < newest.height)) &&
    (highest === null || highest < newest.height || (highest === newest.height && highestId === newest.id)));
}

export function uniqueNewest(rows: { id: string; height: number | null }[]): RankedCryptoTransaction | null {
  let newest: RankedCryptoTransaction | null = null;
  let tied = false;
  const heights = new Map<string, number>();
  for (const { id, height } of rows) {
    if (height === null || !Number.isSafeInteger(height) || height < 0 ||
        (heights.has(id) && heights.get(id) !== height)) return null;
    heights.set(id, height);
    if (!newest || height > newest.height) {
      newest = { id, height };
      tied = false;
    } else if (height === newest.height && id !== newest.id) tied = true;
  }
  return tied ? null : newest;
}

/** What one provider reported, or why it reported nothing. */
export type Observed<T> =
  | { provider: CryptoProviderId; ok: true; value: T }
  | { provider: CryptoProviderId; ok: false; failure: Failure };

export type CryptoAgreement = "agreed" | "single" | "conflict" | "unavailable";

/** Two answers agree when `same` holds; `merge` then combines the fields that
 * move with each provider's own tip (confirmations, commitment). */
export function agree<T>(
  observed: readonly Observed<T>[],
  same: (a: T, b: T) => boolean,
  merge: (a: T, b: T) => T = (a) => a,
): {
  agreement: CryptoAgreement;
  value: T | null;
  observations: { provider: CryptoProviderId; value: T }[];
} {
  const answered = observed.filter(
    (item): item is Extract<Observed<T>, { ok: true }> => item.ok,
  );
  if (!answered.length) return { agreement: "unavailable", value: null, observations: [] };
  if (answered.length === 1)
    return { agreement: "single", value: answered[0].value, observations: [] };
  const [a, b] = answered;
  return same(a.value, b.value)
    ? { agreement: "agreed", value: merge(a.value, b.value), observations: [] }
    : {
        agreement: "conflict",
        value: null,
        observations: answered.map(({ provider, value }) => ({ provider, value })),
      };
}

/** One report per provider, in the order given. A provider that failed a
 * later detail read normally reports that failure. For an independently valid
 * observation, the caller may instead report the outcome it actually used. */
export function sourceReports<T>(
  ctx: ReadContext,
  observed: readonly Observed<T>[],
  found: (value: T) => boolean,
  scope: "all-requests" | "observation" = "all-requests",
): CryptoSourceReport[] {
  return observed.map((item): CryptoSourceReport => {
    const entry = ctx.tallies.get(item.provider);
    const requests = entry?.requests ?? 0;
    const reported = !item.ok ? item.failure : scope === "all-requests" && entry?.failure;
    if (!reported)
      return {
        provider: item.provider,
        outcome: item.ok && found(item.value) ? "answered" : "not-found",
        ...(entry?.failure && "retryAfterSeconds" in entry.failure ? { retryAfterSeconds: entry.failure.retryAfterSeconds } : {}),
        requests,
      };
    return {
      provider: item.provider,
      outcome: reported.outcome,
      ...("retryAfterSeconds" in reported
        ? { retryAfterSeconds: reported.retryAfterSeconds }
        : {}),
      requests,
    };
  });
}

/** Stable comparison of normalized facts. */
export const sameFacts = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A thrown parse error: the provider's answer is not what the method
 * promises. Callers void the provider's observation on any error from a
 * parse, except CryptoEgressRefused. */
export class InvalidAnswer extends Error {
  constructor(detail: string) {
    super(`invalid provider answer: ${detail}`);
    this.name = "InvalidAnswer";
  }
}
export const invalid = (detail: string): never => {
  throw new InvalidAnswer(detail);
};

/** Second-precision ISO time of a chain timestamp in seconds. */
export function isoSeconds(seconds: number | bigint) {
  const ms = Number(seconds) * 1000;
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15
    ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
    : invalid("time");
}
