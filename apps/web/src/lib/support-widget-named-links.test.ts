// @vitest-environment happy-dom
import { CRYPTO_PROVIDER_PAGES } from "@templ/chat/crypto-help-links";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { base58Encode } from "@templ/chat/solana";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { expect, vi } from "vitest";
import { cryptoDeskLink, cryptoDeskSources } from "./crypto-desk";
import type { TailHost } from "./support-widget";
import { consent } from "./support-widget-consent";
import { cryptoChatMemberText } from "./crypto-chat-member-text";
import { ops } from "./support-widget-ops";

const LOWER = "abcdefghijklmnopqrstuvwxyz";

function bubbles(namedLinks?: (href: string) => string | undefined) {
  const form = document.createElement("form");
  const draft = document.createElement("textarea");
  form.append(draft);
  const host = {
    options: { workspace: "01990000-0000-7000-8000-000000000001", namedLinks },
    draft,
    el: (tag: string, text?: string, className?: string) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      if (className) node.className = className;
      return node;
    },
    client: { adopt: () => [undefined, async () => ({})], onSessionChange: () => () => {} },
    refresh: async () => {},
  } as unknown as TailHost;
  const links = ops({ host, form, thread: () => null });
  return (text: string, own = false, assistant = !own) => {
    const node = document.createElement("div");
    node.className = own ? "message own" : "message";
    node.toggleAttribute("data-assistant", assistant);
    links.linkify(node, { author: own ? "member" : "agent", text });
    return node;
  };
}

simulate("sim:unit the crypto desk names its reviewed links and keeps every other address as text", (draw) => {
  const [page, second] = draw.shuffle([
    "https://bluewallet.io/", "https://bitcoin.org/en/faq", "https://metamask.com/download",
    "https://phantom.com/download", "https://securityalliance.org/sos",
  ]);
  const { hostname } = new URL(page);
  const name = cryptoDeskLink(page)!;
  const secondName = cryptoDeskLink(second)!;
  const other = `https://${draw.text(LOWER, 8)}.example/bogus`;
  const desk = bubbles(cryptoDeskLink);
  const shown = desk(`Open [Unofficial mirror](${page}). Skip [Unreviewed site](${other}).`);
  expect(shown.textContent).toBe(`Open ${name}. Skip Unreviewed site.`);
  expect([...shown.querySelectorAll("a")].map(link => [link.textContent, link.href, link.rel, link.referrerPolicy]))
    .toEqual([[name, page, "noopener noreferrer nofollow ugc", "no-referrer"]]);
  const control = draw.pick(["Comprar e vender", "Comprar", "Bitcoin (BTC)", "Comprar Cripto"]);
  const formatted = desk(`Abra **${control}** em [Guia](${page}).\n\nFontes:\n[Guia](${page})`);
  expect(formatted.textContent).toBe(`Abra ${control} em ${name}.\n\nFontes:\n${name}`);
  expect([...formatted.querySelectorAll("a")].map(link => [link.href, link.referrerPolicy]))
    .toEqual([[page, "no-referrer"], [page, "no-referrer"]]);
  const literal = `**${control}**`;
  expect(desk(literal, true).textContent).toBe(literal);
  expect(desk(literal, false, false).textContent).toBe(literal);
  expect(bubbles()(literal).textContent).toBe(literal);
  const markup = '<i>Comprar</i>';
  const plain = desk(`**${markup}**; 2 ** 3; **incomplete`);
  expect(plain.textContent).toBe(`${markup}; 2 ** 3; **incomplete`);
  expect(plain.children.length).toBe(0);
  expect(desk(`[Guide](${page}**bad**)`).querySelector("a")).toBeNull();
  const provider = draw.pick(Object.values(CRYPTO_PROVIDER_PAGES));
  const cited = desk(`Confirmada.\n\nFontes:\n[${provider.label}](${provider.url})`);
  expect(cited.querySelector("a")?.href).toBe(provider.url);
  expect(cited.querySelector("a")?.referrerPolicy).toBe("no-referrer");
  expect(desk(`[Provider](${provider.url}?tx=private)`).querySelector("a")).toBeNull();
  const bullet = draw.pick(["- ", "* ", "+ ", ""]);
  const sources = desk(`Answer.\n\nSources:\n${bullet}[A](${page})\n${bullet}[B](${second})`);
  expect(sources.textContent).toBe(`Answer.\n\nSources:\n${name}\n${secondName}`);
  expect([...sources.querySelectorAll("a")].map(link => link.href)).toEqual([page, second]);
  expect(desk(`Visit <${page}>.`).textContent).toBe(`Visit ${name}.`);
  for (const href of [
    page + "?to=other", page + "#ref", page.replace("https:", "http:"), page + "unknown",
    page.replace(hostname, "member@" + hostname), page.replace(hostname, hostname + ":8443"),
    page.replace(hostname, hostname + ".example"), other,
  ]) {
    const rejected = desk(`[Wallet](${href})`);
    expect(rejected.querySelector("a")).toBeNull();
    expect(rejected.textContent).toBe("Wallet");
  }
  const evidence = [{ title: "Mirror", url: page }, { title: "Wrong", url: page }, { title: "Unknown", url: other }, { title: "No link" }];
  expect(cryptoDeskSources(evidence, "")).toEqual([{ title: name, url: page }]);
  expect(cryptoDeskSources(evidence, `Sources:\n- [${name}](${page})`)).toEqual([]);
  const own = desk(`Is [${name}](${page}) right?`, true);
  expect(own.textContent).toBe(`Is ${name}: ${page} right?`);
  const neighbor = bubbles()(`Open [${name}](${page}) or ${other}.`);
  expect([...neighbor.querySelectorAll("a")].map(link => link.textContent)).toEqual([page, other]);
});

simulate("sim:crypto delivers receipt text and questions with redacted wallet secrets in one submission", async draw => {
  const form = document.createElement("form"), draft = document.createElement("textarea");
  form.append(draft);
  const account = { principalId: "guest" }, thread = { conversation: "first" };
  const host = {
    draft, style: document.createElement("style"), options: { prepareMemberText: cryptoChatMemberText, conversationDrawers: true },
    el: (tag: string) => document.createElement(tag),
    client: { session: account, adopt: () => [account], onSessionChange: () => () => {} },
  } as unknown as TailHost;
  const delivery = consent(host, form, document.createElement("div"), () => thread);
  const hex = draw.text("0123456789abcdef", 64), hash = "0x" + hex;
  const seed = Buffer.from(Array.from({ length: 32 }, () => draw.int(0, 255)));
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const pk = createPublicKey(createPrivateKey({ key: der, type: "pkcs8", format: "der" })).export({ type: "spki", format: "der" });
  const secret = base58Encode(Buffer.concat([seed, pk.subarray(-32)]));
  const french = "Montant envoyé : 0,78\nRéseau utilisé : Ethereum ERC-20\nAdresse de dépôt : 0x" + hex.slice(0, 40) +
    "\nHash de la transaction (TxID) : " + hash + "\nAdresse de retour : 0x" + hex.slice(24);
  for (const text of [french, hex, "0x" + hex, "https://etherscan.io/tx/" + hash, hash + " " + hash,
    "Someone asked for my private key. My transaction ID is " + hash,
    "What happened? https://wrong.invalid/tx/" + hash, "Why is it pending?"]) {
    draft.value = text;
    const sent: string[] = [];
    expect(await delivery.send(text, (_, prepared) => sent.push(prepared!))).toBe("sent");
    expect(sent).toEqual([text]);
  }
  const phrase = Array.from({ length: 12 }, () => "abandon").join(" ");
  for (const value of [secret, hash, phrase]) {
    draft.value = "private key: " + value + "\nCan I recover my wallet?";
    const sent: string[] = [];
    expect(await delivery.send(draft.value, (_, prepared) => sent.push(prepared!))).toBe("sent");
    expect(sent).toEqual(["private key: [private value removed]\nCan I recover my wallet?"]);
  }
  const signature = base58Encode(Uint8Array.from({ length: 64 }, () => draw.int(0, 255)));
  const unsupported = vi.spyOn(crypto.subtle, "importKey").mockRejectedValue(new DOMException("Unsupported algorithm", "NotSupportedError"));
  try {
    for (const value of [signature, secret]) {
      const received: string[] = [];
      draft.value = "Solana transaction ID: " + value;
      expect(await delivery.send(draft.value, (_, prepared) => received.push(prepared!))).toBe("sent");
      expect(received).toEqual(["Solana transaction ID: " + (value === secret ? "[private value removed]" : signature)]);
    }
  } finally {
    unsupported.mockRestore();
  }
  draft.value = secret;
  expect(await delivery.send(secret, (_, prepared) => expect(prepared).toBe("[private value removed]"))).toBe("sent");
  const pending = delivery.send(secret, () => { throw Error("A changed draft must stay editable"); });
  draft.value = "new question";
  expect(await pending).toBe("cancelled");
  draft.value = hash;
  const switched = delivery.send(hash, () => { throw Error("A message must stay in its original chat"); });
  thread.conversation = "second";
  expect(await switched).toBe("cancelled");
  const ordinary = ops({ host: { ...host, options: {} } as TailHost, form, thread: () => thread.conversation });
  expect(await ordinary.beforeSend()).toBe(false);
  ordinary.destroy();
}, { runs: 3 });
