import { cryptoLanguage, isCryptoLanguage, type CryptoChatLanguage } from "@templ/chat/crypto-languages";
import type { TeamConversationMessages } from "@templ/chat/index";
import { deviceChatLanguage, entryCopy } from "./crypto-chat-entry";
import { firstMessageLanguage } from "./crypto-chat-language-match";
import { CRYPTO_CHAT_STRINGS, type CryptoChatString } from "./crypto-chat-strings";
import { supportStorageKey } from "./support-widget-return";

export type CryptoChatLanguageState = Readonly<{
  /** The workspace's latest public policy turned the language choice on. */
  enabled: boolean;
  /** The visitor's explicit choice. It comes before `matched`. */
  chosen?: CryptoChatLanguage;
  /** The language this guest's first message was written in, when this tab could tell. */
  matched?: CryptoChatLanguage;
  /** The language the interface shows now. */
  shown: CryptoChatLanguage;
  /** English interface strings mapped to the shown language. */
  strings: ReadonlyMap<string, string>;
  loading?: CryptoChatLanguage;
  failed?: CryptoChatLanguage;
}>;

export type CryptoChatLanguageStore = ReturnType<typeof createCryptoChatLanguage>;

export const ENGLISH = cryptoLanguage("en")!;
const KEYS: ReadonlySet<string> = new Set(CRYPTO_CHAT_STRINGS);
const TOKEN = /\{[a-zA-Z]\w*\}/g;
const MAX_BUNDLE = 256 * 1024;
const MAX_TEXT = 600;
/** C0 and C1 controls, and bidi embeddings and overrides that could reorder a wallet
 * address. Bidi isolates and marks stay allowed. */
const unsafe = (text: string) => [...text].some(character => {
  const code = character.codePointAt(0)!;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e);
});
/** Ordinary visitor sends. Handoffs, leads, checks and encrypted records stay unchanged. */
const SEND_FIELDS: ReadonlySet<string> = new Set(["text", "clientId", "context", "contextConsent", "newCaseFrom"]);

type Match = Readonly<{ guest: string; code?: CryptoChatLanguage; reviewOpening?: boolean }>;

/** Two FNV-1a hashes: the match follows one guest without a second copy of its credential. */
const fingerprint = (credential: string) => [0x811c9dc5, 0x5bd1e995].map(seed => {
  let hash = seed;
  for (let index = 0; index < credential.length; index++) hash = Math.imul(hash ^ credential.charCodeAt(index), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}).join("");

const tokens = (text: string) => (text.match(TOKEN) ?? []).sort().join();

/** Keeps the entries that translate a catalog string as plain text with the same tokens. */
export function checkedLanguageBundle(value: unknown): ReadonlyMap<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid language bundle.");
  const strings = new Map<string, string>();
  for (const [source, text] of Object.entries(value)) {
    if (!KEYS.has(source) || typeof text !== "string") continue;
    const shown = text.trim();
    if (shown && shown.length <= MAX_TEXT && !unsafe(shown) && tokens(shown) === tokens(source))
      strings.set(source, shown);
  }
  if (!strings.size) throw new Error("Invalid language bundle.");
  return strings;
}

/** Fills {tokens} from values; a missing value keeps its token. */
export function fillTokens(text: string, values?: Readonly<Record<string, string>>) {
  return values ? text.replace(TOKEN, token => {
    const name = token.slice(1, -1);
    return Object.hasOwn(values, name) ? values[name] : token;
  }) : text;
}

/** An interface string in a state's language; English without a state. */
export const cryptoChatText = (
  state: CryptoChatLanguageState | undefined,
  text: CryptoChatString,
  values?: Readonly<Record<string, string>>,
) => fillTokens(state?.strings.get(text) ?? text, values);

/** One hosted crypto chat's language: off until its policy says so. An explicit
 * choice, saved for this workspace, comes first. Without one, the guest's first
 * new message is read in this tab once; a clear match is kept for that guest and
 * anything unclear keeps English. */
export function createCryptoChatLanguage(workspace: string, apiUrl: string, load: typeof fetch = fetch, entryCode?: unknown, entryStrings?: Readonly<Record<string, string>>) {
  const campaign = cryptoLanguage(entryCode);
  const preferences = () => [...(campaign ? [campaign.code] : []), ...(globalThis.navigator?.languages ?? [])];
  const key = supportStorageKey("language", workspace);
  const matchKey = supportStorageKey("language-match", workspace);
  const [guestKey, threadKey] = ["guest", "guest-thread"].map(kind => supportStorageKey(kind, workspace));
  const api = new URL(apiUrl).origin;
  const base = `/widget/${workspace}`;
  const sends = new RegExp(`^/widget/${workspace}/conversations/(?:ask|tc-[0-9a-f]{32}/messages)$`);
  const reads = new RegExp(`^/widget/${workspace}/conversations/tc-[0-9a-f]{32}/messages$`);
  const listeners = new Set<() => void>();
  const bundles = new Map<string, Promise<ReadonlyMap<string, string>>>();
  const english = new Map<string, string>();
  if (campaign && entryStrings) {
    const initial = checkedLanguageBundle(entryStrings);
    if (initial.size === KEYS.size) {
      for (const [source, shown] of initial) english.set(shown, source);
      bundles.set(campaign.code, Promise.resolve(initial));
    }
  }
  /** Guests seen with an earlier conversation; their next message is not a first one. */
  const returning = new Set<string>();
  let request = 0;
  let choosing = false;
  let loading: AbortController | undefined;
  let kept: Match | undefined;
  let pending: Match | undefined;
  let state: CryptoChatLanguageState = { enabled: false, chosen: saved(), matched: match(guest())?.code, shown: ENGLISH, strings: new Map() };

  function saved() {
    try {
      return cryptoLanguage(localStorage.getItem(key));
    } catch {
      return undefined;
    }
  }
  /** The current guest's fingerprint; empty without a stored guest. */
  function guest() {
    try {
      const credential = localStorage.getItem(guestKey);
      return credential && /^[0-9a-f]{64}$/.test(credential) ? fingerprint(credential) : "";
    } catch {
      return "";
    }
  }
  /** This guest's kept match. Without a code, its first message was unclear. */
  function match(print: string): Match | undefined {
    if (kept?.guest === print) return kept;
    try {
      const value: unknown = JSON.parse(localStorage.getItem(matchKey) ?? "null");
      const { v, guest, code } = (value ?? {}) as { v?: unknown; guest?: unknown; code?: unknown };
      if ((v === 1 || v === 2 || v === 3) && guest === print && print && (code === null || isCryptoLanguage(code)))
        return kept = { guest: print, code: cryptoLanguage(code), reviewOpening: v !== 3 && (!code || code === "en") };
    } catch { /* Unreadable storage keeps no match. */ }
  }
  function keep(found: Match) {
    if (pending === found) pending = undefined;
    kept = found;
    if (found.guest) try {
      localStorage.setItem(matchKey, JSON.stringify({ v: 3, guest: found.guest, code: found.code?.code ?? null }));
    } catch { /* The match still applies while this chat is open. */ }
    if (found.guest === guest()) follow(found);
  }
  /** Shows the current guest's match unless the visitor chose a language. */
  function follow(found: Match | undefined) {
    if (found?.code === state.matched) return;
    set({ matched: found?.code });
    if (state.enabled && !state.chosen && !choosing) void show(found?.code ?? campaign ?? ENGLISH, false);
  }
  /** A first message's match, read once per guest before its first new conversation. */
  function first(path: string, send: { newCaseFrom?: unknown; text: string }) {
    const print = guest();
    const found = match(print);
    follow(found);
    if (found || state.chosen) return;
    if (pending?.guest === print) return pending;
    let earlier = returning.has(print);
    try {
      earlier ||= localStorage.getItem(threadKey) !== null;
    } catch { /* Unreadable storage reads as a first visit. */ }
    if (earlier || path !== `${base}/conversations/ask` || send.newCaseFrom !== undefined) return;
    return pending = { guest: print, code: cryptoLanguage(firstMessageLanguage(send.text, preferences())) ?? campaign ?? ENGLISH };
  }
  function set(next: Partial<CryptoChatLanguageState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  function bundle(code: string) {
    let found = bundles.get(code);
    if (!found) {
      loading = new AbortController();
      const { signal } = loading;
      found = load(`/chat-languages/${code}.json`, { credentials: "omit", cache: "no-cache", signal })
        .then(async response => {
          if (!response.ok) throw new Error("Language unavailable.");
          const text = await response.text();
          if (text.length > MAX_BUNDLE) throw new Error("Invalid language bundle.");
          const strings = checkedLanguageBundle(JSON.parse(text));
          if (strings.size !== KEYS.size) throw new Error("Incomplete language bundle.");
          for (const [source, shown] of strings) if (!english.has(shown)) english.set(shown, source);
          return strings;
        });
      found.catch(() => {
        if (bundles.get(code) === found) bundles.delete(code);
      });
      bundles.set(code, found);
    }
    return found;
  }
  function cancelPending() {
    if (state.loading && loading) {
      bundles.delete(state.loading.code);
      loading.abort();
    }
    loading = undefined;
  }
  /** Shows a language. A new choice is saved only once its interface is ready. */
  async function show(language: CryptoChatLanguage, choice: boolean) {
    const current = ++request;
    choosing = choice;
    if (state.loading?.code !== language.code) cancelPending();
    if (language.code === ENGLISH.code) {
      choosing = false;
      if (choice) remember(language);
      set({ shown: language, strings: new Map(), loading: undefined, failed: undefined, ...(choice ? { chosen: language } : {}) });
      return;
    }
    set({ loading: language, failed: undefined });
    try {
      const strings = await bundle(language.code);
      if (current !== request || !state.enabled) return;
      choosing = false;
      if (choice) remember(language);
      set({ shown: language, strings, loading: undefined, ...(choice ? { chosen: language } : {}) });
    } catch {
      if (current === request) {
        choosing = false;
        set({ loading: undefined, failed: language });
      }
    }
  }
  function remember(language: CryptoChatLanguage) {
    try {
      localStorage.setItem(key, language.code);
    } catch { /* The choice still applies while this chat is open. */ }
  }
  function policy(enabled: boolean) {
    if (enabled === state.enabled) return;
    if (!enabled) {
      ++request;
      choosing = false;
      cancelPending();
      set({ enabled, shown: ENGLISH, strings: new Map(), loading: undefined, failed: undefined });
      return;
    }
    set({ enabled });
    const language = state.chosen ?? state.matched ?? campaign;
    if (language && language.code !== ENGLISH.code) void show(language, false);
  }
  /** An ordinary visitor send's fields, read without changing its body. */
  function ordinary(path: string, body: string) {
    if (!sends.test(path) || !body.startsWith('{"')) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      typeof (parsed as { text?: unknown }).text === "string" &&
      Object.keys(parsed).every(field => SEND_FIELDS.has(field))) return parsed as { text: string; newCaseFrom?: unknown };
  }
  /** Notes an earlier conversation from the widget's own reads. */
  function noteEarlier(path: string, response: Response, print: string) {
    if (!response.ok || guest() !== print) return;
    if (reads.test(path)) {
      returning.add(print);
      const savedMatch = match(print);
      if (!state.enabled || state.chosen || !savedMatch?.reviewOpening) return;
      void response.clone().json().then((page: TeamConversationMessages) => {
        const thread = page?.conversation;
        const opening = page?.messages?.[0];
        if (!state.enabled || state.chosen || guest() !== print || match(print) !== savedMatch ||
          thread?.viewer !== "member" || thread.encryption || thread.previousConversation ||
          path !== `${base}/conversations/${thread.id}/messages` || page.nextBefore !== null ||
          opening?.id !== "1" || opening.author !== thread.member || typeof opening.text !== "string") return;
        keep({ guest: print, code: cryptoLanguage(firstMessageLanguage(opening.text, preferences())) ?? campaign ?? ENGLISH });
      }, () => {});
    }
    else if (path === `${base}/conversations/status`)
      void response.clone().json().then(
        (status: { mine?: unknown } | null) => { if (typeof status?.mine === "string" && guest() === print) returning.add(print); },
        () => {},
      );
  }

  return {
    get state() {
      return state;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The visitor picked a language from the list. */
    choose(code: string) {
      const language = isCryptoLanguage(code) ? cryptoLanguage(code) : undefined;
      return language && state.enabled ? show(language, true) : Promise.resolve();
    },
    t: (text: CryptoChatString, values?: Readonly<Record<string, string>>) => cryptoChatText(state, text, values),
    /** The English source of a string from any bundle loaded in this chat. */
    english: (text: string) => english.get(text),
    entryCopy: () => entryCopy(state.enabled
      ? state.chosen?.code ?? state.matched?.code ?? campaign?.code ?? deviceChatLanguage(globalThis.navigator?.languages ?? [])
      : "en"),
    /** The widget's transport: it reads the flag from each policy answer and adds the
     * chat's language to ordinary sends. Every other request passes through as it was. */
    transport(inner: typeof fetch = fetch): typeof fetch {
      return async (input, init) => {
        let url: URL | undefined;
        try {
          if (typeof input === "string") url = new URL(input);
        } catch { /* Not an API address. */ }
        if (url?.origin !== api) return inner(input, init);
        if (url.pathname === `${base}/auth/policy` && (init?.method ?? "GET") === "GET") {
          const response = await inner(input, init);
          if (response.ok)
            await response.clone().json().then(
              (answer: { cryptoChatLanguage?: unknown } | null) => policy(answer?.cryptoChatLanguage === true),
              () => {},
            );
          return response;
        }
        if (init?.method !== "POST" || typeof init.body !== "string") {
          const print = guest();
          const response = await inner(input, init);
          if ((init?.method ?? "GET") === "GET") noteEarlier(url.pathname, response, print);
          return response;
        }
        const send = state.enabled ? ordinary(url.pathname, init.body) : undefined;
        if (!send) return inner(input, init);
        const guess = first(url.pathname, send);
        const code = (state.chosen ?? state.matched ?? guess?.code ?? campaign)?.code;
        // The visitor's text keeps its exact bytes; only the leading field is new.
        const sent = inner(input, code ? { ...init, body: `{"preferredLanguage":${JSON.stringify(code)},${init.body.slice(1)}` } : init);
        if (guess) void sent.then(response => response.ok ? keep(guess) : void (pending === guess && (pending = undefined)),
          () => void (pending === guess && (pending = undefined)));
        return sent;
      };
    },
  };
}
