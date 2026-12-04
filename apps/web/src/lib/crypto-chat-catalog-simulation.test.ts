import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, URL } from "node:url";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_LANGUAGES, cryptoLanguage } from "@templ/chat/crypto-languages";
import { CRYPTO_CHAT_STRINGS } from "./crypto-chat-strings";
import { checkedLanguageBundle } from "./crypto-chat-language";

const directory = fileURLToPath(new URL("../../public/chat-languages/", import.meta.url));
const sourceHeadings = JSON.parse(readFileSync(resolve(directory, "../../../workers/community/src/crypto-source-headings.json"), "utf8"));
const serviceReplies: Record<string, Record<string, string>> = JSON.parse(readFileSync(resolve(directory, "../../../workers/community/src/managed-agent/crypto-service-translations.json"), "utf8"));
const sourceReview = JSON.parse(readFileSync(new URL("../../test/fixtures/crypto-chat-language-review.json", import.meta.url), "utf8"));
const novemberUpdate = JSON.parse(readFileSync(new URL("../../test/fixtures/crypto-language-updates-2026-11-28.json", import.meta.url), "utf8"));
const voiceReview = JSON.parse(readFileSync(new URL("../../test/fixtures/crypto-voice-language-review.json", import.meta.url), "utf8"));
const receiptReview = JSON.parse(readFileSync(new URL("../../test/fixtures/crypto-receipt-language-review-2026-12-04.json", import.meta.url), "utf8"));
const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const emergency = "Emergency help for a scam or hack";
const fields = (text: string) => (text.match(/\{[a-zA-Z][\w]*\}/g) ?? []).sort();

it("retains each reviewed service reply catalog when the crypto desk adds a reply", () => {
  const { filipinoNetworkQuestion } = novemberUpdate;
  const receiptFallback = "I couldn’t verify this transaction. Open it from your wallet in the explorer for the sending network. Check the status, any confirmations shown and the network fee.";
  const withoutReply = (catalog: typeof serviceReplies, prompt: string) =>
    Object.fromEntries(Object.entries(catalog).map(([locale, replies]) => {
      expect(replies[prompt]?.trim(), locale).toBeTruthy();
      return [locale, Object.fromEntries(Object.entries(replies).filter(([key]) => key !== prompt))];
    }));
  const catalogDigest = (catalog: typeof serviceReplies) =>
    createHash("sha256").update(JSON.stringify(catalog, null, 2) + "\n").digest("hex");
  const walletActivity = JSON.parse(readFileSync(new URL("../../test/fixtures/crypto-wallet-activity-language-review-2026-12-01.json", import.meta.url), "utf8"));
  expect(catalogDigest(serviceReplies)).toBe(receiptReview.catalogSha256);
  const originalScope = withoutReply(serviceReplies, receiptReview.scopePrompt);
  const earlier = Object.fromEntries(Object.entries(originalScope).map(([locale, replies]) => {
    expect(replies[receiptReview.currentPrompt]?.trim(), locale).toBeTruthy();
    return [locale, Object.fromEntries(Object.entries(replies).map(([prompt, reply]) =>
      prompt === receiptReview.currentPrompt ? [receiptReview.previousPrompt, receiptReview.previousReplies[locale]] : [prompt, reply],
    ))];
  }));
  expect(catalogDigest(earlier)).toBe(receiptReview.previousCatalogSha256);
  expect(receiptReview.previousCatalogSha256).toBe(walletActivity.afterSha256);
  expect(Object.keys(walletActivity.previousReplies).sort()).toEqual(Object.keys(serviceReplies).sort());
  const beforeWalletActivity = Object.fromEntries(Object.entries(earlier).map(([locale, replies]) => {
    expect(replies[walletActivity.currentPrompt]?.trim(), locale).toBeTruthy();
    expect(replies[walletActivity.previousPrompt], locale).toBeUndefined();
    return [locale, Object.fromEntries(Object.entries(replies).map(([prompt, reply]) =>
      prompt === walletActivity.currentPrompt
        ? [walletActivity.previousPrompt, walletActivity.previousReplies[locale] as string]
        : [prompt, reply],
    ))];
  }));
  expect(walletActivity.beforeSha256).toBe("b5e2fe073417063140549033d88390ffd2a57fadd371f5af5021d956f6a09bf2");
  expect(catalogDigest(beforeWalletActivity)).toBe(walletActivity.beforeSha256);
  const beforeOutageNotice = withoutReply(beforeWalletActivity, "Support is unavailable. Try again.");
  expect(catalogDigest(beforeOutageNotice)).toBe("0a30452838c8b8bdbdd512ec3260eb70c46dfad92dde8573078dfb4fe0611381");
  expect(catalogDigest(withoutReply(beforeOutageNotice, receiptFallback))).toBe(filipinoNetworkQuestion.afterSha256);
  expect(digest(resolve(directory, "../../../workers/community/src/managed-agent/crypto-service-translations.json"))).toBe(
    receiptReview.catalogSha256,
  );
});

simulate("every language offered by the crypto desk can render its full interface offline", draw => {
  execFileSync(process.execPath, [resolve(directory, "../../scripts/crypto-language-profiles.mjs"), "--check"]);
  const { sixNetworkPrompts, filipinoNetworkQuestion } = novemberUpdate;
  expect(sixNetworkPrompts.beforeSha256).toBe(sourceReview.fixedRepliesSha256);
  expect(filipinoNetworkQuestion.beforeSha256).toBe(sixNetworkPrompts.afterSha256);
  expect(serviceReplies[filipinoNetworkQuestion.locale][filipinoNetworkQuestion.prompt]).toBe(filipinoNetworkQuestion.after);
  expect(Object.keys(serviceReplies)).toHaveLength(novemberUpdate.translatedLocales);
  for (const replies of Object.values(serviceReplies)) {
    for (const prompt of sixNetworkPrompts.prompts) expect(replies[prompt]?.trim()).toBeTruthy();
  }
  expect(sourceReview.locales).toHaveLength(sourceReview.translatedLocales);
  expect(voiceReview.translatedLocales).toBe(sourceReview.translatedLocales);
  const priorVoice = readFileSync(new URL("../../test/fixtures/crypto-voice-language-review-2026-11-27.json", import.meta.url));
  expect(createHash("sha256").update(priorVoice).digest("hex")).toBe(voiceReview.previousReview.sha256);
  expect(voiceReview.interfaceStringsPerLocale).toBe(sourceReview.interfaceStringsPerLocale + voiceReview.voiceStringsPerLocale);
  const additions = novemberUpdate.interfaceAdditions;
  expect(digest(resolve(directory, "../../test/fixtures/crypto-voice-language-review.json"))).toBe(additions.priorReviewSha256);
  expect(voiceReview.interfaceStringsPerLocale + additions.addedEnglishStrings.length).toBe(additions.interfaceStringsPerLocale);
  const receiptHashes: string[][] = [];
  const themeReviewHashes: string[][] = [];
  const november28Hashes: string[][] = [];
  for (const { code, sha256 } of voiceReview.locales) {
    const path = resolve(directory, code + ".json");
    const pack = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    receiptHashes.push([code, digest(path)]);
    for (const key of receiptReview.interfaceAdditions) {
      expect(pack[key]?.trim(), code + ": " + key).toBeTruthy();
      delete pack[key];
    }
    if (code === "pt-BR" || code === "pt-PT") {
      expect(pack["Crypto Help Desk"]).toBe("Ajuda com cripto");
      pack["Crypto Help Desk"] = code === "pt-BR" ? "Central de ajuda sobre cripto" : "Apoio sobre criptomoedas";
    }
    const themeReview = JSON.stringify(pack, null, 2) + "\n";
    themeReviewHashes.push([code, createHash("sha256").update(themeReview).digest("hex")]);
    expect(pack["Color theme"]?.trim(), code).toBeTruthy();
    delete pack["Color theme"];
    const november28 = JSON.stringify(pack, null, 2) + "\n";
    november28Hashes.push([code, createHash("sha256").update(november28).digest("hex")]);
    for (const key of additions.addedEnglishStrings) {
      expect(pack[key]?.trim(), code + ": " + key).toBeTruthy();
      delete pack[key];
    }
    const previous = JSON.stringify(pack, null, 2) + "\n";
    expect(createHash("sha256").update(previous).digest("hex"), code).toBe(sha256);
  }
  expect(createHash("sha256").update(JSON.stringify(receiptHashes)).digest("hex")).toBe(receiptReview.orderedLocaleDigestsSha256);
  expect(createHash("sha256").update(JSON.stringify(november28Hashes)).digest("hex")).toBe(additions.orderedLocaleDigestsSha256);
  // The 114 published Color theme catalogs at public commit f154772.
  expect(createHash("sha256").update(JSON.stringify(themeReviewHashes)).digest("hex")).toBe(
    "e442263874042f2fde67e7d76d52878990da5c39d86ce9ad76b58eeb8ab32eab",
  );
  const codes = CRYPTO_LANGUAGES.map(language => language.code);
  expect(new Set(codes).size).toBe(codes.length);
  expect(readdirSync(directory).sort()).toEqual(codes.filter(code => code !== "en").map(code => code + ".json").sort());
  const english = [...new Set(CRYPTO_CHAT_STRINGS)].sort();
  for (const code of draw.shuffle(codes.filter(code => code !== "en"))) {
    const pack = JSON.parse(readFileSync(resolve(directory, code + ".json"), "utf8")) as Record<string, string>;
    expect(Object.keys(pack).sort(), code).toEqual(english);
    expect(sourceHeadings[code], code).toBe(pack["Sources:"]);
    const emergencyReply = Object.entries(serviceReplies[code]).find(([english]) => english.includes(emergency))?.[1];
    expect(emergencyReply?.normalize().toLowerCase(), code).toContain(pack[emergency].normalize().toLowerCase());
    expect(checkedLanguageBundle(pack).size, code).toBe(english.length);
    for (const source of english) {
      const text = pack[source];
      if (typeof text !== "string" || !text.trim() || /https?:\/\/|www\.|0x[a-f\d]{40}/i.test(text) || /<\/?[a-z][\s\S]*>/i.test(text) ||
          JSON.stringify(fields(text)) !== JSON.stringify(fields(source)))
        throw new Error(`Invalid translation for ${code}: ${source}`);
    }
    expect(cryptoLanguage(code)?.native.trim()).toBeTruthy();
  }
}, { runs: 1 });
