import type { CryptoLanguageCode } from "@templ/chat/crypto-languages";
import { deviceChatLanguage } from "./crypto-chat-entry";
import { cryptoLanguageNeutralWord } from "./crypto-chat-language-features";
import { profileLanguage } from "./crypto-chat-language-profile";

type Match = CryptoLanguageCode | undefined;

/** Common words, space-separated; `+x` is a letter. A cue only one language
 * lists counts twice, a shared cue once for each language. */
const LATIN: Partial<Record<CryptoLanguageCode, string>> = {
  en: "the and is my i i'm im you your how what why can can't cant cannot please help hello hi hey with have has it this that not don't dont doesn't to of was from got get did does where when still thanks thank there fee fees withdraw pending sent",
  es: "hola qué que por para no puedo tengo mi mis cómo como está estoy dinero cuenta ayuda ayúdame ayudame gracias pero muy también hay ya es el los las del un una con lo de en quiero hice comprar guardar y después despues luego dónde donde cuál cual guardarlo comprarlo guardarlos cuánto cuánta cuesta pagué pagó cobró cobrado completó realizó transacción transacciones comisión comisiones operación envío envié recibirlo billetera +ñ +¿ +¡",
  "pt-BR": "olá ola oi não nao você voce eu meu minha está estou tenho posso consigo para por que como um uma com ajuda ajude obrigado obrigada dinheiro carteira conta já sim isso isto mas também o os do da dos das no de e quero fiz comprar guardar depois onde qual preciso compro numa nele receber sacar faço faco +ã +õ",
  fr: "bonjour salut je j'ai ne pas mon ma mes est et le la les des du un une avec pour que comment pourquoi merci aide portefeuille argent compte c'est il elle vous nous sur dans mais en de veux y +œ",
  de: "hallo ich nicht mein meine ist und das die der ein eine mit für kann wie warum bitte danke hilfe geld konto habe es auf zu wurde keine +ß +ä +ö +ü",
  it: "ciao non ho mio mia il è e che perché perche posso grazie aiuto aiuti aiutate soldi portafoglio sono del della per con una un mi ma ancora poi dove come comprare conservare conservarlo acquistare",
  nl: "hallo hoi ik niet mijn is het een en van met voor kan waarom hoe wat bedankt dank geld portemonnee heb de",
  tr: "merhaba selam ben benim bir ve bu ne için nasıl neden yardım para cüzdan hesap değil yok var mi teşekkürler +ı +ğ +ş +ö +ü",
  pl: "cześć dzień dobry nie jest mam moje mój moja się jak dlaczego czy dziękuję pomoc portfel pieniądze konto to i w z na że ale +ł +ś +ź +ż",
  id: "halo saya tidak bisa sudah uang dompet akun dan yang ini itu apa kenapa bagaimana tolong terima kasih gak nggak belum mau gimana aja",
  ms: "saya tidak sudah dompet akaun dan yang ini itu apa kenapa bagaimana tolong terima kasih belum mau boleh wang tak macam nak sahaja",
  vi: "tôi không của được ví tiền giúp làm sao cảm ơn xin chào bạn +ư +ơ +đ",
  ro: "bună salut nu este și am pot portofel bani cont mulțumesc ajutor cum sunt +ă +ș +ț",
  cs: "ahoj není mám jsem je se to na peněženka peníze děkuji proč jak +ř +ů +ě",
  hu: "szia nem van és hogy egy az pénz tárca köszönöm segítség miért hogyan +ő +ű +ö +ü",
  sv: "hej jag inte och är min mitt har kan varför hur hjälp tack pengar plånbok +å +ä +ö",
};
/** Brazilian and European Portuguese share most words; these settle the variant. */
const EUROPEAN_PORTUGUESE = /(?:^|\P{L})(?:estou|est[áa]|estava|est[ãa]o) a \p{L}+r(?:\P{L}|$)|ecrã|telemóvel|registo|utilizador|equipa|contacto|facto/u;
const RUSSIAN_OR_BULGARIAN: Partial<Record<CryptoLanguageCode, string>> = {
  ru: "что это почему мне меня можно помогите спасибо здравствуйте привет деньги кошелек могу не как мой",
  bg: "съм ще това какво защо мога искам моят няма благодаря здравей пари портфейл не как мой",
};
const DEVANAGARI: Partial<Record<CryptoLanguageCode, string>> = {
  hi: "है हैं नहीं मेरा मेरे मेरी क्या क्यों कैसे मुझे और में का की को से यह वह हूँ हूं था रहा पैसे के",
  mr: "आहे आहेत नाही माझे माझा माझी काय कसे मला आणि मध्ये होते करू",
  ne: "छ छैन मेरो गर्न हुन्छ छु भयो गरेको किन कसरी तपाईं हो के",
};

const RUSSIAN = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
/** Each Cyrillic alphabet, and the letters outside Russian that show it is in use. */
const CYRILLIC: [CryptoLanguageCode, string, string][] = [
  ["uk", "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя", "ієїґ"],
  ["be", "абвгдеёжзійклмнопрстуўфхцчшыьэюя", "іў"],
  ["kk", RUSSIAN + "әғқңөұүһі", "әғқңөұүһ"],
  ["ky", RUSSIAN + "ңөү", "ңөү"],
  ["mn", RUSSIAN + "өү", "өү"],
  ["tt", RUSSIAN + "әөүҗңһ", "әөүҗңһ"],
  ["tg", "абвгғдеёжзиӣйкқлмнопрстуӯфхҳчҷшъэюя", "ғӣқӯҳҷ"],
  ["mk", "абвгдѓежзѕијклљмнњопрстќуфхцчџш", "ѓѕјљњќџ"],
  ["sr-Cyrl", "абвгдђежзијклљмнњопрстћуфхцчџш", "ђјљњћџ"],
];
/** Arabic-script letters only one listed language uses. */
const ARABIC_SCRIPT: [CryptoLanguageCode, RegExp][] = [
  ["ug", /[ۇۈۋڭ]/u], ["ps", /[ټډړږښګڼۍ]/u], ["sd", /[ٻڀٺٽٿڄڃڇڊڌڍڏڙڦڪڳڱڻ]/u], ["ur", /[ٹڈڑںےۓہ]/u], ["ckb", /[ڵڕێ]/u],
];
/** Forms Persian and nearby languages use where Arabic writes ي and ك. */
const NOT_ARABIC = /[پچژگیکەھ]/u;
const ARABIC = /[ةيكى]/u;
/** Urdu shares Persian's letters in many short lines; a Persian word settles it. */
const PERSIAN = new Set("است نمی می را این چرا چطور من کیف پول شده کنم دارم هست برای".split(" "));
const SIMPLIFIED = /[这个们么说时为钱币转账没还对问题无发过进请让给该码链帮吗网络认证买卖换现资产额户号错误显务]/u;
const TRADITIONAL = /[這個們麼說時為錢幣轉賬帳沒還對問題無發過進請讓給該碼鏈幫嗎網絡認證買賣換現資產額戶號錯誤顯務]/u;
const YIDDISH = /[װ-ײײַֿ]|א[ַָ]/u;

/** A script, the weight of each letter in it, and its one listed language.
 * Han and kana count together, since Japanese mixes them. */
const SCRIPTS: [string, RegExp, number, CryptoLanguageCode?][] = [
  ["latin", /\p{Script=Latin}/u, 1], ["cyrillic", /\p{Script=Cyrillic}/u, 1], ["arabic", /\p{Script=Arabic}/u, 1],
  ["han", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u, 3], ["devanagari", /\p{Script=Devanagari}/u, 1],
  ["bengali", /\p{Script=Bengali}/u, 1], ["hebrew", /\p{Script=Hebrew}/u, 1], ["ethiopic", /\p{Script=Ethiopic}/u, 1],
  ["hangul", /\p{Script=Hangul}/u, 3, "ko"], ["greek", /\p{Script=Greek}/u, 1, "el"], ["thai", /\p{Script=Thai}/u, 2, "th"],
  ["lao", /\p{Script=Lao}/u, 2, "lo"], ["khmer", /\p{Script=Khmer}/u, 2, "km"], ["myanmar", /\p{Script=Myanmar}/u, 2, "my"],
  ["georgian", /\p{Script=Georgian}/u, 1, "ka"], ["armenian", /\p{Script=Armenian}/u, 1, "hy"],
  ["gujarati", /\p{Script=Gujarati}/u, 1, "gu"], ["gurmukhi", /\p{Script=Gurmukhi}/u, 1, "pa"],
  ["kannada", /\p{Script=Kannada}/u, 1, "kn"], ["malayalam", /\p{Script=Malayalam}/u, 1, "ml"],
  ["tamil", /\p{Script=Tamil}/u, 1, "ta"], ["telugu", /\p{Script=Telugu}/u, 1, "te"],
  ["oriya", /\p{Script=Oriya}/u, 1, "or"], ["sinhala", /\p{Script=Sinhala}/u, 1, "si"],
];

function cues(table: Partial<Record<CryptoLanguageCode, string>>) {
  const lists = Object.entries(table).map(([code, list]) => [code as CryptoLanguageCode, list!.split(" ")] as const);
  const count = new Map<string, number>();
  for (const [, list] of lists) for (const cue of list) count.set(cue, (count.get(cue) ?? 0) + 1);
  return lists.map(([code, list]) => [code, list.map(cue => [cue, count.get(cue) === 1 ? 2 : 1] as const)] as const);
}
const LATIN_CUES = cues(LATIN), RUSSIAN_OR_BULGARIAN_CUES = cues(RUSSIAN_OR_BULGARIAN), DEVANAGARI_CUES = cues(DEVANAGARI);
const spokenCues = new Set([...LATIN_CUES, ...RUSSIAN_OR_BULGARIAN_CUES].flatMap(([, terms]) => terms.map(([cue]) => cue)));
const sharedTerms = /^(?:ok(?:ay)?|gm|wen|paypal)$/u;
const borrowedTerms = /^(?:wallets?|fees?|tokens?|swap|gas|nfts?)$/u;


const words = (text: string) => text.split(/[^\p{L}\p{M}'’]+/u).map(word => word.replace(/’/g, "'").replace(/^'+|'+$/g, ""));

/** The language whose cues score highest, by a clear margin. */
function scored(table: ReturnType<typeof cues>, text: string, close?: (candidates: CryptoLanguageCode[]) => Match): Match {
  const present = new Set(words(text));
  const scores = table.map(([code, list]) => [code, list.reduce((sum, [cue, weight]) =>
    (cue.startsWith("+") ? text.includes(cue.slice(1)) : present.has(cue)) ? sum + weight : sum, 0)] as const)
    .sort((a, b) => b[1] - a[1]);
  const [best, top] = scores[0], next = scores[1]?.[1] ?? 0;
  if (top >= 2 && top - next >= 2 && top >= next * 1.5) return best;
  return close?.(scores.filter(([, score]) => score > 0 && score === top).map(([code]) => code));
}

/** Drops what is not prose: code, links, addresses, hashes, amounts, tickers and brand names. */
function prose(text: string) {
  return text
    .normalize("NFC")
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, " ")
    // Scripts written without spaces still part from a Latin name inside them.
    .replace(/(?<=\p{Script=Latin})(?=\p{L})(?!\p{Script=Latin})|(?<=\p{L})(?<!\p{Script=Latin})(?=\p{Script=Latin})/gu, " ")
    .split(/\s+/)
    .filter(word => /\p{L}/u.test(word) && !(/\d|[{}()[\]<>=;$_/\\|@#]|:\/\/|^www\./.test(word) || /\p{L}\.\p{L}/u.test(word) ||
      /^[A-Za-z0-9]{26,}$/u.test(word) ||
      (/^\p{Lu}{2,}\p{P}*$/u.test(word) && !spokenCues.has(word.toLowerCase().replace(/\p{P}+$/gu, ""))) || /^\p{Lu}?\p{Ll}+\p{Lu}/u.test(word)))
    .filter(word => {
      const term = word.toLowerCase().replace(/^\P{L}+|\P{L}+$/gu, "");
      return !cryptoLanguageNeutralWord.test(term) && !sharedTerms.test(term);
    })
    .join(" ")
    .toLowerCase();
}

function cyrillic(letters: string, text: string, rank: (codes: CryptoLanguageCode[]) => Match): Match {
  const used = new Set(letters);
  const outside = [...used].filter(letter => !RUSSIAN.includes(letter));
  if (!outside.length) return /[ыэё]/u.test(letters) ? "ru" : scored(RUSSIAN_OR_BULGARIAN_CUES, text) ?? rank(["ru", "bg", ...CYRILLIC.map(([code]) => code)]);
  const found = CYRILLIC.filter(([, alphabet, shows]) =>
    [...used].every(letter => alphabet.includes(letter)) && outside.some(letter => shows.includes(letter)));
  return rank(found.length ? found.map(([code]) => code) : ["ru", "bg", ...CYRILLIC.map(([code]) => code)]);
}

function arabic(letters: string, text: string, rank: (codes: CryptoLanguageCode[]) => Match): Match {
  const found = ARABIC_SCRIPT.filter(([, shows]) => shows.test(letters));
  if (found.length) return rank(found.map(([code]) => code));
  const persian = NOT_ARABIC.test(letters);
  if (ARABIC.test(letters) || /(?:^|\s)مرحبا(?:\p{M}|\P{L}|$)/u.test(text)) return persian ? undefined : "ar";
  return persian && words(text).some(word => PERSIAN.has(word)) ? "fa" : undefined;
}

function preferredMatch(candidates: CryptoLanguageCode[], languages: readonly string[]): Match {
  for (const tag of languages) {
    const language = tag.toLowerCase().split("-")[0];
    const related = candidates.filter(code => code.split("-")[0] === language);
    if (!related.length) continue;
    const found = related.find(code => code === deviceChatLanguage([tag])) ?? related[0];
    if (found) return found === "pt-BR" && /^pt-PT(?:-|$)/i.test(tag) ? "pt-PT" : found;
  }
}

function scriptLanguage(name: string, clean: string, languages: readonly string[]): Match {
  const [, pattern, , single] = SCRIPTS.find(([script]) => script === name) ?? [];
  const prefer = (codes: CryptoLanguageCode[]) => preferredMatch(codes, languages);
  const rank = (codes: CryptoLanguageCode[]) => codes.length === 1 ? codes[0] : profileLanguage(clean, prefer, codes) ?? prefer(codes) ?? codes[0];
  if (!pattern) return profileLanguage(clean, prefer);
  if (name === "latin") {
    const found = scored(LATIN_CUES, clean, candidates => {
      if (candidates.includes("es") && candidates.includes("pt-BR") && /\bc[oó]mo\b/u.test(clean)) {
        if (/[¿¡]|\bcómo\b/u.test(clean)) return "es";
        return preferredMatch(candidates, languages) ?? "pt-BR";
      }
      const profile = words(clean).filter(Boolean).length >= 2 ? profileLanguage(clean) : undefined;
      return profile ?? prefer(candidates) ?? candidates[0] ?? profileLanguage(clean, prefer);
    });
    if (found) return found === "pt-BR" && EUROPEAN_PORTUGUESE.test(clean) ? "pt-PT" : found;
    return deviceChatLanguage(languages.filter(tag => {
      try { return new Intl.Locale(tag).maximize().script === "Latn"; } catch { return false; }
    }));
  }
  if (single) return single;
  const letters = [...clean].filter(character => pattern.test(character)).join("");
  switch (name) {
    case "han": {
      if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letters)) return "ja";
      const simplified = SIMPLIFIED.test(letters);
      if (simplified !== TRADITIONAL.test(letters)) return simplified ? "zh-Hans" : "zh-Hant";
      const candidates = languages.filter(tag => /^(zh|ja)(?:-|$)/i.test(tag));
      return candidates.length ? deviceChatLanguage(candidates) : "zh-Hans";
    }
    case "cyrillic":
      return cyrillic(letters, clean, rank);
    case "arabic":
      return arabic(letters, clean, rank) ?? rank(["ar", "fa", "ur", ...ARABIC_SCRIPT.map(([code]) => code)]);
    case "devanagari":
      return scored(DEVANAGARI_CUES, clean) ?? rank(["hi", "mr", "ne", "bho", "sa"]);
    case "bengali":
      return /[ৰৱ]/u.test(letters) ? "as" : /র/u.test(letters) ? "bn" : rank(["bn", "as"]);
    case "ethiopic":
      return rank(["am", "ti"]);
    case "hebrew":
      return YIDDISH.test(letters) ? "yi" : "he";
  }
}

export function firstMessageLanguage(text: string, languages: readonly string[] = []): Match {
  const clean = prose(text);
  const weights = new Map<string, number>();
  for (const letter of clean) {
    if (!/\p{L}/u.test(letter)) continue;
    const script = SCRIPTS.find(([, pattern]) => pattern.test(letter));
    const name = script?.[0] ?? "other";
    weights.set(name, (weights.get(name) ?? 0) + (script?.[2] ?? 1));
  }
  const ranked = [...weights].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return;
  if (ranked.length === 1) return scriptLanguage(ranked[0][0], clean, languages);
  const matches: CryptoLanguageCode[] = [];
  for (const [name, weight] of ranked) {
    if (matches.length && weight < ranked[0][1] * 0.65) break;
    const pattern = SCRIPTS.find(([script]) => script === name)?.[1];
    const part = clean.replace(/\p{L}/gu, letter =>
      (pattern ? pattern.test(letter) : !SCRIPTS.some(([, known]) => known.test(letter))) ? letter : " ");
    if (name === "latin" && words(part).filter(word => /\p{L}/u.test(word)).every(word => borrowedTerms.test(word))) continue;
    const code = scriptLanguage(name, part, languages);
    if (code) matches.push(code);
  }
  return preferredMatch(matches, languages) ?? matches[0];
}
