import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { languageFeatures } from "../src/lib/crypto-chat-language-features.ts";

const directory = new URL("../public/chat-languages/", import.meta.url);
const file = new URL("../src/lib/crypto-chat-language-profiles.json", import.meta.url);
const entryFile = new URL("../src/lib/crypto-chat-entry-copy.json", import.meta.url);
const service = JSON.parse(readFileSync(new URL("../../workers/community/src/managed-agent/crypto-service-translations.json", import.meta.url), "utf8"));
const prompt = "How can we help?";
const safety = "Never share a recovery phrase or private key.";
const explorer = "Open the transaction in your wallet and paste its block explorer link here.";
const entry = { en: { prompt, transactionHint: safety + " " + explorer } };
const profiles = new Map();
const languageCounts = new Map();

function count(code, strings) {
  const counts = new Map();
  for (const text of strings) {
    for (const key of languageFeatures(text.replace(/\{\w+\}/g, ""))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const key of counts.keys()) languageCounts.set(key, (languageCounts.get(key) ?? 0) + 1);
  profiles.set(code, counts);
}

for (const name of readdirSync(directory).filter(name => name.endsWith(".json")).sort()) {
  const strings = JSON.parse(readFileSync(new URL(name, directory), "utf8"));
  if (!profiles.has("en")) count("en", Object.keys(strings));
  const code = name.slice(0, -5);
  if (!strings[prompt] || !strings[safety] || !service[code]?.[explorer])
    throw new Error("Missing first-visit translation for " + code);
  entry[code] = { prompt: strings[prompt], transactionHint: strings[safety] + " " + service[code][explorer] };
  count(code, Object.values(strings));
}

const output = {};
for (const [code, counts] of profiles) {
  const ranks = [...counts].map(([key, frequency]) => ({
    key, score: Math.sqrt(frequency) * Math.log2(1 + profiles.size / languageCounts.get(key)),
  })).sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const words = ranks.filter(entry => entry.key.startsWith("=")).slice(0, 48);
  const trigrams = ranks.filter(entry => !entry.key.startsWith("=")).slice(0, 64);
  output[code] = [...words, ...trigrams].map(entry => entry.key).join(" ");
}
for (const [path, data] of [[file, output], [entryFile, entry]]) {
  const bytes = JSON.stringify(data, null, 2) + "\n";
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf8") !== bytes) throw new Error("Regenerate " + path.pathname);
  } else {
    writeFileSync(path, bytes);
  }
}
