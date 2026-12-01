import { cryptoExplorerNetwork, isCryptoEvmNetwork, type CryptoEvmNetwork } from "@templ/chat/crypto-lookup-networks";
import {
  parseBitcoinAddress,
  readBitcoinAddress,
  readBitcoinTransaction,
  type BitcoinActivity,
  type BitcoinTxFacts,
} from "./crypto-chain-read-bitcoin";
import {
  checkedAt,
  MAX_ITEMS,
  readContext,
  uniqueNewest,
  pagesConfirmNewest,
  type ReadContext,
  type RankedCryptoTransaction,
  type CryptoChain,
  type CryptoChainReadDeps,
} from "./crypto-chain-read-egress";
import {
  newestEvmActivity,
  parseEthereumAddress,
  readEthereumAddress,
  readEthereumTransaction,
  type EthereumActivity,
  type EthereumTxFacts,
} from "./crypto-chain-read-ethereum";
import type { AddressReadBody, TxReadBody } from "./crypto-chain-read-notes";
import {
  parseSolanaAddress,
  parseSolanaSignature,
  readSolanaAddress,
  readSolanaTransaction,
  type SolanaActivity,
  type SolanaTxFacts,
} from "./crypto-chain-read-solana";
import type { GuardResult } from "./tx-diagnosis/key-guard";

export {
  CRYPTO_PROVIDERS,
  createCryptoProviderState,
  type CryptoAgreement,
  type CryptoChain,
  type CryptoChainReadDeps,
  type CryptoProviderId,
  type CryptoProviderState,
  type CryptoSourceReport,
} from "./crypto-chain-read-egress";
export { CRYPTO_READ_NOTES, type CryptoReadNote } from "./crypto-chain-read-notes";
export type { BitcoinActivity, BitcoinActivityItem, BitcoinTxFacts } from "./crypto-chain-read-bitcoin";
export type {
  EthereumActivity,
  EthereumActivityTransfer,
  EthereumActivityTx,
  EthereumApproval,
  EthereumTokenTransfer,
  EthereumTxFacts,
} from "./crypto-chain-read-ethereum";
export type {
  SolanaActivity,
  SolanaActivityItem,
  SolanaAddressChange,
  SolanaTokenChange,
  SolanaTxError,
  SolanaTxFacts,
} from "./crypto-chain-read-solana";

type Hex = `0x${string}`;

/** A bare 32-byte hex value can be a private key, so a Bitcoin or Ethereum
 * ID needs evidence before it is sent anywhere. */
export type CryptoTxEvidence =
  /** The exact explorer link the visitor pasted. It is parsed, never
   * fetched, and must name the same chain and ID. */
  | { kind: "permalink"; url: string }
  /** Ethereum only: the caller's binding of the transaction check's key
   * guard (checkEvmKeyGuard). It runs once, before any request; anything but
   * "clear" refuses. */
  | { kind: "key-guard"; check: (hash: Hex) => Promise<GuardResult> };

export type CryptoTxQuery =
  | { chain: "bitcoin"; txid: string; evidence: CryptoTxEvidence }
  | { chain: CryptoEvmNetwork; hash: string; evidence: CryptoTxEvidence }
  /** A 64-byte keypair is found locally and refused. */
  | { chain: "solana"; signature: string };

export type CryptoAddressQuery = {
  chain: CryptoChain;
  address: string;
  /** Items to return, 1 to 10. Default 10. */
  limit?: number;
};

export type CryptoReadRefusal =
  | "invalid-id"
  | "invalid-address"
  | "unsupported-chain"
  /** A Bitcoin or Ethereum ID without accepted evidence. */
  | "evidence-required"
  /** The link names another chain or ID. */
  | "evidence-mismatch"
  | "key-suspected"
  /** The key guard could not decide. Nothing is sent. */
  | "key-guard-unavailable"
  /** A Solana 64-byte secret key. */
  | "keypair"
  /** A Bitcoin WIF, BIP-38 or extended private key given as an address. */
  | "private-key";

type Refused = { kind: "refused"; chain: CryptoChain; reason: CryptoReadRefusal };
type Read<Chain extends CryptoChain, Body> = { kind: "read"; chain: Chain; checkedAt: string } & Body;

export type CryptoTxRead =
  | Refused
  | (Read<"bitcoin", TxReadBody<BitcoinTxFacts>> & { id: string })
  | (Read<CryptoEvmNetwork, TxReadBody<EthereumTxFacts>> & { id: Hex })
  | (Read<"solana", TxReadBody<SolanaTxFacts>> & { id: string });

export type CryptoAddressRead =
  | Refused
  | (Read<"bitcoin", AddressReadBody<BitcoinActivity>> & { address: string })
  | (Read<CryptoEvmNetwork, AddressReadBody<EthereumActivity>> & { address: Hex })
  | (Read<"solana", AddressReadBody<SolanaActivity>> & { address: string });

/** The transaction a vetted mainnet explorer link names: https, an exact
 * host, the path /tx/<id> with an optional trailing slash, no query. A
 * fragment is ignored. Testnet paths and other hosts give null. */
export function parseCryptoTxPermalink(
  input: string,
): { chain: "bitcoin"; txid: string } | { chain: CryptoEvmNetwork; hash: Hex } | null {
  if (typeof input !== "string" || input.length > 300) return null;
  const text = input.trim();
  if (!/^https:\/\/[a-z0-9.-]+\/tx\/(?:0x)?[a-f0-9]{64}\/?(?:#[^\s]*)?$/i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search)
    return null;
  const chain = cryptoExplorerNetwork(url.hostname);
  const id = /^\/tx\/((?:0x)?[0-9a-fA-F]{64})\/?$/.exec(url.pathname)?.[1];
  if (!chain || chain === "solana" || !id) return null;
  if (chain === "bitcoin")
    return id.startsWith("0x") ? null : { chain, txid: id.toLowerCase() };
  return id.startsWith("0x") ? { chain, hash: id.toLowerCase() as Hex } : null;
}

/** The normalized address egress would use, or why it is refused. Nothing
 * is sent. */
export async function parseCryptoAddress(
  chain: CryptoChain,
  value: string,
): Promise<
  | { ok: true; address: string }
  | { ok: false; reason: "invalid-address" | "private-key" | "keypair" }
> {
  if (chain === "bitcoin") return parseBitcoinAddress(value);
  if (isCryptoEvmNetwork(chain)) return parseEthereumAddress(value);
  if (chain === "solana") return parseSolanaAddress(value);
  return { ok: false, reason: "invalid-address" };
}

const refused = (chain: CryptoChain, reason: CryptoReadRefusal): Refused => ({
  kind: "refused",
  chain,
  reason,
});

/** The evidence check for a bare 32-byte ID. Runs before any request. */
async function evidenceRefusal(
  chain: "bitcoin" | CryptoEvmNetwork,
  id: string,
  evidence: CryptoTxEvidence | undefined,
): Promise<CryptoReadRefusal | null> {
  if (evidence?.kind === "permalink") {
    const link = parseCryptoTxPermalink(evidence.url);
    if (!link) return "evidence-required";
    const linked = link.chain === "bitcoin" ? link.txid : link.hash;
    return link.chain === chain && linked === id ? null : "evidence-mismatch";
  }
  // Only Ethereum has a key guard; a Bitcoin ID needs its link.
  if (chain !== "ethereum" || evidence?.kind !== "key-guard" || typeof evidence.check !== "function")
    return "evidence-required";
  let guard: GuardResult | undefined;
  try {
    guard = await evidence.check(id as Hex);
  } catch {
    return "key-guard-unavailable";
  }
  if (guard?.outcome === "suspected") return "key-suspected";
  return guard?.outcome === "clear" ? null : "key-guard-unavailable";
}

export async function readCryptoTransaction(
  query: CryptoTxQuery,
  deps: CryptoChainReadDeps = {},
): Promise<CryptoTxRead> {
  if (query?.chain === "bitcoin") {
    const txid = typeof query.txid === "string" ? query.txid.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(txid)) return refused("bitcoin", "invalid-id");
    const refusal = await evidenceRefusal("bitcoin", txid, query.evidence);
    if (refusal) return refused("bitcoin", refusal);
    const ctx = readContext(deps);
    const at = checkedAt(ctx);
    return {
      kind: "read",
      chain: "bitcoin",
      id: txid,
      checkedAt: at,
      ...(await readBitcoinTransaction(ctx, txid)),
    };
  }
  if (query && "hash" in query && isCryptoEvmNetwork(query.chain)) {
    const chain = query.chain;
    const hash = typeof query.hash === "string" ? query.hash.trim().toLowerCase() : "";
    if (!/^0x[0-9a-f]{64}$/.test(hash)) return refused(chain, "invalid-id");
    const refusal = await evidenceRefusal(chain, hash, query.evidence);
    if (refusal) return refused(chain, refusal);
    const ctx = readContext(deps);
    const at = checkedAt(ctx);
    return {
      kind: "read",
      chain,
      id: hash as Hex,
      checkedAt: at,
      ...(await readEthereumTransaction(ctx, chain, hash as Hex, deps.ethereumReceiptFallback === true)),
    };
  }
  if (query?.chain === "solana") {
    const parsed = await parseSolanaSignature(query.signature);
    if (!parsed.ok) return refused("solana", parsed.reason);
    const ctx = readContext(deps);
    const at = checkedAt(ctx);
    return {
      kind: "read",
      chain: "solana",
      id: parsed.signature,
      checkedAt: at,
      ...(await readSolanaTransaction(ctx, parsed.signature, "visitor")),
    };
  }
  // Only an untyped caller reaches this line.
  const chain = (query as { chain: CryptoChain } | null)?.chain as CryptoChain;
  return refused(chain, "unsupported-chain");
}

async function readAddress(
  query: CryptoAddressQuery,
  ctx: ReadContext,
): Promise<CryptoAddressRead> {
  const chain = query?.chain;
  if (chain !== "bitcoin" && !isCryptoEvmNetwork(chain) && chain !== "solana")
    return refused(chain, "unsupported-chain");
  const limit =
    typeof query.limit === "number" && Number.isFinite(query.limit)
      ? Math.min(MAX_ITEMS, Math.max(1, Math.floor(query.limit)))
      : MAX_ITEMS;
  const parsed = await parseCryptoAddress(chain, query.address);
  if (!parsed.ok) return refused(chain, parsed.reason);
  const at = checkedAt(ctx);
  if (chain === "bitcoin")
    return {
      kind: "read",
      chain,
      address: parsed.address,
      checkedAt: at,
      ...(await readBitcoinAddress(ctx, parsed.address, limit)),
    };
  if (isCryptoEvmNetwork(chain))
    return {
      kind: "read",
      chain,
      address: parsed.address as Hex,
      checkedAt: at,
      ...(await readEthereumAddress(ctx, chain, parsed.address as Hex, limit)),
    };
  return {
    kind: "read",
    chain,
    address: parsed.address,
    checkedAt: at,
    ...(await readSolanaAddress(ctx, parsed.address, limit)),
  };
}

const newestByRead = new WeakMap<CryptoAddressRead, RankedCryptoTransaction & { chain: CryptoChain; address: string }>();

export async function readCryptoAddressActivity(query: CryptoAddressQuery, deps: CryptoChainReadDeps = {}): Promise<CryptoAddressRead> {
  const ctx = readContext(deps);
  const read = await readAddress(query, ctx);
  if (read.kind !== "read" || !read.activity || read.sources.some((source) => source.outcome !== "answered")) return read;
  const activity = read.activity;
  let newest: RankedCryptoTransaction | null | undefined;
  if (activity.chain === "bitcoin") {
    if (read.agreement === "agreed")
      newest = uniqueNewest(activity.items.map((item) => ({ id: item.txid, height: item.blockHeight })));
  } else if (activity.chain === "solana") {
    if (read.agreement === "agreed") {
      newest = uniqueNewest(activity.items.map((item) => ({ id: item.signature, height: item.slot })));
      const found = activity.items.find((item) => item.signature === newest?.id);
      if (!found || found.commitment === "processed") newest = null;
      else if (newest) newest.state = found.state;
    }
  } else if (read.agreement === "single") {
    newest = newestEvmActivity(activity);
  }
  if (newest && (isCryptoEvmNetwork(activity.chain) || pagesConfirmNewest(ctx, newest))) newestByRead.set(read, { ...newest, chain: activity.chain, address: read.address });
  return read;
}

/** Only in-process history observations can authorize the second read. A
 * copied DTO, visitor-provided ID, or tied ordering has no such provenance. */
export async function readNewestCryptoWalletTransaction(
  history: CryptoAddressRead, deps: CryptoChainReadDeps, reserveRead: () => Promise<boolean>,
): Promise<CryptoTxRead | null> {
  const newest = newestByRead.get(history);
  if (!newest || history.kind !== "read" || history.chain !== newest.chain || history.address !== newest.address) return null;
  newestByRead.delete(history);
  const { id, chain, height, address } = newest;
  if (chain === "bitcoin" && !/^[0-9a-f]{64}$/.test(id)) return null;
  if (isCryptoEvmNetwork(chain) && !/^0x[0-9a-f]{64}$/.test(id)) return null;
  if (chain === "solana" && !(await parseSolanaSignature(id)).ok) return null;
  try {
    if (!await reserveRead()) return null;
  } catch {
    return null;
  }
  const ctx = readContext(deps);
  const at = checkedAt(ctx);
  if (chain === "bitcoin") {
    const read = await readBitcoinTransaction(ctx, id);
    if (read.agreement !== "agreed" || !read.result?.found) return null;
    const tx = read.result.tx;
    if (tx.blockHeight !== height || ![...tx.inputs, ...tx.outputs].some((item) => item.address === address)) return null;
    return { kind: "read", chain, id, checkedAt: at, ...read };
  }
  if (chain === "solana") {
    const read = await readSolanaTransaction(ctx, id, "wallet-history");
    if (read.agreement !== "agreed" || !read.result?.found) return null;
    const tx = read.result.tx;
    if (tx.slot !== height || tx.state !== newest.state || !(tx.feePayer === address ||
        tx.solChanges.some((change) => change.account === address) ||
        tx.tokenChanges.some((change) => change.owner === address || change.account === address))) return null;
    return { kind: "read", chain, id, checkedAt: at, ...read };
  }
  const hash = id as Hex;
  const read = await readEthereumTransaction(ctx, chain, hash);
  if (read.agreement !== "agreed" || !read.result?.found) return null;
  const tx = read.result.tx;
  if (tx.blockNumber !== height || tx.state !== newest.state || !(tx.from === address || tx.to === address || tx.contractCreated === address ||
      tx.tokenTransfers.some((transfer) => transfer.from === address || transfer.to === address))) return null;
  return { kind: "read", chain, id: hash, checkedAt: at, ...read };
}
