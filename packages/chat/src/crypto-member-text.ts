import { cryptoExplorerNetwork } from "./crypto-explorer-networks";
import { findRecoveryPhrases, type SecretKind } from "./support-safety";
import { detectKeySecret, solanaSecretCandidates } from "./support-safety-hex";
import { solanaBytesAreKeypair } from "./support-secret-check";

export const CRYPTO_PRIVATE_VALUE = "[private value removed]";
type Range = { start: number; end: number; kind: SecretKind };
type CheckKeypair = (bytes: Uint8Array) => Promise<boolean>;
const keyLabel = /\b(?:private[-\s]*key|privkey|secret[-\s]*key|pk|seed|chave[-\s]+privada|clave[-\s]+privada|cl[ée][ -]priv[ée]e)\b/giu;
const receiptLabel = /(?:\btx(?:[\s_-]*(?:id|hash))?|\btransaction[\s_-]+(?:id|hash|signature)|\b(?:id|hash|signature)\s+(?:de\s+(?:la\s+)?transaction|da\s+transação|de\s+(?:la\s+)?transacción))(?:\s*\(txid\))?(?:\s+(?:is|was|est|es|é))?[\s:：=#"'(`]*$/iu;
const boundary = /[.!?;。！？\n]/u;

function receiptStart(text: string, start: number, end: number): number | undefined {
  const prefix = text.slice(Math.max(0, start - 120), start);
  const label = receiptLabel.exec(prefix);
  if (label) return start - prefix.length + label.index;
  const link = /(?:^|[\s(<])(?:https:\/\/)([a-z0-9.]+)\/tx\/$/i.exec(prefix);
  if (!link || !/^\/?(?:$|[\s)>\]]|[.,!](?:$|\s))/u.test(text.slice(end))) return;
  const network = cryptoExplorerNetwork(link[1]!.toLowerCase());
  const value = text.slice(start, end);
  if (network && (network === "bitcoin" ? /^[\da-f]{64}$/i.test(value)
    : network === "solana" ? /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value) : /^0x[\da-f]{64}$/i.test(value)))
    return start - link[0].trimStart().length;
}

function hasKeyLabel(text: string, start: number, end: number): boolean {
  const receipt = receiptStart(text, start, end);
  for (const before of text.slice(Math.max(0, start - 60), start).matchAll(keyLabel)) {
    const labelEnd = Math.max(0, start - 60) + before.index + before[0].length;
    if (start - labelEnd > 40) continue;
    if (receipt === undefined || !boundary.test(text.slice(labelEnd, receipt))) return true;
  }
  for (const after of text.slice(end, end + 60).matchAll(keyLabel)) {
    if (after.index > 40) continue;
    const gap = text.slice(end, end + after.index);
    // A new field can introduce a different value. “That was my private key” still concerns this one.
    const newField = /[\n;]\s*$/u.test(gap) && /^\s*[:=]/u.test(text.slice(end + after.index + after[0].length));
    if (receipt === undefined || !newField) return true;
  }
  return false;
}

function keyRanges(text: string, forDraft = false): Range[] {
  const ranges: Range[] = [];
  for (const item of text.matchAll(/(?<![A-Za-z0-9])(?:0x[\da-f]{64}|[\da-f]{64}|[xtyz]prv[1-9A-HJ-NP-Za-km-z]{100,}|[1-9A-HJ-NP-Za-km-z]{50,52})(?![A-Za-z0-9])/gi)) {
    const start = item.index, end = start + item[0].length;
    let kind: SecretKind | null = null;
    if (/^[xtyz]prv/.test(item[0])) kind = "extended-key";
    else if (/^(?:0x)?[\da-f]{64}$/i.test(item[0])) {
      if (hasKeyLabel(text, start, end) || (forDraft && receiptStart(text, start, end) === undefined)) kind = "labelled-hex";
    } else kind = detectKeySecret(item[0]);
    if (kind) ranges.push({ start, end, kind });
  }
  return ranges;
}

export function cryptoDraftWalletValuesAreSafe(text: string): boolean {
  return !solanaSecretCandidates(text).length && !findRecoveryPhrases(text).length && !keyRanges(text, true).length;
}

async function secretRanges(text: string, checkKeypair: CheckKeypair): Promise<Range[]> {
  const ranges = keyRanges(text);
  for (const candidate of solanaSecretCandidates(text))
    if (hasKeyLabel(text, candidate.start, candidate.end) || await checkKeypair(candidate.bytes).catch(() => true))
      ranges.push(candidate);
  return ranges;
}

export async function cryptoMemberSecret(text: string): Promise<SecretKind | undefined> {
  if (findRecoveryPhrases(text).length) return "phrase";
  return (await secretRanges(text, solanaBytesAreKeypair))[0]?.kind;
}

export async function redactCryptoMemberText(text: string, checkKeypair: CheckKeypair = solanaBytesAreKeypair): Promise<string> {
  const hidePhrases = (section: string) => {
    for (const range of findRecoveryPhrases(section).reverse())
      section = section.slice(0, range.start) + CRYPTO_PRIVATE_VALUE + section.slice(range.end);
    return section;
  };
  text = hidePhrases(text.replace(/[^:\n]+/g, hidePhrases));
  const ranges = await secretRanges(text, checkKeypair);
  if (!ranges.length) return text;
  let end = 0, result = "";
  for (const range of ranges.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (range.start >= end) result += text.slice(end, range.start) + CRYPTO_PRIVATE_VALUE;
    end = Math.max(end, range.end);
  }
  return result + text.slice(end);
}
