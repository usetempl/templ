import * as drafts from "./support-widget-drafts";
import { cryptoDraftWalletValuesAreSafe } from "@templ/chat/crypto-member-text";

function safeDraftText(text: string): boolean {
  return text.length <= 32768 && cryptoDraftWalletValuesAreSafe(text) &&
    !/\b(?:password|api[ _-]?key|bearer|access[ _-]?token)\s*[:=]\s*\S+/iu.test(text);
}

export { canPersist } from "./support-widget-drafts";

export function restoreInputs(...fields: Parameters<typeof drafts.restoreInputs>) {
  const [saved, draft, transaction, notice] = fields;
  const restored = drafts.restoreInputs(saved, draft, transaction, notice);
  if (restored) notice.textContent = "";
  return restored;
}

const screen = (key: string) => ({ safeText: safeDraftText, storage: key.endsWith(":first") ? sessionStorage : localStorage });

export function save(key: string, value: Parameters<typeof drafts.save>[1]) {
  drafts.save(key, key.endsWith(":first") ? { text: value.text, savedAt: value.savedAt } : value, screen(key));
  if (value.text.length > 32768) throw new Error("draft-too-long");
}

export function read(key: string) {
  const value = drafts.read(key, screen(key));
  if (!value || !key.endsWith(":first")) return value;
  const visit = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (visit?.type === "navigate") {
    sessionStorage.removeItem(key);
    return;
  }
  return { text: value.text, savedAt: value.savedAt };
}
export const pending = (value: unknown) => drafts.pending(value, true);
