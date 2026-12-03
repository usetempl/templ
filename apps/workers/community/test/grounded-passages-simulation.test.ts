import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { withCryptoSources } from "../src/crypto-links";
import { groundedPassages, type GroundedContext } from "../src/managed-agent/grounded";
import { addSource, cryptoCatalogPassage, recordFetch, updateSource } from "../src/support-knowledge-kb";
import { ensureSchema } from "../src/support-knowledge-schema";
import { knowledgeTestDb } from "./knowledge-sqlite";

const BOUND = 60 * 1024;
const START = Date.UTC(2026, 10, 27, 12);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

it("keeps desk FAQs available beside matching manuals when a translated question shares no search terms", async () => {
  const db = knowledgeTestDb();
  ensureSchema(db, START);
  try {
    const catalog = JSON.parse(readFileSync(new URL("../../../../packages/chat/knowledge/crypto-help-desk.json", import.meta.url), "utf8")).faqs as
      { question: string; answer: string; references: string[] }[];
    const faqs = catalog.map(faq => {
      const text = [faq.answer, ...faq.references.map(url => "Reference: " + url)].join(" ");
      const { id } = addSource(db, { kind: "faq", title: faq.question, text }, START);
      return `kb:${id}-1`;
    });
    const source = "https://support.uniswap.org/hc/en-us/articles/8643794102669-Price-Impact-vs-Price-Slippage";
    const answer = "Compare the price per token shown for two different amounts.";
    const text = answer + " Reference: " + source;
    for (let i = 0; i < 8; i++) {
      const { id } = addSource(db, { kind: "faq", title: "Swap preview " + i, text }, START);
      faqs.push("kb:" + id + "-1");
    }
    const unlisted = "Keep the original reference. Reference: https://help.example/unlisted";
    const unknown = addSource(db, { kind: "faq", title: "Local guide", text: unlisted }, START);
    faqs.push("kb:" + unknown.id + "-1");
    const hidden = addSource(db, { kind: "faq", title: "Private exception", text: "Team answer.", visibility: "staff-only" }, START);
    for (let i = 0; i < 32; i++) {
      const { id } = addSource(db, { kind: "doc", url: `https://help.example/manual-${i}` }, START);
      const text = Array.from({ length: 8 }, (_, j) => (`Rollup settlement manual ${i}, section ${j}, includes finality and operator conditions. `).repeat(10)).join("\n\n");
      recordFetch(db, id, { kind: "text", title: `Rollup settlement ${i}`, text, etag: null, sha256: (i + 1).toString(16).padStart(64, "0") }, START);
    }
    const neighbor = await groundedPassages(db, null, START, "rollup settlement manual");
    expect(neighbor.hits.filter(hit => hit.kind === "faq").length).toBeLessThan(faqs.length);
    for (const question of ["rollup settlement manual", "ما المقصود بالحفظ الذاتي؟", "手数料の仕組みは？"]) {
      const context = await groundedPassages(db, null, START, question, true);
      const selected = new Set(context.hits.map(hit => hit.sourceId));
      expect(faqs.every(id => selected.has(id))).toBe(true);
      expect(selected.has(`kb:${hidden.id}-1`)).toBe(false);
      expect(context.hits.some(hit => hit.kind === "doc")).toBe(true);
      expect(context.version).toBe(neighbor.version);
      const known = context.hits.find(hit => hit.title === "Swap preview 0")!;
      expect(known.excerpt).toBe(text);
      const draft = cryptoCatalogPassage(known);
      expect(draft.excerpt.startsWith(answer)).toBe(true);
      expect(draft.excerpt.length).toBeLessThan(text.length);
      expect(withCryptoSources(answer, [known])).toContain("(" + source + ")");
      const unknownHit = context.hits.find(hit => hit.title === "Local guide")!;
      expect(cryptoCatalogPassage(unknownHit).excerpt).toBe(unlisted);
      expect(bytes(context.hits.map(hit => cryptoCatalogPassage(hit)))).toBeLessThanOrEqual(BOUND);
    }
  } finally {
    db.raw.close();
  }
});

simulate("keeps the selected public article's useful section in a crowded desk library", async (draw) => {
  const db = knowledgeTestDb();
  ensureSchema(db, START);
  const url = "https://help.lido.fi/en/";
  const query = "settlement estimate";
  const publicFact = "The public guide explains the settlement estimate in the activity panel.";
  const page = (url: string, text: string, title: string) => {
    const { id } = addSource(db, { kind: "doc", url }, START);
    recordFetch(db, id, { kind: "text", title, text, etag: null, sha256: id }, START);
    return id;
  };
  const docs = (context: GroundedContext) => context.hits.filter(hit => hit.url === url);
  try {
    for (let i = 0; i < 80; i++)
      addSource(db, { kind: "faq", title: "Desk question " + i, text: "General help on viewing your wallet activity. ".repeat(23) }, START);
    for (let i = 0; i < 52; i++) {
      const sections = Array.from({ length: 8 }, (_, j) => `Section ${j}. ${"Settlement estimate timing for this product. ".repeat(22)}`);
      page(`https://other.example/manual-${i}`, sections.join("\n\n"), "Settlement estimate timing");
    }
    const opening = "This is the project overview. ".repeat(30).trim();
    const section = publicFact + " Historical records appear beside each entry in the interface.".repeat(15);
    const id = page(url, [opening, ...draw.shuffle(["An unrelated section. ".repeat(41), section])].join("\n\n"), "Project manual");
    const desk = () => groundedPassages(db, null, START, query, true, url);
    const previous = await groundedPassages(db, null, START, query, true);
    expect(docs(previous)).toEqual([]);
    const selected = await desk();
    expect(docs(selected).some(hit => hit.excerpt.includes(publicFact))).toBe(true);
    expect(docs(selected).length).toBeLessThanOrEqual(3);
    expect(selected.hits.filter(hit => hit.kind === "faq").length).toBeGreaterThan(35);
    expect(bytes(selected.hits.map(hit => cryptoCatalogPassage(hit)))).toBeLessThanOrEqual(BOUND);
    expect(selected.version).toEqual(previous.version);
    const translated = await groundedPassages(db, null, START, "待处理的记录", true, url);
    expect(docs(translated).map(hit => hit.sourceId)).toEqual([`kb:${id}-1`]);
    const neighbor = await groundedPassages(db, null, START, query);
    expect(await groundedPassages(db, null, START, query, false, url)).toEqual(neighbor);
    updateSource(db, { id, visibility: "staff-only" }, START + 1);
    expect(docs(await desk())).toEqual([]);
    updateSource(db, { id, visibility: "member-safe", era: "legacy" }, START + 2);
    expect(docs(await desk())).toEqual([]);
    updateSource(db, { id, era: "current" }, START + 3);
    recordFetch(db, id, { kind: "gone" }, START + 4);
    expect(docs(await desk())).toEqual([]);
  } finally {
    db.raw.close();
  }
}, { runs: 3 });
