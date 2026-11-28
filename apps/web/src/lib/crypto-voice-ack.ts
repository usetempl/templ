import type { TailHost, WidgetMessage } from "./support-widget";

/** Keep only IDs from a real case read or send acknowledgement. On a cold page
 * the first case read can finish before the hosted recording module loads. */
export function acknowledgeVoice(host: TailHost, thread: string, messages: readonly WidgetMessage[]) {
  const principal = host.client.session?.principalId;
  if (!host.options.confirmCryptoTransactionLinks || host.options.persistDrafts === false || !principal) return;
  const ids = messages.flatMap(m => m.author === principal && m.id && m.clientId ? [m.clientId] : []);
  if (!ids.length) return;
  if (host.voiceRecovery) host.voiceRecovery.received(thread, principal, ids);
  else host.lastVoiceRead = { thread, principal, ids };
}

/** Capture the originating explicit voice submission while normal consent loads.
 * Only its accepted send callback may use the recording's id in the queue. */
export function voiceQueue<A extends unknown[]>(host: TailHost, send: (...args: A) => void) {
  const voice = host.voiceRecovery;
  const id = voice?.submitId;
  if (!voice || !id) return send;
  const visitor = host.client.session?.principalId;
  const thread = host.thread?.();
  return (...args: A) => {
    if (host.lifetime?.aborted || visitor !== host.client.session?.principalId || thread !== host.thread?.()) return;
    voice.queueId = id;
    try { voice.submit(id, () => send(...args)); } finally { delete voice.queueId; }
  };
}

// This signal lasts only for the synchronous publication of a newly created
// anonymous guest. A resumed or signed-in identity can never claim an old draft.
const freshGuests = new WeakSet<object>();
export const isFreshVoiceGuest = (client: object) => freshGuests.has(client);
export function announceFreshVoiceGuest(client: object, notify: () => void) {
  freshGuests.add(client);
  try { notify(); } finally { freshGuests.delete(client); }
}
