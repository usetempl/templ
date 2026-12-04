import { simulate, type Rng } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_LANGUAGES, CRYPTO_LANGUAGE_CODES, cryptoLanguage } from "@templ/chat/crypto-languages";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import { afterEach, expect, vi } from "vitest";
import { CRYPTO_DESK, cryptoDeskLink } from "./crypto-desk";
import portuguese from "../../public/chat-languages/pt-BR.json";
import { CRYPTO_CHAT_STRINGS } from "./crypto-chat-strings";
import { checkedLanguageBundle, createCryptoChatLanguage, type CryptoChatLanguageStore } from "./crypto-chat-language";
import { deviceChatLanguage } from "./crypto-chat-entry";
import { cryptoChatMemberText } from "./crypto-chat-member-text";
import { firstMessageLanguage } from "./crypto-chat-language-match";
import { cryptoLanguagePickers } from "./crypto-chat-language-picker";
import { localizeCryptoChat } from "./crypto-chat-localizer";
import type { TailHost } from "./support-widget";

// The self-hosted desk is unconfigured until the operator chooses a workspace.
vi.mock("@templ/chat/support-models", async (original) => ({
  ...await original<typeof import("@templ/chat/support-models")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000001",
}));

const API = "https://support.example.org";
const BASE = `${API}/widget/${CRYPTO_SUPPORT_WORKSPACE}`;
const NEIGHBOR = `${API}/widget/01990000-0000-7000-8000-000000000002`;
const THREAD = `tc-${"0123456789abcdef".repeat(2)}`;
const SAVED = `templ:support-language:v1:${CRYPTO_SUPPORT_WORKSPACE}`;
const TOKENS = /\{[a-zA-Z]\w*\}/g;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ADDRESS = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";

type Sent = { input: string; init?: RequestInit };
/** The offline bundles keep every token; a visible prefix stands in for a translation. */
const translation = (code: string, english: string) => `[${code}] ${english}`;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, composed: true, cancelable: true, ...init }));

function staticFiles(paths: string[]): typeof fetch {
  return async input => {
    const path = String(input);
    paths.push(path);
    const code = /^\/chat-languages\/([\w-]+)\.json$/.exec(path)?.[1];
    if (!code || code === "en" || !CRYPTO_LANGUAGE_CODES.has(code)) return json({}, 404);
    return json(Object.fromEntries(CRYPTO_CHAT_STRINGS.map(text => [text, translation(code, text)])));
  };
}
function service(flag: () => unknown, sent: Sent[]): typeof fetch {
  return async (input, init) => {
    sent.push({ input: String(input), init });
    if (String(input) !== `${BASE}/auth/policy`) return json({ conversation: { id: THREAD } });
    const value = flag();
    return json({ minimumLevel: "anyone", ...(value === undefined ? {} : { cryptoChatLanguage: value }) });
  };
}
async function enable(store: CryptoChatLanguageStore) {
  await store.transport(service(() => true, []))(`${BASE}/auth/policy`, { method: "GET", credentials: "omit", cache: "no-store" });
  await vi.waitFor(() => expect(store.state.enabled).toBe(true));
}
function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "", attributes: Record<string, string> = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

simulate("the crypto desk adds only the chat's language to ordinary sends", async draw => {
  // A device language is never a choice.
  Object.defineProperty(navigator, "language", { value: draw.pick(["fr-FR", "ar-EG", "ja-JP"]), configurable: true });
  const files: string[] = [];
  const sent: Sent[] = [];
  let flag: unknown;
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles(files));
  const transport = store.transport(service(() => flag, sent));
  const codes = [...CRYPTO_LANGUAGE_CODES];
  const texts = [
    ...draw.shuffle(CRYPTO_CHAT_STRINGS).slice(0, 3),
    draw.text(["a", "é", "日", "😀", '"', "\\", "{", "}", "<", "‮", " ", "\n"], draw.int(1, 40)),
    '{"preferredLanguage":"xx"}',
  ];
  for (let step = 0; step < 40; step++) {
    const roll = draw.int(0, 9);
    if (roll === 0) {
      flag = draw.pick([true, false, "true", 1, undefined]);
      const init: RequestInit = { method: "GET", credentials: "omit", cache: "no-store" };
      await transport(`${BASE}/auth/policy`, init);
      expect(sent.at(-1)!.init).toBe(init);
      await vi.waitFor(() => expect(store.state.enabled).toBe(flag === true));
      continue;
    }
    if (roll === 1) {
      const code = draw.pick([...draw.shuffle(codes).slice(0, 3), "en", "xx", "EN", "fr-FR", "__proto__"]);
      const before = store.state.chosen;
      await store.choose(code);
      expect(store.state.chosen).toBe(store.state.enabled && CRYPTO_LANGUAGE_CODES.has(code) ? cryptoLanguage(code) : before);
      continue;
    }
    const text = draw.pick(texts);
    const clientId = `w-${step}`;
    const [path, body, ordinary] = draw.pick<[string, object | undefined, boolean]>([
      ["/conversations/ask", { text, clientId }, true],
      ["/conversations/ask", { text, clientId, context: { app: { page: "/swap" } }, contextConsent: true }, true],
      ["/conversations/ask", { text, clientId, newCaseFrom: THREAD }, true],
      [`/conversations/${THREAD}/messages`, { text, clientId }, true],
      ["/conversations/ask", { handoff: { by: "member" } }, false],
      ["/conversations/ask", { encryptedRecord: text, validationReceipt: "receipt" }, false],
      ["/conversations/ask", { text, clientId, lead: { email: "visitor@example.com" } }, false],
      ["/conversations/ask", { text, clientId, installCheck: "check" }, false],
      [`/conversations/${THREAD}/messages`, undefined, false],
      [`/conversations/${THREAD}/workflow`, { action: "ask-person" }, false],
    ]);
    const origin = draw.pick([BASE, BASE, BASE, NEIGHBOR, `https://example.com/widget/${CRYPTO_SUPPORT_WORKSPACE}`]);
    const init: RequestInit = body
      ? { method: "POST", credentials: "omit", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : { method: "GET", credentials: "omit", cache: "no-store" };
    await transport(origin + path, init);
    const forwarded = sent.at(-1)!;
    expect(forwarded.input).toBe(origin + path);
    // A choice comes first; without one, the first message's match.
    const code = store.state.enabled ? (store.state.chosen ?? store.state.matched)?.code : undefined;
    if (ordinary && origin === BASE && code) {
      const original = init.body as string;
      // Only the leading field is new; the visitor's text keeps its exact bytes.
      expect(forwarded.init!.body).toBe(`{"preferredLanguage":${JSON.stringify(code)},${original.slice(1)}`);
      expect(JSON.parse(forwarded.init!.body as string)).toEqual({ preferredLanguage: code, ...body });
      expect({ ...forwarded.init, body: original }).toEqual(init);
    } else expect(forwarded.init).toBe(init);
  }
  const saved = localStorage.getItem(SAVED);
  expect(store.state.chosen ? saved === store.state.chosen.code : saved === null).toBe(true);
  for (const path of files) expect(path).toMatch(/^\/chat-languages\/[\w-]+\.json$/);
});

simulate("rapid language changes use the newest choice even if older requests finish later", async draw => {
  const resume: (() => void)[] = [];
  const files = staticFiles([]);
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, async (input, init) => {
    await new Promise<void>(resolve => resume.push(resolve));
    init?.signal?.throwIfAborted();
    return files(input, init);
  });
  await enable(store);
  const first = draw.pick(["fr", "ar", "ja"]);
  const selections = [store.choose(first), store.choose("de"), store.choose(first)];
  for (const resolve of draw.shuffle(resume)) resolve();
  await Promise.all(selections);
  expect(store.state.shown.code).toBe(first);
  expect(store.state.chosen?.code).toBe(first);
  expect(store.state.failed).toBeUndefined();
}, { runs: 3 });

simulate("an incomplete update keeps the last working language and can be retried", async draw => {
  const files = staticFiles([]);
  const code = draw.pick(["ar", "fr", "ja", "pt-BR"]);
  let truncated = false;
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, (input, init) =>
    truncated ? Promise.resolve(json({ Send: "Send" })) : files(input, init));
  await enable(store);
  await store.choose("de");
  truncated = true;
  await store.choose(code);
  expect(store.state.failed?.code).toBe(code);
  expect(store.state.shown.code).toBe("de");
  expect(store.state.chosen?.code).toBe("de");
  truncated = false;
  await store.choose(code);
  expect(store.state.shown.code).toBe(code);
  expect(store.state.failed).toBeUndefined();
}, { runs: 4 });

simulate("language bundles keep only exact plain-text entries with the same tokens", draw => {
  const valid: [string, string][] = [];
  const bundle: Record<string, unknown> = { "Not on the crypto desk": "Pas sur le guichet" };
  for (const source of draw.shuffle([...new Set(CRYPTO_CHAT_STRINGS)]).slice(0, 30)) {
    const tokens = source.match(TOKENS) ?? [];
    const kind = draw.int(0, 7);
    if (kind <= 2) {
      const text = `  ${draw.text("абвگ文é", draw.int(1, 6))} ${draw.shuffle(tokens).join(" ")} `;
      bundle[source] = text;
      valid.push([source, text.trim()]);
    } else if (kind === 3) bundle[source] = tokens.length ? draw.text("xyz", 5) : " ";
    else if (kind === 4) bundle[source] = `${source}‮`;
    else if (kind === 5) bundle[source] = `${source}\u0007`;
    else if (kind === 6) bundle[source] = draw.pick([42, null, ["text"], { text: source }]);
    else bundle[source] = `${source} {extra}`;
  }
  const parsed: unknown = JSON.parse(JSON.stringify(bundle).replace(/^\{/, '{"__proto__":"x",'));
  if (!valid.length) expect(() => checkedLanguageBundle(parsed)).toThrow();
  else expect([...checkedLanguageBundle(parsed)].sort()).toEqual(valid.sort());
  for (const invalid of [[], "text", null, 7]) expect(() => checkedLanguageBundle(invalid)).toThrow();
});

/** A hosted crypto chat as the widget draws it, with message content that reads like interface text. */
function hostedChat(draw: Rng) {
  const pick = () => draw.pick(CRYPTO_CHAT_STRINGS);
  const widget = make("div", "", "", { "data-templ-support": "" });
  document.body.append(widget);
  const root = widget.attachShadow({ mode: "open" });
  const panel = make("section", "panel conversation-chat shared-chat", "", { "aria-label": "Crypto Help Desk" });
  const head = make("div", "head");
  const title = make("strong", "", "Crypto Help Desk");
  const summary = make("summary", "", "", { "aria-label": "Menu", "aria-description": "People and conversation settings" });
  const menu = make("div", "chat-menu");
  const verify = make("button", "", "Verify wallet", { "aria-label": "Verify wallet" });
  const tools = make("div", "tools");
  tools.append(verify);
  const section = make("section", "drawer-section");
  const heading = make("h3", "", "Wallet verification");
  const share = make("button", "quiet drawer-primary", "Verify and share address");
  const address = make("bdi", "", ADDRESS);
  const remove = make("button", "wallet-remove", "", { "aria-label": `Remove wallet ${ADDRESS}` });
  section.append(heading, share, address, remove);
  menu.append(tools, section);
  const details = make("details", "chat-options");
  details.append(summary, menu);
  head.append(title, details);
  const body = make("div", "body");
  const intro = make("strong", "", "Ask about Bitcoin, Solana, Ethereum, layer 2s, DeFi or wallets.");
  const empty = make("div", "chat-empty");
  empty.append(intro);
  const messages = make("div", "messages", "", { role: "log" });
  const date = [draw.int(1, 28), draw.pick(MONTHS)] as const;
  const dayText = `${date[0]} ${date[1]}`;
  const day = make("div", "chat-day", dayText);
  const content = { visitor: pick(), assistant: pick(), team: pick(), followUp: pick(), shared: pick(), prompt: pick() };
  const you = make("small", "", "You");
  const sending = make("span", "state", "Sending…");
  const own = make("div", "message own");
  const instant = new Date(2026, MONTHS.indexOf(date[1]), date[0], 15, 45);
  const timestamp = make("time", "", "3:45 PM", { datetime: instant.toISOString() });
  own.append(you, content.visitor, timestamp, sending);
  const agent = make("small", "", "AI agent");
  const assistant = make("div", "message", "", { "data-assistant": "" });
  assistant.append(agent, content.assistant, make("time", "", "3:46 PM"));
  const flag = make("button", "flag", "", { "data-tip": "Report this answer", "aria-label": "Report this answer" });
  assistant.append(flag);
  const teamName = make("small", "", "Team");
  const team = make("div", "message");
  team.append(teamName, content.team);
  const customName = draw.pick(["Close", "You", "Wallet", "Sent"]);
  const namedAuthor = make("small", "", customName);
  const teamBadge = make("span", "tag", "Team");
  namedAuthor.append(" ", teamBadge);
  const namedReply = make("div", "message");
  namedReply.append(namedAuthor, content.team);
  const typingLabel = make("small", "", "AI assistant");
  const typing = make("div", "message typing tail", "", { "data-state": "typing agent" });
  typing.append(typingLabel);
  const received = make("div", "system tail", "Received.", { "data-state": "received" });
  const minutes = draw.int(2, 59);
  const waitText = `The team usually replies in about ${minutes} minutes.`;
  const wait = make("div", "system tail", waitText);
  const followUp = make("div", "system nudge tail", content.followUp);
  const sharedTitle = make("h3", "", "Details you shared (1)");
  const sharedLabel = make("b", "", "Wallet");
  const sharedValue = make("span", "", content.shared);
  const row = make("div", "row");
  row.append(sharedLabel, sharedValue);
  const sharedList = make("section", "shared-list");
  sharedList.append(sharedTitle, row);
  const shared = make("div", "system tail shared-tail");
  shared.append(sharedList);
  messages.append(day, own, assistant, team, namedReply, typing, received, wait, followUp, shared);
  const prompt = make("button", "", content.prompt);
  const suggestions = make("div", "suggestions");
  suggestions.append(prompt);
  body.append(empty, messages, suggestions);
  const error = make("p", "error", "", { role: "alert" });
  const draft = make("textarea", "", "", {
    "aria-label": "Message to the support team", "aria-description": "Enter sends. Shift+Enter adds a new line.", placeholder: "Message",
  });
  draft.value = draw.pick([pick(), draw.text("I lost 0.5 ETH 😀 ", draw.int(1, 30))]);
  const send = make("button", "send", "", { "aria-label": "Send" });
  const composer = make("div", "composer");
  composer.append(draft, send);
  const form = make("form", "form");
  form.append(composer);
  panel.append(head, body, error, form);
  root.append(make("style"), panel);
  const unit = (code: string) => new Intl.NumberFormat(code, { style: "unit", unit: "minute", unitDisplay: "long" }).format(minutes);
  const month = (code: string) => new Intl.DateTimeFormat(code, { day: "numeric", month: "long" }).format(instant);
  return {
    widget, root, panel, messages, section, error, draft, verify, flag,
    /** Interface text and its expected form in a language. */
    ui: [
      ...([[title, "Crypto Help Desk"], [verify, "Verify wallet"], [heading, "Wallet verification"],
        [share, "Verify and share address"], [intro, "Ask about Bitcoin, Solana, Ethereum, layer 2s, DeFi or wallets."],
        [you, "You"], [sending, "Sending…"], [agent, "AI agent"], [teamName, "Team"], [typingLabel, "AI assistant"],
        [received, "Received."], [sharedLabel, "Wallet"], [teamBadge, "Team"]] as const).map(([node, english]) =>
        [node, (code: string) => code === "en" ? english : translation(code, english)] as const),
      [wait, (code: string) => code === "en" ? waitText : `[${code}] The team usually replies in about ${unit(code)}.`] as const,
      [sharedTitle, (code: string) => code === "en" ? "Details you shared (1)"
        : `[${code}] Details you shared (${new Intl.NumberFormat(code).format(1)})`] as const,
      [timestamp, (code: string) => code === "en" ? "3:45 PM" : new Intl.DateTimeFormat(code, { hour: "numeric", minute: "2-digit" }).format(instant)] as const,
      [day, (code: string) => code === "en" ? dayText : month(code)] as const,
    ],
    /** Message content, addresses and typed input, each with the only text it may hold. */
    content: [
      [own.childNodes[1], content.visitor], [assistant.childNodes[1], content.assistant], [team.childNodes[1], content.team],
      [followUp.firstChild!, content.followUp], [sharedValue.firstChild!, content.shared], [prompt.firstChild!, content.prompt],
      [address.firstChild!, ADDRESS], [namedAuthor.firstChild!, customName], [assistant.querySelector("time")!.firstChild!, "3:46 PM"],
    ] as const,
    /** Names the widget, its styles and the hosted page look up in English. */
    named: [[panel, "Crypto Help Desk"], [summary, "Menu"], [verify, "Verify wallet"], [remove, `Remove wallet ${ADDRESS}`],
      [draft, "Message to the support team"], [send, "Send"]] as const,
    described: [[summary, "People and conversation settings"], [draft, "Enter sends. Shift+Enter adds a new line."]] as const,
  };
}

simulate("switching language rewrites only the hosted chat's own interface text", async draw => {
  const files: string[] = [];
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles(files));
  const chat = hostedChat(draw);
  const original = chat.panel.outerHTML;
  const dispose = localizeCryptoChat(chat.root, store);
  await enable(store);
  const draft = chat.draft.value;
  chat.draft.focus();
  const [start, end] = [draw.int(0, draft.length), draft.length];
  chat.draft.setSelectionRange(start, end);
  const copy = make("button", "quiet");
  chat.section.append(copy);
  copy.textContent = chat.verify.textContent;
  const order = [...draw.shuffle(["fr", "ar", "es", "ja", "fa"]), ...Array.from({ length: draw.int(0, 3) }, () => draw.pick(["fr", "ar", "en"])), "en"];
  for (const code of order) {
    await store.choose(code);
    await settle();
    const shown = (english: string) => code === "en" ? english : translation(code, english);
    if (draw.chance(0.6)) {
      // The widget reads its alert back in English, for example to clear an outage line.
      chat.error.textContent = "Support is unavailable. Try again.";
      await settle();
      expect(chat.error.firstChild?.textContent).toBe(shown("Support is unavailable. Try again."));
      expect(chat.error.textContent).toBe("Support is unavailable. Try again.");
      if (chat.error.textContent === "Support is unavailable. Try again.") chat.error.textContent = "";
      expect(chat.error.childNodes.length).toBe(0);
    }
    const line = make("div", "system tail", "Your message is saved. The team can reply here.", { "data-state": "wait" });
    chat.messages.append(line);
    if (draw.chance(0.5)) copy.textContent = chat.verify.textContent;
    await settle();
    expect(line.textContent).toBe(shown("Your message is saved. The team can reply here."));
    expect(copy.textContent).toBe(shown("Verify wallet"));
    line.remove();
    for (const [node, expected] of chat.ui) expect(node.textContent, code).toBe(expected(code));
    for (const [node, text] of chat.content) expect(node.textContent).toBe(text);
    expect(chat.flag.getAttribute("data-tip")).toBe(shown("Report this answer"));
    expect(chat.draft.value).toBe(draft);
    expect([chat.draft.selectionStart, chat.draft.selectionEnd]).toEqual([start, end]);
    expect(chat.root.activeElement).toBe(chat.draft);
    expect(chat.draft.getAttribute("placeholder")).toBe(shown("Message"));
    for (const [node, english] of chat.named) {
      expect(node.getAttribute("aria-label")).toBe(english);
      const label = node.getAttribute("aria-labelledby");
      if (code === "en") expect(label).toBeNull();
      else expect(chat.root.querySelector(`#${label}`)?.textContent).toBe(shown(english));
    }
    for (const [node, english] of chat.described) {
      const description = node.getAttribute("aria-describedby");
      if (code === "en") expect(description).toBeNull();
      else expect(chat.root.querySelector(`#${description}`)?.textContent).toBe(shown(english));
    }
    expect(chat.root.querySelector('button[aria-label="Verify wallet"]')).toBe(chat.verify);
    expect(chat.root.querySelector('textarea[aria-label="Message to the support team"]')).toBe(chat.draft);
    expect(chat.widget.getAttribute("dir")).toBe(code === "en" ? null : cryptoLanguage(code)!.dir);
    expect(chat.widget.getAttribute("lang")).toBe(code === "en" ? null : code);
  }
  copy.remove();
  expect(chat.panel.outerHTML).toBe(original);
  dispose();
  expect(Object.hasOwn(chat.error, "textContent")).toBe(false);
  for (const path of files) expect(path).toMatch(/^\/chat-languages\/[\w-]+\.json$/);
});

simulate("pasting a transaction ID keeps the visitor's language and text", async draw => {
  const devices = [["pt-BR", "pt-BR"], ["zh-TW", "zh-Hant"], ["zh-CN", "zh-Hans"], ["fr-CA", "fr"],
    ["sr-Latn", "sr-Latn"], ["pt-PT", "pt-PT"], ["und-XXXXX", "en"]] as const;
  for (const [tag, code] of devices) expect(deviceChatLanguage([tag])).toBe(code);
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]));
  await enable(store);
  await store.choose(draw.pick(["fr", "pt-BR"]));
  const id = draw.text("0123456789abcdef", 64);
  for (const text of [id, "TxID: 0x" + id, "https://mempool.space/tx/" + id])
    expect(await cryptoChatMemberText(text)).toBe(text);
  expect(["fr", "pt-BR"]).toContain(store.state.shown.code);
}, { runs: 4 });

simulate("the language picker searches, pages and chooses by keyboard without leaving the chat", async draw => {
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]));
  const widget = document.createElement("div");
  document.body.append(widget);
  const root = widget.attachShadow({ mode: "open" });
  const panel = make("section", "panel conversation-chat shared-chat");
  const menu = make("div", "chat-menu");
  const tools = make("div", "tools");
  const people = make("section", "drawer-section drawer-people");
  menu.append(tools, people);
  const details = make("details", "chat-options");
  details.append(make("summary"), menu);
  const empty = make("div", "chat-empty");
  empty.append(make("strong", "", "Ask about Bitcoin, Solana, Ethereum, layer 2s, DeFi or wallets."));
  const body = make("div", "body");
  body.append(empty);
  const draft = make("textarea");
  const typed = draw.text("gm wen refund 😀 ", draw.int(1, 20));
  draft.value = typed;
  panel.append(details, body, draft);
  const style = make("style");
  root.append(style, panel);
  const lifetime = new AbortController();
  const host = {
    el: (tag: string, text?: string, className?: string) => make(tag as "div", className, text),
    style,
    icon: () => document.createElementNS("http://www.w3.org/2000/svg", "svg"),
    lifetime: lifetime.signal,
    draft,
  } as unknown as TailHost;
  const refresh = cryptoLanguagePickers(host, tools, store);
  refresh();
  const section = menu.querySelector<HTMLElement>(".crypto-language-section")!;
  const pickers = [section.querySelector<HTMLElement>(".crypto-language")!];
  expect(empty.children).toHaveLength(1);
  const welcome = empty.querySelector<HTMLButtonElement>("button.crypto-welcome")!;
  expect(welcome.getAttribute("aria-label")).toBe("Message to the support team");
  expect(welcome.querySelector("img")?.getAttribute("src")).toBe("/art/crypto-welcome-key.webp");
  expect(empty.textContent).toBe("");
  welcome.click();
  expect(root.activeElement).toBe(draft);
  refresh();
  expect(empty.firstElementChild).toBe(welcome);
  expect(section.nextElementSibling).toBe(people);
  expect([section.hidden, ...pickers.map(picker => picker.hidden)]).toEqual([true, true]);
  await enable(store);
  expect([section.hidden, ...pickers.map(picker => picker.hidden)]).toEqual([false, false]);
  const escapes: string[] = [];
  panel.addEventListener("keydown", event => escapes.push(event.key));
  for (const picker of pickers) {
    const trigger = picker.querySelector("button")!;
    const search = picker.querySelector("input")!;
    const tap = () => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    };
    draft.focus();
    tap();
    expect(root.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    key(trigger, "Escape");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    tap();
    const transferring = vi.spyOn(root, "activeElement", "get").mockReturnValue(null);
    trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: search }));
    await Promise.resolve();
    transferring.mockRestore();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    search.focus();
    expect(root.activeElement).toBe(search);
    search.value = "français";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    picker.querySelector<HTMLElement>('[role="option"][data-code="fr"]')!.click();
    await vi.waitFor(() => expect(store.state.shown.code).toBe("fr"));
    expect(root.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  }
  for (let round = 0; round < 4; round++) {
    const picker = draw.pick(pickers);
    const trigger = picker.querySelector("button")!;
    const search = picker.querySelector("input")!;
    const list = picker.querySelector<HTMLElement>("[role=listbox]")!;
    const target = draw.pick(CRYPTO_LANGUAGES);
    const name = draw.pick([target.native, target.english, target.english.toLowerCase(), fold(target.native)]);
    const query = name.slice(0, draw.int(1, Math.min(name.length, 6)));
    trigger.focus();
    if (draw.chance(0.5)) key(trigger, query[0]);
    else trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(root.activeElement).toBe(search);
    search.value = query;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const options = [...list.querySelectorAll<HTMLElement>("[role=option]")];
    expect(options.some(option => option.dataset.code === target.code), query).toBe(true);
    let active = 0;
    for (let press = draw.int(0, 6); press > 0; press--) {
      const [step, delta] = draw.pick([["ArrowDown", 1], ["ArrowUp", -1], ["PageDown", 8], ["PageUp", -8]] as const);
      key(search, step);
      active = Math.min(Math.max(active + delta, 0), options.length - 1);
    }
    expect(search.getAttribute("aria-activedescendant")).toBe(options[active].id);
    expect(options.filter(option => option.hasAttribute("data-active"))).toEqual([options[active]]);
    // An input method's Enter finishes the word; it chooses nothing.
    key(search, "Enter", { isComposing: true });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const chosen = draw.chance(0.5) ? options[active] : options.find(option => option.dataset.code === target.code)!;
    if (chosen === options[active] && draw.chance(0.5)) key(search, "Enter");
    else chosen.click();
    await vi.waitFor(() => expect(store.state.chosen?.code).toBe(chosen.dataset.code));
    await settle();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(root.activeElement).toBe(trigger);
    for (const each of pickers) expect(each.querySelector("button")!.textContent).toContain(store.state.chosen!.native);
    expect(localStorage.getItem(SAVED)).toBe(chosen.dataset.code);
    // Escape closes only the list and keeps focus on its control.
    key(trigger, "ArrowDown");
    search.value = "qqqzzzxx";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(list.querySelectorAll("[role=option]").length).toBe(0);
    expect(search.hasAttribute("aria-activedescendant")).toBe(false);
    expect(picker.querySelector(".crypto-language-panel [role=status]")!.textContent).toBe(store.t("No languages found"));
    key(search, "Escape");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(root.activeElement).toBe(trigger);
  }
  expect(escapes).not.toContain("Escape");
  expect(draft.value).toBe(typed);
  lifetime.abort();
});

/** First messages a visitor might send, and the one listed language each is written in. */
const FIRST_MESSAGES: [string, string | undefined][] = [
  ["Olá, não consigo sacar meu dinheiro da carteira", "pt-BR"],
  ["como comprar bitcoin e depois como guardar", "pt-BR"],
  ["onde comprar bitcoin e guardar?", "pt-BR"],
  ["como comprar bitcoin y después guardarlo", "es"],
  ["donde comprar bitcoin y como guardarlo", "es"],
  ["come comprare bitcoin e poi conservarlo", "it"],
  ["como comprar bitcoin", "pt-BR"],
  ["como comprar bitcoin?", "pt-BR"],
  ["¿Cómo comprar bitcoin?", "es"],
  ["Oi, estou tentando fazer um swap e não funciona", "pt-BR"],
  ["Olá, estou a tentar levantar o dinheiro mas não consigo", "pt-PT"],
  ["O ecrã da carteira ficou em branco e não sei o que fazer", "pt-PT"],
  ["Hola, no puedo retirar mis fondos de la billetera", "es"],
  ["¿Por qué mi transacción está pendiente?", "es"],
  ["¿Se completó esta transacción de Ethereum? ¿Cuánto se pagó en comisión? ¿Se realizó la operación que intentaba hacer?", "es"],
  ["Cuánto pagué en comisiones", "es"],
  ["Quanto paguei de taxa na minha carteira?", "pt-BR"],
  ["Bonjour, je ne peux pas retirer mes fonds du portefeuille", "fr"],
  ["Pourquoi ma transaction est bloquée ?", "fr"],
  ["Hallo, ich kann meine Coins nicht abheben", "de"],
  ["Warum ist meine Transaktion noch offen?", "de"],
  ["Ciao, non riesco a prelevare i miei soldi", "it"],
  ["Mi aiutate?", "it"],
  ["Perché la mia transazione non è ancora confermata?", "it"],
  ["Merhaba, cüzdanımdan para çekemiyorum", "tr"],
  ["Cześć, nie mogę wypłacić środków z portfela", "pl"],
  ["Xin chào, tôi không rút được tiền", "vi"],
  ["Hi, I can't withdraw my funds from the wallet", "en"],
  ["Why is my transaction still pending?", "en"],
  ["ウォレットから送金できません", "ja"],
  ["MetaMaskでスワップしたのに届かない", "ja"],
  ["我的钱包转账没有到账", "zh-Hans"],
  ["为什么交易一直显示处理中", "zh-Hans"],
  ["我的錢包轉帳沒有到帳", "zh-Hant"],
  ["為什麼交易一直顯示處理中", "zh-Hant"],
  ["지갑에서 출금이 안 돼요", "ko"],
  ["Здравствуйте, не могу вывести деньги с кошелька", "ru"],
  ["Почему транзакция не проходит?", "ru"],
  ["Привіт, не можу вивести гроші з гаманця", "uk"],
  ["Здравей, не мога да изтегля парите си", "bg"],
  ["مرحبا، لا أستطيع سحب أموالي من المحفظة", "ar"],
  ["سلام، نمی‌توانم پولم را از کیف پول برداشت کنم", "fa"],
  ["میں اپنے والیٹ سے رقم نہیں نکال سکتا", "ur"],
  ["שלום, אני לא מצליח למשוך כסף מהארנק", "he"],
  ["मेरा वॉलेट काम नहीं कर रहा है", "hi"],
  ["ฉันถอนเงินไม่ได้", "th"],
  ["Γεια σας, δεν μπορώ να κάνω ανάληψη", "el"],
  ["你好", "zh-Hans"],
  ["ok", undefined],
  ["gm wen", undefined],
  ["Hallo", "de"],
  ["Сайн байна уу", "mn"],
  ["Miten voin palauttaa lompakkoni?", "fi"],
  ["Ako si môžem obnoviť peňaženku?", "sk"],
  ["كيف أشتري بيتكوين؟", "ar"],
  ["ฉันจะซื้อบิตคอยน์ได้อย่างไร", "th"],
  ["Bagaimana cara memulihkan dompet saya?", "id"],
  ["Њива", "mk"],
  ["سلام", "ar"],
  ["Hola привет", "ru"],
  ["Не могу withdraw from my wallet", "en"],
  ["😀👍", undefined],
  ["USDC ETH SOL", undefined],
  [ADDRESS, undefined],
  ["0x52908400098527886E0F7030069857D2E4169EE7", undefined],
  ["0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060", undefined],
  ["```const balance = await provider.getBalance(address)```", undefined],
  ["https://usetempl.com/help/crypto", undefined],
];
/** Addresses, hashes, links, code, amounts, tickers and names that say nothing about the language. */
const NOISE = [
  ADDRESS, "0x52908400098527886E0F7030069857D2E4169EE7", "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV", "https://basescan.org/tx/0xabc",
  "`await wallet.signMessage()`", "0.5", "1,250.00", "USDC", "ETH", "MetaMask", "PancakeSwap", "😀", "1inch", "visitor@example.com", "#42",
];

simulate("first messages use language evidence before browser preferences", draw => {
  for (const [text, code] of draw.shuffle(FIRST_MESSAGES)) {
    expect(firstMessageLanguage(text), text).toBe(code);
    // Material that is not prose changes nothing, wherever it sits.
    const words = text.split(" ");
    for (let added = draw.int(1, 3); added > 0; added--) words.splice(draw.int(0, words.length), 0, draw.pick(NOISE));
    const noisy = words.join(draw.pick([" ", "  ", "\n"]));
    expect(firstMessageLanguage(noisy), noisy).toBe(code);
  }
  for (const [text, browser, code] of [
    ["hallo", "de-DE", "de"], ["hallo", "nl-NL", "nl"], ["salut", "ro-RO", "ro"],
    ["سلام", "fa-IR", "fa"], ["سلام", "ur-PK", "ur"], ["سلام", "ja-JP", "ar"],
    ["Њива", "sr-Cyrl", "sr-Cyrl"], ["Hola привет", "es-ES", "es"], ["Hola привет", "ru-RU", "ru"],
    ["नमस्ते", "ne-NP", "ne"], ["ሰላም", "ti", "ti"], ["গ্যাস fee", "bn-BD", "bn"],
    ["ayúdame", "en-US", "es"], ["BONJOUR!", "de-DE", "fr"], ["我的 wallet", "en-US", "zh-Hans"],
  ]) expect(firstMessageLanguage(text, [browser]), text).toBe(code);
  for (const text of NOISE) expect(firstMessageLanguage(text), text).toBeUndefined();
  for (const text of ["bitcoin?", "btc USDC", "https://bitcoin.org/", "OK"])
    expect(firstMessageLanguage(text, ["de-DE"])).toBeUndefined();
  // Any text gives a listed language or none, the same way each time.
  const alphabet = ["a", "e", "ã", "ß", "ı", "и", "і", "ы", "ی", "ي", "ے", "日", "の", "한", "ก", "א", "ह", "😀", "0", " ", "\n", "`", "'"];
  for (let round = 0; round < 40; round++) {
    const text = draw.text(alphabet, draw.int(0, 60));
    const found = firstMessageLanguage(text);
    if (found !== undefined) expect(CRYPTO_LANGUAGE_CODES.has(found)).toBe(true);
    expect(firstMessageLanguage(text)).toBe(found);
  }
});

const GUEST = `templ:support-guest:v1:${CRYPTO_SUPPORT_WORKSPACE}`;
const GUEST_THREAD = `templ:support-guest-thread:v1:${CRYPTO_SUPPORT_WORKSPACE}`;
const MATCH = `templ:support-language-match:v1:${CRYPTO_SUPPORT_WORKSPACE}`;
const credential = (draw: Rng) => draw.text("0123456789abcdef", 64);
const preferred = (sent: Sent) => {
  const body = typeof sent.init?.body === "string" ? JSON.parse(sent.init.body) as { preferredLanguage?: string } : undefined;
  return body?.preferredLanguage;
};
const post = (body: object): RequestInit =>
  ({ method: "POST", credentials: "omit", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

simulate("the first new message sets one guest's chat language once, behind any choice", async draw => {
  const tie = draw.chance(0.5)
    ? draw.pick([["سلام", "fa", "fa-IR"], ["salut", "ro", "ro-RO"], ["Hola привет", "es", "es-ES"]])
    : undefined;
  const [text, code] = tie ?? draw.pick(FIRST_MESSAGES.filter(([, code]) => code && code !== "en"));
  const files: string[] = [];
  const sent: Sent[] = [];
  const guest = credential(draw);
  localStorage.setItem(GUEST, guest);
  let store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles(files));
  let transport = store.transport(service(() => true, sent));
  await enable(store);
  const browser = tie && vi.spyOn(navigator, "languages", "get").mockReturnValue([tie[2]]);
  try { await transport(`${BASE}/conversations/ask`, post({ text, clientId: "w-1" })); }
  finally { browser?.mockRestore(); }
  // The language rides on the first request itself, before its interface loads.
  expect(preferred(sent.at(-1)!)).toBe(code);
  expect(JSON.parse(sent.at(-1)!.init!.body as string).text).toBe(text);
  await vi.waitFor(() => expect(store.state.shown.code).toBe(code));
  expect(store.state.matched?.code).toBe(code);
  expect(store.state.chosen).toBeUndefined();
  expect(localStorage.getItem(SAVED)).toBeNull();
  const kept = localStorage.getItem(MATCH)!;
  expect(JSON.parse(kept)).toEqual({ v: 3, guest: expect.stringMatching(/^[0-9a-f]{16}$/), code });
  // Only a fingerprint is kept, never the credential or the message.
  expect(kept).not.toContain(guest);
  expect(kept).not.toContain(text);
  localStorage.setItem(GUEST_THREAD, THREAD);
  // Later turns in any language keep it; the first message is read only once.
  const later = draw.pick(FIRST_MESSAGES.filter(([, other]) => other && other !== code))[0];
  await transport(`${BASE}/conversations/${THREAD}/messages`, post({ text: later, clientId: "w-2" }));
  expect(preferred(sent.at(-1)!)).toBe(code);
  await transport(`${BASE}/conversations/ask`, post({ text: later, clientId: "w-3", newCaseFrom: THREAD }));
  expect(preferred(sent.at(-1)!)).toBe(code);
  expect(localStorage.getItem(MATCH)).toBe(kept);

  // The same guest returns: the match applies to sends even before its interface loads.
  const stalled: typeof fetch = () => new Promise(() => {});
  store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, stalled);
  transport = store.transport(service(() => true, sent));
  expect(store.state.matched?.code).toBe(code);
  await enable(store);
  expect(store.state.loading?.code).toBe(code);
  expect(store.state.shown.code).toBe("en");
  await transport(`${BASE}/conversations/${THREAD}/messages`, post({ text: later, clientId: "w-4" }));
  expect(preferred(sent.at(-1)!)).toBe(code);

  // An explicit choice comes first, and its key stays the only saved choice.
  store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles(files));
  transport = store.transport(service(() => true, sent));
  await enable(store);
  const choice = draw.pick(["en", "de", "ar"].filter(other => other !== code));
  await store.choose(choice);
  await transport(`${BASE}/conversations/${THREAD}/messages`, post({ text, clientId: "w-5" }));
  expect(preferred(sent.at(-1)!)).toBe(choice);
  expect(localStorage.getItem(SAVED)).toBe(choice);
  expect(localStorage.getItem(MATCH)).toBe(kept);

  // Another guest on this device has no match and gets its own first reading.
  localStorage.removeItem(SAVED);
  localStorage.setItem(GUEST, credential(draw));
  localStorage.removeItem(GUEST_THREAD);
  store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles(files));
  transport = store.transport(service(() => true, sent));
  expect(store.state.matched).toBeUndefined();
  await enable(store);
  await transport(`${BASE}/conversations/ask`, post({ text: "Why is my transaction still pending?", clientId: "w-6" }));
  expect(preferred(sent.at(-1)!)).toBe("en");
  expect(JSON.parse(localStorage.getItem(MATCH)!).guest).not.toBe(JSON.parse(kept).guest);
  for (const path of files) expect(path).toMatch(/^\/chat-languages\/[\w-]+\.json$/);
  for (const { input } of sent) expect(input.startsWith(`${BASE}/`)).toBe(true);
}, { runs: 6 });

simulate("a saved choice, an earlier conversation or the policy turned off leave the first message unread", async draw => {
  const [text] = draw.pick(FIRST_MESSAGES.filter(([, code]) => code && code !== "en"));
  const sent: Sent[] = [];
  localStorage.setItem(GUEST, credential(draw));
  const reason = draw.pick(["saved", "thread", "status", "read", "off", "reply", "new case"] as const);
  if (reason === "saved") localStorage.setItem(SAVED, "de");
  if (reason === "thread") localStorage.setItem(GUEST_THREAD, THREAD);
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]));
  const transport = store.transport(async (input, init) => {
    sent.push({ input: String(input), init });
    if (String(input) === `${BASE}/auth/policy`) return json({ minimumLevel: "anyone", cryptoChatLanguage: reason !== "off" });
    if (String(input) === `${BASE}/conversations/status`) return json({ canAsk: true, mine: THREAD });
    return json({ conversation: { id: THREAD }, messages: [] });
  });
  await transport(`${BASE}/auth/policy`, { method: "GET", credentials: "omit", cache: "no-store" });
  await vi.waitFor(() => expect(store.state.enabled).toBe(reason !== "off"));
  if (reason === "status") {
    await transport(`${BASE}/conversations/status`, { method: "GET", credentials: "omit", cache: "no-store" });
    await settle();
  }
  if (reason === "read") await transport(`${BASE}/conversations/${THREAD}/messages?seen=1`, { method: "GET", credentials: "omit", cache: "no-store" });
  const path = reason === "reply" ? `/conversations/${THREAD}/messages` : "/conversations/ask";
  const init = post({ text, clientId: "w-1", ...(reason === "new case" ? { newCaseFrom: THREAD } : {}) });
  await transport(BASE + path, init);
  expect(preferred(sent.at(-1)!)).toBe(reason === "saved" ? "de" : undefined);
  if (reason !== "saved") expect(sent.at(-1)!.init).toBe(init);
  expect(store.state.matched).toBeUndefined();
  expect(localStorage.getItem(MATCH)).toBeNull();
  expect(store.state.shown.code).toBe(reason === "saved" ? "de" : "en");
}, { runs: 14 });

simulate("a language-neutral first message keeps English, and a failed first send is read again", async draw => {
  const sent: Sent[] = [];
  localStorage.setItem(GUEST, credential(draw));
  let failure: "status" | "network" | undefined = draw.pick(["status", "network"] as const);
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]));
  const transport = store.transport(async (input, init) => {
    sent.push({ input: String(input), init });
    if (String(input) === `${BASE}/auth/policy`) return json({ minimumLevel: "anyone", cryptoChatLanguage: true });
    if (failure === "network") throw new TypeError("Failed to fetch");
    return failure ? json({ error: "Try again." }, draw.pick([429, 500, 503])) : json({ conversation: { id: THREAD } });
  });
  await transport(`${BASE}/auth/policy`, { method: "GET", credentials: "omit", cache: "no-store" });
  await vi.waitFor(() => expect(store.state.enabled).toBe(true));
  const [text, code] = draw.pick(FIRST_MESSAGES.filter(([, code]) => code && code !== "en"));
  // The failed send still carried the language; nothing is kept until a send is accepted.
  await transport(`${BASE}/conversations/ask`, post({ text, clientId: "w-1" })).catch(() => undefined);
  expect(preferred(sent.at(-1)!)).toBe(code);
  expect(store.state.matched).toBeUndefined();
  expect(localStorage.getItem(MATCH)).toBeNull();
  failure = undefined;
  // A retry, or an edited first message, is still the first one.
  const [retry, expected] = draw.chance(0.5) ? [text, code] : draw.pick(FIRST_MESSAGES.filter(([, other]) => other === undefined));
  await transport(`${BASE}/conversations/ask`, post({ text: retry, clientId: draw.pick(["w-1", "w-2"]) }));
  expect(preferred(sent.at(-1)!)).toBe(expected ?? "en");
  expect(JSON.parse(localStorage.getItem(MATCH)!).code).toBe(expected ?? "en");
  // After an unclear reading the chat stays English and later messages are not read.
  if (!expected) {
    await transport(`${BASE}/conversations/${THREAD}/messages`, post({ text, clientId: "w-3" }));
    await transport(`${BASE}/conversations/ask`, post({ text, clientId: "w-4" }));
    expect(preferred(sent.at(-1)!)).toBe("en");
    expect(preferred(sent.at(-2)!)).toBe("en");
    expect(store.state.shown.code).toBe("en");
  }
}, { runs: 8 });

simulate("returning guests can recover an older automatic English match from their own opening question", async draw => {
  localStorage.setItem(GUEST, credential(draw));
  const sent: Sent[] = [];
  const question = draw.pick(["como comprar bitcoin?", "como comprar bitcoin e depois como guardar"]);
  let page = {
    conversation: { id: THREAD, viewer: "member", member: "guest-author" },
    messages: [{ id: "1", author: "guest-author", text: question }], nextBefore: null,
  };
  const inner: typeof fetch = async (url, init) => {
    sent.push({input: String(url), init});
    if (String(url).endsWith("/auth/policy")) return json({cryptoChatLanguage: true});
    return json(init?.method === "POST" ? {conversation: {id: THREAD}} : page);
  };
  const open = async () => {
    const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]));
    const transport = store.transport(inner);
    await transport(BASE + "/auth/policy");
    await vi.waitFor(() => expect(store.state.enabled).toBe(true));
    return {store, transport};
  };
  const original = await open();
  await original.transport(BASE + "/conversations/ask", post({text: "BTC", clientId: "w-1"}));
  const legacy = {...JSON.parse(localStorage.getItem(MATCH)!), v: draw.pick([1, 2])};
  localStorage.setItem(MATCH, JSON.stringify(legacy));
  localStorage.setItem(GUEST_THREAD, THREAD);
  const manual = draw.chance(0.5);
  if (manual) localStorage.setItem(SAVED, "en");
  const {store, transport} = await open();
  const history = BASE + "/conversations/" + THREAD + "/messages?seen=1";
  const opening = page;
  page = {...opening, messages: [{id: "2", author: "guest-author", text: question}]};
  await transport(history);
  await settle();
  expect(store.state.shown.code).toBe("en");
  expect(JSON.parse(localStorage.getItem(MATCH)!)).toEqual(legacy);
  page = {...opening, messages: [{id: "1", author: "a-teammate", text: question}]};
  await transport(history);
  await settle();
  expect(JSON.parse(localStorage.getItem(MATCH)!)).toEqual(legacy);
  page = opening;
  await transport(history);
  await settle();
  const expected = manual ? "en" : "pt-BR";
  await vi.waitFor(() => expect(store.state.shown.code).toBe(expected));
  expect(store.t("Message")).toBe(manual ? "Message" : translation(expected, "Message"));
  await transport(history.split("?")[0], post({text: "BTC", clientId: "w-2"}));
  expect(preferred(sent.at(-1)!)).toBe(expected);
  expect(JSON.parse(localStorage.getItem(MATCH)!).v).toBe(manual ? legacy.v : 3);
}, {runs: 4});

simulate("the first Portuguese question localizes the current desk name, people and reviewed links on reopen", async draw => {
  localStorage.setItem(GUEST, credential(draw));
  const sent: Sent[] = [];
  const files = async () => json(portuguese);
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, files);
  const transport = store.transport(service(() => true, sent));
  const question = "como comprar bitcoin?";
  await enable(store);
  await transport(BASE + "/conversations/ask", post({ text: question, clientId: "w-1" }));
  await vi.waitFor(() => expect(store.state.shown.code).toBe("pt-BR"));
  expect(preferred(sent.at(-1)!)).toBe("pt-BR");

  const widget = make("div");
  document.body.append(widget);
  const root = widget.attachShadow({ mode: "open" });
  const title = make("strong", "", CRYPTO_DESK.name);
  const badges = make("span", "chat-avatars");
  for (const initial of ["Y", "T", "AI"]) badges.append(make("i", "", initial));
  const answer = make("div", "message", "", { "data-assistant": "" });
  const label = "Secure your Bitcoin wallet";
  const official = "https://bitcoin.org/en/secure-your-wallet";
  const source = make("a", "", label, { href: official });
  const other = make("a", "", label, { href: "https://example.com/" });
  const original = make("div", "message own", label);
  const guides = [
    ["https://trezor.io/guides/trezor-devices/trezor-fundamentals/trezor-s-trusted-display-verify-every-address-on-your-device", "Como verificar um endereço na carteira física"],
    ["https://docs.lightning.engineering/the-lightning-network/payment-lifecycle/understanding-lightning-invoices", "Como ler uma fatura da rede Lightning"],
    ["https://usetempl.com/safety", "O que o suporte da Templ pode fazer"],
  ].map(([href, caption]) => {
    const english = cryptoDeskLink(href);
    if (!english) throw new Error("Missing reviewed guide " + href);
    return { english, caption, anchor: make("a", "", english, { href }) };
  });
  answer.append(source, other, ...guides.map(guide => guide.anchor));
  root.append(title, badges, answer, original);

  const reopened = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, files);
  const dispose = localizeCryptoChat(root, reopened);
  await enable(reopened);
  await vi.waitFor(() => expect(title.textContent).toBe("Ajuda com cripto"));
  expect([...badges.children].map(badge => badge.textContent)).toEqual(["V", "E", "IA"]);
  expect(source.textContent).toBe("Como proteger sua carteira de Bitcoin");
  for (const { anchor, caption } of guides) expect(anchor.textContent).toBe(caption);
  expect(source.getAttribute("href")).toBe(official);
  expect(other.textContent).toBe(label);
  expect(original.textContent).toBe(label);
  await reopened.choose("en");
  expect(title.textContent).toBe(CRYPTO_DESK.name);
  expect(source.textContent).toBe(label);
  for (const { anchor, english } of guides) expect(anchor.textContent).toBe(english);
  expect(badges.textContent).toBe("YTAI");
  dispose();
}, { runs: 1 });

simulate("a campaign opens in Portuguese and the first delivered question sets the feedback language", async draw => {
  const manual = draw.pick([true, false]);
  if (manual) localStorage.setItem(SAVED, "de");
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, staticFiles([]), "pt-BR");
  await enable(store);
  await vi.waitFor(() => expect(store.state.shown.code).toBe(manual ? "de" : "pt-BR"));
  const sent: Sent[] = [];
  const question = draw.pick(["Comment retrouver mon portefeuille ?", "Como posso recuperar minha carteira?"]);
  const guess = question.startsWith("Comment") ? "fr" : "pt-BR";
  await store.transport(service(() => true, sent))(`${BASE}/conversations/ask`, {
    method: "POST", body: JSON.stringify({ text: question }),
  });
  expect(JSON.parse(String(sent[0].init?.body)).preferredLanguage).toBe(manual ? "de" : guess);
  await vi.waitFor(() => expect(store.state.shown.code).toBe(manual ? "de" : guess));
}, { runs: 6 });

simulate("the testing banner waits for a delivered visitor question, then reports a chat problem in its language", async draw => {
  const { cryptoChatFeedback } = await import("./crypto-chat-feedback");
  const store = createCryptoChatLanguage(CRYPTO_SUPPORT_WORKSPACE, API, async () => json(portuguese), "pt-BR");
  await enable(store);
  await vi.waitFor(() => expect(store.state.shown.code).toBe("pt-BR"));
  const root = document.body.appendChild(make("div")).attachShadow({ mode: "open" });
  const panel = make("div", "panel");
  const head = make("div", "head");
  const messages = make("div", "messages");
  const draft = make("textarea"), actions = make("div"), style = make("style");
  head.append(actions);
  panel.append(head, messages, draft);
  root.append(style, panel);
  const lifetime = new AbortController();
  const calls: {path: string; body: Record<string, unknown>}[] = [];
  const host = {
    draft, style, el: (tag: keyof HTMLElementTagNameMap, text = "", cls = "") => make(tag, cls, text),
    policy: { answerReports: true }, lifetime: lifetime.signal, thread: () => THREAD,
    client: { session: { principalId: "guest" }, adopt: () => [null, async (path: string, body: Record<string, unknown>) => { calls.push({ path, body }); }] },
  } as unknown as TailHost;
  const cleanup = localizeCryptoChat(root, store);
  const render = cryptoChatFeedback(host, actions, store);
  const banner = panel.querySelector<HTMLElement>(".crypto-test-notice")!;
  render();
  expect(banner.hidden).toBe(true);
  const own = make("div", "message own"); messages.append(own);
  render();
  expect(banner.hidden).toBe(true);
  own.dataset.messageId = String(draw.int(1, 99));
  render();
  expect(banner.hidden).toBe(false);
  expect(head.nextElementSibling).toBe(banner);
  expect(banner.textContent).toContain("Este chat está em teste.");
  banner.querySelector("button")!.click();
  const dialog = await vi.waitFor(() => {
    const modal = root.querySelector<HTMLDialogElement>("dialog[open]");
    expect(modal?.querySelector("h2")?.textContent).toBe("Informar um problema");
    return modal!;
  });
  const field = dialog.querySelector("textarea")!;
  expect(field.required).toBe(true);
  field.value = "Não consigo ouvir o áudio.";
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({ path: `/conversations/${THREAD}/workflow`, body: { action: "report-problem", message: own.dataset.messageId, reason: field.value } });
  lifetime.abort();
  cleanup();
}, { runs: 2 });
