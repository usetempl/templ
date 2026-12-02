import {
  CRYPTO_READ_NOTES,
  readCryptoAddressActivity,
  readCryptoTransaction,
  readNewestCryptoWalletTransaction,
  type CryptoAddressRead,
  type CryptoChainReadDeps,
  type CryptoTxRead,
  type EthereumTxFacts,
  type SolanaTxFacts,
} from "../crypto-chain-read";
import { isWrappedSolMint } from "../crypto-chain-read-solana";
import { isCryptoTransportFailure } from "../crypto-chain-read-egress";
import type { CryptoChainReader, CryptoChainReading } from "./crypto-chain-facts";

type Fact = { label: string; value: string };
/** Item lists come after the caveats, so the fact limit drops items first. */
type Facts = { core: Fact[]; items: Fact[] };
type Read = Extract<CryptoTxRead | CryptoAddressRead, { kind: "read" }>;
type TxFacts = Extract<NonNullable<Extract<CryptoTxRead, { kind: "read" }>["result"]>, { found: true }>["tx"];
type Activity = NonNullable<Extract<CryptoAddressRead, { kind: "read" }>["activity"]>;

const fact = (label: string, value: unknown): Fact[] =>
  value === null || value === undefined || value === "" ? [] : [{ label, value: String(value) }];
function token(amount: string | null, raw: string, label: string | null) {
  if (!label || amount === null) return `${raw} raw units of an unreviewed token`;
  const name = label === "WETH" ? "WETH (wrapped ether, the token form of ETH)" : label;
  return `${amount} ${name}`;
}
const reference = (value: string) => value.slice(0, 6) + "…" + value.slice(-4);
const shown = (history: { shown: number; complete: boolean }, units = "transactions") =>
  `${history.shown} ${units}${history.complete ? "" : ", not complete"}`;
function btc(sats: string) {
  if (!/^-?\d{1,20}$/.test(sats)) return null;
  const digits = sats.replace("-", "").padStart(9, "0");
  const fraction = digits.slice(-8).replace(/0+$/, "");
  return `${sats.startsWith("-") ? "-" : ""}${digits.slice(0, -8).replace(/^0+(?=\d)/, "")}${fraction ? "." + fraction : ""} BTC`;
}
const sats = (value: string) => `${value} sats`;

const evmActions = {
  "token-approval": "set this spender's allowance for this token in this transaction",
  "token-approval-request": "asked the token contract to set a spending limit",
  "contract-creation": "requested creation of a contract",
  "token-transfer-log": "contract emitted a token transfer event",
  "native-value": "requested a direct ETH transfer",
  "contract-call": "included contract-call data",
  unknown: "no specific action identified",
} as const;

function approvalText(approval: EthereumTxFacts["approval"]) {
  if (!approval) return null;
  const amount = approval.unlimited
    ? `unlimited ${approval.tokenLabel ?? "amount of an unreviewed token"}`
    : token(approval.amount, approval.amountRaw, approval.tokenLabel);
  const spender = approval.spenderLabel
    ? `${approval.spenderLabel}, a contract on Templ's reviewed list`
    : `the address ${reference(approval.spender)} (identity unverified)`;
  return `${amount} for ${spender}; the approve call and the token's Approval event match`;
}

function solanaError(error: SolanaTxFacts["error"]) {
  if (!error) return null;
  if (error.instruction === undefined) return error.kind;
  const step = `instruction ${error.instruction + 1} failed`;
  return error.code !== undefined ? `${step} with program error ${error.code}` : error.detail ? `${step}: ${error.detail}` : step;
}

function txFacts(tx: TxFacts): Facts {
  if (tx.chain === "bitcoin") {
    const outputs = tx.outputs.slice(0, 4);
    return {
      core: [
        ...fact("Status", tx.state), ...fact("Confirmations", tx.confirmations ?? (tx.state === "confirmed" ? "unavailable" : null)),
        ...fact("Block", tx.blockHeight), ...fact("Block time", tx.blockTime),
        ...fact("Transaction type", tx.coinbase ? "miner's block reward (coinbase transaction), not a payment from a wallet" : null),
        ...fact("Fee", `${tx.feeBtc} BTC (${sats(tx.feeSats)}, ${tx.feeRateSatVb} sat/vB)`),
        ...fact("Total output", `${tx.totalOutBtc} BTC${tx.outputCount > 1 && !tx.coinbase ? " across all outputs, including any change" : ""}`),
        ...fact("Outputs", tx.outputCount > outputs.length ? `${tx.outputCount} total; only some outputs are shown` : String(tx.outputCount)),
      ],
      items: outputs.flatMap((output) =>
        fact("Output", `${btc(output.valueSats)} to ${output.address ?? "no address"}`)),
    };
  }
  if (tx.chain !== "solana")
    return {
      core: [
        ...fact("Status", tx.state),
        ...fact("Action", tx.approval?.amountRaw === "0"
          ? "set this spender's allowance for this token to zero in this transaction"
          : evmActions[tx.action]),
        ...fact("Confirmations", tx.confirmations ?? (tx.state === "pending" ? null : "unavailable")),
        ...fact("Block time", tx.blockTime),
        ...fact("ETH sent directly", tx.valueMoved ? `${tx.valueEth} ETH` : "none recorded"),
        ...fact("Fee", tx.feeEth === null ? null : `${tx.feeEth} ETH`),
        ...fact("Execution fee", tx.executionFeeEth != null ? tx.executionFeeEth + " ETH" : null),
        ...fact("Fee for posting blob data", tx.blobFeeEth != null ? tx.blobFeeEth + " ETH" : null),
        ...fact("L1 data fee", tx.feeEth === null && tx.l1DataFeeEth != null ? tx.l1DataFeeEth + " ETH" : null),
        ...fact("Spending permission", approvalText(tx.approval)),
        ...fact("Verification", tx.approval ? "In the block explorer, open the transaction's event logs. Find Approval to check the spender and allowance. This event alone does not establish a swap." : null),
        ...fact("Token transfers", tx.action === "token-approval" || tx.action === "token-approval-request"
          ? tx.tokenTransferCount ? `${tx.tokenTransferCount} recorded` : "none recorded" : null),
      ],
      items: [
        ...tx.tokenTransfers.slice(0, 4).flatMap((transfer) =>
          fact("Token transfer", `${token(transfer.amount, transfer.amountRaw, transfer.label)} from ${transfer.from} to ${transfer.to}`)),
        ...fact("From", tx.from), ...fact("To", tx.to ?? (tx.contractCreated ? "a new contract" : null)),
        ...fact("Block", tx.blockNumber),
      ],
    };
  return {
    core: [
      ...fact("Status", tx.state), ...fact("Commitment", tx.commitment),
      ...fact("Slot", tx.slot), ...fact("Block time", tx.blockTime),
      ...fact("Fee", tx.feeSol === null ? null : `${tx.feeSol} SOL (${tx.feeLamports} lamports)`),
      ...fact("Fee payer", tx.feePayer),
      ...fact("Error", solanaError(tx.error)),
      ...fact("Funds moved", tx.onlyFeeCharged === null ? null : tx.onlyFeeCharged
        ? "none; the failed transaction was reverted and only the network fee left the fee payer"
        : "the balance data does not establish that the fee was the only change"),
    ],
    items: [
      ...tx.tokenChanges.slice(0, 3).flatMap((change) =>
        fact("Token change", `${token(change.change, change.changeRaw, change.label)} for ${change.owner ? "token owner " + change.owner : "token account " + change.account}`)),
      ...tx.solChanges.slice(0, 3).flatMap((change) => {
        const wrapsSol = tx.tokenChanges.some(token => token.account === change.account && isWrappedSolMint(token.mint));
        return fact("SOL change", `${change.changeSol} SOL for ${change.account}${wrapsSol ? " (this account backs wrapped SOL)" : ""}`);
      }),
    ],
  };
}

const solanaChangeIssues = {
  incomplete: "providers returned different balance details, including incomplete token records",
  conflict: "providers reported different balance changes",
  unavailable: "balance details unavailable",
} as const;

function activityFacts(activity: Activity): Facts {
  if (activity.chain === "bitcoin")
    return {
      core: fact("History shown", shown(activity.history)),
      items: activity.items.slice(0, 5).flatMap((item) =>
        fact("Transaction", item.agreement === "conflict" ? "providers disagree about this entry" :
          `${reference(item.txid)}, ${item.state}, ${item.blockTime ?? "no block yet"}, net ${item.netBtc} BTC for this address; whole transaction fee ${btc(item.feeSats)} (${sats(item.feeSats)})${item.agreement === "single" ? "; one provider listed this entry" : ""}`)),
    };
  if (activity.chain !== "solana")
    return {
      core: [
        ...fact("Blocks checked", activity.historyWindow
          ? `${activity.historyWindow.fromBlock} through ${activity.historyWindow.toBlock}; older activity was not checked` : null),
        ...fact("Transactions shown", shown(activity.history.transactions)),
        ...fact("Token transfers shown", shown(activity.history.tokenTransfers, "transfer entries")),
      ],
      items: [
        ...activity.transactions.slice(0, 3).flatMap((tx) =>
          fact("Transaction", [
            reference(tx.hash), tx.time ?? "no block yet", tx.direction, tx.state, evmActions[tx.action],
            tx.valueMoved ? tx.valueEth + " ETH" : "no direct ETH moved",
            tx.feeEth == null ? null : "fee " + tx.feeEth + " ETH",
          ].filter(Boolean).join(", "))),
        ...activity.tokenTransfers.slice(0, 3).flatMap((transfer) =>
          fact("Token transfer", `${reference(transfer.hash)}, ${transfer.direction}, ${transfer.time ?? "no block yet"}, ${token(transfer.amount, transfer.amountRaw, transfer.label)}`)),
      ],
    };
  return {
    core: fact("History shown", shown(activity.history)),
    items: activity.items.slice(0, 5).flatMap((item) =>
      fact("Transaction", item.agreement === "conflict" ? "providers disagree about this entry" :
        `${reference(item.signature)}, ${item.state}, ${item.blockTime ?? "no block time"}, ${item.change
        ? [
          `${item.change.solChange} SOL`,
          ...item.change.tokens.map((change) => token(change.change, change.changeRaw, change.label)),
          item.change.feePaid ? `this wallet paid the ${item.change.feeLamports} lamport fee` : "another account paid the fee",
          ...(item.change.seenBy.length === 1 ? ["one source checked the balance change"] : []),
        ].join(", ")
        : item.changeIssue ? solanaChangeIssues[item.changeIssue] : "change not read"}${item.agreement === "single" ? "; one provider listed this entry" : ""}`)),
  };
}

function reading(read: Read, { core, items }: Facts): Extract<CryptoChainReading, { ok: true }> {
  const unconfirmedBalanceDetails = "activity" in read && read.activity?.chain === "solana" && read.activity.items.some(item => item.changeIssue);
  const history = "activity" in read && !!read.activity;
  const partialHistory = history && read.agreement === "single" && read.sources.length === 1;
  const providers = read.sources.filter(source => source.requests > 0 && (
    source.outcome === "answered" || (history && source.outcome === "not-found") || partialHistory
  )).map(source => source.provider);
  const mixedLists = history && read.agreement === "single" && providers.length > 1;
  return {
    ok: true,
    observedAt: Date.parse(read.checkedAt),
    answeredProviders: providers,
    facts: [
      ...core,
      ...fact("Sources", read.agreement === "agreed"
        ? (unconfirmedBalanceDetails ? "two independent providers agreed on the history entries" : "two independent providers agreed") :
        read.agreement === "conflict" ? "the providers disagree" :
        mixedLists ? "both providers returned history, but their lists differ" : "only one provider confirmed these details"),
      ...read.notes.flatMap((note) => fact("Note", CRYPTO_READ_NOTES[note])),
      ...items,
    ],
  };
}

/** The desk's reader over the fixed public providers. Bad input and provider
 * trouble come back as a refusal or an unavailable read, never as a guess. */
export function cryptoChainReader(deps: Omit<CryptoChainReadDeps, "deadlineMs"> = {}): CryptoChainReader {
  return async (target, { deadlineMs, signal, reserveExtraRead }) => {
    // Return the checked receipt before the runner's outer timer when its other observer stalls.
    const returnMargin = target.subject === "transaction"
      ? Math.min(100, Math.floor(deadlineMs / 5)) : 0;
    const options = { ...deps, deadlineMs: deadlineMs - returnMargin };
    if (target.subject === "address") {
      const now = deps.now ?? Date.now;
      const stopAt = now() + deadlineMs;
      const read = await readCryptoAddressActivity({ chain: target.chain, address: target.value }, options);
      if (read.kind === "refused") return { ok: false, reason: "refused" };
      if (!read.activity) return { ok: false, reason: "unavailable" };
      const history = reading(read, activityFacts(read.activity));
      if (!target.newestTransaction || !reserveExtraRead || signal.aborted) return history;
      const remaining = stopAt - now() - 200;
      if (remaining <= 0) return history;
      const tx = await readNewestCryptoWalletTransaction(read, { ...deps, deadlineMs: remaining }, async () =>
        !signal.aborted && now() < stopAt && await reserveExtraRead());
      if (tx?.kind !== "read" || !tx.result?.found) return history;
      const details = reading(tx, txFacts(tx.result.tx));
      return {
        ...details,
        answeredProviders: [...new Set([...(history.answeredProviders ?? []), ...(details.answeredProviders ?? [])])],
        facts: [
          ...fact("Wallet activity", "Newest transaction found in the available wallet history. Two sources agreed on its transaction details."),
          ...details.facts,
        ],
      };
    }
    const read = target.chain === "solana"
      ? await readCryptoTransaction({ chain: "solana", signature: target.value }, options)
      : target.permalink
        ? await readCryptoTransaction(
            target.chain === "bitcoin"
              ? { chain: "bitcoin", txid: target.value, evidence: { kind: "permalink", url: target.permalink } }
              : { chain: target.chain, hash: target.value, evidence: { kind: "permalink", url: target.permalink } },
            options,
          )
        : null;
    if (!read || read.kind === "refused") return { ok: false, reason: "refused" };
    if (!read.result) {
      // Offer the wallet check only for an attempted receipt read that had no answer.
      // Conflicting records, invalid data and an unverified network stay separate.
      const unavailable = read.agreement === "unavailable" &&
        read.sources.some(source => source.requests > 0 && source.outcome !== "skipped") &&
        read.sources.every(source => isCryptoTransportFailure(source.outcome) || source.outcome === "no-mined-receipt");
      return { ok: false, reason: unavailable ? "receipt-unavailable" : "unavailable" };
    }
    if (!read.result.found) return { ok: false, reason: "not-found" };
    return reading(read, txFacts(read.result.tx));
  };
}
