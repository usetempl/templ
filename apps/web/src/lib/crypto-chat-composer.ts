const encoder = /* @__PURE__ */ new TextEncoder();
const messageBytes = 4000;

export function cleanReceipt(text: string) {
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/gu, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, "");
}

export function splitReceipt(text: string): [string, string] {
  if (text.length <= 1000 || encoder.encode(text.slice(0, messageBytes + 1)).length <= messageBytes) return [text, ""];
  let bytes = 0, end = 0, lastBreak = 0;
  for (const symbol of text) {
    const code = symbol.codePointAt(0)!;
    const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + size > messageBytes) break;
    end += symbol.length;
    bytes += size;
    if (/\s/u.test(symbol)) lastBreak = end;
  }
  // Keep an identifier whole when it fits in the next message.
  const cut = lastBreak >= end / 2 ? lastBreak : end;
  return [text.slice(0, cut).trimEnd(), text.slice(cut).trimStart()];
}

export function recoverableMessageError(reason: unknown) {
  const failure = reason as { status?: number; message?: string };
  return failure.status === 413 ||
    (failure.status === 400 && (failure.message === "Message contains unsupported control characters." ||
      failure.message === "Write a message first."));
}

export function cryptoMessageEditor(draft: HTMLTextAreaElement, form: HTMLFormElement) {
  draft.removeAttribute("maxlength");
  const controls = document.createElement("div");
  controls.className = "crypto-draft-parts";
  const hint = document.createElement("span");
  hint.textContent = "Long message. The rest stays here for your next send.";
  const part = document.createElement("button");
  part.type = "button";
  part.className = "quiet";
  part.textContent = "Send first part";
  part.addEventListener("click", () => form.requestSubmit());
  controls.append(hint, part);
  controls.hidden = true;
  const notice = document.createElement("p");
  notice.className = "muted";
  notice.setAttribute("role", "status");
  form.append(controls, notice);
  const refresh = (busy: boolean) => {
    controls.hidden = !splitReceipt(draft.value.trim())[1];
    part.disabled = busy;
  };
  return { refresh, notice };
}
