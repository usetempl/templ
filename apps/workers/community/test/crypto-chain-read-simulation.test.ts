import { knowledgeTestDb } from "./knowledge-sqlite";
import { ensureSchema } from "../src/support-knowledge-schema";
import { readCaseChainFacts } from "../src/managed-agent/crypto-chain-facts";
import { cryptoChainReader } from "../src/managed-agent/crypto-chain-reader";
import { readContext, rpc } from "../src/crypto-chain-read-egress";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { rng, simulate, type Rng } from "@templ/chat/simulation.test.helpers";
import { base58Encode } from "@templ/chat/solana";
import { sha256 } from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  CRYPTO_PROVIDERS,
  createCryptoProviderState,
  parseCryptoAddress,
  parseCryptoTxPermalink,
  readCryptoAddressActivity,
  readCryptoTransaction,
  readNewestCryptoWalletTransaction,
  type CryptoAddressQuery,
  type CryptoChain,
  type CryptoProviderId,
  type CryptoProviderState,
  type CryptoTxQuery,
} from "../src/crypto-chain-read";

const T0 = Date.UTC(2026, 10, 27, 12);
const CHECKED_AT = "2026-11-27T12:00:00Z";
/** Text from the visitor's case. It must never leave Templ or come back. */
const SECRET = "kestrel-42-case-text";
const ARCHIVE_KEY = "synthetic-solana-archive-test-key";
const USDC_ETH = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_SOL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_SOL = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SPL_TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const ESPLORA = ["mempool.space", "blockstream.info"] as const;
const ETHEREUM_RPC = ["publicnode", "drpc"] as const;
const SOLANA_RPC = ["solana-foundation", "publicnode-solana"] as const;
const BASES = Object.fromEntries(
  Object.entries(CRYPTO_PROVIDERS).map(([id, provider]) => [id, provider.base]),
) as Record<CryptoProviderId, string>;

const base58Check = (payload: number[]) => {
  const bytes = Uint8Array.from(payload);
  const checksum = sha256(sha256(bytes, "bytes"), "bytes").slice(0, 4);
  return base58Encode(Uint8Array.from([...bytes, ...checksum]));
};
// The genesis block's address, BIP-173 and BIP-350 vectors, and a P2SH built here.
const SATOSHI = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const P2SH = base58Check([0x05, ...Array<number>(20).fill(7)]);
const P2WPKH = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const P2WSH = "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3";
const P2TR = "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0";
const BTC_ADDRESSES = [SATOSHI, P2SH, P2WPKH, P2WSH, P2TR];
// A zero scalar cannot control funds. Encode it in both private-key
// formats so the same refusal is exercised without publishing a usable key.
const WIF = base58Check([0x80, ...Array<number>(32).fill(0)]);
const XPRV = base58Check([0x04, 0x88, 0xad, 0xe4, ...Array<number>(74).fill(0)]);

const hex = (draw: Rng, bytes: number) => draw.text("0123456789abcdef", bytes * 2);
const randomBytes = (draw: Rng, length: number) =>
  Uint8Array.from({ length }, () => draw.int(0, 255));
const solanaAddress = (draw: Rng) => base58Encode(randomBytes(draw, 32));
const solanaSignature = (draw: Rng) => base58Encode(randomBytes(draw, 64));
const quantity = (value: bigint | number) => "0x" + BigInt(value).toString(16);
const word = (value: bigint) => "0x" + value.toString(16).padStart(64, "0");
const topic = (address: string) => "0x" + "0".repeat(24) + address.slice(2);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
const tokenAccount = (mint: string, owner: string) =>
  getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true, new PublicKey(SPL_TOKEN)).toBase58();

/** Exact decimal text of an integer amount, written apart from the module. */
function decimal(value: bigint, decimals: number) {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}

async function solanaKeypair(seed: Uint8Array) {
  const prefix = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from([...prefix, ...seed]), { name: "Ed25519" }, true, ["sign"]);
  const { x } = (await crypto.subtle.exportKey("jwk", key)) as { x: string };
  return base58Encode(Uint8Array.from([...seed, ...Buffer.from(x, "base64url")]));
}

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  redirect?: RequestRedirect;
  rpc: { jsonrpc: string; id: number; method: string; params: unknown[] } | null;
  provider: CryptoProviderId | "unknown";
};

/** A recorded fake network. Unknown hosts are recorded, then refused. */
function network(route: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const provider =
      (Object.keys(BASES) as CryptoProviderId[]).find(
        (id) => url === BASES[id] || url.startsWith(BASES[id] + "/"),
      ) ?? "unknown";
    const call: Call = {
      url,
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      redirect: init.redirect,
      rpc: typeof init.body === "string" ? JSON.parse(init.body) : null,
      provider,
    };
    calls.push(call);
    if (provider === "unknown") throw new Error(`Request to an unknown host: ${url}`);
    return route(call);
  };
  return { fetch, calls };
}

const deps = (
  fetch: (url: string, init: RequestInit) => Promise<Response>,
  state: CryptoProviderState = createCryptoProviderState(),
  now: () => number = () => T0,
) => ({ fetch, now, state });
const json = (value: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(value), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) },
  });
const rpcReply = (call: Call, result: unknown) => json({ jsonrpc: "2.0", id: call.rpc!.id, result });

const METHODS: Record<"ethereum" | "solana", string[]> = {
  ethereum: ["eth_chainId", "eth_blockNumber", "eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_getBlockByHash"],
  solana: ["getGenesisHash", "getSignatureStatuses", "getTransaction", "getSignaturesForAddress"],
};
const OPTION_KEYS = new Set(["searchTransactionHistory", "encoding", "maxSupportedTransactionVersion", "commitment", "limit"]);
const OPTION_STRINGS = new Set(["jsonParsed", "confirmed"]);
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      expect(OPTION_KEYS.has(key), key).toBe(true);
      strings(item, out);
    }
  return out;
}

/** Every request went to a fixed provider route or read-only method,
 * carried only `values` and nothing from the visitor. */
function expectEgress(calls: readonly Call[], values: readonly string[], archiveKey?: string) {
  const ids = new Set<number>();
  for (const call of calls) {
    expect(call.provider, call.url).not.toBe("unknown");
    expect(JSON.stringify(call)).not.toContain(SECRET);
    expect(call.redirect).toBe("manual");
    const provider = call.provider as CryptoProviderId;
    if (provider === "helius-solana") expect(archiveKey).toBeTruthy();
    else expect(call.url).not.toContain("?");
    const { api, chain } = CRYPTO_PROVIDERS[provider];
    const base = BASES[provider];
    if (api === "rpc") {
      expect(call.url).toBe(provider === "helius-solana" ? base + "/?api-key=" + archiveKey : base);
      expect(call.method).toBe("POST");
      expect(call.headers).toEqual({ accept: "application/json", "content-type": "application/json" });
      const body = call.rpc!;
      expect(Object.keys(body).sort()).toEqual(["id", "jsonrpc", "method", "params"]);
      expect(body.jsonrpc).toBe("2.0");
      expect(ids.has(body.id), "a reused request id").toBe(false);
      ids.add(body.id);
      if (body.method === "eth_getBlockByNumber") expect(provider).toBe("alchemy-ethereum");
      else expect(chain === "solana" ? METHODS.solana : METHODS.ethereum).toContain(body.method);
      for (const text of strings(body.params))
        expect(values.includes(text) || OPTION_STRINGS.has(text), text).toBe(true);
    } else {
      expect(call.method).toBe("GET");
      expect(call.headers).toEqual({ accept: "application/json" });
      expect(call.rpc).toBeNull();
      const path = call.url.slice(base.length);
      const routes =
        api === "esplora"
          ? ["/blocks/tip/height", ...values.flatMap((value) => [`/tx/${value}`, `/address/${value}/txs`])]
          : values.flatMap((value) => [`/addresses/${value}/transactions`, `/addresses/${value}/token-transfers`]);
      expect(routes, call.url).toContain(path);
    }
  }
}

/** What two providers' answers add up to, written apart from the module. */
function expectedAgreement<T>(
  results: { provider: CryptoProviderId; result: T }[],
  key: (result: T) => unknown,
  merge: (a: T, b: T) => T,
) {
  if (!results.length) return { agreement: "unavailable", result: null, observations: [] };
  if (results.length === 1)
    return { agreement: "single", result: results[0].result, observations: [] };
  const [a, b] = results;
  return JSON.stringify(key(a.result)) === JSON.stringify(key(b.result))
    ? { agreement: "agreed", result: merge(a.result, b.result), observations: [] }
    : { agreement: "conflict", result: null, observations: results };
}
const outcomeOf = (read: unknown) => {
  const { agreement, result, observations } = read as Record<string, unknown>;
  return { agreement, result, observations };
};
function sourceNotes(agreement: string, behaviors: Record<string, string>) {
  const notes = new Set<string>();
  if (agreement === "single") notes.add("single-source");
  if (agreement === "conflict") notes.add("providers-conflict");
  if (Object.values(behaviors).includes("rate-limited")) notes.add("provider-wait");
  return notes;
}

const REST_BEHAVIORS = ["ok", "ok", "ok", "not-found", "rate-limited", "http-error", "invalid", "redirect", "too-large"] as const;
type RestBehavior = (typeof REST_BEHAVIORS)[number];
const REST_OUTCOME: Record<RestBehavior, string> = {
  ok: "answered",
  "not-found": "not-found",
  "rate-limited": "rate-limited",
  "http-error": "http-error",
  invalid: "invalid-response",
  redirect: "http-error",
  "too-large": "too-large",
};
function restFailure(behavior: string, wait: number): Response | null {
  if (behavior === "not-found") return new Response("Transaction not found", { status: 404 });
  if (behavior === "rate-limited")
    return new Response("Too Many Requests", { status: 429, headers: { "retry-after": String(wait) } });
  if (behavior === "http-error") return new Response("Internal error", { status: 500 });
  if (behavior === "redirect")
    return new Response(null, { status: 302, headers: { location: `https://elsewhere.example/${SECRET}` } });
  if (behavior === "too-large") return new Response("x".repeat(2_000_001));
  return null;
}

const RPC_BEHAVIORS = ["ok", "ok", "ok", "not-found", "rate-limited", "wrong-network", "wrong-id", "rpc-error", "invalid"] as const;
type RpcBehavior = (typeof RPC_BEHAVIORS)[number] | "processing";
const RPC_OUTCOME: Record<RpcBehavior, string> = {
  ok: "answered",
  processing: "answered",
  "not-found": "not-found",
  "rate-limited": "rate-limited",
  "wrong-network": "wrong-network",
  "wrong-id": "invalid-response",
  "rpc-error": "rpc-error",
  invalid: "invalid-response",
};
function rpcFailure(call: Call, behavior: RpcBehavior, wait: number): Response | null {
  if (behavior === "rate-limited")
    return new Response("Too Many Requests", { status: 429, headers: { "retry-after": String(wait) } });
  if (behavior === "wrong-id") return json({ jsonrpc: "2.0", id: call.rpc!.id + 1000, result: null });
  if (behavior === "rpc-error")
    return json({ jsonrpc: "2.0", id: call.rpc!.id, error: { code: -32000, message: SECRET } });
  return null;
}

type BitcoinFixture = {
  txid: string;
  weight: number;
  fee: number;
  inputs: { address: string; value: number }[];
  outputs: { address: string | null; value: number }[];
  block: { height: number; hash: string; time: number } | null;
};
function bitcoinTx(
  draw: Rng,
  txid: string,
  confirmed: boolean,
  party?: { address: string; side: "in" | "out" },
): BitcoinFixture {
  const outputs: BitcoinFixture["outputs"] = Array.from({ length: draw.int(1, 3) }, () => ({
    address: draw.pick(BTC_ADDRESSES),
    value: draw.int(546, 50_000_000),
  }));
  if (draw.chance(0.2)) outputs.push({ address: null, value: 0 });
  const fee = draw.int(150, 40_000);
  const total = outputs.reduce((sum, output) => sum + output.value, 0) + fee;
  const split = draw.chance(0.5) ? draw.int(1, total - 1) : total;
  const inputs = [{ address: draw.pick(BTC_ADDRESSES), value: split }];
  if (split < total) inputs.push({ address: draw.pick(BTC_ADDRESSES), value: total - split });
  if (party?.side === "in") inputs[0].address = party.address;
  if (party?.side === "out") outputs[0].address = party.address;
  return {
    txid,
    weight: draw.int(400, 4_000),
    fee,
    inputs,
    outputs,
    block: confirmed
      ? { height: draw.int(850_000, 900_000), hash: hex(draw, 32), time: draw.int(1_700_000_000, 1_790_000_000) }
      : null,
  };
}
const esploraJson = (tx: BitcoinFixture) => ({
  txid: tx.txid,
  version: 2,
  locktime: 0,
  size: Math.floor(tx.weight / 4),
  weight: tx.weight,
  fee: tx.fee,
  vin: tx.inputs.map((input) => ({
    txid: "ab".repeat(32),
    vout: 0,
    prevout: {
      scriptpubkey: "0014",
      scriptpubkey_asm: "OP_0",
      scriptpubkey_type: "v0_p2wpkh",
      scriptpubkey_address: input.address,
      value: input.value,
    },
    scriptsig: "",
    scriptsig_asm: "",
    witness: ["3044"],
    is_coinbase: false,
    sequence: 4294967293,
  })),
  vout: tx.outputs.map((output) =>
    output.address === null
      ? { scriptpubkey: "6a04", scriptpubkey_asm: "OP_RETURN", scriptpubkey_type: "op_return", value: 0 }
      : {
          scriptpubkey: "0014",
          scriptpubkey_asm: "OP_0",
          scriptpubkey_type: "v0_p2wpkh",
          scriptpubkey_address: output.address,
          value: output.value,
        },
  ),
  status: tx.block
    ? { confirmed: true, block_height: tx.block.height, block_hash: tx.block.hash, block_time: tx.block.time }
    : { confirmed: false },
});
function bitcoinFacts(tx: BitcoinFixture, confirmations: number | null) {
  const vsize = Math.ceil(tx.weight / 4);
  const tenths = Math.round((tx.fee * 10) / vsize);
  const totalOut = tx.outputs.reduce((sum, output) => sum + output.value, 0);
  return {
    chain: "bitcoin",
    txid: tx.txid,
    state: tx.block ? "confirmed" : "unconfirmed",
    blockHeight: tx.block?.height ?? null,
    blockHash: tx.block?.hash ?? null,
    blockTime: tx.block ? iso(tx.block.time) : null,
    confirmations,
    coinbase: false,
    feeSats: String(tx.fee),
    feeBtc: decimal(BigInt(tx.fee), 8),
    vsize,
    feeRateSatVb: `${Math.floor(tenths / 10)}.${tenths % 10}`,
    inputCount: tx.inputs.length,
    outputCount: tx.outputs.length,
    inputs: tx.inputs.map((input) => ({ address: input.address, valueSats: String(input.value) })),
    outputs: tx.outputs.map((output) => ({
      address: output.address,
      valueSats: String(output.value),
      kind: output.address === null ? "op_return" : "address",
    })),
    totalOutSats: String(totalOut),
    totalOutBtc: decimal(BigInt(totalOut), 8),
  };
}
type Found<T> = { found: true; tx: T } | { found: false };
const lowerConfirmations = <T extends { confirmations: number | null }>(a: Found<T>, b: Found<T>): Found<T> =>
  a.found && b.found
    ? {
        found: true,
        tx: {
          ...a.tx,
          confirmations:
            a.tx.confirmations === null || b.tx.confirmations === null
              ? null
              : Math.min(a.tx.confirmations, b.tx.confirmations),
        },
      }
    : a;
const withoutConfirmations = <T>(result: Found<T>) =>
  result.found ? { ...result.tx, confirmations: null } : result;

function ethereumFixture(draw: Rng, fixedState?: "succeeded" | "failed" | "pending") {
  const hash = "0x" + hex(draw, 32);
  const from = "0x" + hex(draw, 20);
  const to = "0x" + hex(draw, 20);
  const state = fixedState ?? draw.pick(["succeeded", "failed", "pending"] as const);
  const value = draw.chance(0.4) ? 0n : BigInt(draw.int(1, 2 ** 40)) * 1_000_000n;
  const nonce = draw.int(0, 5_000);
  const gasUsed = BigInt(draw.int(21_000, 400_000));
  const price = BigInt(draw.int(1, 200)) * 1_000_000_000n + BigInt(draw.int(0, 999));
  const blob = draw.chance(0.2) ? { used: 131_072n, price: BigInt(draw.int(1, 1_000)) } : null;
  const block =
    state === "pending"
      ? null
      : { number: draw.int(21_000_000, 24_000_000), hash: "0x" + hex(draw, 32), time: draw.int(1_700_000_000, 1_790_000_000) };
  const transfers =
    state === "succeeded"
      ? Array.from({ length: draw.int(0, 3) }, () => ({
          token: draw.chance(0.5) ? USDC_ETH : "0x" + hex(draw, 20),
          from: "0x" + hex(draw, 20),
          to: "0x" + hex(draw, 20),
          amount: draw.chance(0.2) ? 0n : BigInt(draw.int(1, 2 ** 40)),
        }))
      : [];
  const others = state === "succeeded" ? draw.int(0, 2) : 0;
  const input = transfers.length ? "0xa9059cbb" + hex(draw, 64) : draw.pick(["0x", "0x", "0xd0e30db0"]);
  const logs = [
    ...transfers.map((transfer, index) => ({
      address: transfer.token,
      topics: [TRANSFER, topic(transfer.from), topic(transfer.to)],
      data: word(transfer.amount),
      logIndex: quantity(index),
      removed: false,
    })),
    ...Array.from({ length: others }, (_, index) => ({
      address: "0x" + hex(draw, 20),
      topics: [APPROVAL, topic(from), topic(to)],
      data: word(1n),
      logIndex: quantity(transfers.length + index),
      removed: false,
    })),
  ];
  const txJson = {
    hash,
    from,
    to,
    value: quantity(value),
    nonce: quantity(nonce),
    input,
    gas: quantity(500_000),
    gasPrice: quantity(price),
    type: blob ? "0x3" : "0x2",
    chainId: "0x1",
    blockNumber: block ? quantity(block.number) : null,
    blockHash: block?.hash ?? null,
    transactionIndex: block ? "0x0" : null,
  };
  const receiptJson = block
    ? {
        transactionHash: hash,
        status: state === "succeeded" ? "0x1" : "0x0",
        from,
        to,
        contractAddress: null,
        gasUsed: quantity(gasUsed),
        cumulativeGasUsed: quantity(gasUsed),
        effectiveGasPrice: quantity(price),
        blockNumber: quantity(block.number),
        blockHash: block.hash,
        logs,
        type: blob ? "0x3" : "0x2",
        ...(blob ? { blobGasUsed: quantity(blob.used), blobGasPrice: quantity(blob.price) } : {}),
      }
    : null;
  return { hash, from, to, state, value, nonce, gasUsed, price, blob, block, transfers, others, input, txJson, receiptJson };
}
type EthereumFixture = ReturnType<typeof ethereumFixture>;
function ethereumFacts(fx: EthereumFixture, confirmations: number | null) {
  const fee = fx.block ? fx.gasUsed * fx.price + (fx.blob ? fx.blob.used * fx.blob.price : 0n) : null;
  return {
    chain: "ethereum",
    action: fx.transfers.length ? "token-transfer-log" : fx.input !== "0x" ? "contract-call" : fx.value > 0n ? "native-value" : "unknown",
    executionFeeEth: fx.block && fx.blob ? decimal(fx.gasUsed * fx.price, 18) : null,
    blobFeeEth: fx.block && fx.blob ? decimal(fx.blob.used * fx.blob.price, 18) : null,
    l1DataFeeEth: null,
    hash: fx.hash,
    state: fx.state,
    from: fx.from,
    to: fx.to,
    contractCreated: null,
    nonce: String(fx.nonce),
    valueWei: String(fx.value),
    valueEth: decimal(fx.value, 18),
    valueMoved: fx.state === "succeeded" && fx.value > 0n,
    feeWei: fee === null ? null : String(fee),
    feeEth: fee === null ? null : decimal(fee, 18),
    gasUsed: fx.block ? String(fx.gasUsed) : null,
    blockNumber: fx.block?.number ?? null,
    blockHash: fx.block?.hash ?? null,
    blockTime: fx.block ? iso(fx.block.time) : null,
    confirmations,
    selector: fx.input.length >= 10 ? fx.input.slice(0, 10) : null,
    approval: null,
    tokenTransfers: fx.transfers.map((transfer) => ({
      token: transfer.token,
      label: transfer.token === USDC_ETH ? "USDC" : null,
      from: transfer.from,
      to: transfer.to,
      amountRaw: String(transfer.amount),
      amount: transfer.token === USDC_ETH ? decimal(transfer.amount, 6) : null,
    })),
    tokenTransferCount: fx.transfers.length,
    otherLogCount: fx.others,
  };
}
function ethereumRoute(
  fx: EthereumFixture,
  behaviors: Record<(typeof ETHEREUM_RPC)[number], RpcBehavior>,
  tips: Record<(typeof ETHEREUM_RPC)[number], number>,
  waits: Record<(typeof ETHEREUM_RPC)[number], number> = { publicnode: 60, drpc: 60 },
) {
  return (call: Call) => {
    const provider = call.provider as (typeof ETHEREUM_RPC)[number];
    const behavior = behaviors[provider];
    const failure = rpcFailure(call, behavior, waits[provider]);
    if (failure) return failure;
    const { method, params } = call.rpc!;
    if (method === "eth_chainId") return rpcReply(call, behavior === "wrong-network" ? "0x89" : "0x1");
    if (method === "eth_blockNumber") return rpcReply(call, quantity(tips[provider]));
    if (method === "eth_getBlockByHash")
      return rpcReply(
        call,
        fx.block && params[0] === fx.block.hash
          ? { hash: fx.block.hash, number: quantity(fx.block.number), timestamp: quantity(fx.block.time), transactions: [fx.hash] }
          : null,
      );
    if (behavior === "not-found") return rpcReply(call, null);
    if (method === "eth_getTransactionByHash")
      return rpcReply(call, behavior === "invalid" ? { ...fx.txJson, hash: "0x" + "ee".repeat(32) } : fx.txJson);
    if (method === "eth_getTransactionReceipt") return rpcReply(call, fx.receiptJson);
    throw new Error(`Unexpected method ${method}`);
  };
}

function solanaFixture(draw: Rng, usdcTransfer?: bigint) {
  const signature = solanaSignature(draw);
  const otherSignature = solanaSignature(draw);
  const payer = solanaAddress(draw);
  const recipient = solanaAddress(draw);
  const failed = usdcTransfer === undefined && draw.chance(0.3);
  const fee = draw.int(5_000, 90_000);
  const lamports = draw.chance(0.3) ? 0 : draw.int(1, 5_000_000_000);
  const accounts = [payer, recipient, solanaAddress(draw), solanaAddress(draw), SYSTEM];
  const pre = [draw.int(fee + lamports, 900_000_000_000), draw.int(0, 10_000_000_000), 2_039_280, 2_039_280, 1];
  const post = [...pre];
  post[0] -= fee;
  if (!failed) {
    post[0] -= lamports;
    post[1] += lamports;
  }
  const mint = usdcTransfer !== undefined || draw.chance(0.5) ? USDC_SOL : solanaAddress(draw);
  const decimals = mint === USDC_SOL ? 6 : draw.int(0, 9);
  const amount = usdcTransfer ?? (draw.chance(0.4) ? 0n : BigInt(draw.int(1, 1_000_000_000)));
  const payerTokens = amount + BigInt(draw.int(0, 1_000_000));
  const recipientTokens = BigInt(draw.int(0, 1_000_000));
  const balance = (accountIndex: number, owner: string, raw: bigint) => ({
    accountIndex,
    mint,
    owner,
    programId: SPL_TOKEN,
    uiTokenAmount: { amount: String(raw), decimals, uiAmount: null, uiAmountString: "0" },
  });
  const preTokens = [balance(2, payer, payerTokens), balance(3, recipient, recipientTokens)];
  const postTokens = failed
    ? preTokens
    : [balance(2, payer, payerTokens - amount), balance(3, recipient, recipientTokens + amount)];
  const err = failed ? { InstructionError: [1, { Custom: 6001 }] } : null;
  const slot = draw.int(300_000_000, 400_000_000);
  const blockTime = draw.int(1_700_000_000, 1_790_000_000);
  const txJson = {
    slot,
    blockTime,
    version: 0,
    meta: {
      err,
      status: err ? { Err: err } : { Ok: null },
      fee,
      preBalances: pre,
      postBalances: post,
      preTokenBalances: preTokens,
      postTokenBalances: postTokens,
      innerInstructions: [],
      logMessages: [`Program log: Memo ${SECRET}`],
      computeUnitsConsumed: 1_400,
    },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: accounts.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: index < 4, source: "transaction" })),
        instructions: [],
        recentBlockhash: solanaAddress(draw),
      },
    },
  };
  return { signature, otherSignature, payer, recipient, failed, fee, lamports, accounts, pre, post, mint, decimals, amount, err, slot, blockTime, txJson };
}
type SolanaFixture = ReturnType<typeof solanaFixture>;
type Commitment = "processed" | "confirmed" | "finalized";
const RANK: Record<Commitment, number> = { processed: 0, confirmed: 1, finalized: 2 };
function solanaFacts(fx: SolanaFixture, commitment: Commitment) {
  const label = fx.mint === USDC_SOL ? "USDC" : null;
  const moved = !fx.failed && fx.amount > 0n;
  const token = (account: string, owner: string, change: bigint) => ({
    account,
    owner,
    mint: fx.mint,
    label,
    decimals: fx.decimals,
    changeRaw: String(change),
    change: decimal(change, fx.decimals),
  });
  return {
    chain: "solana",
    signature: fx.signature,
    state: fx.failed ? "failed" : "succeeded",
    commitment,
    slot: fx.slot,
    blockTime: iso(fx.blockTime),
    feeLamports: String(fx.fee),
    feeSol: decimal(BigInt(fx.fee), 9),
    feePayer: fx.payer,
    error: fx.failed ? { kind: "InstructionError", instruction: 1, detail: "Custom", code: 6001 } : null,
    solChanges: fx.accounts.flatMap((account, index) => {
      const change = BigInt(fx.post[index]) - BigInt(fx.pre[index]);
      return change === 0n ? [] : [{ account, changeLamports: String(change), changeSol: decimal(change, 9) }];
    }),
    tokenChanges: moved
      ? [token(fx.accounts[2], fx.payer, -fx.amount), token(fx.accounts[3], fx.recipient, fx.amount)]
      : [],
    accountCount: 5,
    omittedChanges: 0,
    onlyFeeCharged: fx.failed ? true : null,
  };
}
const processingFacts = (fx: SolanaFixture) => ({
  chain: "solana",
  signature: fx.signature,
  state: "processing",
  commitment: "processed",
  slot: fx.slot,
  blockTime: null,
  feeLamports: null,
  feeSol: null,
  feePayer: null,
  error: null,
  solChanges: [],
  tokenChanges: [],
  accountCount: 0,
  omittedChanges: 0,
  onlyFeeCharged: null,
});
function solanaRoute(
  fx: SolanaFixture,
  behaviors: Record<(typeof SOLANA_RPC)[number], RpcBehavior>,
  commitments: Record<(typeof SOLANA_RPC)[number], Commitment>,
  waits: Record<(typeof SOLANA_RPC)[number], number>,
) {
  return (call: Call) => {
    const provider = call.provider as (typeof SOLANA_RPC)[number];
    const behavior = behaviors[provider];
    const failure = rpcFailure(call, behavior, waits[provider]);
    if (failure) return failure;
    const { method } = call.rpc!;
    if (method === "getGenesisHash")
      return rpcReply(call, behavior === "wrong-network" ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" : GENESIS);
    if (method === "getSignatureStatuses") {
      if (behavior === "not-found") return rpcReply(call, { context: { slot: fx.slot + 50 }, value: [null] });
      const commitment = behavior === "processing" ? "processed" : commitments[provider];
      return rpcReply(call, {
        context: { slot: fx.slot + 50 },
        value: [
          {
            slot: fx.slot,
            confirmations: commitment === "finalized" ? null : 3,
            err: fx.err,
            status: fx.err ? { Err: fx.err } : { Ok: null },
            confirmationStatus: commitment,
          },
        ],
      });
    }
    if (method === "getTransaction") {
      if (behavior === "not-found" || behavior === "processing") return rpcReply(call, null);
      if (behavior === "invalid")
        return rpcReply(call, { ...fx.txJson, transaction: { ...fx.txJson.transaction, signatures: [fx.otherSignature] } });
      return rpcReply(call, fx.txJson);
    }
    throw new Error(`Unexpected method ${method}`);
  };
}

const L2_READ_PATHS = [
  { chain: "base", id: "0x2105", explorer: "basescan.org", providers: ["drpc-base", "publicnode-base"] },
  { chain: "op-mainnet", id: "0xa", explorer: "optimistic.etherscan.io", providers: ["op-mainnet-rpc", "drpc-op-mainnet"] },
  { chain: "arbitrum", id: "0xa4b1", explorer: "arbiscan.io", providers: ["arbitrum-rpc", "drpc-arbitrum"] },
] as const;
type L2ReadPath = (typeof L2_READ_PATHS)[number];

function layerTwoNetwork(
  path: L2ReadPath,
  fx: EthereumFixture,
  logs: NonNullable<EthereumFixture["receiptJson"]>["logs"],
  fault?: "contradiction" | "wrong-network" | "rate-limited",
) {
  if (!fx.block || !fx.receiptJson) throw new Error("This scenario needs a mined transaction");
  const { block, receiptJson } = fx;
  return network(call => {
    const disagree = call.provider === path.providers[1];
    const method = call.rpc?.method;
    if (disagree && fault === "rate-limited") return new Response(null, { status: 429 });
    if (method === "eth_chainId") return rpcReply(call, disagree && fault === "wrong-network" ? "0x1" : path.id);
    if (method === "eth_blockNumber") return rpcReply(call, quantity(block.number + (disagree ? 6 : 8)));
    if (method === "eth_getBlockByHash") return rpcReply(call, {
      hash: block.hash, number: quantity(block.number), timestamp: quantity(block.time), transactions: [fx.hash],
    });
    if (method === "eth_getTransactionByHash") return rpcReply(call, {
      ...fx.txJson, chainId: path.id, input: logs.some(log => log.topics[0] === TRANSFER) ? "0x3593564c" : "0x095ea7b3" + topic(fx.to).slice(2) + word(8n).slice(2),
    });
    if (method === "eth_getTransactionReceipt") return rpcReply(call, {
      ...receiptJson, blobGasUsed: undefined, blobGasPrice: undefined,
      ...(logs.some(log => log.topics[0] === TRANSFER) ? { l1Fee: "0x12345" } : {}),
      status: disagree && fault === "contradiction" ? "0x0" : receiptJson.status,
      logs: disagree && fault === "contradiction" ? [] : logs,
    });
    throw new Error("Unexpected L2 request: " + method);
  });
}

simulate("binds each L2 receipt to its chain and reports only supported movement and fees", async draw => {
  for (const path of L2_READ_PATHS) {
    for (const state of ["succeeded", "failed"] as const) {
      const fx = ethereumFixture(draw, state);
      const approval = { address: fx.to, topics: [APPROVAL, topic(fx.from), topic(fx.to)], data: word(8n), logIndex: "0x0", removed: false };
      const net = layerTwoNetwork(path, fx, state === "succeeded" ? [approval] : []);
      const url = `https://${path.explorer}/tx/${fx.hash}`;
      const read = await readCryptoTransaction({ chain: path.chain, hash: fx.hash, evidence: { kind: "permalink", url } }, deps(net.fetch));
      expect(read).toMatchObject({ chain: path.chain, kind: "read", agreement: "agreed", result: { found: true, tx: {
        chain: path.chain, state, hash: fx.hash, valueMoved: state === "succeeded" && fx.value > 0n, confirmations: 7,
        action: state === "succeeded" ? "token-approval" : "token-approval-request", tokenTransfers: [], tokenTransferCount: 0,
        approval: state === "succeeded"
          ? { token: fx.to, tokenLabel: null, owner: fx.from, spender: fx.to, spenderLabel: null, amountRaw: "8", amount: null, unlimited: false }
          : null,
      } } });
      if (read.kind !== "read" || !read.result?.found || !("feeWei" in read.result.tx)) throw new Error("Missing mined EVM facts");
      const tx = read.result.tx;
      if (path.chain === "arbitrum") {
        expect(tx.feeWei).toBe(String(fx.gasUsed * fx.price));
      } else {
        // Neither historical L1 data cost nor operator fee was supplied by these providers.
        expect(tx.feeWei).toBeNull();
        expect(tx).toMatchObject({ executionFeeEth: decimal(fx.gasUsed * fx.price, 18), l1DataFeeEth: null });
        expect(read.notes).toContain("l2-fee-unavailable");
      }
      expect(read.notes.includes("approval-not-transfer")).toBe(state === "succeeded");
      expect(new Set(net.calls.map(c => c.provider))).toEqual(new Set(path.providers));
      expectEgress(net.calls, [fx.hash, fx.block!.hash]);
    }
  }
});

simulate("keeps the execution cost separate when a mined Ethereum blob fee cannot be verified", async draw => {
  for (const state of ["succeeded", "failed"] as const) {
    const fx = ethereumFixture(draw, state);
    const execution = fx.gasUsed * fx.price;
    const blobGas = 131072n;
    const blobPrice = BigInt(draw.int(1, 9000));
    const usual = ethereumRoute(fx, { publicnode: "ok", drpc: "ok" },
      { publicnode: fx.block!.number + 1, drpc: fx.block!.number + 2 });
    const used = quantity(blobGas);
    const price = quantity(blobPrice);
    const cases: { txType?: string; receiptType?: string; used?: string; price?: string; total?: bigint }[] = [
      { txType: "0x3", receiptType: "0x3", used, price, total: execution + blobGas * blobPrice },
      { txType: "0x3", receiptType: "0x3", used },
      { txType: "0x3", receiptType: "0x3", price },
      { txType: "0x3", receiptType: "0x3" },
      { receiptType: "0x3" },
      { txType: "0x3" },
      { txType: "0x3", receiptType: "0x3", used, price: "0x0" },
      { txType: "0x3", receiptType: "0x3", used: "0x0", price },
      { txType: "0x2", receiptType: "0x3", used, price },
      { txType: "0x7f", receiptType: "0x7f" },
      ...["0x0", "0x1", "0x2", "0x4"].map(type => ({ txType: type, receiptType: type, total: execution })),
    ];
    for (const entry of cases) {
      const net = network(call => {
        if (call.rpc?.method === "eth_getTransactionByHash") return rpcReply(call, { ...fx.txJson, type: entry.txType });
        if (call.rpc?.method === "eth_getTransactionReceipt") return rpcReply(call, {
          ...fx.receiptJson, type: entry.receiptType, blobGasUsed: entry.used, blobGasPrice: entry.price,
        });
        return usual(call);
      });
      const facts = factsOf(await cryptoChainReader(deps(net.fetch))({
        chain: "ethereum", subject: "transaction", value: fx.hash, permalink: `https://etherscan.io/tx/${fx.hash}`,
      }, readerOptions()));
      expect(facts).toContainEqual({ label: "Status", value: state });
      if (entry.total !== undefined && entry.total > execution) {
        expect(facts).toContainEqual({ label: "Execution fee", value: decimal(execution, 18) + " ETH" });
        expect(facts).toContainEqual({ label: "Fee for posting blob data", value: decimal(blobGas * blobPrice, 18) + " ETH" });
      } else {
        expect(facts.some(fact => fact.label === "Fee for posting blob data")).toBe(false);
      }
      if (entry.total !== undefined) {
        expect(facts).toContainEqual({ label: "Fee", value: decimal(entry.total, 18) + " ETH" });
      } else {
        expect(facts.some(fact => fact.label === "Fee")).toBe(false);
        expect(facts).toContainEqual({ label: "Execution fee", value: decimal(execution, 18) + " ETH" });
        expect(facts.some(fact => fact.label === "Note" && fact.value.includes("full fee could not be verified"))).toBe(true);
      }
    }
  }
});

simulate("reports EVM execution without a confirmation count when only the latest head is unavailable", async draw => {
  const mainnet = { chain: "ethereum", explorer: "etherscan.io", providers: ETHEREUM_RPC } as const;
  for (const path of [mainnet, ...L2_READ_PATHS]) {
    const fx = ethereumFixture(draw, draw.pick(["succeeded", "failed"] as const));
    const block = fx.block!;
    const healthy = path.chain === "ethereum"
      ? network(ethereumRoute(fx, { publicnode: "ok", drpc: "ok" },
        { publicnode: block.number + 8, drpc: block.number + 7 }, { publicnode: 0, drpc: 0 }))
      : layerTwoNetwork(path, fx, fx.receiptJson!.logs);
    const query = { chain: path.chain, hash: fx.hash, evidence: { kind: "permalink" as const, url: `https://${path.explorer}/tx/${fx.hash}` } };
    for (const fault of ["head-429", "missing-peer", "malformed-head", "head-behind", "bad-block", "disagreeing-receipts"]) {
      const observer = path.providers[0];
      const state = createCryptoProviderState();
      const fetch = async (url: string, init: RequestInit) => {
        const { id, method } = JSON.parse(String(init.body));
        const first = url === BASES[observer];
        if (!first && (fault === "missing-peer" || fault === "malformed-head" || fault === "head-behind" || fault === "bad-block"))
          return new Response(null, { status: 403 });
        if (first && method === "eth_blockNumber") {
          if (fault === "malformed-head" || fault === "head-behind") return json({
            jsonrpc: "2.0", id, result: fault === "malformed-head" ? [] : quantity(block.number - 1),
          });
          return new Response(null, { status: 429, headers: { "retry-after": "45" } });
        }
        if (first && fault === "bad-block" && method === "eth_getBlockByHash")
          return json({ jsonrpc: "2.0", id, result: { number: quantity(block.number), hash: fx.hash, timestamp: quantity(block.time) } });
        const response = await healthy.fetch(url, init);
        if (!first && fault === "disagreeing-receipts" && method === "eth_getTransactionReceipt") {
          const body = await response.json() as { result: { gasUsed: string } };
          body.result.gasUsed = quantity(BigInt(body.result.gasUsed) + 1n);
          return json(body);
        }
        return response;
      };
      const read = await readCryptoTransaction(query, deps(fetch, state));
      if (fault === "head-429" || fault === "missing-peer") {
        expect(read).toMatchObject({ agreement: fault === "head-429" ? "agreed" : "single", result: { found: true, tx: {
          hash: fx.hash, chain: path.chain, state: fx.state, blockHash: block.hash, confirmations: null,
        } }, sources: expect.arrayContaining([{ provider: observer, outcome: "answered", retryAfterSeconds: 45, requests: 5 }]) });
        expect(state.cooldownUntil.get(observer)).toBe(T0 + 45_000);
      } else if (fault === "disagreeing-receipts") {
        expect(read).toMatchObject({ agreement: "conflict", result: null });
      } else {
        expect(read).toMatchObject({ agreement: "unavailable", result: null, sources: expect.arrayContaining([
          expect.objectContaining({ provider: observer, outcome: "invalid-response" }),
        ]) });
      }
    }
  }
});

simulate("uses a mined Ethereum receipt after two transport outages within the original call budget", async draw => {
  const fx = ethereumFixture(draw, "succeeded");
  const block = fx.block!;
  const receipt = fx.receiptJson!;
  const query = { chain: "ethereum", hash: fx.hash,
    evidence: { kind: "permalink", url: "https://etherscan.io/tx/" + fx.hash } } as const;
  const primary = ethereumRoute(fx, { drpc: "ok", publicnode: "ok" }, { drpc: block.number + 10, publicnode: block.number + 10 });
  for (const mode of ["early-outage", "after-identity", "partial", "wrong-network", "bad-body", "not-found", "disagreement",
    "missing-block-entry", "reorg", "wrong-log", "pending", "no-record", "expired", "disabled"]) {
    let clock = T0;
    const net = network(call => {
      const method = call.rpc!.method;
      if (call.provider !== "alchemy-ethereum") {
        if (mode === "expired") clock = T0 + 9000;
        if (mode === "after-identity" && method === "eth_chainId") return rpcReply(call, "0x1");
        if (mode === "partial" && (method === "eth_chainId" || method === "eth_getTransactionReceipt"))
          return primary(call);
        if (mode === "wrong-network" && call.provider === "publicnode") return rpcReply(call, "0x5");
        if (mode === "bad-body" && call.provider === "publicnode") return json({ message: "bad" });
        if (mode === "not-found" || mode === "disagreement") {
          if (mode === "disagreement" && call.provider === "publicnode") return primary(call);
          return rpcReply(call, method === "eth_chainId" ? "0x1" : null);
        }
        return new Response(null, { status: 503, headers: { "retry-after": "45" } });
      }
      if (method === "eth_getTransactionByHash" && mode === "pending") return rpcReply(call, { ...fx.txJson, blockNumber: null, blockHash: null });
      if (method === "eth_getTransactionByHash" && mode === "no-record") return rpcReply(call, null);
      if (method === "eth_getTransactionReceipt") {
        if (mode === "pending" || mode === "no-record") return rpcReply(call, null);
        const logs = receipt.logs.map(log => ({ ...log, transactionHash: fx.hash, blockHash: block.hash, blockNumber: quantity(block.number) }));
        if (mode === "wrong-log") logs.push({ address: USDC_ETH, topics: [], data: "0x", logIndex: "0xff", removed: false,
          blockHash: block.hash, blockNumber: quantity(block.number), transactionHash: block.hash });
        return rpcReply(call, { ...receipt, logs });
      }
      if (method === "eth_getBlockByNumber") {
        expect(call.rpc!.params).toEqual([quantity(block.number), false]);
        return rpcReply(call, { hash: mode === "reorg" ? fx.hash : block.hash, number: quantity(block.number),
          timestamp: quantity(block.time), transactions: [mode === "missing-block-entry" ? block.hash : fx.hash] });
      }
      return primary({ ...call, provider: "publicnode" });
    });
    const read = await readCryptoTransaction(query, { ...deps(net.fetch, createCryptoProviderState(), () => clock),
      ethereumReceiptFallback: mode !== "disabled" });
    const backups = net.calls.filter(call => call.provider === "alchemy-ethereum");
    expect(net.calls.length).toBeLessThanOrEqual(10);
    expectEgress(net.calls, [fx.hash, block.hash, quantity(block.number)]);
    if (mode === "early-outage" || mode === "after-identity") {
      expect(read).toMatchObject({ kind: "read", agreement: "single", result: { found: true, tx: {
        state: "succeeded", hash: fx.hash, feeWei: ethereumFacts(fx, null).feeWei,
        confirmations: mode === "early-outage" ? 11 : null,
      } }, sources: expect.arrayContaining([expect.objectContaining({ provider: "alchemy-ethereum", outcome: "answered" })]),
      notes: expect.arrayContaining(["single-source"]) });
      expect(backups).toHaveLength(mode === "early-outage" ? 5 : 4);
    } else if (["missing-block-entry", "reorg", "wrong-log", "pending", "no-record"].includes(mode)) {
      expect(backups.length).toBeGreaterThan(0);
      expect(read).toMatchObject({ agreement: "unavailable", result: null, sources: expect.arrayContaining([
        expect.objectContaining({ provider: "alchemy-ethereum",
          outcome: mode === "pending" || mode === "no-record" ? "no-mined-receipt" : "invalid-response" }),
      ]) });
    } else {
      expect(backups).toHaveLength(0);
      expect(read).toMatchObject(mode === "not-found" ? { agreement: "agreed", result: { found: false } } :
        { agreement: mode === "disagreement" ? "conflict" : "unavailable", result: null });
    }
  }
});

simulate("returns the independent Ethereum receipt before a silent observer uses the desk deadline", async draw => {
  const fx = ethereumFixture(draw, "succeeded");
  const route = network(ethereumRoute(fx, { publicnode: "ok", drpc: "ok" },
    { publicnode: fx.block!.number + 10, drpc: fx.block!.number + 8 }, { publicnode: 0, drpc: 0 }));
  const peerStarted = Promise.withResolvers<void>();
  const deadlineMs = draw.int(300, 500);
  const fetch = (url: string, init: RequestInit) => {
    if (url === BASES.publicnode) {
      peerStarted.resolve();
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    }
    return route.fetch(url, init);
  };
  vi.useFakeTimers();
  try {
    const outerDeadline = new Promise(resolve => setTimeout(() => resolve("desk deadline"), deadlineMs));
    const read = cryptoChainReader({ fetch, state: createCryptoProviderState() })(
      { chain: "ethereum", subject: "transaction", value: fx.hash, permalink: `https://etherscan.io/tx/${fx.hash}` },
      { signal: new AbortController().signal, deadlineMs });
    const delivered = Promise.race([read, outerDeadline]);
    await peerStarted.promise;
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(await delivered).toMatchObject({ ok: true, answeredProviders: ["drpc"], facts: expect.arrayContaining([
      { label: "Sources", value: "only one provider confirmed these details" }, { label: "Status", value: "succeeded" },
    ]) });
  } finally {
    vi.useRealTimers();
  }
});

simulate("keeps a pending or reverted direct ETH request separate from the value actually moved", async draw => {
  for (const state of ["pending", "failed"] as const) {
    const fx = ethereumFixture(draw, state);
    const net = network(call => {
      switch (call.rpc?.method) {
        case "eth_chainId": return rpcReply(call, "0x2105");
        case "eth_getTransactionByHash": return rpcReply(call, { ...fx.txJson, value: "0x1234", input: "0x", chainId: "0x2105" });
        case "eth_getTransactionReceipt": return rpcReply(call, fx.receiptJson);
        case "eth_getBlockByHash": return rpcReply(call, { hash: fx.block!.hash, number: quantity(fx.block!.number), timestamp: quantity(fx.block!.time), transactions: [fx.hash] });
        case "eth_blockNumber": return rpcReply(call, quantity(fx.block!.number + 1));
        default: throw new Error("Unexpected direct value lookup");
      }
    });
    const reading = await cryptoChainReader(deps(net.fetch))({
      chain: "base", subject: "transaction", value: fx.hash, permalink: `https://basescan.org/tx/${fx.hash}`,
    }, { signal: new AbortController().signal, deadlineMs: 1000 });
    expect(reading.ok).toBe(true);
    if (!reading.ok) throw new Error("Expected a public receipt observation");
    const facts = Object.fromEntries(reading.facts.map(fact => [fact.label, fact.value]));
    expect(facts.Status).toBe(state);
    expect(facts["ETH sent directly"]).toBe("none recorded");
    expect(facts.Action).toMatch(/request|attempt/i);
    expect(facts.Action).not.toMatch(/(?:sent|moved|arrived) a[n ]/i);
  }
});

simulate("labels Circle USDC only for the reviewed Arbitrum One and OP Mainnet contracts", async draw => {
  const arbitrumUsdc = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
  const opUsdc = "0x0b2c639c533813f4aa9d7837caf62653d097ff85";
  for (const path of L2_READ_PATHS) {
    const fx = ethereumFixture(draw, "succeeded");
    const reviewed = path.chain === "arbitrum" ? arbitrumUsdc : path.chain === "op-mainnet" ? opUsdc : null;
    const addresses = [
      [arbitrumUsdc, 1n], [opUsdc, 1n],
      [arbitrumUsdc, 1234567890123456789n], [opUsdc, 1234567890123456789n],
      ["0xff970a61a04b1ca14834a43f5de4533ebddb5cc8", 1n], // Bridged USDC.e on Arbitrum One.
      ["0x7f5c764cbc14f9669b88837ca1490cca17c31607", 1n], // Bridged USDC.e on OP Mainnet.
      ["0x" + hex(draw, 20), 1000000n],
    ] as const;
    const logs = addresses.map(([address, amount], index) => ({
      address, topics: [TRANSFER, topic(fx.from), topic(fx.to)], data: word(amount), logIndex: quantity(index), removed: false,
      symbol: "USDC", name: "USD Coin", decimals: 6,
    }));
    const net = layerTwoNetwork(path, fx, logs);
    const read = await readCryptoTransaction({ chain: path.chain, hash: fx.hash, evidence: {
      kind: "permalink", url: `https://${path.explorer}/tx/${fx.hash}`,
    } }, deps(net.fetch));
    expect(read).toMatchObject({ agreement: "agreed", result: { found: true, tx: {
      action: "token-transfer-log", tokenTransfers: addresses.map(([address, raw]) => ({
        token: address, amountRaw: String(raw), label: address === reviewed ? "USDC" : null,
        amount: address === reviewed ? decimal(raw, 6) : null,
      })),
    } } });
    expectEgress(net.calls, [fx.hash, fx.block!.hash]);
  }
});

simulate("reports observed L2 token movements without claiming the transfers alone prove a swap", async draw => {
  const swapTopic = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
  for (const path of L2_READ_PATHS) {
    const fx = ethereumFixture(draw, "succeeded");
    const transfer = { address: USDC_ETH, topics: [TRANSFER, topic(fx.from), topic(fx.to)], data: word(8n), logIndex: "0x0", removed: false };
    const another = { ...transfer, address: fx.from, topics: [TRANSFER, topic(fx.to), topic(fx.from)], logIndex: "0x1" };
    const swapLike = { ...transfer, address: fx.to, topics: [swapTopic, topic(fx.to), topic(fx.from)], logIndex: "0x2" };
    const net = layerTwoNetwork(path, fx, [transfer, another, swapLike]);
    const read = await readCryptoTransaction({ chain: path.chain, hash: fx.hash, evidence: {
      kind: "permalink", url: `https://${path.explorer}/tx/${fx.hash}`,
    } }, deps(net.fetch));
    expect(read).toMatchObject({ agreement: "agreed", result: { found: true, tx: {
      action: "token-transfer-log", tokenTransferCount: 2, otherLogCount: 1,
      ...(path.chain === "arbitrum" ? {} : { feeWei: null, executionFeeEth: decimal(fx.gasUsed * fx.price, 18), l1DataFeeEth: decimal(0x12345n, 18) }),
      tokenTransfers: [{ label: null, amount: null, amountRaw: "8" }, { label: null, amount: null, amountRaw: "8" }],
    } } });
    expectEgress(net.calls, [fx.hash, fx.block!.hash]);
  }
});

simulate("only expands one proven latest inbound Base transfer from bounded wallet history", async draw => {
  const path = L2_READ_PATHS[0];
  const fx = ethereumFixture(draw, "succeeded");
  const block = fx.block!;
  const self = "0x" + hex(draw, 20);
  const inbound = { address: USDC_ETH, topics: [TRANSFER, topic(fx.from), topic(self)], data: word(8n), logIndex: "0x0", removed: false };
  const older = { transactionIndex: 0, hash: "0x" + hex(draw, 32), from: self, to: fx.to, status: 1, value: "0x0", input: "0x", gasUsed: "0x5208", effectiveGasPrice: "0x1" };
  const head = { number: block.number + 1, hash: "0x" + hex(draw, 32), timestamp: block.time + 2 };
  const finalized = { number: block.number - 32, hash: "0x" + hex(draw, 32) };
  for (const scenario of ["inbound", "same-height", "wrong-index", "unrelated", "one-peer", "budget"] as const) {
    const historyNet = network(call => {
      if (call.provider === "publicnode-base") {
        if (call.rpc?.method === "eth_chainId") return rpcReply(call, "0x2105");
        expect(call.rpc?.method).toBe("eth_getBlockByHash");
        expect(call.rpc?.params).toEqual([finalized.hash, false]);
        return rpcReply(call, scenario === "wrong-index" ? null : { hash: finalized.hash, number: "0x" + finalized.number.toString(16) });
      }
      expect(call.provider).toBe("sqd-base");
      if (call.url.endsWith("/finalized-head")) return json(finalized);
      if (call.url.endsWith("/head")) return json(head);
      const body = call.rpc as unknown as { fromBlock: number; toBlock: number; transactions: unknown[]; logs: unknown[] };
      expect(body.toBlock - body.fromBlock).toBe(4095);
      expect(body.transactions).toEqual([{ from: [self] }, { to: [self] }]);
      expect(body.logs).toEqual([{ topic0: [TRANSFER], topic1: [topic(self)] }, { topic0: [TRANSFER], topic2: [topic(self)] }]);
      const interest = { address: inbound.address, data: inbound.data, topics: inbound.topics, transactionHash: fx.hash, logIndex: 0 };
      const header = { number: block.number, hash: block.hash, timestamp: block.time };
      const previous = { header: { number: header.number - 1, hash: "0x" + "14".repeat(32), timestamp: block.time - 2 }, transactions: [older] };
      const blocks = [
        ...(scenario === "same-height" ? [] : [previous]),
        { header, logs: [interest], ...(scenario === "same-height" ? { transactions: [older] } : {}) },
        { header: head },
      ];
      return new Response(blocks.map(b => JSON.stringify(b)).join("\n"));
    });
    const history = await readCryptoAddressActivity({ chain: "base", address: self, limit: 1 }, deps(historyNet.fetch));
    if (scenario === "wrong-index") {
      expect(history).toMatchObject({ activity: null, agreement: "unavailable" });
      expect(history).toMatchObject({ sources: [expect.objectContaining({ outcome: "wrong-network" })] });
      expect(historyNet.calls).toHaveLength(3);
      expect(JSON.stringify(historyNet.calls)).not.toContain(self);
    } else {
      expect(history).toMatchObject({ activity: { chain: "base", transactions: [{ hash: older.hash }], tokenTransfers: [{ hash: fx.hash, to: self }] } });
    }
    const detailLogs = scenario === "unrelated" ? [{ ...inbound, topics: [TRANSFER, topic(fx.from), topic(fx.to)] }] : [inbound];
    const detailNet = layerTwoNetwork(path, fx, detailLogs, scenario === "one-peer" ? "rate-limited" : undefined);
    const reserve = vi.fn(async () => scenario !== "budget");
    expect(await readNewestCryptoWalletTransaction(structuredClone(history), deps(detailNet.fetch), reserve)).toBeNull();
    expect(reserve).not.toHaveBeenCalled();
    const detail = await readNewestCryptoWalletTransaction(history, deps(detailNet.fetch), reserve);
    if (scenario === "inbound") {
      expect(detail).toMatchObject({ kind: "read", chain: "base", id: fx.hash, agreement: "agreed", result: { tx: {
        blockNumber: block.number, from: fx.from, to: fx.to, tokenTransferCount: 1, tokenTransfers: [{ to: self }],
      } } });
    } else {
      expect(detail).toBeNull();
    }
    expect(reserve).toHaveBeenCalledTimes(scenario === "same-height" || scenario === "wrong-index" ? 0 : 1);
    if (scenario === "same-height" || scenario === "wrong-index" || scenario === "budget") expect(detailNet.calls).toHaveLength(0);
    const requests = detailNet.calls.length;
    expect(await readNewestCryptoWalletTransaction(history, deps(detailNet.fetch), reserve)).toBeNull();
    expect(detailNet.calls).toHaveLength(requests);
  }
});

simulate("requires two ordered Blockscout pages before selecting a wallet transaction", async draw => {
  const fx = ethereumFixture(draw, "succeeded");
  const path = L2_READ_PATHS[1];
  const time = iso(fx.block!.time);
  const height = fx.block!.number;
  const tx = (hash: string, n: number) => ({
    hash, block_number: n, status: "ok", timestamp: time, from: { hash: fx.from }, to: { hash: fx.to }, value: "0",
  });
  const transfer = (hash: string, n: number, type = "ERC-20") => ({
    transaction_hash: hash, block_number: n, timestamp: time, log_index: 0, from: { hash: fx.from }, to: { hash: fx.to },
    token: { address_hash: USDC_ETH, type }, total: { value: "8" },
  });
  const lower = "0x" + hex(draw, 32), other = "0x" + hex(draw, 32);
  const next = { block_number: height - 2 };
  for (const scenario of ["ordered", "exhausted", "tx-boundary", "token-boundary", "unordered", "hidden-nft", "pending", "missing"] as const) {
    const index = network(call => {
      if (call.url.endsWith("/blocks/0"))
        return json({ height: 0, hash: "0x7ca38a1916c42007829c55e69d3e9a73265554b586a499015373241b8a3fa48b" });
      if (call.url.endsWith("/transactions")) {
        if (scenario === "missing") return new Response(null, { status: 429 });
        const rows = [tx(fx.hash, height), tx(lower, height - 1)];
        if (scenario === "unordered") rows.reverse();
        if (scenario === "tx-boundary") rows.pop();
        return json({ items: scenario === "pending" ? [{ ...tx(other, height), status: null, timestamp: null, block_number: null }, ...rows] : rows, next_page_params: next });
      }
      const items = scenario === "exhausted" ? []
        : scenario === "hidden-nft" ? [transfer(other, height + 1, "ERC-721"), transfer(lower, height - 1)]
        : scenario === "token-boundary" ? [transfer(fx.hash, height)] : [transfer(lower, height - 1), transfer(other, height - 2)];
      return json({ items, next_page_params: scenario === "exhausted" ? null : next });
    });
    const history = await readCryptoAddressActivity({ chain: "op-mainnet", address: fx.from, limit: 1 }, deps(index.fetch));
    expect(history).toMatchObject({ kind: "read", activity: { history: { transactions: { complete: false } } } });
    const reserve = vi.fn(async () => true);
    const detail = layerTwoNetwork(path, fx, []);
    const read = await readNewestCryptoWalletTransaction(history, deps(detail.fetch), reserve);
    if (scenario === "ordered" || scenario === "exhausted") {
      expect(read).toMatchObject({ chain: "op-mainnet", id: fx.hash, agreement: "agreed", result: { tx: { blockNumber: height } } });
      expect(reserve).toHaveBeenCalledOnce();
    } else {
      expect(read).toBeNull();
      expect(reserve).not.toHaveBeenCalled();
      expect(detail.calls).toHaveLength(0);
    }
  }
});

simulate("reports partial and conflicting L2 sources without substituting Ethereum", async draw => {
  for (const path of L2_READ_PATHS) {
    const fx = ethereumFixture(draw, "succeeded");
    const url = `https://${path.explorer}/tx/${fx.hash}`;
    const query = { chain: path.chain, hash: fx.hash, evidence: { kind: "permalink", url } } as const;
    for (const fault of ["contradiction", "wrong-network", "rate-limited"] as const) {
      const net = layerTwoNetwork(path, fx, [], fault);
      const read = await readCryptoTransaction(query, deps(net.fetch));
      expect(read).toMatchObject(fault === "contradiction"
        ? { agreement: "conflict", result: null, notes: expect.arrayContaining(["providers-conflict"]) }
        : { agreement: "single", result: { found: true, tx: { chain: path.chain } },
            sources: expect.arrayContaining([{ provider: path.providers[1], outcome: fault, requests: expect.any(Number), ...(fault === "rate-limited" ? { retryAfterSeconds: expect.any(Number) } : {}) }]) });
      if (fault === "wrong-network" || fault === "rate-limited") {
        expect(net.calls.filter(call => call.provider === path.providers[1]).map(call => call.rpc?.method)).toEqual(["eth_chainId"]);
      }
      expectEgress(net.calls, [fx.hash, fx.block!.hash]);
    }
    const net = layerTwoNetwork(path, fx, []);
    const another = L2_READ_PATHS.find(entry => entry.chain !== path.chain)!;
    const mismatch = { ...query, evidence: { kind: "permalink" as const, url: `https://${another.explorer}/tx/${fx.hash}` } };
    expect(await readCryptoTransaction(mismatch, deps(net.fetch))).toMatchObject({ kind: "refused", reason: "evidence-mismatch" });
    expect(await readCryptoTransaction({ ...query, evidence: { kind: "key-guard", check: () => Promise.resolve({ outcome: "clear" }) } }, deps(net.fetch))).toMatchObject({ kind: "refused" });
    expect(net.calls).toHaveLength(0);
  }
});

/** Records from the 2026-11-29 head-to-head benchmark (crypto-head-to-head-20261129/evidence).
 * Values the records did not keep (gas, input addresses, account keys) are drawn per seed. */
const BENCHMARK = {
  base: {
    hash: "0x894e0dbb5dcf907ee98e44fe595ff30ca16fcdc24c54121e9f4cdf4dfec7d9b2",
    contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    owner: "0x618630147b30be5fa2d9b247bcecfb80225b258f",
    spender: "0x000000000022d473030f116ddee9f6b43ac78ba3",
    input: "0x095ea7b3000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba30000000000000000000000000000000000000000000000000000000006422c40",
    amount: "0x0000000000000000000000000000000000000000000000000000000006422c40",
    blockHash: "0xdc6ac0cb5c8d8759f448424f1f7b21987dc0e7783c288d2c3027e819a28f3088",
    blockNumber: 15_000_000,
    blockTime: 0x66542063,
  },
  bitcoin: {
    txid: "ad5fa9e569c758fdaa76a5e3e008ed12ad322f42bf993edb65210a402be6ab64",
    fee: 46_355,
    outputs: [
      { address: "bc1qjexlwwcecvgwqlqntqq4924mw62gznwvuz04ah", value: 60_000_000 },
      { address: "bc1qhgu5ufm696qrj8lv4uecfff0u5kag7zy7rxh3p", value: 40_000_000 },
    ],
    block: { height: 977_998, hash: "00000000000000000001efebce2e941fa251ed9d1edd857172aead7f3acd33f9", time: 1_795_910_008 },
  },
  solana: {
    signature: "4K1A8A9rkvhDjyiBekp5fK2Ppbjb9XXS42Z2W5GAcP4PbJ9J6Sa7r8AsrYYwK4k16igDhiVdcZQokojQ1EqxoaoL",
    slot: 475_210_172,
    version: 1,
    err: { InstructionError: [4, { Custom: 7714 }] },
    fee: 5_000,
    program: "AicCDBBx6M4Z1DAa4Ehm9Cy2PGybBfUTRDytncCVmqEk",
  },
} as const;
const MAX_UINT = (1n << 256n) - 1n;

function factsOf(reading: Awaited<ReturnType<ReturnType<typeof cryptoChainReader>>>) {
  if (!reading.ok) throw new Error("Expected a network reading, got " + reading.reason);
  return reading.facts;
}
const factValue = (facts: readonly { label: string; value: string }[], label: string) =>
  facts.find((entry) => entry.label === label)?.value;
const readerOptions = () => ({ signal: new AbortController().signal, deadlineMs: 8_000 });

const APPROVAL_FAULTS = ["event-amount", "event-owner", "event-spender", "event-emitter", "duplicate-event", "no-event"] as const;
type ApprovalCase = "exact" | "reverted" | (typeof APPROVAL_FAULTS)[number];
function baseApprovalNetwork(draw: Rng, scenario: ApprovalCase, amount: bigint) {
  const b = BENCHMARK.base;
  const input = b.input.slice(0, 74) + word(amount).slice(2);
  const stranger = () => "0x" + hex(draw, 20);
  const event = {
    address: scenario === "event-emitter" ? stranger() : b.contractAddress,
    topics: [APPROVAL, topic(scenario === "event-owner" ? stranger() : b.owner), topic(scenario === "event-spender" ? stranger() : b.spender)],
    data: word(scenario === "event-amount" ? amount + 1n : amount),
    blockHash: b.blockHash, blockNumber: quantity(b.blockNumber), blockTimestamp: quantity(b.blockTime),
    transactionHash: b.hash, transactionIndex: "0x8", logIndex: "0x12", removed: false,
  };
  const logs = scenario === "no-event" || scenario === "reverted" ? []
    : scenario === "duplicate-event" ? [event, { ...event, logIndex: "0x13" }] : [event];
  const gasUsed = quantity(draw.int(40_000, 60_000));
  const price = quantity(draw.int(1_000_000, 50_000_000));
  const l1Fee = quantity(draw.int(1, 9_999_999));
  const tip = quantity(b.blockNumber + draw.int(0, 40));
  return network((call) => {
    switch (call.rpc?.method) {
      case "eth_chainId": return rpcReply(call, "0x2105");
      case "eth_blockNumber": return rpcReply(call, tip);
      case "eth_getBlockByHash":
        return rpcReply(call, { hash: b.blockHash, number: quantity(b.blockNumber), timestamp: quantity(b.blockTime), transactions: [b.hash] });
      case "eth_getTransactionByHash":
        return rpcReply(call, {
          hash: b.hash, from: b.owner, to: b.contractAddress, value: "0x0", nonce: "0x2a", input, gas: "0x186a0", gasPrice: price,
          type: "0x2", chainId: "0x2105", blockNumber: quantity(b.blockNumber), blockHash: b.blockHash, transactionIndex: "0x8",
        });
      case "eth_getTransactionReceipt":
        return rpcReply(call, {
          transactionHash: b.hash, status: scenario === "reverted" ? "0x0" : "0x1", from: b.owner, to: b.contractAddress, contractAddress: null,
          gasUsed, cumulativeGasUsed: gasUsed, effectiveGasPrice: price, l1Fee,
          blockNumber: quantity(b.blockNumber), blockHash: b.blockHash, logs, type: "0x2",
        });
      default: throw new Error("Unexpected Base request " + call.rpc?.method);
    }
  });
}

simulate("proves the benchmark Base approval only from matching calldata and Approval event", async (draw) => {
  const b = BENCHMARK.base;
  const permalink = `https://basescan.org/tx/${b.hash}`;
  const positive = BigInt(b.amount);
  for (const [scenario, amount] of [
    ["exact", 0n], ["exact", positive], ["exact", MAX_UINT],
    ["reverted", 0n], ["reverted", positive],
    ["no-event", 0n], ["event-amount", 0n], [draw.pick(APPROVAL_FAULTS), positive],
  ] as const) {
    const net = baseApprovalNetwork(draw, scenario, amount);
    const read = await readCryptoTransaction({ chain: "base", hash: b.hash, evidence: { kind: "permalink", url: permalink } }, deps(net.fetch));
    expectEgress(net.calls, [b.hash, b.blockHash]);
    const proven = scenario === "exact";
    expect(read).toMatchObject({ kind: "read", agreement: "agreed", result: { found: true, tx: {
      state: scenario === "reverted" ? "failed" : "succeeded",
      action: proven ? "token-approval" : "token-approval-request",
      valueMoved: false, tokenTransfers: [], tokenTransferCount: 0,
      approval: proven
        ? {
            token: b.contractAddress, tokenLabel: "USDC", owner: b.owner, spender: b.spender, spenderLabel: "Permit2",
            amountRaw: amount.toString(), amount: decimal(amount, 6), unlimited: amount === MAX_UINT,
          }
        : null,
    } } });
    expect((read as { notes: string[] }).notes.includes("approval-not-transfer")).toBe(proven);
    const facts = factsOf(await cryptoChainReader(deps(net.fetch))({ chain: "base", subject: "transaction", value: b.hash, permalink }, readerOptions()));
    const permission = factValue(facts, "Spending permission");
    expect(permission).toBe(proven
      ? `${amount === MAX_UINT ? "unlimited" : decimal(amount, 6)} USDC for Permit2, a contract on Templ's reviewed list; the approve call and the token's Approval event match`
      : undefined);
    expect(factValue(facts, "Token transfers")).toBe("none recorded");
    expect(!!factValue(facts, "Verification")?.includes("event logs")).toBe(proven);
    expect(factValue(facts, "ETH sent directly")).toBe("none recorded");
    const action = factValue(facts, "Action");
    if (!proven) expect(action).toBe("asked the token contract to set a spending limit");
    else if (amount === 0n) expect(action).toBe("set this spender's allowance for this token to zero in this transaction");
    else expect(action).toBe("set this spender's allowance for this token in this transaction");
    // The permission names the spender by its reviewed label only.
    for (const id of [b.spender, b.spender.slice(-8), b.contractAddress.slice(-8)]) expect(permission ?? "").not.toContain(id);
  }
});

simulate("reports the benchmark Bitcoin fee in sats and BTC", async (draw) => {
  const r = BENCHMARK.bitcoin;
  const spent = r.outputs.reduce((sum, output) => sum + output.value, 0) + r.fee;
  const split = draw.int(1, spent - 1);
  const tx: BitcoinFixture = {
    txid: r.txid, weight: draw.int(400, 4_000), fee: r.fee, block: r.block, outputs: [...r.outputs],
    inputs: draw.chance(0.5)
      ? [{ address: draw.pick(BTC_ADDRESSES), value: spent }]
      : [{ address: draw.pick(BTC_ADDRESSES), value: split }, { address: draw.pick(BTC_ADDRESSES), value: spent - split }],
  };
  const tips = { "mempool.space": r.block.height + draw.int(0, 20), "blockstream.info": r.block.height + draw.int(0, 20) };
  const net = network((call) => call.url.endsWith("/blocks/tip/height")
    ? new Response(String(tips[call.provider as (typeof ESPLORA)[number]]))
    : json(esploraJson(tx)));
  const permalink = `https://mempool.space/tx/${r.txid}`;
  const read = await readCryptoTransaction({ chain: "bitcoin", txid: r.txid, evidence: { kind: "permalink", url: permalink } }, deps(net.fetch));
  expectEgress(net.calls, [r.txid]);
  expect(read).toMatchObject({ agreement: "agreed", result: { found: true, tx: {
    state: "confirmed", feeSats: "46355", feeBtc: "0.00046355", totalOutBtc: "1", blockHeight: r.block.height,
    confirmations: Math.min(tips["mempool.space"], tips["blockstream.info"]) - r.block.height + 1,
  } } });
  const facts = factsOf(await cryptoChainReader(deps(net.fetch))({ chain: "bitcoin", subject: "transaction", value: r.txid, permalink }, readerOptions()));
  const tenths = Math.round((r.fee * 10) / Math.ceil(tx.weight / 4));
  expect(factValue(facts, "Fee")).toBe(`0.00046355 BTC (46355 sats, ${Math.floor(tenths / 10)}.${tenths % 10} sat/vB)`);
  expect(facts.filter((entry) => entry.label === "Output").map((entry) => entry.value))
    .toEqual([`0.6 BTC to ${r.outputs[0].address}`, `0.4 BTC to ${r.outputs[1].address}`]);
});

simulate("separates a Bitcoin payment from its output total and identifies a block reward", async (draw) => {
  const tx = bitcoinTx(draw, hex(draw, 32), true);
  for (const count of [1, 4, 5, 12]) {
    tx.outputs = Array.from({length: count}, () => ({address: draw.pick(BTC_ADDRESSES), value: draw.int(600, 200000)}));
    const total = tx.outputs.reduce((sum, item) => sum + item.value, 0);
    tx.inputs = [{address: draw.pick(BTC_ADDRESSES), value: total + tx.fee}];
    const payment = esploraJson(tx);
    const generation = { ...payment, fee: 0, vin: [{txid: "0".repeat(64), vout: 4294967295, prevout: null, is_coinbase: true}] };
    for (const [body, reward] of [[payment, false], [generation, true]] as const) {
      const net = network(call => call.url.endsWith("/blocks/tip/height") ? new Response(String(tx.block!.height + 5)) : json(body));
      const view = factsOf(await cryptoChainReader(deps(net.fetch))({
        chain: "bitcoin", subject: "transaction", value: tx.txid, permalink: "https://mempool.space/tx/" + tx.txid,
      }, readerOptions()));
      expect(factValue(view, "Total output")).toContain(decimal(BigInt(total), 8) + " BTC");
      expect(factValue(view, "Outputs")).toContain(String(count));
      expect(factValue(view, "Outputs")?.includes("some outputs are shown")).toBe(count > 4);
      expect(factValue(view, "Total output")?.includes("including any change")).toBe(!reward && count > 1);
      expect(factValue(view, "Transaction type")?.includes("block reward") ?? false).toBe(reward);
      expect(view.filter(item => item.label === "Output")).toHaveLength(Math.min(count, 4));
      expectEgress(net.calls, [tx.txid]);
    }
    const bad = { ...generation, vin: [{...generation.vin[0], txid: hex(draw, 32)}] };
    const net = network(() => json(bad));
    const lookup = await readCryptoTransaction({chain:"bitcoin", txid:tx.txid, evidence:{kind:"permalink", url:"https://mempool.space/tx/" + tx.txid}}, deps(net.fetch));
    expect(lookup).toMatchObject({kind:"read", result:null});
  }
});

/** A public Solana RPC that refuses a getTransaction whose version cap is below the transaction's. */
function solanaVersionedRoute(txJson: { version: number }, commitments: Record<(typeof SOLANA_RPC)[number], Commitment>) {
  const r = BENCHMARK.solana;
  return (call: Call) => {
    const { method, params } = call.rpc!;
    if (method === "getGenesisHash") return rpcReply(call, GENESIS);
    if (method === "getSignatureStatuses") {
      const commitment = commitments[call.provider as (typeof SOLANA_RPC)[number]];
      return rpcReply(call, { context: { slot: r.slot + 40 }, value: [{
        slot: r.slot, confirmations: commitment === "finalized" ? null : 12, err: r.err, status: { Err: r.err }, confirmationStatus: commitment,
      }] });
    }
    if (method === "getTransaction") {
      const cap = (params[1] as { maxSupportedTransactionVersion?: number }).maxSupportedTransactionVersion;
      return cap === undefined || cap < txJson.version
        ? json({ jsonrpc: "2.0", id: call.rpc!.id, error: { code: -32015, message: `Transaction version (${txJson.version}) is not supported by the requesting client.` } })
        : rpcReply(call, txJson);
    }
    throw new Error("Unexpected Solana request " + method);
  };
}

simulate("reads the benchmark confirmed Solana v1 failure as fee paid and transfer reverted", async (draw) => {
  const r = BENCHMARK.solana;
  const payer = solanaAddress(draw);
  const accounts = [payer, solanaAddress(draw), solanaAddress(draw), r.program, SYSTEM];
  const pre = [draw.int(r.fee + 1, 50_000_000_000), draw.int(0, 9_000_000_000), 2_039_280, 1_141_440, 1];
  const post = [pre[0] - r.fee, ...pre.slice(1)];
  const tokens = draw.chance(0.5)
    ? [{ accountIndex: 2, mint: USDC_SOL, owner: payer, programId: SPL_TOKEN, uiTokenAmount: { amount: String(draw.int(1, 9_000_000)), decimals: 6, uiAmount: null, uiAmountString: "0" } }]
    : [];
  const txJson = {
    slot: r.slot, blockTime: draw.int(1_790_000_000, 1_795_900_000), version: r.version,
    meta: {
      err: r.err, status: { Err: r.err }, fee: r.fee, preBalances: pre, postBalances: post,
      preTokenBalances: tokens, postTokenBalances: tokens, innerInstructions: [],
      logMessages: [
        `Program ${r.program} invoke [1]`,
        `Program ${r.program} consumed 1459 of 153960 compute units`,
        `Program ${r.program} failed: custom program error: 0x1e22 ${SECRET}`,
      ],
      computeUnitsConsumed: 1_459,
    },
    transaction: {
      signatures: [r.signature],
      message: {
        accountKeys: accounts.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: index < 3, source: "transaction" })),
        instructions: [], recentBlockhash: solanaAddress(draw),
      },
    },
  };
  const commitments = { "solana-foundation": draw.pick(["confirmed", "finalized"] as const), "publicnode-solana": draw.pick(["confirmed", "finalized"] as const) };
  const net = network(solanaVersionedRoute(txJson, commitments));
  const read = await readCryptoTransaction({ chain: "solana", signature: r.signature }, deps(net.fetch));
  expectEgress(net.calls, [r.signature]);
  expect(read).toMatchObject({ agreement: "agreed", result: { found: true, tx: {
    state: "failed", slot: r.slot, feeLamports: "5000", feeSol: "0.000005", feePayer: payer, onlyFeeCharged: true,
    error: { kind: "InstructionError", instruction: 4, detail: "Custom", code: 7714 },
    solChanges: [{ account: payer, changeLamports: "-5000", changeSol: "-0.000005" }], tokenChanges: [],
  } } });
  expect((read as { notes: string[] }).notes).toContain("failed-fee-charged");
  expect(JSON.stringify(read)).not.toContain(SECRET);
  const facts = factsOf(await cryptoChainReader(deps(net.fetch))({ chain: "solana", subject: "transaction", value: r.signature }, readerOptions()));
  expect(factValue(facts, "Status")).toBe("failed");
  expect(factValue(facts, "Fee")).toBe("0.000005 SOL (5000 lamports)");
  expect(factValue(facts, "Error")).toBe("instruction 5 failed with program error 7714");
  expect(factValue(facts, "Funds moved")).toBe("none; the failed transaction was reverted and only the network fee left the fee payer");
  expect(JSON.stringify(facts)).not.toContain(SECRET);

  // A failed transaction that shows another balance change is not called fee-only.
  const moved = { ...txJson, meta: { ...txJson.meta, postBalances: [post[0] - 1, post[1] + 1, ...post.slice(2)] } };
  expect(await readCryptoTransaction({ chain: "solana", signature: r.signature }, deps(network(solanaVersionedRoute(moved, commitments)).fetch)))
    .toMatchObject({ result: { found: true, tx: { state: "failed", onlyFeeCharged: false } } });
  const partial = { ...txJson, meta: { ...txJson.meta, postTokenBalances: undefined } };
  expect(await readCryptoTransaction({ chain: "solana", signature: r.signature }, deps(network(solanaVersionedRoute(partial, commitments)).fetch)))
    .toMatchObject({ result: { found: true, tx: { feeLamports: "5000", onlyFeeCharged: null, tokenChangesIncomplete: true } } });
  const large = Number.MAX_SAFE_INTEGER + 1;
  const rounded = { ...txJson, meta: { ...txJson.meta, preBalances: [pre[0], large, ...pre.slice(2)], postBalances: [post[0], large, ...post.slice(2)] } };
  expect(await readCryptoTransaction({ chain: "solana", signature: r.signature }, deps(network(solanaVersionedRoute(rounded, commitments)).fetch)))
    .toMatchObject({ result: { found: true, tx: { onlyFeeCharged: false, omittedChanges: 1 } } });
  // A version past the parser's cap is no answer, never a guess.
  const future = { ...txJson, version: 2 };
  const refused = network((call) => call.rpc!.method === "getTransaction" ? rpcReply(call, future) : solanaVersionedRoute(future, commitments)(call));
  expect(await readCryptoTransaction({ chain: "solana", signature: r.signature }, deps(refused.fetch)))
    .toMatchObject({ agreement: "unavailable", result: null });
});

simulate("distinguishes missing Solana token records from recorded empty balances", async draw => {
  const fx = solanaFixture(draw, 1_000_000n);
  const commitments = { "solana-foundation": "confirmed", "publicnode-solana": "finalized" } as const;
  for (const mode of draw.shuffle(["complete", "no-before", "no-after", "neither", "no-owner", "created"] as const)) {
    const meta = structuredClone(fx.txJson.meta);
    const record: Record<string, unknown> = { ...meta };
    if (mode === "no-before" || mode === "neither") delete record.preTokenBalances;
    if (mode === "no-after" || mode === "neither") delete record.postTokenBalances;
    if (mode === "no-owner") Reflect.deleteProperty(meta.preTokenBalances[1], "owner");
    if (mode === "created") record.preTokenBalances = meta.preTokenBalances.slice(0, 1);
    const transaction = { ...fx.txJson, meta: record };
    const entry = { signature: fx.signature, slot: fx.slot, err: null, confirmationStatus: "confirmed" };
    const standard = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
      commitments, { "solana-foundation": 0, "publicnode-solana": 0 });
    const net = network(call => {
      const { method, params } = call.rpc!;
      if (method === "getTransaction") return rpcReply(call, transaction);
      if (method === "getSignaturesForAddress") return rpcReply(call, params[0] === fx.recipient ? [entry] : []);
      return standard(call);
    });
    const tx = await readCryptoTransaction({ chain: "solana", signature: fx.signature }, deps(net.fetch));
    if (tx.kind !== "read" || tx.chain !== "solana" || !tx.result?.found) throw new Error("Missing synthetic transaction");
    expect(tx.result.tx.feeLamports).toBe(String(fx.fee));
    const amountUnknown = mode === "no-before" || mode === "no-after" || mode === "neither";
    expect(tx.notes.includes("solana-token-data-incomplete")).toBe(amountUnknown);
    expect(tx.result.tx.tokenChanges.length).toBe(amountUnknown ? 0 : 2);
    if (mode === "no-owner")
      expect(tx.result.tx.tokenChanges.find(row => row.account === fx.accounts[3])?.owner).toBeNull();
    const history = await readCryptoAddressActivity({ chain: "solana", address: fx.recipient }, deps(net.fetch));
    if (history.kind !== "read" || history.chain !== "solana" || !history.activity) throw new Error("Missing synthetic history");
    const change = history.activity.items[0]?.change;
    expect(change).toBeTruthy();
    const walletAmountUnknown = amountUnknown || mode === "no-owner";
    expect(history.notes.includes("solana-token-data-incomplete")).toBe(walletAmountUnknown);
    if (walletAmountUnknown) expect(change!.tokens).toEqual([]);
    else expect(change!.tokens[0]?.changeRaw).toBe(mode === "created" ? meta.postTokenBalances[1].uiTokenAmount.amount : "1000000");
  }
}, { runs: 3 });

simulate("preserves agreed Solana history when its balance details differ or cannot be read", async draw => {
  const fx = solanaFixture(draw, 1_000_000n);
  const entry = { signature: fx.signature, slot: fx.slot, err: null, confirmationStatus: "confirmed" };
  const standard = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
    { "solana-foundation": "confirmed", "publicnode-solana": "finalized" }, { "solana-foundation": 0, "publicnode-solana": 0 });
  for (const mode of draw.shuffle(["incomplete", "conflict", "unavailable", "single", "agreed"] as const)) {
    const net = network(call => {
      const { method, params } = call.rpc!;
      if (method === "getSignaturesForAddress") return rpcReply(call, params[0] === fx.recipient ? [entry] : []);
      if (method !== "getTransaction") return standard(call);
      if (mode === "unavailable" || (mode === "single" && call.provider === "publicnode-solana"))
        return new Response(null, { status: 503 });
      const tx = structuredClone(fx.txJson);
      if (call.provider === "publicnode-solana") {
        if (mode === "incomplete") Reflect.deleteProperty(tx.meta, "postTokenBalances");
        if (mode === "conflict") tx.meta.postTokenBalances[1].uiTokenAmount.amount = "91000000";
      }
      return rpcReply(call, tx);
    });
    const history = await readCryptoAddressActivity({ chain: "solana", address: fx.recipient }, deps(net.fetch));
    if (history.kind !== "read" || history.chain !== "solana" || !history.activity) throw new Error("Missing history");
    const item = history.activity.items[0];
    expect(item).toMatchObject({ signature: fx.signature, agreement: "agreed", state: "succeeded" });
    expect(history.agreement).toBe("agreed");
    expect(history.notes.includes("solana-token-data-incomplete")).toBe(mode === "incomplete");
    if (mode === "single" || mode === "agreed") {
      expect(item).not.toHaveProperty("changeIssue");
      expect(item.change?.tokens[0]?.changeRaw).toBe("1000000");
      expect(item.change?.seenBy).toHaveLength(mode === "agreed" ? 2 : 1);
      continue;
    }
    expect(item).toMatchObject({ change: null, changeIssue: mode });
    const reading = await cryptoChainReader(deps(net.fetch))({ chain: "solana", subject: "address", value: fx.recipient }, readerOptions());
    if (!reading.ok) throw new Error("Missing agreed history from the guest reader");
    const facts = Object.fromEntries(reading.facts.map(fact => [fact.label, fact.value]));
    expect(facts.Sources).toContain("agreed on the history entries");
    expect(facts.Transaction).toContain({ incomplete: "incomplete token records", conflict: "different balance changes", unavailable: "balance details unavailable" }[mode]);
    expect(facts.Transaction).not.toMatch(/USDC|lamports|SOL/);
  }
}, { runs: 3 });

simulate("separates wrapped SOL in a token account from its backing lamports and the network fee", async draw => {
  for (const [mint, program] of [
    ["So11111111111111111111111111111111111111112", SPL_TOKEN],
    ["9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"],
  ]) {
    const fx = solanaFixture(draw, 1_000_000_000n);
    const { meta } = fx.txJson;
    for (const balance of [...meta.preTokenBalances, ...meta.postTokenBalances]) {
      balance.mint = mint;
      balance.programId = program;
      balance.uiTokenAmount.decimals = 9;
    }
    meta.preTokenBalances[0].uiTokenAmount.amount = "2000000000";
    meta.postTokenBalances[0].uiTokenAmount.amount = "1000000000";
    meta.preTokenBalances[1].uiTokenAmount.amount = "0";
    meta.postTokenBalances[1].uiTokenAmount.amount = "1000000000";
    meta.preBalances = [5_000_000_000, 0, 2_002_039_280, 2_039_280, 1];
    meta.postBalances = [5_000_000_000 - fx.fee, 0, 1_002_039_280, 1_002_039_280, 1];
    const net = network(solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
      { "solana-foundation": "confirmed", "publicnode-solana": "finalized" }, { "solana-foundation": 0, "publicnode-solana": 0 }));
    const readDeps = deps(net.fetch);
    const target = { chain: "solana", subject: "transaction", value: fx.signature } as const;
    const facts = factsOf(await cryptoChainReader(readDeps)(target, readerOptions()));
    expect(facts).toContainEqual({ label: "Token change", value: `1 wrapped SOL (WSOL) for token owner ${fx.recipient}` });
    expect(facts).toContainEqual({ label: "SOL change", value: `1 SOL for ${fx.accounts[3]} (this account backs wrapped SOL)` });
    expect(factValue(facts, "Fee payer")).toBe(fx.payer);
    expectEgress(net.calls, [fx.signature]);
    const groundedStart = net.calls.length;
    const db = knowledgeTestDb();
    ensureSchema(db, T0);
    const grounded = await readCaseChainFacts({
      db, now: () => T0, read: cryptoChainReader(readDeps), thread: "tc-" + "a".repeat(32), seq: 1,
      latest: { id: "1", revision: 1 }, remainingMs: 8000,
      lookup: { chain: "solana", subject: "transaction", from: "pasted", target: fx.signature },
    });
    if (!("facts" in grounded)) throw new Error("Expected masked Solana facts");
    expect(grounded.facts.text).toContain("Fee payer:");
    expect(grounded.facts.text).toContain("1 wrapped SOL (WSOL) for token owner");
    expect(grounded.facts.text).toContain("this account backs wrapped SOL");
    for (const id of [fx.signature, ...fx.accounts]) expect(grounded.facts.text).not.toContain(id);
    expectEgress(net.calls.slice(groundedStart), [fx.signature]);
    for (const balance of [...meta.preTokenBalances, ...meta.postTokenBalances]) balance.uiTokenAmount.decimals = 2;
    expect(await readCryptoTransaction({ chain: "solana", signature: fx.signature }, readDeps))
      .toMatchObject({ agreement: "unavailable", result: null });
  }
});

simulate("checks an explicit Solana transaction against the desk archive and an independent public observer", async (draw) => {
  const fx = solanaFixture(draw, 1000n);
  const query = { chain: "solana", signature: fx.signature } as const;
  const route = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
    { "solana-foundation": "finalized", "publicnode-solana": "finalized" }, { "solana-foundation": 0, "publicnode-solana": 0 });
  for (const fault of ["none", "public-rate-limited", "archive-wrong-network", "archive-wrong-signature", "conflict", "both-unavailable"]) {
    const net = network(call => {
      const archive = call.provider === "helius-solana";
      if (!archive && (fault === "public-rate-limited" || fault === "both-unavailable"))
        return new Response(null, { status: 429, headers: { "retry-after": "120" } });
      if (archive && fault === "both-unavailable") return new Response(null, { status: 503 });
      if (archive && fault === "archive-wrong-network" && call.rpc?.method === "getGenesisHash") return rpcReply(call, "devnet");
      if (archive && call.rpc?.method === "getTransaction") {
        if (fault === "archive-wrong-signature") return rpcReply(call,
          { ...fx.txJson, transaction: { ...fx.txJson.transaction, signatures: [fx.otherSignature] } });
        if (fault === "conflict") return rpcReply(call, { ...fx.txJson, blockTime: fx.blockTime + 1 });
      }
      return route({ ...call, provider: "publicnode-solana" });
    });
    const options = { ...deps(net.fetch), solanaArchiveKey: ARCHIVE_KEY };
    const result = await readCryptoTransaction(query, options);
    const answered = fault === "none" ? ["helius-solana", "publicnode-solana"] :
      fault === "public-rate-limited" ? ["helius-solana"] : ["publicnode-solana"];
    if (fault === "conflict" || fault === "both-unavailable") {
      expect(result).toMatchObject({ agreement: fault === "conflict" ? "conflict" : "unavailable", result: null });
    } else {
      expect(result).toMatchObject({
        agreement: answered.length === 2 ? "agreed" : "single", result: { found: true, tx: solanaFacts(fx, "finalized") },
      });
      const facts = await cryptoChainReader(options)({ chain: "solana", subject: "transaction", value: fx.signature }, readerOptions());
      expect(facts).toMatchObject({ ok: true, answeredProviders: answered });
      expect(JSON.stringify(facts)).not.toContain(ARCHIVE_KEY);
    }
    expect(JSON.stringify(result)).not.toContain(ARCHIVE_KEY);
    expect(new Set(net.calls.map(call => call.provider))).toEqual(new Set(["helius-solana", "publicnode-solana"]));
    if (fault === "public-rate-limited")
      expect(net.calls.filter(call => call.provider === "publicnode-solana")).toHaveLength(1);
    // Request IDs are unique within one read.
    for (const call of net.calls) expectEgress([call], [fx.signature], ARCHIVE_KEY);
  }

  for (const key of [undefined, "https://untrusted.example/?api-key=malformed"]) {
    const net = network(route);
    await readCryptoTransaction(query, { ...deps(net.fetch), solanaArchiveKey: key });
    expect(new Set(net.calls.map(call => call.provider))).toEqual(new Set(SOLANA_RPC));
    expectEgress(net.calls, [fx.signature]);
  }
  const wallet = network(call => rpcReply(call, call.rpc?.method === "getGenesisHash" ? GENESIS : []));
  const options = { ...deps(wallet.fetch), solanaArchiveKey: ARCHIVE_KEY };
  await readCryptoAddressActivity({ chain: "solana", address: fx.payer }, options);
  expect(new Set(wallet.calls.map(call => call.provider))).toEqual(new Set(SOLANA_RPC));
  const count = wallet.calls.length;
  await expect(rpc(readContext(options), "helius-solana", { method: "getSignaturesForAddress", address: fx.payer, limit: 1 }))
    .rejects.toThrow("archive scope");
  expect(wallet.calls).toHaveLength(count);
});

simulate("delivers the archived USDC receipt before a silent peer uses the caller's deadline", async (draw) => {
  const fx = solanaFixture(draw, 1000n);
  const route = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
    { "solana-foundation": "finalized", "publicnode-solana": "finalized" }, { "solana-foundation": 0, "publicnode-solana": 0 });
  const net = network(call => route({ ...call, provider: "publicnode-solana" }));
  const deadlineMs = draw.int(200, 450);
  const peerStarted = Promise.withResolvers<void>();
  const fetch = (url: string, init: RequestInit) => {
    if (url === BASES["publicnode-solana"]) {
      peerStarted.resolve();
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    }
    return net.fetch(url, init);
  };
  vi.useFakeTimers();
  try {
    const outerDeadline = new Promise(resolve => setTimeout(() => resolve("desk deadline"), deadlineMs));
    const read = cryptoChainReader({ fetch, solanaArchiveKey: ARCHIVE_KEY, state: createCryptoProviderState() })(
      { chain: "solana", subject: "transaction", value: fx.signature }, { signal: new AbortController().signal, deadlineMs });
    const delivered = Promise.race([read, outerDeadline]);
    await peerStarted.promise;
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(await delivered).toMatchObject({ ok: true, answeredProviders: ["helius-solana"], facts: expect.arrayContaining([
      { label: "Sources", value: "only one provider confirmed these details" },
    ]) });
  } finally {
    vi.useRealTimers();
  }
});

simulate("keeps a conflicting Solana receipt received just before cutoff even when its finality read stalls", async (draw) => {
  const fx = solanaFixture(draw, 1000n);
  const route = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
    { "solana-foundation": "finalized", "publicnode-solana": "finalized" }, { "solana-foundation": 0, "publicnode-solana": 0 });
  const deadlineMs = draw.int(300, 450);
  const beforeCutoff = deadlineMs - Math.floor(deadlineMs / 5) - 3;
  const peerAsked = Promise.withResolvers<void>();
  const releaseReceipt = Promise.withResolvers<void>();
  const net = network(async call => {
    if (call.provider !== "publicnode-solana") return route({ ...call, provider: "publicnode-solana" });
    if (call.rpc?.method === "getTransaction") {
      peerAsked.resolve();
      await releaseReceipt.promise;
      return rpcReply(call, { ...fx.txJson, blockTime: fx.blockTime + 1 });
    }
    return route(call);
  });
  const fetch = (url: string, init: RequestInit) => {
    if (url === BASES["publicnode-solana"] && JSON.parse(String(init.body)).method === "getSignatureStatuses")
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    return net.fetch(url, init);
  };
  vi.useFakeTimers();
  try {
    const outerDeadline = new Promise(resolve => setTimeout(() => resolve("desk deadline"), deadlineMs));
    const read = cryptoChainReader({ fetch, solanaArchiveKey: ARCHIVE_KEY, state: createCryptoProviderState() })(
      { chain: "solana", subject: "transaction", value: fx.signature }, { signal: new AbortController().signal, deadlineMs });
    const delivered = Promise.race([read, outerDeadline]);
    await peerAsked.promise;
    await vi.advanceTimersByTimeAsync(beforeCutoff);
    releaseReceipt.resolve();
    await vi.advanceTimersByTimeAsync(deadlineMs - beforeCutoff);
    expect(await delivered).toEqual({ ok: false, reason: "unavailable" });
  } finally {
    vi.useRealTimers();
  }
});

simulate("keeps a verified Solana receipt when the archival status transport is unavailable", async (draw) => {
  const fx = solanaFixture(draw);
  const route = solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
    { "solana-foundation": "finalized", "publicnode-solana": "finalized" },
    { "solana-foundation": 0, "publicnode-solana": 0 });
  const query = { chain: "solana", signature: fx.signature } as const;
  const receiptOnly = network((call) => {
    if (call.provider === "solana-foundation" || call.rpc!.method === "getSignatureStatuses")
      return new Response(null, { status: 403 });
    return route(call);
  });
  const observed = await readCryptoTransaction(query, deps(receiptOnly.fetch));
  expect(observed).toMatchObject({
    agreement: "single", result: { found: true, tx: solanaFacts(fx, "confirmed") },
    sources: [{ provider: "solana-foundation", outcome: "http-error", requests: 1 },
      { provider: "publicnode-solana", outcome: "answered", requests: 3 }],
    notes: expect.arrayContaining(["single-source"]),
  });
  expectEgress(receiptOnly.calls, [fx.signature]);
  const facts = await cryptoChainReader(deps(receiptOnly.fetch))(
    { chain: "solana", subject: "transaction", value: fx.signature }, readerOptions());
  expect(facts).toMatchObject({ ok: true, answeredProviders: ["publicnode-solana"] });

  // A missing primary receipt cannot distinguish pending from absent without status.
  // No fallback accepts a mismatched signature (including a secondary signer),
  // an unverified network, missing execution status, or a future version.
  for (const invalidReceipt of [null, { ...fx.txJson, version: 2 },
    { ...fx.txJson, meta: { ...fx.txJson.meta, err: undefined } },
    { ...fx.txJson, transaction: { ...fx.txJson.transaction, signatures: [fx.otherSignature, fx.signature] } }]) {
    const net = network((call) => call.rpc!.method === "getTransaction" ? rpcReply(call, invalidReceipt)
      : call.rpc!.method === "getSignatureStatuses" ? new Response(null, { status: 429 }) : route(call));
    expect(await readCryptoTransaction(query, deps(net.fetch))).toMatchObject({ agreement: "unavailable", result: null });
  }
  const wrongNetwork = network((call) => call.rpc!.method === "getGenesisHash" ? rpcReply(call, "wrong-genesis")
    : call.rpc!.method === "getSignatureStatuses" ? new Response(null, { status: 429 }) : route(call));
  expect(await readCryptoTransaction(query, deps(wrongNetwork.fetch))).toMatchObject({ agreement: "unavailable", result: null });

  // With two usable but different receipts, a missing supplemental status
  // must not hide the conflict or silently pick the finalized source.
  const disagreement = network((call) => {
    if (call.provider === "publicnode-solana") {
      if (call.rpc!.method === "getSignatureStatuses") return new Response(null, { status: 429 });
      if (call.rpc!.method === "getTransaction") return rpcReply(call, { ...fx.txJson, slot: fx.slot + 1 });
    }
    return route(call);
  });
  expect(await readCryptoTransaction(query, deps(disagreement.fetch))).toMatchObject({
    agreement: "conflict", result: null,
    sources: [{ outcome: "answered" }, { outcome: "answered" }],
    observations: [{ result: { tx: { slot: fx.slot } } }, { result: { tx: { slot: fx.slot + 1 } } }],
  });

  // A status reply, when present, must parse and match the receipt.
  for (const entry of [{}, { slot: fx.slot + 1, err: fx.err }, { slot: fx.slot, err: fx.failed ? null : "AccountNotFound" }]) {
    const net = network((call) => call.rpc!.method === "getSignatureStatuses"
      ? rpcReply(call, { value: [{ confirmationStatus: "finalized", ...entry }] }) : route(call));
    expect(await readCryptoTransaction(query, deps(net.fetch))).toMatchObject({
      agreement: "unavailable", result: null, sources: [{ outcome: "invalid-response" }, { outcome: "invalid-response" }],
    });
  }

  // Even when only the optional method was throttled, the next lookup cannot
  // call that provider until its cooldown expires. No status means no finalized claim.
  for (const rate of ["http", "rpc"] as const) {
    const state = createCryptoProviderState();
    const seconds = rate === "http" ? 30 : 60;
    const limited = network(call => {
      if (call.rpc!.method !== "getSignatureStatuses") return route(call);
      return rate === "http"
        ? new Response(null, { status: 429, headers: { "retry-after": String(seconds) } })
        : json({ jsonrpc: "2.0", id: call.rpc!.id, error: { code: -32005, message: "request limit" } });
    });
    expect(await readCryptoTransaction(query, deps(limited.fetch, state))).toMatchObject({
      agreement: "agreed", result: { found: true, tx: solanaFacts(fx, "confirmed") },
      sources: SOLANA_RPC.map(provider => ({ provider, outcome: "answered", retryAfterSeconds: seconds, requests: 3 })),
      notes: expect.arrayContaining(["provider-wait"]),
    });
    const requests = limited.calls.length;
    expect(await readCryptoTransaction(query, deps(limited.fetch, state, () => T0 + seconds * 1000 - 1))).toMatchObject({
      agreement: "unavailable", result: null, sources: Array(2).fill({ outcome: "cooling-down", retryAfterSeconds: 1, requests: 0 }),
    });
    expect(limited.calls).toHaveLength(requests);
    expect(await readCryptoTransaction(query, deps(limited.fetch, state, () => T0 + seconds * 1000 + 1))).toMatchObject({
      agreement: "agreed", result: { tx: { commitment: "confirmed" } },
    });
    expect(limited.calls.length).toBeGreaterThan(requests);
  }

  for (const unavailable of ["getGenesisHash", "getTransaction"] as const) {
    const limited = network(call => call.rpc!.method === unavailable
      ? new Response(null, { status: 429, headers: { "retry-after": "30" } })
      : route(call));
    expect(await readCryptoTransaction(query, deps(limited.fetch))).toMatchObject({
      agreement: "unavailable", result: null, sources: Array(2).fill({ outcome: "rate-limited", retryAfterSeconds: 30 }),
    });
    for (const provider of SOLANA_RPC)
      expect(limited.calls.filter(call => call.provider === provider).map(call => call.rpc!.method))
        .toEqual(unavailable === "getGenesisHash" ? ["getGenesisHash"] : ["getGenesisHash", "getTransaction"]);
  }

  const overlapState = createCryptoProviderState();
  const overlapping = network(call => {
    if (call.rpc!.method === "getTransaction")
      overlapState.cooldownUntil.set(call.provider, T0 + 20_000);
    return route(call);
  });
  expect(await readCryptoTransaction(query, deps(overlapping.fetch, overlapState))).toMatchObject({
    agreement: "agreed", result: { tx: solanaFacts(fx, "confirmed") },
    sources: SOLANA_RPC.map(provider => ({ provider, outcome: "answered", retryAfterSeconds: 20, requests: 2 })),
  });
  expect(overlapping.calls.some(call => call.rpc!.method === "getSignatureStatuses")).toBe(false);
});

describe("public chain reads", () => {
  simulate("offers manual receipt checks only after a known network's read fails", async draw => {
    const hash = "0x" + hex(draw, 32);
    const targets = [
      ...[...L2_READ_PATHS, { chain: "ethereum" as const, explorer: "etherscan.io" }].map(path =>
        ({ chain: path.chain, subject: "transaction" as const, value: hash, permalink: `https://${path.explorer}/tx/${hash}` })),
      { chain: "bitcoin" as const, subject: "transaction" as const, value: hash.slice(2), permalink: `https://mempool.space/tx/${hash.slice(2)}` },
      { chain: "solana" as const, subject: "transaction" as const, value: solanaFixture(draw).signature },
    ];
    for (const target of draw.shuffle(targets)) {
      const down = network(() => new Response(null, { status: 429, headers: { "retry-after": "60" } }));
      const reader = cryptoChainReader(deps(down.fetch));
      expect(await reader(target, readerOptions())).toEqual({ ok: false, reason: "receipt-unavailable" });
      const calls = down.calls.length;
      expect(calls).toBeGreaterThan(0);
      expect(await reader(target, readerOptions())).toEqual({ ok: false, reason: "unavailable" });
      expect(down.calls).toHaveLength(calls);
      expectEgress(down.calls, [target.value]);
    }

    const txid = hash.slice(2);
    const bitcoin = { chain: "bitcoin" as const, subject: "transaction" as const, value: txid, permalink: `https://mempool.space/tx/${txid}` };
    const absent = network(() => new Response(null, { status: 404 }));
    expect(await cryptoChainReader(deps(absent.fetch))(bitcoin, readerOptions())).toEqual({ ok: false, reason: "not-found" });
    const denied = network(() => new Response(null, { status: 403 }));
    expect(await cryptoChainReader(deps(denied.fetch))(bitcoin, readerOptions())).toEqual({ ok: false, reason: "receipt-unavailable" });

    const fx = ethereumFixture(draw, "succeeded");
    const path = L2_READ_PATHS[0];
    const target = { chain: path.chain, subject: "transaction" as const, value: fx.hash, permalink: `https://${path.explorer}/tx/${fx.hash}` };
    const conflict = layerTwoNetwork(path, fx, [], "contradiction");
    expect(await cryptoChainReader(deps(conflict.fetch))(target, readerOptions())).toEqual({ ok: false, reason: "unavailable" });

    const wrongNetwork = network(call => rpcReply(call, "0x89"));
    const reader = cryptoChainReader(deps(wrongNetwork.fetch));
    expect(await reader(target, readerOptions())).toEqual({ ok: false, reason: "unavailable" });
    expect(wrongNetwork.calls.map(call => call.rpc?.method)).toEqual(["eth_chainId", "eth_chainId"]);
    const calls = wrongNetwork.calls.length;
    expect(await reader({ ...target, permalink: `https://etherscan.io/tx/${fx.hash}` }, readerOptions())).toEqual({ ok: false, reason: "refused" });
    expect(wrongNetwork.calls).toHaveLength(calls);
  }, { runs: 1 });

  simulate("reads a Bitcoin transaction from two Esplora operators and reports each one as it answered", async (draw) => {
    for (let round = 0; round < 10; round++) {
      const tx = bitcoinTx(draw, hex(draw, 32), draw.chance(0.7));
      const behaviors = { "mempool.space": draw.pick(REST_BEHAVIORS), "blockstream.info": draw.pick(REST_BEHAVIORS) };
      const height = tx.block?.height ?? 0;
      const tips = { "mempool.space": height + draw.int(0, 6), "blockstream.info": height + draw.int(0, 6) };
      const waits = { "mempool.space": draw.int(1, 900), "blockstream.info": draw.int(1, 900) };
      const net = network((call) => {
        const provider = call.provider as (typeof ESPLORA)[number];
        if (call.url.endsWith("/blocks/tip/height")) return new Response(String(tips[provider]));
        const behavior = behaviors[provider];
        return (
          restFailure(behavior, waits[provider]) ??
          json(behavior === "invalid" ? { ...esploraJson(tx), fee: tx.fee + 1 } : esploraJson(tx))
        );
      });
      const query = {
        chain: "bitcoin",
        txid: draw.chance(0.5) ? tx.txid.toUpperCase() : tx.txid,
        evidence: { kind: "permalink", url: `https://${draw.pick(ESPLORA)}/tx/${tx.txid}#${SECRET}` },
        // A field a caller adds by mistake is never read.
        prompt: SECRET,
      } as CryptoTxQuery;
      const read = await readCryptoTransaction(query, deps(net.fetch));
      expectEgress(net.calls, [tx.txid]);
      const reading = await cryptoChainReader(deps(net.fetch))(
        { chain: "bitcoin", subject: "transaction", value: tx.txid, permalink: "https://mempool.space/tx/" + tx.txid },
        { signal: new AbortController().signal, deadlineMs: 8_000 },
      );
      if (reading.ok) expect(reading.answeredProviders).toEqual(ESPLORA.filter(provider => behaviors[provider] === "ok"));
      const confirmations = (provider: (typeof ESPLORA)[number]) =>
        tx.block ? tips[provider] - tx.block.height + 1 : null;
      const results = ESPLORA.flatMap((provider) =>
        behaviors[provider] === "ok"
          ? [{ provider, result: { found: true, tx: bitcoinFacts(tx, confirmations(provider)) } as Found<ReturnType<typeof bitcoinFacts>> }]
          : behaviors[provider] === "not-found"
            ? [{ provider, result: { found: false } as Found<ReturnType<typeof bitcoinFacts>> }]
            : [],
      );
      const expected = expectedAgreement(results, withoutConfirmations, lowerConfirmations);
      expect(read).toMatchObject({ kind: "read", chain: "bitcoin", id: tx.txid, checkedAt: CHECKED_AT });
      expect(outcomeOf(read)).toEqual(expected);
      expect((read as { sources: unknown }).sources).toEqual(
        ESPLORA.map((provider) => ({
          provider,
          outcome: REST_OUTCOME[behaviors[provider]],
          ...(behaviors[provider] === "rate-limited" ? { retryAfterSeconds: waits[provider] } : {}),
          requests: behaviors[provider] === "ok" && tx.block ? 2 : 1,
        })),
      );
      const notes = sourceNotes(expected.agreement, behaviors);
      if (expected.result && !expected.result.found) notes.add("not-found-meaning");
      if (expected.result?.found && !tx.block) notes.add("unconfirmed-can-change");
      expect(new Set((read as { notes: string[] }).notes)).toEqual(notes);
      expect(JSON.stringify(read)).not.toContain(SECRET);
    }
  });

  simulate("reports a confirmed Bitcoin payment when only its confirmation count is unavailable", async (draw) => {
    const tx = bitcoinTx(draw, hex(draw, 32), true);
    const query = { chain: "bitcoin", txid: tx.txid, evidence: { kind: "permalink", url: "https://mempool.space/tx/" + tx.txid } } as const;
    const height = tx.block!.height;
    for (const limited of [[...ESPLORA], [draw.pick(ESPLORA)]]) {
      const net = network(call => {
        if (!call.url.endsWith("/blocks/tip/height")) return json(esploraJson(tx));
        return limited.some(provider => provider === call.provider)
          ? new Response(null, { status: 429, headers: { "retry-after": "12" } })
          : new Response(String(height + 3));
      });
      expect(await readCryptoTransaction(query, deps(net.fetch))).toMatchObject({
        agreement: "agreed",
        result: { found: true, tx: bitcoinFacts(tx, null) },
        sources: ESPLORA.map(provider => ({ provider, outcome: "answered", requests: 2, ...(limited.includes(provider) ? { retryAfterSeconds: 12 } : {}) })),
        notes: ["provider-wait"],
      });
      expectEgress(net.calls, [tx.txid]);
    }
    for (const bad of [String(height - 1), "unknown"]) {
      const net = network(call => call.url.endsWith("/blocks/tip/height") ? new Response(bad) : json(esploraJson(tx)));
      expect(await readCryptoTransaction(query, deps(net.fetch))).toMatchObject({
        agreement: "unavailable", result: null, sources: ESPLORA.map(provider => ({ provider, outcome: "invalid-response" })),
      });
    }
  });

  simulate("reads an Ethereum transaction from two public RPC operators with exact value and fee meaning", async (draw) => {
    for (let round = 0; round < 10; round++) {
      const fx = ethereumFixture(draw);
      const behaviors = { publicnode: draw.pick(RPC_BEHAVIORS), drpc: draw.pick(RPC_BEHAVIORS) };
      const height = fx.block?.number ?? 0;
      const tips = { publicnode: height + draw.int(0, 30), drpc: height + draw.int(0, 30) };
      const waits = { publicnode: draw.int(1, 900), drpc: draw.int(1, 900) };
      const order: string[] = [];
      const route = ethereumRoute(fx, behaviors, tips, waits);
      const net = network((call) => {
        order.push(call.rpc!.method);
        return route(call);
      });
      const guard = vi.fn(async (hash: string) => {
        order.push(`guard ${hash}`);
        return { outcome: "clear" as const };
      });
      const guarded = draw.chance(0.5);
      const read = await readCryptoTransaction(
        {
          chain: "ethereum",
          hash: draw.chance(0.5) ? "0x" + fx.hash.slice(2).toUpperCase() : fx.hash,
          evidence: guarded
            ? { kind: "key-guard", check: guard }
            : { kind: "permalink", url: `https://${draw.pick(["etherscan.io", "www.etherscan.io", "eth.blockscout.com"])}/tx/${fx.hash}#${SECRET}` },
        },
        deps(net.fetch),
      );
      if (guarded) {
        expect(guard).toHaveBeenCalledTimes(1);
        expect(order[0]).toBe(`guard ${fx.hash}`);
      } else expect(guard).not.toHaveBeenCalled();
      expectEgress(net.calls, fx.block ? [fx.hash, fx.block.hash] : [fx.hash]);
      const confirmations = (provider: (typeof ETHEREUM_RPC)[number]) =>
        fx.block ? tips[provider] - fx.block.number + 1 : null;
      type Facts = ReturnType<typeof ethereumFacts>;
      const results = ETHEREUM_RPC.flatMap((provider) =>
        behaviors[provider] === "ok"
          ? [{ provider, result: { found: true, tx: ethereumFacts(fx, confirmations(provider)) } as Found<Facts> }]
          : behaviors[provider] === "not-found"
            ? [{ provider, result: { found: false } as Found<Facts> }]
            : [],
      );
      const expected = expectedAgreement(results, withoutConfirmations, lowerConfirmations);
      expect(read).toMatchObject({ kind: "read", chain: "ethereum", id: fx.hash, checkedAt: CHECKED_AT });
      expect(outcomeOf(read)).toEqual(expected);
      expect((read as { sources: unknown }).sources).toEqual(
        ETHEREUM_RPC.map((provider) => ({
          provider,
          outcome: RPC_OUTCOME[behaviors[provider]],
          ...(behaviors[provider] === "rate-limited" ? { retryAfterSeconds: waits[provider] } : {}),
          requests: ["wrong-network", "rate-limited", "wrong-id", "rpc-error"].includes(behaviors[provider])
            ? 1 : behaviors[provider] === "ok" && fx.block ? 5 : 3,
        })),
      );
      const notes = sourceNotes(expected.agreement, behaviors);
      const result = expected.result as Found<Facts> | null;
      if (result && !result.found) {
        notes.add("not-found-meaning");
        notes.add("ethereum-mainnet-only");
      }
      if (result?.found) {
        if (fx.state === "failed") notes.add("failed-fee-charged");
        if (fx.state === "pending") notes.add("pending-no-fee-yet");
        if (result.tx.selector !== null) notes.add("internal-transfers-not-shown");
        if (result.tx.tokenTransfers.some((transfer) => transfer.label === null)) notes.add("unreviewed-token");
        if (result.tx.tokenTransfers.some((transfer) => transfer.amountRaw === "0")) notes.add("zero-value-token-transfer");
      }
      expect(new Set((read as { notes: string[] }).notes)).toEqual(notes);
    }
  });

  simulate("reads a Solana transaction at confirmed commitment with the fee paid even on failure", async (draw) => {
    const behaviorsFor = [...RPC_BEHAVIORS, "processing"] as const;
    for (let round = 0; round < 10; round++) {
      const fx = solanaFixture(draw);
      const behaviors = { "solana-foundation": draw.pick(behaviorsFor), "publicnode-solana": draw.pick(behaviorsFor) };
      const commitments = {
        "solana-foundation": draw.pick(["confirmed", "finalized"] as const),
        "publicnode-solana": draw.pick(["confirmed", "finalized"] as const),
      };
      const waits = { "solana-foundation": draw.int(1, 900), "publicnode-solana": draw.int(1, 900) };
      const net = network(solanaRoute(fx, behaviors, commitments, waits));
      const read = await readCryptoTransaction({ chain: "solana", signature: fx.signature }, deps(net.fetch));
      expectEgress(net.calls, [fx.signature]);
      for (const call of net.calls.filter((entry) => entry.rpc?.method === "getTransaction"))
        expect(call.rpc!.params[1]).toMatchObject({ maxSupportedTransactionVersion: 1, commitment: "confirmed" });
      type Facts = ReturnType<typeof solanaFacts> | ReturnType<typeof processingFacts>;
      const results = SOLANA_RPC.flatMap((provider) =>
        behaviors[provider] === "ok"
          ? [{ provider, result: { found: true, tx: solanaFacts(fx, commitments[provider]) } as Found<Facts> }]
          : behaviors[provider] === "processing"
            ? [{ provider, result: { found: true, tx: processingFacts(fx) } as Found<Facts> }]
            : behaviors[provider] === "not-found"
              ? [{ provider, result: { found: false } as Found<Facts> }]
              : [],
      );
      const expected = expectedAgreement(
        results,
        (result) => (result.found ? { ...result.tx, commitment: null } : result),
        (a, b) =>
          a.found && b.found
            ? {
                found: true,
                tx: {
                  ...a.tx,
                  commitment:
                    RANK[a.tx.commitment as Commitment] <= RANK[b.tx.commitment as Commitment]
                      ? a.tx.commitment
                      : b.tx.commitment,
                },
              }
            : a,
      );
      const identity = ["getGenesisHash"];
      const primary = [...identity, "getTransaction"];
      const withStatus = [...primary, "getSignatureStatuses"];
      const expectedMethods: Record<RpcBehavior, string[]> = {
        ok: withStatus, processing: withStatus, "not-found": withStatus, invalid: primary,
        "wrong-network": identity, "wrong-id": identity, "rpc-error": identity, "rate-limited": identity,
      };
      expect(read).toMatchObject({ kind: "read", chain: "solana", id: fx.signature, checkedAt: CHECKED_AT });
      expect(outcomeOf(read)).toEqual(expected);
      expect((read as { sources: unknown }).sources).toEqual(
        SOLANA_RPC.map((provider) => ({
          provider,
          outcome: RPC_OUTCOME[behaviors[provider]],
          ...(behaviors[provider] === "rate-limited" ? { retryAfterSeconds: waits[provider] } : {}),
          requests: expectedMethods[behaviors[provider]].length,
        })),
      );
      for (const provider of SOLANA_RPC)
        expect(net.calls.filter(call => call.provider === provider).map(call => call.rpc!.method))
          .toEqual(expectedMethods[behaviors[provider]]);
      const notes = sourceNotes(expected.agreement, behaviors);
      const result = expected.result as Found<Facts> | null;
      if (result && !result.found) notes.add("not-found-meaning");
      if (result?.found && result.tx.state === "failed") notes.add("failed-fee-charged");
      if (result?.found && result.tx.tokenChanges.some((change) => change.label === null)) notes.add("unreviewed-token");
      expect(new Set((read as { notes: string[] }).notes)).toEqual(notes);
      expect(JSON.stringify(read)).not.toContain(SECRET);
    }
  });

  simulate("lists a Bitcoin address newest first with its own received and sent amounts", async (draw) => {
    for (let round = 0; round < 6; round++) {
      const address = draw.pick(BTC_ADDRESSES);
      const side = () => draw.pick(["in", "out"] as const);
      const pending = Array.from({ length: draw.int(0, 2) }, () => bitcoinTx(draw, hex(draw, 32), false, { address, side: side() }));
      let height = 899_000;
      const mined = Array.from({ length: draw.int(0, 5) }, () => {
        const tx = bitcoinTx(draw, hex(draw, 32), true, { address, side: side() });
        height -= draw.int(1, 500);
        tx.block!.height = height;
        return tx;
      });
      const all = [...pending, ...mined];
      const lagging = pending.length > 0 && draw.chance(0.5);
      const listed = { "mempool.space": all, "blockstream.info": lagging ? all.slice(1) : all };
      const behaviors = {
        "mempool.space": draw.pick(["ok", "ok", "rate-limited", "invalid"] as const),
        "blockstream.info": draw.pick(["ok", "ok", "http-error"] as const),
      };
      const stranger = BTC_ADDRESSES.find((other) => other !== address)!;
      const unrelated = bitcoinTx(draw, hex(draw, 32), true);
      for (const part of [...unrelated.inputs, ...unrelated.outputs]) if (part.address !== null) part.address = stranger;
      const net = network((call) => {
        const provider = call.provider as (typeof ESPLORA)[number];
        const failure = restFailure(behaviors[provider], 300);
        if (failure) return failure;
        const list = listed[provider].map(esploraJson);
        return json(behaviors[provider] === "invalid" ? [...list, esploraJson(unrelated)] : list);
      });
      const read = await readCryptoAddressActivity({ chain: "bitcoin", address }, deps(net.fetch));
      expectEgress(net.calls, [address]);
      if (pending.length) {
        const reserve = vi.fn(async () => false);
        expect(await readNewestCryptoWalletTransaction(read, deps(net.fetch), reserve)).toBeNull();
        expect(reserve).not.toHaveBeenCalled();
      }
      const answered = ESPLORA.filter((provider) => behaviors[provider] === "ok");
      const seen = new Map<string, CryptoProviderId[]>();
      for (const provider of answered)
        for (const tx of listed[provider]) seen.set(tx.txid, [...(seen.get(tx.txid) ?? []), provider]);
      const items = all
        .filter((tx) => seen.has(tx.txid))
        .map((tx) => {
          const received = tx.outputs.filter((output) => output.address === address).reduce((sum, output) => sum + output.value, 0);
          const sent = tx.inputs.filter((input) => input.address === address).reduce((sum, input) => sum + input.value, 0);
          const seenBy = seen.get(tx.txid)!;
          return {
            txid: tx.txid,
            state: tx.block ? "confirmed" : "unconfirmed",
            blockHeight: tx.block?.height ?? null,
            blockTime: tx.block ? iso(tx.block.time) : null,
            receivedSats: String(received),
            sentSats: String(sent),
            netSats: String(received - sent),
            netBtc: decimal(BigInt(received - sent), 8),
            feeSats: String(tx.fee),
            seenBy,
            agreement: seenBy.length === 2 ? "agreed" : "single",
          };
        });
      const agreement = !answered.length
        ? "unavailable"
        : answered.length === 2 && items.every((item) => item.agreement === "agreed")
          ? "agreed"
          : "single";
      expect(read).toMatchObject({ kind: "read", chain: "bitcoin", address, checkedAt: CHECKED_AT, agreement });
      expect((read as { activity: unknown }).activity).toEqual(
        answered.length ? { chain: "bitcoin", items, history: { shown: items.length, complete: true } } : null,
      );
      expect((read as { sources: unknown }).sources).toEqual(
        ESPLORA.map((provider) => ({
          provider,
          outcome:
            behaviors[provider] === "ok"
              ? listed[provider].length
                ? "answered"
                : "not-found"
              : REST_OUTCOME[behaviors[provider]],
          ...(behaviors[provider] === "rate-limited" ? { retryAfterSeconds: 300 } : {}),
          requests: 1,
        })),
      );
      const notes = sourceNotes(agreement, behaviors);
      if (items.some((item) => item.state === "unconfirmed")) notes.add("unconfirmed-can-change");
      expect(new Set((read as { notes: string[] }).notes)).toEqual(notes);
    }
  });

  simulate("reports the providers that returned wallet history, including a valid empty page", async draw => {
    const target = { chain: "bitcoin", subject: "address", value: P2WPKH } as const;
    const options = { address: P2WPKH, side: "in" as const };
    const common = bitcoinTx(draw, hex(draw, 32), true, options);
    const recent = bitcoinTx(draw, hex(draw, 32), false, options);
    for (const state of ["empty", "mixed", "one-timeout"] as const) {
      const net = network(call => {
        if (state === "one-timeout" && call.provider === "blockstream.info") return new Response(null, { status: 503 });
        const rows = state !== "mixed" ? [] : call.provider === "mempool.space" ? [recent, common] : [common];
        return json(rows.map(esploraJson));
      });
      const read = await cryptoChainReader(deps(net.fetch))(target, readerOptions());
      expect(read.ok).toBe(true);
      if (!read.ok) throw new Error("Expected validated history");
      expect(read.answeredProviders).toEqual(state === "one-timeout" ? ["mempool.space"] : [...ESPLORA]);
      if (state === "mixed") {
        expect(read.facts).toContainEqual({ label: "Sources", value: "both providers returned history, but their lists differ" });
        const items = read.facts.filter(fact => fact.label === "Transaction");
        expect(items).toHaveLength(2);
        expect(items.find(fact => fact.value.includes("unconfirmed"))?.value).toContain("one provider listed this entry");
        expect(items.find(fact => !fact.value.includes("unconfirmed"))?.value).not.toContain("one provider listed this entry");
      } else {
        expect(read.facts.filter(fact => fact.label === "Transaction")).toEqual([]);
        expect(read.facts.some(fact => fact.label === "History shown" && fact.value.includes("0"))).toBe(true);
      }
    }
  }, { runs: 2 });

  it("marks Bitcoin history partial when Esplora returns its full page", async () => {
    const draw = rng(5);
    let height = 899_000;
    const txs = Array.from({ length: 25 }, () => {
      const tx = bitcoinTx(draw, hex(draw, 32), true, { address: P2WPKH, side: "out" });
      tx.block!.height = height--;
      return tx;
    });
    const net = network(() => json(txs.map(esploraJson)));
    const read = (await readCryptoAddressActivity({ chain: "bitcoin", address: P2WPKH, limit: 3 }, deps(net.fetch))) as {
      agreement: string;
      activity: { items: { txid: string }[]; history: unknown };
      notes: string[];
    };
    expect(read.agreement).toBe("agreed");
    expect(read.activity.items.map((item) => item.txid)).toEqual(txs.slice(0, 3).map((tx) => tx.txid));
    expect(read.activity.history).toEqual({ shown: 3, complete: false });
    expect(read.notes).toContain("history-partial");
  });

  it("reads Ethereum address history from Blockscout as one source with only reviewed token names", async () => {
    const checksummed = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    const self = checksummed.toLowerCase();
    const other = "0x" + "22".repeat(20);
    const spoof = "0x" + "33".repeat(20);
    const sender = "0x" + "44".repeat(20);
    const time = "2026-11-27T11:59:00.000000Z";
    const pages: Record<string, unknown> = {
      transactions: {
        items: [
          { hash: "0x" + "a1".repeat(32), from: { hash: other }, to: { hash: checksummed }, value: "1500000000000000000", fee: { type: "actual", value: "420000000000000" }, status: "ok", result: "success", block_number: 21_000_002, timestamp: time, method: "Claim reward at evil.example" },
          { hash: "0x" + "a2".repeat(32), from: { hash: checksummed }, to: { hash: other }, value: "2000000000000000000", fee: { type: "actual", value: "21000000000000" }, status: "error", result: "Reverted", block_number: 21_000_001, timestamp: time },
          { hash: "0x" + "a3".repeat(32), from: { hash: checksummed }, to: { hash: checksummed }, value: "0", fee: { type: "maximum", value: "999" }, status: null, result: "pending", block_number: null, timestamp: null },
        ],
        next_page_params: { block_number: 21_000_000, index: 0, items_count: 50 },
      },
      "token-transfers": {
        items: [
          { transaction_hash: "0x" + "b1".repeat(32), log_index: 7, block_number: 21_000_003, timestamp: time, from: { hash: other }, to: { hash: checksummed }, token: { address_hash: USDC_ETH, symbol: "USDC", name: "USD Coin", decimals: "6", type: "ERC-20" }, total: { decimals: "6", value: "2500000" }, type: "token_transfer" },
          { transaction_hash: "0x" + "b2".repeat(32), log_index: 1, block_number: 21_000_000, timestamp: time, from: { hash: sender }, to: { hash: checksummed }, token: { address_hash: spoof, symbol: "USDC", name: "USD Coin Official", decimals: "6", type: "ERC-20" }, total: { decimals: "6", value: "0" }, type: "token_transfer" },
          { transaction_hash: "0x" + "b3".repeat(32), log_index: 2, block_number: 20_999_999, timestamp: time, from: { hash: other }, to: { hash: checksummed }, token: { address_hash: "0x" + "55".repeat(20), symbol: "NFT", type: "ERC-721" }, total: { token_id: "1" }, type: "token_transfer" },
        ],
        next_page_params: null,
      },
    };
    const net = network((call) => json(pages[call.url.split("/").pop()!]));
    const read = await readCryptoAddressActivity({ chain: "ethereum", address: checksummed }, deps(net.fetch));
    expectEgress(net.calls, [self]);
    const at = "2026-11-27T11:59:00Z";
    expect(read).toEqual({
      kind: "read",
      chain: "ethereum",
      address: self,
      checkedAt: CHECKED_AT,
      agreement: "single",
      activity: {
        chain: "ethereum",
        transactions: [
          { action: "unknown", hash: "0x" + "a1".repeat(32), state: "succeeded", blockNumber: 21_000_002, time: at, from: other, to: self, direction: "in", valueWei: "1500000000000000000", valueEth: "1.5", valueMoved: true, feeWei: "420000000000000", feeEth: "0.00042" },
          { action: "unknown", hash: "0x" + "a2".repeat(32), state: "failed", blockNumber: 21_000_001, time: at, from: self, to: other, direction: "out", valueWei: "2000000000000000000", valueEth: "2", valueMoved: false, feeWei: "21000000000000", feeEth: "0.000021" },
          { action: "unknown", hash: "0x" + "a3".repeat(32), state: "pending", blockNumber: null, time: null, from: self, to: self, direction: "self", valueWei: "0", valueEth: "0", valueMoved: false, feeWei: null, feeEth: null },
        ],
        tokenTransfers: [
          { token: USDC_ETH, label: "USDC", from: other, to: self, amountRaw: "2500000", amount: "2.5", hash: "0x" + "b1".repeat(32), logIndex: 7, blockNumber: 21_000_003, time: at, direction: "in" },
          { token: spoof, label: null, from: sender, to: self, amountRaw: "0", amount: null, hash: "0x" + "b2".repeat(32), logIndex: 1, blockNumber: 21_000_000, time: at, direction: "in" },
        ],
        history: {
          transactions: { shown: 3, complete: false },
          tokenTransfers: { shown: 2, complete: true },
        },
      },
      sources: [{ provider: "blockscout", outcome: "answered", requests: 2 }],
      notes: expect.any(Array),
    });
    expect(new Set((read as { notes: string[] }).notes)).toEqual(
      new Set([
        "single-source",
        "ethereum-mainnet-only",
        "history-partial",
        "failed-fee-charged",
        "pending-no-fee-yet",
        "unreviewed-token",
        "zero-value-token-transfer",
        "internal-transfers-not-shown",
        "free-text-omitted",
      ]),
    );
    expect(JSON.stringify(read)).not.toContain("evil.example");
    expect(JSON.stringify(read)).not.toContain("USD Coin");
  });

  it("keeps the token list when Blockscout refuses the transaction list, and says so", async () => {
    const self = "0x" + "11".repeat(20);
    const state = createCryptoProviderState();
    const net = network((call) =>
      call.url.endsWith("/transactions")
        ? new Response(null, { status: 429, headers: { "retry-after": "30" } })
        : json({
            items: [
              { transaction_hash: "0x" + "c1".repeat(32), log_index: 0, block_number: 21_000_000, timestamp: "2026-11-27T11:00:00.000000Z", from: { hash: "0x" + "22".repeat(20) }, to: { hash: self }, token: { address_hash: USDC_ETH, type: "ERC-20" }, total: { decimals: "6", value: "1000000" } },
            ],
            next_page_params: null,
          }),
    );
    const read = (await readCryptoAddressActivity({ chain: "ethereum", address: self }, deps(net.fetch, state))) as {
      agreement: string;
      activity: { transactions: unknown[]; tokenTransfers: { amount: string }[]; history: unknown };
      sources: unknown;
      notes: string[];
    };
    expect(read.agreement).toBe("single");
    expect(read.activity.transactions).toEqual([]);
    expect(read.activity.tokenTransfers.map((transfer) => transfer.amount)).toEqual(["1"]);
    expect(read.activity.history).toEqual({
      transactions: { shown: 0, complete: false },
      tokenTransfers: { shown: 1, complete: true },
    });
    expect(read.sources).toEqual([{ provider: "blockscout", outcome: "rate-limited", retryAfterSeconds: 30, requests: 2 }]);
    expect(read.notes).toEqual(expect.arrayContaining(["ordinary-history-unavailable", "provider-wait", "history-partial"]));
    expect(state.cooldownUntil.get("blockscout")).toBe(T0 + 30_000);
  });

  simulate("binds Solana wallet changes to the first signature, slot and outcome in history", async draw => {
    const fx = solanaFixture(draw, 1_000_000n);
    const { signature, slot, payer: wallet, txJson } = fx;
    const entry = { signature, slot, err: null, confirmationStatus: "finalized" };
    for (const [change, expected] of [
      [{}, true],
      [{ transaction: { ...txJson.transaction, signatures: [fx.otherSignature, signature] } }, false],
      [{ slot: slot + 1 }, false],
      [{ meta: { ...txJson.meta, err: { InstructionError: [0, "InvalidAccountData"] } } }, false],
    ] as const) {
      const net = network(call => {
        const { method, params } = call.rpc!;
        if (method === "getGenesisHash") return rpcReply(call, GENESIS);
        if (method === "getSignaturesForAddress") return rpcReply(call, params[0] === wallet ? [entry] : []);
        if (method === "getTransaction") return rpcReply(call, { ...txJson, ...change });
        throw new Error("Unexpected Solana request " + method);
      });
      const read = await readCryptoAddressActivity({ chain: "solana", address: wallet }, deps(net.fetch));
      expect(read).toMatchObject({ agreement: "agreed", activity: { items: [
        { signature, slot, state: "succeeded", change: expected ? { feePaid: true } : null },
      ] } });
    }
    const missingOutcome = network(call => {
      if (call.rpc!.method === "getGenesisHash") return rpcReply(call, GENESIS);
      if (call.rpc!.method === "getSignaturesForAddress") return rpcReply(call, [{ signature, slot }]);
      throw new Error("History with an unknown outcome cannot authorize a receipt");
    });
    expect(await readCryptoAddressActivity({ chain: "solana", address: wallet }, deps(missingOutcome.fetch)))
      .toMatchObject({ agreement: "unavailable", activity: null });
  });

  it("reads a Solana wallet with its reviewed token accounts and this wallet's own changes", async () => {
    const draw = rng(9);
    const wallet = solanaAddress(draw);
    const sender = solanaAddress(draw);
    const senderUsdc = solanaAddress(draw);
    const usdcAccount = tokenAccount(USDC_SOL, wallet);
    const usdtAccount = tokenAccount(USDT_SOL, wallet);
    const [s1, s2, s3, s4] = Array.from({ length: 4 }, () => solanaSignature(draw));
    const failure = { InstructionError: [0, "InvalidAccountData"] };
    const entry = (signature: string, slot: number, failed = false, commitment = "finalized") => ({
      signature,
      slot,
      err: failed ? failure : null,
      memo: `[12] ${SECRET}`,
      blockTime: 1_790_000_000 + slot,
      confirmationStatus: commitment,
    });
    const lists = (fresh: string): Record<string, unknown[]> => ({
      [wallet]: [entry(s1, 300, false, fresh), entry(s3, 280, true), entry(s4, 270)],
      [usdcAccount]: [entry(s2, 290)],
      [usdtAccount]: [],
    });
    const histories: Record<string, Record<string, unknown[]>> = {
      "solana-foundation": lists("confirmed"),
      "publicnode-solana": lists("finalized"),
    };
    const usdc = (accountIndex: number, owner: string, amount: number) => ({
      accountIndex,
      mint: USDC_SOL,
      owner,
      programId: SPL_TOKEN,
      uiTokenAmount: { amount: String(amount), decimals: 6 },
    });
    const tx = (
      signature: string,
      slot: number,
      accounts: string[],
      pre: number[],
      post: number[],
      preTokens: unknown[] = [],
      postTokens: unknown[] = [],
      err: unknown = null,
    ) => ({
      slot,
      blockTime: 1_790_000_000 + slot,
      meta: { err, fee: 5_000, preBalances: pre, postBalances: post, preTokenBalances: preTokens, postTokenBalances: postTokens, logMessages: [SECRET] },
      transaction: { signatures: [signature], message: { accountKeys: accounts.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: true, source: "transaction" })) } },
    });
    const transactions: Record<string, unknown> = {
      [s1]: tx(s1, 300, [sender, wallet, SYSTEM], [10_000_000_000, 1_000_000_000, 1], [7_999_995_000, 3_000_000_000, 1]),
      [s2]: tx(
        s2,
        290,
        [sender, senderUsdc, usdcAccount, SPL_TOKEN],
        [5_000_000_000, 2_039_280, 2_039_280, 1],
        [4_999_995_000, 2_039_280, 2_039_280, 1],
        [usdc(1, sender, 9_000_000), usdc(2, wallet, 1_000_000)],
        [usdc(1, sender, 4_000_000), usdc(2, wallet, 6_000_000)],
      ),
      [s3]: tx(s3, 280, [wallet, sender, SYSTEM], [1_000_000_000, 0, 1], [999_995_000, 0, 1], [], [], failure),
    };
    const net = network((call) => {
      const provider = call.provider as (typeof SOLANA_RPC)[number];
      const { method, params } = call.rpc!;
      if (method === "getGenesisHash") return rpcReply(call, GENESIS);
      if (method === "getSignaturesForAddress") return rpcReply(call, histories[provider][params[0] as string] ?? []);
      if (method === "getTransaction") return rpcReply(call, transactions[params[0] as string] ?? null);
      throw new Error(`Unexpected method ${method}`);
    });
    const read = await readCryptoAddressActivity({ chain: "solana", address: wallet }, deps(net.fetch));
    expectEgress(net.calls, [wallet, usdcAccount, usdtAccount, s1, s2, s3]);
    const historyFacts = factsOf(await cryptoChainReader(deps(net.fetch))({
      chain: "solana", subject: "address", value: wallet,
    }, readerOptions()));
    const displayed = historyFacts.filter(fact => fact.label === "Transaction").map(fact => fact.value);
    expect(displayed[1]).toContain("5 USDC, another account paid the fee");
    expect(displayed[2]).toContain("this wallet paid the 5000 lamport fee");
    const reserve = vi.fn(async () => false);
    expect(await readNewestCryptoWalletTransaction(read, deps(net.fetch), reserve)).toBeNull();
    expect(reserve).toHaveBeenCalledOnce();
    const both = ["solana-foundation", "publicnode-solana"];
    const change = (sol: string, lamports: string, feePaid: boolean, tokens: unknown[] = []) => ({
      solChangeLamports: lamports,
      solChange: sol,
      feePaid,
      feeLamports: feePaid ? "5000" : "0",
      tokens,
      seenBy: both,
    });
    const item = (signature: string, slot: number, state: string, commitment: string, itemChange: unknown) => ({
      signature,
      slot,
      blockTime: iso(1_790_000_000 + slot),
      state,
      commitment,
      seenBy: both,
      agreement: "agreed",
      change: itemChange,
    });
    expect(read).toEqual({
      kind: "read",
      chain: "solana",
      address: wallet,
      checkedAt: CHECKED_AT,
      agreement: "agreed",
      activity: {
        chain: "solana",
        accounts: [wallet, usdcAccount, usdtAccount],
        items: [
          item(s1, 300, "succeeded", "confirmed", change("2", "2000000000", false)),
          item(s2, 290, "succeeded", "finalized", change("0", "0", false, [{ mint: USDC_SOL, label: "USDC", decimals: 6, changeRaw: "5000000", change: "5" }])),
          item(s3, 280, "failed", "finalized", change("-0.000005", "-5000", true)),
          item(s4, 270, "succeeded", "finalized", null),
        ],
        history: { shown: 4, complete: true },
      },
      sources: [
        { provider: "solana-foundation", outcome: "answered", requests: 7 },
        { provider: "publicnode-solana", outcome: "answered", requests: 7 },
      ],
      notes: expect.any(Array),
    });
    expect(new Set((read as { notes: string[] }).notes)).toEqual(
      new Set(["failed-fee-charged", "solana-token-accounts", "free-text-omitted"]),
    );
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it("sends nothing for a bare hash, a mismatched link, a suspected key or a keypair", async () => {
    const net = network(() => {
      throw new Error("No request is expected.");
    });
    const txid = "ab".repeat(32);
    const hash = "0x" + "cd".repeat(32);
    const keypair = await solanaKeypair(new Uint8Array(32).fill(9));
    const cases: [CryptoTxQuery, string][] = [
      [{ chain: "bitcoin", txid, evidence: undefined as never }, "evidence-required"],
      [{ chain: "bitcoin", txid, evidence: { kind: "permalink", url: `https://mempool.space/testnet/tx/${txid}` } }, "evidence-required"],
      [{ chain: "bitcoin", txid, evidence: { kind: "permalink", url: `https://mempool.space/tx/${"ef".repeat(32)}` } }, "evidence-mismatch"],
      [{ chain: "bitcoin", txid, evidence: { kind: "permalink", url: `https://etherscan.io/tx/0x${txid}` } }, "evidence-mismatch"],
      [{ chain: "bitcoin", txid, evidence: { kind: "key-guard", check: async () => ({ outcome: "clear" }) } }, "evidence-required"],
      [{ chain: "bitcoin", txid: "0x" + txid, evidence: { kind: "permalink", url: `https://mempool.space/tx/${txid}` } }, "invalid-id"],
      [{ chain: "ethereum", hash, evidence: { kind: "permalink", url: `https://etherscan.io/tx/${hash}?a=1` } }, "evidence-required"],
      [{ chain: "ethereum", hash, evidence: { kind: "permalink", url: `https://basescan.org/tx/${hash}` } }, "evidence-mismatch"],
      [{ chain: "ethereum", hash, evidence: { kind: "key-guard", check: async () => ({ outcome: "suspected" }) } }, "key-suspected"],
      [{ chain: "ethereum", hash, evidence: { kind: "key-guard", check: async () => ({ outcome: "unavailable", reason: "provider-error" }) } }, "key-guard-unavailable"],
      [{ chain: "ethereum", hash, evidence: { kind: "key-guard", check: async () => { throw new Error("The guard is down."); } } }, "key-guard-unavailable"],
      [{ chain: "ethereum", hash: hash.slice(0, -2), evidence: { kind: "permalink", url: `https://etherscan.io/tx/${hash}` } }, "invalid-id"],
      [{ chain: "solana", signature: keypair }, "keypair"],
      [{ chain: "solana", signature: SECRET }, "invalid-id"],
    ];
    for (const [query, reason] of cases)
      expect(await readCryptoTransaction(query, deps(net.fetch)), reason).toEqual({ kind: "refused", chain: query.chain, reason });
    const addresses: [CryptoAddressQuery, string][] = [
      [{ chain: "bitcoin", address: WIF }, "private-key"],
      [{ chain: "bitcoin", address: XPRV }, "private-key"],
      [{ chain: "bitcoin", address: txid }, "invalid-address"],
      [{ chain: "ethereum", address: hash }, "invalid-address"],
      [{ chain: "solana", address: keypair }, "keypair"],
      [{ chain: "solana", address: base58Encode(new Uint8Array(64).fill(3)) }, "invalid-address"],
      [{ chain: "dogecoin" as CryptoChain, address: SATOSHI }, "unsupported-chain"],
    ];
    for (const [query, reason] of addresses)
      expect(await readCryptoAddressActivity(query, deps(net.fetch)), reason).toEqual({ kind: "refused", chain: query.chain, reason });
    expect(net.calls).toEqual([]);
  });

  it("accepts only exact mainnet explorer links as evidence", () => {
    const txid = "ab".repeat(32);
    const hash = "0x" + "cd".repeat(32);
    expect(parseCryptoTxPermalink(`https://mempool.space/tx/${txid}`)).toEqual({ chain: "bitcoin", txid });
    expect(parseCryptoTxPermalink(`https://blockstream.info/tx/${txid.toUpperCase()}/`)).toEqual({ chain: "bitcoin", txid });
    expect(parseCryptoTxPermalink(`https://mempool.space/tx/${txid}#vout=1`)).toEqual({ chain: "bitcoin", txid });
    expect(parseCryptoTxPermalink(`https://etherscan.io/tx/${hash}`)).toEqual({ chain: "ethereum", hash });
    expect(parseCryptoTxPermalink(`https://www.etherscan.io/tx/${hash}`)).toEqual({ chain: "ethereum", hash });
    expect(parseCryptoTxPermalink(`https://eth.blockscout.com/tx/${hash}`)).toEqual({ chain: "ethereum", hash });
    for (const url of [
      txid,
      hash,
      `http://mempool.space/tx/${txid}`,
      `https://mempool.space/testnet/tx/${txid}`,
      `https://mempool.space/signet/tx/${txid}`,
      `https://mempool.space/tx/${txid}?showFlow=1`,
      `https://mempool.space:8443/tx/${txid}`,
      `https://user@mempool.space/tx/${txid}`,
      `https://mempool.space.elsewhere.example/tx/${txid}`,
      `https://mempool.space/tx/0x${txid}`,
      `https://etherscan.io/tx/${txid}`,
      `https://sepolia.etherscan.io/tx/${hash}`,
      `https://etherscan.io/address/${hash.slice(0, 42)}`,
      `https://etherscan.io/tx/${hash}ff`,
      `https://etherscan.io/tx/${hash} https://elsewhere.example`,
    ])
      expect(parseCryptoTxPermalink(url), url).toBeNull();
  });

  it("normalizes mainnet addresses and names a pasted private key", async () => {
    const keypair = await solanaKeypair(new Uint8Array(32).fill(4));
    const compressedWif = base58Check([0x80, ...Array<number>(32).fill(0x11), 0x01]);
    const accepted: [CryptoChain, string, string][] = [
      ["bitcoin", SATOSHI, SATOSHI],
      ["bitcoin", P2SH, P2SH],
      ["bitcoin", P2WPKH.toUpperCase(), P2WPKH],
      ["bitcoin", P2WSH, P2WSH],
      ["bitcoin", P2TR, P2TR],
      ["ethereum", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed"],
      ["ethereum", "0x52908400098527886E0F7030069857D2E4169EE7", "0x52908400098527886e0f7030069857d2e4169ee7"],
      ["ethereum", "0xde709f2102306220921060314715629080e2fb77", "0xde709f2102306220921060314715629080e2fb77"],
      ["solana", USDC_SOL, USDC_SOL],
      ["solana", SYSTEM, SYSTEM],
    ];
    for (const [chain, input, address] of accepted)
      expect(await parseCryptoAddress(chain, input), input).toEqual({ ok: true, address });
    const refused: [CryptoChain, string, string][] = [
      ["bitcoin", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5", "invalid-address"],
      ["bitcoin", "bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "invalid-address"],
      ["bitcoin", "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd", "invalid-address"],
      ["bitcoin", "tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7", "invalid-address"],
      ["bitcoin", SATOSHI.slice(0, -1) + "b", "invalid-address"],
      ["bitcoin", "ab".repeat(32), "invalid-address"],
      ["bitcoin", WIF, "private-key"],
      ["bitcoin", compressedWif, "private-key"],
      ["bitcoin", XPRV, "private-key"],
      ["ethereum", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD", "invalid-address"],
      ["ethereum", "0x" + "ab".repeat(32), "invalid-address"],
      ["ethereum", "5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", "invalid-address"],
      ["solana", keypair, "keypair"],
      ["solana", "0x" + "ab".repeat(20), "invalid-address"],
    ];
    for (const [chain, input, reason] of refused)
      expect(await parseCryptoAddress(chain, input), input).toEqual({ ok: false, reason });
  });

  it("waits out Retry-After per provider and never asks a waiting provider", async () => {
    const draw = rng(42);
    const tx = bitcoinTx(draw, hex(draw, 32), true);
    const state = createCryptoProviderState();
    let now = T0;
    let limited = true;
    const net = network((call) => {
      if (call.url.endsWith("/blocks/tip/height")) return new Response(String(tx.block!.height + 2));
      if (call.provider === "mempool.space" && limited)
        return new Response(null, { status: 429, headers: { "retry-after": "120" } });
      return json(esploraJson(tx));
    });
    const query: CryptoTxQuery = {
      chain: "bitcoin",
      txid: tx.txid,
      evidence: { kind: "permalink", url: `https://mempool.space/tx/${tx.txid}` },
    };
    const lookup = async (at: number) => {
      now = at;
      return (await readCryptoTransaction(query, deps(net.fetch, state, () => now))) as {
        agreement: string;
        sources: { provider: string; outcome: string }[];
      };
    };
    const first = await lookup(T0);
    expect(first.agreement).toBe("single");
    expect(first.sources).toEqual([
      { provider: "mempool.space", outcome: "rate-limited", retryAfterSeconds: 120, requests: 1 },
      { provider: "blockstream.info", outcome: "answered", requests: 2 },
    ]);
    limited = false;
    const before = net.calls.length;
    const second = await lookup(T0 + 60_000);
    expect(net.calls.slice(before).map((call) => call.provider)).toEqual(["blockstream.info", "blockstream.info"]);
    expect(second.sources[0]).toEqual({ provider: "mempool.space", outcome: "cooling-down", retryAfterSeconds: 60, requests: 0 });
    const third = await lookup(T0 + 120_000);
    expect(third.agreement).toBe("agreed");
    expect(third.sources.map((source) => source.outcome)).toEqual(["answered", "answered"]);
  });

  it("reads Retry-After as an HTTP date and keeps a 503 without it an ordinary error", async () => {
    const txid = "12".repeat(32);
    const state = createCryptoProviderState();
    const net = network((call) =>
      call.provider === "mempool.space"
        ? new Response(null, { status: 503, headers: { "retry-after": new Date(T0 + 90_000).toUTCString() } })
        : new Response(null, { status: 503 }),
    );
    const read = await readCryptoTransaction(
      { chain: "bitcoin", txid, evidence: { kind: "permalink", url: `https://blockstream.info/tx/${txid}` } },
      deps(net.fetch, state),
    );
    expect((read as { sources: unknown }).sources).toEqual([
      { provider: "mempool.space", outcome: "rate-limited", retryAfterSeconds: 90, requests: 1 },
      { provider: "blockstream.info", outcome: "http-error", requests: 1 },
    ]);
    expect(state.cooldownUntil.get("mempool.space")).toBe(T0 + 90_000);
    expect(state.cooldownUntil.has("blockstream.info")).toBe(false);
  });

  it("treats a JSON-RPC rate-limit error as a one-minute wait", async () => {
    const hash = "0x" + "12".repeat(32);
    const state = createCryptoProviderState();
    const net = network((call) =>
      call.provider === "publicnode"
        ? json({ jsonrpc: "2.0", id: call.rpc!.id, error: { code: -32005, message: "limit exceeded" } })
        : rpcReply(call, call.rpc!.method === "eth_chainId" ? "0x1" : null),
    );
    const read = (await readCryptoTransaction(
      { chain: "ethereum", hash, evidence: { kind: "permalink", url: `https://etherscan.io/tx/${hash}` } },
      deps(net.fetch, state),
    )) as { agreement: string; result: unknown; sources: unknown; notes: string[] };
    expect(read.sources).toEqual([
      { provider: "publicnode", outcome: "rate-limited", retryAfterSeconds: 60, requests: 1 },
      { provider: "drpc", outcome: "not-found", requests: 3 },
    ]);
    expect(read.agreement).toBe("single");
    expect(read.result).toEqual({ found: false });
    expect(new Set(read.notes)).toEqual(
      new Set(["single-source", "provider-wait", "not-found-meaning", "ethereum-mainnet-only"]),
    );
    expect(state.cooldownUntil.get("publicnode")).toBe(T0 + 60_000);
  });

  it("checks each RPC provider's network once per ten minutes", async () => {
    const draw = rng(11);
    const fx = ethereumFixture(draw);
    const height = fx.block?.number ?? 0;
    const state = createCryptoProviderState();
    let now = T0;
    const net = network(ethereumRoute(fx, { publicnode: "ok", drpc: "ok" }, { publicnode: height + 1, drpc: height + 1 }));
    const query: CryptoTxQuery = {
      chain: "ethereum",
      hash: fx.hash,
      evidence: { kind: "permalink", url: `https://etherscan.io/tx/${fx.hash}` },
    };
    const chainIds = () => net.calls.filter((call) => call.rpc?.method === "eth_chainId").length;
    await readCryptoTransaction(query, deps(net.fetch, state, () => now));
    expect(chainIds()).toBe(2);
    now = T0 + 9 * 60_000;
    expect(await readCryptoTransaction(query, deps(net.fetch, state, () => now))).toMatchObject({ agreement: "agreed" });
    expect(chainIds()).toBe(2);
    now = T0 + 10 * 60_000 + 1;
    await readCryptoTransaction(query, deps(net.fetch, state, () => now));
    expect(chainIds()).toBe(4);
  });

  it("keeps the confirmed Solana receipt when only its status times out", async () => {
    const fx = solanaFixture(rng(240));
    const route = network(solanaRoute(fx, { "solana-foundation": "ok", "publicnode-solana": "ok" },
      { "solana-foundation": "finalized", "publicnode-solana": "finalized" },
      { "solana-foundation": 0, "publicnode-solana": 0 }));
    let abortedStatusReads = 0;
    const fetch = (url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).method !== "getSignatureStatuses") return route.fetch(url, init);
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => {
        abortedStatusReads++;
        reject(new Error("aborted"));
      }));
    };
    const read = await readCryptoTransaction({ chain: "solana", signature: fx.signature },
      { ...deps(fetch), deadlineMs: 25 });
    expect(abortedStatusReads).toBe(2);
    expect(read).toMatchObject({
      agreement: "agreed", result: { found: true, tx: solanaFacts(fx, "confirmed") },
      sources: [{ outcome: "answered", requests: 3 }, { outcome: "answered", requests: 3 }],
    });
  });

  it("stops a silent provider at the deadline and does not try again", async () => {
    const urls: string[] = [];
    const fetch = (url: string, init: RequestInit) => {
      urls.push(url);
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    };
    const txid = "34".repeat(32);
    const read = await readCryptoTransaction(
      { chain: "bitcoin", txid, evidence: { kind: "permalink", url: `https://mempool.space/tx/${txid}` } },
      { fetch, now: () => T0, deadlineMs: 25, state: createCryptoProviderState() },
    );
    expect(read).toMatchObject({
      agreement: "unavailable",
      result: null,
      sources: [
        { provider: "mempool.space", outcome: "timeout", requests: 1 },
        { provider: "blockstream.info", outcome: "timeout", requests: 1 },
      ],
    });
    expect(urls).toEqual([`${BASES["mempool.space"]}/tx/${txid}`, `${BASES["blockstream.info"]}/tx/${txid}`]);
  });
});
