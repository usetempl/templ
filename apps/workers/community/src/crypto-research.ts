import { protocolDocs, reviewedArticles, type ReviewedResearchArticle } from "@templ/chat/crypto-help-links";
import { REDACTION_MARKERS } from "@templ/chat/support-safety";
import { CRYPTO_SUPPORT_WORKSPACE } from "./crypto-support";
import { fetchPage, type IngestDependencies } from "./knowledge-ingest";
import { safeFetch } from "./safe-fetch";
import { addSource, recordFetch } from "./support-knowledge-kb";
import {
  readMeta,
  sha256Hex,
  writeMeta,
  type KnowledgeDb,
} from "./support-knowledge-schema";

// A source is read only when the question names it. Wallets, gas, staking and
// rollups exist on many chains, so those words name no source.
const protocolDirectories: [RegExp, string][] = [
  [/\baave\b/i, "https://aave.com/sitemap.xml"],
  [/\buniswap\b/i, "https://developers.uniswap.org/llms.txt"],
  [/\bmorpho\b/i, "https://docs.morpho.org/llms.txt"],
];
const directories: [RegExp, string][] = [
  [
    /\b(bitcoin|btc|satoshis?|sats|lightning (?:network|invoices?|channels?))\b/i,
    "https://bitcoin.org/sitemap.xml",
  ],
  // "Vault.sol" is a Solidity file.
  [/\b(solana|spl)\b|(?<!\.)\bsol\b/i, "https://solana.com/llms.txt"],
  [/\barbitrum\b/i, "https://docs.arbitrum.io/llms.txt"],
  [/\b(optimism|op (?:mainnet|stack))\b/i, "https://docs.optimism.io/llms.txt"],
  // "base fee", "base layer" and "base chain" are also generic terms, so Base
  // needs one of its own names or "Base" written as the chain's name.
  [
    /\bbase(?:\.org|scan| mainnet| sepolia| testnet)\b/i,
    "https://docs.base.org/llms.txt",
  ],
  [
    /\bBase (?:[Cc]hain|[Nn]etwork|L2)\b|\b(?:[Oo]n|[Tt]o|[Ff]rom|[Oo]nto|[Ii]nto|[Vv]ia|[Ff]or|[Ww]ith) Base\b(?! [Ff]ees?\b| [Ll]ayer\b)/,
    "https://docs.base.org/llms.txt",
  ],
  [
    /\b(gnosis safe|safe multisig|safe smart account)\b/i,
    "https://docs.safe.global/llms.txt",
  ],
  // "a safe wallet" can be any wallet.
  [/\bSafe [Ww]allet\b/, "https://docs.safe.global/llms.txt"],
  [
    /\b(ethereum|ether|eth)\b/i,
    "https://ethereum.org/llms.txt",
  ],
];
const stop = new Set(
  "with does this that what which where when should would could need have from about can how for the and any are into more now latest current why you your get use".split(
    " ",
  ),
);
// Source names, generic chain words and the sources' shared page paths match
// across a whole index, so they never choose a page.
const generic = new Set(
  "bitcoin btc satoshi satoshis sats solana sol arbitrum optimism base aave uniswap morpho safe gnosis ethereum ether eth chain chains network networks blockchain mainnet crypto docs help".split(
    " ",
  ),
);

/** The question's topic words. Redaction markers are Templ's words, not the
 * visitor's. */
function topicTerms(question: string) {
  let text = question;
  for (const marker of Object.values(REDACTION_MARKERS))
    text = text.replaceAll(marker, " ");
  return [...new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter(
    (term) => !stop.has(term) && !generic.has(term),
  );
}

// Choosing or making a first wallet starts from the network's own wallet guide.
const newWallet =
  /\b(?:(?:create|make(?! sure)|set ?up|choose|pick)\b[^.?!\n]{0,24}\bwallets?|(?:new|which|best) (?:\w+ )?wallets?)\b/i;
const newWalletTranslated =
  /\b(?:(?:criar|crio|escolher|crear|creo|elegir|escoger)\b[^.?!\n]{0,24}\b(?:carteira|billetera|cartera|monedero)s?|(?:nova|nueva|melhor|mejor) (?:\w+ )?(?:carteira|billetera|cartera|monedero)s?|(?:qual|cual|que) (?:carteira|billetera|cartera|monedero)s?|(?:carteira|billetera|cartera|monedero) (?:nova|nueva))\b/;

// These first-party pages explain visitor terminology that does not appear in
// their titles. A guide is eligible only while its own index still lists it.
const supportGuides: Record<string, [RegExp, string, RegExp][]> = {
  "bitcoin.org": [
    [
      /\b(?:confirmations?|unconfirmed)\b/i,
      "/en/faq",
      /\b(?:confirmac(?:ao|oes|ion|iones)|(?:nao|no) confirmad[ao]s?|sin confirmar)\b/,
    ],
    [newWallet, "/en/choose-your-wallet", newWalletTranslated],
  ],
  "ethereum.org": [[newWallet, "/wallets/find-wallet", newWalletTranslated]],
  "solana.com": [[newWallet, "/learn/what-is-a-wallet", newWalletTranslated]],
  "aave.com": [
    [
      /\b(?:health factor|liquidat(?:ion|ions|ed))\b/i,
      "/help/borrowing/liquidations",
      /\bfac?tor de sa(?:ude|lud)\b/,
    ],
  ],
  "docs.optimism.io": [
    [
      /\b(?:transaction fees?|execution (?:fee|gas)|l1 data fee|operator fee|gas price)\b/i,
      "/op-stack/transactions/fees",
      /\b(?:taxas?|tarifas?|tasas?|comiss(?:ao|oes)|comision(?:es)?) (?:(?:de|da|do|del|la|uma|una|minha|mi|tem|tiene|parte|dados|datos) )*(?:l1|transac(?:ao|oes|cion|ciones))\b|^(?=.*\b(?:taxas?|tarifas?|tasas?|custos?|costos?)\b)(?=.*\b(?:execucao|ejecucion)\b)(?=.*\b(?:dados|datos)\b)/,
    ],
    [
      /\bwithdrawals?\b/i,
      "/op-stack/bridging/withdrawal-flow",
      /^(?=.*\b(?:saques?|retiradas?|retiros?)\b).*\b(?:prov(?:ar|a|o|e|ei|ou|ad[ao])|prob(?:ar\w*|e|o|ad[ao])|prueb[ao]|finali[zc]\w*)\b/,
    ],
  ],
};
const builders =
  /\b(?:op stack|operador(?:a|es|as)?|se(?:qu|cu)enciador(?:es)?|desenvolvedor(?:a|es|as)?|desarrollador(?:a|es|as)?|(?:minha|mi|nossa|nuestra) (?:propria |propia )?(?:chain|cadeia|cadena|rede|red|l2))\b/;

export function selectResearchPage(
  directory: string,
  index: string,
  question: string,
): string | undefined {
  const terms = topicTerms(question);
  // Past two topic words, one shared word is often incidental, so the page
  // must match two.
  const needed = terms.length > 2 ? 2 : 1;
  const base = new URL(directory);
  const plain = question
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
  // Third-party routes and Lightning have their own settlement rules. The
  // native-chain guide is insufficient evidence for those cases.
  const guides =
    /\b(?:lightning|fast bridge|third[- ]party bridge)\b/i.test(question) ||
    /\b(?:(?:ponte|puente|bridge) (?:rapid[ao]|de tercei?r[ao]s)|(?:saques?|retiros?|retiradas?) rapid[ao]s?)\b/.test(plain)
      ? []
      : (supportGuides[base.host] ?? []).filter(
          ([topic, , translated]) =>
            topic.test(question) ||
            (!builders.test(plain) && translated.test(plain)),
        );
  const guide = guides.length === 1 ? guides[0][1] : undefined;
  let best: string | undefined,
    bestScore = 0,
    tied = false;
  const links = index.matchAll(
    /\[([^\]\n]{1,160})\]\(([^)\s]{1,500})\)|<loc>\s*([^<\s]{1,500})\s*<\/loc>/gi,
  );
  for (const match of links) {
    let url: URL;
    try {
      url = new URL(match[2] ?? match[3], base);
    } catch {
      continue;
    }
    if (
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/[a-z0-9/_.%-]+$/i.test(url.pathname) ||
      /(?:audit|exploit|private-key|red-team|sitemap|llms|\/api\/|\.xml|\.json|\.txt)/i.test(
        url.pathname,
      )
    )
      continue;
    if (base.host === "aave.com" && !url.pathname.startsWith("/help/"))
      continue;
    // bitcoin.org prefixes every language. ethereum.org serves English at the
    // root and other languages under their codes.
    if (base.host === "bitcoin.org" && !url.pathname.startsWith("/en/"))
      continue;
    if (
      base.host === "ethereum.org" &&
      /^\/(?!en(?:\/|$))[a-z]{2}(?:-[a-z]{2,4})?(?:\/|$)/i.test(url.pathname)
    )
      continue;
    if (guide && url.pathname.replace(/(?:\.md|\/)$/, "") === guide) return url.href;
    // Sections written for operators and developers do not answer visitors.
    if (/\b(?:operators|developers)\b/i.test(url.pathname)) continue;
    const words = new Set(
      ((match[1] ?? "") + " " + url.pathname)
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g),
    );
    const score = terms.reduce((n, term) => n + Number(words.has(term)), 0);
    if (score > bestScore) {
      bestScore = score;
      best = url.href;
      tied = false;
    } else if (score === bestScore && url.href !== best) tied = true;
  }
  // Pages that match equally well leave the answer open, so none is chosen.
  return bestScore >= needed && !tied ? best : undefined;
}

function words(value: string) {
  return value.normalize("NFKC").toLowerCase().match(/[a-z0-9]+/g)?.join(" ") ?? "";
}

const namedDocs = protocolDocs.map((page: { name: string; aliases?: string[]; url: string }) => ({
  url: page.url,
  names: [page.name, ...(page.aliases ?? [])].map(name => " " + words(name) + " "),
}));

function protocolIn(question: string) {
  const text = " " + words(question) + " ";
  const matches = namedDocs.filter(page => page.names.some(name => text.includes(name)));
  if (matches.length > 1) return null;
  return matches[0]?.url;
}

export type { ReviewedResearchArticle };

export function reviewedResearchArticles(question: string): readonly ReviewedResearchArticle[] {
  if (protocolIn(question) === null) return [];
  const named = protocolDirectories.filter(([pattern]) => pattern.test(question));
  if (named.length !== 1) return [];
  if (named[0]![1] === "https://aave.com/sitemap.xml") return reviewedArticles.aave;
  if (named[0]![1] === "https://developers.uniswap.org/llms.txt") return reviewedArticles.uniswap;
  return [];
}

export function isReviewedResearchArticle(url: string) {
  return Object.values(reviewedArticles).some(articles => articles.some(article => article.url === url));
}

type CachedDirectory = { until: number; index: string };
const directoryCache = new WeakMap<KnowledgeDb, Map<string, CachedDirectory>>();

function reserveResearch(db: KnowledgeDb, now: number) {
  const hour = Math.floor(now / 3_600_000);
  const key = "crypto.research.hour";
  return db.transaction(() => {
    const stored = JSON.parse(readMeta(db, key) ?? "null") as {
      hour: number;
      count: number;
    } | null;
    const count = stored?.hour === hour ? stored.count : 0;
    if (count >= 20) return false;
    writeMeta(db, key, JSON.stringify({ hour, count: count + 1 }));
    return true;
  });
}

export async function researchCryptoDocs(
  db: KnowledgeDb,
  room: string,
  question: string,
  now: number,
  dependencies: IngestDependencies = {},
  selected?: ReviewedResearchArticle,
): Promise<string | undefined> {
  if (room !== "room:" + CRYPTO_SUPPORT_WORKSPACE) return;
  const protocol = protocolIn(question);
  if (protocol === null) return;
  const exists = (url: string) =>
    db.sql.exec("SELECT id FROM kb_sources WHERE url = ?", url).toArray().length > 0;
  if (selected && !reviewedResearchArticles(question).some(article => article.url === selected.url)) return;
  const namedGuide = protocolDirectories.find(([pattern]) => pattern.test(question))?.[1];
  const direct = selected?.url ?? (namedGuide ? undefined : protocol);
  const directory = namedGuide ?? directories.find(([pattern]) => pattern.test(question))?.[1];
  if (!direct && (!directory || !topicTerms(question).length)) return;
  let reserved = false;
  let url = direct;
  if (!url && directory) {
    let cache = directoryCache.get(db);
    if (!cache) {
      cache = new Map();
      directoryCache.set(db, cache);
    }
    const cached = cache.get(directory);
    let index: string;
    if (cached && cached.until > now) {
      index = cached.index;
    } else {
      reserved = reserveResearch(db, now);
      if (!reserved) return;
      const response = await safeFetch(directory, {
        maxBytes: 750_000, timeoutMs: 3500, maxRedirects: 1, sameHost: true, allowQuery: false,
      }, dependencies);
      index = response.status === 200 ? new TextDecoder().decode(response.body) : "";
      // Only fixed public directories enter memory. Visitor questions and results never form cache keys.
      if (response.status === 200 && response.body.length <= 100_000) {
        cache.set(directory, { until: now + 600_000, index });
      } else if ([403, 404, 429, 503].includes(response.status)) {
        cache.set(directory, { until: now + 60_000, index: "" });
      } else {
        cache.delete(directory);
      }
    }
    if (!index) return;
    url = selectResearchPage(directory, index, question);
  }
  if (!url) return;
  if (exists(url)) return url;
  if (!reserved && !reserveResearch(db, now)) return;
  const sourceUrl = url;
  const page = await fetchPage(url, null, dependencies, false, false, url === protocol || selected ? "exact" : true, isReviewedResearchArticle(url));
  if (page.kind !== "text") return;
  const sha256 = await sha256Hex(page.text);
  db.transaction(() => {
    if (exists(sourceUrl)) return;
    const source = addSource(db, { kind: "doc", url: sourceUrl }, now);
    recordFetch(db, source.id, { ...page, sha256 }, now);
  });
  return sourceUrl;
}
