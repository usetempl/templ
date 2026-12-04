import type { createSupportClient, TailHost } from "./support-widget";
import type { CryptoChatLanguageStore } from "./crypto-chat-language";

export function cryptoChatFeedback(host: TailHost, actions: HTMLElement, language: CryptoChatLanguageStore) {
  const panel = actions.closest<HTMLElement>(".panel")!;
  const notice = host.el("aside", undefined, "crypto-test-notice");
  const line = host.el("span");
  const button = host.el("button");
  button.type = "button";
  notice.hidden = true;
  notice.dataset.cryptoLanguage = "";
  notice.append(line, button);
  panel.querySelector(".head")?.after(notice);
  host.style.textContent += `
.crypto-test-notice:not([hidden]){display:flex;flex:none;align-items:center;justify-content:center;flex-wrap:wrap;gap:0 8px;padding:2px 12px;border-block-end:1px solid color-mix(in srgb,#d5a800 38%,var(--b));background:color-mix(in srgb,#ffcb31 15%,var(--bg));color:var(--t);font-size:13px;line-height:1.4;text-align:center}
.crypto-test-notice button{min-height:32px;color:inherit;font:inherit;font-weight:600;text-decoration:underline;text-underline-offset:2px}
`;
  function target() {
    if (!host.policy?.answerReports || !host.client.session || host.draftingConversation?.() || host.walletCase?.()?.encryption) return;
    const thread = host.thread?.();
    const rows = panel.querySelectorAll<HTMLElement>(".messages>.message.own[data-message-id]");
    const message = rows[rows.length - 1]?.dataset.messageId;
    if (thread && message && /^[1-9][0-9]{0,14}$/.test(message))
      return { thread, message, principal: host.client.session.principalId };
  }
  function render() {
    const state = language.state;
    const expected = state.chosen ?? state.matched;
    notice.hidden = !state.enabled || !!state.loading || (!!expected && expected.code !== state.shown.code) || !target();
    if (!notice.hidden) {
      line.textContent = language.t("This chat is in testing.");
      button.textContent = language.t("Report a problem");
    }
  }
  button.addEventListener("click", async () => {
    const origin = target();
    if (!origin) return;
    const issue = crypto.randomUUID().replaceAll("-", "");
    const { openAnswerReportDialog } = await import("./answer-report-dialog");
    if (host.lifetime?.aborted) return;
    openAnswerReportDialog(button, async reason => {
      if (origin.thread !== host.thread?.() || origin.principal !== host.client.session?.principalId)
        throw new Error("This case changed. Open your latest case and try again.");
      const client = host.client as ReturnType<typeof createSupportClient>;
      const [, call] = client.adopt();
      try {
        await call(`/conversations/${origin.thread}/workflow`, { action: "report-problem", issue, message: origin.message, reason });
      } catch (error) {
        throw Object.assign(new Error(host.errorText(error)), { reason: (error as { reason?: string })?.reason });
      }
    }, false, true);
  }, { signal: host.lifetime });
  const unsubscribe = language.subscribe(render);
  host.lifetime?.addEventListener("abort", unsubscribe, { once: true });
  return render;
}
