import { simulate } from "@templ/chat/simulation.test.helpers";
import { expect, vi } from "vitest";
import { extras, mountSupportWidget, type TailHost } from "./support-widget";

function fixture(chatFirst: boolean) {
  const host = {
    options: { chatFirst },
    policy: { chatFirst },
    style: document.createElement("style"),
    draft: document.createElement("textarea"),
    client: { session: { level: "anonymous" } },
    el: (tag: string, text?: string, className?: string) => Object.assign(
      document.createElement(tag), { textContent: text ?? "", className: className ?? "" },
    ),
  } as unknown as TailHost;
  return { host };
}

simulate("a guest sees the human review line only for an open recorded technical handoff, even without an AI message", draw => {
  const message = { id: "1", author: "visitor", text: "My wallet keeps disconnecting.", createdAt: new Date().toISOString() };
  for (const chatFirst of [false, true]) {
    for (const scenario of draw.shuffle(["technical", "ordinary", "unpaged", "closed"])) {
      const { host } = fixture(chatFirst);
      host.own = author => author === message.author;
      host.notice = { at: Date.now(), line: "" };
      const handoff = scenario === "unpaged" ? null : {
        at: message.createdAt, by: "agent" as const, ...(scenario === "ordinary" ? {} : { technical: true as const }),
      };
      const rows = extras.tail(host, [message], null, { state: scenario === "closed" ? "resolved" : "open", handoff },
        {}, "thread", false, true, undefined, true);
      const line = rows.find(([key]) => key === "~technical");
      expect(!!line).toBe(scenario === "technical");
      if (line) {
        const node = document.createElement("div");
        line[2](node);
        expect(node.textContent).toBe("A human support operator will see your message and answer you shortly.");
      }
    }
  }
});

simulate("sim:browser the desk's address question opens wallet choices and preserves a guest's draft", async draw => {
  const { cryptoChatMemberText } = await import("./crypto-chat-member-text");
  const { addCryptoChatMenu } = await import("./support-widget-visitor-menu");
  const workspace = "0199604e-4900-7000-8000-000000000001";
  const origin = "https://usetempl.com", previous = location.href;
  const browser = (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  browser.setURL(origin + "/crypto");
  const thread = "tc-" + "a".repeat(32), principal = "account:0199604e-4900-7000-8000-000000000009";
  const container = document.createElement("div");
  document.body.append(container);
  const requests: string[] = [];
  const messages: { id: string; text: string; author: string; createdAt: string; clientId?: string }[] = [];
  let offer: string | undefined;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "POST") requests.push(path);
    if (path.endsWith("/auth/policy")) return Response.json({minimumLevel: "anyone", chatFirst: true,
      walletIdentification: { enabled: true, evm: true, solana: true, bitcoin: true }});
    if (path.endsWith("/auth/guest")) return Response.json({token: "c".repeat(64), credential: "d".repeat(64),
      principalId: principal, servicePrincipals: [principal], level: "anonymous", expiresAt: Date.now() + 86_400_000});
    const conversation = {id: thread, state: "open", walletAddressPromptId: offer};
    if (path.endsWith("/conversations/status")) return Response.json({available: true, canAsk: true, mine: messages.length ? thread : null});
    if (path.endsWith("/conversations")) return Response.json({conversations: messages.length ? [conversation] : [], nextCursor: null});
    if (init?.method === "POST" && /\/(ask|messages)$/.test(path)) {
      const send = JSON.parse(String(init.body));
      const createdAt = new Date().toISOString();
      const message = { id: String(messages.length + 1), text: send.text, clientId: send.clientId, author: principal, createdAt };
      messages.push(message);
      const id = String(messages.length + 1);
      offer = id === "2" ? id : undefined;
      messages.push({id, text: offer ? "Share your public address." : "Which network?", author: "desk", createdAt});
      return Response.json({conversation, message}, {status: 201});
    }
    if (path.endsWith("/messages")) return Response.json({conversation, messages, nextBefore: null, authors: {desk:{badges:["bot"]}},
      typing: null, workflow: {verificationRequested: false}});
    return Response.json({});
  };
  vi.stubGlobal("fetch", fetcher);
  const connect = vi.fn(async () => { throw new Error("Unexpected wallet request"); });
  const widget = mountSupportWidget({workspace, container, guestPath: "/help/" + workspace,
    chatFirst: true, conversationDrawers: true, decorateOwnMenu: addCryptoChatMenu, prepareMemberText: cryptoChatMemberText,
    walletForNetwork: family => family === "evm" ? { evm: { request: connect } } : { solana: { publicKey: null, connect } },
    verifyBitcoin: connect}, { fetch: fetcher, origin });
  try {
    await widget.open();
    const root = container.querySelector("[data-templ-support]")!.shadowRoot!;
    const draft = root.querySelector("textarea")!;
    const send = () => root.querySelector("form.form")!.dispatchEvent(new Event("submit", {bubbles:true, cancelable:true}));
    const type = (value: string) => { draft.value = value; draft.dispatchEvent(new Event("input", {bubbles:true})); };
    const prompt = () => [...root.querySelectorAll<HTMLButtonElement>(".messages .tail button")].find(b => b.textContent === "Verify wallet");
    await vi.waitFor(() => expect(root.querySelector(".crypto-menu")).not.toBeNull());
    expect(prompt()).toBeUndefined();
    type("Can you check my last transfer?");
    send();
    await vi.waitFor(() => expect(prompt()).toBeDefined(), {timeout: 8000});
    const unsent = draw.pick(["It was yesterday.", "I used my phone."]);
    type(unsent);
    prompt()!.click();
    await vi.waitFor(() => expect(root.activeElement?.getAttribute("aria-label")).toBe("Bitcoin wallet"));
    expect(root.querySelector<HTMLDetailsElement>(".chat-options")?.open).toBe(true);
    expect(draft.value).toBe(unsent);
    expect(connect).not.toHaveBeenCalled();
    expect(requests.some(p => /nonce|verify|share-wallet/.test(p))).toBe(false);
    root.querySelector<HTMLButtonElement>(".chat-options > summary")!.click();
    send();
    await vi.waitFor(() => expect(root.textContent).toContain("Which network?"), {timeout: 8000});
    expect(prompt()).toBeUndefined();
    const tx = "0x" + draw.text("0123456789abcdef", 64);
    for (const [question, safe] of [
      ["Réseau utilisé : Ethereum\nHash de la transaction (TxID) : " + tx, "Réseau utilisé : Ethereum\nHash de la transaction (TxID) : " + tx],
      ["private key: " + tx + "\nMy wallet is missing.", "private key: [private value removed]\nMy wallet is missing."],
    ]) {
      type(question);
      send();
      await vi.waitFor(() => expect(messages.filter(m => m.author === principal && m.text === safe)).toHaveLength(1));
      expect(root.querySelector(".messages")!.textContent).toContain(safe);
      expect(draft.value).toBe("");
    }
  } finally {
    widget.destroy();
    browser.setURL(previous);
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  }
}, { runs: 1 });
