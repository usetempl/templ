import type { CryptoLanguageCode } from "@templ/chat/crypto-languages";
import profiles from "./crypto-chat-language-profiles.json";
import { languageFeatures } from "./crypto-chat-language-features";

const languageCount = Object.keys(profiles).length;
let index: Map<string, CryptoLanguageCode[]> | undefined;

function featureIndex() {
  if (index) return index;
  const result = new Map<string, CryptoLanguageCode[]>();
  for (const [code, signature] of Object.entries(profiles)) {
    for (const key of signature.split(" ")) {
      const codes = result.get(key);
      if (codes) codes.push(code as CryptoLanguageCode);
      else result.set(key, [code as CryptoLanguageCode]);
    }
  }
  return index = result;
}

export function profileLanguage(text: string): CryptoLanguageCode | undefined {
  const index = featureIndex();
  const scores = new Map<CryptoLanguageCode, number>();
  let matches = 0;
  for (const feature of languageFeatures(text)) {
    const codes = index.get(feature);
    if (!codes) continue;
    ++matches;
    const weight = (feature.startsWith("=") ? 3 : 1) * Math.log2(1 + languageCount / codes.length);
    for (const code of codes) scores.set(code, (scores.get(code) ?? 0) + weight);
  }
  if (matches < 3) return;
  const [best, second] = [...scores].sort((a, b) => b[1] - a[1]);
  if (best && best[1] >= 24 && best[1] >= (second?.[1] ?? 0) * 1.65) return best[0];
}
