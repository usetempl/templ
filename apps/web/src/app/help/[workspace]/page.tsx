import type { Metadata } from "next";
import { isCryptoLanguage } from "@templ/chat/crypto-languages";
import brazilianPortuguese from "../../../../public/chat-languages/pt-BR.json";
import { CRYPTO_SUPPORT_WORKSPACE } from "@templ/chat/support-models";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { readHostedSupport } from "@/lib/hosted-support";
import { hostedPolicyScript } from "@/lib/hosted-policy-read";
import { SUPPORT_WIDGET_LATEST } from "@/lib/support-widget-release";
import { supportPageWorkspace } from "@/lib/support-page-config";
import { TemplMark } from "@/components/brand/templ-mark";
import { HostedSupportChat } from "./help-client";
import { SupportChatThemeScope } from "./support-chat-frame";
import styles from "./help.module.css";
export const metadata: Metadata = {
  title: "Support",
  robots: { index: false, follow: false },
};
export default async function HostedSupportPage({
  params, searchParams,
}: {
  params: Promise<{ workspace: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspace } = await params;
  if (!supportPageWorkspace(workspace)) notFound();
  const support = await readHostedSupport(`/widget/${workspace}/hosted`);
  if (support === "unavailable")
    return (
      <main id="main-content" tabIndex={-1} className={styles.page}>
        <header className={styles.header}>
          <TemplMark className={styles.stamp} decorative />
          <h1>Support is busy</h1>
          <p className={styles.busy}>
            Try again in a minute. <a href={`/help/${workspace}`}>Reload</a>
          </p>
        </header>
      </main>
    );
  if (!support || support.workspace !== workspace) notFound();
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const runtime = support.frameRequired ? SUPPORT_WIDGET_LATEST.chunks.framehost : SUPPORT_WIDGET_LATEST;
  const lang = (await searchParams)?.lang;
  const cryptoDesk = !support.frameRequired && workspace === CRYPTO_SUPPORT_WORKSPACE;
  const entryLanguage = cryptoDesk && isCryptoLanguage(lang) ? lang : undefined;
  const Chat = cryptoDesk
    ? (await import("./crypto-hosted-chat")).CryptoHostedChat : HostedSupportChat;
  return (
    <SupportChatThemeScope workspace={workspace} nonce={nonce}>
      {!support.frameRequired && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: hostedPolicyScript(workspace) }} />}
      {runtime && <link rel="modulepreload" href={runtime.path} nonce={nonce} crossOrigin="anonymous" />}
      <Chat entryLanguage={entryLanguage} entryStrings={entryLanguage === "pt-BR" ? brazilianPortuguese : undefined} workspace={workspace} name={support.name}
        frameRequired={support.frameRequired} nonce={nonce} verifiedSites={support.verifiedSites} />
    </SupportChatThemeScope>
  );
}
