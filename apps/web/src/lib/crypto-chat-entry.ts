import type { CryptoLanguageCode } from "@templ/chat/crypto-languages";
import copy from "./crypto-chat-entry-copy.json";

function hasEntry(code: string): code is keyof typeof copy {
  return Object.hasOwn(copy, code);
}

export function deviceChatLanguage(languages: readonly string[]): CryptoLanguageCode {
  for (const tag of languages) {
    try {
      const locale = new Intl.Locale(tag);
      if (hasEntry(locale.baseName)) return locale.baseName;
      const likely = locale.maximize();
      const variants = [
        locale.language + "-" + likely.script,
        locale.language + "-" + likely.region,
        locale.language,
      ];
      for (const variant of variants) {
        if (hasEntry(variant)) return variant;
      }
    } catch { continue; }
  }
  return "en";
}

export const entryCopy = (code: string) => hasEntry(code) ? copy[code] : copy.en;
