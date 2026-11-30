import { CRYPTO_LINKS, CRYPTO_PROVIDER_PAGES, cryptoSourceLink } from "@templ/chat/crypto-help-links";

export const CRYPTO_DESK = {
  name: "Crypto Help",
  logo: "/art/workspaces/crypto-network-morph.svg",
  stillLogo: "/art/workspaces/crypto-network-morph-still.svg",
} as const;

export function cryptoDeskName(strings?: ReadonlyMap<string, string>) {
  return strings?.get("Crypto Help Desk") ?? CRYPTO_DESK.name;
}

const reviewed = new Map([...CRYPTO_LINKS, ...Object.values(CRYPTO_PROVIDER_PAGES)].map(link => [link.url, link.label]));
export const cryptoDeskLink = (href: string) => reviewed.get(href);

export function cryptoDeskSources(sources: { title: string; url?: string }[], answer: string) {
  const seen = new Set<string>();
  const listed = answer.split("\n").filter(line => /^\s*(?:[-*+]\s+)?\[[^\]]+\]\(https:\/\/[^)]+\)\s*$/.test(line));
  return sources.flatMap(source => {
    const page = cryptoSourceLink(source.url);
    if (!page) return [];
    const { url, label: title } = page;
    if (seen.has(url) || listed.some(line => line.trimEnd().endsWith("(" + url + ")"))) return [];
    seen.add(url);
    return [{ title, url }];
  });
}
