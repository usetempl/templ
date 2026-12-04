import { expect, vi } from "vitest";
import { simulate } from "@templ/chat/simulation.test.helpers";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import { cryptoChatMemberText } from "./crypto-chat-member-text";
import { mountSupportWidget } from "./support-widget";

vi.mock("@templ/chat/support-models", async (original) => ({
  ...await original<typeof import("@templ/chat/support-models")>(),
  CRYPTO_SUPPORT_WORKSPACE: "01990000-0000-7000-8000-000000000003",
}));

simulate("sim:browser a Crypto Help guest can reload, split and correct a receipt without losing the next draft", async draw => {
  const origin = "https://usetempl.com";
  const browser = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const previous = location.href;
  browser.setURL(origin + "/crypto");
  const principal = "account:0199604e-4900-7000-8000-000000000005";
  const conversation = { id: "tc-" + "7".repeat(32), state: "open" };
  const messages: { text: string; id: string; author: string; clientId: string; createdAt: string }[] = [];
  let rejectNext = false;
  let rejectMessage: (() => void) | undefined;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/auth/policy")) return Response.json({minimumLevel: "anyone", chatFirst: true});
    if (path.endsWith("/auth/guest")) return Response.json({
      token: "c".repeat(64), credential: "e".repeat(64), principalId: principal,
      servicePrincipals: [principal], level: "anonymous", expiresAt: Date.now() + 86400000,
    });
    if (path.endsWith("/conversations/status")) return Response.json({available: true, canAsk: true, mine: messages.length ? conversation.id : null});
    if (init?.method === "POST" && /\/(ask|messages)$/.test(path)) {
      if (rejectNext) {
        rejectNext = false;
        await new Promise<void>(done => { rejectMessage = done; });
        return Response.json({error: "Message contains unsupported control characters."}, {status: 400});
      }
      const { text, clientId } = JSON.parse(String(init.body));
      const message = { id: String(messages.length + 1), author: principal, text, clientId, createdAt: new Date().toISOString() };
      messages.push(message);
      return Response.json({conversation, message}, {status: 201});
    }
    if (path.endsWith("/messages")) return Response.json({conversation, messages, nextBefore: null, authors: {}});
    return Response.json({});
  };
  vi.stubGlobal("fetch", fetcher);
  const container = document.body.appendChild(document.createElement("div"));
  let holdPreparation = false, releasePreparation: (() => void) | undefined;
  const prepareMemberText = async (text: string) => {
    if (holdPreparation) await new Promise<void>(done => { releasePreparation = done; });
    return cryptoChatMemberText(text);
  };
  const mount = () => mountSupportWidget({
    container, workspace: CRYPTO_SUPPORT_WORKSPACE, guestPath: "/crypto",
    chatFirst: true, conversationDrawers: true, prepareMemberText,
  }, { fetch: fetcher, origin });
  let widget = mount();
  const root = () => container.querySelector("[data-templ-support]")!.shadowRoot!;
  const draft = () => root().querySelector("textarea")!;
  const type = (value: string) => { draft().value = value; draft().dispatchEvent(new Event("input", { bubbles: true })); };
  const send = () => root().querySelector("form.form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const firstKey = () => Object.keys(sessionStorage).find(key => key.endsWith(":first"));
  try {
    await widget.open();
    const id = "0x" + draw.text("0123456789abcdef", 64);
    const receipt = "My transfer is pending. Here is the transaction ID: " + id;
    type(receipt);
    await vi.waitFor(() => expect(firstKey() && sessionStorage.getItem(firstKey()!)).toContain(receipt));
    widget.destroy();
    widget = mount();
    await widget.open();
    await vi.waitFor(() => expect(draft().value).toBe(receipt));
    type("private key: " + id);
    await vi.waitFor(() => expect(firstKey()).toBeUndefined());
    expect(JSON.stringify(localStorage)).not.toContain(id);

    const firstWords = "请帮我检查这笔交易 ".repeat(160);
    const receiptEnd = "Transaction ID: " + id;
    const question = firstWords + "\u001b[31m" + receiptEnd + "\u001b[0m";
    type(question);
    expect(draft().hasAttribute("maxlength")).toBe(false);
    expect(draft().value).toBe(firstWords + receiptEnd);
    const split = root().querySelector<HTMLButtonElement>(".crypto-draft-parts button")!;
    expect(split.closest<HTMLElement>(".crypto-draft-parts")!.hidden).toBe(false);
    split.click();
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(new TextEncoder().encode(messages[0].text).length).toBeLessThanOrEqual(4000);
    expect(messages[0].text + " " + draft().value).toBe(firstWords + receiptEnd);
    send();
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages[1].text.endsWith(receiptEnd)).toBe(true);
    expect(firstKey()).toBeUndefined();

    type("My second wallet still shows the old balance.");
    rejectNext = true;
    send();
    await vi.waitFor(() => expect(rejectMessage).toBeTypeOf("function"));
    type("My wallet app is up to date.");
    rejectMessage!();
    await vi.waitFor(() => expect(draft().value).toBe("My second wallet still shows the old balance.\nMy wallet app is up to date."));
    expect(root().textContent).toContain("Edit your message and send it again.");
    send();
    await vi.waitFor(() => expect(messages).toHaveLength(3));

    const filler = "I have a receipt. ".repeat(220);
    const phrase = Array(12).fill("abandon").join(" ");
    type(filler + phrase + " Can I recover my wallet?");
    send();
    await vi.waitFor(() => expect(messages).toHaveLength(4));
    expect(messages[3].text + draft().value).toContain("[private value removed]");
    expect(messages[3].text + draft().value).not.toContain("abandon");
    expect(root().textContent).toContain("Private details were removed.");

    holdPreparation = true;
    const original = "Can you explain this transfer?";
    type(original);
    send(); send();
    await vi.waitFor(() => expect(releasePreparation).toBeTypeOf("function"));
    type(original + " It arrived yesterday.");
    holdPreparation = false;
    releasePreparation!();
    await vi.waitFor(() => expect(messages).toHaveLength(5));
    expect(messages[4].text).toBe(original);
    expect(draft().value).toBe(" It arrived yesterday.");
    expect(new Set(messages.map(m => m.clientId)).size).toBe(5);
  } finally {
    rejectMessage?.();
    widget.destroy();
    container.remove();
    sessionStorage.clear();
    localStorage.clear();
    browser.setURL(previous);
    vi.unstubAllGlobals();
  }
}, {runs: 1});
