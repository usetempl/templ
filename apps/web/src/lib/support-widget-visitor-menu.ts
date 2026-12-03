import type { TailHost } from "./support-widget";
import { bindSupportDrawer } from "./support-widget-drawer";
import { drawerNotices } from "./support-widget-drawer-notices";
import { drawerStyle } from "./support-widget-drawer-style";

export function visitorMenu(host: TailHost, actions: HTMLElement, signal: AbortSignal) {
  const { menu, panel, drawer, refreshMenu } = bindSupportDrawer(host, actions, signal, drawerNotices);
  host.style.textContent += drawerStyle + `
.shared-chat .flex-options>.options-note,.shared-chat .flex-options>.tools{display:none}
`;
  // Preserve the original sign-in handler for workspaces that require it.
  // The wallet section can invoke it. Legacy toolbar actions stay out of the drawer.
  actions.hidden = true;
  menu.classList.add("flex-options");
  const provider = host.options.wallet?.evm;
  if (provider) host.walletName = address => import("./support-wallet-name")
    .then(module => module.verifiedWalletName(address, provider));
  return { menu, panel, drawer, refresh: refreshMenu };
}

export function addOwnChatMenu(host: TailHost, actions: HTMLElement) {
  return visitorMenu(host, actions, host.lifetime!).refresh;
}

const walletLabels = ["Bitcoin wallet", "Ethereum wallet", "Solana wallet"] as const;

export function addCryptoChatMenu(host: TailHost, actions: HTMLElement, translate?: (label: typeof walletLabels[number]) => string) {
  const { menu, panel, drawer, refresh } = visitorMenu(host, actions, host.lifetime!);
  menu.classList.add("crypto-menu");
  const notices = menu.querySelector<HTMLElement>(".drawer-notices")!;
  notices.querySelector("h3")!.replaceChildren("Get emailed when answered");
  notices.querySelector('button[type="submit"]')!.textContent = "Email me";
  const settings = host.el("section", undefined, "drawer-section crypto-settings");
  settings.append(host.el("h3", "Chat settings"));
  const theme = panel.querySelector<HTMLButtonElement>(".visitor-theme");
  if (theme) {
    theme.setAttribute("aria-label", "Color theme");
    theme.setAttribute("aria-description", "Dark mode");
    theme.prepend(host.el("span", "Color theme"));
    settings.append(theme);
  }
  const people = menu.querySelector<HTMLElement>(".drawer-people");
  if (people) {
    const who = host.el("details", undefined, "crypto-people");
    who.append(host.el("summary", "People"), people);
    people.querySelector("h3")?.remove();
    settings.append(who);
  }
  menu.prepend(notices, settings);
  const disclosure = menu.closest("details")!;
  let focusFor: string | undefined;
  function focusWallet() {
    if (!focusFor || !disclosure.open || host.thread?.() !== focusFor) return;
    const wallet = menu.querySelector(".wallet-families")?.closest("section");
    if (!wallet || wallet.hidden) return;
    const choice = [...wallet.querySelectorAll<HTMLButtonElement>("button.drawer-primary")]
      .find(button => !button.disabled && !button.closest("[hidden]"));
    if (choice) {
      focusFor = undefined;
      choice.focus();
    }
  }
  host.openWalletChoices = () => {
    focusFor = host.thread?.() ?? undefined;
    if (!disclosure.open) disclosure.querySelector("summary")?.click();
    focusWallet();
  };
  queueMicrotask(() => { if (!host.lifetime?.aborted) host.render?.(); });
  disclosure.addEventListener("toggle", () => { if (!disclosure.open) focusFor = undefined; }, {signal: host.lifetime});
  const walletMount = new MutationObserver(() => {
    const wallet = menu.querySelector(".wallet-families")?.closest("section");
    if (!wallet) return;
    walletMount.disconnect();
    wallet.querySelector("h3")!.replaceChildren("Prove you own a wallet");
    for (const button of wallet.querySelectorAll(".wallet-families button")) {
      const label = walletLabels.find(key => button.textContent === key || button.textContent === translate?.(key));
      if (label) {
        button.setAttribute("aria-label", label);
        button.textContent = label.split(" ")[0];
      }
    }
    settings.before(wallet);
    focusWallet();
  });
  walletMount.observe(menu, { childList: true });
  host.lifetime!.addEventListener("abort", () => walletMount.disconnect(), { once: true });
  const help = host.el("a", "Emergency help for a scam or hack", "drawer-section");
  help.href = "https://securityalliance.org/sos";
  help.target = "_blank";
  help.rel = "noopener noreferrer";
  menu.prepend(help);
  const create = host.el("a", "Get this chat for your site", "drawer-create");
  create.href = "/create";
  create.target = "_blank";
  create.rel = "noopener noreferrer";
  create.setAttribute("aria-label", "Get this chat for your site (opens in a new tab)");
  drawer.querySelector(".flex-brand")?.append(create);
  host.style.textContent += `
.shared-chat .sources{flex-direction:column;align-items:flex-start}
.shared-chat .flex-brand:has(>.drawer-create){flex-wrap:wrap;row-gap:4px}
.shared-chat .flex-brand>.drawer-create{margin-inline-start:auto;white-space:nowrap;text-decoration:underline;text-underline-offset:.15em}
.shared-chat .flex-brand>.drawer-create:hover{color:var(--t)}
.shared-chat .crypto-menu>.drawer-section{padding:16px 6px;gap:10px}
.shared-chat .crypto-menu>.drawer-section+.drawer-section{border-block-start:1px solid var(--b)}
.shared-chat .crypto-menu .drawer-notices form:has(label:not([hidden])){grid-template-columns:minmax(0,1fr) fit-content(48%);align-items:end}
.shared-chat .crypto-menu .drawer-notices form:has(label:not([hidden])) .drawer-actions{display:flex}
.shared-chat .crypto-menu .drawer-notices form:has(label:not([hidden])) button.quiet{display:none}
.shared-chat .crypto-menu .drawer-notices button[type=submit]{min-width:0;overflow-wrap:anywhere}
.shared-chat .crypto-menu .drawer-notices input{min-height:44px;background:var(--bg)}
.shared-chat .crypto-menu .drawer-notices input:focus-visible{outline:2px solid var(--m);outline-offset:-2px}
.shared-chat .crypto-menu .drawer-notices [role=status]{grid-column:1/-1}
.shared-chat .crypto-menu .wallet-families{display:flex;flex-wrap:wrap;gap:6px}
.shared-chat .crypto-menu .wallet-families button{flex:1 1 5.5em;width:auto;min-width:0;padding:6px;border:1px solid var(--b2);background:var(--bg);color:var(--t);font-weight:500;line-height:1.2}
.shared-chat .crypto-menu .wallet-families button:hover:enabled{background:var(--s);color:var(--t)}
.shared-chat .crypto-settings{gap:0}
.shared-chat .head:has(.crypto-menu)>.titles{margin-inline-end:auto}
.shared-chat .crypto-settings button.visitor-theme{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:44px;padding:0;padding-inline-end:12px;border:0;border-radius:4px;background:transparent;color:var(--t);font-size:14px;font-weight:500;text-align:start;cursor:pointer}
.shared-chat .crypto-settings .crypto-language-section{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto);align-items:center;gap:0 8px;padding:0}
.shared-chat .crypto-settings .crypto-language-section :is(.drawer-section-body,.crypto-language){display:contents}
.shared-chat .crypto-settings .crypto-language-section h3{font-size:14px;font-weight:500}
.shared-chat .crypto-settings .crypto-language-section h3 svg{display:none}
.shared-chat .crypto-settings .crypto-language-trigger{justify-self:end;max-width:100%;border:0;background:transparent}
.shared-chat .crypto-settings .crypto-language-panel,.shared-chat .crypto-settings .crypto-language-note{grid-column:1/-1}
.shared-chat .crypto-people>summary{display:flex;align-items:center;justify-content:space-between;min-height:44px;cursor:pointer;font-size:14px;font-weight:500;list-style:none}
.crypto-people>summary::-webkit-details-marker{display:none}
.crypto-people>summary::after{content:"";width:7px;height:7px;margin-inline-end:12px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.crypto-people[open]>summary::after{transform:rotate(225deg)}
.shared-chat .crypto-people .drawer-people{padding:0}
.shared-chat .crypto-menu>a.drawer-section{min-height:44px;font-size:13px}
@container wallet-menu (max-width:300px){.shared-chat .crypto-menu .drawer-notices form:has(label:not([hidden])){grid-template-columns:minmax(0,1fr)}}
`;
  return () => { refresh(); focusWallet(); };
}
