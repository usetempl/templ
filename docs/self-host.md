# Run a support conversation on your infrastructure

For a chat that Templ runs, including the website preview that needs no sign-in, start at [usetempl.com/create](https://usetempl.com/create) and follow the [hosted steps](../README.md#run-it-yourself-or-ask-templ-to-host-it). This page covers running the source yourself.

Start by exercising the complete guest and staff flow locally. Use Node 22.23.4 and pnpm 10.34.7 in the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test:support
pnpm build
```

The conversation test runs the published worker in Workerd with temporary accounts and storage. A guest sends a message from an example website, an authorized teammate replies, and the guest reopens the case to read both messages. The same guest credential is refused on a second site or workspace. The test runs locally. The build produces the web app. [Conversation test](../apps/workers/community/test/support-widget-session-workerd.test.ts)

The local test supplies the worker’s bindings and uses a Templ origin inside Workerd. A successful test or web build does not deploy a service on your domain.

## Configure your installation

The public checkout includes the application source. Bringing up a service on an external domain requires an operator-maintained configuration.

- **Web app.** Set `NEXT_PUBLIC_TEMPL_SITE_ORIGIN` to your HTTPS web origin and `NEXT_PUBLIC_TEMPL_API_ORIGIN` to your HTTPS support-worker origin before building. Set `NEXT_PUBLIC_TEMPL_FRAME_ORIGIN` if you operate a widget frame. The defaults point to loopback addresses. Leave `NEXT_PUBLIC_APP_ENV` unset for this build. Selecting `production` requires Templ’s hosted release configuration and stops the public build. [Web origins](../apps/web/src/lib/site-environment.ts) · [Release configuration](../apps/web/scripts/release-public.mjs)
- **Support worker.** The published worker checks `APP_ORIGIN` against the exact HTTPS origins in `APP_ORIGINS` before routing requests. An unlisted origin returns HTTP 503, `Community is not configured.` A separate website may embed a widget without becoming an allowed application origin. For a fork on your domain, review the exact application origin and the worker host it derives, `community.<web host>`, together. Templ’s encrypted support frame and signed hosted releases also check Templ-owned origins. [Worker origin check](../apps/workers/community/src/common.ts) · [Encrypted frame](../apps/workers/secure-support/src/index.ts) · [Release checks](../apps/workers/community/src/release-activation.ts)
- **Worker deployment and storage.** Supply a Worker deployment manifest for your own account, including the Durable Object bindings, migration declarations, rate limiters and storage for enabled features. The local harness shows the binding and class names. Its temporary storage and test keys are for local testing. [Worker environment](../apps/workers/community/src/common.ts) · [Local binding map](../apps/workers/community/test/workerd-harness.ts)
- **Chat and keys.** The local round trip uses Standard chat. Customer-managed encryption needs your own trusted key services, backups and tested recovery. If you enable AI, grant the agent access to the intended workspace and sources. [Message access](../README.md#who-can-read-messages) · [Agent setup](support-delivery.md#connect-ai)

## Create and test a workspace

Once your worker, app origin and sign-in are working, open `/create` on your web origin. The page starts with the website preview. Your worker answers it with `Website previews are unavailable. Try again later.` unless `SUPPORT_SELF_SERVE_SETUP_ENABLED`, `SUPPORT_TRIAL_AI_PRACTICE_ENABLED` and `MANAGED_AGENT_ENABLED` are all `"true"`. Reading the website needs the `SUPPORT_KNOWLEDGE` object binding. Practice answers also need an `AI` binding, `MANAGED_AGENT_GATEWAY_ID` and a positive `MANAGED_AGENT_SPEND_CAP_USD_CENTS`. Without them, select **Set up without a website** for the form that creates a workspace after sign-in. [Preview gate](../apps/workers/community/src/guest-onboarding.ts). [Preview test and its settings](../apps/workers/community/test/guest-onboarding-workerd.test.ts)

Use a visitor link on your own web domain. Where your release enables hosted support pages, the link uses `/help/<workspace-id>`. Copy it with **Copy chat link**.

Open the link as a guest, send a question, answer from **Cases**, then reopen the original chat to read the reply. You can add an embedded widget for that same workspace later, under **Settings → Chat**. To keep it in one theme, pass `lockedTheme: "light"` or `lockedTheme: "dark"` to `mountSupportWidget`. Leave it unset to give visitors the theme switch. Use a private destination for test notifications. [Widget, standalone link, or both](../README.md#give-visitors-a-way-to-reach-you)

## Optional wallet proof in a support request

A guest can attach a verified address to one support request. Signing the displayed message proves control of that address. The guest keeps the same session and can continue chatting without signing.

The workspace controls which networks it offers. Ethereum uses a sign-in message, Solana uses an Ed25519 message, and Bitcoin uses BIP-322 simple for mainnet native SegWit or key-path Taproot. The Bitcoin message names the site, workspace, support request, address, nonce and expiry. Review it before signing. No payment or transaction is involved.

On a configured crypto desk, open the wallet verification option in the chat menu. A proof completed before the first message attaches to the next new request. In an existing request it attaches to that request. A guest can remove a previously shared address even after the workspace disables new proofs.

For a self-hosted installation, configure the desk workspace in `packages/chat/src/support-models.ts` and serve the hosted chat at the HTTPS application origin. The public default leaves the desk workspace empty. Enable wallet identification and the audited, workspace-only `cryptoDeskWalletProofs` override for the intended workspace. For scoped Solana guest proof, the workspace must allow Solana and the worker must enable `SUPPORT_WIDGET_SOLANA_ENABLED`. This guest flow has its own checks and does not enable Solana account sign-in. [Guest proof checks](../apps/workers/community/src/support-widget.ts)

The worker verifies Bitcoin using the pinned `@orangecheck/bip322` package. The package documents audits of its underlying cryptographic primitives. This snapshot includes the public BIP-322 signature vectors and seeded guest-message simulations. Run `pnpm test:simulation` from the source checkout.

## Bitcoin account sign-in

Where your release enables Bitcoin sign-in, select **Sign in**, then **Continue with Bitcoin**. The wallet signs a BIP-322 text message for your Templ origin. Mainnet native SegWit and key-path Taproot addresses are supported. To add a Bitcoin wallet to an existing account, sign in with an existing method first and open **Settings → Account → Add a Bitcoin wallet**. You can remove it while another sign-in method remains. Removing the wallet also revokes sessions signed in with that address.

The self-hosted default keeps Bitcoin account sign-in closed. The worker requires `BITCOIN_ACCOUNT_SIGN_IN_ENABLED` set to `"true"` and a signed release with `bitcoinAccountSignInVerified` set to `true`. The web app checks that release and the worker’s capabilities before it offers the option. A wallet shared inside a guest support request stays attached to that request. The account protocol and guest proof use different challenges. [Worker release check](../apps/workers/community/src/bitcoin-account-availability.ts). [Account protocol scenarios](../apps/workers/community/test/bitcoin-account-auth.test.ts)

## Crypto Help Desk languages

Crypto Help opens in English. Press **Help** or type your first question. The chat uses the language it recognizes and keeps English when it’s unsure. Open the chat menu to pick a language or change the theme. A language you choose takes priority. The desk remembers it in this browser and sends the language code with your question so the AI can reply in that language.

On your installation, configure the desk workspace and HTTPS origin, then enable the workspace-only `cryptoChatLanguage` flag for that workspace. The portable default leaves the desk unconfigured. Run `pnpm test:simulation` to check the current language packs and fixed service replies. The dated review records two model-assisted checks of the original 231 interface strings and 11 fixed replies per language. It also lists the languages sampled for generated answers. [Language registry](../packages/chat/src/crypto-languages.ts). [Reviewed catalog hashes](../apps/web/test/fixtures/crypto-chat-language-review.json)

## Sending a receipt to Crypto Help

Paste the transaction link and your question. You can include the transaction ID and the sender or recipient address in the same message. If the receipt is long, select **Send first part**. The remaining text stays in the message box. Crypto Help removes recognized wallet secrets and tells you when it does.

## Crypto Help Desk voice notes

If your Crypto Help Desk offers voice notes, visitors can record up to three minutes. Cloudflare transcribes the audio, and the support team receives the text. If the transcript is long or contains a recognized wallet secret, you can review the text in the message box before sending. The desk hides the secret.

If your browser can save recordings, reopen the same chat in that browser to play a finished draft or a note you sent. You can delete a recording there. Clearing the site’s data removes all local recordings. Text you already sent stays in your case. If your browser can’t save a draft, you can still listen and send it before you leave the page.
