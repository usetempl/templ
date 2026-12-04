import { fillTokens, type CryptoChatLanguageStore } from "./crypto-chat-language";
import { cryptoVoiceNotesOn } from "./crypto-voice-loader";
import { deleteVoiceNote, getVoiceDeviceKey, listVoiceNotes, moveVoiceNote, readVoiceAudioBytes,
  saveVoiceDraft, type VoiceLocalNote, type VoiceLocalScope } from "./crypto-voice-local";
import { VOICE_MAX_FRAMES, VOICE_MIN_FRAMES, VOICE_RATE, type VoiceClip } from "./crypto-voice-recorder";
import { ordinaryGuestReturn, supportStorageKey } from "./support-widget-return";
import type { TailHost } from "./support-widget";

export type KeptVoice = { scope: VoiceLocalScope; note: VoiceLocalNote };

async function readClip(entry: KeptVoice): Promise<VoiceClip | undefined> {
  const { frames } = entry.note;
  const bytes = await readVoiceAudioBytes(entry.scope, entry.note.id);
  if (!bytes || frames < VOICE_MIN_FRAMES || frames > VOICE_MAX_FRAMES || bytes.byteLength !== 44 + 2 * frames) return;
  const header = new DataView(bytes);
  if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57415645 ||
      header.getUint16(20, true) !== 1 || header.getUint16(22, true) !== 1 ||
      header.getUint32(24, true) !== VOICE_RATE || header.getUint16(34, true) !== 16 ||
      header.getUint32(36) !== 0x64617461 || header.getUint32(40, true) !== frames * 2) return;
  const samples = new Int16Array(bytes, 44);
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return { frames, chunks: [samples], peak: peak / 32768 };
}

const same = (a: VoiceLocalScope | undefined, b: VoiceLocalScope | undefined) =>
  a?.workspace === b?.workspace && a?.visitor === b?.visitor && a?.thread === b?.thread;

/** The browser's audio and the signed-in visitor's case history meet only on an exact send ID. */
export function cryptoVoiceRecovery(host: TailHost, language: CryptoChatLanguageStore, before: HTMLElement, ui: {
  idle(): boolean;
  active(): string | undefined;
  restore(entry: KeptVoice, clip: VoiceClip): void;
  play(clip: VoiceClip, ended: () => void): () => void;
  forgotten(): void;
}) {
  const list = host.el("div", undefined, "crypto-voice-library");
  list.dataset.cryptoLanguage = "";
  list.hidden = true;
  before.before(list);
  const signal = host.lifetime!;
  let scope: VoiceLocalScope | undefined;
  let revision = 0;
  let rows: VoiceLocalNote[] = [];
  let knownDevice: string | undefined;
  const writes = new Map<string, Promise<boolean>>();
  let lastReceipt = "";
  let player: { id: string; stop(): void } | undefined;
  let playbackRevision = 0;
  const bubbles = before.closest(".panel")?.querySelector(".messages");
  let adoption: Promise<void> = Promise.resolve();
  let signing: Promise<void> = Promise.resolve();
  let splitDraft: { key: string; id: string } | undefined;
  const view = host.draft.ownerDocument.defaultView!;
  const current = (create = false): VoiceLocalScope | undefined => {
    const device = getVoiceDeviceKey(create);
    if (!device || !cryptoVoiceNotesOn(host) || host.client.ended || signal.aborted) return;
    if (!host.client.session) {
      try {
        if (!ordinaryGuestReturn(host.options.workspace) ||
            localStorage.getItem(supportStorageKey("guest", host.options.workspace))) return;
      } catch { /* Storage denied: no on-device scope. */ return; }
    }
    return { workspace: host.options.workspace,
      visitor: host.client.session?.principalId ?? "pending:" + device,
      thread: host.draftingConversation?.() ? null : host.thread?.() ?? null };
  };
  const safe = (entry: KeptVoice) => same(entry.scope, current());
  const text = (label: string) => fillTokens(language.state.strings.get(label) ?? label);
  const button = (label: string, action: () => void) => {
    const node = host.el("button", text(label)); node.type = "button";
    node.addEventListener("click", action); return node;
  };
  function stopPlayback() {
    playbackRevision++;
    const currentPlayer = player;
    player = undefined;
    currentPlayer?.stop();
  }
  function controls(entry: KeptVoice) {
    const box = host.el("span", undefined, "crypto-voice-local-actions");
    box.dataset.cryptoLanguage = "";
    box.dataset.voiceLocalId = entry.note.id;
    const play = button("Play voice note", () => {
      if (!safe(entry) || !ui.idle()) return;
      if (player?.id === entry.note.id) { stopPlayback(); paint(); return; }
      stopPlayback();
      const request = playbackRevision;
      void readClip(entry).then(clip => {
        if (!clip) { refresh(true); return; }
        const wipe = () => { for (const chunk of clip.chunks) chunk.fill(0); };
        if (request !== playbackRevision || !safe(entry) || !box.isConnected || !ui.idle()) { wipe(); return; }
        if (!entry.note.clientMessageId && !host.draft.value.trim()) { ui.restore(entry, clip); return; }
        try {
          const stop = ui.play(clip, () => { if (request === playbackRevision) { player = undefined; paint(); } });
          player = { id: entry.note.id, stop };
          paint();
        } finally { wipe(); }
      }).catch(() => refresh(true));
    });
    const removeButton = button("Remove", () => {
      if (!safe(entry)) return;
      if (player?.id === entry.note.id) stopPlayback();
      void remove(entry);
    });
    box.append(play, removeButton);
    return box;
  }
  function paint() {
    if (!ui.idle()) stopPlayback();
    const unsent = scope && ui.idle() && rows.find(row => !row.clientMessageId && row.id !== ui.active());
    const prior = list.firstElementChild as HTMLElement | null;
    if (!unsent || !scope) { list.replaceChildren(); list.hidden = true; }
    else if (prior?.dataset.voiceDraft !== unsent.id) {
      const row = host.el("div", undefined, "crypto-voice-local-row");
      row.dataset.voiceDraft = unsent.id;
      const time = new Intl.DateTimeFormat(language.state.shown.code, { dateStyle: "short", timeStyle: "short" }).format(unsent.createdAt);
      row.append(host.el("span", text("Voice note") + " · " + time), controls({ scope, note: unsent }));
      list.replaceChildren(row);
      list.hidden = false;
    }
    if (!bubbles) return;
    const notes = new Map(rows.flatMap(note => note.clientMessageId ? [[note.clientMessageId, note] as const] : []));
    for (const bubble of bubbles.querySelectorAll<HTMLElement>(".message.own[data-client-id]")) {
      let group = bubble.querySelector<HTMLElement>(".crypto-voice-local-actions");
      const note = bubble.dataset.messageId && host.messageAuthors?.get(bubble) === scope?.visitor && notes.get(bubble.dataset.clientId!);
      if (!scope || !note) { group?.remove(); continue; }
      if (group?.dataset.voiceLocalId !== note.id) {
        group?.remove();
        group = controls({ scope, note });
        bubble.append(group);
      }
      group.firstElementChild!.textContent = text(player?.id === note.id ? "Stop playing" : "Play voice note");
    }
  }
  function refresh(force = false) {
    const device = getVoiceDeviceKey(), next = current();
    if (knownDevice && knownDevice !== device) ui.forgotten();
    knownDevice = device;
    if (same(scope, next) && !force) { paint(); return; }
    if (!same(scope, next)) { stopPlayback(); lastReceipt = ""; }
    const request = ++revision;
    scope = next;
    rows = [];
    paint();
    if (!next) return;
    void listVoiceNotes(next).then(records => {
      if (request !== revision || !same(next, current())) return;
      rows = records;
      paint();
    });
  }
  function save(entry: KeptVoice, wav: Blob) {
    const written = saveVoiceDraft(entry.scope, entry.note, wav);
    writes.set(entry.note.id, written);
    void written.finally(() => { writes.delete(entry.note.id); refresh(true); });
    return written;
  }
  async function remove(entry: KeptVoice) {
    await writes.get(entry.note.id);
    const removed = await deleteVoiceNote(entry.scope, entry.note.id);
    refresh(true);
    return removed;
  }
  async function clearProvisional() {
    const device = getVoiceDeviceKey();
    if (!device) return;
    const provisional = { workspace: host.options.workspace, visitor: "pending:" + device, thread: null };
    await Promise.all(writes.values());
    for (const note of await listVoiceNotes(provisional)) {
      await deleteVoiceNote(provisional, note.id);
    }
    refresh(true);
  }
  function newGuest() {
    const next = current();
    if (!next || next.thread || !host.client.session) return;
    const from = { ...next, visitor: "pending:" + getVoiceDeviceKey() };
    adoption = adoption.then(async () => {
      await Promise.all(writes.values());
      for (const note of await listVoiceNotes(from)) {
        if (host.client.session?.principalId !== next.visitor || signal.aborted) return;
        await moveVoiceNote(from, next, note.id, null);
      }
      refresh(true);
    });
    return next;
  }
  async function adoptGuest(entry: KeptVoice) {
    await adoption;
    return safe(entry);
  }
  const splitKey = (from: VoiceLocalScope) => `templ:voice-split:${from.workspace}:${from.visitor}`;
  function markSplit(from: VoiceLocalScope, id?: string) {
    if (from.thread) return;
    const key = splitKey(from);
    splitDraft = id ? { key, id } : undefined;
    try {
      if (id) sessionStorage.setItem(key, id);
      else sessionStorage.removeItem(key);
    } catch { /* The open tab can still recover a note with storage disabled. */ }
  }
  function firstMessage(thread: string, principal: string) {
    const from = scope;
    if (!from || from.thread || from.visitor !== principal || host.thread?.() !== thread) return;
    const key = splitKey(from);
    let id = splitDraft?.key === key ? splitDraft.id : undefined;
    try { id ??= sessionStorage.getItem(key) ?? undefined; } catch { /* Optional storage. */ }
    if (!id) return;
    const noteId = id;
    markSplit(from);
    signing = signing.then(async () => {
      await adoption;
      await writes.get(noteId);
      if (signal.aborted || host.client.session?.principalId !== principal || !cryptoVoiceNotesOn(host)) return;
      if (await moveVoiceNote(from, { ...from, thread }, noteId, null)) refresh(true);
    });
  }
  host.draft.addEventListener("input", () => { if (scope && !scope.thread) markSplit(scope); }, { signal });
  (host.firstMessageListeners ??= new Set()).add(firstMessage);
  function received(thread: string, principal: string, ids: string[]) {
    if (principal !== host.client.session?.principalId || !cryptoVoiceNotesOn(host) || signal.aborted) return;
    if (!ids.length || !getVoiceDeviceKey()) return;
    const signature = JSON.stringify([principal, thread, ids]);
    if (lastReceipt === signature) return;
    lastReceipt = signature;
    const to = { workspace: host.options.workspace, visitor: principal, thread };
    signing = signing.then(async () => {
      if (signal.aborted || host.client.session?.principalId !== principal || !cryptoVoiceNotesOn(host)) return;
      await adoption;
      await Promise.all(ids.map(id => writes.get(id)));
      const sources = [to, { ...to, thread: null }];
      const wanted = new Set(ids);
      let moved = false;
      for (const source of sources) {
        const drafts = await listVoiceNotes(source);
        const confirmed = drafts.filter(draft => !draft.clientMessageId && wanted.has(draft.id));
        for (const draft of confirmed) {
          if (signal.aborted || host.client.session?.principalId !== principal || !cryptoVoiceNotesOn(host)) return;
          if (await moveVoiceNote(source, to, draft.id, draft.id)) {
            moved = true;
            // The visitor's first acknowledged voice send establishes the case
            // for their other completed drafts from this same pre-case scope.
            if (!source.thread) for (const sibling of drafts) {
              if (!sibling.clientMessageId && !wanted.has(sibling.id) && host.client.session?.principalId === principal)
                await moveVoiceNote(source, to, sibling.id, null);
            }
          }
        }
      }
      if (moved) refresh(true);
    });
  }
  host.voiceRecovery = { received, submit, refused(id) {
    const next = current();
    if (!next) return;
    void Promise.all([next, { ...next, thread: null }].map(async source => {
      await writes.get(id); await deleteVoiceNote(source, id);
    })).then(() => refresh(true));
  } };
  const cold = host.lastVoiceRead;
  delete host.lastVoiceRead;
  if (cold) received(cold.thread, cold.principal, cold.ids);
  view.addEventListener("storage", () => refresh(true), { signal });
  const off = language.subscribe(() => {
    list.replaceChildren();
    for (const group of bubbles?.querySelectorAll(".crypto-voice-local-actions") ?? []) group.remove();
    paint();
  });
  signal.addEventListener("abort", () => {
    off(); stopPlayback(); list.remove(); delete host.voiceRecovery;
    host.firstMessageListeners?.delete(firstMessage);
  }, { once: true });
  function submit(id: string, send: () => void) {
    const hook = host.voiceRecovery;
    if (!hook) return;
    hook.submitId = id;
    try { send(); } finally { delete hook.submitId; }
  }
  return { current, safe, refresh, paint, save, remove, newGuest, adoptGuest, clearProvisional, submit, markSplit };
}
