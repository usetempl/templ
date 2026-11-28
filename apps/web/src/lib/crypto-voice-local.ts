import { VOICE_MAX_FRAMES, VOICE_MIN_FRAMES } from "./crypto-voice-recorder";

export type VoiceLocalScope = { workspace: string; visitor: string; thread: string | null };
export type VoiceLocalNote = {
  id: string;
  createdAt: number;
  frames: number;
  clientMessageId: string | null;
};

type Entry = { scope: string; note: VoiceLocalNote };

const DEVICE_KEY = "templ.crypto.voice.device.v1";
const DATABASE = "templ-crypto-voice-v1";

export function getVoiceDeviceKey(create = false): string | undefined {
  try {
    const key = localStorage.getItem(DEVICE_KEY);
    if (key) return key;
    if (!create) return;
    localStorage.setItem(DEVICE_KEY, crypto.randomUUID());
    return localStorage.getItem(DEVICE_KEY) ?? undefined;
  } catch {
    return;
  }
}

function openVoiceDatabase(): Promise<IDBDatabase | undefined> {
  return new Promise(resolve => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore("notes").createIndex("scope", "scope");
      request.result.createObjectStore("audio");
    };
    request.onblocked = () => { blocked = true; resolve(undefined); };
    request.onerror = () => resolve(undefined);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

function scopeKey(device: string, scope: VoiceLocalScope): string | undefined {
  if (!scope.workspace || !scope.visitor || scope.thread === "") return;
  if (scope.visitor.startsWith("pending:") && scope.visitor !== "pending:" + device) return;
  return JSON.stringify([device, scope.workspace, scope.visitor, scope.thread]);
}

async function withStore<T>(
  scope: VoiceLocalScope, mode: IDBTransactionMode, fallback: T,
  run: (tx: IDBTransaction, key: string, device: string, result: (value: T) => void) => void,
): Promise<T> {
  const device = getVoiceDeviceKey();
  const key = device && scopeKey(device, scope);
  if (!key || !device) return fallback;
  let db: IDBDatabase | undefined;
  try {
    db = await openVoiceDatabase();
    if (!db || device !== getVoiceDeviceKey()) return fallback;
    const tx = db.transaction(["notes", "audio"], mode);
    return await new Promise<T>(resolve => {
      let value = fallback;
      tx.oncomplete = () => resolve(device === getVoiceDeviceKey() ? value : fallback);
      tx.onerror = tx.onabort = () => resolve(fallback);
      try {
        run(tx, key, device, result => { value = result; });
      } catch {
        tx.abort();
      }
    });
  } catch {
    return fallback;
  } finally {
    db?.close();
  }
}

export async function saveVoiceDraft(
  scope: VoiceLocalScope, draft: Omit<VoiceLocalNote, "clientMessageId">, wav: Blob,
): Promise<boolean> {
  if (!draft.id || !Number.isFinite(draft.createdAt) || !Number.isInteger(draft.frames) ||
      draft.frames < VOICE_MIN_FRAMES || draft.frames > VOICE_MAX_FRAMES ||
      wav.size !== 44 + 2 * draft.frames || wav.type !== "audio/wav") return false;
  const device = getVoiceDeviceKey();
  if (!device) return false;
  let bytes: ArrayBuffer;
  try {
    bytes = await wav.arrayBuffer();
  } catch {
    return false;
  }
  if (device !== getVoiceDeviceKey()) return false;
  return withStore(scope, "readwrite", false, (tx, key, device, done) => {
    const id = [device, scope.workspace, draft.id];
    const entry: Entry = { scope: key, note: { ...draft, clientMessageId: null } };
    tx.objectStore("notes").add(entry, id);
    tx.objectStore("audio").add(bytes, id);
    done(true);
  });
}

export function listVoiceNotes(scope: VoiceLocalScope): Promise<VoiceLocalNote[]> {
  return withStore<VoiceLocalNote[]>(scope, "readonly", [], (tx, key, _device, done) => {
    const request = tx.objectStore("notes").index("scope").getAll(key);
    request.onsuccess = () => {
      const entries: Entry[] = request.result;
      done(entries.map(entry => entry.note).sort((a, b) => b.createdAt - a.createdAt));
    };
  });
}

export function readVoiceAudioBytes(scope: VoiceLocalScope, id: string): Promise<ArrayBuffer | undefined> {
  return withStore<ArrayBuffer | undefined>(scope, "readonly", undefined, (tx, key, device, done) => {
    const primary = [device, scope.workspace, id];
    const entry = tx.objectStore("notes").get(primary);
    entry.onsuccess = () => {
      if (entry.result?.scope !== key) return;
      const audio = tx.objectStore("audio").get(primary);
      audio.onsuccess = () => {
        if (audio.result instanceof ArrayBuffer) done(audio.result);
      };
    };
  });
}

export async function readVoiceAudio(scope: VoiceLocalScope, id: string): Promise<Blob | undefined> {
  const bytes = await readVoiceAudioBytes(scope, id);
  return bytes && new Blob([bytes], { type: "audio/wav" });
}

export function deleteVoiceNote(scope: VoiceLocalScope, id: string): Promise<boolean> {
  return withStore(scope, "readwrite", false, (tx, key, device, done) => {
    const primary = [device, scope.workspace, id];
    const notes = tx.objectStore("notes");
    const entry = notes.get(primary);
    entry.onsuccess = () => {
      if (!entry.result) return done(true);
      if (entry.result.scope !== key) return;
      notes.delete(primary);
      tx.objectStore("audio").delete(primary);
      done(true);
    };
  });
}

export function moveVoiceNote(
  from: VoiceLocalScope, to: VoiceLocalScope, id: string, clientMessageId: string | null,
): Promise<boolean> {
  return withStore(from, "readwrite", false, (tx, key, device, done) => {
    const next = scopeKey(device, to);
    if (!next || from.workspace !== to.workspace || (clientMessageId !== null && (!clientMessageId || !to.thread))) return;
    if (from.visitor !== to.visitor && from.visitor !== "pending:" + device) return;
    if (from.thread !== null && from.thread !== to.thread) return;
    const primary = [device, from.workspace, id];
    const notes = tx.objectStore("notes");
    const request = notes.get(primary);
    request.onsuccess = () => {
      const entry: Entry | undefined = request.result;
      if (!entry) return;
      if (entry.scope === next && entry.note.clientMessageId === clientMessageId) return done(true);
      if (entry.scope !== key || entry.note.clientMessageId !== null) return;
      notes.put({ scope: next, note: { ...entry.note, clientMessageId } } satisfies Entry, primary);
      done(true);
    };
  });
}
