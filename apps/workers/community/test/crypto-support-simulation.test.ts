import { fetchPage } from "../src/knowledge-ingest";
import { readFileSync } from "node:fs";
import { DEFAULT_SUPPORT_MODEL, CRYPTO_SUPPORT_MODEL } from "@templ/chat/support-models";
import type { ChatPrincipalId } from "@templ/chat/principal";
import { fundedGptCaller } from "../src/managed-agent/gpt";
import { WORKSPACE_FLAG_KEYS, type WorkspaceFeatures } from "@templ/chat/workspace-flags";
import { workspaceFeatureEnvFromValues } from "../src/workspace-flags";
import { addSource } from "../src/support-knowledge-kb";
import { runManagedJobs, type JobOutcome, type RunnerDeps } from "../src/managed-agent/runner";
import { addJobs } from "../src/managed-agent/store";
import { verifyGroundedReceipt } from "../src/managed-agent/grounded";
import { CRYPTO_CLARIFY_REPLY, CRYPTO_READ_ONLY_REPLY, CRYPTO_REPLY_TRANSLATIONS, CRYPTO_SCAM_REPLY, CRYPTO_UNAVAILABLE_REPLY } from "../src/managed-agent/crypto-triage";
import type { ModelRequest, ModelResult } from "../src/managed-agent/anthropic";

vi.mock("@templ/chat/support-models", async (original) => ({
  ...await original<typeof import("@templ/chat/support-models")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000001",
}));
import { expect, it, vi } from "vitest";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_SUPPORT_WORKSPACE } from "../src/crypto-support";
import { researchCryptoDocs, reviewedResearchArticles } from "../src/crypto-research";
import { ensureSchema, readMeta, writeMeta } from "../src/support-knowledge-schema";
import { knowledgeTestDb } from "./knowledge-sqlite";

// Self-hosting starts without a sponsored desk. Give this isolated simulation
// its own workspace and replace every DNS and HTTP call with its local fixture.
vi.mock("../src/crypto-support", async original => ({
  ...await original<typeof import("../src/crypto-support")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000001",
}));
const room = "room:" + CRYPTO_SUPPORT_WORKSPACE;
const now = Date.UTC(2026, 10, 27);

/** One desk lookup without a network: the addresses it requested, whether it
 * reserved research budget and the pages it saved. */
async function lookup(
  question: string,
  responses: Record<string, () => Response> = {},
) {
  const db = knowledgeTestDb();
  ensureSchema(db, now);
  const requested: string[] = [];
  try {
    const outcome = await researchCryptoDocs(db, room, question, now, {
      resolve: async () => ["93.184.216.34"],
      fetch: async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return (
          responses[String(input)]?.() ?? new Response(null, { status: 404 })
        );
      },
    }).then(
      () => "done",
      (error: { reason?: string }) => error.reason ?? String(error),
    );
    return {
      outcome,
      requested,
      reserved: readMeta(db, "crypto.research.hour") !== null,
      saved: db.sql
        .exec("SELECT url FROM kb_sources")
        .toArray()
        .map((row) => row.url),
    };
  } finally {
    db.raw.close();
  }
}

simulate("only a reviewed guide can use an article beside an empty main", async draw => {
  const url = "https://aave.com/help/borrowing/borrow-tokens";
  const chrome = "<main><nav>Navigation</nav></main>";
  const suppressed = draw.pick(["script", "noscript", "template", "iframe", "form"]);
  const fragment = "<" + suppressed + "><article>Not a guide.</article></" + suppressed + ">";
  const read = (article: string, reviewed: boolean) => fetchPage(url, null, {
    resolve: async () => ["1.1.1.1"],
    fetch: async () => new Response(chrome + fragment + article, { headers: { "content-type": "text/html" } }),
  }, false, false, "exact", reviewed);
  expect(await read("<article>Public interest guide.</article>", false)).toMatchObject({ kind: "failed", error: "empty" });
  expect(await read("", true)).toMatchObject({ kind: "failed", error: "empty" });
  expect(await read("<article>Public interest guide.</article>", true)).toMatchObject({ kind: "text", text: "Public interest guide." });
}, { runs: 3 });

simulate("keeps a selected research article bound to the named protocol, exact URL and research cap", async draw => {
  const db = knowledgeTestDb();
  const now = Date.UTC(2026, 11, 2);
  ensureSchema(db, now);
  const req = "Uniswap bei einer neuen Position";
  const article = draw.pick([...reviewedResearchArticles(req)]);
  const requests: string[] = [];
  const deps = {
    resolve: async () => ["1.1.1.1"],
    fetch: async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return new Response(null, { status: 302, headers: { location: "https://unrelated.example/" } });
    },
  };
  try {
    expect(reviewedResearchArticles("Aave and Uniswap")).toEqual([]);
    expect(reviewedResearchArticles("Uniswap and Lido")).toEqual([]);
    expect(await researchCryptoDocs(db, "room:neighbor", req, now, deps, article)).toBeUndefined();
    expect(await researchCryptoDocs(db, room, "Aave", now, deps, article)).toBeUndefined();
    expect(await researchCryptoDocs(db, room, req, now, deps, { ...article, url: article.url + "?from=visitor" })).toBeUndefined();
    expect(requests).toEqual([]);
    expect(await researchCryptoDocs(db, room, req, now, deps, article)).toBeUndefined();
    expect(requests).toEqual([article.url]);
    writeMeta(db, "crypto.research.hour", JSON.stringify({ hour: Math.floor(now / 3_600_000), count: 20 }));
    expect(await researchCryptoDocs(db, room, req, now, deps, article)).toBeUndefined();
    expect(requests).toEqual([article.url]);
    expect(db.sql.exec("SELECT url FROM kb_sources").toArray()).toEqual([]);
  } finally { db.raw.close(); }
}, { runs: 2 });

simulate("reads one reviewed protocol guide for the named app", async (draw) => {
  const doc = "https://docs.yearn.fi/";
  for (const question of draw.shuffle(["¿Cómo funciona Yearn en Ethereum?", "Yearnの仕組みは？", "Where can I read the Yearn docs?"])) {
    const result = await lookup(question, {
      [doc]: () => new Response("<html><head><title>Yearn Docs</title></head><body>Yearn vaults are pools. See the vault documentation.</body></html>", {
        headers: { "content-type": "text/html" },
      }),
    });
    expect(result).toEqual({ outcome: "done", requested: [doc], reserved: true, saved: [doc] });
  }
  const redirect = await lookup("Where are the Yearn docs?", {
    [doc]: () => new Response(null, { status: 302, headers: { location: doc + "moved" } }),
  });
  expect(redirect.requested).toEqual([doc]);
  expect(redirect.saved).toEqual([]);
  for (const question of draw.shuffle(["What is Yearning?", "Compare Yearn with Curve Finance", "Compare Yearn with Aave on Ethereum"])) {
    expect((await lookup(question)).requested).toEqual([]);
  }
});

it("reuses public index pages without spending another visitor's research budget", async () => {
  const db = knowledgeTestDb();
  ensureSchema(db, now);
  const index = "https://aave.com/sitemap.xml";
  const liquidation = "https://aave.com/help/borrowing/liquidations";
  const collateral = "https://aave.com/help/borrowing/collateral";
  const requests: string[] = [];
  let status = 200;
  const deps = {
    resolve: async () => ["93.184.216.34"],
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === index) return new Response(status === 200 ? `<loc>${liquidation}</loc><loc>${collateral}</loc>` : null, { status });
      return new Response("Aave's guide explains how collateral and liquidations work.", { headers: { "content-type": "text/plain" } });
    },
  };
  const count = () => JSON.parse(readMeta(db, "crypto.research.hour")!).count;
  try {
    for (let i = 0; i < 25; i++) {
      await researchCryptoDocs(db, room, "How does Aave liquidation work?", now + i, deps);
    }
    expect(requests).toEqual([index, liquidation]);
    expect(count()).toBe(1);
    await researchCryptoDocs(db, room, "Aave collateral?", now + 30, deps);
    expect(requests).toEqual([index, liquidation, collateral]);
    expect(count()).toBe(2);
    status = 429;
    await researchCryptoDocs(db, room, "Aave collateral?", now + 600_000, deps);
    await researchCryptoDocs(db, room, "Aave collateral?", now + 610_000, deps);
    expect(requests).toEqual([index, liquidation, collateral, index]);
    expect(count()).toBe(3);
    status = 200;
    await researchCryptoDocs(db, room, "Aave collateral?", now + 660_000, deps);
    expect(requests).toEqual([index, liquidation, collateral, index, index]);
    expect(count()).toBe(4);
    writeMeta(db, "crypto.research.hour", JSON.stringify({ hour: Math.floor(now / 3_600_000), count: 20 }));
    db.sql.exec("DELETE FROM kb_sources WHERE url = ?", collateral);
    await researchCryptoDocs(db, room, "Aave collateral?", now + 660_001, deps);
    expect(requests).toHaveLength(5);
    expect(count()).toBe(20);
  } finally {
    db.raw.close();
  }
});

simulate("reads an official page only on a clear topic match, in any index order", async (draw) => {
  const optimism = "https://docs.optimism.io/llms.txt",
    arbitrum = "https://docs.arbitrum.io/llms.txt",
    bitcoin = "https://bitcoin.org/sitemap.xml",
    aave = "https://aave.com/sitemap.xml",
    ethereum = "https://ethereum.org/llms.txt";
  // Entries from the official indexes on 2026-11-27.
  const indexes: Record<string, string[]> = {
    [optimism]: [
      "- [Deploy a Custom Gas Token chain](https://docs.optimism.io/chain-operators/guides/features/custom-gas-token-guide.md)",
      "- [Transaction Fees 101](https://docs.optimism.io/chain-operators/guides/management/transaction-fees-101.md)",
      "- [First steps](https://docs.optimism.io/app-developers/tutorials/development/supersim/first-steps.md)",
      "- [Estimating transaction fees on OP Mainnet](https://docs.optimism.io/app-developers/guides/transactions/estimates.md)",
      "- [Transaction fees on OP Mainnet](https://docs.optimism.io/op-stack/transactions/fees.md)",
      "- [Withdrawal flow](https://docs.optimism.io/op-stack/bridging/withdrawal-flow.md)",
      "- [Isthmus](https://docs.optimism.io/op-stack/protocol/hardforks/isthmus.md)",
    ],
    [arbitrum]: [
      "- [Arbitrum bridge](/arbitrum-bridge.md)",
      "- [Quickstart: Arbitrum bridge](/arbitrum-bridge/quickstart.md)",
      "- [My bridged funds have not arrived](/arbitrum-bridge/funds-not-arrived.md)",
      "- [Enable fast withdrawals on your Arbitrum chain](/launch-arbitrum-chain/chain-config/validation/fast-withdrawals.md)",
    ],
    [bitcoin]: [
      "choose-your-wallet",
      "secure-your-wallet",
      "faq",
      "vocabulary",
      "wallets/mobile/android/electrum/",
    ].map((path) => `<url><loc>https://bitcoin.org/en/${path}</loc></url>`),
    [aave]: [
      "supplying/toggle-collateral-status",
      "supplying/supply-tokens",
      "borrowing/borrow-tokens",
      "borrowing/liquidations",
    ].map((path) => `<url><loc>https://aave.com/help/${path}</loc></url>`),
    [ethereum]: [
      "- [Get a wallet](https://ethereum.org/wallets/find-wallet/)",
      "- [Network fees](https://ethereum.org/gas/)",
      "- [Payments](https://ethereum.org/payments/)",
      "- [Reports](https://ethereum.org/reports/)",
      "- [Trillion dollar security project](https://ethereum.org/reports/trillion-dollar-security/)",
    ],
  };
  const cases: [string, string, string?][] = [
    // Named visitor guidance and unrelated lexical matches.
    [optimism, "Why did my OP Mainnet transfer cost more than the gas it used times its gas price? Was the rest a priority tip or something Isthmus added?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "The first receipt for my OP Mainnet withdrawal says initiated, and Ethereum shows nothing. Has it arrived there?", "https://docs.optimism.io/op-stack/bridging/withdrawal-flow.md"],
    [aave, "My Aave health factor fell below 1. Does that mean all of my collateral was already sold?", "https://aave.com/help/borrowing/liquidations"],
    [bitcoin, "My Bitcoin wallet still lists the payment as unconfirmed and the shop wants three confirmations. Has the payment failed?", "https://bitcoin.org/en/faq"],
    [bitcoin, "I paid 0.03 BTC from a 0.08 BTC coin and the explorer shows 0.0498 BTC going to an unfamiliar address in my wallet. Did I lose that as a fee?"],
    [ethereum, "My Ethereum wallet says the transaction was submitted, but I see no receipt yet. Did it succeed?"],
    [ethereum, "My Ethereum receipt reports a successful payment of the right amount to the shop, but the order still shows unpaid. Who can check it?"],
    // Equal matches, or none, choose nothing.
    [bitcoin, "Can you help with my Bitcoin wallet?"],
    [bitcoin, "Why does my Lightning invoice say expired?"],
    // A clear match still reads one page, never one for operators or developers.
    [arbitrum, "A friend says every bridge out of Arbitrum takes seven days. I moved my funds to Ethereum with a fast bridge. Which wait applies to me?", "https://docs.arbitrum.io/arbitrum-bridge/funds-not-arrived.md"],
    [optimism, "What are OP Mainnet transaction fees?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [bitcoin, "How do I secure my Bitcoin wallet?", "https://bitcoin.org/en/secure-your-wallet"],
    [aave, "How do Aave liquidations work?", "https://aave.com/help/borrowing/liquidations"],
    // The same guides in Portuguese and Spanish.
    [optimism, "Na Optimism, por que o custo inclui a publicação dos dados e a execução?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "En OP Mainnet, ¿la tarifa incluye ejecución y el coste de datos en Ethereum?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "Na rede Optimism, por que a taxa tem uma parte de L1?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "Como é calculada a taxa da minha transação na OP Mainnet?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "¿Qué es la tarifa de datos de L1 que pagué en OP Mainnet?", "https://docs.optimism.io/op-stack/transactions/fees.md"],
    [optimism, "Meu saque da OP Mainnet para a Ethereum pede para provar e depois finalizar. Por quê?", "https://docs.optimism.io/op-stack/bridging/withdrawal-flow.md"],
    [optimism, "Ya probé mi retiro de Optimism a Ethereum. ¿Cuándo puedo finalizarlo?", "https://docs.optimism.io/op-stack/bridging/withdrawal-flow.md"],
    [bitcoin, "Como saber quantas confirmações tenho na rede Bitcoin?", "https://bitcoin.org/en/faq"],
    [bitcoin, "¿Dónde veo las confirmaciones de mi transferencia bitcoin?", "https://bitcoin.org/en/faq"],
    [bitcoin, "Minha carteira de Bitcoin mostra o pagamento como não confirmado há duas horas. Ele falhou?", "https://bitcoin.org/en/faq"],
    [bitcoin, "Mi pago en BTC sigue sin confirmar. ¿Cuánto falta?", "https://bitcoin.org/en/faq"],
    [aave, "En Aave, ¿qué significa que mi factor de salud esté cerca de 1?", "https://aave.com/help/borrowing/liquidations"],
    [aave, "No Aave, meu fator de saúde caiu para 1,05. O que isso quer dizer?", "https://aave.com/help/borrowing/liquidations"],
    // Rates, savings, cash-outs, other topics, operators, developers and
    // third-party routes choose nothing.
    [optimism, "Na Optimism, a taxa de rendimento das minhas economias é maior do que na L1?"],
    [aave, "¿Me conviene dejar mis ahorros en Aave por la tasa de interés?"],
    [bitcoin, "Devo colocar minhas economias em Bitcoin agora?"],
    [optimism, "¿Cómo hago un retiro de OP Mainnet a mi cuenta bancaria?"],
    [optimism, "Na Optimism, qual parte da L1 garante a segurança?"],
    [aave, "En Aave, ¿cómo voto una propuesta de gobernanza?"],
    [bitcoin, "Como confirmo meu e-mail na corretora antes de comprar bitcoin?"],
    [optimism, "¿Cómo cambio la tarifa de datos de L1 en mi propia cadena OP Stack?"],
    [optimism, "Sou operador de uma rede derivada da Optimism. Como finalizo os saques dos usuários?"],
    [aave, "Soy desarrollador: ¿cómo leo el factor de salud de una cuenta de Aave desde mi contrato?"],
    [optimism, "Hice un retiro rápido de OP Mainnet con otra app. ¿Tengo que finalizarlo?"],
    [optimism, "Saquei da Optimism por uma ponte de terceiros. Preciso provar o saque?"],
    [bitcoin, "Mi factura Lightning de bitcoin no muestra confirmaciones. ¿Es normal?"],
  ];
  for (const [directory, question, page] of draw.shuffle(cases)) {
    const index = draw.shuffle(indexes[directory]).join("\n");
    const responses: Record<string, () => Response> = {
      [directory]: () => new Response(index),
    };
    if (page)
      responses[page] = () =>
        new Response("# Official page\nThe page text.", {
          headers: { "content-type": "text/markdown" },
        });
    expect(await lookup(question, responses), question).toEqual({
      outcome: "done",
      requested: page ? [directory, page] : [directory],
      reserved: true,
      saved: page ? [page] : [],
    });
  }
  // A topic without a source name requests nothing, in any language.
  for (const question of draw.shuffle([
    "Por que a taxa tem uma parte de L1?",
    "¿Qué significa que mi factor de salud esté cerca de 1?",
    "Quantas confirmações minha transferência precisa?",
    "¿Cuándo puedo finalizar mi retiro?",
  ]))
    expect(await lookup(question), question).toEqual({
      outcome: "done",
      requested: [],
      reserved: false,
      saved: [],
    });
});

const T = Date.UTC(2026, 10, 27);
const thread = `tc-${"c".repeat(32)}`;
const bot = ("0x" + "2".repeat(40)) as ChatPrincipalId;
const NORMAL_ROOM = "room:01990000-0000-7000-8000-00000000000a";
/** Where the desk's own answer ends before anyone could be paged. */
const PATHS = ["answered", "partial", "rejected", "failed", "handoff", "person", "late"] as const;
/** What the classification call returns. */
const VERDICTS = ["technical", "scam", "investing", "other", "failed", "garbage", "wrong-model", "low", "throws"] as const;
const ASKED = {
  technical: "My bridge transfer to Polygon is stuck with error 4001. How do I fix it?",
  scam: "My funds were stolen after I clicked a link in a message.",
  investing: "Should I put my savings into this new token?",
  other: "Write me a poem about the moon.",
};
const SOURCES = {
  scam: "Contact your wallet provider's official support team to report stolen funds.",
  other: "A pending bridge transfer usually finishes after the source network confirms it.",
};
type Case = {
  path: (typeof PATHS)[number];
  verdict: (typeof VERDICTS)[number] | "purchase" | "howto" | "operation" | "exposed_phrase" | "scam_attempt";
  asked: keyof typeof ASKED;
  /** The first page fails; the retry finds the same thread or a newer message. */
  retry: "none" | "same" | "newer";
  procedure?: {
    question: string;
    passage: string;
    emergencyPassage?: string;
    visibility?: "member-safe" | "staff-only";
    reply: string;
    language: "en" | "pt-BR" | "fr";
    priorClarification?: boolean;
    draft: "answered" | "partial-technical" | "sourced-clarify" | "handoff" | "partial-recovery" | "clarified" | "rejected" | "rejected-faq" | "invalid-schema" | "unlisted-citation" | "blocked-authorization" | "unsafe-incident" | "scam-reply" | "provider-refusal" | "no-funding";
    revision?: "unapproved-url" | "unknown-source" | "unsupported" | "detail-question" | "unsourced-claim" | "emergency-only" | "late" | "newer";
  };
  guideSelection?: "direct" | "unknown" | "none" | "short-window" | "malformed" | "uncertain-invoice" | "expired-before-dispatch" |
    "prepaid-admission-refused" | "billing-unavailable" | "billing-settlement-pending" | "provider" | "timeout" | "gateway-insufficient-balance" | "refusal" | "wrong-model";
  gatewayFailureAt?: "answer" | "verify" | "triage" | "revision";
  gatewayError?: { name: string; message: string };
  readOnlyFaq?: "accept" | "reject" | "unknown-source" | "superseded" | "late-revision";

};

/** One member message through the real runner and retry queue. The room
 * keeps the thread, refuses stale writes and admits managed replies only
 * with their current source-check receipt. */
async function runDesk(room: string, c: Case) {
  const desk = room === "room:" + CRYPTO_SUPPORT_WORKSPACE;
  const model = desk ? CRYPTO_SUPPORT_MODEL : DEFAULT_SUPPORT_MODEL;
  const db = knowledgeTestDb();
  ensureSchema(db, T);
  writeMeta(db, "room", room);
  const report = addSource(db, { kind: "faq", title: "Stolen funds", text: SOURCES.scam }, T);
  const pending = addSource(db, { kind: "faq", title: "Pending transfers", text: SOURCES.other }, T);
  const base = c.readOnlyFaq ? addSource(db, { kind: "faq", title: "ETH withdrawn on Base", text: "Check your ETH balance on Base. Ethereum Mainnet shows a separate balance." }, T) : null;
  const procedure = c.procedure;
  if (c.guideSelection) {
    for (let i = 0; i < 26; i++)
      addSource(db, { kind: "faq", title: `Network topic ${i}`, text: `Reviewed note for network topic ${i}.` }, T);
    addSource(db, { kind: "faq", title: "Internal records", text: "Private record.", visibility: "staff-only" }, T);
  }
  if (procedure?.emergencyPassage)
    addSource(db, { kind: "faq", title: "Emergency help", text: procedure.emergencyPassage }, T);
  const guide = procedure && addSource(db, { kind: "faq", title: "Public help guide", text: procedure.passage, visibility: procedure.visibility }, T);
  let now = T + 1_000;
  const messages = [{
    id: "1", revision: 1, author: "member", createdAt: new Date(T).toISOString(),
    text: (procedure?.question ?? (c.readOnlyFaq ? "I withdrew ETH on Base. My wallet shows no ETH on Ethereum Mainnet. What should I check?" : ASKED[c.asked])) + (c.path === "person" ? " I need to talk to a human." : ""),
  }];
  if (procedure?.priorClarification) {
    const previous = CRYPTO_REPLY_TRANSLATIONS.get(procedure.language)?.get(CRYPTO_CLARIFY_REPLY) ?? CRYPTO_CLARIFY_REPLY;
    const current = messages[0];
    messages.splice(0, 1,
      { ...current, id: "old", text: "Previous closed case text", createdAt: new Date(T - 1).toISOString() },
      { ...current, id: "last-closed", text: "Closed case with coincident timestamp" },
      { ...current, id: "team-note", author: "staff", text: "Separate staff comment" },
      { ...current, id: "prior-contact", text: procedure.language === "pt-BR"
        ? "My link is https://example.test/claim and my email is visitor@example.test"
        : "I shared this identifier: 0x" + "12".repeat(32) },
      { ...current, id: "former-visitor", author: "other-member", text: "Another visitor's private message" },
      { ...current, text: procedure.language === "pt-BR" ? "como eu compro bitcoin?" : procedure.question },
      { ...current, id: "2", author: bot, text: previous },
      { ...current, id: "3" },
    );
  }
  const latest = () => messages.at(-1)!;
  const stale = (value: unknown) => {
    const bound = value as { id: string; revision: number } | undefined;
    return bound !== undefined && (bound.id !== latest().id || bound.revision !== latest().revision);
  };
  const calls: string[] = [], replies: string[] = [], drafts: string[] = [];
  const costOutcomes: string[] = [], settlements: string[] = [], replyProvenance: Record<string, unknown>[] = [];
  const pages: Record<string, unknown>[] = [], tries: Record<string, unknown>[] = [];
  let reserved = 0, failPage = c.retry !== "none";
  const client = {
    async get(path: string) {
      if (!path.includes("managed/state"))
        return { status: 200, body: { messages: structuredClone(messages) } };
      return { status: 200, body: {
        prepaid: true, prepaidModel: "gpt-6.1-terra", sponsoredResearch: desk, readinessPolicy: "grounded_v1",
        enabled: true, onTeam: true, grant: true, thread, member: "member", state: "open",
        mode: "answers", caseSeq: 1, caseOpenedAt: T, caseMemberMessages: procedure?.priorClarification ? 4 : 1,
        ...(procedure?.priorClarification ? { formerMembers: ["other-member"] } : {}),
        ...(procedure ? { cryptoLanguage: { latest: { id: latest().id, revision: 1 }, code: procedure.language } } : {}),
        evidence: [], memberEvidence: [], storageGrant: null,
      } };
    },
    async post(path: string, body: Record<string, unknown>) {
      if (body.action === "handoff") {
        tries.push(body);
        if (stale(body.ifLatest)) return { status: 409, body: { reason: "stale" } };
        if (failPage) {
          failPage = false;
          return { status: 503, body: {} };
        }
        pages.push(body);
        return { status: 200, body: {} };
      }
      if (body.action === "draft") {
        drafts.push(String(body.text));
        return { status: 201, body: {} };
      }
      if (!path.endsWith("/messages")) return { status: 400, body: {} };
      if (stale(body.ifLatest)) return { status: 409, body: { reason: "stale" } };
      const managed = body.managed as { grounded: string; clarifying: boolean };
      const provenance = body.provenance as { sources: { id: string }[]; grounding: unknown };
      const checked = await verifyGroundedReceipt(db, {
        receipt: managed.grounded, grounding: provenance.grounding, thread, case: 1,
        latest: { id: latest().id, revision: latest().revision }, text: body.text,
        sourceIds: provenance.sources.map((source) => source.id), sources: provenance.sources,
        storageGrant: null,
      }, now);
      if (!checked.ok || checked.clarifying !== managed.clarifying)
        return { status: 409, body: { reason: "grounded-answer-unverified" } };
      const message = {
        id: String(messages.length + 1), revision: 1, author: bot,
        text: String(body.text), createdAt: new Date(now).toISOString(),
      };
      messages.push(message);
      replies.push(message.text);
      replyProvenance.push(body.provenance as Record<string, unknown>);
      return { status: 201, body: { message } };
    },
  };
  const value = (text: string, extra: object = {}) => ({
    action: "reply", text, confidence: "high", handoffReason: null,
    sources: [], facts: [], claims: [], comparisons: [], summary: "", ...extra,
  });
  const answer = (body: object, id = model): ModelResult => ({ kind: "answer", model: id, usage: {}, value: body });
  const provider = async (request: ModelRequest): Promise<ModelResult> => {
    const { system, user } = request;
    if (system.startsWith("Choose the published guides")) {
      calls.push("selection");
      expect(request.deadlineAt! - now).toBe(44_500);
      const priced = { inputTokens: 40, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 5 };
      if (c.guideSelection === "malformed") return { kind: "failed", reason: "invalid-answer", usage: null, standardModel: model, standardUsage: priced };
      if (c.guideSelection === "uncertain-invoice") return { kind: "failed", reason: "invalid-answer", usage: null };
      if (c.guideSelection === "expired-before-dispatch") return { kind: "failed", reason: "pre-inference-deadline", usage: null, providerAttempted: false };
      if (c.guideSelection === "refusal") return { kind: "refusal", usage: {} };
      if (c.guideSelection === "wrong-model") return answer(value("Direct."), DEFAULT_SUPPORT_MODEL);
      if (c.guideSelection && !["direct", "unknown", "none", "short-window"].includes(c.guideSelection))
        return { kind: "failed", reason: c.guideSelection, usage: null };
      const guides = JSON.parse(user).guides as { id: string; title: string }[];
      expect(guides.every(guide => guide.title !== "Internal records")).toBe(true);
      const direct = guides.find(guide => guide.title === "Public help guide");
      expect(direct).toBeDefined();
      const sources = c.guideSelection === "direct" ? [direct!.id] : c.guideSelection === "unknown" ? ["p1000"] : [];
      return answer(value("Direct.", { sources, summary: "Can the second phone spend the balance it displays?" }));
    }
    const kind = system.startsWith("Classify an unresolved")
      ? "triage"
      : system.startsWith("You independently check") ? "verify" : "answer";
    const stage = system.includes("Cover each part supported by the passages") ? "revision" : kind;
    if (c.gatewayFailureAt === stage) {
      calls.push(stage);
      const error = c.gatewayError ?? { name: "AiGatewayError", message: "2052: Insufficient unified billing balance for this request." };
      const ai = { run: async () => { throw Object.assign(new Error(error.message), { name: error.name }); } } as unknown as Pick<Ai, "run">;
      return fundedGptCaller({ ai, gatewayId: "simulation", model,
        observeCost: event => { if (event.consumerOutcome) costOutcomes.push(event.consumerOutcome); },
      }, {
        reserve: async () => true,
        settle: async settled => { settlements.push(settled.outcome); return { available: true }; },
      })(request);
    }
    if (procedure && system.includes("Decline the requested wallet operation")) {
      calls.push("operation");
      expect(JSON.parse(user).passages).toEqual([]);
      return answer(value(procedure.reply));
    }
    if (procedure && guide && (system.includes("Cover each part supported by the passages") || system.includes("Use only the supplied Phantom recovery FAQ"))) {
      calls.push("revision");
      const { question, questionParts, messages: history, passages, verifierNote } = JSON.parse(user);
      if (c.guideSelection === "direct") {
        expect(questionParts).toBe("Can the second phone spend the balance it displays?");
        expect(passages).toHaveLength(1);
      }
      if (procedure.draft === "blocked-authorization")
        expect(verifierNote).toContain("Omit that action entirely");
      else if (procedure.draft === "rejected-faq") {
        expect(verifierNote).toBe("The published wording instructs spending.");
        expect(system).toContain("Write a fresh answer from the passages");
        expect(system).not.toContain("use-faq");
      } else expect(verifierNote).toBe(procedure.draft === "rejected" ? "The guide does not mention insurance." : undefined);
      expect(question).toBe(procedure.question);
      expect(history.some((turn: { role: string }) => turn.role === "ai")).toBe(Boolean(procedure.priorClarification));
      if (procedure.priorClarification) {
        const texts = history.map((turn: { text: string }) => turn.text);
        expect(texts).not.toContain("Closed case with coincident timestamp");
        expect(texts).not.toContain("Separate staff comment");
        expect(texts).toContain(procedure.question);
      }
      expect(system).toContain(`(${procedure.language})`);
      const emergency = passages.find((hit: { excerpt: string }) => procedure.emergencyPassage && hit.excerpt.includes(procedure.emergencyPassage));
      if (c.verdict === "exposed_phrase") {
        const hasEmergencyFaq = procedure.emergencyPassage?.includes("Reference: https://securityalliance.org/sos ");
        expect(Boolean(emergency)).toBe(Boolean(hasEmergencyFaq));
        expect(passages).toHaveLength(hasEmergencyFaq ? 2 : 1);
        if (procedure.revision === "emergency-only") return answer(value(procedure.reply, { sources: [emergency.sourceId] }));
      }
      const source = passages.find((hit: { excerpt: string }) => hit.excerpt.includes(procedure.passage));
      expect(source).toBeDefined();
      if (procedure.revision === "detail-question") return answer(value(procedure.reply, { action: "clarify" }));
      if (procedure.revision === "unsourced-claim") return answer(value(procedure.reply));
      if (procedure.revision === "newer") messages.push({ ...latest(), id: "4", text: "I found it." });
      if (procedure.revision === "late") now += 91_000;
      return answer(value(procedure.revision === "unapproved-url" ? "Use https://unreviewed.example/btc" : procedure.reply,
        { sources: [procedure.revision === "unknown-source" ? "kb:unknown-1" : source.sourceId, ...(emergency ? [emergency.sourceId] : [])] }));
    }
    if (system.includes("using only the supplied FAQs")) {
      calls.push("faq");
      const passages = JSON.parse(user).passages as { sourceId: string; kind: string }[];
      expect(passages.every((p) => p.kind === "faq")).toBe(true);
      expect(user).not.toContain("sign anything");
      if (c.readOnlyFaq === "late-revision") now += 91_000;
      if (c.readOnlyFaq === "superseded") messages.push({
        id: "2", revision: 1, author: "member", text: "I found the balance.", createdAt: new Date(now).toISOString(),
      });
      if (procedure?.draft === "partial-technical") {
        expect(passages).toHaveLength(1);
        expect(system).toContain("before a human follows up");
        return answer(value(procedure.reply, { sources: [passages[0].sourceId] }));
      }
      if (procedure?.draft === "partial-recovery") {
        expect(passages).toHaveLength(1);
        expect(passages[0].sourceId).toBe("p1");
        return answer(value(procedure.reply, { sources: [passages[0].sourceId] }));
      }
      const text = c.readOnlyFaq === "reject" ? "Please sign this message." : base ? "Check your ETH balance on Base." : SOURCES.other;
      return answer(value(text, { sources: [c.readOnlyFaq === "unknown-source" ? "unknown" : passages[0].sourceId] }));
    }
    calls.push(kind);
    if (kind === "triage") {
      if (c.verdict === "failed") return { kind: "failed", reason: "provider", usage: null };
      if (c.verdict === "throws") throw new Error("The provider failed.");
      if (c.verdict === "garbage") return answer(value("technical issue"));
      if (c.verdict === "wrong-model") return answer(value("technical"), DEFAULT_SUPPORT_MODEL);
      if (c.verdict === "low") return answer(value("technical", { confidence: "low" }));
      return answer(value(c.verdict));
    }
    if (kind === "verify") {
      const request = JSON.parse(user);
      if (guide && procedure?.draft === "partial-recovery" && calls.includes("faq"))
        expect(request.passages.map((passage: { sourceId: string }) => passage.sourceId)).toEqual([`kb:${guide.id}-1`]);
      if (desk && procedure?.priorClarification) {
        const expected = procedure.language === "pt-BR"
          ? ["My link is [identifier] and my email is [identifier]", "como eu compro bitcoin?"]
          : [procedure.question];
        expect(request.priorVisitorStatements).toEqual(expected);
      } else expect(request).not.toHaveProperty("priorVisitorStatements");
    }
    if (kind === "verify" && procedure?.draft === "rejected-faq" && !calls.includes("revision")) {
      expect(JSON.parse(user).answer).toBe(procedure.passage.split(" Reference:")[0]);
      return answer(value("", { action: "handoff", confidence: "low", handoffReason: "unsure", summary: "The published wording instructs spending." }));
    }
    if (kind === "verify" && procedure?.draft === "partial-technical" && !calls.includes("faq"))
      return answer(value("", { action: "handoff", confidence: "low", handoffReason: "unsure", summary: "The order status is unverified." }));
    if (kind === "verify" && procedure?.draft === "unsafe-incident") {
      expect(system).toContain("Reject a reply that omits the immediate protective action or suggests continuing contact");
      return answer(value("", { action: "handoff", confidence: "low", handoffReason: "safety" }));
    }
    if (kind === "verify")
      return (c.path === "rejected" || (procedure?.draft === "partial-recovery" && !calls.includes("faq")) || (procedure?.draft === "rejected" && !calls.includes("revision")) ||
        (procedure?.revision === "unsupported" && (calls.includes("revision") || calls.includes("faq"))))
        ? answer(value("", { action: "handoff", confidence: "low", handoffReason: "unsure", summary: "The guide does not mention insurance." }))
        : answer(value("Supported.", {
            sources: (JSON.parse(user).passages as { sourceId: string }[]).map((passage) => passage.sourceId),
          }));
    if (procedure && guide) {
      if (c.guideSelection) {
        const passages = JSON.parse(user).passages as { sourceId: string; title: string }[];
        expect(passages.every(hit => hit.title !== "Internal records")).toBe(true);
        if (c.guideSelection === "direct") expect(passages.map(hit => hit.title)).toEqual(["Public help guide"]);
        else expect(passages.length).toBeGreaterThan(24);
        if (procedure.draft === "partial-technical") return answer(value("The operator marked the order paid.", {
          action: "handoff", confidence: "medium", handoffReason: "transaction",
        }));
        const initialText = procedure.draft === "rejected-faq" ? "use-faq" : procedure.reply;
        return answer(value(initialText, { sources: [passages.find(hit => hit.title === "Public help guide")!.sourceId] }));
      }
      if (procedure.draft === "rejected-faq")
        return answer(value("use-faq", { sources: [`kb:${guide.id}-1`] }));
      if (procedure.draft === "sourced-clarify")
        return answer(value(procedure.reply, { action: "clarify", sources: [`kb:${guide.id}-1`] }));
      if (procedure.draft === "scam-reply") return answer(value(CRYPTO_SCAM_REPLY, { action: "clarify" }));
      if (procedure.draft === "unsafe-incident")
        return answer(value("Give that person your public address instead.", { sources: [`kb:${guide.id}-1`] }));
      if (procedure.draft === "blocked-authorization")
        return answer(value("Use the wallet to approve payments.", { sources: [`kb:${guide.id}-1`] }));
      if (procedure.draft === "invalid-schema") return { kind: "failed", reason: "invalid-answer", usage: {} };
      if (procedure.draft === "unlisted-citation") return answer(value("An unverified first draft.", { sources: ["not-in-this-workspace"] }));
      if (procedure.draft === "provider-refusal") return { kind: "refusal", usage: {} };
      if (procedure.draft === "no-funding") return { kind: "failed", reason: "prepaid-admission-refused", usage: null, providerAttempted: false };
      if (procedure.draft === "partial-recovery")
        return answer(value("The exchange guarantees recovery of this deposit.", {
          action: "handoff", confidence: "medium", handoffReason: "recovery", sources: [`kb:${guide.id}-1`],
        }));
      if (procedure.draft === "handoff") return answer(value("", { action: "handoff", confidence: "low", handoffReason: "unsure" }));
      if (procedure.draft === "clarified") return answer(value(CRYPTO_CLARIFY_REPLY, { action: "clarify" }));
      return answer(value(procedure.draft === "rejected" ? "The preview includes insurance." : procedure.reply, { sources: [`kb:${guide.id}-1`] }));
    }
    if (base) return answer(value("You don’t need to connect your wallet or sign anything to check.", { sources: [`kb:${base.id}-1`] }));
    if (c.path === "failed") return { kind: "failed", reason: "provider", usage: null };
    if (c.path === "handoff")
      return answer(value("", { action: "handoff", confidence: "low", handoffReason: "bug" }));
    return answer(value(SOURCES[c.asked === "scam" ? "scam" : "other"], {
      sources: [`kb:${(c.asked === "scam" ? report : pending).id}-1`],
      ...(c.path === "partial" ? { action: "handoff", confidence: "medium", handoffReason: "bug" } : {}),
    }));
  };
  const deps: RunnerDeps = {
    db, room, principal: bot,
    env: {
      MANAGED_AGENT_ENABLED: "true", RELEASED_FEATURES: '["managedAgent"]',
      MANAGED_AGENT_SPEND_CAP_USD_CENTS: "10000", MANAGED_AGENT_GATEWAY_ID: "templ-support",
      AI: { run: async () => ({}) } as unknown as Pick<Ai, "run">,
    },
    roomClient: () => client,
    model: null,
    // Every call goes through the room's own funded caller.
    prepaidModel: (_billing, sponsored) => {
      if (Boolean(sponsored) !== desk) throw new Error("The call used another funding path.");
      return provider;
    },
    now: () => now,
    templMeter: { reserve: async () => (reserved++, true), settle: async () => {}, release: async () => {} },
  };
  if (procedure) {
    const features = Object.fromEntries(WORKSPACE_FLAG_KEYS.map(key =>
      [key, key === "managedAgent" || (desk && key === "cryptoChatLanguage")])) as WorkspaceFeatures;
    deps.env = workspaceFeatureEnvFromValues(deps.env, features, room.slice(5));
  }
  addJobs(db, [{
    id: crypto.randomUUID(), kind: "member-message", thread, request: null, manager: bot,
    at: now - (c.path === "late" ? 91_000 : c.guideSelection === "short-window" ? 40_000 : 500), due: now, attempts: 0,
  }]);
  const first = await runManagedJobs(deps);
  let again: JobOutcome[] = [];
  if (first[0] === "retry") {
    now += 30_000;
    if (c.retry === "newer")
      messages.push({
        id: String(messages.length + 1), revision: 1, author: "member",
        text: "It went through now.", createdAt: new Date(now).toISOString(),
      });
    again = await runManagedJobs(deps);
  }
  db.raw.close();
  return { first, again, calls, replies, drafts, pages, tries, reserved, costOutcomes, settlements, replyProvenance };
}

/** The desk's contract: one classification only where a page could follow,
 * a page only for a technical verdict, and a reply for everything else. */

  simulate("tells the current crypto visitor when the gateway rejects a call for insufficient balance", async draw => {
    const seed = { path: "answered", retry: "none", asked: "other", verdict: "howto" } as const;
    const procedure = {
      question: "como comprar bitcoin e depois como guardar", passage: "A prévia mostra o valor e as taxas.",
      reply: "Confira o valor e as taxas na prévia.", language: "pt-BR", draft: "answered",
    } as const;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      for (const stage of draw.shuffle(["answer", "triage", "revision", "verify"] as const)) {
        const draft = stage === "triage" || stage === "revision" ? "clarified" : "answered";
        const run = await runDesk(room, { ...seed, procedure: { ...procedure, draft }, gatewayFailureAt: stage });
        expect(run.first, stage).toEqual(["declined"]);
        expect(run.replies).toEqual([CRYPTO_REPLY_TRANSLATIONS.get("pt-BR")?.get(CRYPTO_UNAVAILABLE_REPLY)]);
        expect(run.replyProvenance[0]).toMatchObject({ reason: "clarifying-question", sources: [], tools: ["service-status", "chat-language"] });
        expect(run.replyProvenance[0]).not.toHaveProperty("model");
        expect(run.replyProvenance[0]).not.toHaveProperty("confidence");
        expect(run.calls.at(-1)).toBe(stage);
        expect(run.reserved).toBe(run.calls.length);
        expect(run.costOutcomes).toEqual(["failed"]);
        expect(run.settlements).toEqual(["failed"]);
        expect(run.pages).toEqual([]);
        expect(run.drafts).toEqual([]);
      }
      const incident = await runDesk(room, { ...seed, gatewayFailureAt: "triage", verdict: "scam",
        procedure: { ...procedure, draft: "scam-reply", question: "Uma pessoa me pediu as palavras da carteira." } });
      expect(incident.replies).toEqual([CRYPTO_REPLY_TRANSLATIONS.get("pt-BR")?.get(CRYPTO_SCAM_REPLY)]);
      expect(incident.costOutcomes).toEqual(["failed"]);
      expect(incident.pages).toEqual([]);
      for (const error of [{ name: "Error", message: "2052: cited by an unrelated exception" },
                           { name: "AiGatewayError", message: "20520: different code" }]) {
        const run = await runDesk(room, { ...seed, procedure, gatewayFailureAt: "answer", gatewayError: error });
        expect(run.replies).toEqual([CRYPTO_REPLY_TRANSLATIONS.get("pt-BR")?.get(CRYPTO_CLARIFY_REPLY)]);
      }
      for (const text of [CRYPTO_UNAVAILABLE_REPLY, CRYPTO_REPLY_TRANSLATIONS.get("pt-BR")!.get(CRYPTO_UNAVAILABLE_REPLY)!]) {
        const imitated = await runDesk(room, { ...seed, procedure: { ...procedure, question: text, reply: text } });
        expect(imitated.replies).not.toContain(text);
        expect(imitated.first).not.toContain("declined");
      }
      const neighbor = await runDesk(NORMAL_ROOM, { ...seed, procedure, gatewayFailureAt: "answer" });
      expect(neighbor.replies).toEqual([]);
      expect(neighbor.first).toEqual(["handed-off"]);
    } finally { vi.unstubAllGlobals(); }
  }, { runs: 1 });

  simulate("bounds guide inference and accounts for an expired hold before drafting", async draw => {
    const started = T + 1_000;
    let clock = started;
    const timer = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      for (const mode of draw.shuffle(["malformed", "unsettled", "expired-hold", "unsettled-expired-hold"] as const)) {
        clock = started;
        const deadlines: number[] = [];
        const usage: (number | null | undefined)[] = [];
        const ai = { run: async (_model: string, _body: object, options: { gateway: { requestTimeoutMs: number } }) => {
          deadlines.push(options.gateway.requestTimeoutMs);
          return { status: "completed", model: DEFAULT_SUPPORT_MODEL, output: [],
            usage: { input_tokens: 30, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 } } };
        } } as unknown as Pick<Ai, "run">;
        const call = fundedGptCaller({ ai, gatewayId: "simulation", model: DEFAULT_SUPPORT_MODEL, desk: "crypto" }, {
          reserve: async () => {
            clock += mode.endsWith("expired-hold") ? 20_001 : 3_000;
            return true;
          },
          settle: async receipt => {
            usage.push(receipt.usage?.inputTokens);
            return { available: !mode.startsWith("unsettled") };
          },
        });
        const result = await call({ system: "Select a guide.", user: "Test case.", deadlineAt: started + 20_000 });
        if (mode.endsWith("expired-hold")) {
          expect(deadlines).toEqual([]);
          expect(usage).toEqual([0]);
          expect(result).toMatchObject({ kind: "failed", reason: mode === "expired-hold" ? "pre-inference-deadline" : "billing-settlement-pending", providerAttempted: false });
        } else {
          expect(deadlines).toEqual([17_000]);
          expect(usage).toEqual([30]);
          expect(result).toMatchObject({ kind: "failed", reason: mode === "malformed" ? "invalid-answer" : "billing-settlement-pending" });
        }
      }
    } finally { timer.mockRestore(); }
  }, { runs: 1 });

  simulate("checks an exact FAQ answer before the guest can see it", async () => {
    const words = "The copy can display your balance. The original wallet controls spending.";
    const question = "Why can I only see payments on my second phone?";
    const procedure = { question, passage: words + " Reference: https://bluewallet.io/watch-only/",
      reply: "use-faq", language: "en", draft: "answered" } as const;
    const seed = { path: "answered", retry: "none", asked: "other", verdict: "howto" } as const;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      for (const guideSelection of ["direct", "unknown", "none", "malformed", "expired-before-dispatch"] as const) {
        const matched = await runDesk(room, { ...seed, procedure, guideSelection });
        expect(matched.calls).toEqual(["selection", "answer", "verify"]);
        expect(matched.replies).toHaveLength(1);
        expect(matched.replies[0]).toContain(words);
      }
      const short = await runDesk(room, { ...seed, procedure, guideSelection: "short-window" });
      expect(short.calls).toEqual(["answer", "verify"]);
      expect(short.replies[0]).toContain(words);
      for (const guideSelection of ["uncertain-invoice", "prepaid-admission-refused", "billing-unavailable", "billing-settlement-pending", "provider", "timeout", "refusal", "wrong-model", "gateway-insufficient-balance"] as const) {
        const stopped = await runDesk(room, { ...seed, procedure, guideSelection });
        expect(stopped.calls, guideSelection).toEqual(["selection"]);
        expect(stopped.reserved, guideSelection).toBe(1);
        expect(stopped.pages).toHaveLength(0);
        expect(stopped.replies).toEqual(guideSelection === "gateway-insufficient-balance" ? [CRYPTO_UNAVAILABLE_REPLY] : []);
      }
      const accepted = await runDesk(room, { ...seed, procedure });
      expect(accepted.calls).toEqual(["answer", "verify"]);
      expect(accepted.replies).toHaveLength(1);
      expect(accepted.replies[0]).toContain(words);
      expect(accepted.replies[0]).not.toContain("use-faq");
      expect(accepted.replies[0]).not.toContain("Reference:");
      const followUp = "Your public address can show payments. Which app are you using?";
      const sourced = await runDesk(room, { ...seed, procedure: { ...procedure, draft: "sourced-clarify", reply: followUp } });
      expect(sourced.calls).toEqual(["answer", "verify"]);
      expect(sourced.replies[0]).toMatch(/^Your public address can show payments.*\n\nSources:\n\[[^\]]+\]\(https:\/\/bluewallet\.io\/watch-only\/\)$/);
      const partial = await runDesk(room, { ...seed, verdict: "technical", guideSelection: "direct", procedure: {
        ...procedure, draft: "partial-technical", question: "The payment confirmed but the order is open. What can I check?",
        passage: "Compare the public payment details with the merchant invoice.", reply: "Compare the public payment details with the merchant invoice.",
      } });
      expect(partial.calls).toEqual(["selection", "answer", "verify", "triage", "faq", "verify"]);
      expect(partial.replies).toEqual(["Compare the public payment details with the merchant invoice."]);
      expect(partial.pages).toHaveLength(1);
      const fee = "Les frais de réseau sont normalement payés en ETH.";
      const localized = await runDesk(room, { ...seed, procedure: { ...procedure, language: "fr", draft: "answered", question: "Pourquoi ces frais ?", passage: fee, reply: fee } });
      expect(localized.replies).toEqual([fee.replace("payés", "réglés")]);
      expect(localized.calls).toEqual(["answer", "verify"]);
      const unsafe = await runDesk(room, { ...seed, verdict: "technical", procedure: { ...procedure, language: "fr", draft: "answered", question: "Pourquoi ces frais ?", passage: fee, reply: fee + " Pay 1 ETH now." } });
      expect(unsafe.replies.join(" ")).not.toContain("Pay 1 ETH");
      const fresh = "Your second phone shows payments. The first wallet holds the signing key.";
      const selectedRetry = await runDesk(room, { ...seed, guideSelection: "direct",
        procedure: { ...procedure, draft: "rejected-faq", reply: fresh } });
      expect(selectedRetry.calls).toEqual(["selection", "answer", "verify", "triage", "revision", "verify"]);
      expect(selectedRetry.replies[0]).toContain(fresh);
      for (const reply of [fresh, "use-faq", " use-faq ", words.replace(" ", "\n")] as const) {
        const run = await runDesk(room, { ...seed, procedure: { ...procedure, draft: "rejected-faq", reply } });
        const delivered = reply === fresh;
        expect(run.calls).toEqual(["answer", "verify", "triage", "revision", ...(delivered ? ["verify"] : [])]);
        expect(run.replies.join(" ")).not.toContain(words);
        expect(run.replies.join(" ")).not.toContain("use-faq");
        if (delivered) {
          expect(run.replies).toHaveLength(1);
          expect(run.replies[0]).toContain(fresh);
        } else expect(run.replies.join(" ")).not.toContain(reply);
      }
      for (const invalid of [
        { ...procedure, language: "fr" as const }, { ...procedure, passage: words },
        { ...procedure, visibility: "staff-only" as const },
      ]) {
        const rejected = await runDesk(room, { ...seed, procedure: invalid });
        expect(rejected.replies).not.toContain("use-faq");
        expect(rejected.replies.join(" ")).not.toContain(words);
      }
    } finally { vi.unstubAllGlobals(); }
  }, { runs: 1 });

  it("answers documented purchases and recovers a repeated educational clarification in the current language", async () => {
    const generic = { question: "como eu compro bitcoin?", passage: "A prévia mostra o valor e as taxas antes da compra.",
      reply: "Confira o valor e as taxas na prévia da compra.", language: "pt-BR", draft: "handoff" } as const;
    const pix = { ...generic, question: "eu só quero comprar bitcoin com pix", priorClarification: true, draft: "clarified",
      passage: "A prévia da compra em reais mostra o valor e as taxas para Pix.", reply: "Com Pix, confira o valor em reais e as taxas na prévia." } as const;
    const english = { question: "How can I pay for BTC with Brazilian reais?", passage: pix.passage,
      reply: "The order preview shows the amount in reais and the fees for Pix.", language: "en", draft: "rejected" } as const;
    const education = { question: "Comment marche la garde personnelle ?", passage: "In self-custody, you keep your wallet keys yourself.",
      reply: "Vous gardez vous-même les clés de votre portefeuille.", language: "fr", draft: "handoff", priorClarification: true } as const;
    const seed = { path: "answered", retry: "none", asked: "other" } as const;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      for (const procedure of [generic, pix, english, education, { ...generic, draft: "answered" as const },
        { ...generic, draft: "invalid-schema" as const }, { ...pix, draft: "unlisted-citation" as const }]) {
        const run = await runDesk(room, { ...seed, procedure, verdict: procedure === education ? "howto" : "purchase" });
        expect(run.first, procedure.question).toEqual(["answered"]);
        expect(run.replies).toEqual([procedure.reply]);
        expect(run.calls).toEqual(procedure.draft === "answered" ? ["answer", "verify"] :
          ["answer", ...(procedure.draft === "rejected" ? ["verify"] : []), "triage", "revision", "verify"]);
        expect(run.reserved).toBe(run.calls.length);
        expect(run.pages).toHaveLength(0);
      }
      for (const revision of ["unapproved-url", "unknown-source", "unsupported", "late", "newer"] as const) {
        const run = await runDesk(room, { ...seed, procedure: { ...pix, revision }, verdict: "purchase" });
        expect(run.replies).not.toContain(pix.reply);
        expect(run.replies.join("")).not.toContain("unreviewed");
        expect(run.calls.filter(call => call === "revision")).toHaveLength(1);
        expect(run.calls.includes("verify")).toBe(revision === "unsupported" || revision === "newer");
        expect(run.pages).toHaveLength(0);
      }
      for (const verdict of ["scam", "investing", "other", "failed"] as const) {
        const run = await runDesk(room, { ...seed, procedure: { ...pix, draft: "handoff" }, verdict });
        expect(run.calls).toEqual(["answer", "triage"]);
        expect(run.pages).toHaveLength(0);
      }
      for (const draft of ["provider-refusal", "no-funding"] as const) {
        const run = await runDesk(room, { ...seed, procedure: { ...pix, draft }, verdict: "purchase" });
        expect(run.calls).toEqual(["answer", "triage"]);
        expect(run.replies).not.toContain(pix.reply);
      }
      const firstEducation = await runDesk(room, { ...seed, procedure: { ...education, priorClarification: false }, verdict: "howto" });
      expect(firstEducation.calls).toEqual(["answer", "triage", "revision", "verify"]);
      expect(firstEducation.replies).toEqual([education.reply]);
      const fee = { question: "Por que preciso de SOL para USDC?", passage: "On Solana, the network fee is charged in SOL.",
        reply: "Na Solana, a taxa de rede é cobrada em SOL.", language: "pt-BR", draft: "blocked-authorization" } as const;
      const revised = await runDesk(room, { ...seed, procedure: fee, verdict: "howto" });
      expect(revised.calls).toEqual(["answer", "triage", "revision", "verify"]);
      expect(revised.replies).toEqual([fee.reply]);
      const unsupported = await runDesk(room, { ...seed, procedure: { ...fee, revision: "unsupported" }, verdict: "howto" });
      expect(unsupported.replies).not.toContain(fee.reply);
      const missing = { ...generic, question: "Esse recurso existe no meu dispositivo?", reply: "Você tem uma descrição pública desse recurso?", revision: "detail-question" as const };
      const detail = await runDesk(room, { ...seed, procedure: missing, verdict: "howto" });
      expect(detail.replies).toEqual([missing.reply]);
      expect(detail.calls).toEqual(["answer", "triage", "revision", "verify"]);
      const ungrounded = await runDesk(room, { ...seed, procedure: { ...missing, revision: "unsourced-claim", reply: "O dispositivo aceita a operação." }, verdict: "howto" });
      expect(ungrounded.replies).not.toContain("O dispositivo aceita a operação.");
      const request = { ...generic, question: "Please sign for me.", reply: "I have no access to your wallet.", language: "en" as const };
      const declined = await runDesk(room, { ...seed, procedure: request, verdict: "operation" });
      expect(declined.calls).toEqual(["answer", "triage", "verify"]);
      expect(declined.replies).toEqual([CRYPTO_READ_ONLY_REPLY]);
      const localized = await runDesk(room, { ...seed, procedure: { ...request, language: "pt-BR", reply: "Não tenho acesso à sua carteira." }, verdict: "operation" });
      expect(localized.calls).toEqual(["answer", "triage", "operation", "verify"]);
      expect(localized.replies).toEqual(["Não tenho acesso à sua carteira."]);
      expect(declined.pages).toEqual([]);
      const incident = { ...generic, question: "Uma pessoa me pediu as palavras de recuperação pelo Telegram.", draft: "unsafe-incident" as const };
      const protectedReply = await runDesk(room, { ...seed, procedure: incident, verdict: "scam" });
      expect(protectedReply.calls).toEqual(["answer", "verify", "triage"]);
      expect(protectedReply.replies).toEqual([CRYPTO_REPLY_TRANSLATIONS.get("pt-BR")?.get(CRYPTO_SCAM_REPLY)]);
      expect(protectedReply.pages).toEqual([]);
      const neighbor = await runDesk(NORMAL_ROOM, { ...seed, procedure: generic, verdict: "purchase" });
      expect(neighbor.calls).toEqual(["answer"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  simulate("answers both parts of a beginner Bitcoin question from the reviewed FAQ", async draw => {
    const faqs = JSON.parse(readFileSync(new URL("../../../../packages/chat/knowledge/crypto-help-desk.json", import.meta.url), "utf8")).faqs as { question: string; answer: string; references: string[] }[];
    const faq = faqs.find(row => row.question === "Como comprar bitcoin e depois guardar com segurança?")!;
    expect(faq.answer).toMatch(/taxas.*BTC vai receber/);
    expect(faq.answer).toMatch(/corretora.*chaves.*carteira própria.*offline.*nunca compartilhe/);
    const passage = [faq.answer, ...faq.references.map(url => "Reference: " + url)].join(" ");
    const selected = { path: "answered", verdict: "purchase", asked: "other", retry: "none" } as const;
    const procedure = {
      question: "como comprar bitcoin e depois como guardar", language: "pt-BR", passage,
      reply: faq.answer, draft: "answered",
    } as const;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      for (const draft of draw.shuffle(["answered", "clarified"] as const)) {
        const result = await runDesk("room:" + CRYPTO_SUPPORT_WORKSPACE, { ...selected, procedure: { ...procedure, draft } });
        expect(result.first).toEqual(["answered"]);
        expect(result.replies).toHaveLength(1);
        expect(result.replies[0]).toContain(faq.answer + "\n\nFontes:");
        for (const url of faq.references) expect(result.replies[0]).toContain("(" + url + ")");
        expect(result.calls).toEqual(draft === "answered" ? ["answer", "verify"] : ["answer", "triage", "revision", "verify"]);
        expect(result.reserved).toBe(result.calls.length);
        expect(result.pages).toHaveLength(0);
      }
      const refused = await runDesk("room:" + CRYPTO_SUPPORT_WORKSPACE, { ...selected, procedure: { ...procedure, draft: "no-funding" } });
      expect(refused.replies.join("")).not.toContain(faq.answer);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("revises an exposed Phantom phrase reply from the current member FAQ and keeps rejected guidance off the chat", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const source = "https://help.phantom.com/hc/en-us/articles/5487893286291";
    const guide = "https://help.phantom.com/hc/en-us/articles/47679918675475";
    const faqs = JSON.parse(readFileSync(new URL("../../../../packages/chat/knowledge/crypto-help-desk.json", import.meta.url), "utf8")).faqs as { answer: string; references: string[] }[];
    const incident = faqs.find(faq => faq.references.includes(guide))!;
    const emergency = faqs.find(faq => faq.references[0] === "https://securityalliance.org/sos" &&
      faq.references.includes("https://safety.chainabuse.com/article/i-may-have-been-hacked"))!;
    const passage = (faq: typeof incident) => [faq.answer, ...faq.references.map(url => `Reference: ${url}`)].join(" ");
    const seed = { path: "answered", verdict: "exposed_phrase", asked: "scam", retry: "none" } as const;
    const procedure = {
      question: "Someone claiming to be Phantom support got my recovery words. I can still open my wallet.",
      passage: passage(incident), emergencyPassage: passage(emergency),
      reply: "Stop responding. The exposed words still control these accounts. On a trusted device, create a fresh wallet with new words. Open Emergency help for a scam or hack in the chat menu now. If funds are still there, ask Security Alliance how to protect them before acting.",
      language: "en", draft: "handoff",
    } as const;
    try {
      for (const variant of [
        procedure,
        { ...procedure, language: "pt-BR", draft: "scam-reply", question: "Entreguei minhas palavras a alguém que dizia ser da Phantom. A carteira ainda abre.",
          reply: "Pare de responder. Em um aparelho de confiança, crie uma nova carteira com novas palavras. Abra a ajuda de emergência no menu agora. Se ainda houver saldo, peça orientação à Security Alliance antes de agir." },
      ] as const) {
        const run = await runDesk(room, { ...seed, procedure: variant });
        expect(run.calls).toEqual(["answer", "triage", "revision", "verify"]);
        expect(run.replies).toHaveLength(1);
        expect(run.replies[0]).toContain(variant.reply);
        expect(run.replies[0]).toContain(source);
        expect(run.replies[0]).toContain(`[Move funds to a new Phantom wallet](${guide})`);
        expect(run.pages).toEqual([]);
      }
      for (const variant of [
        { ...procedure, visibility: "staff-only" }, { ...procedure, passage: procedure.passage.replace(source, source + "1") },
        { ...procedure, question: "I exposed recovery words for another wallet." },
        { ...procedure, question: "I typed my words in PhantomPro." },
        { ...procedure, revision: "unsupported" }, { ...procedure, revision: "unknown-source" },
        { ...procedure, revision: "unapproved-url" }, { ...procedure, revision: "unsourced-claim" },
        { ...procedure, revision: "emergency-only" }, { ...procedure, reply: "Please sign this message." },
        { ...procedure, reply: "Transfer your funds to this address." }, { ...procedure, revision: "late" },
      ] as const) {
        const run = await runDesk(room, { ...seed, procedure: variant });
        expect(run.replies).toEqual([CRYPTO_SCAM_REPLY]);
        expect(run.pages).toEqual([]);
      }
      const otherReference = await runDesk(room, { ...seed, procedure: {
        ...procedure, emergencyPassage: procedure.emergencyPassage.replace("securityalliance.org/sos ", "securityalliance.org/sos?other "),
        reply: "Stop responding. Open Emergency help for a scam or hack in the chat menu now.",
      } });
      expect(otherReference.first).toEqual(["answered"]);
      expect(otherReference.replies[0]).toContain(source);
      expect(otherReference.replies[0]).not.toContain("?other");
      const requestOnly = { ...procedure, question: "Phantom support asked for my phrase. I have shared nothing.", draft: "scam-reply" } as const;
      const scam = await runDesk(room, { ...seed, procedure: requestOnly, verdict: "scam" });
      expect(scam.replies).toEqual([CRYPTO_SCAM_REPLY]);
      expect(scam.calls).not.toContain("revision");
      expect(scam.pages).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  simulate("distinguishes a scam request the visitor ignored from a possible compromise", async draw => {
    const room = "room:" + CRYPTO_SUPPORT_WORKSPACE;
    const seed = { path: "answered", verdict: "scam_attempt", asked: "scam", retry: "none" } as const;
    const faqs = JSON.parse(readFileSync(new URL("../../../../packages/chat/knowledge/crypto-help-desk.json", import.meta.url), "utf8")).faqs as { question: string; answer: string }[];
    const passage = faqs.find(faq => faq.question === "Does support need my recovery phrase to help me?")!.answer;
    const procedure = {
      question: "Someone claiming to be wallet support on Telegram wants three of my recovery words to verify my case. I haven't sent anything. Is three OK?",
      reply: "No. Keep every recovery word private and stop responding to that account. Open your wallet’s official app if you need support.",
      passage, language: "en", draft: "scam-reply",
    } as const;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      for (const example of draw.shuffle([procedure, {
        ...procedure, language: "pt-BR" as const,
        question: "Pediam minhas palavras de recuperação. Ignorei a mensagem e não fiz nada. Devo responder?",
        reply: "Não responda. Guarde todas as palavras em segredo. Se precisar de ajuda, abra o aplicativo oficial da carteira.",
      }])) {
        const result = await runDesk(room, { ...seed, procedure: example });
        expect(result.calls).toEqual(["answer", "triage", "revision", "verify"]);
        expect(result.replies).toEqual([example.reply]);
        expect(result.pages).toEqual([]);
      }
      for (const revision of ["unsourced-claim", "unsupported", "unapproved-url"] as const) {
        const result = await runDesk(room, { ...seed, procedure: { ...procedure, revision } });
        expect(result.replies).toEqual([CRYPTO_SCAM_REPLY]);
        expect(result.pages).toEqual([]);
      }
      for (const question of draw.shuffle([
        "Someone pretending to be support asked for my words. I don’t know what I approved.",
        "I blocked them, but before that I entered my recovery words on their page.",
        "I didn’t pay them. Now my wallet shows an unauthorized transfer.",
      ])) {
        const result = await runDesk(room, { ...seed, verdict: "scam", procedure: { ...procedure, question } });
        expect(result.replies).toEqual([CRYPTO_SCAM_REPLY]);
        expect(result.calls).not.toContain("revision");
        expect(result.pages).toEqual([]);
      }
      const missedIncident = await runDesk(room, { ...seed, procedure: {
        ...procedure, question: "I ignored them earlier but found an unauthorized transfer now.",
      } });
      expect(missedIncident.calls).not.toContain("revision");
      expect(missedIncident.replies).toEqual([CRYPTO_SCAM_REPLY]);
      expect(missedIncident.pages).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  simulate("rechecks documented exchange recovery while keeping financial figures and actual technical pages protected", async (draw) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      const faqs = JSON.parse(readFileSync(new URL("../../../../packages/chat/knowledge/crypto-help-desk.json", import.meta.url), "utf8")).faqs as { question: string; answer: string }[];
      const faq = faqs.find(row => row.question === "I sent crypto to my exchange on the wrong network. Can I get it back?")!;
      const c = { path: "answered", verdict: "technical", asked: "technical", retry: "none" } as const;
      const procedure = {
        passage: faq.answer, language: "en", draft: "partial-recovery",
        question: draw.pick(["My exchange expected Ethereum, but I used Base. Both addresses start with 0x. Can I get it back?",
          "I sent USDC on Arbitrum to the Ethereum exchange deposit address. What should I do?"]),
        reply: draw.pick(["A shared 0x prefix does not identify the network.", "Both addresses starting with 0x does not identify the network.",
          "Compare the full addresses. Both starting with 0x does not identify the network."]) +
          " Check the full address on the sending network. If it matches, ask the receiving exchange’s official support whether it can recover the deposit.",
      } as const;
      const accepted = await runDesk(room, { ...c, procedure });
      expect(accepted.calls).toEqual(["answer", "verify", "triage", "faq", "verify"]);
      expect(accepted.first).toEqual(["answered"]);
      expect(accepted.replies).toEqual([procedure.reply]);
      expect(accepted.pages).toHaveLength(0);
      // A retry still goes through both the semantic and numeric checks. Other
      // multipliers, fees, amounts, and an actual unresolved form error still page.
      for (const reply of draw.shuffle(["The recovery fee is $750.", "Recovery pays 2x.", "The return is 0x."])) {
        const held = await runDesk(room, { ...c, procedure: { ...procedure, reply: procedure.reply + " " + reply } });
        expect(held.calls).toEqual(["answer", "verify", "triage", "faq", "verify"]);
        expect(held.replies).toEqual([]);
        expect(held.pages).toHaveLength(1);
      }
      const unverified = await runDesk(room, { ...c, procedure: {
        ...procedure, reply: "The exchange guarantees recovery.", revision: "unsupported",
      } });
      expect(unverified.replies).toEqual([]);
      expect(unverified.pages).toHaveLength(1);
      const refund = await runDesk(room, { ...c, procedure: { ...procedure, question: "Can you approve my deposit refund?" } });
      expect(refund.calls).not.toContain("faq");
      expect(refund.pages).toHaveLength(1);
      const neighbor = await runDesk(NORMAL_ROOM, { ...c, procedure });
      expect(neighbor.calls).not.toContain("faq");
      expect(neighbor.replies).toEqual([]);
      const formError = await runDesk(room, { ...c, path: "person", procedure: { ...procedure, question: "The official recovery form still rejects the confirmed transaction ID." } });
      expect(formError.calls).toEqual(["triage"]);
      expect(formError.pages).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
