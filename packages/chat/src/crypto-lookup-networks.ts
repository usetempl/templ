import type { CryptoNetwork } from "./crypto-help-links";
export * from "./crypto-explorer-networks";

const mentionedChain: Record<CryptoNetwork, RegExp> = {
  ethereum: /\b(?:ethereum|ether|eth)\b|以太坊/iu,
  base: /\b(?:basescan|base (?:mainnet|chain|network|l2)|(?:on|onto|via|na|no|en|em|sur|auf) base)\b|^base[.!?]?$/iu,
  arbitrum: /\b(?:arbitrum(?: one)?|arbiscan)\b/iu,
  "op-mainnet": /\b(?:optimism|op mainnet)\b/iu,
  bitcoin: /\b(?:bitcoin|btc|satoshis?)\b|比特币|比特幣/iu,
  solana: /\b(?:solana|sol)\b|索拉纳/iu,
};

export function mentionedCryptoNetworks(text: string): CryptoNetwork[] {
  const namesBase = /\bBase\b(?!\s+(?:fees?|layer|currency|asset)\b)/u.test(text) ||
    /\b(?:or|and|ou|o|y|et|oder|und) base\b/i.test(text);
  return (Object.keys(mentionedChain) as CryptoNetwork[]).filter(chain =>
    mentionedChain[chain].test(text.trim()) || (chain === "base" && namesBase));
}
