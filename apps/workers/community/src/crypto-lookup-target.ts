import { isAddress } from "viem";
import { decodeAddress } from "@orangecheck/bip322";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import { isSolanaAddress } from "@templ/chat/solana";
import { isSolanaSignature } from "@templ/chat/diagnosis/subject";
import { parseWidgetWallet } from "@templ/chat/widget-wallet";
import { canonicalBitcoinProofAddress } from "./bitcoin-wallet-proof";
import type { TeamConversationRecord } from "./team-conversations";

import { cryptoEvmNetworkForId, cryptoExplorerNetwork, isCryptoEvmNetwork, mentionedCryptoNetworks } from "@templ/chat/crypto-lookup-networks";
import { NETWORK_NAMES, type CryptoNetwork as CryptoChain } from "@templ/chat/crypto-help-links";
export type { CryptoChain };
export type CryptoWalletRef = { chain: CryptoChain; address: string; chainId?: number };
type Target = { chain: CryptoChain; subject: "address" | "transaction"; value: string; permalink?: string; newestTransaction?: true };
export type CryptoLookupSelection =
  | { kind: "none" }
  | { kind: "clarify"; reason: "choose-wallet" | "need-address" | "choose-network" | "need-explorer"; chains?: string[] }
  | ({ kind: "lookup"; from: "pasted" | "verified" } & Target);

export function cryptoCaseWallets(record: TeamConversationRecord): CryptoWalletRef[] {
  if (record.encryptedCases || record.room !== "room:" + CRYPTO_SUPPORT_WORKSPACE) return [];
  const wallets = new Map<string, CryptoWalletRef>();
  for (const proof of [record.sharedVerifiedWallet, ...(record.sharedVerifiedWallets ?? [])]) {
    const wallet = parseWidgetWallet(proof);
    if (!wallet) continue;
    const value: CryptoWalletRef = wallet.network === "evm"
      ? { chain: "ethereum", address: wallet.address, chainId: wallet.chainId }
      : { chain: "solana", address: wallet.address };
    wallets.set([value.chain, value.chainId, value.address].join("/"), value);
  }
  for (const proof of record.sharedVerifiedBitcoinWallets ?? []) {
    const address = canonicalBitcoinProofAddress(proof);
    if (address) wallets.set("bitcoin/" + address, { chain: "bitcoin", address });
  }
  return [...wallets.values()];
}

const otherNetwork = /\b(?:arbitrum (?:nova|orbit)|op sepolia|polygon|avalanche|bnb|bsc|zksync|linea|sepolia|holesky|holešky|devnet|testnet|regtest|signet)\b/i;
const activity = /\b(?:balance|holdings?|history|activity|transactions?|swaps?|payments?|transfers?|deposits?|withdrawals?|received|sent|arrived|charged|saldo|extrato|hist[oó]ric[oa]|moviment[oa]s?|transaç[ãõ](?:o|es)|transfer[eê]ncias?|recebi|enviei|pagamentos?|historial|transacciones|actividad|movimientos|movements|historique|solde|virements?|transferts?|guthaben|verlauf|transaktionen)\b|余额|餘額|交易|履歴|残高/iu;
const specificWallet = /\b(?:(?:my|this|that|the verified|the shared|linked|verified) (?:(?:latest|last|recent|most recent) )?(?:(?:bitcoin|ethereum|solana|arbitrum|optimism|base|eth|sol|btc) )?(?:wallet|address|account|activity|balance|history|transactions?|transfers?|payments?|deposits?|withdrawals?|swaps?)|(?:minha|meu|mi|esta?|essa?|ma|mon|ce|mein(?:e[rm]?)?) (?:carteira|endereço|conta|saldo|extrato|wallet|direcci[oó]n|billetera|cuenta|solde|portefeuille|adresse|konto|guthaben)|(?:inspect|look (?:at|up)|check|show|veja|verifique|consulta|revise|vérifie) (?:my |the |a |o )?(?:wallet|address|carteira|balance|transactions?))\b|我的|私の/iu;
const newestTransactionRequest = /\b(?:last|latest|newest|most recent)\s+(?:(?:bitcoin|ethereum|solana|base|arbitrum|eth|sol|btc)\s+)?(?:tx|transaction)\b|(?<![\p{L}\p{N}])(?:última|ultima|dernière|letzte[nrsm]?)\s+(?:transaç[ãa]o|transacci[oó]n|transaction|transaktion)\b|(?:最新|最后|最後)(?:の|的|一筆|一笔)?交易/iu;
const newestFollowup = /^(?:(?:please (?:check|explain)|check|explain|show me) )?(?:the |my )?(?:latest|newest|most recent|last)(?: one| transaction| tx)?[.!? ]*$|^(?:(?:a|la|die) )?(?:última|ultima|dernière|letzte)(?: transação| transacción| transaction| transaktion)?[.!? ]*$/iu;
const directRequest = /\b(?:look (?:at|up)|inspect|check|verifique|consulte|consulta|revisa|vérifie(?:z)?) (?:my|this|that|(?:a )?minha|(?:o )?meu|mi|mon|ma) (?:(?:bitcoin|ethereum|solana|base|arbitrum|eth|btc|sol) )?(?:wallet|address|balance|activity|history|carteira|endereço|saldo|billetera|cartera|adresse|portefeuille|solde)\b/iu;
const exchangeAccount = /\b(?:exchanges?|corretoras?|plataformas?|plateformes?|b[oö]rsen?|(?:coinbase|binance|kraken)(?!\s+wallet\b))\b|交易所|取引所|거래소/iu;
const depositOrCredit = /\b(?:deposits?|dep[oó]sitos?|dépôts?|einzahlungen?|saldo|solde|guthaben|balance|credited|acreditad[oa]|creditad[oa]|crédité)\b|充值|入金|到账|到帳|입금/iu;
const asksForDepositLookup = /\b(?:check|inspect|look up|verifique|revise|revisa|comprueba|consulta|vérifie|prüfe) (?:my|this|that|meu|minha|este|esse|esta|essa|mi|mon|ma|ce|cette|mein(?:e[rm]?)?) (?:wallet|address|carteira|endereço|billetera|cartera|adresse|portefeuille|deposit|transaction|transfer(?:ência|encia)?|dep[oó]sito|transaç[ãa]o|transacci[oó]n|dépôt|transfert|transaktion|einzahlung)\b|\b(?:can|could|would) you (?:check|inspect|look (?:at|up)) (?:it|that|this)\b/iu;
const noLookup = /\b(?:do not|don't|don’t|never|please avoid) (?:check|use|inspect|look|read|query|fetch)|\b(?:não|no) (?:consult[ea]|verifiqu?e|uses|busques)\b/i;
const opaqueHex = /^(?:0x)?[0-9a-f]{64}$/i;
const ethereumAddress = /^0x[0-9a-f]{40}$/i;
const selfService = /\b(?:how (?:can|do|would|could) (?:i|we)|how to|how (?:can|do) (?:people|visitors)|how (?:can|could) (?:you|someone) (?:teach|show) me|what (?:should|can) i (?:check|look for)|c[oó]mo (?:posso|puedo|faço)|comment (?:puis-je|faire)|wie (?:kann|prüfe) ich)\b/iu;
const asksToReadActivity = /(?:^|[.!?:¿¡]\s*|\b(?:please|por favor|can you|could you|would you)[,\s]+)(?:show me|list|track|look up|inspect|mu[eé]strame|ens[eé][nñ]ame|mostre|me mostre|affiche(?:z)?-moi|montre(?:z)?-moi|zeige?(?: mir)?)(?![\p{L}\p{N}])|(?:見せて|調べて|查一下|查看我的|보여\s*줘)/iu;
const asksForActivityFact = /(?:^|[.!?:¿¡]\s*|\b(?:tell me|me diga|dime|dites-moi)\s+)(?:what(?:'s| is| are| was| were)?|which|how much|how many|cu[aá]l es|cu[aá]nto|qual [eé]|quanto|quel(?:le)? est|combien|wie (?:hoch|viel)(?: ist)?)\s+(?:(?:the|my|current|actual|recent|latest|last|wallet|verified|le|la|mon|ma|meu|minha|mi|el|o|der|mein[er]?)\s+){0,4}(?:balance|activity|history|transactions?|transfers?|payments?|saldo|solde|guthaben|movimientos|movimentaç[õo]es)\b|\b(?:what happened to|where is|was|did|has) my (?:(?:latest|last|bitcoin|ethereum|solana|base) )?(?:transaction|transfer|payment|withdrawal|deposit)\b|(?:残高はいくら|余额是多少|餘額是多少)/iu;
// A wrong network leaves the lookup network unknown. Asking how to recover the funds asks for steps, not a lookup.
const wrongNetwork = /\b(?:wrong|incorrect|unsupported|different) (?:network|chain|blockchain)\b|\brede (?:errada|incorreta)\b|\bred (?:equivocada|incorrecta)\b|\bmauvais réseau\b|\bfalsche[nsm]? (?:netzwerk|chain)\b/iu;
const recoveryRequest = /\b(?:recover|retrieve|refund|get (?:it|them|(?:my|the) [\p{L}\s]{1,20}) back|(?:can|could) (?:i|it|they) be (?:recovered|returned)|what (?:should|can|do) (?:i|we) do|what now|is (?:it|my \p{L}+) lost)\b|\b(?:recuper|reembols|récupér)\p{L}*|\b(?:o que (?:eu )?(?:faço|devo fazer)|qué (?:hago|puedo hacer)|que (?:dois-je )?faire)\b/iu;
const lookupRequest = /\b(?:check|look (?:at|up)|inspect|show me|find|verifique|consulta|vérifie|veja)\b/iu;
function bitcoinAddress(value: string): string | null {
  if (!/^(?:[13][1-9A-HJ-NP-Za-km-z]{25,34}|bc1[0-9a-z]{8,86})$/i.test(value)) return null;
  if (/^bc1/i.test(value) && value !== value.toLowerCase() && value !== value.toUpperCase()) return null;
  const canonical = /^bc1/i.test(value) ? value.toLowerCase() : value;
  return decodeAddress(canonical)?.network === "mainnet" ? canonical : null;
}

const lightning = /lightning|ライトニング|闪电|閃電|라이트닝|لایتنینگ|لايتنينغ/iu;
const labeledPaymentHash = /((?:payment[ _-]hash|hash (?:de |do |du )?(?:pagamento|pago|pagament|paiement)|Zahlungshash)(?:\s+Lightning)?(?:\s+(?:is|es|é|est|ist))?\s*[:=#]?\s*)[a-f0-9]{64}(?![\p{L}\p{N}])/giu;
const comparePaymentMethods = /\b(?:same|different|difference|instead|compatible|format|field|box|mesm[oa]s?|mism[oa]s?|diferen[çc]a|diferencia|m[eê]me|champ|format[oa]?|identisch|unterschied)\b|同じ|違い|形式|相同|区别|區別|같은|형식/iu;
const paymentStatus = /\b(?:balance|paid|pending|confirmed|arrived|received|history|transactions?|saldo|pendente|pendiente|pagou|confirmad[oa]|recibid[oa]|solde|reçu|historique|guthaben|eingegangen)\b|残高|履歴|入金|着金|餘額|余额|到账|到帳|거래내역/iu;

// A format comparison can use a checksum locally. Keep the full address out
// of the model prompt and avoid sending it to an activity provider.
export function describeBitcoinPaymentFormat(text: string): string {
  if (!lightning.test(text) || !comparePaymentMethods.test(text) || paymentStatus.test(text) ||
      asksToReadActivity.test(text) || newestTransactionRequest.test(text) || /:\/\//u.test(text)) return text;
  return text.replace(/(?<![A-Za-z0-9])(?:bc1[a-z0-9]{8,86}|[13][1-9A-HJ-NP-Za-km-z]{25,34})(?![A-Za-z0-9])/giu,
    value => bitcoinAddress(value) ? "[Bitcoin mainnet receiving address for an on-chain payment]" : value);
}

function addressTarget(value: string): Target | undefined {
  if (ethereumAddress.test(value)) {
    const body = value.slice(2);
    if (body !== body.toUpperCase() && body !== body.toLowerCase() && !isAddress(value, { strict: true })) return;
    return { chain: "ethereum", subject: "address", value: value.toLowerCase() };
  }
  const address = bitcoinAddress(value);
  if (address) return { chain: "bitcoin", subject: "address", value: address };
  if (isSolanaAddress(value)) return { chain: "solana", subject: "address", value };
}

function proofNetwork(wallets: readonly CryptoWalletRef[]): CryptoChain | undefined {
  const networks = new Set(wallets.map(wallet => isCryptoEvmNetwork(wallet.chain)
    ? cryptoEvmNetworkForId(wallet.chainId)
    : wallet.chain));
  return networks.size === 1 ? networks.values().next().value : undefined;
}

function explorerTarget(raw: string): Target | undefined {
  if (!/^https:\/\/[a-z0-9.]+\/[a-zA-Z0-9/]+$/.test(raw)) return;
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) return;
  const chain = cryptoExplorerNetwork(url.hostname);
  const path = /^\/(address|account|tx)\/([a-zA-Z0-9]+)\/?$/.exec(url.pathname);
  if (!chain || !path) return;
  const [, kind, value] = path;
  if (kind !== "tx") {
    const target = addressTarget(value);
    if (target?.chain === "ethereum" && isCryptoEvmNetwork(chain)) return { ...target, chain };
    return target?.chain === chain ? target : undefined;
  }
  if (chain === "solana" ? !isSolanaSignature(value)
    : isCryptoEvmNetwork(chain) ? !/^0x[0-9a-f]{64}$/i.test(value) : !/^[0-9a-f]{64}$/i.test(value)) return;
  return { chain, subject: "transaction", value: chain === "solana" ? value : value.toLowerCase(), permalink: raw };
}

export function resolveCryptoLookup(text: string, verified: readonly CryptoWalletRef[], previousQuestion?: string): CryptoLookupSelection {
  if (!text || text.length > 8192 || noLookup.test(text) || describeBitcoinPaymentFormat(text) !== text) return { kind: "none" };
  const targets = new Map<string, Target>();
  let unsupportedLink = false, invalidAddress = false;
  const add = (target: Target) => targets.set(target.chain + "/" + target.value, target);
  const prose = text.replace(/(?:[a-z][a-z0-9+.-]*:\/\/|(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>]+/gi, raw => {
    const link = raw.replace(/[.,!?)\]]+$/g, "").replace(/#(?:eventlog|internaltx|tokentxns|statechange|overview)$/, "");
    const target = explorerTarget(link);
    if (target) add(target);
    else unsupportedLink = true;
    return " ";
  });
  const explorer = targets.size > 0;
  const linked = [...targets.values()];
  const linkedTransaction = linked.length === 1 && linked[0]?.subject === "transaction" ? linked[0] : undefined;
  const rest = lightning.test(prose) ? prose.replace(labeledPaymentHash, "$1") : prose;
  for (const word of rest.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    if (opaqueHex.test(word) || isSolanaSignature(word)) {
      const id = linkedTransaction?.chain === "solana" ? word : word.toLowerCase();
      if (id !== linkedTransaction?.value) return { kind: "clarify", reason: "need-explorer" };
      continue;
    }
    const address = addressTarget(word);
    if (address) add(address);
    else if (/^(?:0x[0-9a-z]{12,}|(?:bc1|tb1|bcrt1)[a-z0-9]{12,})$/i.test(word)) invalidAddress = true;
  }
  const chains = mentionedCryptoNetworks(rest);
  const rollups = chains.filter(chain => isCryptoEvmNetwork(chain) && chain !== "ethereum");
  const hasRollupLink = explorer && [...targets.values()].some(target => isCryptoEvmNetwork(target.chain) && target.chain !== "ethereum");
  const explicitMainnet = /\bethereum\b|\b(?:on|via|na|no|en|sur|auf) (?:eth(?:ereum)? )?mainnet\b|以太坊/i.test(rest);
  const networks = (rollups.length || hasRollupLink) && !explicitMainnet ? chains.filter(chain => chain !== "ethereum") : chains;
  const evmNetwork = networks.length === 1 && isCryptoEvmNetwork(networks[0]!) ? networks[0] : undefined;
  if (invalidAddress) return { kind: "clarify", reason: "need-address" };
  const walletRequest = directRequest.test(rest) || newestTransactionRequest.test(rest) ||
    (specificWallet.test(rest) && (asksToReadActivity.test(rest) || asksForActivityFact.test(rest)) &&
      /\b(?:balance|history|holdings?|saldo|solde|hist[oó]rico|guthaben)\b|余额|餘額|残高/iu.test(rest));
  const receipt = linkedTransaction && !walletRequest;
  if (!receipt && targets.size > 1) return { kind: "clarify", reason: "choose-wallet" };
  const latestTransaction = newestTransactionRequest.test(rest);
  const newest = latestTransaction ? { newestTransaction: true as const } : {};
  const target = receipt ? linkedTransaction : targets.values().next().value;
  if (target) {
    if (otherNetwork.test(rest) || networks.length > 1) return { kind: "clarify", reason: "choose-network" };
    if (!explorer && target.chain === "ethereum") {
      if (evmNetwork) return { kind: "lookup", from: "pasted", ...target, chain: evmNetwork, ...newest };
      const chain = proofNetwork(verified.filter(wallet => wallet.address === target.value));
      if (!chain || networks.length) return { kind: "clarify", reason: "choose-network" };
      return { kind: "lookup", from: "pasted", ...target, chain, ...newest };
    }
    if (networks.length && !networks.includes(target.chain)) return { kind: "clarify", reason: "choose-network" };
    return { kind: "lookup", from: "pasted", ...target, ...(target.subject === "address" ? newest : {}) };
  }
  if (rest !== prose && !directRequest.test(rest)) return { kind: "none" };
  if (previousQuestion && newestFollowup.test(text.trim())) {
    const earlier = resolveCryptoLookup(previousQuestion, verified);
    if (earlier.kind === "lookup" && earlier.subject === "address") return { ...earlier, newestTransaction: true };
  }
  if (previousQuestion && networks.length === 1 && rest.trim().length <= 32 &&
      /^(?:(?:on|it[’']?s|use|na|no|en|em|sur)\s+)?(?:ethereum|ether|eth|base|arbitrum(?: one)?|optimism|op mainnet|solana|sol|bitcoin|btc|以太坊|比特币|比特幣)(?:\s+mainnet)?[\s.!?]*$/iu.test(rest.trim())) {
    const earlier = resolveCryptoLookup(previousQuestion, verified);
    if (earlier.kind === "clarify" && (earlier.reason === "choose-network" || earlier.reason === "choose-wallet")) {
      return resolveCryptoLookup(previousQuestion + "\non " + NETWORK_NAMES[networks[0]!], verified);
    }
  }
  const requestedNewest = latestTransaction && rest.split(/[.!?;。！？\n]+/u).some(part => {
    if (!newestTransactionRequest.test(part)) return false;
    const own = /\b(?:my|minha|meu|mi|ma|mein(?:e[rm]?)?)\b|我的|私の/iu.test(part);
    if (lookupRequest.test(part) && (own || specificWallet.test(part))) return true;
    return own && (newestFollowup.test(part.trim()) ||
      /^(?:what (?:did|was|happened)|why did|when (?:did|was)|how much|explain|describe|can you explain|o que|qu[eé] (?:pas[oó]|hizo)|que s’est-il pass[eé])\b/iu.test(part.trim()));
  });
  const requestedWallet = requestedNewest || directRequest.test(rest);
  const explicitLookup = requestedWallet || asksForDepositLookup.test(rest);
  // A verified address cannot establish whether an exchange credited its customer.
  if (!explicitLookup && exchangeAccount.test(rest) && depositOrCredit.test(rest))
    return { kind: "none" };
  if (unsupportedLink) return activity.test(rest) ? { kind: "clarify", reason: "need-explorer" } : { kind: "none" };
  if (!requestedWallet && (!specificWallet.test(rest) || !activity.test(rest))) return { kind: "none" };
  if (selfService.test(rest)) return { kind: "none" };
  if (!explicitLookup && !asksToReadActivity.test(rest) && !asksForActivityFact.test(rest)) return { kind: "none" };
  const misrouted = wrongNetwork.test(rest) || (networks.length > 1 && /\b(?:exchange|deposit|corretora|depósito)\b/iu.test(rest));
  if (misrouted && recoveryRequest.test(rest) && !lookupRequest.test(rest)) return { kind: "none" };
  if (otherNetwork.test(rest) || networks.length > 1 || (misrouted && !networks.length)) return { kind: "clarify", reason: "choose-network" };
  const matches = verified.filter(wallet => !networks.length || networks.includes(wallet.chain) || (evmNetwork && isCryptoEvmNetwork(wallet.chain)));
  if (!matches.length) return { kind: "clarify", reason: "need-address" };
  const addresses = new Set(matches.map(wallet => wallet.address));
  if (addresses.size > 1) return { kind: "clarify", reason: "choose-wallet", chains: [...new Set(matches.map(wallet => wallet.chain))] };
  const wallet = matches[0]!;
  const chain = evmNetwork ?? proofNetwork(matches);
  if (!chain) return { kind: "clarify", reason: "choose-network" };
  return { kind: "lookup", from: "verified", subject: "address", chain, value: wallet.address, ...(requestedNewest ? { newestTransaction: true as const } : {}) };
}
