export function languageFeatures(text: string) {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  const features = new Set<string>();
  for (const word of words) {
    if (/^(?:bitcoin|btc|ethereum|eth|solana|sol|crypto|defi|walletconnect|metamask|coinbase|binance|usdc|usdt|pix|templ)$/u.test(word)) continue;
    features.add("=" + word);
    const letters = Array.from("^" + word + "$");
    for (let i = 2; i < letters.length; ++i) features.add(letters[i - 2] + letters[i - 1] + letters[i]);
  }
  return features;
}
