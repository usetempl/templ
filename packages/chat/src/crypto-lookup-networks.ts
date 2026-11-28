import type { CryptoNetwork } from "./crypto-help-links";

export const cryptoEvmChainIds = {
  ethereum: 1,
  base: 8453,
  arbitrum: 42161,
  "op-mainnet": 10,
} as const;

export type CryptoEvmNetwork = keyof typeof cryptoEvmChainIds;

export function cryptoEvmNetworkForId(id: number | undefined): CryptoEvmNetwork | undefined {
  return (Object.keys(cryptoEvmChainIds) as CryptoEvmNetwork[]).find(network => cryptoEvmChainIds[network] === id);
}

export function isCryptoEvmNetwork(chain: string): chain is CryptoEvmNetwork {
  return Object.prototype.hasOwnProperty.call(cryptoEvmChainIds, chain);
}

const explorers = {
  "etherscan.io": "ethereum",
  "www.etherscan.io": "ethereum",
  "eth.blockscout.com": "ethereum",
  "basescan.org": "base",
  "base.blockscout.com": "base",
  "arbiscan.io": "arbitrum",
  "arbitrum.blockscout.com": "arbitrum",
  "optimistic.etherscan.io": "op-mainnet",
  "optimism.blockscout.com": "op-mainnet",
  "explorer.optimism.io": "op-mainnet",
  "mempool.space": "bitcoin",
  "blockstream.info": "bitcoin",
  "explorer.solana.com": "solana",
  "solscan.io": "solana",
} as const satisfies Record<string, CryptoNetwork>;

export function cryptoExplorerNetwork(host: string): CryptoNetwork | undefined {
  return Object.prototype.hasOwnProperty.call(explorers, host) ? explorers[host as keyof typeof explorers] : undefined;
}
