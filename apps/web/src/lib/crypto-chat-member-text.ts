import { findRecoveryPhrases } from "@templ/chat/support-safety";
import { detectKeySecret, solanaSecretCandidates } from "@templ/chat/support-safety-hex";
import { solanaBytesAreKeypair } from "./support-widget-solana-keypair";

const hidden = "[private value removed]";

export async function cryptoChatMemberText(text: string): Promise<string> {
  const redactPhrase = (line: string) => {
    for (const { start, end } of findRecoveryPhrases(line).reverse())
      line = line.slice(0, start) + hidden + line.slice(end);
    return line;
  };
  text = redactPhrase(text.replace(/[^:\n]+/g, redactPhrase));
  const remove: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/(?<![A-Za-z0-9])(?:0x[\da-f]{64}|[\da-f]{64}|[xtyz]prv[1-9A-HJ-NP-Za-km-z]{100,}|[1-9A-HJ-NP-Za-km-z]{50,52})(?![A-Za-z0-9])/gi)) {
    const start = match.index, end = start + match[0].length;
    const nearby = text.slice(Math.max(0, start - 52), end + 52);
    if (detectKeySecret(nearby) || /^[xtyz]prv/.test(match[0])) remove.push({ start, end });
  }
  for (const candidate of solanaSecretCandidates(text)) {
    const nearby = text.slice(Math.max(0, candidate.start - 52), candidate.end + 52);
    if (detectKeySecret(nearby) || await solanaBytesAreKeypair(candidate.bytes).catch(() => true))
      remove.push(candidate);
  }
  if (!remove.length) return text;
  let end = 0, result = "";
  for (const range of remove.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (range.start >= end) result += text.slice(end, range.start) + hidden;
    end = Math.max(end, range.end);
  }
  return result + text.slice(end);
}
