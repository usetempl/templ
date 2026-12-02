import { cryptoEvmChainIds, type CryptoEvmNetwork } from "@templ/chat/crypto-lookup-networks";
import { EVENT_TOPICS } from "@templ/chat/diagnosis/evm-abi";
import { evmInfrastructureLabel, knownEvmToken } from "@templ/chat/diagnosis/known-addresses";
import { formatUnits, isAddress } from "viem";
import {
  agree,
  blockscout,
  checkIdentity,
  CryptoEgressRefused,
  fail,
  invalid,
  isoSeconds,
  isRecord,
  rpc,
  sameFacts,
  sourceReports,
  sqdHistory,
  recordHistoryPage,
  pagesConfirmNewest,
  uniqueNewest,
  type RankedCryptoTransaction,
  type EthereumRpcProvider,
  isCryptoTransportFailure,
  type Observed,
  type ReadContext,
} from "./crypto-chain-read-egress";
import {
  addressReadNotes,
  txReadNotes,
  type AddressReadBody,
  type CryptoReadNote,
  type TxReadBody,
  type TxResult,
} from "./crypto-chain-read-notes";

const PROVIDERS = {
  ethereum: ["publicnode", "drpc"],
  base: ["publicnode-base", "drpc-base"],
  arbitrum: ["arbitrum-rpc", "drpc-arbitrum"],
  "op-mainnet": ["op-mainnet-rpc", "drpc-op-mainnet"],
} as const satisfies Record<CryptoEvmNetwork, readonly EthereumRpcProvider[]>;
/** Token transfers listed per transaction; the count is always given. */
const LISTED = 20;
/** Blockscout's first page holds up to 50 items. */
const PAGE_MAX = 100;

type Hex = `0x${string}`;

export type EthereumTokenTransfer = {
  token: Hex;
  /** From Templ's reviewed list, never from the contract. */
  label: string | null;
  from: Hex;
  to: Hex;
  amountRaw: string;
  /** Only for a reviewed token. */
  amount: string | null;
};

/** An ERC-20 allowance the token itself recorded. */
export type EthereumApproval = {
  token: Hex;
  /** From Templ's reviewed list, never from the contract. */
  tokenLabel: string | null;
  owner: Hex;
  spender: Hex;
  /** From Templ's reviewed infrastructure list, never from the contract. */
  spenderLabel: string | null;
  amountRaw: string;
  /** Only for a reviewed token. */
  amount: string | null;
  /** The largest possible allowance. */
  unlimited: boolean;
};

type EvmAction =
  /** A successful approve call whose token emitted the matching Approval. */
  | "token-approval"
  | "token-approval-request"
  | "contract-creation"
  | "token-transfer-log"
  | "native-value"
  | "contract-call"
  | "unknown";
export type EthereumTxFacts = {
  action: EvmAction;
  executionFeeEth: string | null;
  blobFeeEth: string | null;
  l1DataFeeEth: string | null;
  chain: CryptoEvmNetwork;
  hash: Hex;
  state: "succeeded" | "failed" | "pending";
  from: Hex;
  to: Hex | null;
  contractCreated: Hex | null;
  nonce: string;
  valueWei: string;
  valueEth: string;
  /** False when the transaction failed, is pending, or sends no ETH. */
  valueMoved: boolean;
  /** Total fee only when all applicable charges can be verified. */
  feeWei: string | null;
  feeEth: string | null;
  gasUsed: string | null;
  blockNumber: number | null;
  blockHash: Hex | null;
  blockTime: string | null;
  /** From the provider's own tip; the lower count when two providers agree. */
  confirmations: number | null;
  /** The called function's 4-byte selector; null for a plain ETH send. */
  selector: Hex | null;
  /** Set only when the approve calldata and the token's Approval event
   * agree on owner, spender and amount in a successful transaction. */
  approval: EthereumApproval | null;
  /** ERC-20 Transfer logs, the first 20. Empty when the transaction failed. */
  tokenTransfers: EthereumTokenTransfer[];
  tokenTransferCount: number;
  otherLogCount: number;
};

export type EthereumActivityTx = {
  action: EvmAction;
  hash: Hex;
  state: "succeeded" | "failed" | "pending";
  blockNumber: number | null;
  time: string | null;
  from: Hex;
  to: Hex | null;
  direction: "in" | "out" | "self";
  valueWei: string;
  valueEth: string;
  valueMoved: boolean;
  /** Total fee reported for this transaction, if known. */
  feeWei: string | null;
  feeEth: string | null;
};
export type EthereumActivityTransfer = EthereumTokenTransfer & {
  hash: Hex;
  logIndex: number;
  blockNumber: number | null;
  time: string | null;
  direction: "in" | "out" | "self";
};
export type EthereumActivity = {
  chain: CryptoEvmNetwork;
  historyWindow?: { fromBlock: number; toBlock: number };
  transactions: EthereumActivityTx[];
  /** ERC-20 transfers only; NFT transfers are left out. */
  tokenTransfers: EthereumActivityTransfer[];
  history: {
    transactions: { shown: number; complete: boolean };
    tokenTransfers: { shown: number; complete: boolean };
  };
};

/** An address, checksum-checked when mixed case (EIP-55), lowercased. */
export function parseEthereumAddress(
  value: string,
): { ok: true; address: Hex } | { ok: false; reason: "invalid-address" } {
  const text = typeof value === "string" ? value.trim() : "";
  const hex = text.slice(2);
  const unchecked = hex === hex.toLowerCase() || hex === hex.toUpperCase();
  return /^0x[0-9a-fA-F]{40}$/.test(text) && (unchecked || isAddress(text, { strict: true }))
    ? { ok: true, address: text.toLowerCase() as Hex }
    : { ok: false, reason: "invalid-address" };
}

const quantity = (raw: unknown) =>
  typeof raw === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(raw) ? BigInt(raw) : invalid("quantity");
const safe = (value: bigint) =>
  value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : invalid("number");
const address = (raw: unknown) =>
  typeof raw === "string" && /^0x[0-9a-fA-F]{40}$/.test(raw)
    ? (raw.toLowerCase() as Hex)
    : invalid("address");
const hash32 = (raw: unknown) =>
  typeof raw === "string" && /^0x[0-9a-fA-F]{64}$/.test(raw)
    ? (raw.toLowerCase() as Hex)
    : invalid("hash");
const bytes = (raw: unknown) =>
  typeof raw === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(raw)
    ? (raw.toLowerCase() as Hex)
    : invalid("data");
const absent = (raw: unknown) => raw === null || raw === undefined;
const eth = (wei: bigint) => formatUnits(wei, 18);

type RpcTx = {
  type: bigint | null;
  hash: Hex;
  from: Hex;
  to: Hex | null;
  value: bigint;
  nonce: bigint;
  input: Hex;
  blockNumber: bigint | null;
  blockHash: Hex | null;
  gasPrice: bigint | null;
};
function rpcTx(raw: unknown, chain: CryptoEvmNetwork): RpcTx {
  if (!isRecord(raw)) return invalid("tx");
  const blockNumber = absent(raw.blockNumber) ? null : quantity(raw.blockNumber);
  const blockHash = absent(raw.blockHash) ? null : hash32(raw.blockHash);
  if ((blockNumber === null) !== (blockHash === null)) invalid("tx block");
  if (!absent(raw.chainId) && quantity(raw.chainId) !== BigInt(cryptoEvmChainIds[chain])) invalid("chain id");
  return {
    type: absent(raw.type) ? null : quantity(raw.type),
    hash: hash32(raw.hash),
    from: address(raw.from),
    to: raw.to === null ? null : address(raw.to),
    value: quantity(raw.value),
    nonce: quantity(raw.nonce),
    input: bytes(raw.input),
    blockNumber,
    blockHash,
    gasPrice: absent(raw.gasPrice) ? null : quantity(raw.gasPrice),
  };
}

type RpcLog = { address: Hex; topics: Hex[]; data: Hex };
type RpcReceipt = {
  hash: Hex;
  succeeded: boolean;
  from: Hex | null;
  to: Hex | null | undefined;
  contractAddress: Hex | null;
  gasUsed: bigint;
  effectiveGasPrice: bigint | null;
  blobFee: bigint | null;
  l1DataFee: bigint | null;
  blockNumber: bigint;
  blockHash: Hex;
  logs: RpcLog[];
};
function ethereumBlobFee(txType: bigint | null, raw: Record<string, unknown>): bigint | null {
  const receiptType = absent(raw.type) ? null : quantity(raw.type);
  if (txType !== null && receiptType !== null && txType !== receiptType) return null;
  const type = txType ?? receiptType;
  const used = absent(raw.blobGasUsed) ? null : quantity(raw.blobGasUsed);
  const price = absent(raw.blobGasPrice) ? null : quantity(raw.blobGasPrice);
  if (type === 3n) return used !== null && used > 0n && price !== null && price > 0n ? used * price : null;
  const ordinary = type === 0n || type === 1n || type === 2n || type === 4n;
  return ordinary && used === null && price === null ? 0n : null;
}

function rpcReceipt(raw: unknown, requireLogIdentity: boolean, chain: CryptoEvmNetwork, txType: bigint | null): RpcReceipt {
  if (!isRecord(raw)) return invalid("receipt");
  const status = quantity(raw.status);
  if (status > 1n) invalid("status");
  if (!Array.isArray(raw.logs)) return invalid("logs");
  const logs = raw.logs.map((log: unknown): RpcLog => {
    if (!isRecord(log) || !Array.isArray(log.topics) || log.topics.length > 4 || log.removed === true)
      return invalid("log");
    if (requireLogIdentity && (hash32(log.transactionHash) !== hash32(raw.transactionHash) ||
        hash32(log.blockHash) !== hash32(raw.blockHash) || quantity(log.blockNumber) !== quantity(raw.blockNumber)))
      return invalid("log identity");
    return { address: address(log.address), topics: log.topics.map(hash32), data: bytes(log.data) };
  });
  // A reverted transaction leaves no logs.
  if (status === 0n && logs.length) invalid("failed logs");
  return {
    hash: hash32(raw.transactionHash),
    succeeded: status === 1n,
    from: absent(raw.from) ? null : address(raw.from),
    to: raw.to === undefined ? undefined : raw.to === null ? null : address(raw.to),
    contractAddress: absent(raw.contractAddress) ? null : address(raw.contractAddress),
    gasUsed: quantity(raw.gasUsed),
    effectiveGasPrice: absent(raw.effectiveGasPrice) ? null : quantity(raw.effectiveGasPrice),
    l1DataFee: absent(raw.l1Fee) ? null : quantity(raw.l1Fee),
    blobFee: chain === "ethereum" ? ethereumBlobFee(txType, raw) : 0n,
    blockNumber: quantity(raw.blockNumber),
    blockHash: hash32(raw.blockHash),
    logs,
  };
}

const ADDRESS_TOPIC = /^0x0{24}[0-9a-f]{40}$/;
const topicAddress = (topic: Hex) => `0x${topic.slice(26)}` as Hex;

// Crypto Help recognizes these Circle contracts only on their issuing network.
const DESK_NATIVE_USDC: Partial<Record<CryptoEvmNetwork, Hex>> = {
  arbitrum: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
  "op-mainnet": "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
};

function reviewedDeskToken(chain: CryptoEvmNetwork, tokenAddress: Hex) {
  if (tokenAddress === DESK_NATIVE_USDC[chain]) return { label: "USDC", decimals: 6 };
  return knownEvmToken(`eip155:${cryptoEvmChainIds[chain]}`, tokenAddress);
}

function token(chain: CryptoEvmNetwork, tokenAddress: Hex, raw: bigint, from: Hex, to: Hex): EthereumTokenTransfer {
  const known = reviewedDeskToken(chain, tokenAddress);
  return {
    token: tokenAddress,
    label: known?.label ?? null,
    from,
    to,
    amountRaw: raw.toString(),
    amount: known ? formatUnits(raw, known.decimals) : null,
  };
}

const APPROVE_CALL = /^0x095ea7b30{24}[0-9a-f]{104}$/;
const MAX_ALLOWANCE = 2n ** 256n - 1n;

/** The allowance proven by approve(spender, amount) calldata sent straight to
 * the token and exactly one Approval(owner, spender, amount) from that token. */
function provenApproval(chain: CryptoEvmNetwork, tx: RpcTx, receipt: RpcReceipt | null): EthereumApproval | null {
  if (!receipt?.succeeded || tx.to === null || !APPROVE_CALL.test(tx.input)) return null;
  const spender = `0x${tx.input.slice(34, 74)}` as Hex;
  const amount = BigInt(`0x${tx.input.slice(74)}`);
  const events = receipt.logs.filter((log) =>
    log.address === tx.to && log.topics[0] === EVENT_TOPICS.approval && log.topics.length === 3 &&
    ADDRESS_TOPIC.test(log.topics[1]) && ADDRESS_TOPIC.test(log.topics[2]) &&
    topicAddress(log.topics[1]) === tx.from && topicAddress(log.topics[2]) === spender);
  if (events.length !== 1 || events[0].data.length !== 66 || BigInt(events[0].data) !== amount) return null;
  const known = reviewedDeskToken(chain, tx.to);
  return {
    token: tx.to,
    tokenLabel: known?.label ?? null,
    owner: tx.from,
    spender,
    spenderLabel: evmInfrastructureLabel(`eip155:${cryptoEvmChainIds[chain]}`, spender),
    amountRaw: amount.toString(),
    amount: known ? formatUnits(amount, known.decimals) : null,
    unlimited: amount === MAX_ALLOWANCE,
  };
}

function action(to: Hex | null, input: Hex | null, value: bigint, transfers = 0, approved = false): EvmAction {
  if (to === null) return "contract-creation";
  if (approved) return "token-approval";
  if (input && APPROVE_CALL.test(input)) return "token-approval-request";
  if (transfers > 0) return "token-transfer-log";
  if (input === "0x" && value > 0n) return "native-value";
  return input && input.length >= 10 ? "contract-call" : "unknown";
}

function txFacts(
  chain: CryptoEvmNetwork,
  tx: RpcTx,
  receipt: RpcReceipt | null,
  blockTime: bigint | null,
  tip: bigint | null,
): EthereumTxFacts {
  const transfers: EthereumTokenTransfer[] = [];
  let tokenTransferCount = 0,
    otherLogCount = 0;
  for (const log of receipt?.logs ?? []) {
    const [topic, from, to] = log.topics;
    if (
      topic === EVENT_TOPICS.transfer &&
      log.topics.length === 3 &&
      log.data.length === 66 &&
      ADDRESS_TOPIC.test(from) &&
      ADDRESS_TOPIC.test(to)
    ) {
      tokenTransferCount++;
      if (transfers.length < LISTED)
        transfers.push(token(chain, log.address, BigInt(log.data), topicAddress(from), topicAddress(to)));
    } else otherLogCount++;
  }
  const price = receipt?.effectiveGasPrice ?? (chain === "ethereum" ? tx.gasPrice : null);
  if (chain === "ethereum" && receipt && price === null) invalid("gas price");
  const gasFee = receipt && price !== null ? receipt.gasUsed * price : null;
  const blobFee = chain === "ethereum" && receipt?.blobFee != null && receipt.blobFee > 0n ? receipt.blobFee : null;
  const opFees = chain === "op-mainnet" || chain === "base";
  // Nitro includes its parent-chain charge in gasUsed. OP-family receipts
  // expose the L1 fee but do not consistently include every operator charge.
  const fee = gasFee !== null && receipt?.blobFee != null && !opFees ? gasFee + receipt.blobFee : null;
  const state = receipt ? (receipt.succeeded ? "succeeded" : "failed") : "pending";
  const approval = provenApproval(chain, tx, receipt);
  return {
    chain,
    action: action(tx.to, tx.input, tx.value, tokenTransferCount, approval !== null),
    executionFeeEth: gasFee !== null && (fee === null || blobFee !== null) ? eth(gasFee) : null,
    blobFeeEth: blobFee === null ? null : eth(blobFee),
    l1DataFeeEth: opFees && receipt?.l1DataFee != null ? eth(receipt.l1DataFee) : null,
    hash: tx.hash,
    state,
    from: tx.from,
    to: tx.to,
    contractCreated: receipt?.contractAddress ?? null,
    nonce: tx.nonce.toString(),
    valueWei: tx.value.toString(),
    valueEth: eth(tx.value),
    valueMoved: state === "succeeded" && tx.value > 0n,
    feeWei: fee === null ? null : fee.toString(),
    feeEth: fee === null ? null : eth(fee),
    gasUsed: receipt ? receipt.gasUsed.toString() : null,
    blockNumber: tx.blockNumber === null ? null : safe(tx.blockNumber),
    blockHash: tx.blockHash,
    blockTime: blockTime === null ? null : isoSeconds(blockTime),
    confirmations: tip === null || tx.blockNumber === null ? null : safe(tip - tx.blockNumber + 1n),
    selector: tx.input.length >= 10 ? (tx.input.slice(0, 10) as Hex) : null,
    approval,
    tokenTransfers: transfers,
    tokenTransferCount,
    otherLogCount,
  };
}

async function observeTx(
  ctx: ReadContext,
  provider: EthereumRpcProvider,
  chain: CryptoEvmNetwork,
  hash: Hex,
  includeHead = true,
): Promise<Observed<TxResult<EthereumTxFacts>> & { transportFailureWithoutEvidence?: boolean }> {
  const identity = await checkIdentity(ctx, provider);
  if (identity) return { provider, ok: false, failure: identity, transportFailureWithoutEvidence: isCryptoTransportFailure(identity.outcome) };
  const [txReply, receiptReply] = await Promise.all([
    rpc(ctx, provider, { method: "eth_getTransactionByHash", hash }),
    rpc(ctx, provider, { method: "eth_getTransactionReceipt", hash }),
  ]);
  if (!txReply.ok) return {
    provider, ok: false, failure: txReply.failure,
    transportFailureWithoutEvidence: !receiptReply.ok && isCryptoTransportFailure(txReply.failure.outcome) &&
      isCryptoTransportFailure(receiptReply.failure.outcome),
  };
  if (!receiptReply.ok) return { provider, ok: false, failure: receiptReply.failure };
  try {
    const tx = txReply.result === null ? null : rpcTx(txReply.result, chain);
    const receipt = receiptReply.result === null ? null : rpcReceipt(receiptReply.result, provider === "alchemy-ethereum", chain, tx?.type ?? null);
    if (!tx) {
      if (receipt) invalid("receipt without transaction");
      return { provider, ok: true, value: { found: false } };
    }
    if (tx.hash !== hash) invalid("hash");
    if (!receipt) {
      if (tx.blockNumber !== null) invalid("mined without receipt");
      return { provider, ok: true, value: { found: true, tx: txFacts(chain, tx, null, null, null) } };
    }
    if (
      receipt.hash !== hash ||
      receipt.blockHash !== tx.blockHash ||
      receipt.blockNumber !== tx.blockNumber ||
      (receipt.from !== null && receipt.from !== tx.from) ||
      (receipt.to !== undefined && receipt.to !== tx.to)
    )
      invalid("receipt");
    const [blockReply, tipReply] = await Promise.all([
      provider === "alchemy-ethereum"
        ? rpc(ctx, provider, { method: "eth_getBlockByNumber", height: safe(receipt.blockNumber) })
        : rpc(ctx, provider, { method: "eth_getBlockByHash", hash: receipt.blockHash }),
      includeHead ? rpc(ctx, provider, { method: "eth_blockNumber" }) : null,
    ]);
    if (!blockReply.ok) return { provider, ok: false, failure: blockReply.failure };
    // The receipt and its block establish execution. Only the confirmation count needs the current head.
    if (tipReply && !tipReply.ok && !["http-error", "timeout", "skipped", "rate-limited", "cooling-down"].includes(tipReply.failure.outcome))
      return { provider, ok: false, failure: tipReply.failure };
    const block = isRecord(blockReply.result) ? blockReply.result : invalid("block");
    if (
      hash32(block.hash) !== receipt.blockHash ||
      quantity(block.number) !== receipt.blockNumber ||
      (provider === "alchemy-ethereum" && (!Array.isArray(block.transactions) ||
        block.transactions.filter(txHash => typeof txHash === "string" && txHash.toLowerCase() === hash).length !== 1))
    )
      invalid("block");
    const tip = tipReply?.ok ? quantity(tipReply.result) : null;
    if (tip !== null && tip < receipt.blockNumber) invalid("tip");
    return {
      provider,
      ok: true,
      value: { found: true, tx: txFacts(chain, tx, receipt, quantity(block.timestamp), tip) },
    };
  } catch (error) {
    if (error instanceof CryptoEgressRefused) throw error;
    return { provider, ok: false, failure: { outcome: "invalid-response" } };
  }
}

const withoutTip = (result: TxResult<EthereumTxFacts>) =>
  result.found ? { ...result.tx, confirmations: null } : result;

export async function readEthereumTransaction(
  ctx: ReadContext,
  chain: CryptoEvmNetwork,
  hash: Hex,
  allowReceiptFallback = false,
): Promise<TxReadBody<EthereumTxFacts>> {
  const observed = await Promise.all(PROVIDERS[chain].map((provider) => observeTx(ctx, provider, chain, hash)));
  if (allowReceiptFallback && chain === "ethereum" && ctx.now() < ctx.deadlineAt &&
      observed.every(item => !item.ok && item.transportFailureWithoutEvidence)) {
    // Stay inside the existing two-observer maximum of ten calls, even on a cold isolate.
    const remaining = 10 - [...ctx.tallies.values()].reduce((sum, item) => sum + item.requests, 0);
    if (remaining >= 4) {
      const backup = await observeTx(ctx, "alchemy-ethereum", chain, hash, remaining >= 5);
      // A single observer missing a pending transaction cannot establish that it was never sent.
      if (backup.ok && (!backup.value.found || backup.value.tx.state === "pending"))
        observed.push({ provider: backup.provider, ok: false, failure: { outcome: "no-mined-receipt" } });
      else observed.push(backup);
    }
  }
  const { agreement, value, observations } = agree(
    observed,
    (a, b) => sameFacts(withoutTip(a), withoutTip(b)),
    (a, b) => {
      if (!a.found || !b.found) return a;
      const confirmations = a.tx.confirmations === null || b.tx.confirmations === null
        ? null : Math.min(a.tx.confirmations, b.tx.confirmations);
      return { found: true, tx: { ...a.tx, confirmations } };
    },
  );
  const sources = sourceReports(ctx, observed, (result) => result.found, "observation");
  const notes = txReadNotes(agreement, sources, value);
  if (value && !value.found) notes.add(chain === "ethereum" ? "ethereum-mainnet-only" : "selected-network-only");
  if (value?.found) {
    const tx = value.tx;
    const paid = [tx.feeWei, tx.executionFeeEth, tx.l1DataFeeEth].some((fee) => fee !== null && fee !== "0");
    if (tx.state === "failed" && (chain === "ethereum" || paid)) notes.add("failed-fee-charged");
    if (tx.state !== "pending" && tx.feeEth === null) notes.add("l2-fee-unavailable");
    if (tx.state === "pending") notes.add("pending-no-fee-yet");
    if (tx.approval) notes.add("approval-not-transfer");
    if (tx.selector !== null) notes.add("internal-transfers-not-shown");
    transferNotes(tx.tokenTransfers, notes);
    if (tx.tokenTransferCount > tx.tokenTransfers.length) notes.add("items-capped");
  }
  return {
    agreement,
    result: value,
    observations: observations.map(({ provider, value }) => ({ provider, result: value })),
    sources,
    notes: [...notes],
  };
}

function transferNotes(transfers: readonly EthereumTokenTransfer[], notes: Set<CryptoReadNote>) {
  if (transfers.some((transfer) => transfer.label === null)) notes.add("unreviewed-token");
  if (transfers.some((transfer) => transfer.amountRaw === "0")) notes.add("zero-value-token-transfer");
}

/** The first present field. Blockscout instances name some fields
 * differently between releases. */
function field(record: Record<string, unknown>, ...names: string[]) {
  for (const name of names) if (Object.hasOwn(record, name)) return record[name];
  return undefined;
}
const party = (raw: unknown) => (isRecord(raw) ? address(raw.hash) : invalid("party"));
const digits = (raw: unknown) =>
  typeof raw === "string" && /^\d{1,78}$/.test(raw) ? BigInt(raw) : invalid("digits");
const blockOf = (raw: unknown) => {
  if (absent(raw)) return null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  return invalid("block");
};
const timeOf = (raw: unknown) => {
  if (absent(raw)) return null;
  const at = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(at) ? isoSeconds(Math.floor(at / 1000)) : invalid("time");
};
const directionOf = (from: Hex, to: Hex | null, self: Hex) =>
  from === self && to === self ? "self" : from === self ? "out" : "in";

function page(body: unknown) {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > PAGE_MAX)
    return invalid("page");
  const next = body.next_page_params;
  if (next !== null && next !== undefined && !isRecord(next)) invalid("next page");
  return { items: body.items as unknown[], more: isRecord(next) };
}

function activityTx(raw: unknown, self: Hex, chain: CryptoEvmNetwork): EthereumActivityTx | null {
  if (!isRecord(raw)) return invalid("transaction");
  const from = party(raw.from);
  const to = absent(raw.to) ? null : party(raw.to);
  const created = absent(raw.created_contract) ? null : party(raw.created_contract);
  if (from !== self && to !== self && created !== self) return null;
  const state =
    raw.status === "ok"
      ? "succeeded"
      : raw.status === "error"
        ? "failed"
        : absent(raw.status)
          ? "pending"
          : invalid("status");
  const blockNumber = blockOf(field(raw, "block_number", "block"));
  if (state !== "pending" && blockNumber === null) invalid("mined without block");
  const value = digits(raw.value);
  const fee =
    chain === "ethereum" && state !== "pending" && isRecord(raw.fee) && raw.fee.type === "actual" ? digits(raw.fee.value) : null;
  if (chain === "ethereum" && state !== "pending" && fee === null) invalid("fee");
  return {
    hash: hash32(raw.hash),
    action: action(to, absent(raw.raw_input) ? null : bytes(raw.raw_input), value),
    state,
    blockNumber,
    time: timeOf(raw.timestamp),
    from,
    to,
    direction: directionOf(from, to, self),
    valueWei: value.toString(),
    valueEth: eth(value),
    valueMoved: state === "succeeded" && value > 0n,
    feeWei: fee === null ? null : fee.toString(),
    feeEth: fee === null ? null : eth(fee),
  };
}

/** An ERC-20 transfer involving the address, "nft" for other token
 * standards, or null when the item does not involve the address. */
function activityTransfer(raw: unknown, self: Hex, chain: CryptoEvmNetwork): EthereumActivityTransfer | "nft" | null {
  if (!isRecord(raw) || !isRecord(raw.token)) return invalid("transfer");
  const from = party(raw.from);
  const to = party(raw.to);
  if (from !== self && to !== self) return null;
  if (raw.token.type !== "ERC-20") return "nft";
  const tokenAddress = address(field(raw.token, "address_hash", "address"));
  const total = isRecord(raw.total) ? digits(raw.total.value) : invalid("total");
  const logIndex = field(raw, "log_index");
  const index =
    typeof logIndex === "number" && Number.isSafeInteger(logIndex) && logIndex >= 0
      ? logIndex
      : typeof logIndex === "string" && /^\d{1,9}$/.test(logIndex)
        ? Number(logIndex)
        : invalid("log index");
  return {
    ...token(chain, tokenAddress, total, from, to),
    hash: hash32(field(raw, "transaction_hash", "tx_hash")),
    logIndex: index,
    blockNumber: blockOf(field(raw, "block_number", "block")),
    time: timeOf(raw.timestamp),
    direction: directionOf(from, to, self),
  };
}

function markLoggedTransfers(transactions: EthereumActivityTx[], transfers: EthereumActivityTransfer[]) {
  const hashes = new Set(transfers.map((transfer) => transfer.hash));
  for (const tx of transactions) {
    if (tx.state === "succeeded" && tx.action !== "token-approval-request" && tx.action !== "contract-creation" && hashes.has(tx.hash))
      tx.action = "token-transfer-log";
  }
}

const newestEvmActivities = new WeakMap<EthereumActivity, RankedCryptoTransaction>();

export function newestEvmActivity(activity: EthereumActivity) {
  return newestEvmActivities.get(activity);
}

function rememberEvmNewest(
  activity: EthereumActivity,
  transactions: EthereumActivityTx[],
  transfers: EthereumActivityTransfer[],
  pages?: ReadContext,
  omittedHeight = -1,
) {
  const newest = uniqueNewest([...transactions, ...transfers].map((item) => ({ id: item.hash, height: item.blockNumber })));
  if (!newest || newest.height <= omittedHeight || (pages && !pagesConfirmNewest(pages, newest))) return activity;
  if (transactions.some((tx) => tx.state === "pending")) return activity;
  const state = transactions.find((tx) => tx.hash === newest.id)?.state ?? "succeeded";
  if (state !== "pending" && !(state === "failed" && transfers.some((transfer) => transfer.hash === newest.id)))
    newestEvmActivities.set(activity, { ...newest, state });
  return activity;
}

function indexedActivity(
  blocks: Record<string, unknown>[], chain: "base" | "arbitrum", self: Hex,
  limit: number, historyWindow: { fromBlock: number; toBlock: number },
): EthereumActivity {
  const transactions: EthereumActivityTx[] = [];
  const tokenTransfers: EthereumActivityTransfer[] = [];
  const txIndexes = new Map<Hex, number>();
  const logIds = new Set<string>();
  let omittedHeight = -1;
  for (const block of blocks) {
    const header = isRecord(block.header) ? block.header : invalid("header");
    const height = blockOf(header.number) ?? invalid("height");
    const time = typeof header.timestamp === "number" ? isoSeconds(header.timestamp) : invalid("timestamp");
    if (!Array.isArray(block.transactions ?? []) || !Array.isArray(block.logs ?? [])) invalid("activity");
    for (const raw of (block.transactions ?? []) as unknown[]) {
      const row = isRecord(raw) ? raw : invalid("transaction");
      const hash = hash32(row.hash);
      const from = address(row.from);
      const to = row.to === null ? null : address(row.to);
      if (from !== self && to !== self) invalid("unrelated transaction");
      if (txIndexes.has(hash)) invalid("duplicate transaction");
      txIndexes.set(hash, blockOf(row.transactionIndex) ?? invalid("index"));
      const state = row.status === 1 ? "succeeded" : row.status === 0 ? "failed" : invalid("status");
      const value = quantity(row.value);
      const fee = chain === "arbitrum" && !absent(row.effectiveGasPrice) && !absent(row.gasUsed)
        ? quantity(row.gasUsed) * quantity(row.effectiveGasPrice) : null;
      transactions.push({
        hash, from, to, action: action(to, bytes(row.input), value), state, time,
        blockNumber: height,
        direction: directionOf(from, to, self), valueWei: value.toString(), valueEth: eth(value),
        valueMoved: state === "succeeded" && value > 0n, feeWei: fee?.toString() ?? null, feeEth: fee === null ? null : eth(fee),
      });
    }
    for (const raw of (block.logs ?? []) as unknown[]) {
      if (!isRecord(raw) || !Array.isArray(raw.topics)) return invalid("log");
      const topics = raw.topics.map(hash32);
      if (topics[0] !== EVENT_TOPICS.transfer) invalid("event");
      const data = bytes(raw.data);
      if (topics.length !== 3 || !ADDRESS_TOPIC.test(topics[1]) || !ADDRESS_TOPIC.test(topics[2]) || data.length !== 66) {
        omittedHeight = Math.max(omittedHeight, height);
        continue;
      }
      const from = topicAddress(topics[1]), to = topicAddress(topics[2]);
      if (from !== self && to !== self) invalid("unrelated transfer");
      const hash = hash32(raw.transactionHash);
      const logIndex = blockOf(raw.logIndex) ?? invalid("log index");
      const key = hash + "/" + logIndex;
      if (logIds.has(key)) invalid("duplicate transfer");
      logIds.add(key);
      tokenTransfers.push({ ...token(chain, address(raw.address), BigInt(data), from, to), hash,
        blockNumber: height, time, logIndex, direction: directionOf(from, to, self) });
    }
  }
  transactions.sort((a, b) => b.blockNumber! - a.blockNumber! || txIndexes.get(b.hash)! - txIndexes.get(a.hash)!);
  tokenTransfers.sort((a, b) => b.blockNumber! - a.blockNumber! || b.logIndex - a.logIndex);
  markLoggedTransfers(transactions, tokenTransfers);
  const recent = transactions.slice(0, limit);
  const logs = tokenTransfers.slice(0, limit);
  return rememberEvmNewest({ chain, historyWindow, transactions: recent, tokenTransfers: logs,
    history: { transactions: { shown: recent.length, complete: false }, tokenTransfers: { shown: logs.length, complete: false } } }, transactions, tokenTransfers, undefined, omittedHeight);
}

async function readIndexedActivity(ctx: ReadContext, chain: "base" | "arbitrum", self: Hex, limit: number): Promise<AddressReadBody<EthereumActivity>> {
  const provider = chain === "base" ? "sqd-base" : "sqd-arbitrum";
  const reply = await sqdHistory(ctx, provider, self);
  let observed: Observed<EthereumActivity>;
  if (!reply.ok) observed = { provider, ok: false, failure: reply.failure };
  else {
    try {
      const { fromBlock, toBlock } = reply;
      observed = { provider, ok: true, value: indexedActivity(reply.blocks, chain, self, limit, { fromBlock, toBlock }) };
    } catch (error) {
      if (error instanceof CryptoEgressRefused) throw error;
      observed = { provider, ok: false, failure: fail(ctx, provider, { outcome: "invalid-response" }).failure };
    }
  }
  const { agreement, value } = agree([observed], sameFacts);
  const sources = sourceReports(ctx, [observed], () => true);
  const notes = addressReadNotes(agreement, sources);
  notes.add("selected-network-only");
  if (value) {
    notes.add("history-partial");
    notes.add("internal-transfers-not-shown");
    transferNotes(value.tokenTransfers, notes);
    if (value.transactions.some((tx) => tx.feeWei === null)) notes.add("l2-fee-unavailable");
  }
  return { agreement, activity: value, sources, notes: [...notes] };
}

export async function readEthereumAddress(
  ctx: ReadContext,
  chain: CryptoEvmNetwork,
  self: Hex,
  limit: number,
): Promise<AddressReadBody<EthereumActivity>> {
  if (chain === "base" || chain === "arbitrum") return readIndexedActivity(ctx, chain, self, limit);
  const provider = chain === "ethereum" ? "blockscout" : "blockscout-op-mainnet";
  if (provider === "blockscout-op-mainnet") await checkIdentity(ctx, provider);
  const [txReply, transferReply] = await Promise.all([
    blockscout(ctx, provider, "transactions", self),
    blockscout(ctx, provider, "token-transfers", self),
  ]);
  let observed: Observed<EthereumActivity>;
  let unrelated = false;
  if (!txReply.ok && !transferReply.ok) {
    observed = { provider, ok: false, failure: txReply.failure };
  } else
    try {
      const txPage = txReply.ok && txReply.found ? page(txReply.body) : { items: [], more: !txReply.ok };
      const transferPage = transferReply.ok && transferReply.found ? page(transferReply.body) : { items: [], more: !transferReply.ok };
      const transactions: EthereumActivityTx[] = [];
      for (const raw of txPage.items) {
        const item = activityTx(raw, self, chain);
        if (item) transactions.push(item);
        else unrelated = true;
      }
      const tokenTransfers: EthereumActivityTransfer[] = [];
      for (const raw of transferPage.items) {
        const item = activityTransfer(raw, self, chain);
        if (item === null) unrelated = true;
        else if (item !== "nft") tokenTransfers.push(item);
      }
      markLoggedTransfers(transactions, tokenTransfers);
      observed = {
        provider,
        ok: true,
        value: {
          chain,
          transactions: transactions.slice(0, limit),
          tokenTransfers: tokenTransfers.slice(0, limit),
          history: {
            transactions: {
              shown: Math.min(limit, transactions.length),
              complete: !txPage.more && !unrelated && transactions.length <= limit,
            },
            tokenTransfers: {
              shown: Math.min(limit, tokenTransfers.length),
              complete: !transferPage.more && !unrelated && tokenTransfers.length <= limit,
            },
          },
        },
      };
      if (txReply.ok && txReply.found && transferReply.ok && transferReply.found && !unrelated) {
        recordHistoryPage(ctx, transactions.map((tx) => ({ id: tx.hash, height: tx.blockNumber })), txPage.more);
        // Include NFT entries when checking the front of the page. Their
        // contents are omitted, but they can still make "newest" ambiguous.
        recordHistoryPage(ctx, transferPage.items.map((raw) => {
          if (!isRecord(raw)) return { id: "", height: null };
          const id = field(raw, "transaction_hash", "tx_hash");
          const height = field(raw, "block_number", "block");
          return { id: typeof id === "string" ? id.toLowerCase() : "", height: typeof height === "number" ? height : null };
        }), transferPage.more);
        rememberEvmNewest(observed.value, transactions, tokenTransfers, ctx);
      }
    } catch (error) {
      if (error instanceof CryptoEgressRefused) throw error;
      observed = {
        provider,
        ok: false,
        failure: fail(ctx, provider, { outcome: "invalid-response" }).failure,
      };
    }
  const { agreement, value } = agree([observed], sameFacts);
  const sources = sourceReports(
    ctx,
    [observed],
    (activity) => activity.transactions.length + activity.tokenTransfers.length > 0,
  );
  const notes = addressReadNotes(agreement, sources);
  notes.add(chain === "ethereum" ? "ethereum-mainnet-only" : "selected-network-only");
  if (value) {
    const { history } = value;
    if (!txReply.ok) notes.add("ordinary-history-unavailable");
    if (!transferReply.ok) notes.add("token-history-unavailable");
    if (!history.transactions.complete || !history.tokenTransfers.complete) notes.add("history-partial");
    if (value.transactions.some((item) => item.state === "failed" && item.feeWei !== null)) notes.add("failed-fee-charged");
    if (chain !== "ethereum" && value.transactions.some((item) => item.state !== "pending" && item.feeWei === null))
      notes.add("l2-fee-unavailable");
    if (value.transactions.some((item) => item.state === "pending")) notes.add("pending-no-fee-yet");
    transferNotes(value.tokenTransfers, notes);
    notes.add("internal-transfers-not-shown");
    notes.add("free-text-omitted");
  }
  return { agreement, activity: value, sources, notes: [...notes] };
}
